// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * "From your bill" (#51): billing files read in this page, in a worker, to the monthly
 * S3 series the fit (#52) starts from. Nothing is uploaded or stored, and nothing goes
 * in the URL or the settings file: the series lives in this page until it is closed.
 */
import type { BillSeries, BillRow, FileReport, ParseOptions } from '@lading/billing';
import type { BillRequest, BillResponse } from '../billing.worker.ts';
import { esc } from '../shell/dom.ts';
import { money, num } from '../shell/format.ts';
import { rateFile } from './data.ts';

/** S3's products. A Data Exports file bills S3's transfer under S3; the eCSV bills it as Data Transfer, which is left out. */
export const BILL_PRODUCTS = ['AmazonS3', 'AmazonS3GlacierDeepArchive'] as const;
/** Units for the formats that name none, from the Price List lines the model prices. */
const UNITS: Record<string, string> = Object.fromEntries(Object.values(rateFile.s3).map((l) => [l.usageType, l.unit]));
export const BILL_OPTIONS: ParseOptions = { products: BILL_PRODUCTS, units: UNITS };

let worker: Worker | undefined;
let seq = 0;
const pending = new Map<number, { resolve: (r: { series: BillSeries; ms: number }) => void; reject: (e: Error) => void }>();

/** Reads the files in the billing worker. */
export function readBills(files: File[]): Promise<{ series: BillSeries; ms: number }> {
  if (!worker) {
    worker = new Worker(new URL('../billing.worker.ts', import.meta.url), { type: 'module' });
    worker.addEventListener('message', (e: MessageEvent<BillResponse>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if ('error' in e.data) p.reject(new Error(e.data.error));
      else p.resolve({ series: e.data.series, ms: e.data.ms });
    });
  }
  const id = ++seq;
  const req: BillRequest = { id, files, options: BILL_OPTIONS };
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker?.postMessage(req);
  });
}

export const BILL_RAIL_HTML = `
  <div class="field">
    <div class="chips"><button type="button" class="chip" id="fb-load">Load billing files…</button></div>
    <input type="file" id="fb-file" multiple accept=".csv,.gz,.parquet,text/csv" aria-label="Billing files to read" hidden>
    <small>One kind at a time: Cost Explorer downloads, a Data Exports export’s files, or eCSV months. Several files add up to one series.</small>
  </div>
  <details class="adv" id="grp-fb-which" open><summary><span class="t">Which files</span></summary><div class="inner">
    <p class="cap"><strong>Cost Explorer.</strong> Filter Service to S3 and Charge type to Usage, group by Usage type, set Granularity to Monthly, and download the CSV. Cost Explorer files hold cost only. A second download with the Usage quantity metric adds the quantities.</p>
    <p class="cap"><strong>Data Exports.</strong> A CUR 2.0 export, CSV (<code>.csv.gz</code>) or Parquet (<code>.snappy.parquet</code>): each billing period’s files. Legacy CUR files with the same columns read too.</p>
    <p class="cap"><strong>eCSV monthly report.</strong> From the S3 bucket it was delivered to. The Bills page no longer offers it for download (since 1 November 2025).</p>
  </div></details>
  <p class="cap">Files are read here, in this page. Nothing is uploaded. Account IDs, ARNs, bucket names, resource IDs and tag values are dropped as each file is read. They are never kept, and they never go in the URL or the settings file.</p>`;

export const BILL_RESULTS_HTML = `
<div class="results">
  <div class="block">
    <p class="outcome" id="fb-summary">No billing file loaded.</p>
    <p class="cap" id="fb-status" role="status" aria-live="polite"></p>
  </div>
  <div class="block" id="fb-files-block" hidden>
    <h3>Files read</h3>
    <div class="scroll"><table id="fb-files"></table></div>
  </div>
  <div class="block" id="fb-months-block" hidden>
    <h3>S3 by month</h3>
    <div class="scroll"><table id="fb-months"></table></div>
    <p class="cap">Stored is every storage class in every Region, from the GB-months billed. Usage is before discounts. Discounts and credits include refunds. Months come from the billing period.</p>
  </div>
</div>`;

/** money(), with a minus sign ahead of the dollar sign. */
const cash = (v: number) => (v < 0 ? `−${money(-v)}` : money(v));
const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });

export function billFilesHtml(files: readonly FileReport[]): string {
  const left = (f: FileReport) =>
    Object.entries(f.left)
      .map(([why, n]) => `${num(n)} ${esc(why)}`)
      .join('; ') || '—';
  const rows = files.map((f) => `<tr><td>${esc(f.name)}</td><td>${f.error ? `Not read: ${esc(f.error)}` : esc(f.kind ?? '')}</td><td class="r">${num(f.read)}</td><td class="r">${num(f.kept)}</td><td>${left(f)}</td></tr>`);
  return `<thead><tr><th>File</th><th>Read as</th><th class="r">Rows</th><th class="r">Summed</th><th>Left out</th></tr></thead><tbody>${rows.join('')}</tbody>`;
}

type Month = { month: string; storedTb: number; usage: number; discounts: number; tax: number; fees: number };
export function billMonths(s: BillSeries): Month[] {
  const by = new Map<string, Month>();
  for (const m of s.months) by.set(m, { month: m, storedTb: 0, usage: 0, discounts: 0, tax: 0, fees: 0 });
  const add = (r: BillRow) => {
    const m = by.get(r.month);
    if (!m) return;
    if (r.charge === 'usage') {
      m.usage += r.cost;
      if (r.unit === 'GB-Mo') m.storedTb += r.quantity / 1024;
    } else if (r.charge === 'tax') m.tax += r.cost;
    else if (r.charge === 'fee') m.fees += r.cost;
    else m.discounts += r.cost;
  };
  s.rows.forEach(add);
  return [...by.values()];
}

export function billMonthsHtml(s: BillSeries): string {
  const ms = billMonths(s);
  const fees = ms.some((m) => m.fees !== 0);
  const rows = ms.map((m) => `<tr><td>${monthName(m.month)}</td><td class="r">${num(m.storedTb, 1)}</td><td class="r">${cash(m.usage)}</td><td class="r">${cash(m.discounts)}</td><td class="r">${cash(m.tax)}</td>${fees ? `<td class="r">${cash(m.fees)}</td>` : ''}</tr>`);
  return `<thead><tr><th>Month</th><th class="r">Stored, TB</th><th class="r">Usage</th><th class="r">Discounts and credits</th><th class="r">Tax</th>${fees ? '<th class="r">Fees</th>' : ''}</tr></thead><tbody>${rows.join('')}</tbody>`;
}

export function billSummary(s: BillSeries): string {
  const read = s.files.filter((f) => !f.error).length;
  if (!s.months.length) return read ? 'These files hold no S3 lines: see what was left out below.' : 'No file could be read: see why below.';
  const ms = billMonths(s);
  const first = ms[0] as Month;
  const last = ms[ms.length - 1] as Month;
  const usage = ms.reduce((t, m) => t + m.usage, 0);
  const span = ms.length === 1 ? monthName(first.month) : `${monthName(first.month)} to ${monthName(last.month)}`;
  const parts = [`${num(ms.length)} month${ms.length === 1 ? '' : 's'} of S3 billing, ${span}: ${cash(usage)} of usage, ${num(last.storedTb, 1)} TB stored in the last month.`];
  const other = s.currencies.filter((c) => c !== 'USD' && c !== '(withheld)');
  if (other.length) parts.push(`The files bill in ${other.map(esc).join(', ')}; the explorer’s rates are in USD.`);
  if (s.withheld) parts.push(`${num(s.withheld)} value${s.withheld === 1 ? '' : 's'} that looked like an identifier ${s.withheld === 1 ? 'was' : 'were'} withheld.`);
  return parts.join(' ');
}
