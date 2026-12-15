// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Seeded Monte Carlo over a lab's uncertain inputs (#14, SPEC §4.5).
 *
 * - Each uncertain input is drawn independently: triangular on (lax, base,
 *   conservative), or from three points with weights ¼, ½, ¼ for discrete inputs.
 * - The price change per year is drawn once per iteration; a portfolio shares it
 *   across all labs (#18).
 * - 8,192 draws by default: scrambled Sobol' points seeded from a PRNG, so a band is
 *   reproducible from its seed and steadier than plain Monte Carlo at the same count.
 * - Bands are quantiles: P10–P90 at 80 % confidence (default), P5–P95 at 90 %. Lax is
 *   the lower quantile, conservative the upper. The base case is the deterministic run
 *   at the preset values; the median is reported beside it.
 *
 * Pure: runs in Node for tests and in the site's Web Worker unchanged.
 */
import { labEquivalents, type Equivalents } from './equivalents.ts';
import { labParamsFromPage, type LabPageValues } from './inputs.ts';
import { DISCRETE, UNCERTAIN_LAB, type Range, type Triple, type UncertainLabKey } from './ranges.ts';
import { DISCRETE_ONPREM, ONPREM_KEYS, onPrem, type OnPremScenario, type OnPremValues } from './onprem.ts';
import { sobolPoints } from './sobol.ts';
import { simLab } from './storage.ts';
import { APPROACHES, type Approach, type LabParams, type S3Rates } from './types.ts';

/**
 * 8,192 = 2^13 draws: at 2,000 plain draws the P10/P90 of the presets moved up to 3.9 %
 * across five seeds, against SPEC §8's 1 %; scrambled Sobol' at 2^13 keeps them within it
 * (measurements on #14).
 */
export const DEFAULT_DRAWS = 8192;
export type Confidence = 0.8 | 0.9;

/** mulberry32: a small seedable PRNG, uniform on [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Inverse CDF of the triangular distribution with min a, mode c, max b, at u in [0, 1). */
export function triangular(u: number, a: number, c: number, b: number): number {
  if (b <= a) return c;
  const fc = (c - a) / (b - a);
  return u < fc ? a + Math.sqrt(u * (b - a) * (c - a)) : b - Math.sqrt((1 - u) * (b - a) * (b - c));
}

/** Three-point draw: lax with weight ¼, base ½, conservative ¼. */
export function threePoint(u: number, t: Triple): number {
  return u < 0.25 ? t.lax : u < 0.75 ? t.base : t.conservative;
}

/** One draw of a triple; always consumes exactly one uniform, so draw sequences stay aligned. */
export function drawTriple(u: number, t: Triple, discrete: boolean): number {
  if (discrete) return threePoint(u, t);
  if (t.lax === t.base && t.base === t.conservative) return t.base;
  return triangular(u, Math.min(t.lax, t.conservative), t.base, Math.max(t.lax, t.conservative));
}

/**
 * Quantile q of sorted values, linear interpolation between order statistics
 * (Hyndman–Fan type 7, the default of R and NumPy).
 */
export function quantile(sorted: ArrayLike<number>, q: number): number {
  const n = sorted.length;
  if (n === 0) return NaN;
  const h = (n - 1) * q,
    lo = Math.floor(h),
    hi = Math.min(n - 1, lo + 1);
  return (sorted[lo] as number) + (h - lo) * ((sorted[hi] as number) - (sorted[lo] as number));
}

/** Rearranges a[left..right] so a[k] holds the value it would have if sorted (Hoare selection). */
function select(a: Float64Array, left: number, right: number, k: number): void {
  const swap = (i: number, j: number) => {
    const t = a[i] as number;
    a[i] = a[j] as number;
    a[j] = t;
  };
  while (right > left) {
    const mid = (left + right) >>> 1;
    if ((a[mid] as number) < (a[left] as number)) swap(left, mid);
    if ((a[right] as number) < (a[left] as number)) swap(left, right);
    if ((a[right] as number) < (a[mid] as number)) swap(mid, right);
    const pivot = a[mid] as number;
    let i = left,
      j = right;
    while (i <= j) {
      while ((a[i] as number) < pivot) i++;
      while ((a[j] as number) > pivot) j--;
      if (i <= j) swap(i++, j--);
    }
    if (k <= j) right = j;
    else if (k >= i) left = i;
    else return;
  }
}

/**
 * Quantiles at qs (ascending) of values without NaN, by selection rather than a full
 * sort; reorders `values` in place. Type 7 (default) equals `quantile` on the sorted
 * array. Type 1 is the inverse of the empirical CDF, always one of the values: for
 * whole-number outputs such as keep years.
 */
export function quantilesInPlace(values: Float64Array, qs: readonly number[], type: 1 | 7 = 7): number[] {
  const n = values.length;
  const out: number[] = [];
  let from = 0;
  for (const q of qs) {
    if (n === 0) {
      out.push(NaN);
      continue;
    }
    if (type === 1) {
      const k = Math.min(n - 1, Math.max(0, Math.ceil(n * q) - 1));
      select(values, from, n - 1, k);
      out.push(values[k] as number);
      from = k;
      continue;
    }
    const h = (n - 1) * q,
      lo = Math.floor(h);
    select(values, from, n - 1, lo);
    const vLo = values[lo] as number;
    let vHi = vLo;
    if (lo + 1 < n && h > lo) {
      vHi = Infinity;
      for (let i = lo + 1; i < n; i++) if ((values[i] as number) < vHi) vHi = values[i] as number;
    }
    out.push(vLo + (h - lo) * (vHi - vLo));
    from = lo;
  }
  return out;
}

export type Band = { base: number; median: number; lower: number; upper: number };
/** A band over time: values at each listed month (1-based), here the end of every year. */
export type SeriesBand = { months: number[]; base: number[]; median: number[]; lower: number[]; upper: number[] };
export type EquivalentKey = 'total' | 'flatAnnual' | 'upfront' | 'perTBYrStored' | 'perTBYrPeak';
export const EQUIVALENT_KEYS: readonly EquivalentKey[] = ['total', 'flatAnnual', 'upfront', 'perTBYrStored', 'perTBYrPeak'];

export type ApproachBands = Record<EquivalentKey, Band | null> & {
  /** Cumulative spend at the end of each year, with its band (for the cumulative chart). */
  cumulative: SeriesBand;
  /** The draw whose total sits at the upper quantile, with its inputs (SPEC §6.2 "conservative" case). */
  conservativeDraw: { index: number; total: number; lab: LabPageValues; priceChange: number };
};

/** A lab to simulate: page values, its two checkboxes, and its uncertainty. */
export type LabScenario = {
  lab: LabPageValues;
  enterprise?: boolean;
  replica?: boolean;
  ranges: Record<UncertainLabKey, Range>;
  priceChange: Triple;
  /** The on-prem build-up to band beside the S3 approaches, on the same draws (#19). */
  onPrem?: OnPremScenario;
};

export type Sampling = 'sobol' | 'random';
export type McOptions = {
  seed: number;
  draws?: number;
  confidence?: Confidence;
  discountRate?: number;
  /**
   * 'sobol' (default): scrambled Sobol' points, one dimension per uncertain input, so the
   * draws fill the input space evenly; each seed is an independent scramble. 'random':
   * independent uniforms from the PRNG (plain Monte Carlo, kept for comparison).
   */
  sampling?: Sampling;
};

export type McResult = {
  seed: number;
  draws: number;
  confidence: Confidence;
  sampling: Sampling;
  bands: Record<Approach, ApproachBands>;
  /** The on-prem build-up's bands, when the scenario has one. */
  onPrem?: OnPremBands;
};

/** On-prem bands: the fixed equivalents and the cumulative step line's band. */
export type OnPremBands = Record<EquivalentKey, Band | null> & { cumulative: SeriesBand };

/** Number of uniforms one iteration consumes: one per uncertain input, then the price change. */
export const UNIFORMS_PER_DRAW = UNCERTAIN_LAB.length + 1;

/**
 * Uniforms for `draws` iterations × `dims` inputs, laid out [draw][dim], from the seeded
 * PRNG: scrambled Sobol' points ('sobol') or independent draws ('random').
 */
export function uniforms(draws: number, dims: number, rnd: () => number, sampling: Sampling): Float64Array {
  if (sampling === 'sobol') return sobolPoints(draws, dims, rnd);
  const u = new Float64Array(draws * dims);
  for (let i = 0; i < u.length; i++) u[i] = rnd();
  return u;
}

/** Page values → model inputs, carrying the scenario's checkboxes. */
export function scenarioParams(s: Pick<LabScenario, 'enterprise' | 'replica'>, lab: LabPageValues): LabParams {
  return { ...labParamsFromPage(lab), enterprise: s.enterprise ?? false, replica: s.replica ?? false };
}

/** One iteration's inputs from its uniforms: every uncertain input in UNCERTAIN_LAB order, then the price change. */
export function drawScenario(s: LabScenario, u: ArrayLike<number>, offset = 0): { lab: LabPageValues; priceChange: number } {
  const lab: LabPageValues = { ...s.lab };
  UNCERTAIN_LAB.forEach((k, i) => {
    lab[k] = drawTriple(u[offset + i] as number, s.ranges[k], DISCRETE.has(k));
  });
  return { lab, priceChange: drawTriple(u[offset + UNCERTAIN_LAB.length] as number, s.priceChange, false) };
}

/** A seed for stream k derived from a parent seed (portfolio rows and labs, on-prem inputs). */
export function childSeed(seed: number, k: number): number {
  return Math.floor(mulberry32((seed + Math.imul(k + 1, 0x9e3779b9)) >>> 0)() * 4294967296) >>> 0;
}

/** A seeded random order of 0..n−1 (Fisher–Yates). */
export function permutation(n: number, rnd: () => number): Int32Array {
  const o = Int32Array.from({ length: n }, (_, i) => i);
  for (let k = n - 1; k > 0; k--) {
    const t = Math.floor(rnd() * (k + 1));
    const x = o[k] as number;
    o[k] = o[t] as number;
    o[t] = x;
  }
  return o;
}

/** Stream for the on-prem inputs' points and their order, apart from the lab's. */
const ONPREM_STREAM = 7001;

/** One draw of the on-prem inputs from its uniforms, in ONPREM_KEYS order. */
export function drawOnPrem(s: OnPremScenario, u: ArrayLike<number>, offset = 0): OnPremValues {
  const v: OnPremValues = { ...s.values };
  ONPREM_KEYS.forEach((k, i) => {
    v[k] = drawTriple(u[offset + i] as number, s.ranges[k], DISCRETE_ONPREM.has(k));
  });
  return v;
}

/** Collects one cost stream's equivalents and year-end cumulative spend across draws. */
function tracker(draws: number, months: readonly number[]) {
  const values = Object.fromEntries(EQUIVALENT_KEYS.map((k) => [k, new Float64Array(draws)])) as Record<EquivalentKey, Float64Array>;
  const nulls = new Set<EquivalentKey>();
  const Y = months.length;
  // [year][draw], so each year's draws are contiguous.
  const cum = new Float64Array(draws * Y);
  return {
    values,
    record(d: number, eq: Equivalents, monthly: ArrayLike<number>) {
      for (const k of EQUIVALENT_KEYS) {
        const v = eq[k];
        if (v === null) nulls.add(k);
        values[k][d] = v ?? NaN;
      }
      let acc = 0,
        y = 0;
      for (let i = 0; i < monthly.length; i++) {
        acc += monthly[i] as number;
        if (i + 1 === months[y]) cum[y++ * draws + d] = acc;
      }
    },
    bands(baseEq: Equivalents, baseMonthly: ArrayLike<number>, qs: readonly number[]) {
      const b = {} as Record<EquivalentKey, Band | null>;
      for (const k of EQUIVALENT_KEYS) {
        const base = baseEq[k];
        if (base === null || nulls.has(k)) b[k] = null;
        else {
          const [lower, median, upper] = quantilesInPlace(Float64Array.from(values[k]), qs) as [number, number, number];
          b[k] = { base, median, lower, upper };
        }
      }
      const cumulative: SeriesBand = { months: [...months], base: [], median: [], lower: [], upper: [] };
      let acc = 0,
        y = 0;
      for (let i = 0; i < baseMonthly.length; i++) {
        acc += baseMonthly[i] as number;
        if (i + 1 !== months[y]) continue;
        const [lower, median, upper] = quantilesInPlace(cum.subarray(y * draws, (y + 1) * draws), qs) as [number, number, number];
        cumulative.base.push(acc);
        cumulative.median.push(median);
        cumulative.lower.push(lower);
        cumulative.upper.push(upper);
        y++;
      }
      return { ...b, cumulative };
    },
  };
}

/** Bands for every approach and fixed equivalent of one lab, and of its on-prem build-up if given. */
export function labMonteCarlo(s: LabScenario, rates: S3Rates, opts: McOptions): McResult {
  const draws = opts.draws ?? DEFAULT_DRAWS;
  const confidence = opts.confidence ?? 0.8;
  const r = opts.discountRate ?? 0;
  const alpha = (1 - confidence) / 2;
  const sampling = opts.sampling ?? 'sobol';
  const U = uniforms(draws, UNIFORMS_PER_DRAW, mulberry32(opts.seed), sampling);

  const baseRun = simLab(scenarioParams(s, s.lab), rates, { panels: false, priceChange: s.priceChange.base / 100 });
  const baseEq = labEquivalents(baseRun, r);
  const M = baseRun.M;

  const months: number[] = [];
  for (let m = 12; m <= M; m += 12) months.push(m);
  if (months.at(-1) !== M) months.push(M);
  const track = Object.fromEntries(APPROACHES.map((a) => [a, tracker(draws, months)])) as Record<Approach, ReturnType<typeof tracker>>;
  const inputs: { lab: LabPageValues; priceChange: number }[] = [];

  // On-prem inputs: their own points, taken in their own order (Latin supercube padding).
  const op = s.onPrem;
  const K = ONPREM_KEYS.length;
  const opU = op ? uniforms(draws, K, mulberry32(childSeed(opts.seed, ONPREM_STREAM)), sampling) : undefined;
  const opOrder = op ? permutation(draws, mulberry32(childSeed(opts.seed, ONPREM_STREAM + 1))) : undefined;
  const opTrack = op ? tracker(draws, months) : undefined;

  for (let d = 0; d < draws; d++) {
    const x = drawScenario(s, U, d * UNIFORMS_PER_DRAW);
    inputs.push(x);
    const run = simLab(scenarioParams(s, x.lab), rates, { panels: false, priceChange: x.priceChange / 100 });
    if (run.M !== M) throw new Error('horizon changed between draws');
    const eq = labEquivalents(run, r);
    for (const a of APPROACHES) track[a].record(d, eq[a], run[a].monthly);
    if (op && opU && opOrder && opTrack) {
      const o = onPrem(drawOnPrem(op, opU, (opOrder[d] as number) * K), run.stored, r);
      opTrack.record(d, o.equivalents, o.monthly);
    }
  }

  const qs = [alpha, 0.5, 1 - alpha];
  const bands = {} as Record<Approach, ApproachBands>;
  for (const a of APPROACHES) {
    const b = track[a].bands(baseEq[a], baseRun[a].monthly, qs);
    // The draw nearest the upper quantile of the total, with its inputs.
    const totals = track[a].values.total;
    const target = (b.total as Band).upper;
    let best = 0;
    for (let d = 1; d < draws; d++) if (Math.abs((totals[d] as number) - target) < Math.abs((totals[best] as number) - target)) best = d;
    const pick = inputs[best] as { lab: LabPageValues; priceChange: number };
    bands[a] = { ...b, conservativeDraw: { index: best, total: totals[best] as number, ...pick } };
  }
  const result: McResult = { seed: opts.seed, draws, confidence, sampling, bands };
  if (op && opTrack) {
    const o = onPrem(op.values, baseRun.stored, r);
    result.onPrem = opTrack.bands(o.equivalents, o.monthly, qs);
  }
  return result;
}
