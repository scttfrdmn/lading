// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * "Keep a result, or recompute it": the reference's recompute workbench (SPEC §3.1
 * item 6), with the reference's sentences, table and log-scale chart.
 */
import { recompute, rcParamsFromPage, type RcBands, type RcPageValues, type RcResult, type StorageClass } from '@lading/model';
import { drawChart, legend, type ChartConfig } from '../shell/chart.ts';
import { $, esc } from '../shell/dom.ts';
import { mathHtml } from '../shell/math.ts';
import type { Values } from '../shell/fields.ts';
import { dur, longDate, money, num, yrs } from '../shell/format.ts';
import { DATES, RESOURCES, rates } from './data.ts';
import { rcMath } from './math.ts';

export const CLS: { k: StorageClass; name: string; color: string; minM?: number }[] = [
  { k: 'std', name: 'S3 Standard', color: 'var(--s1)' },
  { k: 'it', name: 'Intelligent-Tiering, never read', color: 'var(--s2)' },
  { k: 'gir', name: 'Glacier Instant Retrieval', color: 'var(--s3)', minM: 3 },
  { k: 'da', name: 'Glacier Deep Archive', color: 'var(--s4)', minM: 6 },
];

const BASE = RESOURCES[0];
const baseUnit = (BASE?.name ?? 'vCPU').replace(/ \(.*\)$/, '');

export const RC_RESULTS_HTML = `
<div class="results">
  <div class="block">
    <div class="stats">
      <div class="stat"><span class="k">Cost to recompute</span><span class="v" id="rc-cost"></span></div>
      <div class="stat"><span class="k">Per TB of result</span><span class="v" id="rc-pertb"></span></div>
      <div class="stat"><span class="k">${esc(baseUnit)}-hours per TB</span><span class="v" id="rc-units"></span></div>
    </div>
    <p class="outcome" id="rc-count"></p>
    <p class="outcome" id="rc-outcome"></p>
    <div id="rc-math"></div>
    <p class="cap" id="rc-status" aria-live="polite"></p>
  </div>
  <div class="block">
    <h3>By storage class</h3>
    <div class="scroll"><table id="rc-table"></table></div>
  </div>
  <div class="block">
    <h3>Cumulative cost of keeping this result</h3>
    <div class="legend" id="rc-legend"></div>
    <div class="chart" id="rc-chart"></div>
    <p class="cap">Log scale. Where a line crosses the dashed one, storage has cost as much as one recompute.</p>
  </div>
</div>`;

export function rcPage(v: Values): RcPageValues {
  return {
    res: String(v['res']),
    count: Number(v['count']),
    hours: Number(v['hours']),
    gb: Number(v['outGB']),
    p1: Number(v['p1']),
    decay: Number(v['decay']),
    horizon: Number(v['horizon']),
    spot: v['price'] === 'spot',
  };
}

let rcCfg: ChartConfig | null = null;
export const keepText = (n: number) => (n >= 15 ? '15 years or more' : yrs(n));
export const timesText = (n: number) => (n < 0.1 ? String(Number(n.toPrecision(1))) : n < 10 ? n.toFixed(1) : num(Math.round(n)));

/** A keep period with its band, "2 (1–3) years", in whole years as the bands are. */
function keepBand(n: number, b: RcBands['keep'][StorageClass] | undefined): string {
  if (!b || (b.lower === n && b.upper === n)) return keepText(n);
  const y = (k: number) => (k >= 15 ? '15+' : String(k));
  return `${y(n)} (${y(b.lower)}–${y(b.upper)}) years`;
}

/** Renders the workbench; with bands, counts and keep periods carry their ranges (SPEC §4.5). */
export function renderRc(v: Values, bands?: RcBands): RcResult {
  const page = rcPage(v),
    p = rcParamsFromPage(page);
  const res = RESOURCES.find((x) => x.id === p.res) ?? (BASE as (typeof RESOURCES)[number]);
  const o = recompute(p, RESOURCES, rates);
  const { R, keep, times } = o;
  const kb = (k: StorageClass) => keepBand(keep[k], bands?.keep[k]);
  const xb = (k: StorageClass) => timesText(times[k]) + (bands ? ` (${timesText(bands.times[k].lower)}–${timesText(bands.times[k].upper)})` : '');
  $('count-l').textContent = res.unit + 's';
  $('price-s').textContent =
    (p.spot && res.spot == null ? 'No Spot price for this instance; on demand is used. ' : '') +
    '$' +
    (o.price < 1 ? o.price.toFixed(4) : o.price.toFixed(2)) +
    ' per ' +
    res.unit +
    '-hour' +
    (o.useSpot ? `, from the Spot snapshot of ${longDate(DATES.spot)}. A rerun cannot count on a Spot price.` : '.');
  $('rc-cost').textContent = money(R);
  $('rc-pertb').textContent = money(o.perTB);
  $('rc-units').textContent = num(o.units >= 100 ? Math.round(o.units / 10) * 10 : o.units, o.units >= 100 ? 0 : 1);
  let out: string;
  if (keep.da === 0) out = 'Under these inputs, a year of even the coldest storage costs more than the expected recompute. <strong>Delete after use and recompute on request.</strong>';
  else if (keep.gir === 0)
    out = 'Instant-access storage costs more than the expected recompute from the first year. <strong>Keep for ' + kb('da') + ' in Glacier Deep Archive</strong> (hours to restore), then delete and recompute on request.';
  else if (keep.da > keep.gir)
    out = '<strong>Keep with instant access for ' + kb('gir') + '</strong>, move to Glacier Deep Archive until year ' + (keep.da >= 15 ? '15 or later' : keep.da) + ', then delete and recompute on request.';
  else out = '<strong>Keep for ' + kb('gir') + '</strong> in a cold class with instant access. Storage stays below the expected recompute cost for that long.';
  $('rc-outcome').innerHTML = out;
  $('rc-math').innerHTML = mathHtml('rc', rcMath(p, o, res));
  const xf = timesText;
  let cnt: string;
  if (times.gir < 1)
    cnt =
      'Over ' + yrs(p.H) + ', storing this result costs less than a single recompute in any class (' + xb('gir') + ' of one in Glacier Instant Retrieval, ' + xb('da') + ' in Deep Archive). <strong>Keep it with instant access.</strong>';
  else if (times.da < 1)
    cnt =
      'Over ' +
      yrs(p.H) +
      ', storing this result in Glacier Deep Archive costs ' +
      xb('da') +
      ' of one recompute, and in Glacier Instant Retrieval as much as <strong>' +
      xb('gir') +
      ' recomputes</strong>. Fewer than about ' +
      Math.ceil(times.gir) +
      ' expected uses in that time: Deep Archive. More: keep it with instant access.';
  else
    cnt =
      'Over ' +
      yrs(p.H) +
      ', storing this result costs as much as <strong>' +
      xb('gir') +
      ' recomputes</strong> in Glacier Instant Retrieval and <strong>' +
      xb('da') +
      '</strong> in Glacier Deep Archive. Fewer than about ' +
      Math.ceil(times.da) +
      ' expected uses in that time: recompute each time. Between ' +
      Math.ceil(times.da) +
      ' and ' +
      Math.ceil(times.gir) +
      ': Deep Archive. More than about ' +
      Math.ceil(times.gir) +
      ': keep it with instant access.';
  $('rc-count').innerHTML = cnt;
  const rows = CLS.map((c) => {
    const be = o.breakeven[c.k],
      y1 = o.y1[c.k],
      y2 = o.y2[c.k];
    const yc = Math.abs(y1 - y2) < 1e-9 ? money(y1) : money(y1) + ' first, then ' + money(y2);
    const bt = dur(be) + (c.minM && be < c.minM ? ' (billed to the ' + c.minM * 30 + '-day minimum)' : '');
    return `<tr data-class="${c.k}"><td><span class="sw" style="background:${c.color}"></span>${esc(c.name)}</td><td class="r">${yc}</td><td class="r">${bt}</td><td class="r">${xf(times[c.k])}×${bands ? `<br><span class="bd">${xf(bands.times[c.k].lower)}–${xf(bands.times[c.k].upper)}×</span>` : ''}</td><td class="r">${keep[c.k] === 0 && (!bands || bands.keep[c.k].upper === 0) ? 'none' : kb(c.k)}</td></tr>`;
  }).join('');
  $('rc-table').innerHTML = `<thead><tr><th>Storage class</th><th class="r">Storing it for a year</th><th class="r">Storage equals one recompute after</th><th class="r">Recomputes equal to storing it for ${yrs(p.H)}</th><th class="r">Keep period under the reuse rule</th></tr></thead><tbody>${rows}</tbody>`;
  const series = CLS.map((c) => ({ name: c.name, color: c.color, values: o.series[c.k] }));
  series.push({ name: 'Recompute once', color: 'var(--ref)', dash: true, values: Array.from({ length: 120 }, () => R) } as (typeof series)[number] & { dash: boolean });
  const xt: ChartConfig['xticks'] = [];
  for (let y = 1; y <= 10; y++) xt.push({ i: y * 12 - 1, label: String(y) });
  rcCfg = {
    n: 120,
    log: true,
    series,
    xticks: xt,
    xlabel: 'Age of the result (years)',
    label: 'Cumulative storage cost by class against the cost of one recompute',
    tipTitle: (j) => {
      const mo = j + 1;
      return mo < 12 ? mo + ' months' : mo % 12 === 0 ? yrs(mo / 12) : Math.floor(mo / 12) + ' y ' + (mo % 12) + ' m';
    },
  };
  legend($('rc-legend'), series);
  drawChart($('rc-chart'), rcCfg);
  $('rc-status').textContent = bands
    ? `Ranges in brackets: ${Math.round(bands.confidence * 100)}% of ${num(bands.draws)} draws over reuse, decay, rerun hours and the price a rerun pays (seed ${bands.seed}; set under the fixed-cost equivalent).`
    : 'Computing ranges…';
  $('recompute').dataset['bands'] = bands ? 'ready' : 'pending';
  return o;
}

export function redrawRc(): void {
  if (rcCfg) drawChart($('rc-chart'), rcCfg);
}

