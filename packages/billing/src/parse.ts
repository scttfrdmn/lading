// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Billing files to the normalized monthly series (#51). Runs in a worker in the browser
 * and in Node for tests: it uses Blob, the Streams API, DecompressionStream and
 * TextDecoderStream, nothing else of the platform, and makes no request.
 *
 * Formats are told apart by their headers (Parquet and gzip by their first bytes). Only
 * the columns the series needs are read; every other value is dropped as the file is
 * tokenised (CSV) or never decoded (Parquet).
 */
import { parquetMetadataAsync, parquetReadObjects, parquetSchema, asyncBufferFromBlob } from 'hyparquet';
import { CsvReader } from './csv.ts';
import type { BillFormat, BillInput, BillRow, BillSeries, Charge, FileReport, ParseOptions } from './types.ts';

/** Thrown for a file the parser refuses; the message is shown as the reason. */
export class BillFileError extends Error {}

// ---------------------------------------------------------------------------------------
// Identifiers

const ID_LIKE = /\d{12}|arn:|@/i;

/** Masks runs of 12 digits in a file name: the eCSV is named `<account ID>-aws-billing-csv-…`. */
export const maskName = (name: string): string => name.replace(/\d{12,}/g, '[account]');

// ---------------------------------------------------------------------------------------
// Sums

const SEP = '\u0001';

class Sums {
  readonly map = new Map<string, BillRow>();
  withheld = 0;
  currencies = new Set<string>();

  /** A string from the file: withheld if it looks like an identifier. */
  text(v: string): string {
    if (ID_LIKE.test(v)) {
      this.withheld++;
      return '(withheld)';
    }
    return v;
  }

  add(r: BillRow): void {
    const key = [r.month, r.charge, r.serviceCode ?? '', r.usageType, r.operation ?? '', r.unit].join(SEP);
    const s = this.map.get(key);
    if (!s) {
      this.map.set(key, { ...r });
      return;
    }
    s.quantity += r.quantity;
    s.cost += r.cost;
    if (r.netCost !== undefined) s.netCost = (s.netCost ?? 0) + r.netCost;
  }

  merge(o: Sums): void {
    for (const r of o.map.values()) this.add(r);
    this.withheld += o.withheld;
    for (const c of o.currencies) this.currencies.add(c);
  }
}

/** A file's rows read, kept and left out. */
class Tally {
  read = 0;
  kept = 0;
  left: Record<string, number> = {};
  leave(reason: string): void {
    this.left[reason] = (this.left[reason] ?? 0) + 1;
  }
}

const num = (v: unknown): number | undefined => {
  if (v === '' || v === null || v === undefined) return 0;
  const n = typeof v === 'number' ? v : typeof v === 'bigint' ? Number(v) : Number(String(v));
  return Number.isFinite(n) ? n : undefined;
};

/** 'YYYY-MM' from a date: '2026-05-01T00:00:00Z', '2023/01/01 00:00:00', or a Date. */
const monthOf = (v: unknown): string | undefined => {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? undefined : v.toISOString().slice(0, 7);
  const m = /^(\d{4})[-/](\d{2})/.exec(String(v ?? ''));
  return m ? `${m[1]}-${m[2]}` : undefined;
};

const PREFIX = /^[A-Z]{2,4}\d-/;
const unitFrom = (units: ParseOptions['units'], usageType: string): string => (units ? (units[usageType] ?? units[usageType.replace(PREFIX, '')] ?? '') : '');

// ---------------------------------------------------------------------------------------
// Data Exports (CUR 2.0) and legacy CUR

/** A legacy CUR column name in CUR 2.0's form: `lineItem/UsageType` → `line_item_usage_type`. */
export function curName(h: string): string {
  const snake = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
  const t = h.trim();
  return t.includes('/') ? t.split('/').map(snake).join('_') : t;
}

const CUR = {
  period: 'bill_billing_period_start_date',
  start: 'line_item_usage_start_date',
  type: 'line_item_line_item_type',
  product: 'line_item_product_code',
  service: 'product_servicecode',
  usageType: 'line_item_usage_type',
  operation: 'line_item_operation',
  amount: 'line_item_usage_amount',
  unit: 'pricing_unit',
  cost: 'line_item_unblended_cost',
  net: 'line_item_net_unblended_cost',
  currency: 'line_item_currency_code',
} as const;
type CurKey = keyof typeof CUR;
const CUR_KEYS = Object.keys(CUR) as CurKey[];

const CUR_CHARGE: Record<string, Charge> = {
  Usage: 'usage',
  DiscountedUsage: 'usage',
  SavingsPlanCoveredUsage: 'usage',
  Discount: 'discount',
  BundledDiscount: 'discount',
  EdpDiscount: 'discount',
  PrivateRateDiscount: 'discount',
  DistributorDiscount: 'discount',
  SavingsPlanNegation: 'discount',
  Credit: 'credit',
  Refund: 'refund',
  Tax: 'tax',
  Fee: 'fee',
  RIFee: 'fee',
  SavingsPlanUpfrontFee: 'fee',
  SavingsPlanRecurringFee: 'fee',
  FlateRateSubscription: 'fee',
};

/** Which CUR columns a file has, and that it has the ones the series needs. */
function curColumns(names: readonly string[]): Partial<Record<CurKey, number>> {
  const at: Partial<Record<CurKey, number>> = {};
  const norm = names.map(curName);
  for (const k of CUR_KEYS) {
    const i = norm.indexOf(CUR[k]);
    if (i >= 0) at[k] = i;
  }
  const missing: string[] = (['usageType', 'amount', 'cost'] as const).filter((k) => at[k] === undefined).map((k) => CUR[k]);
  if (at.period === undefined && at.start === undefined) missing.push(`${CUR.period} or ${CUR.start}`);
  if (missing.length) throw new BillFileError(`a Data Exports file without ${missing.join(', ')}`);
  return at;
}

function curLine(get: (k: CurKey) => unknown, has: (k: CurKey) => boolean, sums: Sums, tally: Tally, o: ParseOptions): void {
  tally.read++;
  const month = monthOf(has('period') ? get('period') : get('start')) ?? monthOf(get('start'));
  if (!month) return tally.leave('no billing period');
  const t = has('type') ? String(get('type') ?? '') : '';
  const charge: Charge | undefined = t === '' ? 'usage' : CUR_CHARGE[t];
  if (!charge) return tally.leave('a line type not read');
  const product = String(get('product') ?? '');
  if (o.products && has('product') && !o.products.includes(product)) return tally.leave('billed under another product');
  const quantity = num(get('amount'));
  const cost = num(get('cost'));
  const net = has('net') ? num(get('net')) : 0;
  if (quantity === undefined || cost === undefined || net === undefined) return tally.leave('not a number');
  const usageType = sums.text(String(get('usageType') ?? ''));
  const service = String(get('service') ?? '') || product;
  const operation = String(get('operation') ?? '');
  const unit = String(get('unit') ?? '') || unitFrom(o.units, usageType);
  const currency = String(get('currency') ?? '');
  if (currency) sums.currencies.add(sums.text(currency));
  sums.add({
    month,
    charge,
    ...(service ? { serviceCode: sums.text(service) } : {}),
    usageType,
    ...(operation ? { operation: sums.text(operation) } : {}),
    quantity,
    unit: sums.text(unit),
    cost,
    ...(has('net') ? { netCost: net } : {}),
  });
  tally.kept++;
}

// ---------------------------------------------------------------------------------------
// The eCSV monthly report

const ECSV = ['RecordType', 'BillingPeriodStartDate', 'ProductCode', 'UsageType', 'Operation', 'UsageQuantity', 'CurrencyCode', 'CostBeforeTax', 'Credits', 'TaxAmount'] as const;
type EcsvKey = (typeof ECSV)[number];
/** Line items; the other record types are totals of them. */
const ECSV_LINES = new Set(['LinkedLineItem', 'PayerLineItem']);

function ecsvLine(get: (k: EcsvKey) => string, sums: Sums, tally: Tally, o: ParseOptions): void {
  tally.read++;
  if (!ECSV_LINES.has(get('RecordType'))) return tally.leave('a total of other lines');
  const month = monthOf(get('BillingPeriodStartDate'));
  if (!month) return tally.leave('no billing period');
  const product = get('ProductCode');
  if (o.products && !o.products.includes(product)) return tally.leave('billed under another product');
  const quantity = num(get('UsageQuantity'));
  const cost = num(get('CostBeforeTax'));
  const credits = num(get('Credits'));
  const tax = num(get('TaxAmount'));
  if (quantity === undefined || cost === undefined || credits === undefined || tax === undefined) return tally.leave('not a number');
  const usageType = sums.text(get('UsageType'));
  const operation = get('Operation');
  const currency = get('CurrencyCode');
  if (currency) sums.currencies.add(sums.text(currency));
  const id = { month, ...(product ? { serviceCode: sums.text(product) } : {}), usageType, ...(operation ? { operation: sums.text(operation) } : {}), unit: sums.text(unitFrom(o.units, usageType)) };
  sums.add({ ...id, charge: 'usage', quantity, cost });
  if (credits) sums.add({ ...id, charge: 'credit', quantity: 0, cost: credits });
  if (tax) sums.add({ ...id, charge: 'tax', quantity: 0, cost: tax });
  tally.kept++;
}

// ---------------------------------------------------------------------------------------
// Cost Explorer

/** Cost Explorer's group-by dimensions, as its CSV names them in the first header cell. */
const CE_DIMENSIONS = ['Service', 'Linked account', 'Region', 'Usage type', 'Usage type group', 'API operation', 'Instance type', 'Charge type', 'Purchase option', 'Platform', 'Availability zone', 'Billing entity', 'Legal entity', 'Database engine', 'Tenancy', 'Cost category', 'Tag', 'Resource'];

type CeColumn = { usageType: string; unit: string } | undefined;

/** Cost Explorer rows keep cost and quantity apart, so a cost download and a usage download add up to one row. */
type CeSums = Map<string, { month: string; usageType: string; cost: number; quantity: number; unit: string }>;

function ceColumns(header: readonly string[], sums: Sums): CeColumn[] {
  return header.map((h, i) => {
    if (i === 0) return undefined;
    const m = /^(.*)\(([^()]*)\)$/.exec(h.trim());
    if (!m) throw new BillFileError('a Cost Explorer file with a column that names no unit');
    const name = (m[1] as string).trim();
    if (name.startsWith('Total ')) return undefined;
    return { usageType: sums.text(name), unit: (m[2] as string).trim() };
  });
}

function ceLine(row: readonly string[], cols: readonly CeColumn[], ce: CeSums, tally: Tally): void {
  tally.read++;
  const first = row[0] ?? '';
  if (first.endsWith(' total')) return tally.leave('the total row');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(first)) return tally.leave('no date');
  const month = first.slice(0, 7);
  for (let i = 1; i < cols.length; i++) {
    const c = cols[i];
    const v = row[i] ?? '';
    if (!c || v === '') continue;
    const n = num(v);
    if (n === undefined) return tally.leave('not a number');
    const key = month + SEP + c.usageType;
    const s = ce.get(key) ?? { month, usageType: c.usageType, cost: 0, quantity: 0, unit: '' };
    if (c.unit === '$') s.cost += n;
    else {
      s.quantity += n;
      s.unit = c.unit;
    }
    ce.set(key, s);
  }
  tally.kept++;
}

// ---------------------------------------------------------------------------------------
// Files

type Handler = { format: BillFormat; kind: string; row: (r: string[]) => void };

const NOT_A_BILL = 'not a billing file this page reads: a Cost Explorer CSV grouped by usage type, a Data Exports (CUR 2.0) file, or an eCSV monthly report';

/** Reads a CSV header and returns what will read the rows under it, or undefined for a line before the header. */
function csvHandler(header: string[], seen: number, sums: Sums, ce: CeSums, tally: Tally, o: ParseOptions, container: string): { handler: Handler; columns: number[] } | undefined {
  const names = header.map((h) => h.trim());
  const norm = names.map(curName);
  if (norm.includes(CUR.usageType)) {
    const at = curColumns(names);
    const legacy = names.some((n) => n.includes('/'));
    const has = (k: CurKey) => at[k] !== undefined;
    return {
      columns: Object.values(at),
      handler: {
        format: 'cur',
        kind: `${legacy ? 'Cost and Usage Report (legacy)' : 'Data Exports (CUR 2.0)'}, ${container}`,
        row: (r) =>
          curLine(
            (k) => (at[k] === undefined ? undefined : r[at[k]]),
            has,
            sums,
            tally,
            o,
          ),
      },
    };
  }
  if (names.includes('RecordType') && names.includes('UsageType') && names.includes('UsageQuantity')) {
    if (!names.includes('CostBeforeTax')) throw new BillFileError('a detailed billing report (legacy), which is not read: use a Data Exports file');
    const at = Object.fromEntries(ECSV.map((k) => [k, names.indexOf(k)])) as Record<EcsvKey, number>;
    for (const k of ['RecordType', 'BillingPeriodStartDate', 'UsageType', 'UsageQuantity', 'CostBeforeTax'] as const) if (at[k] < 0) throw new BillFileError(`an eCSV monthly report without ${k}`);
    return {
      columns: Object.values(at).filter((i) => i >= 0),
      handler: { format: 'ecsv', kind: `eCSV monthly report, ${container}`, row: (r) => ecsvLine((k) => (at[k] < 0 ? '' : (r[at[k]] ?? '')), sums, tally, o) },
    };
  }
  const dim = names[0] ?? '';
  if (names.length > 1 && names.slice(1).every((n) => /\([^()]*\)$/.test(n))) {
    if (dim !== 'Usage type') throw new BillFileError(CE_DIMENSIONS.includes(dim) ? `a Cost Explorer file grouped by ${dim}: group by Usage type` : 'a Cost Explorer file not grouped by Usage type');
    const cols = ceColumns(names, sums);
    const quantity = cols.some((c) => c && c.unit !== '$');
    return {
      columns: names.map((_, i) => i),
      handler: { format: 'ce', kind: `Cost Explorer, ${quantity ? 'usage quantity' : 'cost'} by usage type`, row: (r) => ceLine(r, cols, ce, tally) },
    };
  }
  // A note line before the header (cost-allocation reports open with one).
  if (seen < 3 && names.length <= 2) return undefined;
  throw new BillFileError(NOT_A_BILL);
}

async function readCsv(input: BillInput, gzip: boolean, sums: Sums, ce: CeSums, tally: Tally, o: ParseOptions, established: BillFormat | undefined): Promise<Handler> {
  let handler: Handler | undefined;
  let seen = 0;
  const reader = new CsvReader((row) => {
    const h = csvHandler(row, seen++, sums, ce, tally, o, gzip ? 'CSV (gzip)' : 'CSV');
    if (!h) return undefined;
    if (established && h.handler.format !== established) throw new BillFileError('a different kind of file from the first one loaded: load one kind at a time');
    handler = h.handler;
    return h.columns;
  });
  // The DOM typings take BufferSource on the writable side, which a Uint8Array stream is.
  type Bytes = ReadableWritablePair<Uint8Array, Uint8Array>;
  let stream: ReadableStream<Uint8Array> = input.blob.stream();
  if (gzip) stream = stream.pipeThrough(new DecompressionStream('gzip') as unknown as Bytes);
  const text = stream.pipeThrough(new TextDecoderStream() as unknown as ReadableWritablePair<string, Uint8Array>).getReader();
  try {
    for (;;) {
      const { done, value } = await text.read();
      // Rows come back only once the header has named the columns, so `handler` is set.
      for (const r of done ? reader.end() : reader.push(value)) handler?.row(r);
      if (done) break;
    }
  } catch (e) {
    await text.cancel().catch(() => undefined);
    throw e;
  }
  if (!handler) throw new BillFileError(seen ? NOT_A_BILL : 'an empty file');
  return handler;
}

async function readParquet(input: BillInput, sums: Sums, tally: Tally, o: ParseOptions, established: BillFormat | undefined): Promise<Handler> {
  const file = asyncBufferFromBlob(input.blob);
  const metadata = await parquetMetadataAsync(file);
  const names = parquetSchema(metadata).children.map((c) => c.element.name);
  if (!names.map(curName).includes(CUR.usageType)) throw new BillFileError('a Parquet file without Data Exports (CUR) columns');
  if (established && established !== 'cur') throw new BillFileError('a different kind of file from the first one loaded: load one kind at a time');
  const at = curColumns(names);
  const has = (k: CurKey) => at[k] !== undefined;
  const columns = CUR_KEYS.filter(has).map((k) => names[at[k] as number] as string);
  let rowStart = 0;
  // A row group at a time, and only the columns the series needs.
  for (const g of metadata.row_groups) {
    const rowEnd = rowStart + Number(g.num_rows);
    const rows = await parquetReadObjects({ file, metadata, columns, rowStart, rowEnd });
    for (const r of rows) curLine((k) => (at[k] === undefined ? undefined : r[names[at[k]] as string]), has, sums, tally, o);
    rowStart = rowEnd;
  }
  return { format: 'cur', kind: 'Data Exports (CUR 2.0), Parquet', row: () => undefined };
}

const startsWith = (b: Uint8Array, ...bytes: number[]) => bytes.every((x, i) => b[i] === x);

/**
 * Parses billing files to one monthly series. Files of one kind only: chunks and months of
 * one Data Exports export, Cost Explorer downloads (cost, usage quantity, or both), or eCSV
 * months. A file that cannot be read is reported with the reason and adds nothing.
 */
export async function parseBills(inputs: readonly BillInput[], o: ParseOptions = {}): Promise<BillSeries> {
  const total = new Sums();
  const ce: CeSums = new Map();
  const files: FileReport[] = [];
  const loaded = new Set<string>();
  let established: BillFormat | undefined;
  for (const input of inputs) {
    const report: FileReport = { name: maskName(input.name), read: 0, kept: 0, left: {} };
    files.push(report);
    const id = `${input.name}${SEP}${input.blob.size}${SEP}${input.lastModified ?? ''}`;
    if (loaded.has(id)) {
      report.error = 'the same file again: left out';
      continue;
    }
    loaded.add(id);
    const sums = new Sums();
    const fileCe: CeSums = new Map();
    const tally = new Tally();
    try {
      const head = new Uint8Array(await input.blob.slice(0, 4).arrayBuffer());
      let h: Handler;
      if (startsWith(head, 0x50, 0x41, 0x52, 0x31)) h = await readParquet(input, sums, tally, o, established);
      else if (startsWith(head, 0x50, 0x4b, 0x03, 0x04)) throw new BillFileError('a zip archive: unzip it and load the file inside');
      else h = await readCsv(input, startsWith(head, 0x1f, 0x8b), sums, fileCe, tally, o, established);
      established ??= h.format;
      report.format = h.format;
      report.kind = h.kind;
      total.merge(sums);
      for (const [k, v] of fileCe) {
        const s = ce.get(k);
        if (!s) ce.set(k, { ...v });
        else {
          s.cost += v.cost;
          s.quantity += v.quantity;
          s.unit ||= v.unit;
        }
      }
    } catch (e) {
      if (!(e instanceof BillFileError)) throw e;
      report.error = e.message;
    }
    report.read = tally.read;
    report.kept = report.error ? 0 : tally.kept;
    report.left = tally.left;
  }
  for (const v of ce.values()) total.add({ month: v.month, charge: 'usage', usageType: v.usageType, quantity: v.quantity, unit: v.unit || unitFrom(o.units, v.usageType), cost: v.cost });
  const rows = [...total.map.values()].sort((a, b) => cmp(a.month, b.month) || cmp(a.charge, b.charge) || cmp(a.serviceCode ?? '', b.serviceCode ?? '') || cmp(a.usageType, b.usageType) || cmp(a.operation ?? '', b.operation ?? '') || cmp(a.unit, b.unit));
  return { rows, months: [...new Set(rows.map((r) => r.month))].sort(), files, currencies: [...total.currencies].sort(), withheld: total.withheld };
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
