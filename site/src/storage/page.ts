// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * The storage model's page: its sections, presets and example chips, mounted in the
 * shell's frame. The shell (frame, rails, charts, formatting) knows nothing about
 * storage; everything storage-specific is here and in the files beside it.
 */
import { DEFAULT_DRAWS, envelope, oneAtATime, type PortfolioBands } from '@lading/model';
import { workers } from '../pool.ts';
import { $, download, esc } from '../shell/dom.ts';
import { defaults, railHtml, readValues, refreshOutputs, writeValues, type Value, type Values } from '../shell/fields.ts';
import { longDate } from '../shell/format.ts';
import { latest } from '../shell/latest.ts';
import { pageHtml } from '../shell/page.ts';
import { openGroups, readUrl, setOpenGroups, writeUrl } from '../shell/url.ts';
import { DATES, PRESETS, RESOURCES, examples, rateFile, rates, spot } from './data.ts';
import { LAB_GROUPS, RC_GROUPS, onPremRangeInputs, onPremValues, usesOnPrem } from './fields.ts';
import { FIXED_GROUPS, FIXED_RESULTS_HTML, mcOptions, redrawFixed, renderFixed, type FixedInputs } from './fixed.ts';
import { ACROSS_GROUPS, ACROSS_RAIL_EXTRA, ACROSS_RESULTS_HTML, defaultRows, portfolioOf, readRows, redrawAcross, renderAcross, rowsHtml, type AcrossRow, type SavedScenario } from './across.ts';
import { labScenario, onPremGiven, rcScenario } from './scenario.ts';
import { LAB, LAB_RESULTS_HTML, labPage, labParams, redrawLab, renderLab, renderTier } from './lab.ts';
import { FIRST_PRESET, PRESET_FIELD_IDS, labValuesFrom, rcValuesFrom } from './presetvalues.ts';
import { RC_RESULTS_HTML, rcPage, redrawRc, renderRc } from './recompute.ts';
import { fromParams, toParams, type UrlState } from './url.ts';
import { contentSections } from './assumptions.ts';
import { fromSettings, settingsJson, toSettings } from './settings.ts';
import { EXPORT_GROUPS, EXPORT_RESULTS_HTML, exportDownload, printSheet, renderExport } from './export.ts';
import { calcLinksHtml } from './calclinks.ts';
import { billByYearCsv, billCsv, billInputs, billJson, type BillMeta } from './bill.ts';
import { SETTINGS_HTML, reportHtml } from './settingsview.ts';
import { BILL_RAIL_HTML, BILL_RESULTS_HTML, baseName, billFilesHtml, billMonthsHtml, billSummary, fitBills, fitSummary, fitTableHtml, fitValues, monthInProgress, notDeterminedText, pageGrid, readBills, replayHtml, replaySummary } from './frombill.ts';
import type { BillSeries } from '@lading/billing';
import type { FitResult } from '@lading/model';
import { billFitOf, billFitOverrides, type BillFit } from './billfit.ts';

/**
 * Everything on the page that a person can set. `preset` is what the picker shows;
 * `basePreset` is the last preset applied, whose explicit ranges still hold for the
 * inputs left at its values.
 */
export type StorageState = {
  preset: string;
  basePreset: string;
  lab: Values;
  fixed: Values;
  across: Values;
  rows: AcrossRow[];
  saved: SavedScenario[];
  /** The fit to a bill the storage rail's inputs came from, whose ranges the bands use while they stay (#120). */
  fit: BillFit | null;
  rc: Values;
  exp: Values;
};

export const state: StorageState = {
  preset: FIRST_PRESET,
  basePreset: FIRST_PRESET,
  lab: defaults(LAB_GROUPS),
  fixed: defaults(FIXED_GROUPS),
  across: defaults(ACROSS_GROUPS),
  rows: defaultRows(),
  saved: [],
  fit: null,
  rc: defaults(RC_GROUPS),
  exp: defaults(EXPORT_GROUPS),
};
let current: FixedInputs | null = null;

/** The tier panels' two choices, which sit outside the rails. */
const checked = (name: string, fallback: string) => document.querySelector<HTMLInputElement>(`input[name="${name}"]:checked`)?.value ?? fallback;

function urlState(): UrlState {
  return { ...state, open: openGroups(), tierView: checked('tierview', 'it'), tierMeasure: checked('tiermeasure', 'tb') };
}

/** Keeps the URL current: once per frame at most, without adding history entries. */
let urlPending = false;
function syncUrl(): void {
  if (urlPending) return;
  urlPending = true;
  requestAnimationFrame(() => {
    urlPending = false;
    writeUrl(toParams(urlState()));
  });
}

const sectionHtml = (id: string, form: string, title: string, intro: string, rail: string, results: string) => `
  <section id="${id}">
    <div class="sec-head">
      <h2>${esc(title)}</h2>
      <p>${intro}</p>
    </div>
    <div class="bench">
      <form class="controls" id="${form}" autocomplete="off">${rail}</form>
      ${results}
    </div>
  </section>`;

const labChips = () =>
  `<div class="presets"><h3>Examples</h3><div class="chips">${examples.lab.map((e) => `<button type="button" class="chip" data-lab="${esc(e.id)}">${esc(e.label)}</button>`).join('')}</div></div>`;
const rcChips = () =>
  `<div class="presets"><h3>Examples</h3><div class="chips">${examples.recompute.map((e, i) => `<button type="button" class="chip" data-rc="${i}">${esc(e.label)}</button>`).join('')}</div></div>`;

/** The bands for the latest inputs, from the worker pool; the envelope is quick and runs here. */
const bands = latest(
  async () => {
    if (!current) throw new Error('bands before the first render');
    const opts = mcOptions(state.fixed);
    const [mc, rc] = await Promise.all([workers().lab(current.s, rates, opts, DEFAULT_DRAWS), workers().recompute(rcScenario(state.rc, state.basePreset), RESOURCES, rates, opts)]);
    return { mc: mc.result, rc: rc.result };
  },
  (b) => {
    if (!current) return;
    current = { ...current, mc: b.mc };
    renderFixed(state.fixed, current);
    renderRc(state.rc, b.rc);
    exportPanel();
  },
);

/**
 * The portfolio depends only on its rows, the payer account and the band settings, not
 * on the lab being edited, so it reruns only when those change.
 */
let pf: { key: string; bands: PortfolioBands | null } = { key: '', bands: null };
const portfolioKey = () => JSON.stringify([state.rows, state.saved.map((x) => x.name), Boolean(state.across['pfEnterprise']), mcOptions(state.fixed)]);
const portfolio = latest(
  async () => {
    const key = portfolioKey();
    const run = await workers().portfolio(portfolioOf(state.rows, state.saved, state.across), rates, mcOptions(state.fixed), DEFAULT_DRAWS);
    return { key, bands: run.result };
  },
  (r) => {
    if (r.key !== portfolioKey()) return;
    pf = r;
    renderAcross(state.across, state.rows, state.saved, state.rc, r.bands);
  },
);

function across(): void {
  const key = portfolioKey();
  if (key !== pf.key) {
    pf = { key, bands: null };
    portfolio();
  }
  renderAcross(state.across, state.rows, state.saved, state.rc, pf.bands);
}

/** The address as it will be once syncUrl writes it, so an export leads back to these inputs. */
function pageUrl(): string {
  const q = new URLSearchParams(toParams(urlState()));
  return `${location.origin}${location.pathname}${[...q.keys()].length ? `?${q.toString()}` : ''}`;
}

/** The reader's own calendar day, YYYY-MM-DD. */
const madeToday = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** The bill of lading (#45) for the storage section's run, built when asked for. */
function bill(kind: 'csv' | 'year' | 'json'): void {
  if (!current) return;
  const m: BillMeta = {
    made: madeToday(),
    url: pageUrl(),
    preset: state.preset,
    basePreset: state.basePreset,
    offers: rateFile.offers.map((o) => ({ serviceCode: o.serviceCode, region: o.region, publicationDate: o.publicationDate })),
    spot: spot.asOf,
  };
  const inputs = billInputs(LAB_GROUPS, state.lab);
  const base = `lading-bill-${state.preset}-${m.made}`;
  if (kind === 'csv') download(`${base}.csv`, billCsv(current.o, m, inputs), 'text/csv');
  else if (kind === 'year') download(`${base}-by-year.csv`, billByYearCsv(current.o, m, inputs), 'text/csv');
  else download(`${base}.json`, billJson(current.o, LAB.map((L) => L.k), m, inputs));
}

/** The export section: the estimate the rail describes and its reconciliation (#39). */
function exportPanel(): void {
  if (!current) return;
  const url = pageUrl();
  renderExport(state.exp, { s: current.s, ...(current.mc ? { mc: current.mc } : {}), preset: state.preset, portfolio: portfolioOf(state.rows, state.saved, state.across), url });
}

function render(): void {
  state.lab = readValues(LAB_GROUPS);
  state.fixed = readValues(FIXED_GROUPS);
  state.across = readValues(ACROSS_GROUPS);
  state.rows = readRows();
  state.rc = readValues(RC_GROUPS);
  state.exp = readValues(EXPORT_GROUPS);
  refreshOutputs(LAB_GROUPS, state.lab);
  refreshOutputs(FIXED_GROUPS, state.fixed);
  refreshOutputs(ACROSS_GROUPS, state.across);
  refreshOutputs(RC_GROUPS, state.rc);
  refreshOutputs(EXPORT_GROUPS, state.exp);
  const lab = renderLab(state.lab);
  const opv = usesOnPrem(state.lab) ? onPremValues(state.lab) : null;
  const opr = opv ? onPremRangeInputs(state.lab, opv) : { given: {}, notes: [] };
  $('op-ranges-note').textContent = opv ? opr.notes.join(' ') : 'The ranges apply once all eight figures are entered.';
  const s = labScenario(state.lab, state.basePreset, opv, opv ? onPremGiven(opr.given, opv, lab.o.stored) : {}, state.fit);
  const r = mcOptions(state.fixed).discountRate ?? 0;
  const oat = oneAtATime(s, rates, r);
  current = { ...lab, s, oat, env: envelope(s, rates, r, oat) };
  $('lab-calc').innerHTML = calcLinksHtml(state.preset, s);
  renderFixed(state.fixed, current);
  renderRc(state.rc);
  across();
  exportPanel();
  bands();
  syncUrl();
}

function drawRows(): void {
  $('pf-rows').innerHTML = rowsHtml(state.rows, state.saved);
}

function markCustom(): void {
  state.preset = 'custom';
  $<HTMLSelectElement>('domain').value = 'custom';
  $('domain-note').textContent = 'Custom values. Pick a domain to reset both models to its starting point.';
}

function presetNote(id: string): void {
  const d = PRESETS.find((x) => x.id === id);
  if (!d) return;
  $('domain-note').textContent =
    d.note + (d.source === 'illustrative' ? ' These are illustrative starting values, not measurements; adjust any of them below.' : ` Values from: ${d.source}.`);
}

/** Puts a state read from the URL on the page. */
function restore(u: UrlState): void {
  state.preset = u.preset;
  state.basePreset = u.basePreset;
  state.saved = u.saved;
  state.fit = u.fit;
  state.rows = u.rows;
  writeValues(LAB_GROUPS, u.lab);
  writeValues(FIXED_GROUPS, u.fixed);
  writeValues(ACROSS_GROUPS, u.across);
  writeValues(RC_GROUPS, u.rc);
  writeValues(EXPORT_GROUPS, u.exp);
  drawRows();
  setOpenGroups(u.open);
  for (const id of [`tv-${u.tierView}`, `tm-${u.tierMeasure}`]) $<HTMLInputElement>(id).checked = true;
  if (u.preset === 'custom') markCustom();
  else {
    $<HTMLSelectElement>('domain').value = u.preset;
    presetNote(u.preset);
  }
  render();
}

/** Each approach's total over the horizon, as the bars show it. */
const totalsNow = (): Record<string, number> => {
  const o = current?.o;
  return o ? Object.fromEntries(LAB.map((L) => [L.k, o[L.k].total])) : {};
};

/** Calls `use` with the text of the file chosen in `input`, then clears it so the same file can be chosen again. */
function onFile(input: HTMLInputElement, use: (text: string) => void): void {
  input.addEventListener('change', () => {
    const f = input.files?.[0];
    input.value = '';
    if (f) void f.text().then(use);
  });
}

/** The first free "Custom N" or "Bill N". */
function freshName(prefix: 'Custom' | 'Bill', saved: readonly { name: string }[]): string {
  let n = 1;
  while (saved.some((x) => x.name === `${prefix} ${n}`)) n++;
  return `${prefix} ${n}`;
}

/** How long something took, as the status line says it. */
const took = (ms: number) => (ms < 1000 ? `${Math.max(1, Math.round(ms))} ms` : `${(ms / 1000).toFixed(1)} s`);

/**
 * Billing files (#51) and the fit (#52): read and fitted in the billing worker. The
 * series and the fit stay in this page; only "Use these inputs" passes anything on, as
 * values on the storage rail.
 */
function wireBill(): void {
  const input = $<HTMLInputElement>('fb-file');
  let series: BillSeries | null = null;
  let fit: { result: FitResult; base: string } | null = null;
  let fitSeq = 0;
  const show = (id: string, on: boolean) => ($(id).hidden = !on);
  /** The inputs a fit fills the rest from, in model units, with the page's discounts unless a preset is chosen. */
  const baseParams = (id: string) => {
    const d = PRESETS.find((x) => x.id === id);
    return d ? labParams({ ...state.lab, ...labValuesFrom(d.lab) }) : labParams(state.lab);
  };
  const runFit = (readMs?: number) => {
    if (!series || !series.months.length) return;
    const n = ++fitSeq;
    const base = $<HTMLSelectElement>('fb-base').value;
    const read = readMs === undefined ? '' : `Read in ${took(readMs)}; `;
    $('fb-status').textContent = `${read}fitting the storage model…`;
    $('fb-use-note').textContent = '';
    const drop = series.months.includes(monthInProgress()) ? [monthInProgress()] : [];
    fitBills(series.rows, { base: baseParams(base), drop, grid: pageGrid(), baseName: baseName(base) }).then(
      ({ fit: result, ms }) => {
        if (n !== fitSeq) return;
        fit = { result, base };
        $('fb-fit-summary').innerHTML = fitSummary(result);
        $('fb-fit').innerHTML = fitTableHtml(result);
        $('fb-nd').innerHTML = notDeterminedText(result, baseName(base));
        $('fb-notes').innerHTML = result.notes.map((t) => `<li>${esc(t)}</li>`).join('');
        $('fb-replay-summary').textContent = replaySummary(result);
        $('fb-replay').innerHTML = replayHtml(result);
        show('fb-fit-block', true);
        show('fb-replay-block', true);
        $('fb-status').textContent = `${read}fitted in ${took(ms)}, in this page.`;
      },
      (err: unknown) => {
        if (n !== fitSeq) return;
        fit = null;
        show('fb-fit-block', false);
        show('fb-replay-block', false);
        $('fb-status').textContent = `${read}could not fit the storage model: ${err instanceof Error ? err.message : String(err)}`;
      },
    );
  };
  $('fb-load').addEventListener('click', () => input.click());
  $('form-bill').addEventListener('submit', (e) => e.preventDefault());
  $('fb-base').addEventListener('change', () => runFit());
  /** The rail values and base a fit gives: the base preset's (or the page's), then the fitted inputs. */
  const fitted = (f: NonNullable<typeof fit>) => {
    const d = PRESETS.find((x) => x.id === f.base);
    const values = { ...state.lab, ...(d ? labValuesFrom(d.lab) : {}), ...fitValues(f.result) };
    return { d, values, base: d ? d.id : state.basePreset, rc: d ? rcValuesFrom(d, state.rc) : state.rc };
  };
  $('fb-use').addEventListener('click', () => {
    if (!fit) return;
    const { d, values, base } = fitted(fit);
    writeValues(LAB_GROUPS, values);
    state.basePreset = base;
    state.fit = billFitOf(fit.result);
    markCustom();
    render();
    const n = fit.result.fitted.length;
    $('fb-use-note').innerHTML = `${n} input${n === 1 ? '' : 's'} from the bill${fit.result.params.replica ? ' and the second copy' : ''} are on the <a href="#storage">storage rail</a>${d ? `, the rest from ${esc(d.name)}` : ''}. The bands use the fit’s ranges for each of them while it stays at the fitted value.`;
  });
  $('fb-save').addEventListener('click', () => {
    if (!fit) return;
    const { values, base, rc } = fitted(fit);
    const billFit = billFitOf(fit.result);
    const name = freshName('Bill', state.saved);
    const kept = Object.fromEntries(PRESET_FIELD_IDS.map((k) => [k, values[k] as Value]));
    state.saved = [...state.saved, { name, base, values: kept, scenario: labScenario(kept, base, null, {}, billFit), rc: rcPage(rc), fit: billFit }];
    state.rows = [...readRows(), { id: name, labs: 1 }];
    drawRows();
    render();
    $('fb-use-note').innerHTML = `Added <a href="#across">${esc(name)}</a> to the portfolio, with the fit’s ranges.`;
  });
  input.addEventListener('change', () => {
    const files = [...(input.files ?? [])];
    input.value = '';
    if (!files.length) return;
    fitSeq++;
    $('fb-status').textContent = `Reading ${files.length === 1 ? 'the file' : `${files.length} files`}…`;
    readBills(files).then(
      ({ series: s, ms }) => {
        series = s;
        fit = null;
        $('fb-summary').textContent = billSummary(s);
        $('fb-files').innerHTML = billFilesHtml(s.files);
        $('fb-months').innerHTML = billMonthsHtml(s);
        show('fb-files-block', true);
        show('fb-months-block', s.months.length > 0);
        show('fb-fit-block', false);
        show('fb-replay-block', false);
        $('fb-status').textContent = `Read in ${took(ms)}, in this page.`;
        runFit(ms);
      },
      (err: unknown) => {
        $('fb-status').textContent = `Could not read the files: ${err instanceof Error ? err.message : String(err)}`;
      },
    );
  });
}

/** The settings file (#48): download, load in place of the page's state, or add its scenarios as portfolio rows. */
function wireSettings(): void {
  $('settings-save').addEventListener('click', () => {
    const f = toSettings(urlState(), totalsNow());
    download(`lading-settings-${f.made}.json`, settingsJson(f));
  });
  $('settings-load').addEventListener('click', () => $<HTMLInputElement>('settings-file').click());
  onFile($<HTMLInputElement>('settings-file'), (text) => {
    const r = fromSettings(text);
    if (!r.ok) {
      $('settings-note').innerHTML = `<p><b>Could not load the file.</b> ${esc(r.error)}</p>`;
      return;
    }
    restore(r.state);
    $('settings-note').innerHTML = reportHtml(r.report, totalsNow());
  });
  $('pf-import').addEventListener('click', () => $<HTMLInputElement>('pf-file').click());
  onFile($<HTMLInputElement>('pf-file'), (text) => {
    const r = fromSettings(text);
    if (!r.ok) {
      $('pf-import-note').innerHTML = `<p><b>Could not read the file.</b> ${esc(r.error)}</p>`;
      return;
    }
    const u = r.state;
    const taken: SavedScenario[] = [...state.saved];
    const fresh = (prefix: 'Custom' | 'Bill') => {
      const name = freshName(prefix, taken);
      taken.push({ name } as SavedScenario);
      return name;
    };
    // The file's own inputs, then each scenario it had saved, with its lab count there.
    const values = Object.fromEntries(PRESET_FIELD_IDS.map((k) => [k, u.lab[k] as Value]));
    const fit = u.fit && Object.keys(billFitOverrides(u.fit, labPage(values))).length ? u.fit : null;
    const added: SavedScenario[] = [{ name: fresh(fit ? 'Bill' : 'Custom'), base: u.basePreset, values, scenario: labScenario(values, u.basePreset, null, {}, fit), rc: rcPage(u.rc), ...(fit ? { fit } : {}) }];
    const labs = [1];
    for (const x of u.saved) {
      added.push({ ...x, name: fresh(x.fit ? 'Bill' : 'Custom') });
      labs.push(u.rows.find((row) => row.id === x.name)?.labs ?? 1);
    }
    state.saved = [...state.saved, ...added];
    state.rows = [...readRows(), ...added.map((x, i) => ({ id: x.name, labs: labs[i] ?? 1 }))];
    drawRows();
    render();
    const list = added.map((x, i) => (i === 0 ? `${x.name} (its inputs)` : x.name)).join(', ');
    $('pf-import-note').innerHTML = reportHtml({ ...r.report, rates: [], totals: {}, migratedFrom: r.report.migratedFrom }, {}, `Added ${added.length === 1 ? 'a row' : `${added.length} rows`}, ${list}, from the settings`);
  });
}

function applyPreset(id: string): void {
  const d = PRESETS.find((x) => x.id === id);
  if (!d) {
    markCustom();
    return;
  }
  state.preset = d.id;
  state.basePreset = d.id;
  state.fit = null;
  $<HTMLSelectElement>('domain').value = d.id;
  writeValues(LAB_GROUPS, labValuesFrom(d.lab));
  writeValues(RC_GROUPS, rcValuesFrom(d, readValues(RC_GROUPS)));
  presetNote(d.id);
  render();
}

export function mountStorage(app: HTMLElement): void {
  app.innerHTML = pageHtml({
    title: 'Lab Storage Cost Model',
    lede: 'What a research lab pays to keep data in Amazon S3 when the bill follows what is actually stored and how it is actually used, and when it costs less to recompute a result than to keep it. Change the inputs to match a lab; every assumption is listed at the end.',
    basis: `S3 rates from the AWS Price List for US East (N. Virginia), published ${longDate(DATES.s3)} · EC2 on-demand rates from the Price List, published ${longDate(DATES.ec2)} · Spot prices as of ${longDate(DATES.spot)} · 1 TB = 1,024 GB, as S3 bills · egress at $0 under the Global Data Egress Waiver`,
    aside:
      "The point is the order of magnitude and where the money sits, not an exact bill. Enter your account's discounts under Account; the rest of the page is list price. This is an independent project, not affiliated with AWS (<a href=\"#disclaimer\">disclaimer</a>).",
    jump: [
      { href: '#storage', label: 'Storage bill over time' },
      { href: '#fixed', label: 'As a fixed cost' },
      { href: '#across', label: 'Across domains' },
      { href: '#recompute', label: 'Keep or recompute' },
      { href: '#assumptions', label: 'Rates and assumptions' },
      { href: '#tools', label: 'Tools the figures assume' },
      { href: '#export', label: 'Export' },
      { href: '#frombill', label: 'From your bill' },
    ],
    picker: { label: 'Start from a research domain', options: PRESETS.map((p) => ({ id: p.id, name: p.name })), customLabel: 'Custom values' },
    actions: SETTINGS_HTML,
    sections: [
      sectionHtml(
        'storage',
        'form-lab',
        'Storage bill for a growing lab',
        'Data arrives at a steady rate. Nobody declares an access pattern: the storage class reacts to what happens to the data, and the only decision made at write time is whether a file is a derived product that a pipeline can regenerate.',
        railHtml(LAB_GROUPS) + labChips(),
        LAB_RESULTS_HTML,
      ),
      sectionHtml(
        'fixed',
        'form-fixed',
        'What it comes to as a fixed cost',
        'S3 bills a different amount each month. Budgets, grant lines, campus rates and storage-array purchases are fixed amounts. Here each approach’s total over the whole period becomes a fixed equivalent, with a band from the inputs nobody knows exactly: how much data arrives, how cold it is, how often it is read, what happens to prices.',
        railHtml(FIXED_GROUPS),
        FIXED_RESULTS_HTML,
      ),
      sectionHtml(
        'across',
        'form-across',
        'Across an institution’s labs',
        'An institution runs many labs under one payer account. Volume tiers are billed on all their bytes together, and labs that differ from their estimates in different directions partly cancel out: the total is surer than any one lab.',
        railHtml(ACROSS_GROUPS) + ACROSS_RAIL_EXTRA,
        ACROSS_RESULTS_HTML,
      ),
      sectionHtml(
        'recompute',
        'form-rc',
        'Keep a result, or recompute it',
        'Storage cost grows with age; recomputing is paid once. A result is worth keeping for another year while the chance it is needed, times the cost to regenerate it, is more than that year of storage.',
        railHtml(RC_GROUPS) + rcChips(),
        RC_RESULTS_HTML,
      ),
      ...contentSections(),
      sectionHtml(
        'export',
        'form-export',
        'Export to the AWS Pricing Calculator',
        'The AWS Pricing Calculator prices a steady month at list price; the explorer models a changing series over years, with discounts and price change. An estimate here is one approach, entered as one month or as one group per year, and beside it is every difference between the two figures and why.',
        railHtml(EXPORT_GROUPS),
        EXPORT_RESULTS_HTML,
      ),
      sectionHtml(
        'frombill',
        'form-bill',
        'From your bill',
        'What an account has actually paid for S3, month by month, read from its own billing files, and the explorer’s inputs fitted to it: how much data there is, how fast it arrives and grows, how cold it is and how often it comes back, and the same months replayed through the model to show how close the fit is.',
        BILL_RAIL_HTML,
        BILL_RESULTS_HTML,
      ),
    ],
    footer: [
      'Sources: the <a href="https://scttfrdmn.github.io/lab-storage-cost-model/">Lab Storage Cost Model</a> (the model this page ports and extends), <a href="https://aws.amazon.com/s3/pricing/">Amazon S3 pricing</a> (billing rules), the <a href="https://aws.amazon.com/blogs/aws/new-aws-price-list-api/">AWS Price List</a> (every S3 and EC2 on-demand rate, with its publication date), <a href="https://instances.vantage.sh/">Vantage EC2 instance pricing</a> (the Spot snapshot), <a href="https://aws.amazon.com/blogs/publicsector/data-egress-waiver-available-for-eligible-researchers-and-institutions/">AWS Global Data Egress Waiver</a>, <a href="https://cargoship.app/">CargoShip documentation</a>, <a href="https://github.com/scttfrdmn/lith">lith</a>, the <a href="https://calculator.aws/">AWS Pricing Calculator</a> (its S3 form and how it prices, as measured for the export).',
      'An estimate for discussion, not a quote. Check current prices before budgeting. Source and issues: <a href="https://github.com/scttfrdmn/lading">github.com/scttfrdmn/lading</a>.',
      {
        id: 'disclaimer',
        html: '<strong>Independent project.</strong> This explorer is not affiliated with, endorsed by or sponsored by Amazon Web Services, Inc. or its affiliates. Amazon Web Services, AWS, Amazon S3, Amazon S3 Glacier, Amazon EC2, AWS Pricing Calculator and AWS Billing and Cost Management are trademarks of Amazon.com, Inc. or its affiliates and are used here only to name the services being priced. Estimates exported to the AWS Pricing Calculator are made by this project from its own inputs; AWS has not reviewed them.',
      },
      'Copyright 2026 Scott Friedman. Licensed under the <a href="https://github.com/scttfrdmn/lading/blob/main/LICENSE">Apache License, Version 2.0</a>. Provided &ldquo;as is&rdquo;, without warranties or conditions of any kind, and with no representation that any figure is accurate, complete or current. See sections 7 and 8 of the License.',
      'Set in <a href="https://github.com/IBM/plex">IBM Plex</a>, copyright IBM Corp., under the SIL Open Font License 1.1 (<a href="fonts/LICENSE-ibm-plex-sans.txt">Sans</a>, <a href="fonts/LICENSE-ibm-plex-sans-condensed.txt">Sans Condensed</a>, <a href="fonts/LICENSE-ibm-plex-mono.txt">Mono</a>), served from this site.',
      'Data Exports Parquet files are read with <a href="https://github.com/hyparam/hyparquet">hyparquet</a>, under the MIT License (<a href="licenses/LICENSE-hyparquet.txt">license</a>), bundled with this site.',
    ],
  });

  $('domain').addEventListener('change', () => applyPreset($<HTMLSelectElement>('domain').value));
  for (const id of ['form-lab', 'form-rc']) {
    const form = $(id);
    form.addEventListener('input', () => {
      markCustom();
      render();
    });
    form.addEventListener('submit', (e) => e.preventDefault());
  }
  // The fixed-cost rail reads the lab; it is not part of a preset, so it leaves the picker alone.
  $('form-fixed').addEventListener('input', render);
  // The export rail reads the page; like the fixed-cost rail, it leaves the picker alone.
  $('form-export').addEventListener('input', render);
  $('form-export').addEventListener('submit', (e) => e.preventDefault());
  $('ex-download').addEventListener('click', () => exportDownload());
  $('ex-print').addEventListener('click', printSheet);
  $('bill-csv').addEventListener('click', () => bill('csv'));
  $('bill-year').addEventListener('click', () => bill('year'));
  $('bill-json').addEventListener('click', () => bill('json'));
  $('form-fixed').addEventListener('submit', (e) => e.preventDefault());
  // Portfolio rows: edits, add, remove, and saving the current inputs as a row.
  $('form-across').addEventListener('input', render);
  $('form-across').addEventListener('submit', (e) => e.preventDefault());
  $('pf-rows').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-rm]');
    if (!b || state.rows.length <= 1) return;
    state.rows = readRows().filter((_, i) => i !== Number(b.dataset['rm']));
    drawRows();
    render();
    $<HTMLButtonElement>('pf-add').focus();
  });
  $('pf-add').addEventListener('click', () => {
    const rows = readRows();
    const next = PRESETS.find((p) => !rows.some((r) => r.id === p.id)) ?? PRESETS[0];
    if (!next) return;
    state.rows = [...rows, { id: next.id, labs: 1 }];
    drawRows();
    render();
  });
  $('pf-save').addEventListener('click', () => {
    // Inputs from a bill keep the fit's ranges, for those still at their fitted values.
    const values = Object.fromEntries(PRESET_FIELD_IDS.map((k) => [k, state.lab[k] as Values[string]]));
    const fit = state.fit && Object.keys(billFitOverrides(state.fit, labPage(values))).length ? state.fit : null;
    const name = freshName(fit ? 'Bill' : 'Custom', state.saved);
    state.saved = [...state.saved, { name, base: state.basePreset, values, scenario: labScenario(values, state.basePreset, null, {}, fit), rc: rcPage(state.rc), ...(fit ? { fit } : {}) }];
    state.rows = [...readRows(), { id: name, labs: 1 }];
    drawRows();
    render();
  });
  wireSettings();
  wireBill();
  drawRows();
  for (const id of ['tv-it', 'tv-cs', 'tm-tb', 'tm-cost'])
    $(id).addEventListener('change', () => {
      renderTier();
      syncUrl();
    });
  // Open and closed groups are part of the URL; toggle does not bubble, so listen in capture.
  document.addEventListener('toggle', syncUrl, true);
  document.querySelectorAll<HTMLButtonElement>('[data-lab]').forEach((b) =>
    b.addEventListener('click', () => {
      const ex = examples.lab.find((e) => e.id === b.dataset['lab']);
      if (!ex) return;
      writeValues(LAB_GROUPS, labValuesFrom(ex.lab));
      state.fit = null;
      markCustom();
      render();
    }),
  );
  document.querySelectorAll<HTMLButtonElement>('[data-rc]').forEach((b) =>
    b.addEventListener('click', () => {
      const ex = examples.recompute[Number(b.dataset['rc'])];
      if (!ex) return;
      writeValues(RC_GROUPS, { res: ex.resource, count: ex.count, hours: ex.hours, outGB: ex.gb });
      markCustom();
      render();
    }),
  );
  const fromUrl = fromParams(readUrl());
  if (fromUrl) restore(fromUrl);
  else applyPreset(state.preset);
  let lastW = 0;
  new ResizeObserver(() => {
    const w = $('lab-chart').clientWidth;
    if (Math.abs(w - lastW) < 2) return;
    lastW = w;
    redrawLab();
    redrawFixed();
    redrawAcross();
    redrawRc();
  }).observe($('lab-chart'));
}
