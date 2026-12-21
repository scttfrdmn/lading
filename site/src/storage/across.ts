// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * "Across an institution's labs" (SPEC §3.1 item 5, §4.6): rows of domain presets or
 * saved scenarios, each with a number of labs, under one payer account. Each row's fixed
 * equivalents with bands, the institution total with its band, the total with volume
 * tiers priced per lab beside the aggregate, the pooling measure, and each domain's
 * recompute count. The bands come from the worker pool; nothing shows a figure before
 * they arrive, since every figure here is a portfolio run.
 */
import type { BillFit } from './billfit.ts';
import {
  rcPageValues,
  rcParamsFromPage,
  recompute,
  type Band,
  type LabScenario,
  type Portfolio,
  type PortfolioBands,
  type RcPageValues,
} from '@lading/model';
import { $, esc } from '../shell/dom.ts';
import { drawIntervals, type IntervalConfig, type IntervalRow } from '../shell/hcharts.ts';
import { mathHtml } from '../shell/math.ts';
import type { Group, Values } from '../shell/fields.ts';
import { money, num, yrs } from '../shell/format.ts';
import { PRESETS, RESOURCES, presetIndex, rates } from './data.ts';
import { FIXED_APPROACHES } from './fixed.ts';
import { LAB } from './lab.ts';
import { labScenario } from './scenario.ts';

const NAME: Record<(typeof FIXED_APPROACHES)[number], string> = { std: 'Standard', it: 'Intelligent-Tiering', cs: 'CargoShip archives' };

/** A row: a preset by id, or a saved scenario by name, and its number of labs. */
export type AcrossRow = { id: string; labs: number };
/**
 * A scenario saved from the page's current inputs: the storage rail's lab values and the
 * preset they started from (which together give its ranges), and its recompute job.
 */
/** A scenario saved as a portfolio row: "Custom N", or "Bill N" when it carries a fit to a bill (#120). */
export type SavedScenario = { name: string; base: string; values: Values; scenario: LabScenario; rc: RcPageValues; fit?: BillFit };

export const ACROSS_GROUPS: Group[] = [
  {
    id: 'across',
    title: 'Across domains',
    as: 'plain',
    items: [
      {
        kind: 'select',
        id: 'pfApproach',
        label: 'S3 approach',
        options: FIXED_APPROACHES.map((a) => [a, NAME[a]] as const),
        value: 'it',
      },
      {
        kind: 'check',
        id: 'pfEnterprise',
        label: 'Under an enterprise payer account already above 500 TB',
        value: false,
        small: 'Every lab bills Standard and the Frequent tier at the top rate. Without it, the volume tiers are priced on all the labs’ bytes together, as one payer account is billed.',
      },
    ],
  },
];

export const defaultRows = (): AcrossRow[] => PRESETS.map((p) => ({ id: p.id, labs: 1 }));

const nameOf = (id: string, saved: readonly SavedScenario[]) => PRESETS.find((p) => p.id === id)?.name ?? saved.find((s) => s.name === id)?.name ?? id;

/** The row editor: one domain select and lab count per row, with add and remove. */
export function rowsHtml(rows: readonly AcrossRow[], saved: readonly SavedScenario[]): string {
  const options = (sel: string) =>
    PRESETS.map((p) => `<option value="${esc(p.id)}"${p.id === sel ? ' selected' : ''}>${esc(p.name)}</option>`).join('') +
    saved.map((s) => `<option value="${esc(s.name)}"${s.name === sel ? ' selected' : ''}>${esc(s.name)}</option>`).join('');
  return rows
    .map(
      (r, i) =>
        `<div class="pf-row" data-i="${i}"><select id="pf-d-${i}" aria-label="Domain, row ${i + 1}">${options(r.id)}</select><input type="number" id="pf-n-${i}" min="1" step="1" value="${r.labs}" inputmode="numeric" aria-label="Labs in row ${i + 1}"><button type="button" class="rm" data-rm="${i}" aria-label="Remove row ${i + 1}, ${esc(nameOf(r.id, saved))}"${rows.length === 1 ? ' disabled' : ''}>×</button></div>`,
    )
    .join('');
}

export const ACROSS_RAIL_EXTRA = `
<div class="field">
  <span class="lab" id="pf-rows-l">Domains and number of labs</span>
  <div class="pf-rows" id="pf-rows" role="group" aria-labelledby="pf-rows-l"></div>
  <div class="chips">
    <button type="button" class="chip" id="pf-add">Add a domain</button>
    <button type="button" class="chip" id="pf-save">Add the current inputs as a row</button>
    <button type="button" class="chip" id="pf-import">Add rows from a settings file…</button>
    <input type="file" id="pf-file" accept=".json,application/json" aria-label="Settings file to add as portfolio rows" hidden>
  </div>
  <div class="settings-note" id="pf-import-note" role="status" aria-live="polite"></div>
  <small id="pf-rows-s">Each lab is drawn on its own; the price change is drawn once and shared. The band settings and seed are the fixed-cost section’s.</small>
</div>`;

export function readRows(): AcrossRow[] {
  return [...document.querySelectorAll<HTMLElement>('#pf-rows .pf-row')].map((e) => {
    const i = e.dataset['i'] ?? '0';
    const labs = Math.round(Number($<HTMLInputElement>(`pf-n-${i}`).value));
    return { id: $<HTMLSelectElement>(`pf-d-${i}`).value, labs: Number.isFinite(labs) && labs >= 1 ? labs : 1 };
  });
}

/** Rows → the model's portfolio. Preset rows use the preset's own values and ranges. */
export function portfolioOf(rows: readonly AcrossRow[], saved: readonly SavedScenario[], v: Values): Portfolio {
  return {
    rows: rows.map((r) => {
      const s = saved.find((x) => x.name === r.id);
      const p = PRESETS.find((x) => x.id === r.id);
      const scenario: LabScenario = s ? s.scenario : labScenario({ ...(p?.lab ?? {}) } as Values, r.id, null);
      return { id: r.id, scenario, labs: r.labs };
    }),
    enterprise: Boolean(v['pfEnterprise']),
    priceChange: presetIndex.priceChangePerYear,
  };
}

export const ACROSS_RESULTS_HTML = `
<div class="results">
  <div class="block">
    <p class="outcome" id="pf-summary"></p>
    <p class="outcome" id="pf-pooling"></p>
    <p class="outcome" id="pf-tiers"></p>
    <div id="pf-math"></div>
    <p class="cap" id="pf-status" aria-live="polite"></p>
  </div>
  <div class="block">
    <h3>Per TB-year of peak capacity, by domain</h3>
    <div class="hchart" id="pf-intervals"></div>
    <p class="cap" id="pf-intervals-cap"></p>
  </div>
  <div class="block">
    <h3>By domain</h3>
    <div class="scroll"><table id="pf-table"></table></div>
    <p class="cap" id="pf-table-cap"></p>
  </div>
</div>`;

const band = (b: Band | null | undefined) => (b ? `<br><span class="bd">${money(b.lower)}–${money(b.upper)}</span>` : '');
const cell = (b: Band | null | undefined) => `<td class="r">${b ? money(b.base) + band(b) : 'n/a'}</td>`;
const times = (n: number) => (n < 0.1 ? String(Number(n.toPrecision(1))) : n < 10 ? n.toFixed(1) : num(Math.round(n)));

/** Recomputes that cost as much as storing the row's result, in Instant Retrieval and Deep Archive. */
function rcCount(id: string, saved: readonly SavedScenario[], rc: Values): string {
  const s = saved.find((x) => x.name === id),
    p = PRESETS.find((x) => x.id === id);
  const page = { horizon: Number(rc['horizon']), spot: rc['price'] === 'spot' };
  const values = s ? { ...s.rc, ...page } : p ? rcPageValues(p, page) : null;
  if (!values) return 'n/a';
  const o = recompute(rcParamsFromPage(values), RESOURCES, rates);
  return `${times(o.times.gir)} · ${times(o.times.da)}`;
}

let intervalCfg: IntervalConfig | null = null;
export function redrawAcross(): void {
  if (intervalCfg) drawIntervals($('pf-intervals'), intervalCfg);
}

export function renderAcross(v: Values, rows: readonly AcrossRow[], saved: readonly SavedScenario[], rc: Values, b: PortfolioBands | null): void {
  const a = (FIXED_APPROACHES as readonly string[]).includes(String(v['pfApproach'])) ? (String(v['pfApproach']) as (typeof FIXED_APPROACHES)[number]) : 'it';
  const labs = rows.reduce((s, r) => s + r.labs, 0);
  const domains = new Set(rows.map((r) => r.id)).size;
  $('across').dataset['bands'] = b ? 'ready' : 'pending';
  if (!b) {
    $('pf-status').textContent = 'Computing the portfolio…';
    for (const id of ['pf-summary', 'pf-pooling', 'pf-tiers', 'pf-intervals-cap', 'pf-math']) $(id).textContent = '';
    $('pf-intervals').innerHTML = '';
    intervalCfg = null;
    return;
  }
  const conf = Math.round(b.confidence * 100) + '%';
  const inst = b.institution[a];
  const flat = inst.flatAnnual,
    peak = inst.perTBYrPeak,
    total = inst.total;
  $('pf-summary').innerHTML =
    `Across ${num(labs)} ${labs === 1 ? 'lab' : 'labs'} in ${domains} ${domains === 1 ? 'domain' : 'domains'}, over ${yrs(b.months / 12)}, S3 ${esc(NAME[a])} comes to a flat <strong>${flat ? money(flat.base) : 'n/a'} a year</strong>` +
    (flat ? ` (${money(flat.lower)}–${money(flat.upper)} at ${conf})` : '') +
    (peak ? `, or <strong>${money(peak.base)} per TB-year of peak capacity</strong> (${money(peak.lower)}–${money(peak.upper)}).` : '.');
  const pool = b.pooling[a];
  $('pf-pooling').innerHTML =
    pool === null
      ? ''
      : `The institution’s band is <strong>${Math.round(pool * 100)}% as wide</strong>, relative to its median, as a typical single lab’s: each lab is drawn on its own, so their surprises partly cancel.${labs === 1 ? ' With one lab there is nothing to pool.' : ''}`;
  const per = b.perLabTiers[a];
  if (total && per) {
    const saving = per.base - total.base;
    $('pf-tiers').innerHTML =
      Math.abs(saving) < 0.005
        ? `Pricing the volume tiers on all the labs together or on each lab alone gives the same total, ${money(total.base)}.`
        : `With the volume tiers priced on all the labs’ bytes together, as one payer account is billed, the total is <strong>${money(total.base)}</strong>; priced lab by lab it would be ${money(per.base)}, ${money(saving)} (${num((saving / per.base) * 100, 1)}%) more.`;
  } else $('pf-tiers').textContent = '';

  const lo = Math.round(((1 - b.confidence) / 2) * 100),
    hi = Math.round(((1 + b.confidence) / 2) * 100);
  $('pf-math').innerHTML = mathHtml(
    'pf',
    '<ul>' +
      `<li>Each lab is drawn on its own from its row’s ranges (${num(b.draws)} draws, seed ${b.seed}); the price change per year is drawn once per draw and shared by every lab.</li>` +
      '<li>S3 Standard and Frequent Access volume tiers are priced each month on the bytes of all labs together, as one payer account is billed; each row carries its share pro rata to its bytes. The per-lab total prices each lab’s bytes on their own.</li>' +
      `<li>A row’s flat annual budget = its labs’ total ÷ its horizon in years; per TB-year at peak = that total ÷ (its peak TB × its years). The institution runs to the longest horizon, ${yrs(b.months / 12)}; months after a row’s horizon cost it nothing.</li>` +
      `<li>Pooling = (P${hi} − P${lo}) ÷ median of the institution total, over the lab-weighted mean of the same for one lab of each row${pool === null ? '' : `: ${num(pool, 2)}`}.</li>` +
      '</ul>',
  );
  const H = yrs(Number(rc['horizon']));
  const trs = b.rows
    .map((r, i) => {
      const e = r.bands[a];
      return `<tr data-row="${i}"><td>${esc(nameOf(r.id, saved))}</td><td class="r">${num(r.labs)}</td>${cell(e.flatAnnual)}${cell(e.perTBYrPeak)}<td class="r">${rcCount(r.id, saved, rc)}</td></tr>`;
    })
    .join('');
  $('pf-table').innerHTML =
    `<thead><tr><th>Domain</th><th class="r">Labs</th><th class="r">Flat annual budget</th><th class="r">Per TB-year at peak</th><th class="r">Recomputes, ${H}</th></tr></thead>` +
    `<tbody>${trs}</tbody>` +
    `<tfoot><tr data-row="institution"><td><b>Institution</b></td><td class="r">${num(labs)}</td>${cell(flat)}${cell(peak)}<td class="r"></td></tr></tfoot>`;
  const outside = [...b.rows.map((r) => r.bands[a]), inst].some((e) => [e.flatAnnual, e.perTBYrPeak].some((x) => x && (x.base < x.lower || x.base > x.upper)));
  $('pf-table-cap').textContent =
    `Base values with the band from ${conf} of draws beneath. A row’s figures are for all its labs; per-TB figures are the same for one lab or many. ` +
    `Recomputes: how many recomputes of the domain’s result cost as much as storing it ${H}, in Glacier Instant Retrieval · Deep Archive, as in the keep-or-recompute section.` +
    (outside
      ? ' Where a base value sits outside its band, the ranges reach further toward one end than the other, and the sum of several independent labs gathers around their average outcome rather than around everything at its base value.'
      : '');
  $('pf-status').textContent = `Bands from ${num(b.draws)} draws, seed ${b.seed}.`;

  // Interval plot: each domain's band on one axis, per TB so domains of any size compare.
  const hue = LAB.find((L) => L.k === a)?.color ?? 'var(--ref)';
  const iv = (name: string, x: Band | null, strong: boolean): IntervalRow[] =>
    x
      ? [
          {
            name,
            lower: x.lower,
            upper: x.upper,
            median: x.median,
            base: x.base,
            color: strong ? 'var(--ink)' : hue,
            strong,
            tip: [`Band: ${money(x.lower)}–${money(x.upper)} (${conf} of draws)`, `Median: ${money(x.median)}`, `Base: ${money(x.base)}`],
          },
        ]
      : [];
  const ivRows = [...b.rows.flatMap((r) => iv(`${nameOf(r.id, saved)}${r.labs > 1 ? ` × ${num(r.labs)}` : ''}`, r.bands[a].perTBYrPeak, false)), ...iv('Institution', peak, true)];
  intervalCfg = ivRows.length ? { label: `S3 ${NAME[a]} cost per TB-year of peak capacity for each domain and the institution, with bands`, rows: ivRows } : null;
  if (intervalCfg) drawIntervals($('pf-intervals'), intervalCfg);
  else $('pf-intervals').innerHTML = '';
  $('pf-intervals-cap').textContent =
    `Each line runs across the band from ${conf} of draws; the dot is the median and the tick the base value. ` +
    'Per TB-year of capacity at peak, so domains of different sizes share one axis.'
}
