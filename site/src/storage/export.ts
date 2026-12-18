// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Export (SPEC §3.1 item 9, §6.2): the scenario as an AWS Pricing Calculator estimate, and
 * beside it the reconciliation panel (#39): the explorer's figure, the calculator's, the
 * difference, and the reasons, itemized, with any line the calculator has no input for
 * listed with its cost.
 *
 * The calculator's figure is worked out here, from the same Price List rates and the
 * calculator's own rules as measured (packages/calc), since a static page cannot ask
 * calculator.aws. lading-calc enters the same file there and reads the real figure back.
 */
import {
  bcmEstimate,
  confirmedTriples,
  conservativeInputs,
  entrySheet,
  estimateFile,
  EXPORT_APPROACHES,
  FORM_MAP,
  labEstimate,
  portfolioEstimate,
  type BcmEstimate,
  type CalcEstimate,
  type Case,
  type DifferenceId,
  type ExportApproach,
  type ServiceKey,
  type Shape,
} from '@lading/calc';
import { scenarioParams, type LabScenario, type McResult, type Portfolio } from '@lading/model';
import { $, download, esc } from '../shell/dom.ts';
import type { Group, Values } from '../shell/fields.ts';
import { longDate, num, yrs } from '../shell/format.ts';
import { bcmMapping, DATES, rateFile } from './data.ts';
import SCRIPT from '../../public/lading-estimate.sh?raw';

const CONFIRMED = confirmedTriples(bcmMapping);

const NAME: Record<ExportApproach, string> = { std: 'Standard', it: 'Intelligent-Tiering', cs: 'CargoShip archives' };
const SERVICE: Record<ServiceKey, string> = {
  std: 'S3 Standard',
  it: 'S3 Intelligent-Tiering',
  cs: 'S3 Glacier Instant Retrieval and Deep Archive',
  replica: 'S3 Glacier Deep Archive, US West (Oregon)',
};
/** What each service holds, for the sheet's captions, whose Region is given beside it. */
const HOLDS: Record<ServiceKey, string> = {
  std: 'S3 Standard',
  it: 'S3 Intelligent-Tiering',
  cs: 'CargoShip archives in Glacier Instant Retrieval and Deep Archive',
  replica: 'the second copy, in Deep Archive',
};
/** The month field's ceiling: the longest horizon the storage rail allows, with room. */
const MAX_MONTH = 600;

export const EXPORT_GROUPS: Group[] = [
  {
    id: 'export',
    title: 'Estimate',
    as: 'plain',
    items: [
      {
        kind: 'seg',
        id: 'exScope',
        label: 'What to export',
        options: [
          ['lab', 'This lab'],
          ['portfolio', 'The portfolio'],
        ],
        value: 'lab',
        small: 'This lab: the storage section’s inputs. The portfolio: the rows under “Across an institution’s labs”, one group per row, as a run rate.',
      },
      {
        kind: 'select',
        id: 'exApproach',
        label: 'S3 approach',
        options: EXPORT_APPROACHES.map((a) => [a, NAME[a]] as const),
        value: 'it',
        small: 'One approach per estimate, as the calculator holds one bill.',
      },
      {
        kind: 'block',
        id: 'ex-lab',
        when: (v) => v['exScope'] !== 'portfolio',
        items: [
          {
            kind: 'seg',
            id: 'exShape',
            label: 'Shape',
            options: [
              ['run-rate', 'Run rate'],
              ['by-year', 'By year'],
            ],
            value: 'run-rate',
            small: 'The calculator prices a steady month. Run rate: one month of the series. By year: one group per year, each that year’s average month, so the 12-month figures add up to the whole period.',
          },
          {
            kind: 'seg',
            id: 'exCase',
            label: 'Case',
            options: [
              ['base', 'Base'],
              ['conservative', 'Conservative'],
            ],
            value: 'base',
            small: 'Conservative: the Monte Carlo draw nearest the upper end of the band, with its inputs. The calculator cannot show a band, so the estimate’s description states it. The band settings and seed are the fixed-cost section’s.',
          },
        ],
      },
      {
        kind: 'block',
        id: 'ex-month',
        when: (v) => v['exScope'] === 'portfolio' || v['exShape'] !== 'by-year',
        items: [
          {
            kind: 'number',
            id: 'exMonth',
            label: 'Month to enter',
            min: 1,
            max: MAX_MONTH,
            step: 1,
            value: NaN,
            inputmode: 'numeric',
            small: 'Blank: the last month data arrives, where the bill is largest before the hold. Any month of the period can be entered instead.',
          },
        ],
      },
      { kind: 'note', id: 'ex-month-note' },
    ],
  },
];

export const EXPORT_RESULTS_HTML = `
<div class="results">
  <div class="block">
    <div class="stats">
      <div class="stat"><span class="k">Explorer, a month</span><span class="v" id="ex-model"></span><span class="bd" id="ex-model-b"></span></div>
      <div class="stat"><span class="k">AWS Pricing Calculator, a month</span><span class="v" id="ex-calc"></span><span class="bd" id="ex-calc-b"></span></div>
      <div class="stat"><span class="k">Difference</span><span class="v" id="ex-diff"></span><span class="bd" id="ex-diff-b"></span></div>
    </div>
    <p class="outcome" id="ex-summary"></p>
    <p class="cap" id="ex-status" aria-live="polite"></p>
  </div>
  <div class="block">
    <h3>Why the figures differ</h3>
    <div class="scroll"><table id="ex-recon"></table></div>
    <p class="cap" id="ex-recon-cap"></p>
  </div>
  <div class="block">
    <h3>Lines with no calculator input</h3>
    <div id="ex-skipped"></div>
  </div>
  <div class="block">
    <h3>What the estimate holds</h3>
    <div class="scroll"><table id="ex-groups"></table></div>
    <p class="cap" id="ex-groups-cap"></p>
  </div>
  <div class="block" id="ex-sheet-block">
    <h3>Manual entry sheet</h3>
    <p>For entering the estimate by hand, without <code>lading-calc</code>: each service’s values in the order the calculator’s S3 form asks for them, under the labels it shows. Its total should come to the calculator figure above.</p>
    <div class="chips"><button type="button" class="chip" id="ex-print">Print the entry sheet</button></div>
    <details class="sheet-d" id="ex-sheet-d"><summary>Show the entry sheet</summary><div id="ex-sheet"></div></details>
  </div>
  <div class="block" id="ex-bill">
    <h3>Bill of lading</h3>
    <p>The storage section’s run as files for a spreadsheet, or for checking the page’s numbers: the inputs and the publication dates of the rates, then one row for each month, approach and line item, with its quantity, rate, price index, discount and cost. The rows add up to the totals in the bars. The by-year file sums each line over each year.</p>
    <div class="chips">
      <button type="button" class="chip" id="bill-csv">Download CSV by month</button>
      <button type="button" class="chip" id="bill-year">Download CSV by year</button>
      <button type="button" class="chip" id="bill-json">Download JSON</button>
    </div>
    <p class="cap">Every approach the storage section shows, at its base case. Nothing leaves the browser.</p>
  </div>
  <div class="block">
    <h3>Take it to the calculator</h3>
    <p>The estimate file holds every value to type into calculator.aws, in the order its S3 form asks for them, and the figures above. <code>lading-calc</code> enters it in the calculator as a person would, at a person’s pace, saves it in the browser, reads the calculator’s own figures back and prints this reconciliation beside them. It publishes nothing unless given <code>--share</code>, which saves the estimate on AWS and prints its share link.</p>
    <div class="chips"><button type="button" class="chip" id="ex-download">Download lading-estimate.json</button></div>
    <p class="cap">From a clone of <a href="https://github.com/scttfrdmn/lading">the repository</a>: <code>npm ci</code>, <code>npx playwright install chromium</code>, then <code>npx lading-calc lading-estimate.json</code>. The file holds no account ID or credential; its description carries this page’s URL, so the estimate leads back here.</p>
  </div>
  <div class="block" id="ex-bcm-block">
    <h3>At your own account’s rates</h3>
    <p>For a lab’s run rate, the same file also holds the usage lines of a workload estimate in AWS Billing and Cost Management, which prices them at your account’s own rates. <code>lading-estimate.sh</code> (bash, the AWS CLI v2 and jq) creates the estimate with the credentials your shell already has. It posts the lines, waits for AWS to price them, and prints AWS’s figure beside lading’s. With <code>--after-discounts</code> it makes a second estimate at your discounts, which checks the EDP and PPA sliders against your agreement. Workload estimates are free, but AWS allows an account 50 a month, and deleting one does not give it back. The script reads your account ID to fill each line and never prints or saves it. Without the script, import a calculator.aws share link, such as one above, into the console’s Pricing Calculator.</p>
    <div class="stats" id="ex-bcm"></div>
    <div class="scroll"><table id="ex-bcm-lines"></table></div>
    <p class="cap" id="ex-bcm-cap"></p>
    <div class="chips"><button type="button" class="chip" id="ex-script">Download lading-estimate.sh</button></div>
    <details id="ex-script-d"><summary>The script</summary><pre id="ex-script-text"></pre></details>
  </div>
</div>`;

/** Dollars to the cent, as the calculator shows them. */
export const usd = (v: number): string => (v < 0 ? '−' : '') + '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signed = (v: number): string => (Math.abs(v) < 0.005 ? usd(0) : (v > 0 ? '+' : '') + usd(v));

/** What each cause is, on this page's terms; the amounts come from the estimate. */
function why(id: DifferenceId, e: CalcEstimate): string {
  switch (id) {
    case 'discount':
      return 'EDP and PPA discounts entered under Account: the public calculator prices at list';
    case 'priceChange':
      return 'Price change per year: the calculator prices every month at today’s rates';
    case 'notEntered':
      return 'Lines the calculator has no input for, listed below';
    case 'tiers':
      return e.case === 'portfolio'
        ? 'Volume tiers: the calculator tiers each group’s entry on its own usage, not on the payer account’s pooled bytes'
        : e.shape === 'by-year'
          ? 'Volume tiers, applied by the calculator to each year’s average month rather than to each month'
          : 'Volume tiers, applied by the calculator to the estimate’s own usage';
    case 'shares':
      return 'Intelligent-Tiering tier shares, which the form takes as whole percents';
    case 'transfer':
      return 'The Multipath Resilience charge the calculator adds to replication transfer to US West (Oregon)';
    case 'overhead':
      return 'Deep Archive’s per-object overhead: the calculator counts whole objects and tiers the 8 KB at Standard on its own';
    case 'rounding':
      return 'Rounding: object counts, whole requests, each service to the cent';
  }
}

export type ExportInputs = {
  /** The storage section's scenario and, once the pool returns them, its bands. */
  s: LabScenario;
  mc?: McResult;
  /** The picker: a preset id, or "custom". */
  preset: string;
  portfolio: Portfolio;
  /** The page's address, with its state, for the estimate's description. */
  url: string;
};

/** `months`: the length of the period, for the run rate's "month m of M". */
type Built = { ok: true; e: CalcEstimate; bcm?: BcmEstimate; months: number; note: string } | { ok: false; why: string };

/** The estimate the rail describes, or why there is none yet. */
export function buildExport(v: Values, x: ExportInputs): Built {
  const approach = (EXPORT_APPROACHES as readonly string[]).includes(String(v['exApproach'])) ? (String(v['exApproach']) as ExportApproach) : 'it';
  const asked = Number(v['exMonth']);
  const month = Number.isInteger(asked) && asked >= 1 ? asked : undefined;
  if (v['exScope'] === 'portfolio') {
    const rows = x.portfolio.rows.map((r) => ({ id: r.id, labs: r.labs, params: scenarioParams(r.scenario, r.scenario.lab) }));
    const longest = Math.max(...rows.map((r) => 12 * (r.params.years + r.params.hold)));
    const m = month === undefined ? undefined : Math.min(month, longest);
    const e = portfolioEstimate({ rows, approach, enterprise: x.portfolio.enterprise ?? false, priceChange: x.portfolio.priceChange.base / 100, url: x.url, ...(m !== undefined ? { month: m } : {}) }, rateFile);
    return { ok: true, e, months: longest, note: m !== undefined && m !== month ? `The longest row runs ${num(longest)} months, so month ${num(longest)} is entered.` : '' };
  }
  const shape: Shape = v['exShape'] === 'by-year' ? 'by-year' : 'run-rate';
  const c: Case = v['exCase'] === 'conservative' ? 'conservative' : 'base';
  let inputs: { params: ReturnType<typeof scenarioParams>; priceChange: number; band?: string };
  if (c === 'base') inputs = { params: scenarioParams(x.s, x.s.lab), priceChange: x.s.priceChange.base / 100 };
  else if (!x.mc) return { ok: false, why: 'The conservative case follows once the band is computed.' };
  else inputs = conservativeInputs(x.s, x.mc, approach);
  const M = 12 * (inputs.params.years + inputs.params.hold);
  const m = shape === 'by-year' || month === undefined ? undefined : Math.min(month, M);
  const e = labEstimate(
    { preset: x.preset, approach, shape, case: c, params: inputs.params, priceChange: inputs.priceChange, url: x.url, ...(m !== undefined ? { month: m } : {}), ...(inputs.band ? { band: inputs.band } : {}) },
    rateFile,
  );
  // The in-console estimate: a lab's run rate (SPEC §6.3).
  const bcm = shape === 'run-rate' ? bcmEstimate({ preset: x.preset, approach, params: inputs.params, ...(e.month !== undefined ? { month: e.month } : {}) }, rateFile, CONFIRMED) : undefined;
  return { ok: true, e, ...(bcm ? { bcm } : {}), months: M, note: m !== undefined && m !== month ? `The period is ${num(M)} months, so month ${num(M)} is entered.` : '' };
}

let last: CalcEstimate | null = null;
let lastBcm: BcmEstimate | null = null;

/** The panel for the estimate the rail describes. */
export function renderExport(v: Values, x: ExportInputs): void {
  const b = buildExport(v, x);
  $('ex-month-note').textContent = b.ok ? b.note : '';
  // A blank month shows the one it stands for.
  $<HTMLInputElement>('exMonth').placeholder = b.ok && b.e.month !== undefined ? String(b.e.month) : '';
  const section = $('export');
  if (!b.ok) {
    last = null;
    for (const id of ['ex-model', 'ex-calc', 'ex-diff']) $(id).textContent = '…';
    for (const id of ['ex-model-b', 'ex-calc-b', 'ex-diff-b', 'ex-summary', 'ex-recon-cap', 'ex-groups-cap']) $(id).textContent = '';
    for (const id of ['ex-recon', 'ex-groups', 'ex-skipped', 'ex-sheet']) $(id).innerHTML = '';
    $<HTMLButtonElement>('ex-print').disabled = true;
    $('ex-status').textContent = b.why;
    $<HTMLButtonElement>('ex-download').disabled = true;
    section.dataset['ready'] = 'pending';
    return;
  }
  const e = b.e;
  last = e;
  const diff = e.expected.monthly - e.model.monthly;
  const pct = e.model.monthly > 0 ? (100 * diff) / e.model.monthly : 0;
  const years = e.shape === 'by-year' ? e.groups.length : 0;
  const twelve = years ? `over ${yrs(years)}` : 'over 12 months';

  $('ex-model').textContent = usd(e.model.monthly);
  $('ex-model-b').textContent = `${usd(e.model.twelveMonths)} ${twelve}`;
  $('ex-calc').textContent = usd(e.expected.monthly);
  $('ex-calc-b').textContent = `${usd(e.expected.twelveMonths)} ${twelve}`;
  $('ex-diff').textContent = signed(diff);
  $('ex-diff-b').textContent = `${pct >= 0 ? '+' : '−'}${num(Math.abs(pct), 1)}% of the explorer’s figure`;

  const what =
    e.case === 'portfolio'
      ? `the portfolio’s month ${num(e.month ?? 0)} of ${num(b.months)}, one group per row`
      : e.shape === 'run-rate'
        ? `month ${num(e.month ?? 0)} of ${num(b.months)} of this lab’s series`
        : `this lab, one group per year`;
  const band = e.description.match(/\d+% band of the total [^;]+/)?.[0];
  $('ex-summary').innerHTML =
    `Entered as <strong>${esc(e.name)}</strong>, ${what}, the AWS Pricing Calculator shows <strong>${usd(e.expected.monthly)} a month</strong> and <strong>${usd(e.expected.twelveMonths)}</strong> as its 12-month figure.` +
    (years ? ` That 12-month figure is the cost ${twelve}: the monthly total is a sum of yearly averages, not a run rate.` : '') +
    ` The explorer’s figure is ${usd(e.model.monthly)} a month; the difference, ${signed(diff)}, is itemized below.` +
    (band ? ` The calculator cannot show a band, so the description states it: ${esc(band)}.` : '');
  $('ex-status').innerHTML = `Calculator figures are what calculator.aws shows for the values entered, worked out here from the same Price List rates (S3 published ${longDate(DATES.s3)}) and the calculator’s rules as measured on ${longDate(FORM_MAP.measuredOn)}. <code>lading-calc</code> reads the calculator’s own figures back to check them.`;

  // The reconciliation, explorer to calculator.
  const rows = e.differences.map(
    (d) => `<tr data-cause="${d.id}"${Math.abs(d.monthly) < 0.005 ? ' class="nil"' : ''}><td>${esc(why(d.id, e))}</td><td class="r">${signed(d.monthly)}</td><td class="r">${signed(12 * d.monthly)}</td></tr>`,
  );
  $('ex-recon').innerHTML =
    `<thead><tr><th>From the explorer’s figure to the calculator’s</th><th class="r">A month</th><th class="r">12-month figure</th></tr></thead>` +
    `<tbody><tr data-cause="model"><td>The explorer’s figure</td><td class="r">${usd(e.model.monthly)}</td><td class="r">${usd(e.model.twelveMonths)}</td></tr>${rows.join('')}` +
    `<tr data-cause="calculator"><td><strong>The calculator’s figure</strong></td><td class="r"><strong>${usd(e.expected.monthly)}</strong></td><td class="r"><strong>${usd(e.expected.twelveMonths)}</strong></td></tr></tbody>`;
  $('ex-recon-cap').textContent =
    'Each line is one cause, calculator minus explorer, so the lines add up from the one figure to the other. ' +
    'Not in either figure: early-deletion minimums (90 days in Glacier Instant Retrieval, 180 in Deep Archive). The explorer does not charge them and the calculator has no input for them.';

  $('ex-skipped').innerHTML = e.notEntered.length
    ? `<table><thead><tr><th>Line</th><th>Why it is not entered</th><th class="r">Explorer’s cost, a month</th></tr></thead><tbody>${e.notEntered
        .map((n) => `<tr data-line="${esc(n.line)}"><td><code>${esc(n.line)}</code></td><td>${esc(n.reason)}</td><td class="r">${usd(n.monthly)}</td></tr>`)
        .join('')}</tbody></table>`
    : `<p>None: every line of ${esc(NAME[e.approach])} has an input in the calculator’s S3 form${e.approach === 'it' ? ', with re-warming entered through the tier shares as AWS bills it' : ''}.</p>`;

  $('ex-groups').innerHTML =
    `<thead><tr><th>Group</th><th>Services, with their Region</th><th class="r">Explorer, a month</th><th class="r">Calculator, a month</th></tr></thead><tbody>` +
    e.groups
      .map(
        (g) =>
          `<tr><td>${g.name === null ? 'The estimate’s top level' : esc(g.name)}</td><td>${g.services.map((s) => `${esc(SERVICE[s.key])}: ${usd(s.expected)}`).join('<br>')}</td><td class="r">${usd(g.model)}</td><td class="r">${usd(g.expected)}</td></tr>`,
      )
      .join('') +
    '</tbody>';
  $('ex-groups-cap').textContent =
    'Services are in US East (N. Virginia) unless named. Each service’s figure is to the cent, as the calculator shows it; the calculator’s total is their sum.';
  $('ex-sheet').innerHTML = sheetHtml(e);
  $<HTMLButtonElement>('ex-print').disabled = false;
  $<HTMLButtonElement>('ex-download').disabled = false;
  lastBcm = b.bcm ?? null;
  renderBcm(b.bcm);
  section.dataset['ready'] = 'ready';
}

const today = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** The manual entry sheet for an estimate (SPEC §6.4, #44), from the form map lading-calc fills from. */
export function sheetHtml(e: CalcEstimate, made = today()): string {
  const s = entrySheet(e);
  const grouped = s.groups.some((g) => g.name !== null);
  const steps = [
    `Open <a href="${esc(s.site)}">calculator.aws</a> and choose Create estimate.`,
    ...(grouped ? [`For each group below, on My Estimate choose Create group and give it the group’s name; the services added next go into it.`] : []),
    `For each service: choose Add service, pick the Region (the form opens on ${esc(s.defaultRegion)}), search for “Amazon S3” and choose Configure. Paste the description, set the switches, then enter each value in the order listed. Each service’s monthly figure at the foot of the form should match the one given here. Choose Save and view summary.`,
    `Choose Edit My Estimate and name the estimate <strong>${esc(s.name)}</strong>.`,
  ];
  const service = (x: (typeof s.groups)[number]['services'][number]) =>
    `<table class="sheet-t" data-service="${x.key}"><caption>Amazon S3 in ${esc(x.region)}, ${esc(HOLDS[x.key])}: should show <strong>${usd(x.expected)}</strong> a month</caption>` +
    `<tbody><tr><th scope="row">Region</th><td colspan="2">${esc(x.region)}</td></tr>` +
    `<tr><th scope="row">Description</th><td colspan="2" class="desc">${esc(x.description)}</td></tr>` +
    `<tr><th scope="row">Switch on</th><td colspan="2">${x.switchOn.map(esc).join(', ')}</td></tr>` +
    (x.switchOff.length ? `<tr><th scope="row">Switch off</th><td colspan="2">${x.switchOff.map(esc).join(', ')}</td></tr>` : '') +
    x.rows.map((r) => `<tr><th scope="row">${esc(r.label)}<br><small>${esc(r.heading)}</small></th><td class="v">${esc(r.value)}</td><td>${r.how === 'pick' ? 'pick' : 'type'}</td></tr>`).join('') +
    '</tbody></table>';
  return (
    `<h4>Entry sheet: ${esc(s.name)}</h4>` +
    `<p class="cap">Made ${longDate(made)}. Field labels, their order, the switches and the Regions are as calculator.aws showed them on ${longDate(s.observed)}; a nightly check compares them with the live form. Rates: S3 published ${longDate(DATES.s3)}.</p>` +
    `<ol class="steps">${steps.map((x) => `<li>${x}</li>`).join('')}</ol>` +
    s.groups
      .map((g) => `<section class="sheet-g">${g.name !== null ? `<h5>Group ${esc(g.name)}: should show ${usd(g.expected)} a month</h5>` : ''}${g.services.map(service).join('')}</section>`)
      .join('') +
    `<p>The estimate should come to <strong>${usd(s.expected.monthly)} a month</strong> and <strong>${usd(s.expected.twelveMonths)}</strong> as its 12-month figure.</p>`
  );
}

/** Prints the entry sheet alone: opened, with everything else on the page hidden from print. */
export function printSheet(): void {
  const d = $<HTMLDetailsElement>('ex-sheet-d');
  const wasOpen = d.open;
  d.open = true;
  document.body.classList.add('print-sheet');
  window.addEventListener(
    'afterprint',
    () => {
      document.body.classList.remove('print-sheet');
      d.open = wasOpen;
    },
    { once: true },
  );
  window.print();
}

/** The file for the estimate on show; `made` is the reader's own calendar day. */
export function exportDownload(now = new Date()): void {
  if (!last) return;
  download('lading-estimate.json', JSON.stringify(estimateFile(last, rateFile, today(now), lastBcm ?? undefined), null, 2) + '\n');
}

/** lading-estimate.sh, as the page shows it. */
export function scriptDownload(): void {
  download('lading-estimate.sh', SCRIPT, 'text/x-shellscript');
}

/** The in-console part: what BCM should show, and each usage line. */
function renderBcm(b: BcmEstimate | undefined): void {
  $('ex-script-text').textContent = SCRIPT;
  if (!b) {
    $('ex-bcm').innerHTML = '';
    $('ex-bcm-lines').innerHTML = '';
    $('ex-bcm-cap').textContent = 'The workload estimate covers one lab’s run rate. Choose This lab and Run rate above to add it to the file.';
    return;
  }
  const skipped = b.notExported.reduce((t, n) => t + n.cost, 0);
  $('ex-bcm').innerHTML =
    `<div class="stat"><div class="v" id="ex-bcm-expected">${usd(b.bcmExpected)}</div><div class="l">BCM should show a month, at list (BEFORE_DISCOUNTS)</div></div>` +
    `<div class="stat"><div class="v">${usd(b.expectedCost)}</div><div class="l">lading’s figure at list, month ${num(b.month)}</div></div>` +
    `<div class="stat"><div class="v">${num(b.lines.length)}</div><div class="l">usage lines</div></div>`;
  $('ex-bcm-lines').innerHTML =
    `<thead><tr><th>Key</th><th>Service</th><th>Usage type</th><th>Operation</th><th class="r">Amount</th></tr></thead><tbody>` +
    b.lines.map((l) => `<tr><td>${esc(l.key)}</td><td>${esc(l.serviceCode)}</td><td><code>${esc(l.usageType)}</code></td><td>${l.operation ? `<code>${esc(l.operation)}</code>` : ''}</td><td class="r">${num(l.amount, 2)}</td></tr>`).join('') +
    '</tbody>';
  $('ex-bcm-cap').textContent =
    `From lading’s ${usd(b.expectedCost)}: ${skipped ? `less ${usd(skipped)} for ${b.notExported.map((n) => n.line).join(', ')}, which no usage type carries, ` : ''}` +
    `and ${signed(b.tiers)} because BCM prices each line whole at the tier its quantity reaches, where a bill graduates through the tiers (measured, rates/bcm-mapping.json). ` +
    'Amounts are in each usage type’s Price List unit: GB-Mo, GB, requests or objects.';
}
