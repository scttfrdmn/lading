// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * "Storage bill for a growing lab": the reference's storage workbench (SPEC §3.1 item 3,
 * §3.2). The results column is always fully shown: summary sentence, conditional notes,
 * total bars with per-TB-year sub-lines, ceiling line, monthly chart with the dashed
 * list-price estimate, "where the bytes sit" panels and "where the money goes" table.
 * Wording and arithmetic follow the reference's renderLab.
 */
import { labParamsFromPage, onPrem, simLab, type Approach, type LabParams, type LabPageValues, type LabResult, type OnPremResult, PAGE_KEYS } from '@lading/model';
import { drawChart, legend, type ChartConfig } from '../shell/chart.ts';
import { $, esc } from '../shell/dom.ts';
import { mathHtml } from '../shell/math.ts';
import type { Values } from '../shell/fields.ts';
import { axisMoney, money, num, rate, tb, yrs } from '../shell/format.ts';
import { rates } from './data.ts';
import { onPremValues, usesOnPrem } from './fields.ts';
import { approachMath, onPremMath } from './math.ts';

export const LAB: { k: Approach; name: string; short: string; color: string; dash?: boolean }[] = [
  { k: 'naive', name: 'Final size × Standard list price × whole horizon', short: 'List-price estimate', color: 'var(--ref)', dash: true },
  { k: 'std', name: 'S3 Standard, billed on what is stored', short: 'Standard', color: 'var(--s1)' },
  { k: 'it', name: 'Intelligent-Tiering, files uploaded as they are', short: 'Intelligent-Tiering', color: 'var(--s2)' },
  { k: 'cs', name: 'CargoShip archives in Glacier Instant Retrieval', short: 'CargoShip archives', color: 'var(--s3)' },
  { k: 'campus', name: 'Campus storage rate on the stored volume', short: 'Campus rate', color: 'var(--s4)' },
];

/** The storage rail's lab inputs, by name, in page units. */
export function labPage(v: Values): LabPageValues {
  const page: LabPageValues = {};
  for (const k of PAGE_KEYS) if (typeof v[k] === 'number') page[k] = v[k] as number;
  return page;
}

/** Page values of the storage rail → the model's lab inputs. */
export function labParams(v: Values): LabParams {
  return { ...labParamsFromPage(labPage(v)), enterprise: Boolean(v['enterprise']), replica: Boolean(v['replica']) };
}

export const LAB_RESULTS_HTML = `
<div class="results">
  <p class="summary" id="lab-summary"></p>
  <p class="cap" id="lab-calc"></p>
  <p class="note" id="lab-note" hidden></p>
  <div class="block">
    <h3 id="lab-bars-title">Total over the period</h3>
    <div class="bars" id="lab-bars"></div>
    <p class="cap" id="lab-onprem" hidden></p>
    <p class="cap" id="lab-ceiling"></p>
  </div>
  <div class="block">
    <h3>Monthly bill as the data accumulates</h3>
    <div class="legend" id="lab-legend"></div>
    <div class="chart" id="lab-chart"></div>
    <p class="cap" id="lab-chart-cap">The dashed line is the usual estimate: final size at the Standard list price, charged from the first month. It counts storage alone, with no requests, so file size does not move it.</p>
  </div>
  <div class="block">
    <div class="head">
      <h3>Where the bytes sit</h3>
      <div class="segs">
        <div class="seg small" role="radiogroup" aria-label="Approach shown">
          <input type="radio" name="tierview" id="tv-it" value="it" checked><label for="tv-it">Intelligent-Tiering</label>
          <input type="radio" name="tierview" id="tv-cs" value="cs"><label for="tv-cs">CargoShip archives</label>
        </div>
        <div class="seg small" role="radiogroup" aria-label="Measure shown">
          <input type="radio" name="tiermeasure" id="tm-tb" value="tb" checked><label for="tm-tb">Bytes</label>
          <input type="radio" name="tiermeasure" id="tm-cost" value="cost"><label for="tm-cost">Monthly cost</label>
        </div>
      </div>
    </div>
    <div class="multi" id="tier-multi"></div>
    <p class="cap" id="tier-cap"></p>
  </div>
  <div class="block">
    <h3>Where the money goes</h3>
    <div class="scroll"><table id="lab-table"></table></div>
    <p class="cap">Each column sums the lines of that kind; every line, with its quantity, rate and source, is under “Show the math” beneath its bar above.</p>
  </div>
</div>`;

type TierPanel = { name: string; rate: string; color: string; tb: number[]; cost: number[] };
let labCfg: ChartConfig | null = null;
let tierCfgs: { xt: ChartConfig['xticks']; n: number; it: TierPanel[]; cs: TierPanel[]; p: LabParams } | null = null;

const CHART_CAP = 'The dashed line is the usual estimate: final size at the Standard list price, charged from the first month. It counts storage alone, with no requests, so file size does not move it.';
const ONPREM = { name: 'On-prem build-up on the stored volume', color: 'var(--s4)' };

/** Renders the results column; returns the run so other sections can reuse it. */
export function renderLab(v: Values): { p: LabParams; o: LabResult; op: OnPremResult | null } {
  const p = labParams(v),
    o = simLab(p, rates),
    opv = usesOnPrem(v) ? onPremValues(v) : null,
    op = opv ? onPrem(opv, o.stored) : null,
    oc = simLab({ ...p, reread: 12 }, rates);
  const nv = o.naive.total,
    pct = (x: number) => Math.round((x / nv) * 100) + '%',
    H = p.years + p.hold;
  let s = '';
  s +=
    (p.backlog > 0 ? 'Starting with <strong>' + tb(p.backlog) + '</strong> and adding ' : 'Adding ') +
    tb(p.tbYr) +
    ' a year' +
    (p.growth > 0 ? ' (growing ' + Math.round(p.growth * 100) + '% a year)' : '') +
    ', the lab holds <strong>' +
    tb(o.peakTB) +
    '</strong> after ' +
    yrs(p.years);
  if (p.derived > 0) s += ' before derived data expires';
  if (p.hold > 0) s += ', then keeps it for ' + yrs(p.hold) + ' more';
  s +=
    '. Final size at the Standard list price for the whole ' +
    yrs(H) +
    ' comes to <strong>' +
    money(nv) +
    '</strong>. Billed month by month on what is stored, the same data costs <strong>' +
    money(o.it.total) +
    '</strong> in Intelligent-Tiering (' +
    pct(o.it.total) +
    ' of that estimate) and <strong>' +
    money(o.cs.total) +
    '</strong> as CargoShip archives (' +
    pct(o.cs.total) +
    ').';
  $('lab-summary').innerHTML = s;
  const note = $('lab-note');
  if (o.tiny) {
    note.hidden = false;
    note.textContent =
      'At this file size Intelligent-Tiering never moves the data to a cheaper tier, so it bills the same as Standard. Packing the files into larger archives is what makes them eligible for a colder class.';
  } else if (p.objKB <= 1024) {
    note.hidden = false;
    note.textContent =
      'At this file size the per-object monitoring fee is a visible share of the Intelligent-Tiering bill. Packed archives have about ' + num((rates.chunkMB * 1024) / p.objKB) + ' times fewer objects.';
  } else note.hidden = true;
  $('lab-bars-title').textContent = 'Total over ' + yrs(H) + (p.hold > 0 ? ' (' + yrs(p.years) + ' active, ' + yrs(p.hold) + ' held)' : '');
  const rows = LAB.filter((L) => L.k !== 'campus' || (p.campus > 0 && !usesOnPrem(v)));
  const maxv = Math.max(...rows.map((L) => o[L.k].total), op ? op.equivalents.total : 0);
  const fill = (total: number, color: string) => `<div class="track"><div class="fill" style="width:${Math.max(0.3, (total / maxv) * 100).toFixed(2)}%;background:${color}"></div></div>`;
  $('lab-bars').innerHTML = rows
    .map((L) => {
      const r = o[L.k],
        end = r.monthly[o.N - 1] as number,
        last = o.stored[o.N - 1] as number;
      let sub =
        L.k === 'naive'
          ? 'what the usual back-of-envelope figure assumes: storage alone on the final size, no requests or monitoring, so file size and reads do not move it'
          : pct(r.total) + ' of the estimate · ' + money(end) + ' a month at the end of the active period · ' + money((end * 12) / Math.max(last, 1e-9)) + ' per TB-year';
      if (p.hold > 0 && L.k !== 'naive') sub += ' · ' + money(r.tail) + ' of it in the ' + yrs(p.hold) + ' held';
      return `<div class="bar-row" data-approach="${L.k}"><span class="name">${esc(L.name)}</span><span class="amt">${money(r.total)}</span>${fill(r.total, L.color)}<span class="sub">${sub}</span>${mathHtml('lab-' + L.k, approachMath(o, L.k))}</div>`;
    })
    .join('') + (op ? onPremBar(op, p, o, nv, fill) : '');
  $('lab-ceiling').textContent =
    'Ceiling: if every byte older than 90 days were restored every month, Intelligent-Tiering would cost ' +
    money(oc.it.total) +
    ' and the CargoShip archives ' +
    money(oc.cs.total) +
    '. Intelligent-Tiering cannot exceed Standard plus its monitoring fee; the archive path can, because every byte read from Glacier Instant Retrieval is billed.' +
    (p.edp + p.ppa > 0 ? ' Figures include the ' + Math.round((1 - (1 - p.edp) * (1 - p.ppa)) * 100) + '% account discount.' : '');
  const xt: ChartConfig['xticks'] = [];
  for (let y = 1; y <= H; y++) xt.push({ i: y * 12 - 1, label: String(y) });
  const series = rows.map((L) => ({ name: L.short, color: L.color, dash: !!L.dash, values: o[L.k].monthly }));
  labCfg = { n: o.M, series, xticks: xt, xlabel: 'End of year', label: 'Monthly storage bill over time for each approach', tipTitle: (j) => 'Month ' + (j + 1) };
  legend($('lab-legend'), series);
  $('lab-chart-cap').textContent =
    CHART_CAP + (op ? ' The on-prem build-up is left out of this chart: each hardware purchase lands in a single month. Its total is above.' : '');
  drawChart($('lab-chart'), labCfg);
  const col = (a: number[][], i: number) => a.map((t) => t[i] as number);
  const gbMo = (x: number) => rate(x) + '/GB-mo';
  tierCfgs = {
    xt,
    n: o.M,
    p,
    it: [
      { name: 'Frequent Access', rate: gbMo(rates.std), color: 'var(--t1)', tb: col(o.itTiers, 0), cost: col(o.itCost, 0) },
      { name: 'Infrequent Access', rate: gbMo(rates.ia), color: 'var(--t2)', tb: col(o.itTiers, 1), cost: col(o.itCost, 1) },
      { name: 'Archive Instant Access', rate: gbMo(rates.aia), color: 'var(--t3)', tb: col(o.itTiers, 2), cost: col(o.itCost, 2) },
    ],
    cs: [
      { name: 'Glacier Instant Retrieval', rate: gbMo(rates.gir), color: 'var(--t2)', tb: col(o.csTiers, 0), cost: col(o.csCost, 0) },
      { name: 'Glacier Deep Archive', rate: gbMo(rates.da), color: 'var(--t3)', tb: col(o.csTiers, 1), cost: col(o.csCost, 1) },
    ],
  };
  renderTier();
  const cols =
    '<th>Approach</th><th class="r">Storage</th><th class="r">Monitoring</th><th class="r">Reads and restores</th><th class="r">Uploads</th>' +
    (p.hold > 0 ? '<th class="r">Of which held</th>' : '') +
    '<th class="r">Total</th>';
  const trs = rows
    .filter((L) => L.k !== 'naive')
    .map((L) => {
      const r = o[L.k];
      return `<tr data-approach="${L.k}"><td><span class="sw" style="background:${L.color}"></span>${esc(L.short)}</td><td class="r">${money(r.storage)}</td><td class="r">${money(r.monitoring)}</td><td class="r">${money(r.reread)}</td><td class="r">${money(r.put)}</td>${p.hold > 0 ? `<td class="r">${money(r.tail)}</td>` : ''}<td class="r"><b>${money(r.total)}</b></td></tr>`;
    })
    .join('');
  $('lab-table').innerHTML = `<thead><tr>${cols}</tr></thead><tbody>${trs}</tbody>`;
  const pending = $('lab-onprem');
  pending.hidden = !usesOnPrem(v) || op !== null;
  pending.textContent = 'On-prem build-up: enter all eight figures under Comparison to add it here.';
  return { p, o, op };
}

/** The on-prem build-up's bar: its total, and where the money sits by component. */
function onPremBar(op: OnPremResult, p: LabParams, o: LabResult, nv: number, fill: (t: number, c: string) => string): string {
  const total = op.equivalents.total,
    sum = (a: number[], from = 0) => a.slice(from).reduce((x, y) => x + y, 0),
    c = op.components,
    n = op.purchases.length;
  let sub =
    Math.round((total / nv) * 100) +
    '% of the estimate · ' +
    `${n === 1 ? 'one purchase' : n + ' purchases'} ${money(sum(c.purchase))} · support ${money(sum(c.support))} · staff ${money(sum(c.staff))} · power and space ${money(sum(c.powerSpace))}` +
    (op.equivalents.perTBYrStored === null ? '' : ' · ' + money(op.equivalents.perTBYrStored) + ' per TB-year stored');
  if (p.hold > 0) sub += ' · ' + money(sum(op.monthly, o.N)) + ' of it in the ' + yrs(p.hold) + ' held';
  return `<div class="bar-row" data-approach="onprem"><span class="name">${esc(ONPREM.name)}</span><span class="amt">${money(total)}</span>${fill(total, ONPREM.color)}<span class="sub">${sub}</span>${mathHtml('lab-onprem', onPremMath(op))}</div>`;
}

export function renderTier(): void {
  if (!tierCfgs) return;
  const which = ($<HTMLInputElement>('tv-cs').checked ? 'cs' : 'it') as 'it' | 'cs',
    cost = $<HTMLInputElement>('tm-cost').checked,
    p = tierCfgs.p,
    panels = tierCfgs[which];
  const host = $('tier-multi');
  host.innerHTML = panels
    .map((t, i) => {
      const last = t.tb[t.tb.length - 1] as number,
        lc = t.cost[t.cost.length - 1] as number;
      return `<div class="panel"><h4><span><span class="sw" style="background:${t.color}"></span>${esc(t.name)} <span class="cap">${t.rate}</span></span><span class="end">${tb(last)} · ${money(lc)}/mo at the end</span></h4><div class="chart" id="tier-p${i}"></div></div>`;
    })
    .join('');
  const cfgs = tierCfgs;
  panels.forEach((t, i) => {
    drawChart($(`tier-p${i}`), {
      n: cfgs.n,
      h: 150,
      xticks: cfgs.xt,
      xlabel: '',
      label: t.name + (cost ? ' monthly cost' : ' stored bytes') + ' over time',
      fmt: cost ? money : tb,
      axisFmt: cost ? axisMoney : (v) => num(v, v < 10 && v > 0 ? 1 : 0) + ' TB',
      tipTitle: (j) => 'Month ' + (j + 1),
      series: [{ name: t.name, color: t.color, area: true, values: cost ? t.cost : t.tb }],
    });
  });
  let tot = 0;
  const arr = panels.map((t) => {
    const v = cost ? t.cost : t.tb;
    const l = v[v.length - 1] as number;
    tot += l;
    return l;
  });
  tot = tot || 1e-9;
  $('tier-cap').textContent =
    'Each panel has its own scale, so the warm tiers stay visible. ' +
    (which === 'it'
      ? 'At the end, ' +
        Math.round(((arr[2] as number) / tot) * 100) +
        '% of the ' +
        (cost ? 'bill' : 'bytes') +
        ' is in Archive Instant Access. Migrated data enters at the Frequent tier and takes 90 days to reach it.' +
        (p.objKB < 128 ? ' At this file size nothing tiers, so everything is billed at the Standard rate.' : '')
      : 'Bytes are after compression (' +
        p.ratio.toFixed(1) +
        ':1). At the end, ' +
        Math.round(((arr[1] as number) / tot) * 100) +
        '% of the ' +
        (cost ? 'bill' : 'bytes') +
        ' is in Deep Archive' +
        (p.backlog > 0 && p.cold > 0 ? ', including the migrated data that was already cold at upload' : '') +
        '.');
}

/** Redraws the charts at the current width (the reference's ResizeObserver). */
export function redrawLab(): void {
  if (labCfg) drawChart($('lab-chart'), labCfg);
  renderTier();
}
