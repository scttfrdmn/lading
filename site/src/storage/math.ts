// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * The working behind each figure (SPEC §3.2, §4.2): the billing lines with their
 * quantities, rates, where each rate comes from and its publication date, discounts and
 * costs; the arithmetic of the fixed equivalents; the recompute cost; and the ranges the
 * bands draw from, with their sources.
 */
import type { Approach, Equivalents, LabResult, LabScenario, McResult, OnPremKey, OnPremResult, Range, RcParams, RcResult, Resource, UncertainLabKey } from '@lading/model';
import { esc } from '../shell/dom.ts';
import { longDate, money, num, rate, tb, yrs } from '../shell/format.ts';
import { rateFile, rates, spot } from './data.ts';
import { inputAt, inputName, onPremAt, onPremName } from './inputs.ts';

const offerDate = (serviceCode: string, region: string) => rateFile.offers.find((o) => o.serviceCode === serviceCode && o.region === region)?.publicationDate;
const tierName = (i: number) => {
  const t = rates.stdTiers;
  const from = (t[i]?.[0] ?? 0) / 1024,
    to = t[i + 1] ? (t[i + 1]?.[0] ?? 0) / 1024 : null;
  return to === null ? `over ${tb(from)}` : from === 0 ? `first ${tb(to)}` : `next ${tb(to - from)}`;
};

/** A billing line's name, from its stable id. */
export function lineName(id: string): string {
  const t = /\.t(\d)$/.exec(id);
  const tier = t ? `, ${tierName(Number(t[1]) - 1)}` : '';
  const base = id.replace(/\.t\d$/, '');
  const names: Record<string, string> = {
    'naive.storage': 'Standard list price on the final size, every month; storage alone, no requests',
    'naive.replica.storage': 'Second copy in Deep Archive on the final size, every month',
    'std.storage': 'S3 Standard storage',
    'std.put': 'PUT requests',
    'it.fa.storage': 'Intelligent-Tiering Frequent Access',
    'it.ia.storage': 'Intelligent-Tiering Infrequent Access',
    'it.aia.storage': 'Intelligent-Tiering Archive Instant Access',
    'it.monitoring': 'Intelligent-Tiering monitoring and automation',
    'it.rewarm': 'Restored data kept warm for 30 days (model-derived rate)',
    'it.ws.rewarm': 'Working set held in Frequent Access (model-derived rate)',
    'it.put': 'PUT requests',
    'cs.gir.storage': 'Glacier Instant Retrieval storage',
    'cs.da.storage': 'Glacier Deep Archive storage',
    'cs.gir.retrieval': 'Glacier Instant Retrieval retrieval',
    'cs.da.retrieval': 'Deep Archive restore',
    'cs.ws.retrieval': 'Working-set reads from Glacier Instant Retrieval',
    'cs.put': 'PUT requests (archives)',
    'campus.storage': 'Campus rate on the stored volume',
  };
  if (/\.replica\.storage$/.test(base) && base !== 'naive.replica.storage') return 'Second copy in Deep Archive, US West (Oregon)';
  if (/\.replica\.transfer$/.test(base)) return 'Inter-Region transfer for the second copy';
  const oregon = /\.replica\./.test(base) ? ', second copy in US West (Oregon)' : '';
  if (/\.overhead$/.test(base)) return `Deep Archive per-object overhead: 32 KB an object at Deep Archive rates${oregon}`;
  if (/\.overhead\.std$/.test(base)) return `Deep Archive per-object overhead: 8 KB an object at S3 Standard rates${oregon}`;
  return (names[base] ?? id) + tier;
}

/** Where a line's rate comes from: its Price List usage type and offer date, or how it is derived. */
function source(l: LabResult['lines'][number]): string {
  if (l.serviceCode && l.usageType) {
    const region = l.usageType.startsWith('USW2-') ? 'us-west-2' : rateFile.region;
    const d = offerDate(l.serviceCode, region);
    return `<code>${esc(l.usageType)}</code>${l.operation ? ` <code>${esc(l.operation)}</code>` : ''}, ${esc(l.serviceCode)}${d ? `, published ${longDate(d)}` : ''}`;
  }
  if (l.approach === 'campus') return 'your campus rate ÷ 12';
  if (l.approach === 'naive') return 'list price, as the usual estimate uses it';
  return 'derived from Price List rates in the model (see Rates and assumptions)';
}

const discountText = (d: number) => (d === 1 ? 'none' : `×${d.toFixed(4)} (${num((1 - d) * 100, 1)}% off)`);
/** Monitoring bills per object per month; the Price List calls the unit 'Objects'. */
const UNIT: Record<string, string> = { Objects: 'object-months' };
const qty = (v: number, unit: string) => `${num(v, v < 10 ? 2 : 0)} ${esc(UNIT[unit] ?? unit)}`;

/** The lines one approach's total is made of; their costs sum to the bar. */
export function approachMath(o: LabResult, a: Approach): string {
  const lines = o.lines.filter((l) => l.approach === a);
  const rows = lines
    .map((l) => {
      const q = l.quantity.reduce((s, x) => s + x, 0),
        c = l.cost.reduce((s, x) => s + x, 0);
      if (q === 0 && c === 0) return '';
      return `<tr><td>${esc(lineName(l.line))}<br><small>${source(l)}</small></td><td class="r">${qty(q, l.unit)}</td><td class="r">${rate(l.rate)}</td><td class="r">${discountText(l.discount)}</td><td class="r">${money(c)}</td></tr>`;
    })
    .join('');
  const total = o[a].total;
  return (
    `<table><thead><tr><th>Line</th><th class="r">Quantity, whole period</th><th class="r">Rate</th><th class="r">Discount</th><th class="r">Cost</th></tr></thead><tbody>${rows}</tbody>` +
    `<tfoot><tr><td><b>Total</b></td><td></td><td></td><td></td><td class="r"><b>${money(total)}</b></td></tr></tfoot></table>` +
    `<p class="cap">Cost = quantity × rate × discount, month by month over ${o.M} months. GB-Mo is gigabyte-months: 1 GB stored for a month; an object-month is one object monitored for a month.</p>`
  );
}

/** The on-prem build-up: each purchase and the four components. */
export function onPremMath(op: OnPremResult): string {
  const sum = (a: number[]) => a.reduce((s, x) => s + x, 0);
  const buys = op.purchases
    .map((p) => `<tr><td>Month ${p.month}</td><td class="r">${tb(p.peakTB)}</td><td class="r">${tb(p.usableTB)}</td><td class="r">${tb(p.rawTB)}</td><td class="r">${money(p.cost)}</td></tr>`)
    .join('');
  const c = op.components;
  return (
    `<table><thead><tr><th>Purchase</th><th class="r">Peak it serves</th><th class="r">Usable bought</th><th class="r">Raw bought</th><th class="r">Cost</th></tr></thead><tbody>${buys}</tbody></table>` +
    `<p class="cap">Usable = peak × (1 + headroom); raw = usable ÷ usable share, doubled for a second copy; cost = raw × price per raw TB, paid when the period starts. ` +
    `Support ${money(sum(c.support))}, staff ${money(sum(c.staff))}, power and space ${money(sum(c.powerSpace))} over the period; purchases ${money(sum(c.purchase))}.</p>`
  );
}

/** The four fixed equivalents worked through, and the ranges the band draws from. */
export function fixedMath(name: string, e: Equivalents, r: number, s: LabScenario, mc: McResult | undefined): string {
  const H = e.months,
    yrsH = H / 12;
  const lines = [
    `C, the total over ${yrs(yrsH)} (${H} months): <b>${money(e.total)}</b>, the sum of ${esc(name)}’s lines under its bar above.`,
    `Flat annual budget = C ÷ years = ${money(e.total)} ÷ ${num(yrsH, yrsH % 1 ? 2 : 0)} = <b>${money(e.flatAnnual)}</b>.`,
    e.perTBYrPeak === null ? '' : `Per TB-year of capacity at peak = C ÷ (peak × years) = ${money(e.total)} ÷ (${tb(e.peakTB)} × ${num(yrsH, yrsH % 1 ? 2 : 0)}) = <b>${money(e.perTBYrPeak)}</b>.`,
    e.perTBYrStored === null ? '' : `Per TB-year of data stored = C ÷ TB-years stored = ${money(e.total)} ÷ ${num(e.tbYears, 1)} = <b>${money(e.perTBYrStored)}</b>.`,
    r === 0
      ? `Upfront equivalent at no discount rate = C = <b>${money(e.upfront)}</b>.`
      : `Upfront equivalent = Σ monthly bill ÷ (1 + ${num(r * 100, 1)}%)^(month ÷ 12) = <b>${money(e.upfront)}</b>.`,
  ].filter(Boolean);
  const row = (name: string, lax: string, base: string, cons: string, src: string) =>
    `<tr><td>${esc(name)}</td><td class="r">${esc(lax)}</td><td class="r">${esc(base)}</td><td class="r">${esc(cons)}</td><td><small>${esc(src)}</small></td></tr>`;
  const ranges = (Object.entries(s.ranges) as [UncertainLabKey, Range][])
    .map(([k, x]) => row(inputName(k), inputAt(k, x.lax), inputAt(k, x.base), inputAt(k, x.conservative), x.source))
    .join('');
  const op = s.onPrem
    ? (Object.entries(s.onPrem.ranges) as [OnPremKey, Range][])
        .map(([k, x]) => row('On-prem: ' + onPremName(k), onPremAt(k, x.lax), onPremAt(k, x.base), onPremAt(k, x.conservative), x.source))
        .join('')
    : '';
  const pc = s.priceChange;
  return (
    `<ul>${lines.map((l) => `<li>${l}</li>`).join('')}</ul>` +
    (mc
      ? `<p class="cap">The band: ${num(mc.draws)} ${mc.sampling === 'sobol' ? 'scrambled Sobol’' : 'random'} draws, seed ${mc.seed}. Each draw takes every input below from a triangle on its lax, base and conservative values (file size and Deep Archive age from three points), runs the model, and keeps the result; the band runs from the ${num(((1 - mc.confidence) / 2) * 100)}th to the ${num(((1 + mc.confidence) / 2) * 100)}th percentile.</p>`
      : '') +
    `<table class="ranges"><thead><tr><th>Input</th><th class="r">Lax</th><th class="r">Base</th><th class="r">Conservative</th><th>Source</th></tr></thead><tbody>${ranges}` +
    
    row(inputName('priceChange'), inputAt('priceChange', pc.lax), inputAt('priceChange', pc.base), inputAt('priceChange', pc.conservative), 'presets/index.json, drawn once and shared') +
    `${op}</tbody></table>`
  );
}

/** The recompute cost and storage per class, worked through. */
export function rcMath(p: RcParams, o: RcResult, res: Resource): string {
  const ec2 = rateFile.ec2.find((x) => x.id === res.id);
  const ec2Date = offerDate('AmazonEC2', rateFile.region);
  const priceSrc = o.useSpot
    ? `Spot snapshot of ${longDate(spot.asOf)} (${esc(spot.source)}), ${ec2 ? `${esc(ec2.instanceType)} ÷ ${ec2.count} ${res.unit}s` : ''}`
    : ec2
      ? `<code>${esc(ec2.usageType ?? '')}</code> ${esc(ec2.instanceType)}, $${num(ec2.price, 4)} an hour ÷ ${ec2.count} ${res.unit}s, AmazonEC2${ec2Date ? `, published ${longDate(ec2Date)}` : ''}`
      : '';
  const tbOut = p.gb / 1024;
  const cls: [string, number][] = [
    ['S3 Standard', rates.std],
    ['Intelligent-Tiering, never read (Frequent, then Infrequent after 30 days)', rates.std],
    ['Glacier Instant Retrieval', rates.gir],
    ['Glacier Deep Archive', rates.da],
  ];
  return (
    `<ul>` +
    `<li>Price per ${res.unit}-hour: <b>$${o.price < 1 ? o.price.toFixed(4) : o.price.toFixed(2)}</b>, from ${priceSrc}.</li>` +
    `<li>One recompute = ${num(p.count)} ${res.unit}s × ${num(p.hours, p.hours % 1 ? 1 : 0)} hours × price = <b>${money(o.R)}</b>.</li>` +
    `<li>Per TB of result = ${money(o.R)} ÷ ${num(tbOut, 3)} TB = <b>${money(o.perTB)}</b>.</li>` +
    `<li>Storing it for a year = ${num(p.gb, p.gb % 1 ? 1 : 0)} GB × rate × 12, at ${cls.map(([n, r]) => `${esc(n)} ${rate(r)}/GB-Mo`).join(', ')}; classes with a minimum duration bill at least that long.</li>` +
    `<li>Recomputes equal to storing it ${yrs(p.H)} = storage over ${yrs(p.H)} ÷ ${money(o.R)}. Keep a further year while chance of reuse that year × ${money(o.R)} exceeds a year of storage; the chance starts at ${num(p.p1 * 100)}% and is multiplied by ${num(p.d * 100)}% each year.</li>` +
    `</ul>`
  );
}
