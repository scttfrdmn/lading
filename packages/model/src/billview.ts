// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * A bill and a model run, side by side (#52): both as monthly series of what an S3 bill
 * shows, by what each line is (storage GB-months by class, requests, monitoring
 * objects, retrieval GB, transfer between Regions). A bill's lines are classified with
 * classifyUsage (#50); the model's lines carry the same Price List identities, so they
 * go through the same function.
 *
 * The model prices Intelligent-Tiering re-warming as a line of its own. A bill has no
 * such line: a re-warmed GB is a month back in Frequent Access and two in Infrequent
 * instead of three in Archive Instant Access. The bill view books it that way, which
 * costs the same.
 */
import { classifyUsage, type BillLineId } from './billmap.ts';
import type { RateFile, RateLine, S3RateKey } from './ratefile.ts';
import { rewarm } from './storage.ts';
import type { Approach, LabResult, S3Rates } from './types.ts';

/** The series a bill is read into. */
export const BILL_SERIES = ['std', 'itFa', 'itIa', 'itAia', 'gir', 'da', 'second', 'put', 'mon', 'girRet', 'daRet', 'xfer', 'other'] as const;
export type SeriesId = (typeof BILL_SERIES)[number];

/**
 * - std … da: storage in the home Region, GB-months, by class;
 * - second: storage in a second Region, every class, GB-months (the model's second copy);
 * - put: PUT, COPY, POST and LIST requests; mon: objects Intelligent-Tiering monitors;
 * - girRet, daRet: GB retrieved from Glacier Instant Retrieval and restored from Deep Archive;
 * - xfer: GB sent from the home Region to the second;
 * - other: what the explorer does not model (other classes, GETs, transitions, early
 *   deletion, egress, …): cost only.
 */
export type BillProfile = {
  /** One entry per month. */
  quantity: Record<SeriesId, number[]>;
  cost: Record<SeriesId, number[]>;
};

export const emptyProfile = (months: number): BillProfile => {
  const z = () => Array.from({ length: months }, () => 0);
  return {
    quantity: Object.fromEntries(BILL_SERIES.map((s) => [s, z()])) as Record<SeriesId, number[]>,
    cost: Object.fromEntries(BILL_SERIES.map((s) => [s, z()])) as Record<SeriesId, number[]>,
  };
};

const STORAGE_SERIES: Partial<Record<string, SeriesId>> = { std: 'std', itFa: 'itFa', itIa: 'itIa', itAia: 'itAia', gir: 'gir', da: 'da' };

/** Which series a line goes in, given the bill's home and second Regions (Region prefixes; '' is us-east-1). */
export function seriesOf(line: BillLineId, file: Pick<RateFile, 's3'>, home: string, second: string | undefined): SeriesId {
  const c = classifyUsage(line, file);
  const r = c.role;
  if (r.kind === 'transfer') {
    const from = c.prefix === 'USE1' ? '' : c.prefix;
    const to = c.to === 'USE1' ? '' : (c.to ?? '');
    return from === home && to === second ? 'xfer' : 'other';
  }
  if (c.prefix !== home) return r.kind === 'storage' && second !== undefined && c.prefix === second ? 'second' : 'other';
  switch (r.kind) {
    case 'storage':
      return STORAGE_SERIES[r.cls] ?? 'other';
    case 'put':
      return 'put';
    case 'monitoring':
      return 'mon';
    case 'retrieval':
      return r.cls === 'gir' ? 'girRet' : r.cls === 'da' && r.tier === 'standard' ? 'daRet' : 'other';
    default:
      return 'other';
  }
}

/** The model's second copy is in us-west-2. */
export const MODEL_SECOND = 'USW2';

/** Re-warming in one month, as storage: GB-months moved into Frequent and Infrequent and out of Archive Instant, and their cost. */
type Rewarm = { fa: number; ia: number; aia: number; faCost: number; iaCost: number; aiaCost: number };

/**
 * The model's re-warming lines as the storage a bill shows. A re-warmed GB is a month
 * back in Frequent Access and two in Infrequent instead of three in Archive Instant
 * Access, which costs what the model's line does; a working set read so often that it
 * never cools is in Frequent instead of Archive Instant. A bill cannot re-warm more
 * than Archive Instant Access holds, so a month's re-warming is capped at that (the
 * calculator export leaves the same excess out, #93).
 */
function rewarmByMonth(run: Pick<LabResult, 'lines'>, approach: Approach, rates: S3Rates, months: number): Rewarm[] {
  const out: Rewarm[] = Array.from({ length: months }, () => ({ fa: 0, ia: 0, aia: 0, faCost: 0, iaCost: 0, aiaCost: 0 }));
  if (approach !== 'it') return out;
  const aiaLine = run.lines.find((l) => l.line === 'it.aia.storage');
  const REWARM = rewarm(rates);
  const wsCap = rates.std - rates.aia;
  for (const l of run.lines) {
    if (l.line !== 'it.rewarm' && l.line !== 'it.ws.rewarm') continue;
    const held = l.line === 'it.ws.rewarm' && l.rate >= wsCap - 1e-15;
    for (let i = 0; i < months; i++) {
      const q = l.quantity[i] ?? 0;
      if (!q) continue;
      const share = (l.cost[i] ?? q * l.rate * l.discount) / (q * l.rate || 1);
      const r = out[i] as Rewarm;
      const room = Math.max(0, (aiaLine?.quantity[i] ?? 0) - r.aia);
      const g = Math.min(held ? q : (q * l.rate) / REWARM, held ? room : room / 3);
      if (g <= 0) continue;
      const toIa = held ? 0 : 2 * g;
      const fromAia = held ? g : 3 * g;
      r.fa += g;
      r.ia += toIa;
      r.aia += fromAia;
      r.faCost += g * rates.std * share;
      r.iaCost += toIa * rates.ia * share;
      r.aiaCost += fromAia * rates.aia * share;
    }
  }
  return out;
}

/**
 * One approach of a model run as a bill would show it, month by month. Costs are the
 * run's own (its discounts and price index); fit and replay run it at list price.
 */
export function billView(run: Pick<LabResult, 'lines'>, approach: Approach, rates: S3Rates, file: Pick<RateFile, 's3'>): BillProfile {
  const months = run.lines[0]?.quantity.length ?? 0;
  const out = emptyProfile(months);
  const add = (s: SeriesId, i: number, q: number, c: number) => {
    out.quantity[s][i] = (out.quantity[s][i] as number) + q;
    out.cost[s][i] = (out.cost[s][i] as number) + c;
  };
  for (const l of run.lines) {
    if (l.approach !== approach || !l.usageType) continue;
    const s = seriesFor(l, file);
    for (let i = 0; i < months; i++) {
      const q = l.quantity[i] as number;
      if (q) add(s, i, q, l.cost[i] ?? q * l.rate * l.discount);
    }
  }
  rewarmByMonth(run, approach, rates, months).forEach((r, i) => {
    add('itFa', i, r.fa, r.faCost);
    add('itIa', i, r.ia, r.iaCost);
    add('itAia', i, -r.aia, -r.aiaCost);
  });
  return out;
}

/** A model line's series, cached by its identity: the model's lines are the same on every run. */
const SERIES_CACHE = new WeakMap<object, Map<string, SeriesId>>();
function seriesFor(l: { serviceCode?: string; usageType?: string; operation?: string }, file: Pick<RateFile, 's3'>): SeriesId {
  let m = SERIES_CACHE.get(file);
  if (!m) SERIES_CACHE.set(file, (m = new Map()));
  const k = `${l.serviceCode ?? ''}|${l.usageType ?? ''}|${l.operation ?? ''}`;
  let s = m.get(k);
  if (s === undefined) {
    s = seriesOf({ ...(l.serviceCode ? { serviceCode: l.serviceCode } : {}), usageType: l.usageType ?? '', ...(l.operation ? { operation: l.operation } : {}) }, file, '', MODEL_SECOND);
    m.set(k, s);
  }
  return s;
}

/**
 * A quantity from a cost, for files that carry cost only (Cost Explorer's cost download):
 * the line's tiers inverted. Undefined if the line is not priced.
 */
export function quantityFromCost(line: Pick<RateLine, 'tiers'>, cost: number): number | undefined {
  let left = cost;
  let q = 0;
  for (const t of line.tiers) {
    if (t.price <= 0) {
      if (t.to === null) return undefined;
      q += t.to - t.from;
      continue;
    }
    const span = t.to === null ? Infinity : t.to - t.from;
    const c = span * t.price;
    if (left <= c) return q + left / t.price;
    q += span;
    left -= c;
  }
  return q > 0 ? q : undefined;
}

/** The rate key a line matches, if any (for quantityFromCost). */
export function rateKeyOf(line: BillLineId, file: Pick<RateFile, 's3'>): S3RateKey | undefined {
  return classifyUsage(line, file).key;
}

/** A synthetic bill row: what a bill's usage line for one month would hold. */
export type SyntheticRow = { month: string; serviceCode: string; usageType: string; operation: string; unit: string; quantity: number; cost: number };

const nextMonths = (from: string, n: number): string[] => {
  const [y, m] = from.split('-').map(Number) as [number, number];
  return Array.from({ length: n }, (_, i) => new Date(Date.UTC(y, m - 1 + i, 1)).toISOString().slice(0, 7));
};

/**
 * The S3 bill one approach of a model run would make, from its first month: one row per
 * month and usage type, as a bill sums its lines. Re-warming is booked as the storage it
 * is (see billView). Lines with no Price List identity of their own are not billed.
 */
export function syntheticBill(run: Pick<LabResult, 'lines'>, approach: Approach, rates: S3Rates, file: Pick<RateFile, 's3'>, from: string, months: number): SyntheticRow[] {
  const labels = nextMonths(from, months);
  const rows = new Map<string, SyntheticRow>();
  const add = (i: number, id: { serviceCode: string; usageType: string; operation: string; unit: string }, q: number, c: number) => {
    const month = labels[i] as string;
    const k = `${month}|${id.serviceCode}|${id.usageType}|${id.operation}|${id.unit}`;
    const r = rows.get(k) ?? { month, ...id, quantity: 0, cost: 0 };
    r.quantity += q;
    r.cost += c;
    rows.set(k, r);
  };
  const line = (key: S3RateKey) => ({ serviceCode: file.s3[key].serviceCode, usageType: file.s3[key].usageType, operation: file.s3[key].operation, unit: file.s3[key].unit });
  for (const l of run.lines) {
    if (l.approach !== approach || !l.usageType || !l.serviceCode) continue;
    for (let i = 0; i < months; i++) {
      const q = l.quantity[i] ?? 0;
      if (q) add(i, { serviceCode: l.serviceCode, usageType: l.usageType, operation: l.operation ?? '', unit: l.unit }, q, l.cost[i] ?? q * l.rate * l.discount);
    }
  }
  rewarmByMonth(run, approach, rates, months).forEach((r, i) => {
    if (r.fa) add(i, line('itFa'), r.fa, r.faCost);
    if (r.ia) add(i, line('ia'), r.ia, r.iaCost);
    if (r.aia) add(i, line('aia'), -r.aia, -r.aiaCost);
  });
  return [...rows.values()].filter((r) => r.quantity > 1e-12 || r.cost > 1e-12);
}
