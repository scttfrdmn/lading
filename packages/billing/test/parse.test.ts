// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { curName, parseBills, type BillInput, type BillRow, type BillSeries, type ParseOptions } from '../src/index.ts';

const ROOT = new URL('../../../', import.meta.url);
const fixture = (name: string): BillInput => ({ name, blob: new Blob([readFileSync(new URL(`fixtures/billing/${name}`, ROOT))]) });
const text = (name: string, s: string | Uint8Array<ArrayBuffer>): BillInput => ({ name, blob: new Blob([s]) });

type Expected = { inputs: { edp: number; tax: number; months: number }; products: string[]; rows: { month: string; usageType: string; quantity: number; unit: string; cost: number }[] };
const expected = JSON.parse(readFileSync(new URL('fixtures/billing/expected.json', ROOT), 'utf8')) as Expected;
const rateFile = JSON.parse(readFileSync(new URL('rates/reference/us-east-1.json', ROOT), 'utf8')) as { s3: Record<string, { usageType: string; unit: string }> };
const units = Object.fromEntries(Object.values(rateFile.s3).map((l) => [l.usageType, l.unit]));
const options: ParseOptions = { products: expected.products, units };
const S3_ONLY: ParseOptions = { products: ['AmazonS3', 'AmazonS3GlacierDeepArchive'], units };

/** Usage by month, usage type and unit: what every format must agree on. */
function usage(s: BillSeries) {
  const m = new Map<string, { month: string; usageType: string; quantity: number; unit: string; cost: number }>();
  for (const r of s.rows) {
    if (r.charge !== 'usage') continue;
    const k = `${r.month} ${r.usageType} ${r.unit}`;
    const e = m.get(k) ?? { month: r.month, usageType: r.usageType, quantity: 0, unit: r.unit, cost: 0 };
    e.quantity += r.quantity;
    e.cost += r.cost;
    m.set(k, e);
  }
  return [...m.values()].sort((a, b) => (a.month + a.usageType).localeCompare(b.month + b.usageType));
}
const close = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
function expectSeries(s: BillSeries, what: string) {
  const got = usage(s);
  expect(got.map((r) => `${r.month} ${r.usageType} ${r.unit}`), what).toEqual(expected.rows.map((r) => `${r.month} ${r.usageType} ${r.unit}`));
  got.forEach((r, i) => {
    const e = expected.rows[i] as (typeof expected.rows)[number];
    expect(close(r.quantity, e.quantity), `${what} ${r.month} ${r.usageType} quantity ${r.quantity} vs ${e.quantity}`).toBe(true);
    expect(close(r.cost, e.cost), `${what} ${r.month} ${r.usageType} cost ${r.cost} vs ${e.cost}`).toBe(true);
  });
}

const FORMATS: [string, string[]][] = [
  ['Cost Explorer, cost and usage downloads', ['ce-cost.csv', 'ce-usage.csv']],
  ['Data Exports (CUR 2.0), CSV gzip, a file a year', ['cur2-2025-00001.csv.gz', 'cur2-2026-00001.csv.gz']],
  ['Data Exports (CUR 2.0), Parquet', ['cur2-00001.snappy.parquet']],
  ['legacy CUR names', ['cur-legacy.csv']],
  ['eCSV monthly report', ['ecsv.csv']],
];

describe('every format parses to the same monthly series (#51)', () => {
  it.each(FORMATS)('%s', async (what, names) => {
    const s = await parseBills(names.map(fixture), options);
    for (const f of s.files) expect(f.error, `${what} ${f.name}`).toBeUndefined();
    expect(s.months).toHaveLength(expected.inputs.months);
    expectSeries(s, what);
    expect(s.withheld).toBe(0);
  });

  it('a Cost Explorer cost download alone has cost by usage type, and units from the caller', async () => {
    const s = await parseBills([fixture('ce-cost.csv')], options);
    const u = usage(s);
    expect(u.every((r) => r.quantity === 0)).toBe(true);
    expect(u.map((r) => r.cost)).toEqual(expected.rows.map((r) => expect.closeTo(r.cost, 6)));
    expect(u.map((r) => r.unit)).toEqual(expected.rows.map((r) => r.unit));
    expect(s.files[0]?.kind).toBe('Cost Explorer, cost by usage type');
    expect(s.files[0]?.left).toEqual({ 'the total row': 1 });
  });

  it('names what each file was read as', async () => {
    const kinds = [];
    for (const [, names] of FORMATS) for (const f of (await parseBills(names.map(fixture), options)).files) kinds.push(f.kind);
    expect(kinds).toEqual([
      'Cost Explorer, cost by usage type',
      'Cost Explorer, usage quantity by usage type',
      'Data Exports (CUR 2.0), CSV (gzip)',
      'Data Exports (CUR 2.0), CSV (gzip)',
      'Data Exports (CUR 2.0), Parquet',
      'Cost and Usage Report (legacy), CSV',
      'eCSV monthly report, CSV',
    ]);
  });
});

describe('what the series keeps apart and leaves out', () => {
  it('leaves out lines billed under another product, and says how many', async () => {
    const s = await parseBills(['cur2-2025-00001.csv.gz', 'cur2-2026-00001.csv.gz'].map(fixture), options);
    expect(s.files.map((f) => f.left['billed under another product'])).toEqual([12, 12]);
    expect(s.rows.some((r) => r.serviceCode === 'AmazonEC2' || r.usageType.startsWith('BoxUsage'))).toBe(false);
  });

  it('keeps discounts and tax as their own charges', async () => {
    const s = await parseBills([fixture('cur2-00001.snappy.parquet')], options);
    const sum = (c: BillRow['charge']) => s.rows.filter((r) => r.charge === c).reduce((t, r) => t + r.cost, 0);
    const use = sum('usage');
    expect(close(sum('discount'), -use * expected.inputs.edp)).toBe(true);
    expect(close(sum('tax'), use * (1 - expected.inputs.edp) * expected.inputs.tax)).toBe(true);
    expect(s.currencies).toEqual(['USD']);
  });

  it('the eCSV: totals left out, tax on each line, and transfer billed as its own service', async () => {
    const all = await parseBills([fixture('ecsv.csv')], options);
    expect(all.files[0]?.left['a total of other lines']).toBe(2 * expected.inputs.months);
    const sum = (c: BillRow['charge']) => all.rows.filter((r) => r.charge === c).reduce((t, r) => t + r.cost, 0);
    expect(close(sum('tax'), sum('usage') * expected.inputs.tax)).toBe(true);
    // With S3's products only, the transfer between Regions is not attributed to S3.
    const s3 = await parseBills([fixture('ecsv.csv')], S3_ONLY);
    expect(s3.rows.some((r) => r.usageType === 'USE1-USW2-AWS-Out-Bytes')).toBe(false);
    expect(all.rows.find((r) => r.usageType === 'USE1-USW2-AWS-Out-Bytes')?.serviceCode).toBe('AWSDataTransfer');
  });

  it('a Data Exports file bills S3’s transfer under S3, so it stays with S3’s products only', async () => {
    const s = await parseBills([fixture('cur2-00001.snappy.parquet')], S3_ONLY);
    expect(s.rows.find((r) => r.usageType === 'USE1-USW2-AWS-Out-Bytes')?.serviceCode).toBe('AWSDataTransfer');
  });

  it('sums hourly lines with no billing period column into their month, and the net cost where there is one', async () => {
    const head = 'line_item_usage_start_date,line_item_product_code,line_item_usage_type,line_item_usage_amount,line_item_unblended_cost,line_item_net_unblended_cost,pricing_unit';
    const hours = Array.from({ length: 48 }, (_, h) => `2026-0${h < 24 ? 3 : 4}-01T${String(h % 24).padStart(2, '0')}:00:00Z,AmazonS3,TimedStorage-ByteHrs,0.5,0.0115,0.0108,GB-Mo`);
    const s = await parseBills([text('hourly.csv', [head, ...hours].join('\n'))], options);
    expect(s.months).toEqual(['2026-03', '2026-04']);
    expect(s.rows).toHaveLength(2);
    const r = s.rows[0] as BillRow;
    expect([r.quantity, r.unit, r.cost.toFixed(4), r.netCost?.toFixed(4)]).toEqual([12, 'GB-Mo', '0.2760', '0.2592']);
  });
});

describe('privacy: no identifier survives parsing (#49)', () => {
  it.each(FORMATS)('%s: no account, bucket, tag or invoice value from the file is in the series', async (_what, names) => {
    const s = JSON.stringify(await parseBills(names.map(fixture), options));
    expect(s).not.toContain('fixture-');
    expect(s).not.toContain('@');
  });

  it('a 12-digit account ID or an ARN where a usage type should be is withheld, and a file name is masked', async () => {
    const acct = ['1234', '5678', '9012'].join('');
    const head = 'bill_payer_account_id,line_item_usage_account_id,bill_billing_period_start_date,line_item_product_code,line_item_usage_type,line_item_operation,line_item_resource_id,line_item_usage_amount,line_item_unblended_cost,resource_tags';
    const rows = [
      `${acct},${acct},2026-01-01T00:00:00Z,AmazonS3,TimedStorage-ByteHrs,StandardStorage,arn:aws:s3:::a-lab-bucket,10,0.23,"{""user_owner"":""someone@example.org""}"`,
      `${acct},${acct},2026-01-01T00:00:00Z,AmazonS3,odd-${acct}-type,arn:aws:s3:::a-lab-bucket,a-lab-bucket,1,0.01,{}`,
    ];
    const gz = gzipSync(new TextEncoder().encode([head, ...rows].join('\n')));
    const s = await parseBills([{ name: `${acct}-export-00001.csv.gz`, blob: new Blob([gz]) }], options);
    const json = JSON.stringify(s);
    expect(json).not.toMatch(/\d{12}/);
    expect(json).not.toContain('arn:');
    expect(json).not.toContain('a-lab-bucket');
    expect(json).not.toContain('someone');
    expect(s.withheld).toBe(2);
    expect(s.files[0]?.name).toBe('[account]-export-00001.csv.gz');
    expect(s.rows.map((r) => r.usageType)).toEqual(['(withheld)', 'TimedStorage-ByteHrs']);
  });
});

describe('files the parser refuses, with the reason', () => {
  const reason = async (inputs: BillInput[]) => (await parseBills(inputs, options)).files.map((f) => f.error);

  it('names what it reads when a file is none of them', async () => {
    expect(await reason([text('notes.csv', 'name,age,city\nAda,36,London\n')])).toEqual(['not a billing file this page reads: a Cost Explorer CSV grouped by usage type, a Data Exports (CUR 2.0) file, or an eCSV monthly report']);
    expect(await reason([text('empty.csv', '')])).toEqual(['an empty file']);
    expect(await reason([text('short.csv', 'name,age\nAda,36\n')])).toEqual(['not a billing file this page reads: a Cost Explorer CSV grouped by usage type, a Data Exports (CUR 2.0) file, or an eCSV monthly report']);
    expect(await reason([text('export.zip', new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]))])).toEqual(['a zip archive: unzip it and load the file inside']);
  });

  it('a Cost Explorer file grouped by something else, without echoing its columns', async () => {
    const acct = ['1234', '5678', '9012'].join('');
    const r = await reason([text('ce.csv', `"Linked account","${acct}($)","Total costs($)"\n"Linked account total","5","5"\n"2026-05-01","5","5"\n`), text('ce2.csv', '"Service","S3($)","Total costs($)"\n')]);
    expect(r).toEqual(['a Cost Explorer file grouped by Linked account: group by Usage type', 'a Cost Explorer file grouped by Service: group by Usage type']);
  });

  it('the legacy detailed billing report', async () => {
    expect(await reason([text('dbr.csv', '"InvoiceID","PayerAccountId","LinkedAccountId","RecordType","RecordId","ProductName","UsageType","Operation","UsageQuantity","BlendedRate","BlendedCost","UnBlendedRate","UnBlendedCost","ResourceId"\n')])).toEqual(['a detailed billing report (legacy), which is not read: use a Data Exports file']);
  });

  it('a Data Exports file without the columns the series needs', async () => {
    expect(await reason([text('cur.csv', 'line_item_usage_type,line_item_usage_amount\nTimedStorage-ByteHrs,1\n')])).toEqual(['a Data Exports file without line_item_unblended_cost, bill_billing_period_start_date or line_item_usage_start_date']);
  });

  it('a second kind of file, and the same file twice, add nothing', async () => {
    const s = await parseBills([fixture('cur-legacy.csv'), fixture('ce-cost.csv'), fixture('cur-legacy.csv')], options);
    expect(s.files.map((f) => f.error)).toEqual([undefined, 'a different kind of file from the first one loaded: load one kind at a time', 'the same file again: left out']);
    expectSeries(s, 'legacy only');
  });

  it('reads an eCSV that opens with a note line', async () => {
    const body = readFileSync(new URL('fixtures/billing/ecsv.csv', ROOT), 'utf8');
    const s = await parseBills([text('cost-allocation.csv', `"Don't see your tags in the report? New tags are excluded by default."\n${body}`)], options);
    expect(s.files[0]?.error).toBeUndefined();
    expectSeries(s, 'eCSV with a note');
  });
});

describe('column names', () => {
  it('legacy CUR names map to CUR 2.0’s', () => {
    expect(['lineItem/UsageType', 'lineItem/LineItemType', 'bill/BillingPeriodStartDate', 'pricing/unit', 'product/servicecode', 'lineItem/NetUnblendedCost', 'line_item_usage_type'].map(curName)).toEqual([
      'line_item_usage_type',
      'line_item_line_item_type',
      'bill_billing_period_start_date',
      'pricing_unit',
      'product_servicecode',
      'line_item_net_unblended_cost',
      'line_item_usage_type',
    ]);
  });
});
