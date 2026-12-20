// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Synthetic billing files for the parser's tests (#51), made by the storage model from
 * known inputs. No real billing data goes into the repo.
 *
 * One lab (the genomics preset, on Intelligent-Tiering, with a second copy in Oregon)
 * is run through the model at the pinned reference rates, and its first 24 months of
 * S3 lines are written out the way each source would bill them:
 *
 *   fixtures/billing/ce-cost.csv                  Cost Explorer, cost by usage type, monthly
 *   fixtures/billing/ce-usage.csv                 Cost Explorer, usage quantity by usage type (unconfirmed layout, #51)
 *   fixtures/billing/cur2-2025-00001.csv.gz       Data Exports (CUR 2.0), CSV, one file a year
 *   fixtures/billing/cur2-2026-00001.csv.gz
 *   fixtures/billing/cur2-00001.snappy.parquet    Data Exports (CUR 2.0), Parquet, both years
 *   fixtures/billing/cur-legacy.csv               legacy CUR column names
 *   fixtures/billing/ecsv.csv                     eCSV monthly report, with its total rows
 *   fixtures/billing/expected.json                the inputs, and the S3 usage series every file should parse to
 *
 * Beyond the model's lines, the bill carries what a real one would and the series must
 * leave out or keep apart: an EC2 instance (another product), a synthetic EDP discount
 * and tax (other charges), split across two buckets where a bucket would bill it, with
 * identifier columns filled with `fixture-` placeholders that no parsed value may contain.
 * Intelligent-Tiering re-warming, which the model costs as a line of its own, is billed as
 * the storage it is: objects back in Frequent Access instead of Archive Instant Access
 * (syntheticBill, #52).
 *
 * Where a Data Exports file bills S3's transfer between Regions is not yet checked against
 * a real export: here it is line_item_product_code AmazonS3 with product_servicecode
 * AWSDataTransfer. The eCSV bills it under AWSDataTransfer, as billing data does.
 *
 * Usage: npm run bills [-- --check]   (--check compares with the files on disk and writes nothing)
 */
import { gunzipSync, gzipSync } from 'node:zlib';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parquetWriteBuffer } from 'hyparquet-writer';
import { labParamsFromPage, s3Rates, simLab, syntheticBill, type Approach, type Preset, type RateFile } from '@lading/model';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const OUT = join(ROOT, 'fixtures/billing');
const read = <T>(p: string): T => JSON.parse(readFileSync(join(ROOT, p), 'utf8')) as T;

export const BILL_INPUTS = {
  preset: 'genomics',
  approach: 'it',
  replica: true,
  rates: 'rates/reference/us-east-1.json',
  start: '2025-01',
  months: 24,
  /** Synthetic: a discount and a tax for the bill to carry, not anyone's terms. */
  edp: 0.06,
  tax: 0.05,
  /** Share of a storage line in the first of two buckets. */
  split: 0.6,
} as const;

export const S3_PRODUCTS = ['AmazonS3', 'AmazonS3GlacierDeepArchive'] as const;

type Charge = 'usage' | 'discount' | 'tax';
export type SynthLine = {
  month: string;
  charge: Charge;
  /** Where a Data Exports file bills it. */
  product: string;
  /** Where billing data (the eCSV) bills it. */
  billingProduct: string;
  serviceCode: string;
  usageType: string;
  operation: string;
  unit: string;
  quantity: number;
  cost: number;
  /** For lines a bucket bills: which one. */
  resource: string;
};

const PRODUCT_NAME: Record<string, string> = {
  AmazonS3: 'Amazon Simple Storage Service',
  AmazonS3GlacierDeepArchive: 'Amazon S3 Glacier Deep Archive',
  AWSDataTransfer: 'AWS Data Transfer',
  AmazonEC2: 'Amazon Elastic Compute Cloud',
};

const monthAt = (m: number): string => {
  const [y, mo] = BILL_INPUTS.start.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, mo - 1 + m, 1));
  return d.toISOString().slice(0, 7);
};
const nextMonth = (month: string): string => {
  const [y, mo] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, mo, 1)).toISOString().slice(0, 7);
};

/** The synthetic bill, line by line. */
export function synthLines(): SynthLine[] {
  const file = read<RateFile>(BILL_INPUTS.rates);
  const preset = read<Preset>(`presets/${BILL_INPUTS.preset}.json`);
  const rates = s3Rates(file);
  const run = simLab({ ...labParamsFromPage(preset.lab), replica: BILL_INPUTS.replica }, rates);
  const bill = syntheticBill(run, BILL_INPUTS.approach as Approach, rates, file, BILL_INPUTS.start, BILL_INPUTS.months);
  const ec2 = file.ec2[0];
  if (!ec2) throw new Error('the rate file has no EC2 line');
  const out: SynthLine[] = [];
  for (let m = 0; m < BILL_INPUTS.months; m++) {
    const month = monthAt(m);
    let s3Cost = 0;
    for (const l of bill) {
      if (l.month !== month) continue;
      const { quantity, cost } = l;
      const product = l.serviceCode === 'AWSDataTransfer' ? 'AmazonS3' : l.serviceCode;
      const base = { month, product, billingProduct: l.serviceCode, serviceCode: l.serviceCode, usageType: l.usageType, operation: l.operation, unit: l.unit };
      // Storage is billed by bucket; requests, retrieval and transfer here are not split.
      if (l.unit === 'GB-Mo') {
        const qa = quantity * BILL_INPUTS.split;
        const ca = cost * BILL_INPUTS.split;
        out.push({ ...base, charge: 'usage', quantity: qa, cost: ca, resource: 'fixture-bucket-a' });
        out.push({ ...base, charge: 'usage', quantity: quantity - qa, cost: cost - ca, resource: 'fixture-bucket-b' });
      } else out.push({ ...base, charge: 'usage', quantity, cost, resource: '' });
      out.push({ ...base, charge: 'discount', quantity: 0, cost: -cost * BILL_INPUTS.edp, resource: '' });
      s3Cost += cost * (1 - BILL_INPUTS.edp);
    }
    out.push({ month, charge: 'tax', product: 'AmazonS3', billingProduct: 'AmazonS3', serviceCode: 'AmazonS3', usageType: '', operation: '', unit: '', quantity: 0, cost: s3Cost * BILL_INPUTS.tax, resource: '' });
    const hours = 720;
    out.push({ month, charge: 'usage', product: 'AmazonEC2', billingProduct: 'AmazonEC2', serviceCode: 'AmazonEC2', usageType: `BoxUsage:${ec2.instanceType}`, operation: 'RunInstances', unit: 'Hrs', quantity: hours, cost: hours * ec2.price, resource: 'fixture-instance' });
  }
  return out;
}

/** The series every file should parse to: S3 usage (and S3's transfer) by month, usage type and unit. */
export type ExpectedRow = { month: string; usageType: string; quantity: number; unit: string; cost: number };
export function expectedSeries(lines: readonly SynthLine[]): ExpectedRow[] {
  const sums = new Map<string, ExpectedRow>();
  for (const l of lines) {
    if (l.charge !== 'usage' || l.product === 'AmazonEC2') continue;
    const k = `${l.month} ${l.usageType} ${l.unit}`;
    const s = sums.get(k) ?? { month: l.month, usageType: l.usageType, quantity: 0, unit: l.unit, cost: 0 };
    s.quantity += l.quantity;
    s.cost += l.cost;
    sums.set(k, s);
  }
  return [...sums.values()].sort((a, b) => (a.month + a.usageType).localeCompare(b.month + b.usageType));
}

// ---------------------------------------------------------------------------------------
// Writers

const quoteAll = (v: string) => `"${v.replaceAll('"', '""')}"`;
const quoteSome = (v: string) => (/[",\r\n]/.test(v) ? quoteAll(v) : v);
const csv = (rows: readonly (readonly string[])[], q: (v: string) => string, bom = false) => (bom ? '\ufeff' : '') + rows.map((r) => r.map(q).join(',')).join('\n') + '\n';
const n = (x: number) => String(x);
const enc = (s: string) => new TextEncoder().encode(s);
/** gzip with the header's OS byte set to 'unknown', so the bytes do not depend on the platform. */
const gzip = (s: string) => {
  const b = gzipSync(enc(s), { level: 9 });
  b[9] = 0xff;
  return new Uint8Array(b);
};

function ceFiles(lines: readonly SynthLine[]): { cost: string; usage: string } {
  // As downloaded with Service = S3 and Charge type = Usage: S3's usage lines only.
  const rows = expectedSeries(lines);
  const months = [...new Set(rows.map((r) => r.month))];
  const byType = new Map<string, { total: number; unit: string; cells: Map<string, ExpectedRow> }>();
  for (const r of rows) {
    const t = byType.get(r.usageType) ?? { total: 0, unit: r.unit, cells: new Map() };
    t.total += r.cost;
    t.cells.set(r.month, r);
    byType.set(r.usageType, t);
  }
  // Columns by total cost, largest first, as Cost Explorer orders them.
  const types = [...byType.entries()].sort((a, b) => b[1].total - a[1].total || a[0].localeCompare(b[0]));
  const monthTotal = (m: string) => types.reduce((t, [, v]) => t + (v.cells.get(m)?.cost ?? 0), 0);
  const cost = [
    ['Usage type', ...types.map(([u]) => `${u}($)`), 'Total costs($)'],
    ['Usage type total', ...types.map(([, v]) => n(v.total)), n(types.reduce((t, [, v]) => t + v.total, 0))],
    ...months.map((m) => [`${m}-01`, ...types.map(([, v]) => (v.cells.has(m) ? n(v.cells.get(m)?.cost ?? 0) : '')), n(monthTotal(m))]),
  ];
  const usage = [
    ['Usage type', ...types.map(([u, v]) => `${u}(${v.unit})`)],
    ['Usage type total', ...types.map(([, v]) => n([...v.cells.values()].reduce((t, c) => t + c.quantity, 0)))],
    ...months.map((m) => [`${m}-01`, ...types.map(([, v]) => (v.cells.has(m) ? n(v.cells.get(m)?.quantity ?? 0) : ''))]),
  ];
  return { cost: csv(cost, quoteAll, true), usage: csv(usage, quoteAll, true) };
}

const CUR_TYPE: Record<Charge, string> = { usage: 'Usage', discount: 'EdpDiscount', tax: 'Tax' };

/** A Data Exports (CUR 2.0) row: the columns the parser reads, and identifier columns it must drop. */
function curRecord(l: SynthLine, i: number): Record<string, string | number | Date> {
  const start = `${l.month}-01T00:00:00.000Z`;
  const end = `${nextMonth(l.month)}-01T00:00:00.000Z`;
  return {
    bill_bill_type: 'Anniversary',
    bill_billing_period_start_date: start,
    bill_billing_period_end_date: end,
    bill_invoice_id: 'fixture-invoice',
    bill_payer_account_id: 'fixture-payer-acct',
    bill_payer_account_name: 'fixture-payer-name',
    identity_line_item_id: `fixture-line-${i}`,
    line_item_usage_account_id: 'fixture-usage-acct',
    line_item_usage_account_name: 'fixture-account-name',
    line_item_line_item_type: CUR_TYPE[l.charge],
    line_item_usage_start_date: start,
    line_item_usage_end_date: end,
    line_item_product_code: l.product,
    line_item_usage_type: l.usageType,
    line_item_operation: l.operation,
    line_item_resource_id: l.resource,
    line_item_usage_amount: l.quantity,
    line_item_currency_code: 'USD',
    line_item_unblended_cost: l.cost,
    pricing_unit: l.unit,
    product_servicecode: l.serviceCode,
    product_region_code: l.usageType.startsWith('USW2-') ? 'us-west-2' : 'us-east-1',
    resource_tags: l.resource ? JSON.stringify({ user_project: 'fixture-tag-value', user_owner: 'fixture-owner@example.org' }) : '{}',
  };
}

const LEGACY: Record<string, string> = {
  bill_billing_period_start_date: 'bill/BillingPeriodStartDate',
  bill_payer_account_id: 'bill/PayerAccountId',
  identity_line_item_id: 'identity/LineItemId',
  line_item_usage_account_id: 'lineItem/UsageAccountId',
  line_item_line_item_type: 'lineItem/LineItemType',
  line_item_usage_start_date: 'lineItem/UsageStartDate',
  line_item_product_code: 'lineItem/ProductCode',
  line_item_usage_type: 'lineItem/UsageType',
  line_item_operation: 'lineItem/Operation',
  line_item_resource_id: 'lineItem/ResourceId',
  line_item_usage_amount: 'lineItem/UsageAmount',
  line_item_currency_code: 'lineItem/CurrencyCode',
  line_item_unblended_cost: 'lineItem/UnblendedCost',
  pricing_unit: 'pricing/unit',
  product_servicecode: 'product/servicecode',
};

function curCsv(lines: readonly SynthLine[], legacy: boolean): string {
  const recs = lines.map(curRecord);
  const cols = legacy ? Object.keys(LEGACY) : Object.keys(recs[0] ?? {});
  const head = legacy ? [...cols.map((c) => LEGACY[c] as string), 'resourceTags/user:project'] : cols;
  const cell = (v: string | number | Date, c: string) => (typeof v === 'number' ? n(v) : legacy && c.endsWith('_date') ? String(v).replace('.000Z', 'Z') : String(v));
  const body = recs.map((r, i) => [...cols.map((c) => cell(r[c] ?? '', c)), ...(legacy ? [lines[i]?.resource ? 'fixture-tag-value' : ''] : [])]);
  return csv([head, ...body], quoteSome);
}

function curParquet(lines: readonly SynthLine[]): Uint8Array {
  const recs = lines.map(curRecord);
  const cols = Object.keys(recs[0] ?? {});
  const columnData = cols.map((name) => {
    const data = recs.map((r) => r[name]);
    if (name.endsWith('_date')) return { name, data: data.map((v) => new Date(String(v))), type: 'TIMESTAMP' as const };
    if (typeof data[0] === 'number') return { name, data, type: 'DOUBLE' as const };
    return { name, data: data.map(String), type: 'STRING' as const };
  });
  return new Uint8Array(parquetWriteBuffer({ columnData, createdBy: 'lading tools/make-bills.ts' }));
}

const ECSV_HEAD = ['InvoiceID', 'PayerAccountId', 'LinkedAccountId', 'RecordType', 'RecordID', 'BillingPeriodStartDate', 'BillingPeriodEndDate', 'InvoiceDate', 'PayerAccountName', 'LinkedAccountName', 'TaxationAddress', 'PayerPONumber', 'ProductCode', 'ProductName', 'SellerOfRecord', 'UsageType', 'Operation', 'AvailabilityZone', 'RateId', 'ItemDescription', 'UsageStartDate', 'UsageEndDate', 'UsageQuantity', 'BlendedRate', 'CurrencyCode', 'CostBeforeTax', 'Credits', 'TaxAmount', 'TaxType', 'TotalCost'];

function ecsv(lines: readonly SynthLine[]): string {
  const rows: string[][] = [ECSV_HEAD];
  const months = [...new Set(lines.map((l) => l.month))];
  let id = 0;
  for (const month of months) {
    const start = `${month.replace('-', '/')}/01 00:00:00`;
    const end = `${nextMonth(month).replace('-', '/')}/01 00:00:00`;
    let total = 0;
    // The eCSV bills usage before discounts and carries tax on each line; the discount and
    // tax lines of a Data Exports file are not lines here. Buckets are not split out.
    const usage = new Map<string, SynthLine>();
    for (const l of lines.filter((x) => x.month === month && x.charge === 'usage')) {
      const k = `${l.billingProduct} ${l.usageType} ${l.operation} ${l.unit}`;
      const s = usage.get(k);
      if (s) {
        s.quantity += l.quantity;
        s.cost += l.cost;
      } else usage.set(k, { ...l });
    }
    for (const l of usage.values()) {
      const tax = l.product === 'AmazonEC2' ? 0 : l.cost * BILL_INPUTS.tax;
      total += l.cost + tax;
      rows.push(['fixture-invoice', 'fixture-payer-acct', 'fixture-usage-acct', 'LinkedLineItem', `fixture-record-${id++}`, start, end, end, 'fixture-payer-name', 'fixture-account-name', 'fixture-address', '', l.billingProduct, PRODUCT_NAME[l.billingProduct] ?? '', 'Amazon Web Services, Inc.', l.usageType, l.operation, '', 'fixture-rate', '', start, end, n(l.quantity), '', 'USD', n(l.cost), '0', n(tax), 'fixture-tax-type', n(l.cost + tax)]);
    }
    const tail = (type: string) => ['fixture-invoice', 'fixture-payer-acct', type === 'AccountTotal' ? 'fixture-usage-acct' : '', type, `fixture-record-${id++}`, start, end, end, 'fixture-payer-name', type === 'AccountTotal' ? 'fixture-account-name' : '', '', '', '', '', '', '', '', '', '', `Total for ${month}`, '', '', '', '', 'USD', n(total), '0', '0', '', n(total)];
    rows.push(tail('AccountTotal'), tail('StatementTotal'));
  }
  return csv(rows, quoteAll);
}

/** Every fixture file, by name. */
export function makeBills(): Map<string, Uint8Array> {
  const lines = synthLines();
  const files = new Map<string, Uint8Array>();
  const ce = ceFiles(lines);
  files.set('ce-cost.csv', enc(ce.cost));
  files.set('ce-usage.csv', enc(ce.usage));
  for (const year of ['2025', '2026']) files.set(`cur2-${year}-00001.csv.gz`, gzip(curCsv(lines.filter((l) => l.month.startsWith(year)), false)));
  files.set('cur2-00001.snappy.parquet', curParquet(lines));
  files.set('cur-legacy.csv', enc(curCsv(lines, true)));
  files.set('ecsv.csv', enc(ecsv(lines)));
  const expected = { inputs: BILL_INPUTS, products: [...S3_PRODUCTS, 'AWSDataTransfer'], rows: expectedSeries(lines) };
  files.set('expected.json', enc(JSON.stringify(expected, null, 2) + '\n'));
  return files;
}

/** The text a fixture holds: decompressed for gzip, so a check does not depend on the deflate build. */
export const fixtureText = (name: string, bytes: Uint8Array): string => (name.endsWith('.gz') ? gunzipSync(bytes).toString('utf8') : name.endsWith('.parquet') ? Buffer.from(bytes).toString('base64') : new TextDecoder().decode(bytes));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  let differ = 0;
  for (const [name, bytes] of makeBills()) {
    const path = join(OUT, name);
    if (check) {
      let same: boolean;
      try {
        same = fixtureText(name, readFileSync(path)) === fixtureText(name, bytes);
      } catch {
        same = false;
      }
      if (!same) {
        differ++;
        console.log(`differs: fixtures/billing/${name}`);
      }
      continue;
    }
    mkdirSync(OUT, { recursive: true });
    writeFileSync(path, bytes);
    console.log(`fixtures/billing/${name}  ${bytes.length} bytes`);
  }
  if (check) {
    console.log(differ ? `${differ} file(s) differ: run npm run bills` : 'fixtures/billing is current');
    process.exitCode = differ ? 1 : 0;
  }
}
