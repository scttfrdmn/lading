// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** Portfolio across domains (#18, SPEC §4.6) against SPEC §8 "Portfolio". */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  APPROACHES,
  EQUIVALENT_KEYS,
  labMonteCarlo,
  labRanges,
  portfolioBands,
  portfolioDraws,
  portfolioMonteCarlo,
  type LabScenario,
  type Portfolio,
  type Preset,
  type PresetIndex,
  type S3Rates,
} from '../src/index.ts';

const read = <T>(f: string): T => JSON.parse(readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8')) as T;
const index = read<PresetIndex>('presets/index.json');
const presets = index.order.map((id) => read<Preset>(`presets/${id}.json`));
const rates = read<{ RATE: S3Rates }>('fixtures/golden/tables.json').RATE;
const scenario = (p: Preset): LabScenario => ({ lab: p.lab, ranges: labRanges(p.lab, p.ranges), priceChange: index.priceChangePerYear });
const byId = (id: string) => presets.find((p) => p.id === id) as Preset;
const rel = (a: number, b: number) => Math.abs(a - b) / Math.max(Math.abs(b), Number.MIN_VALUE);
const draws = 512;
/** No price uncertainty, to isolate the labs' own. */
const NO_PRICE_CHANGE = { lax: 0, base: 0, conservative: 0 };

describe('one-lab portfolio equals the single-lab result (SPEC §8)', () => {
  it.each(presets.map((p) => [p.id, p] as const))('%s', (_id, p) => {
    const s = scenario(p);
    const pf = portfolioMonteCarlo({ rows: [{ id: p.id, scenario: s, labs: 1 }], priceChange: index.priceChangePerYear }, rates, { seed: 5, draws });
    const one = labMonteCarlo(s, rates, { seed: 5, draws });
    for (const a of APPROACHES) {
      for (const k of EQUIVALENT_KEYS) {
        const x = pf.institution[a][k],
          y = one.bands[a][k];
        if (y === null) {
          expect(x).toBeNull();
          continue;
        }
        for (const e of ['base', 'lower', 'median', 'upper'] as const) expect(rel(x?.[e] as number, y[e]), `${a} ${k} ${e}`).toBeLessThan(1e-12);
      }
      // With tiers priced per lab, one lab is the single-lab run itself.
      const t = one.bands[a].total as NonNullable<(typeof one.bands)[typeof a]['total']>;
      expect(pf.perLabTiers[a]).toEqual({ base: t.base, median: t.median, lower: t.lower, upper: t.upper });
      if (pf.pooling[a] !== null) expect(pf.pooling[a]).toBeCloseTo(1, 9);
    }
    expect(pf.rows[0]?.bands).toEqual(pf.institution);
  });
});

describe('aggregate tiers (SPEC §4.6)', () => {
  const rows = presets.map((p) => ({ id: p.id, scenario: scenario(p), labs: 3 }));
  const pf = portfolioMonteCarlo({ rows, priceChange: index.priceChangePerYear }, rates, { seed: 1, draws });

  it('aggregate-tier total ≤ per-lab-tier total, at base and across the band (SPEC §8)', () => {
    for (const a of APPROACHES) {
      const agg = pf.institution[a].total,
        per = pf.perLabTiers[a];
      for (const e of ['base', 'lower', 'median', 'upper'] as const) expect(agg?.[e], `${a} ${e}`).toBeLessThanOrEqual(per[e] * (1 + 1e-12));
    }
    // 24 labs cross the 50 TB tier edge, so the tiered approaches pay strictly less.
    for (const a of ['naive', 'std', 'it'] as const) expect(pf.institution[a].total?.base).toBeLessThan(pf.perLabTiers[a].base);
  });

  it('rows add up to the institution', () => {
    for (const a of APPROACHES) {
      const sum = pf.rows.reduce((s, r) => s + (r.bands[a].total?.base as number), 0);
      expect(rel(sum, pf.institution[a].total?.base as number)).toBeLessThan(1e-12);
    }
  });

  it('runs to the longest horizon; each row keeps its own', () => {
    expect(pf.months).toBe(Math.max(...pf.rows.map((r) => r.months)));
    for (const r of pf.rows) {
      const p = byId(r.id);
      expect(r.months).toBe(((p.lab['years'] as number) + (p.lab['hold'] as number)) * 12);
      expect(r.labs).toBe(3);
    }
  });

  it('an enterprise payer bills every lab at the top tier, so aggregation changes nothing', () => {
    const e = portfolioMonteCarlo({ rows, enterprise: true, priceChange: index.priceChangePerYear }, rates, { seed: 1, draws: 64 });
    for (const a of APPROACHES) expect(rel(e.institution[a].total?.base as number, e.perLabTiers[a].base)).toBeLessThan(1e-12);
  });
});

describe('pooling measure (SPEC §4.6)', () => {
  const s = scenario(byId('climate'));

  it('independent labs narrow the band of the total, about as 1/√n', () => {
    const pf = portfolioMonteCarlo({ rows: [{ id: 'climate', scenario: s, labs: 16 }], priceChange: NO_PRICE_CHANGE }, rates, { seed: 1, draws });
    expect(pf.pooling.std).toBeGreaterThan(0.2);
    expect(pf.pooling.std).toBeLessThan(0.33);
  }, 60_000);

  it('a shared price change keeps the labs from averaging it away', () => {
    const rows = [{ id: 'climate', scenario: s, labs: 16 }];
    const shared = portfolioMonteCarlo({ rows, priceChange: index.priceChangePerYear }, rates, { seed: 1, draws });
    const none = portfolioMonteCarlo({ rows, priceChange: NO_PRICE_CHANGE }, rates, { seed: 1, draws });
    expect(index.priceChangePerYear.lax).toBeLessThan(0);
    expect(shared.pooling.std).toBeGreaterThan(none.pooling.std as number);
    expect(shared.institution.campus.total).toEqual(none.institution.campus.total);
  }, 60_000);
});

describe('inputs and determinism', () => {
  const p: Portfolio = { rows: [{ id: 'general', scenario: scenario(byId('general')), labs: 2 }, { id: 'ml', scenario: scenario(byId('ml')), labs: 1 }], priceChange: index.priceChangePerYear };

  it('the same seed gives identical bands', () => {
    expect(portfolioMonteCarlo(p, rates, { seed: 2, draws: 128 })).toEqual(portfolioMonteCarlo(p, rates, { seed: 2, draws: 128 }));
  });

  it('labs within a row are drawn independently', () => {
    const two = portfolioMonteCarlo({ ...p, rows: [{ ...(p.rows[0] as Portfolio['rows'][number]), labs: 2 }] }, rates, { seed: 2, draws });
    const one = portfolioMonteCarlo({ ...p, rows: [{ ...(p.rows[0] as Portfolio['rows'][number]), labs: 1 }] }, rates, { seed: 2, draws });
    // Two identical labs would double the band; independent ones widen it by less.
    const w = (b: { lower: number; upper: number } | null) => (b ? b.upper - b.lower : NaN);
    expect(w(two.institution.std.total)).toBeLessThan(1.9 * w(one.institution.std.total));
  });

  it('rejects empty portfolios and lab counts that are not whole numbers ≥ 1', () => {
    expect(() => portfolioMonteCarlo({ ...p, rows: [] }, rates, { seed: 1, draws: 8 })).toThrow();
    for (const labs of [0, 1.5, -1]) expect(() => portfolioMonteCarlo({ ...p, rows: [{ ...(p.rows[0] as Portfolio['rows'][number]), labs }] }, rates, { seed: 1, draws: 8 })).toThrow(RangeError);
  });
});

describe('draw blocks (parallel workers, #20)', () => {
  const p: Portfolio = {
    rows: [
      { id: 'general', scenario: scenario(byId('general')), labs: 2 },
      { id: 'sensor', scenario: scenario(byId('sensor')), labs: 1 },
    ],
    priceChange: index.priceChangePerYear,
  };
  const opts = { seed: 6, draws: 300 };
  const whole = portfolioMonteCarlo(p, rates, opts);

  it('merging blocks gives the same bands as one run, in any order and any split', () => {
    for (const cuts of [[0, 300], [0, 1, 300], [0, 100, 200, 300], [0, 7, 150, 299, 300]]) {
      const blocks = cuts.slice(1).map((to, i) => portfolioDraws(p, rates, opts, cuts[i] as number, to));
      expect(portfolioBands(p, rates, opts, blocks)).toEqual(whole);
      expect(portfolioBands(p, rates, opts, [...blocks].reverse())).toEqual(whole);
    }
  });

  it('rejects blocks that miss or repeat iterations, or belong to another portfolio', () => {
    const a = portfolioDraws(p, rates, opts, 0, 150),
      b = portfolioDraws(p, rates, opts, 150, 300);
    expect(() => portfolioBands(p, rates, opts, [a])).toThrow(RangeError);
    expect(() => portfolioBands(p, rates, opts, [a, a, b])).toThrow(RangeError);
    const other = { ...p, rows: [p.rows[0] as Portfolio['rows'][number]] };
    expect(() => portfolioBands(other, rates, opts, [a, b])).toThrow(RangeError);
    expect(() => portfolioDraws(p, rates, opts, 200, 100)).toThrow(RangeError);
    expect(() => portfolioDraws(p, rates, opts, 0, 301)).toThrow(RangeError);
  });
});
