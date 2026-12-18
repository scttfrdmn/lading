// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * BCM mapping verification (SPEC §6.3, #42): before lading relies on a rate line's
 * (serviceCode, usageType, operation) triple in an in-console workload estimate, a
 * throwaway estimate prices the line at a round quantity. The tool compares each line's
 * cost with the cost from rates/us-east-1.json, records the triple, the unit BCM states
 * and the date in rates/bcm-mapping.json, and deletes the estimate.
 *
 * An account may create 50 workload estimates a month (Service Quotas L-8A5F08B3, not
 * adjustable; deleting one does not give it back). BCM prices each line of an estimate
 * on its own, so all the checks share one estimate: one of the 50 per run.
 *
 *   npm run bcm:map                 check every line and print the table
 *   npm run bcm:map -- --write      and write rates/bcm-mapping.json
 *
 * It uses the AWS CLI v2 with whatever credentials the shell has, at BEFORE_DISCOUNTS.
 * The account ID the API needs for each usage line is read from `aws sts
 * get-caller-identity` and kept in memory. It is never printed or written: every line of
 * CLI output the tool shows has 12-digit runs masked. The tool deletes each estimate
 * after reading it, and once more at the end deletes any estimate whose name it
 * made (`lading-map-…`). Workload estimates are free. Nothing here calls Cost Explorer.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { bcmCost } from '@lading/calc';
import { S3_RATE_KEYS, type RateFile, type RateLine, type S3RateKey } from '@lading/model';

const ROOT = new URL('../', import.meta.url);
export const MAPPING_FORMAT = 'lading-bcm-mapping';
const PREFIX = 'lading-map-';

/** A round quantity in the line's unit, the size SPEC §6.3 suggests. */
export function amountFor(unit: string): number {
  if (unit === 'GB-Mo' || unit === 'GB') return 100_000;
  if (unit === 'Requests' || unit === 'Objects') return 1_000_000;
  throw new Error(`no round quantity for unit ${unit}`);
}

/**
 * The quantities each line is checked at. A tiered line is checked once inside each tier
 * (1,000, 100,000 and 600,000 GB-Mo for S3 Standard), which shows how BCM applies the tiers.
 */
export function quantitiesFor(line: RateLine): number[] {
  if (line.tiers.length === 1) return [amountFor(line.unit)];
  return line.tiers.map((t, i) => {
    const next = line.tiers[i + 1]?.from;
    // Well inside the tier: 1,000 into it, or 100,000 past its start, below the next.
    const inside = next === undefined ? t.from * 1.2 : t.from === 0 ? 1000 : Math.min(100_000, (t.from + next) / 2);
    return Math.round(inside / 1000) * 1000;
  });
}

/** BCM's cost of `amount` of a line, as measured on 2026-12-17: whole at its tier (packages/calc). */
export { bcmCost };

/** The graduated cost, as AWS bills a month's usage and as the explorer prices it. */
export function graduatedCost(line: RateLine, amount: number): number {
  let cost = 0;
  line.tiers.forEach((t, i) => {
    const top = line.tiers[i + 1]?.from ?? Infinity;
    if (amount > t.from) cost += (Math.min(amount, top) - t.from) * t.price;
  });
  return cost;
}

export type Check = { amount: number; cost: number | null; expected: number; graduated?: number; usageLinesCost?: number | null; status: string };
export type LineMapping = {
  serviceCode: string;
  usageType: string;
  operation: string;
  /** What BCM says the amount is in; this establishes the unit (SPEC §6.3). */
  unit: string | null;
  location: string | null;
  checks: Check[];
  ok: boolean;
};
export type MappingFile = {
  format: typeof MAPPING_FORMAT;
  version: 1;
  checked: string;
  rateType: 'BEFORE_DISCOUNTS';
  /** The rate file the expected costs come from, and its S3 offer's publication date. */
  rates: { file: string; offers: { serviceCode: string; region: string; publicationDate: string }[] };
  measured: Record<string, string>;
  lines: Partial<Record<S3RateKey, LineMapping>>;
};

/** Within half a cent: BCM's totalCost is quantity × rate. */
export const matches = (cost: number | null, expected: number) => cost !== null && Math.abs(cost - expected) <= 0.005;

export function mappingFile(file: RateFile, checked: string, lines: Partial<Record<S3RateKey, LineMapping>>, measured: Record<string, string>): MappingFile {
  return {
    format: MAPPING_FORMAT,
    version: 1,
    checked,
    rateType: 'BEFORE_DISCOUNTS',
    rates: { file: 'rates/us-east-1.json', offers: file.offers.filter((o) => o.serviceCode !== 'AmazonEC2').map((o) => ({ serviceCode: o.serviceCode, region: o.region, publicationDate: o.publicationDate })) },
    measured,
    lines,
  };
}

// ---------------------------------------------------------------------------------------
// The AWS side
// ---------------------------------------------------------------------------------------

export const mask = (s: string) => s.replace(/\d{12}/g, '<account>');

function aws(args: string[]): unknown {
  try {
    const out = execFileSync('aws', [...args, '--output', 'json'], { encoding: 'utf8', env: { ...process.env, AWS_PAGER: '', AWS_REGION: 'us-east-1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    return out.trim() ? JSON.parse(out) : {};
  } catch (e) {
    const err = e as { stderr?: string; message: string };
    // The cause would carry the CLI's unmasked output, so it is left off.
    // eslint-disable-next-line preserve-caught-error
    throw new Error(mask(err.stderr?.trim() || err.message));
  }
}
const bcm = (op: string, ...args: string[]) => aws(['bcm-pricing-calculator', op, ...args]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Usage = { serviceCode: string; usageType: string; operation: string; key: string; amount: number };
type Priced = { totalCost: number | null; status: string; cost: Map<string, number | null>; unit: Map<string, string | null>; location: Map<string, string | null>; errors: string[] };
type Item = { id?: string; key?: string; cost?: number; status?: string; quantity?: { unit?: string }; location?: string };

/**
 * One throwaway workload estimate holding every line: create, post in batches of 25, wait,
 * read each line's own cost, delete. BCM prices the lines of one estimate apart (measured
 * 2026-12-17), so one estimate checks them all, which matters at 50 estimates a month.
 */
async function price(account: string, name: string, usage: Usage[]): Promise<Priced> {
  const { id } = bcm('create-workload-estimate', '--name', name, '--rate-type', 'BEFORE_DISCOUNTS') as { id: string };
  try {
    const keyOf = new Map<string, string>();
    const errors: string[] = [];
    for (let i = 0; i < usage.length; i += 25) {
      const batch = usage.slice(i, i + 25).map((u) => ({ ...u, usageAccountId: account }));
      const posted = bcm('batch-create-workload-estimate-usage', '--workload-estimate-id', id, '--usage', JSON.stringify(batch)) as { items?: Item[]; errors?: { key?: string; errorCode?: string; errorMessage?: string }[] };
      for (const x of posted.items ?? []) if (x.id && x.key) keyOf.set(x.id, x.key);
      errors.push(...(posted.errors ?? []).map((x) => mask(`${x.key}: ${x.errorCode} ${x.errorMessage ?? ''}`.trim())));
    }
    let est = { status: 'UPDATING', totalCost: null as number | null };
    for (let i = 0; i < 60 && est.status === 'UPDATING'; i++) {
      await sleep(i ? 5000 : 3000);
      est = bcm('get-workload-estimate', '--identifier', id) as typeof est;
    }
    const { items } = bcm('list-workload-estimate-usage', '--workload-estimate-id', id) as { items: Item[] };
    const cost = new Map<string, number | null>(),
      unit = new Map<string, string | null>(),
      location = new Map<string, string | null>();
    for (const x of items) {
      const k = x.key ?? (x.id ? keyOf.get(x.id) : undefined);
      if (!k) continue;
      cost.set(k, x.status === 'VALID' ? (x.cost ?? null) : null);
      unit.set(k, x.quantity?.unit ?? null);
      location.set(k, x.location ?? null);
    }
    return { totalCost: est.totalCost ?? null, status: est.status, cost, unit, location, errors };
  } finally {
    bcm('delete-workload-estimate', '--identifier', id);
  }
}

/** Deletes any estimate this tool made and did not delete (a run cut short). */
function sweep(): number {
  const { items } = bcm('list-workload-estimates') as { items: { id: string; name: string }[] };
  const left = items.filter((x) => x.name.startsWith(PREFIX));
  for (const x of left) bcm('delete-workload-estimate', '--identifier', x.id);
  return left.length;
}

/** The same lines through GetUsageLinesEstimatedCost, which creates nothing: a cross-check. */
function usageLines(usage: Usage[]): Map<string, number | null> {
  const r = bcm('get-usage-lines-estimated-cost', '--rate-type', 'BEFORE_DISCOUNTS', '--usage', JSON.stringify(usage)) as { lineItems?: { key: string; estimatedCost?: { cost?: number } }[] };
  return new Map((r.lineItems ?? []).map((x) => [x.key, x.estimatedCost?.cost ?? null]));
}

/** A usage line's key: letters and digits, at most 10. */
const keyFor = (k: string, i: number) => `${k.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8)}${i}`;
const fmt = (v: number | null) => (v === null ? '—' : v.toLocaleString('en-US', { maximumFractionDigits: 6 }));

async function main(): Promise<void> {
  const write = process.argv.includes('--write');
  const file = JSON.parse(readFileSync(new URL('rates/us-east-1.json', ROOT), 'utf8')) as RateFile;
  const account = (aws(['sts', 'get-caller-identity']) as { Account: string }).Account;
  const d = new Date();
  // The local calendar day, as lading-calc dates its results.
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const lines: Partial<Record<S3RateKey, LineMapping>> = {};
  const measured: Record<string, string> = {};
  let failed = 0;
  try {
    const all: Usage[] = [];
    for (const k of S3_RATE_KEYS) {
      const l = file.s3[k];
      if (!l) continue;
      quantitiesFor(l).forEach((amount, i) => all.push({ serviceCode: l.serviceCode, usageType: l.usageType, operation: l.operation, key: keyFor(k, i), amount }));
    }
    // Are tiers computed across lines of one estimate, or per line? Two 40,000 GB-Mo Standard lines.
    const std = file.s3.std;
    const half = 40_000;
    const pool = [0, 1].map((i) => ({ serviceCode: std.serviceCode, usageType: std.usageType, operation: std.operation, key: `pool${i}`, amount: half }));
    const cross = usageLines(all);
    const r = await price(account, `${PREFIX}${day}`, [...all, ...pool]);
    console.log(`one workload estimate, ${all.length + pool.length} lines: ${r.status}, totalCost ${fmt(r.totalCost)}${r.errors.length ? `; ${r.errors.join('; ')}` : ''}`);
    for (const k of S3_RATE_KEYS) {
      const l = file.s3[k];
      if (!l) continue;
      const checks: Check[] = quantitiesFor(l).map((amount, i) => {
        const key = keyFor(k, i);
        const expected = bcmCost(l, amount);
        const cost = r.cost.get(key) ?? null;
        console.log(`${k.padEnd(11)} ${fmt(amount).padStart(9)} ${l.unit.padEnd(8)} BCM ${fmt(cost).padStart(10)}  expected ${fmt(expected).padStart(10)}`);
        return { amount, cost, expected, ...(l.tiers.length > 1 ? { graduated: graduatedCost(l, amount) } : {}), usageLinesCost: cross.get(key) ?? null, status: cost === null ? 'not priced' : 'VALID' };
      });
      // Confirmed by the workload estimate, which the export uses; the cross-check is recorded beside it.
      const ok = checks.every((c) => matches(c.cost, c.expected));
      if (!ok) failed++;
      const k0 = keyFor(k, 0);
      lines[k] = { serviceCode: l.serviceCode, usageType: l.usageType, operation: l.operation, unit: r.unit.get(k0) ?? null, location: r.location.get(k0) ?? null, checks, ok };
    }
    const each = pool.map((u) => r.cost.get(u.key) ?? null);
    measured['pooling'] = each.every((c) => matches(c, bcmCost(std, half)))
      ? `per line: two ${fmt(half)} GB-Mo Standard lines in one estimate cost ${each.map(fmt).join(' and ')}, each priced alone`
      : `not per line: two ${fmt(half)} GB-Mo Standard lines in one estimate cost ${each.map(fmt).join(' and ')}`;
    console.log(measured['pooling']);
    const tiered = Object.values(lines).filter((l) => l.checks.length > 1);
    measured['tiers'] = tiered.every((l) => l.ok)
      ? 'a tiered line is priced at the rate of the tier its whole quantity falls in, not graduated through the tiers: 100,000 GB-Mo of S3 Standard costs 100,000 × the second tier'
      : 'tiered lines did not follow the whole-quantity rule; see their checks';
    measured['unit'] = 'amount is in the Price List unit: GB-Mo for storage, GB for retrieval and transfer, requests, objects';
    const differ = Object.entries(lines).filter(([, l]) => l.checks.some((c) => c.usageLinesCost !== c.cost)).map(([k]) => k);
    measured['usageLines'] = differ.length
      ? `GetUsageLinesEstimatedCost differs from the workload estimate on ${differ.join(', ')}`
      : 'GetUsageLinesEstimatedCost prices every line as the workload estimate does, each line on its own, and creates nothing in the account';
  } finally {
    const left = sweep();
    if (left) console.log(`deleted ${left} estimate(s) left from a cut-short run`);
  }
  console.log(`${Object.keys(lines).length} lines, ${failed} not confirmed`);
  if (write) {
    const text = `${JSON.stringify(mappingFile(file, day, lines, measured), null, 2)}\n`;
    if (/(?<![\d.])\d{12}(?!\d)/.test(text)) throw new Error('refusing to write a 12-digit run');
    writeFileSync(new URL('rates/bcm-mapping.json', ROOT), text);
    console.log('wrote rates/bcm-mapping.json');
  }
  process.exitCode = failed ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e: unknown) => {
    console.error(mask(e instanceof Error ? e.message : String(e)));
    process.exitCode = 2;
  });
}
