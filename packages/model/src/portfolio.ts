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
  drawScenario,
  drawTriple,
  mulberry32,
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

/** A seed for stream k derived from a parent seed. */
function childSeed(seed: number, k: number): number {
  return Math.floor(mulberry32((seed + Math.imul(k + 1, 0x9e3779b9)) >>> 0)() * 4294967296) >>> 0;
}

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

/** Bands for every row, the institution total under aggregate and per-lab tiers, and the pooling measure. */
export function portfolioMonteCarlo(p: Portfolio, rates: S3Rates, opts: McOptions): PortfolioBands {
  if (p.rows.length === 0) throw new Error('a portfolio needs at least one row');
  for (const row of p.rows) if (!Number.isInteger(row.labs) || row.labs < 1) throw new RangeError(`row ${row.id}: labs must be a whole number ≥ 1`);
  const draws = opts.draws ?? DEFAULT_DRAWS;
  const confidence = opts.confidence ?? 0.8;
  const sampling = opts.sampling ?? 'sobol';
  const r = opts.discountRate ?? 0;
  const alpha = (1 - confidence) / 2;
  const enterprise = p.enterprise ?? false;
  const scenarios = p.rows.map((row) => ({ ...row.scenario, enterprise, priceChange: p.priceChange }));
  const run = (i: number, lab: LabScenario['lab'], g: number) =>
    simLab(scenarioParams(scenarios[i] as LabScenario, lab), rates, { panels: false, priceChange: g / 100 });

  // Deterministic base: every lab at its preset values, price change at base.
  const baseRuns = p.rows.map((_, i) => run(i, (scenarios[i] as LabScenario).lab, p.priceChange.base));
  const rowMonths = baseRuns.map((x) => x.M);
  const M = Math.max(...rowMonths);
  const book = new Book(p.rows.length, M);
  baseRuns.forEach((x, i) => book.add(i, x, (p.rows[i] as PortfolioRow).labs));
  book.settle(rates, enterprise, priceIndexFor(p.priceChange.base / 100, M));
  const base = evaluate(book, rowMonths, r);
  const basePerLab = { ...book.perLabTotal };

  // Each row's points; each further lab takes them in its own seeded order.
  const U = p.rows.map((_, i) => uniforms(draws, UNIFORMS_PER_DRAW, mulberry32(i === 0 ? opts.seed : childSeed(opts.seed, i)), sampling));
  const orders = p.rows.map((row, i) =>
    Array.from({ length: row.labs }, (_, j) => {
      if (j === 0 && i === 0) return null;
      const rnd = mulberry32(childSeed(opts.seed, 1000 + i * 100003 + j));
      const o = Int32Array.from({ length: draws }, (_, d) => d);
      for (let k = draws - 1; k > 0; k--) {
        const t = Math.floor(rnd() * (k + 1));
        const x = o[k] as number;
        o[k] = o[t] as number;
        o[t] = x;
      }
      return o;
    }),
  );

  const keyArrays = () => Object.fromEntries(APPROACHES.map((a) => [a, Object.fromEntries(EQUIVALENT_KEYS.map((k) => [k, new Float64Array(draws)]))])) as Record<Approach, Record<EquivalentKey, Float64Array>>;
  const rowValues = p.rows.map(keyArrays);
  const instValues = keyArrays();
  const perLab = Object.fromEntries(APPROACHES.map((a) => [a, new Float64Array(draws)])) as Record<Approach, Float64Array>;
  const oneLab = p.rows.map(() => Object.fromEntries(APPROACHES.map((a) => [a, new Float64Array(draws)])) as Record<Approach, Float64Array>);

  const U0 = U[0] as Float64Array;
  for (let d = 0; d < draws; d++) {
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
        if (j === 0) for (const a of APPROACHES) (oneLab[i] as Record<Approach, Float64Array>)[a][d] = res[a].total;
      }
    });
    book.settle(rates, enterprise, priceIndexFor(g / 100, M));
    const e = evaluate(book, rowMonths, r);
    for (const a of APPROACHES) {
      perLab[a][d] = book.perLabTotal[a];
      for (const k of EQUIVALENT_KEYS) {
        e.rows.forEach((row, i) => ((rowValues[i] as Record<Approach, Record<EquivalentKey, Float64Array>>)[a][k][d] = row[a][k] ?? NaN));
        instValues[a][k][d] = e.institution[a][k] ?? NaN;
      }
    }
  }

  const qs = [alpha, 0.5, 1 - alpha];
  const band = (b: number, v: Float64Array): Band => {
    const [lower, median, upper] = quantilesInPlace(v, qs) as [number, number, number];
    return { base: b, median, lower, upper };
  };
  const bandsOf = (eq: Record<Approach, Equivalents>, v: Record<Approach, Record<EquivalentKey, Float64Array>>) =>
    Object.fromEntries(
      APPROACHES.map((a) => [
        a,
        Object.fromEntries(
          EQUIVALENT_KEYS.map((k) => {
            const b = eq[a][k],
              x = v[a][k];
            return [k, b === null || x.some(Number.isNaN) ? null : band(b, x)];
          }),
        ),
      ]),
    ) as Record<Approach, EquivalentBands>;

  const institution = bandsOf(base.institution, instValues);
  const rbw = (b: Band | null) => (b && b.median > 0 ? (b.upper - b.lower) / b.median : null);
  const labs = p.rows.reduce((s, row) => s + row.labs, 0);
  const pooling = {} as Record<Approach, number | null>;
  for (const a of APPROACHES) {
    let weighted = 0,
      ok = true;
    p.rows.forEach((row, i) => {
      const w = rbw(band(0, (oneLab[i] as Record<Approach, Float64Array>)[a]));
      if (w === null) ok = false;
      else weighted += (row.labs * w) / labs;
    });
    const inst = rbw(institution[a].total);
    pooling[a] = ok && inst !== null && weighted > 0 ? inst / weighted : null;
  }

  return {
    seed: opts.seed,
    draws,
    confidence,
    sampling,
    months: M,
    rows: p.rows.map((row, i) => ({
      id: row.id,
      labs: row.labs,
      months: rowMonths[i] as number,
      bands: bandsOf(base.rows[i] as Record<Approach, Equivalents>, rowValues[i] as Record<Approach, Record<EquivalentKey, Float64Array>>),
    })),
    institution,
    perLabTiers: Object.fromEntries(APPROACHES.map((a) => [a, band(basePerLab[a], perLab[a])])) as Record<Approach, Band>,
    pooling,
  };
}
