// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * The in-console half of lading-estimate.json (SPEC §6.3, #43): the usage lines of an
 * AWS Billing and Cost Management workload estimate, for someone who wants the estimate
 * at their own account's rates. lading-estimate.sh posts them with the AWS CLI. No
 * account ID is written here: the script fills `usageAccountId` from the caller's
 * identity when it runs.
 *
 * As measured on 2026-12-17 (#42, rates/bcm-mapping.json), BCM prices each line on its
 * own, at the rate of the tier its whole quantity reaches. `bcmExpected` is what the
 * estimate should show on that rule. The explorer graduates through the tiers, as AWS
 * bills a month, and the gap is the `tiers` difference.
 */
import { simLab, s3Rates, type Confidence, type Preset, type PresetIndex, type RateFile, type RateLine } from '@lading/model';
import { caseInputs, PAGE_BANDS, presetScenario, type Case, type ExportApproach, type LabExport } from './estimate.ts';

export const BCM_RATE_TYPE = 'BEFORE_DISCOUNTS';

export type BcmLine = { key: string; group: string; serviceCode: string; usageType: string; operation: string; amount: number };
/** A model line with no Price List usage type, so no BCM line: its list cost that month. */
export type BcmNotExported = { line: string; reason: string; cost: number };
export type BcmEstimate = {
  /** The workload estimate's name: letters, digits and hyphens, at most 64. */
  name: string;
  rateType: typeof BCM_RATE_TYPE;
  /** The run-rate month the lines are for, 1-based. */
  month: number;
  lines: BcmLine[];
  /** The explorer's figure for that month at list price and today's rates, USD: no discount, no price change. */
  expectedCost: number;
  /** What BCM should show for the lines, USD: each priced alone, whole at its tier (#42). */
  bcmExpected: number;
  /** bcmExpected − (expectedCost − Σ notExported): BCM's whole-tier pricing against graduated tiers. */
  tiers: number;
  /** The page's EDP and PPA together, as the share of list price paid: 0.9 for 10% off. */
  discount: number;
  /** Publication date of the S3 offer the figures use. */
  rateDate: string;
  notExported: BcmNotExported[];
};

/** Lines confirmed by the mapping check, as `serviceCode|usageType|operation`. */
export type Confirmed = ReadonlySet<string>;
export const tripleKey = (l: { serviceCode: string; usageType: string; operation: string }) => `${l.serviceCode}|${l.usageType}|${l.operation}`;

/** The confirmed triples in a rates/bcm-mapping.json. */
export function confirmedTriples(m: { lines: Record<string, { serviceCode: string; usageType: string; operation: string; ok: boolean } | undefined> }): Confirmed {
  return new Set(
    Object.values(m.lines)
      .filter((l): l is NonNullable<typeof l> => Boolean(l?.ok))
      .map(tripleKey),
  );
}

/** BCM's price of `amount`: the whole quantity at the tier it reaches (measured, #42). */
export function bcmCost(line: Pick<RateLine, 'tiers'>, amount: number): number {
  let price = line.tiers[0]?.price ?? NaN;
  for (const t of line.tiers) if (amount >= t.from) price = t.price;
  return amount * price;
}

const NO_USAGE_TYPE = 'derived in the model from Price List rates; no usage type carries it';
const UNCONFIRMED = 'its usage type is not confirmed by the BCM mapping check';
const clean = (s: string, max: number) => s.replace(/[^a-zA-Z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max);

/** The workload estimate for a lab's run rate in one month. */
export function bcmEstimate(x: Pick<LabExport, 'preset' | 'approach' | 'params' | 'month'>, file: RateFile, confirmed: Confirmed): BcmEstimate {
  // Today's list prices: BEFORE_DISCOUNTS prices at list, with no change over the years.
  const run = simLab({ ...x.params, edp: 0, ppa: 0 }, s3Rates(file), { priceChange: 0 });
  const month = x.month ?? run.N;
  if (!(Number.isInteger(month) && month >= 1 && month <= run.M)) throw new RangeError(`month ${month} is outside 1..${run.M}`);
  const i = month - 1;
  const group = clean(`${x.preset}-${x.approach}`, 30);
  const byTriple = new Map<string, { serviceCode: string; usageType: string; operation: string; amount: number }>();
  const notExported: BcmNotExported[] = [];
  let expectedCost = 0;
  for (const l of run.lines) {
    if (l.approach !== x.approach) continue;
    const q = l.quantity[i] as number,
      c = l.cost[i] as number;
    expectedCost += c;
    if (q === 0 && c === 0) continue;
    if (!l.serviceCode || !l.usageType) {
      notExported.push({ line: l.line, reason: NO_USAGE_TYPE, cost: c });
      continue;
    }
    const t = { serviceCode: l.serviceCode, usageType: l.usageType, operation: l.operation ?? '' };
    if (!confirmed.has(tripleKey(t))) {
      notExported.push({ line: l.line, reason: UNCONFIRMED, cost: c });
      continue;
    }
    // A tiered line's tiers, and lines sharing a usage type, are one usage line, as on a bill.
    const k = tripleKey(t);
    const had = byTriple.get(k);
    if (had) had.amount += q;
    else byTriple.set(k, { ...t, amount: q });
  }
  const rateOf = (t: { serviceCode: string; usageType: string; operation: string }) => Object.values(file.s3).find((r) => tripleKey(r) === tripleKey(t));
  let bcmExpected = 0;
  const lines = [...byTriple.values()].map((t, n) => {
    const r = rateOf(t);
    if (!r) throw new Error(`no rate line for ${tripleKey(t)}`);
    bcmExpected += bcmCost(r, t.amount);
    return { key: `L${n + 1}`, group, ...t };
  });
  const s3 = file.offers.find((o) => o.serviceCode === 'AmazonS3' && o.region === file.region);
  const skipped = notExported.reduce((s, n) => s + n.cost, 0);
  return {
    name: clean(`lading-${x.preset}-${x.approach}-month-${month}`, 64),
    rateType: BCM_RATE_TYPE,
    month,
    lines,
    expectedCost,
    bcmExpected,
    tiers: bcmExpected - (expectedCost - skipped),
    discount: (1 - x.params.edp) * (1 - x.params.ppa),
    rateDate: s3?.publicationDate ?? '',
    notExported,
  };
}

/** A preset's workload estimate in one case, from the same inputs as presetEstimate. */
export function presetBcm(
  preset: Preset,
  index: Pick<PresetIndex, 'priceChangePerYear'>,
  approach: ExportApproach,
  c: Case,
  file: RateFile,
  confirmed: Confirmed,
  opts: { replica?: boolean; month?: number; bands?: { seed: number; confidence: Confidence; draws?: number } } = {},
): BcmEstimate {
  const s = presetScenario(preset, index, { replica: opts.replica ?? false });
  const inputs = caseInputs(s, approach, c, file, opts.bands ?? PAGE_BANDS);
  return bcmEstimate({ preset: preset.id, approach, params: inputs.params, ...(opts.month !== undefined ? { month: opts.month } : {}) }, file, confirmed);
}
