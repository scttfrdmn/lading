// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * What changes between two rate files (#24, #26): every rate old → new, line by line,
 * and the change in each preset's totals, fixed equivalents and keep-or-recompute
 * figures. Markdown on stdout (or --out); the weekly rates workflow uses it as the
 * pull request body.
 *
 * Usage:
 *   npm run -s rates:report -- --old rates/reference/us-east-1.json --new rates/us-east-1.json [--all]
 *
 * --all lists unchanged rates too; without it only changed rows are listed.
 * Spot: each side takes the newest snapshot in rates/spot.json unless
 * --old-spot / --new-spot give a snapshot date.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  APPROACHES,
  S3_RATE_KEYS,
  STORAGE_CLASSES,
  labEquivalents,
  labParamsFromPage,
  rcPageValues,
  rcParamsFromPage,
  recompute,
  resources,
  s3Rates,
  simLab,
  spotSnapshot,
  type Approach,
  type Preset,
  type PresetIndex,
  type RateFile,
  type S3RateKey,
  type SpotFile,
} from '../packages/model/src/index.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
/** Paths are relative to the repo root unless absolute. */
const read = <T>(f: string): T => JSON.parse(readFileSync(resolve(ROOT, f), 'utf8')) as T;

const APPROACH_NAME: Record<Approach, string> = {
  naive: 'Naive (Standard at final size)',
  std: 'S3 Standard',
  it: 'Intelligent-Tiering',
  cs: 'CargoShip',
  campus: 'Campus rate',
};

/** A price as the Price List gives it, without exponent notation. */
const price = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 12, useGrouping: false });
const usd = (v: number) => (Math.abs(v) >= 100 ? `$${Math.round(v).toLocaleString('en-US')}` : `$${v.toFixed(2)}`);
const pct = (a: number, b: number) => (a === b ? '0' : a === 0 ? 'new' : `${((b / a - 1) * 100 >= 0 ? '+' : '')}${((b / a - 1) * 100).toFixed(2)} %`);
const range = (from: number, to: number | null, unit: string) =>
  to === null ? (from === 0 ? '' : ` over ${from.toLocaleString('en-US')} ${unit.replace('-Mo', '')}`) : ` ${from.toLocaleString('en-US')}–${to.toLocaleString('en-US')} ${unit.replace('-Mo', '')}`;

export type Report = { changed: boolean; pricesChanged: boolean; markdown: string };

export function report(oldFile: RateFile, newFile: RateFile, spot: SpotFile, opts: { all?: boolean; oldSpot?: string; newSpot?: string } = {}): Report {
  const out: string[] = [];
  let versions = false,
    prices = false;

  // Offers
  out.push('### Offer files', '', '| Offer | Region | Old version (published) | New version (published) |', '|---|---|---|---|');
  const key = (o: { serviceCode: string; region: string }) => `${o.serviceCode}/${o.region}`;
  const oldOffers = new Map(oldFile.offers.map((o) => [key(o), o]));
  for (const n of newFile.offers) {
    const o = oldOffers.get(key(n));
    if (!o || o.version !== n.version || o.publicationDate !== n.publicationDate) versions = true;
    out.push(`| ${n.serviceCode} | ${n.region} | ${o ? `${o.version} (${o.publicationDate.slice(0, 10)})` : '—'} | ${n.version} (${n.publicationDate.slice(0, 10)}) |`);
  }

  // Rates, line by line
  const rows: string[] = [];
  let total = 0,
    moves = 0;
  for (const k of S3_RATE_KEYS) {
    const o = oldFile.s3[k] as RateFile['s3'][S3RateKey] | undefined,
      n = newFile.s3[k] as RateFile['s3'][S3RateKey] | undefined;
    if (!o && !n) continue; // absent from both, e.g. a line AWS added after the reference date (#95)
    if (!o || !n) {
      // A line added to (or dropped from) the rate file's keys, e.g. #87.
      const l = (n ?? o) as RateFile['s3'][S3RateKey];
      for (const t of l.tiers) {
        total++;
        moves++;
        rows.push(`| \`${k}\` | ${l.serviceCode} ${l.usageType}${l.operation ? ` / ${l.operation}` : ''}${range(t.from, t.to, l.unit)} (${n ? 'new line' : 'line removed'}) | ${l.unit} | ${n ? '—' : price(t.price)} | ${n ? price(t.price) : '—'} | ${n ? 'added' : 'removed'} |`);
      }
      continue;
    }
    const moved = o.sku !== n.sku || o.usageType !== n.usageType || o.operation !== n.operation;
    const tiers = Math.max(o.tiers.length, n.tiers.length);
    for (let i = 0; i < tiers; i++) {
      const a = o.tiers[i],
        b = n.tiers[i];
      const diff = moved || !a || !b || a.price !== b.price || a.from !== b.from || a.to !== b.to;
      total++;
      if (diff) moves++;
      if (!diff && !opts.all) continue;
      const t = b ?? a;
      const line = `${n.serviceCode} ${n.usageType}${n.operation ? ` / ${n.operation}` : ''}${t ? range(t.from, t.to, n.unit) : ''}`;
      rows.push(`| \`${k}\` | ${line}${moved ? ` (was ${o.sku} ${o.usageType})` : ''} | ${n.unit} | ${a ? price(a.price) : '—'} | ${b ? price(b.price) : '—'} | ${a && b ? pct(a.price, b.price) : 'tiers changed'} |`);
    }
  }
  const oldEc2 = new Map(oldFile.ec2.map((e) => [e.id, e]));
  for (const n of newFile.ec2) {
    const o = oldEc2.get(n.id);
    const diff = !o || o.price !== n.price || o.count !== n.count || o.instanceType !== n.instanceType || o.sku !== n.sku;
    total++;
    if (diff) moves++;
    if (!diff && !opts.all) continue;
    rows.push(`| \`${n.id}\` | AmazonEC2 ${n.usageType} (${n.count} ${n.per})${o && o.sku !== n.sku ? ` (was ${o.sku})` : ''} | ${n.unit} | ${o ? price(o.price) : '—'} | ${price(n.price)} | ${o ? pct(o.price, n.price) : 'new'} |`);
  }
  out.push('', '### Rates', '');
  if (rows.length) out.push('| Rate | Price List line | Unit | Old | New | Change |', '|---|---|---|---|---|---|', ...rows, '');
  if (moves) prices = true;
  out.push(`${moves} of ${total} price lines changed${opts.all || !moves ? '' : '; unchanged lines are not listed'}.`);

  // Spot
  const os = spotSnapshot(spot, opts.oldSpot),
    ns = spotSnapshot(spot, opts.newSpot);
  out.push('', `Spot: ${os.asOf === ns.asOf ? `snapshot of ${ns.asOf} on both sides` : `snapshot of ${os.asOf} → ${ns.asOf}`} (rates/spot.json, typed by hand).`);

  // Presets
  const index = read<PresetIndex>('presets/index.json');
  const R0 = s3Rates(oldFile),
    R1 = s3Rates(newFile);
  const res0 = resources(oldFile, spot, opts.oldSpot),
    res1 = resources(newFile, spot, opts.newSpot);
  out.push(
    '',
    '### Presets: totals and fixed equivalents',
    '',
    'Base inputs of each preset, no price change, discount rate 0. Each cell is the new value and its change from the old.',
    '',
    '| Preset | Approach | Total | Flat annual | $/TB-yr stored | $/TB-yr at peak |',
    '|---|---|---|---|---|---|',
  );
  const rc: string[] = [];
  for (const id of index.order) {
    const p = read<Preset>(`presets/${id}.json`);
    const lab = labParamsFromPage(p.lab);
    const e0 = labEquivalents(simLab(lab, R0, { panels: false })),
      e1 = labEquivalents(simLab(lab, R1, { panels: false }));
    for (const a of APPROACHES) {
      const x = e0[a],
        y = e1[a];
      if (x.total !== y.total) prices = true;
      const cell = (u: number | null, v: number | null) => (v === null || u === null ? '—' : `${usd(v)} (${pct(u, v)})`);
      out.push(`| ${p.name} | ${APPROACH_NAME[a]} | ${cell(x.total, y.total)} | ${cell(x.flatAnnual, y.flatAnnual)} | ${cell(x.perTBYrStored, y.perTBYrStored)} | ${cell(x.perTBYrPeak, y.perTBYrPeak)} |`);
    }
    const q = rcParamsFromPage(rcPageValues(p));
    const r0 = recompute(q, res0, R0),
      r1 = recompute(q, res1, R1);
    const keep = (r: typeof r0) => STORAGE_CLASSES.map((k) => r.keep[k]).join(' / ');
    if (r0.R !== r1.R || keep(r0) !== keep(r1)) prices = true;
    rc.push(`| ${p.name} | ${usd(r1.R)} (${pct(r0.R, r1.R)}) | ${keep(r0)} | ${keep(r1)} |`);
  }
  out.push(
    '',
    '### Presets: keep or recompute',
    '',
    'Each preset’s recompute job at its own reuse, on demand, 5-year horizon. Keep years per class: Standard / Intelligent-Tiering / Glacier Instant Retrieval / Deep Archive.',
    '',
    '| Preset | Recompute cost | Keep years, old | Keep years, new |',
    '|---|---|---|---|',
    ...rc,
  );

  if (os.asOf !== ns.asOf) prices = true;
  const head = prices
    ? '**Rates changed.** The tables below give each rate old → new and its effect on every preset.'
    : versions
      ? '**New offer versions, no price change.** No rate, preset total, fixed equivalent or keep-years figure moved.'
      : '**No change.** Same offer versions and rates.';
  return { changed: prices || versions, pricesChanged: prices, markdown: [head, '', ...out, ''].join('\n') };
}

function main() {
  const { values } = parseArgs({
    options: {
      old: { type: 'string', default: 'rates/reference/us-east-1.json' },
      new: { type: 'string', default: 'rates/us-east-1.json' },
      spot: { type: 'string', default: 'rates/spot.json' },
      'old-spot': { type: 'string' },
      'new-spot': { type: 'string' },
      all: { type: 'boolean', default: false },
      out: { type: 'string' },
    },
  });
  const r = report(read<RateFile>(values.old), read<RateFile>(values.new), read<SpotFile>(values.spot), {
    all: values.all,
    ...(values['old-spot'] ? { oldSpot: values['old-spot'] } : {}),
    ...(values['new-spot'] ? { newSpot: values['new-spot'] } : {}),
  });
  if (values.out) writeFileSync(resolve(ROOT, values.out), r.markdown);
  else process.stdout.write(r.markdown);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
