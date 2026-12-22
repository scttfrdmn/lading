// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * "From your bill" (#51, #52): billing files read in this page, in a worker, to the
 * monthly S3 series; the storage model fitted to it there; and the fitted inputs replayed
 * against the bill. Nothing is uploaded or stored, and nothing goes in the URL or the
 * settings file: the series and the fit live in this page until it is closed, and reach
 * the rest of the page only as rail values, when asked ("Use these inputs").
 */
import { toModelUnits, type FitOptions, type FitResult, type GridKey, type GridStep, type PageKey } from '@lading/model';
import type { BillSeries, BillRow, FileReport, ParseOptions } from '@lading/billing';
import type { BillRequest, BillResponse } from '../billing.worker.ts';
import { esc } from '../shell/dom.ts';
import { groupFields, type Values } from '../shell/fields.ts';
import { money, num } from '../shell/format.ts';
import { PRESETS, rateFile, rates } from './data.ts';
import { FILE_SIZES, LAB_GROUPS } from './fields.ts';
import { LAB } from './lab.ts';
import { monthName } from './billfit.ts';

/** S3's products. A Data Exports file bills S3's transfer under S3; the eCSV bills it as Data Transfer, which is left out. */
export const BILL_PRODUCTS = ['AmazonS3', 'AmazonS3GlacierDeepArchive'] as const;
/** Units for the formats that name none, from the Price List lines the model prices. */
const UNITS: Record<string, string> = Object.fromEntries(Object.values(rateFile.s3).map((l) => [l.usageType, l.unit]));
export const BILL_OPTIONS: ParseOptions = { products: BILL_PRODUCTS, units: UNITS };

let worker: Worker | undefined;
let seq = 0;
type Done = { series: BillSeries; ms: number } | { fit: FitResult; ms: number };
const pending = new Map<number, { resolve: (r: Done) => void; reject: (e: Error) => void }>();

function ask(req: BillRequest): Promise<Done> {
  if (!worker) {
    worker = new Worker(new URL('../billing.worker.ts', import.meta.url), { type: 'module' });
    worker.addEventListener('message', (e: MessageEvent<BillResponse>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if ('error' in e.data) p.reject(new Error(e.data.error));
      else p.resolve(e.data);
    });
  }
  return new Promise((resolve, reject) => {
    pending.set(req.id, { resolve, reject });
    worker?.postMessage(req);
  });
}

/** Reads the files in the billing worker. */
export async function readBills(files: File[]): Promise<{ series: BillSeries; ms: number }> {
  const r = await ask({ id: ++seq, kind: 'read', files, options: BILL_OPTIONS });
  if (!('series' in r)) throw new Error('the worker answered a read with a fit');
  return r;
}

/** Fits the storage model to the series in the billing worker. */
export async function fitBills(rows: BillRow[], options: FitOptions): Promise<{ fit: FitResult; ms: number }> {
  const r = await ask({ id: ++seq, kind: 'fit', rows, rates, file: { s3: rateFile.s3 }, options });
  if (!('fit' in r)) throw new Error('the worker answered a fit with a read');
  return r;
}

/** The month in progress, as a billing period names it (UTC): its lines are not a month's worth yet. */
export const monthInProgress = (d = new Date()) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;

const FIELDS = groupFields(LAB_GROUPS);
const fieldLabel = (k: string) => FIELDS.find((f) => f.id === k)?.label ?? k;
/** Model units → the rail's (percentages as 0..100). */
const toPage = (k: string, v: number) => (toModelUnits(k as PageKey, 100) === 1 ? v * 100 : v);

/** The rail's bounds and steps for the inputs a fit sets, in model units. */
export function pageGrid(): Partial<Record<GridKey, GridStep>> {
  const out: Partial<Record<GridKey, GridStep>> = {};
  for (const k of ['backlog', 'tbYr', 'growth', 'cold', 'reread', 'ws', 'derived'] as const) {
    const f = FIELDS.find((x) => x.id === k);
    if (f?.kind === 'range') out[k] = { min: toModelUnits(k, f.min), max: toModelUnits(k, f.max), step: toModelUnits(k, f.step) };
  }
  return out;
}

/** The fitted inputs as rail values, with the second copy: what "Use these inputs" sets. */
export function fitValues(fit: FitResult): Values {
  const v: Values = { replica: fit.params.replica };
  for (const x of fit.fitted) v[x.key] = +toPage(x.key, x.value).toFixed(6);
  return v;
}

export const BILL_RAIL_HTML = `
  <div class="field">
    <div class="chips"><button type="button" class="chip" id="fb-load">Load billing files…</button></div>
    <input type="file" id="fb-file" multiple accept=".csv,.gz,.parquet,text/csv" aria-label="Billing files to read" hidden>
    <small>One kind at a time: Cost Explorer downloads, a Data Exports export’s files, or eCSV months. Several files add up to one series.</small>
  </div>
  <div class="field">
    <label for="fb-base">Inputs a bill does not show, from</label>
    <select id="fb-base"><option value="page">This page’s inputs</option>${PRESETS.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select>
    <small>A bill shows what is stored and how it moves, not compression, derived data, retention or discounts. Those come from here.</small>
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
  <div class="block" id="fb-fit-block" hidden>
    <h3>Inputs from the bill</h3>
    <p id="fb-fit-summary"></p>
    <div class="scroll"><table id="fb-fit"></table></div>
    <p class="cap" id="fb-nd"></p>
    <ul class="cap" id="fb-notes"></ul>
    <div class="chips"><button type="button" class="chip" id="fb-use">Use these inputs</button><button type="button" class="chip" id="fb-save">Add as a portfolio row</button></div>
    <p class="cap" id="fb-use-note" role="status" aria-live="polite"></p>
  </div>
  <div class="block" id="fb-replay-block" hidden>
    <h3>The bill against the model</h3>
    <p id="fb-replay-summary"></p>
    <div class="scroll"><table id="fb-replay"></table></div>
    <p class="cap">Both at list price, before discounts and tax. Bill is the cost of the bill’s usage lines of the kinds the approach bills. Model is the fitted inputs run through the storage model for the same months. Not modelled is the cost of the bill’s other S3 usage lines (other storage classes, other requests), left out of both.</p>
  </div>
  <div class="block" id="fb-months-block" hidden>
    <h3>S3 by month</h3>
    <div class="scroll"><table id="fb-months"></table></div>
    <p class="cap">Stored is every storage class in every Region, from the GB-months billed. Usage is before discounts. Discounts and credits include refunds. Months come from the billing period.</p>
  </div>
</div>`;

/** money(), with a minus sign ahead of the dollar sign. */
const cash = (v: number) => (v < 0 ? `−${money(-v)}` : money(v));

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

/** What a bill's storage is mostly in, by the approach it is fitted to. */
const BILLED_AS: Record<FitResult['approach'], string> = { std: 'S3 Standard', it: 'Intelligent-Tiering', cs: 'Glacier Instant Retrieval and Deep Archive' };
const pctOf = (v: number, d = 0) => `${num(v * 100, d)}%`;

/** A fitted input in the rail's terms. */
export function inputText(k: string, v: number): string {
  if (k === 'backlog' || k === 'tbYr') return `${num(v, v < 10 ? 1 : 0)} TB`;
  if (['growth', 'cold', 'reread', 'ws', 'derived'].includes(k)) return pctOf(v, v < 0.1 && v > 0 ? 1 : 0);
  if (k === 'objKB') return (FILE_SIZES.find(([kb]) => kb === v)?.[1] ?? `${num(v)} KB`).replace(/ \(.*\)$/, '');
  if (k === 'daYears') return v === 1 ? '1 year' : `${num(v)} years`;
  return num(v, 2);
}

/** A range in the rail's terms, with as many digits as it takes for its ends to differ. */
export function rangeText(k: string, lax: number, conservative: number): string {
  if (lax === conservative) return '—';
  const pct = ['growth', 'cold', 'reread', 'ws', 'derived'].includes(k);
  if (k === 'backlog' || k === 'tbYr' || pct)
    for (let d = 0; d <= 2; d++) {
      const t = (v: number) => (pct ? `${num(v * 100, d)}%` : `${num(v, d)} TB`);
      if (t(lax) !== t(conservative)) return `${t(lax)} to ${t(conservative)}`;
    }
  const [a, b] = [inputText(k, lax), inputText(k, conservative)];
  return a === b ? '—' : `${a} to ${b}`;
}

export function fitSummary(fit: FitResult): string {
  const name = LAB.find((L) => L.k === fit.approach)?.short ?? fit.approach;
  const start = fit.start === 1 ? 'It starts in the month the existing data arrived.' : `It starts in month ${num(fit.start)} of the lab, counting the month the existing data arrived as month 1.`;
  const copy = fit.params.replica ? ' A second copy is kept in another Region.' : '';
  const first = fit.months[0] as string;
  const last = fit.months[fit.months.length - 1] as string;
  const span = first === last ? monthName(first) : `${monthName(first)} to ${monthName(last)}`;
  return `Measured from the bill, ${span} (${num(fit.months.length)} month${fit.months.length === 1 ? '' : 's'}), mostly in ${BILLED_AS[fit.approach]}: fitted to the explorer’s ${esc(name)} approach. ${start}${copy}`;
}

export function fitTableHtml(fit: FitResult): string {
  const rows = fit.fitted.map((x) => {
    const range = rangeText(x.key, x.lax, x.conservative);
    return `<tr><td>${esc(fieldLabel(x.key))}</td><td class="r">${inputText(x.key, x.value)}</td><td>${range}</td><td>${esc(x.from)}</td></tr>`;
  });
  return `<thead><tr><th>Input</th><th class="r">Measured</th><th>90% range, cheaper end first</th><th>What in the bill sets it</th></tr></thead><tbody>${rows.join('')}</tbody>`;
}

/** The inputs the bill did not determine, by their rail names. */
export function notDeterminedText(fit: FitResult, base: string): string {
  const shown = new Set(FIELDS.map((f) => f.id));
  const names = fit.notDetermined.filter((k) => shown.has(k)).map((k) => fieldLabel(k));
  const d = PRESETS.find((p) => baseName(p.id) === base);
  const label = d ? (d.source === 'illustrative' ? ', which are illustrative' : `, from ${esc(d.source)}`) : ', as entered';
  return names.length ? `Not shown by this bill, so left at ${esc(base)} values${label}: ${names.map(esc).join('; ')}.` : '';
}

export function replayHtml(fit: FitResult): string {
  const other = fit.replay.some((m) => m.other !== 0);
  const rows = fit.replay.map((m) => {
    const d = m.observed > 0 ? (m.modelled - m.observed) / m.observed : 0;
    const diff = m.observed > 0 ? `${d > 0 ? '+' : d < 0 ? '−' : ''}${num(Math.abs(d) * 100, 1)}%` : '—';
    return `<tr><td>${monthName(m.month)}</td><td class="r">${cash(m.observed)}</td><td class="r">${cash(m.modelled)}</td><td class="r">${diff}</td>${other ? `<td class="r">${cash(m.other)}</td>` : ''}</tr>`;
  });
  return `<thead><tr><th>Month</th><th class="r">Bill</th><th class="r">Model</th><th class="r">Difference</th>${other ? '<th class="r">Not modelled</th>' : ''}</tr></thead><tbody>${rows.join('')}</tbody>`;
}

export function replaySummary(fit: FitResult): string {
  const bill = fit.replay.reduce((t, m) => t + m.observed, 0);
  const model = fit.replay.reduce((t, m) => t + m.modelled, 0);
  const d = bill > 0 ? (model - bill) / bill : 0;
  const total = `Over the ${num(fit.months.length)} months the model comes to ${cash(model)} against the bill’s ${cash(bill)} (${d >= 0 ? '+' : '−'}${num(Math.abs(d) * 100, 1)}%)`;
  if (fit.firstPartial) {
    const first = fit.replay[0] as FitResult['replay'][number];
    const d1 = first.observed > 0 ? (first.modelled - first.observed) / first.observed : 0;
    return `${total}. It is within ${num(fit.worstAfterFirst * 100, 1)}% of it in every month after the first; the first, billed for only part of the month, reads ${d1 >= 0 ? '+' : '−'}${num(Math.abs(d1) * 100, 0)}%.`;
  }
  return `${total}, and within ${num(fit.worst * 100, 1)}% of it in every month.`;
}

/** The base a fit fills the rest from, possessive: the page's own inputs, or a preset's. */
export function baseName(id: string): string {
  return id === 'page' ? 'this page’s' : `the ${PRESETS.find((p) => p.id === id)?.name ?? id} preset’s`;
}
