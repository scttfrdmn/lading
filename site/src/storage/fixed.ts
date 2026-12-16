// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * "What it comes to as a fixed cost" (SPEC §3.1 item 4, §4.5): each approach's total
 * over the horizon as fixed equivalents, with the band from the uncertain inputs. Built
 * like the keep-or-recompute workbench: stat tiles, a count sentence, a three-way
 * decision sentence and a table by approach, with a fixed price in the role the
 * recompute plays there. The base figures are exact and show at once; the bands follow
 * from the worker pool.
 */
import {
  compareFixed,
  crossingMonth,
  cumulative,
  equivalents,
  fixedPurchase,
  labEquivalents,
  type Band,
  type Confidence,
  type Envelope,
  type EquivalentKey,
  type Equivalents,
  type LabParams,
  type LabResult,
  type LabScenario,
  type OneAtATime,
  tornado,
  type UncertainInput,
  type McOptions,
  type McResult,
  type OnPremResult,
} from '@lading/model';
import { drawChart, legend, type ChartConfig, type Series } from '../shell/chart.ts';
import { $, esc } from '../shell/dom.ts';
import { drawTornado, type TornadoConfig } from '../shell/hcharts.ts';
import type { Group, Values } from '../shell/fields.ts';
import { dur, mos, money, num, tb, yrs } from '../shell/format.ts';
import { FILE_SIZES } from './fields.ts';
import { LAB } from './lab.ts';

/** The approaches the section compares (SPEC §4.5 "Table by approach"). */
export const FIXED_APPROACHES = ['std', 'it', 'cs'] as const;
type FixedApproach = (typeof FIXED_APPROACHES)[number];
const NAME: Record<FixedApproach, string> = { std: 'Standard', it: 'Intelligent-Tiering', cs: 'CargoShip archives' };
const color = (a: FixedApproach) => LAB.find((L) => L.k === a)?.color ?? 'var(--ref)';
const ONPREM_COLOR = 'var(--s4)';
export const DEFAULT_SEED = 1;
/** The generator takes 32-bit seeds; capping there also keeps a seed from ever reading as a 12-digit account ID in a shared URL. */
export const MAX_SEED = 4294967295;

export const FIXED_GROUPS: Group[] = [
  {
    id: 'fixed',
    title: 'Fixed-cost equivalent',
    as: 'plain',
    items: [
      {
        kind: 'select',
        id: 'fxApproach',
        label: 'S3 approach',
        options: FIXED_APPROACHES.map((a) => [a, NAME[a]] as const),
        value: 'it',
        small: 'The approach the tiles and sentences describe. The table shows all of them.',
      },
      {
        kind: 'range',
        id: 'fxPrice',
        label: 'Fixed price to compare',
        min: 0,
        max: 500,
        step: 5,
        value: 0,
        out: (v) => (v === 0 ? 'none' : '$' + v + ' / TB-yr'),
        small: 'Per TB-year of capacity, as a storage array or a campus service is priced. Leave at $0 for the thresholds alone.',
      },
      {
        kind: 'seg',
        id: 'fxConf',
        label: 'Band',
        options: [
          ['80', '80% of draws'],
          ['90', '90% of draws'],
        ],
        value: '80',
        small: 'The share of Monte Carlo draws inside the band: 80% runs from the 10th to the 90th percentile.',
      },
    ],
  },
  {
    id: 'fxadv',
    title: 'Advanced',
    as: 'details',
    summary: (v) => (Number(v['fxRate']) > 0 ? `discounted at ${num(Number(v['fxRate']), 1)}% a year` : 'nominal') + `, seed ${String(v['fxSeed'])}`,
    items: [
      {
        kind: 'range',
        id: 'fxRate',
        label: 'Discount rate for the upfront equivalent',
        min: 0,
        max: 10,
        step: 0.5,
        value: 0,
        out: (v) => (v === 0 ? 'none' : num(v, 1) + '% / yr'),
        small: 'At 0 the upfront equivalent is the plain total. A higher rate counts later bills for less, as a one-time purchase would be compared.',
      },
      {
        kind: 'number',
        id: 'fxSeed',
        label: 'Random seed',
        min: 1,
        max: MAX_SEED,
        step: 1,
        value: DEFAULT_SEED,
        inputmode: 'numeric',
        small: 'The same seed and inputs give the same band. Change it to see how much the band moves from one set of draws to the next.',
      },
    ],
  },
];

export const FIXED_RESULTS_HTML = `
<div class="results">
  <div class="block">
    <div class="stats">
      <div class="stat"><span class="k">Flat annual budget</span><span class="v" id="fx-flat"></span><span class="bd" id="fx-flat-b"></span></div>
      <div class="stat"><span class="k">Per TB-year of capacity at peak</span><span class="v" id="fx-peak"></span><span class="bd" id="fx-peak-b"></span></div>
      <div class="stat"><span class="k">Per TB-year of data stored</span><span class="v" id="fx-stored"></span><span class="bd" id="fx-stored-b"></span></div>
    </div>
    <p class="outcome" id="fx-count"></p>
    <p class="outcome" id="fx-decision"></p>
    <p class="cap" id="fx-status" aria-live="polite"></p>
  </div>
  <div class="block">
    <h3>Cumulative spend</h3>
    <div class="legend" id="fx-legend"></div>
    <div class="chart" id="fx-chart"></div>
    <p class="cap" id="fx-chart-cap"></p>
  </div>
  <div class="block">
    <h3>What moves it most</h3>
    <div class="hchart" id="fx-tornado"></div>
    <p class="cap" id="fx-tornado-cap"></p>
  </div>
  <div class="block">
    <h3>By approach</h3>
    <div class="scroll"><table id="fx-table"></table></div>
    <p class="cap" id="fx-table-cap"></p>
  </div>
  <div class="block">
    <h3>Worst case</h3>
    <p id="fx-envelope"></p>
  </div>
</div>`;

export function mcOptions(v: Values): McOptions {
  const seed = Math.min(MAX_SEED, Math.max(1, Math.round(Number(v['fxSeed']))));
  return { seed: Number.isFinite(seed) ? seed : DEFAULT_SEED, confidence: (Number(v['fxConf']) / 100) as Confidence, discountRate: Number(v['fxRate']) / 100 };
}

const confText = (v: Values) => `${String(v['fxConf'])}%`;
const bandText = (b: Band | null | undefined, conf: string) => (b ? `${money(b.lower)}–${money(b.upper)} at ${conf} · median ${money(b.median)}` : '');
const PENDING = 'band: computing…';

/**
 * What the section draws on: the storage run, the one-at-a-time runs and envelope (exact,
 * quick, so drawn at once), and the bands once the pool returns them.
 */
export type FixedInputs = { p: LabParams; o: LabResult; op: OnPremResult | null; s: LabScenario; oat: OneAtATime; env: Envelope; mc?: McResult };

const fileLabel = (v: number) => {
  const l = FILE_SIZES.find(([k]) => k === v)?.[1] ?? num(v) + ' KB';
  const cut = l.indexOf(' (');
  return cut < 0 ? l : l.slice(0, cut);
};

/** The uncertain inputs as the rail names them, and their values as it shows them. */
const INPUT: Record<UncertainInput, [string, (v: number) => string]> = {
  backlog: ['Existing data migrated', (v) => tb(v)],
  tbYr: ['New data per year', (v) => tb(v) + ' a year'],
  growth: ['Growth in new data', (v) => num(v) + '% a year'],
  cold: ['Share untouched 6+ months', (v) => num(v) + '%'],
  reread: ['Older data restored per year', (v) => num(v, v < 10 && v % 1 ? 1 : 0) + '%'],
  wsReads: ['Full reads of the working set', (v) => num(v, v % 1 ? 1 : 0) + '× a year'],
  ratio: ['CargoShip compression', (v) => v.toFixed(2) + ' : 1'],
  expiredShare: ['Derived data deleted at expiry', (v) => num(v) + '%'],
  expire: ['Expiry age of derived data', (v) => mos(Math.round(v))],
  dup: ['Duplicates and old versions', (v) => num(v) + '%'],
  objKB: ['Typical file size', fileLabel],
  daYears: ['Deep Archive after', (v) => (v === 0 ? 'never' : yrs(v))],
  priceChange: ['S3 price change', (v) => (v > 0 ? '+' : '') + num(v) + '% a year'],
};
const at = (k: UncertainInput, v: number) => INPUT[k][1](v);

let chartCfg: ChartConfig | null = null,
  tornadoCfg: TornadoConfig | null = null;
export function redrawFixed(): void {
  if (chartCfg) drawChart($('fx-chart'), chartCfg);
  if (tornadoCfg) drawTornado($('fx-tornado'), tornadoCfg);
}

export function renderFixed(v: Values, x: FixedInputs): void {
  const a = (FIXED_APPROACHES as readonly string[]).includes(String(v['fxApproach'])) ? (String(v['fxApproach']) as FixedApproach) : 'it';
  const r = Number(v['fxRate']) / 100,
    price = Number(v['fxPrice']),
    conf = confText(v);
  const eq = labEquivalents(x.o, r);
  const opEq = x.op ? equivalents(x.op.monthly, x.o.stored, r) : null;
  const H = x.p.years + x.p.hold;
  const bands = x.mc?.bands[a];
  const e = eq[a];

  const tile = (id: string, val: number | null, key: EquivalentKey) => {
    $(id).textContent = val === null ? 'n/a' : money(val);
    $(`${id}-b`).textContent = x.mc ? bandText(bands?.[key], conf) : PENDING;
  };
  tile('fx-flat', e.flatAnnual, 'flatAnnual');
  tile('fx-peak', e.perTBYrPeak, 'perTBYrPeak');
  tile('fx-stored', e.perTBYrStored, 'perTBYrStored');

  const peakBand = bands?.perTBYrPeak ?? null;
  if (e.perTBYrPeak === null) $('fx-count').textContent = 'Nothing is stored under these inputs, so there is no fixed price per TB to compare.';
  else
    $('fx-count').innerHTML =
      `Over ${yrs(H)}, S3 ${esc(NAME[a])} for this lab costs as much as fixed storage at <strong>${money(e.perTBYrPeak)} per TB-year of peak capacity</strong>` +
      ` (${peakBand ? `${money(peakBand.lower)}–${money(peakBand.upper)} at ${conf}` : x.mc ? 'no band' : 'band computing'}), or a flat <strong>${money(e.flatAnnual)} a year</strong>.`;

  let decision = '';
  if (peakBand) {
    const L = money(peakBand.lower),
      C = money(peakBand.upper);
    if (price > 0) {
      const c = compareFixed(price, { lax: peakBand.lower, conservative: peakBand.upper });
      decision += `<strong>At $${price} per TB-year, ${c === 'fixed' ? `fixed storage costs less than S3 ${esc(NAME[a])}` : c === 's3' ? `S3 ${esc(NAME[a])} costs less` : 'it depends on which end the data falls toward'}.</strong> `;
    }
    decision += `Fixed storage priced below ${L}/TB-yr costs less than S3 even if the lab's data behaves at the lax end. Between ${L} and ${C}, it depends on which end the data falls toward. Above ${C}, S3 costs less even at the conservative end.`;
  } else if (e.perTBYrPeak !== null && !x.mc) decision = 'The thresholds follow once the band is computed.';
  $('fx-decision').innerHTML = decision;

  // Table by approach, with on-prem when it is entered.
  const purchase = price > 0 && e.peakTB > 0 ? fixedPurchase(price, e.peakTB, H * 12) : null;
  const cell = (val: number | null, b: Band | null | undefined) =>
    `<td class="r">${val === null ? 'n/a' : money(val)}${x.mc && b ? `<br><span class="bd">${money(b.lower)}–${money(b.upper)}</span>` : ''}</td>`;
  const reach = (monthly: number[]) => {
    if (purchase === null) return '<td class="r">n/a</td>';
    const m = crossingMonth(cumulative(monthly), purchase);
    return `<td class="r">${m === null ? 'beyond ' + yrs(H) : dur(m)}</td>`;
  };
  const row = (key: string, name: string, sw: string, q: Equivalents, b: Partial<Record<EquivalentKey, Band | null>> | undefined, monthly: number[]) =>
    `<tr data-approach="${key}"><td><span class="sw" style="background:${sw}"></span>${esc(name)}</td>${cell(q.flatAnnual, b?.flatAnnual)}${cell(q.upfront, b?.upfront)}${cell(q.perTBYrStored, b?.perTBYrStored)}${cell(q.perTBYrPeak, b?.perTBYrPeak)}${reach(monthly)}</tr>`;
  const rows = FIXED_APPROACHES.map((k) => row(k, NAME[k], color(k), eq[k], x.mc?.bands[k], x.o[k].monthly));
  if (x.op && opEq) rows.push(row('onprem', 'On-prem build-up', ONPREM_COLOR, opEq, x.mc?.onPrem, x.op.monthly));
  $('fx-table').innerHTML =
    `<thead><tr><th>Approach</th><th class="r">Flat annual budget</th><th class="r">Upfront equivalent${r > 0 ? ` at ${num(r * 100, 1)}%` : ''}</th><th class="r">Per TB-year stored</th><th class="r">Per TB-year at peak</th><th class="r">Spend reaches the fixed purchase after</th></tr></thead>` +
    `<tbody>${rows.join('')}</tbody>`;
  $('fx-table-cap').textContent =
    (x.mc ? `Each figure is the base value with the band from ${conf} of draws beneath it. ` : '') +
    (purchase === null
      ? 'Enter a fixed price in the rail to see when each approach’s cumulative spend reaches the same capacity bought outright.'
      : `The fixed purchase is capacity for the ${tb(e.peakTB)} peak at $${price} per TB-year for ${yrs(H)}: ${money(purchase)}, the analogue of one recompute in the keep-or-recompute section.`);

  // Cumulative spend, with bands, against the fixed purchase and the flat equivalent.
  const M = x.o.M;
  const ref = purchase ?? e.upfront;
  const series: Series[] = FIXED_APPROACHES.map((k) => {
    const cb = x.mc?.bands[k].cumulative;
    return {
      name: NAME[k],
      color: color(k),
      values: cumulative(x.o[k].monthly),
      ...(cb ? { band: { at: cb.months.map((m) => m - 1), lower: cb.lower, upper: cb.upper } } : {}),
    };
  });
  if (x.op) {
    const cb = x.mc?.onPrem?.cumulative;
    series.push({ name: 'On-prem build-up', color: ONPREM_COLOR, values: cumulative(x.op.monthly), ...(cb ? { band: { at: cb.months.map((m) => m - 1), lower: cb.lower, upper: cb.upper } } : {}) });
  }
  series.push({ name: purchase === null ? `${NAME[a]} bought upfront` : `Fixed purchase at $${price}/TB-yr`, color: 'var(--ref)', dash: true, values: Array.from({ length: M }, () => ref) });
  series.push({ name: `Flat ${money(e.flatAnnual)} a year`, color: 'var(--ref)', dash: 'dot', values: Array.from({ length: M }, (_, j) => (e.flatAnnual * (j + 1)) / 12) });
  const xt: ChartConfig['xticks'] = [];
  for (let yv = 1; yv <= H; yv++) xt.push({ i: yv * 12 - 1, label: String(yv) });
  chartCfg = { n: M, series, xticks: xt, xlabel: 'End of year', label: `Cumulative spend by approach against the fixed purchase of ${money(ref)}`, tipTitle: (j) => 'Month ' + (j + 1) };
  legend($('fx-legend'), series);
  drawChart($('fx-chart'), chartCfg);
  $('fx-chart-cap').textContent =
    'Read it as the recompute chart is read: where a line crosses the dashed one, the S3 bill has reached the fixed amount. ' +
    (purchase === null ? `Without a price to compare, the dashed line is ${NAME[a]}’s total bought upfront. ` : '') +
    `The dotted line spends the flat annual budget evenly. ${x.mc ? `Shaded: the band from ${conf} of draws, at each year end.` : 'The bands follow.'}`;

  // Tornado: which input moves the per-TB-at-peak equivalent most.
  const t = tornado(x.s, x.oat, a, 'perTBYrPeak');
  // Inputs whose two ends round to the same figure are left out: a bar nobody can see says nothing.
  const moving = t.swings.filter((w) => w.atLax !== null && w.atConservative !== null && money(w.atLax) !== money(w.atConservative));
  if (t.base === null || !moving.length) {
    tornadoCfg = null;
    $('fx-tornado').innerHTML = '';
    $('fx-tornado-cap').textContent = 'No input moves it by a cent under these values.';
  } else {
    tornadoCfg = {
      label: `How far each input moves S3 ${NAME[a]}’s cost per TB-year of peak capacity between its lax and conservative ends`,
      base: t.base,
      color: color(a),
      rows: moving.map((w) => ({
        name: INPUT[w.input][0],
        atLax: w.atLax as number,
        atConservative: w.atConservative as number,
        tip: [`Lax: ${at(w.input, w.lax)} gives ${money(w.atLax as number)}`, `Conservative: ${at(w.input, w.conservative)} gives ${money(w.atConservative as number)}`],
      })),
    };
    drawTornado($('fx-tornado'), tornadoCfg);
    const still = t.swings.length - moving.length;
    $('fx-tornado-cap').textContent =
      `Each bar moves one input from its lax end (lighter) to its conservative end (solid), every other input at base (${money(t.base)}, the line). ` +
      `Per TB-year of capacity at peak, for S3 ${NAME[a]}; longest first, so the top row is the number worth measuring first.` +
      (still ? ` ${still} ${still === 1 ? 'input moves' : 'inputs move'} it by less than a cent and ${still === 1 ? 'is' : 'are'} left out.` : '');
  }

  // The envelope: a worst case, not a confidence level.
  const env = x.env[a];
  $('fx-envelope').innerHTML =
    env.perTBYrPeak.value !== null
      ? `Not a confidence level. With every uncertain input at whichever end of its range raises the cost, all at once, S3 ${esc(NAME[a])} comes to <strong>${money(env.perTBYrPeak.value)} per TB-year of peak capacity</strong>, or ${money(env.flatAnnual.value ?? NaN)} a year. No draw has to land there; it is the edge of what the ranges allow.`
      : 'No worst case: nothing is stored under these inputs.';

  $('fx-status').textContent = x.mc ? `Bands from ${num(x.mc.draws)} draws, seed ${x.mc.seed}.` : 'Computing bands…';
  $('fixed').dataset['bands'] = x.mc ? 'ready' : 'pending';
}
