// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Portfolio across domains (#18, SPEC §4.6): rows of domain scenarios, each with a number
 * of labs, under one payer account.
 *
 * - Each lab is drawn independently. A row's labs share the row's scrambled Sobol' points,
 *   each lab in its own seeded random order (Latin supercube padding; independent
 *   scrambles of one sequence would correlate the labs). Row 0's first lab keeps the
 *   natural order, so a one-lab portfolio draws exactly what `labMonteCarlo` draws.
 * - The price change per year is drawn once per iteration and shared by every lab (taken
 *   from row 0's first lab's point).
 * - S3 Standard volume tiers are priced on the aggregate GB each month, as one payer
 *   account is billed; each row's share is pro rata to its GB, at its own discount. The
 *   institution total is also given with tiers priced per lab, to show the effect.
 * - Pooling measure: the relative band width (P_hi − P_lo) / median of the institution
 *   total, over the lab-weighted mean relative band width of one lab of each row.
 * - Rows may run different horizons. Each row's equivalents use its own; the
 *   institution's run to the longest, with months past a row's horizon costing nothing.
 */
import { equivalents, type Equivalents } from './equivalents.ts';
import {
  DEFAULT_DRAWS,
  EQUIVALENT_KEYS,
  UNIFORMS_PER_DRAW,
  childSeed,
  drawScenario,
  drawTriple,
  mulberry32,
  permutation,
  quantilesInPlace,
  scenarioParams,
  uniforms,
  type Band,
  type Confidence,
  type EquivalentKey,
  type LabScenario,
  type McOptions,
  type Sampling,
} from './montecarlo.ts';
import type { Triple } from './ranges.ts';
import { simLab, stdCost } from './storage.ts';
import { APPROACHES, type Approach, type LabResult, type S3Rates } from './types.ts';

export type PortfolioRow = {
  /** A preset id or a saved scenario's name. */
  id: string;
  /** The row's lab; its price change is ignored in favour of the portfolio's. */
  scenario: LabScenario;
  /** Number of labs, a whole number ≥ 1. */
  labs: number;
};

export type Portfolio = {
  rows: PortfolioRow[];
  /** One payer account: an enterprise agreement prices every lab at the top tier. */
  enterprise?: boolean;
  /** Price change per year (percent), shared by every lab. */
  priceChange: Triple;
};

export type EquivalentBands = Record<EquivalentKey, Band | null>;

export type PortfolioBands = {
  seed: number;
  draws: number;
  confidence: Confidence;
  sampling: Sampling;
  /** Months in the institution's horizon: the longest row's. */
  months: number;
  rows: { id: string; labs: number; months: number; bands: Record<Approach, EquivalentBands> }[];
  /** All rows together, tiers on the aggregate GB. */
  institution: Record<Approach, EquivalentBands>;
  /** The institution total with tiers priced per lab, for comparison. */
  perLabTiers: Record<Approach, Band>;
  /** Institution relative band width over the lab-weighted mean of one lab per row; null if undefined. */
  pooling: Record<Approach, number | null>;
};

/** Accumulates labs into rows and the institution for one set of draws. */
class Book {
  readonly rowMonthly: Record<Approach, Float64Array>[];
  readonly rowStored: Float64Array[];
  /** Σ discount × GB in tiered lines, per row and approach. */
  readonly rowTierGB: Record<Approach, Float64Array>[];
  /** Σ GB in tiered lines, per approach: what the payer account is tiered on. */
  readonly tierGB: Record<Approach, Float64Array>;
  readonly perLabTotal: Record<Approach, number>;
  readonly tiered = new Set<Approach>();

  constructor(
    rows: number,
    readonly M: number,
  ) {
    const perApproach = () => Object.fromEntries(APPROACHES.map((a) => [a, new Float64Array(M)])) as Record<Approach, Float64Array>;
    this.rowMonthly = Array.from({ length: rows }, perApproach);
    this.rowStored = Array.from({ length: rows }, () => new Float64Array(M));
    this.rowTierGB = Array.from({ length: rows }, perApproach);
    this.tierGB = perApproach();
    this.perLabTotal = Object.fromEntries(APPROACHES.map((a) => [a, 0])) as Record<Approach, number>;
  }

  clear(): void {
    for (const r of this.rowMonthly) for (const a of APPROACHES) r[a].fill(0);
    for (const r of this.rowTierGB) for (const a of APPROACHES) r[a].fill(0);
    for (const s of this.rowStored) s.fill(0);
    for (const a of APPROACHES) {
      this.tierGB[a].fill(0);
      this.perLabTotal[a] = 0;
    }
  }

  /** Adds `w` identical labs of row r: everything but tiered lines at once, tiered lines as GB. */
  add(r: number, run: LabResult, w: number): void {
    const monthly = this.rowMonthly[r] as Record<Approach, Float64Array>,
      tierGB = this.rowTierGB[r] as Record<Approach, Float64Array>,
      stored = this.rowStored[r] as Float64Array;
    for (const a of APPROACHES) {
      const src = run[a].monthly,
        dst = monthly[a];
      for (let m = 0; m < run.M; m++) dst[m] = (dst[m] as number) + w * (src[m] as number);
      this.perLabTotal[a] += w * run[a].total;
    }
    for (const s of run.lines) {
      if (s.stdTier === undefined) continue;
      const a = s.approach;
      this.tiered.add(a);
      const dst = monthly[a],
        own = tierGB[a],
        all = this.tierGB[a],
        q = s.quantity,
        idx = run.priceIndex;
      for (let m = 0; m < run.M; m++) {
        const gb = q[m] as number;
        if (gb === 0) continue;
        dst[m] = (dst[m] as number) - w * gb * s.rate * (idx[m] as number) * s.discount;
        own[m] = (own[m] as number) + w * s.discount * gb;
        all[m] = (all[m] as number) + w * gb;
      }
    }
    for (let m = 0; m < run.M; m++) stored[m] = (stored[m] as number) + w * (run.stored[m] as number);
  }

  /** Prices the tiered GB on the aggregate and shares it out pro rata. */
  settle(rates: S3Rates, enterprise: boolean, priceIndex: ArrayLike<number>): void {
    for (const a of this.tiered) {
      const all = this.tierGB[a];
      for (let m = 0; m < this.M; m++) {
        const G = all[m] as number;
        if (G <= 0) continue;
        const perGB = (stdCost(G, rates, enterprise) / G) * (priceIndex[m] as number);
        for (let r = 0; r < this.rowMonthly.length; r++) {
          const dst = (this.rowMonthly[r] as Record<Approach, Float64Array>)[a];
          dst[m] = (dst[m] as number) + ((this.rowTierGB[r] as Record<Approach, Float64Array>)[a][m] as number) * perGB;
        }
      }
    }
  }
}

type Evaluated = { rows: Record<Approach, Equivalents>[]; institution: Record<Approach, Equivalents> };

function evaluate(book: Book, rowMonths: readonly number[], r: number): Evaluated {
  const rows = book.rowMonthly.map(
    (monthly, i) =>
      Object.fromEntries(
        APPROACHES.map((a) => [a, equivalents(monthly[a].subarray(0, rowMonths[i]), (book.rowStored[i] as Float64Array).subarray(0, rowMonths[i]), r)]),
      ) as Record<Approach, Equivalents>,
  );
  const instStored = new Float64Array(book.M);
  for (const s of book.rowStored) for (let m = 0; m < book.M; m++) instStored[m] = (instStored[m] as number) + (s[m] as number);
  const institution = {} as Record<Approach, Equivalents>;
  for (const a of APPROACHES) {
    const monthly = new Float64Array(book.M);
    for (const rm of book.rowMonthly) for (let m = 0; m < book.M; m++) monthly[m] = (monthly[m] as number) + (rm[a][m] as number);
    institution[a] = equivalents(monthly, instStored, r);
  }
  return { rows, institution };
}

const priceIndexFor = (g: number, M: number) => Float64Array.from({ length: M }, (_, i) => (g === 0 ? 1 : Math.pow(1 + g, Math.floor(i / 12))));

/**
 * One block of iterations' results, so iterations can be split across workers and merged:
 * series-major, `data[s × (to − from) + (d − from)]`. Series per row, approach and
 * equivalent; then the institution's; then the per-lab-tier totals; then one lab of each row.
 */
export type PortfolioDraws = { from: number; to: number; series: number; data: Float64Array };

const NA = APPROACHES.length,
  NK = EQUIVALENT_KEYS.length;
const rowSeries = (i: number, a: number, k: number) => i * NA * NK + a * NK + k;
const instSeries = (R: number, a: number, k: number) => R * NA * NK + a * NK + k;
const perLabSeries = (R: number, a: number) => R * NA * NK + NA * NK + a;
const oneLabSeries = (R: number, i: number, a: number) => R * NA * NK + NA * NK + NA + i * NA + a;
/** Series in a PortfolioDraws block for R rows. */
export const portfolioSeries = (R: number) => R * NA * NK + NA * NK + NA + R * NA;

function setup(p: Portfolio, rates: S3Rates, opts: McOptions) {
  if (p.rows.length === 0) throw new Error('a portfolio needs at least one row');
  for (const row of p.rows) if (!Number.isInteger(row.labs) || row.labs < 1) throw new RangeError(`row ${row.id}: labs must be a whole number ≥ 1`);
  const draws = opts.draws ?? DEFAULT_DRAWS;
  const enterprise = p.enterprise ?? false;
  const scenarios = p.rows.map((row) => ({ ...row.scenario, enterprise, priceChange: p.priceChange }));
  const run = (i: number, lab: LabScenario['lab'], g: number) =>
    simLab(scenarioParams(scenarios[i] as LabScenario, lab), rates, { panels: false, priceChange: g / 100 });
  // Deterministic base: every lab at its preset values, price change at base.
  const baseRuns = p.rows.map((_, i) => run(i, (scenarios[i] as LabScenario).lab, p.priceChange.base));
  const rowMonths = baseRuns.map((x) => x.M);
  return { draws, enterprise, scenarios, run, baseRuns, rowMonths, M: Math.max(...rowMonths), r: opts.discountRate ?? 0 };
}

/** Iterations from..to−1 of the portfolio Monte Carlo; the same numbers whichever block computes them. */
export function portfolioDraws(p: Portfolio, rates: S3Rates, opts: McOptions, from = 0, to?: number): PortfolioDraws {
  const { draws, enterprise, scenarios, run, rowMonths, M, r } = setup(p, rates, opts);
  const end = to ?? draws;
  if (!(Number.isInteger(from) && Number.isInteger(end) && 0 <= from && from <= end && end <= draws)) throw new RangeError(`draw block ${from}..${end} is outside 0..${draws}`);
  const R = p.rows.length,
    n = end - from,
    S = portfolioSeries(R);
  const data = new Float64Array(S * n);
  const book = new Book(R, M);
  const sampling = opts.sampling ?? 'sobol';

  // Each row's points; each further lab takes them in its own seeded order.
  const U = p.rows.map((_, i) => uniforms(draws, UNIFORMS_PER_DRAW, mulberry32(i === 0 ? opts.seed : childSeed(opts.seed, i)), sampling));
  const orders = p.rows.map((row, i) => Array.from({ length: row.labs }, (_, j) => (j === 0 && i === 0 ? null : permutation(draws, mulberry32(childSeed(opts.seed, 1000 + i * 100003 + j))))));

  const U0 = U[0] as Float64Array;
  for (let d = from; d < end; d++) {
    const at0 = d - from;
    const g = drawTriple(U0[d * UNIFORMS_PER_DRAW + UNIFORMS_PER_DRAW - 1] as number, p.priceChange, false);
    book.clear();
    p.rows.forEach((row, i) => {
      const order = orders[i] as (Int32Array | null)[];
      for (let j = 0; j < row.labs; j++) {
        const o = order[j];
        const at = o ? (o[d] as number) : d;
        const x = drawScenario(scenarios[i] as LabScenario, U[i] as Float64Array, at * UNIFORMS_PER_DRAW);
        const res = run(i, x.lab, g);
        book.add(i, res, 1);
        if (j === 0) APPROACHES.forEach((a, ai) => (data[oneLabSeries(R, i, ai) * n + at0] = res[a].total));
      }
    });
    book.settle(rates, enterprise, priceIndexFor(g / 100, M));
    const e = evaluate(book, rowMonths, r);
    APPROACHES.forEach((a, ai) => {
      data[perLabSeries(R, ai) * n + at0] = book.perLabTotal[a];
      EQUIVALENT_KEYS.forEach((k, ki) => {
        e.rows.forEach((row, i) => (data[rowSeries(i, ai, ki) * n + at0] = row[a][k] ?? NaN));
        data[instSeries(R, ai, ki) * n + at0] = e.institution[a][k] ?? NaN;
      });
    });
  }
  return { from, to: end, series: S, data };
}

/** Bands from blocks of draws that together cover every iteration once, in any order. */
export function portfolioBands(p: Portfolio, rates: S3Rates, opts: McOptions, blocks: readonly PortfolioDraws[]): PortfolioBands {
  const { draws, enterprise, baseRuns, rowMonths, M, r } = setup(p, rates, opts);
  const R = p.rows.length,
    S = portfolioSeries(R);
  const sorted = [...blocks].sort((x, y) => x.from - y.from);
  let next = 0;
  for (const b of sorted) {
    if (b.from !== next || b.series !== S || b.data.length !== S * (b.to - b.from)) throw new RangeError('draw blocks must cover 0..draws once, for this portfolio');
    next = b.to;
  }
  if (next !== draws) throw new RangeError('draw blocks must cover 0..draws once, for this portfolio');
  /** One series across every iteration. */
  const series = (s: number) => {
    const out = new Float64Array(draws);
    for (const b of sorted) out.set(b.data.subarray(s * (b.to - b.from), (s + 1) * (b.to - b.from)), b.from);
    return out;
  };

  const book = new Book(R, M);
  baseRuns.forEach((x, i) => book.add(i, x, (p.rows[i] as PortfolioRow).labs));
  book.settle(rates, enterprise, priceIndexFor(p.priceChange.base / 100, M));
  const base = evaluate(book, rowMonths, r);
  const basePerLab = { ...book.perLabTotal };

  const confidence = opts.confidence ?? 0.8;
  const alpha = (1 - confidence) / 2;
  const qs = [alpha, 0.5, 1 - alpha];
  const band = (b: number, v: Float64Array): Band => {
    const [lower, median, upper] = quantilesInPlace(v, qs) as [number, number, number];
    return { base: b, median, lower, upper };
  };
  const bandsOf = (eq: Record<Approach, Equivalents>, at: (ai: number, ki: number) => number) =>
    Object.fromEntries(
      APPROACHES.map((a, ai) => [
        a,
        Object.fromEntries(
          EQUIVALENT_KEYS.map((k, ki) => {
            const b = eq[a][k],
              x = series(at(ai, ki));
            return [k, b === null || x.some(Number.isNaN) ? null : band(b, x)];
          }),
        ),
      ]),
    ) as Record<Approach, EquivalentBands>;

  const institution = bandsOf(base.institution, (ai, ki) => instSeries(R, ai, ki));
  const rbw = (b: Band | null) => (b && b.median > 0 ? (b.upper - b.lower) / b.median : null);
  const labs = p.rows.reduce((s, row) => s + row.labs, 0);
  const pooling = {} as Record<Approach, number | null>;
  APPROACHES.forEach((a, ai) => {
    let weighted = 0,
      ok = true;
    p.rows.forEach((row, i) => {
      const w = rbw(band(0, series(oneLabSeries(R, i, ai))));
      if (w === null) ok = false;
      else weighted += (row.labs * w) / labs;
    });
    const inst = rbw(institution[a].total);
    pooling[a] = ok && inst !== null && weighted > 0 ? inst / weighted : null;
  });

  return {
    seed: opts.seed,
    draws,
    confidence,
    sampling: opts.sampling ?? 'sobol',
    months: M,
    rows: p.rows.map((row, i) => ({
      id: row.id,
      labs: row.labs,
      months: rowMonths[i] as number,
      bands: bandsOf(base.rows[i] as Record<Approach, Equivalents>, (ai, ki) => rowSeries(i, ai, ki)),
    })),
    institution,
    perLabTiers: Object.fromEntries(APPROACHES.map((a, ai) => [a, band(basePerLab[a], series(perLabSeries(R, ai)))])) as Record<Approach, Band>,
    pooling,
  };
}

/** Bands for every row, the institution total under aggregate and per-lab tiers, and the pooling measure. */
export function portfolioMonteCarlo(p: Portfolio, rates: S3Rates, opts: McOptions): PortfolioBands {
  return portfolioBands(p, rates, opts, [portfolioDraws(p, rates, opts)]);
}
