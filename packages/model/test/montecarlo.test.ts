// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** Monte Carlo bands (#14) and the price change per year (SPEC §4.5), against SPEC §8 "Uncertainty". */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  APPROACHES,
  DEFAULT_DRAWS,
  EQUIVALENT_KEYS,
  UNCERTAIN_LAB,
  drawScenario,
  drawTriple,
  labBands,
  labDraws,
  labEquivalents,
  labMonteCarlo,
  labParamsFromPage,
  labRanges,
  mulberry32,
  quantile,
  quantilesInPlace,
  scenarioParams,
  simLab,
  threePoint,
  triangular,
  uniforms,
  UNIFORMS_PER_DRAW,
  type LabScenario,
  type McResult,
  type Preset,
  type PresetIndex,
  type S3Rates,
} from '../src/index.ts';

const read = <T>(f: string): T => JSON.parse(readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8')) as T;
const index = read<PresetIndex>('presets/index.json');
const presets = index.order.map((id) => read<Preset>(`presets/${id}.json`));
const rates = read<{ RATE: S3Rates }>('fixtures/golden/tables.json').RATE;
const scenario = (p: Preset): LabScenario => ({ lab: p.lab, ranges: labRanges(p.lab, p.ranges), priceChange: index.priceChangePerYear });
const general = scenario(presets[0] as Preset);

describe('distributions', () => {
  it('triangular inverse CDF hits min, mode and max', () => {
    expect(triangular(0, 1, 3, 7)).toBe(1);
    expect(triangular(2 / 6, 1, 3, 7)).toBeCloseTo(3, 12);
    expect(triangular(1, 1, 3, 7)).toBe(7);
    expect(triangular(0.3, 5, 5, 5)).toBe(5);
  });

  it('triangular draws have mean (a + b + c) / 3', () => {
    const rnd = mulberry32(7);
    let s = 0;
    const n = 200_000;
    for (let i = 0; i < n; i++) s += triangular(rnd(), 2, 3, 10);
    expect(s / n).toBeCloseTo(5, 1);
  });

  it('three-point weights are ¼, ½, ¼', () => {
    const t = { lax: 1, base: 2, conservative: 3 };
    expect([0, 0.2499, 0.25, 0.7499, 0.75, 0.9999].map((u) => threePoint(u, t))).toEqual([1, 1, 2, 2, 3, 3]);
  });

  it('drawTriple orders lax and conservative either way and returns a fixed input unchanged', () => {
    expect(drawTriple(0, { lax: 9, base: 5, conservative: 1 }, false)).toBe(1);
    expect(drawTriple(1, { lax: 9, base: 5, conservative: 1 }, false)).toBe(9);
    expect(drawTriple(0.5, { lax: 4, base: 4, conservative: 4 }, false)).toBe(4);
  });
});

describe('quantiles', () => {
  it('type 7 on a known sample', () => {
    const s = Float64Array.from([1, 2, 3, 4]);
    expect(quantile(s, 0)).toBe(1);
    expect(quantile(s, 0.1)).toBeCloseTo(1.3, 12);
    expect(quantile(s, 0.5)).toBe(2.5);
    expect(quantile(s, 1)).toBe(4);
  });

  it('selection equals sort-then-interpolate, with ties and tiny samples', () => {
    const rnd = mulberry32(3);
    for (const n of [1, 2, 3, 10, 101, 2048, 8192]) {
      for (const ties of [false, true]) {
        const v = Float64Array.from({ length: n }, () => (ties ? Math.floor(rnd() * 5) : rnd() * 1e6));
        const sorted = Float64Array.from(v).sort();
        const qs = [0.05, 0.1, 0.5, 0.9, 0.95];
        expect(quantilesInPlace(Float64Array.from(v), qs)).toEqual(qs.map((q) => quantile(sorted, q)));
      }
    }
  });
});

describe('draws', () => {
  it('consume one uniform per uncertain input, then the price change', () => {
    expect(UNIFORMS_PER_DRAW).toBe(UNCERTAIN_LAB.length + 1);
    const u = new Float64Array(UNIFORMS_PER_DRAW).fill(0.5);
    const x = drawScenario(general, u);
    for (const k of UNCERTAIN_LAB) {
      const r = general.ranges[k];
      expect(x.lab[k]).toBeGreaterThanOrEqual(Math.min(r.lax, r.conservative));
      expect(x.lab[k]).toBeLessThanOrEqual(Math.max(r.lax, r.conservative));
    }
    expect(x.priceChange).toBe(drawTriple(0.5, general.priceChange, false));
    expect(x.priceChange).toBeLessThan(0);
  });

  it('Sobol and random sampling give uniforms in [0, 1)', () => {
    for (const sampling of ['sobol', 'random'] as const) {
      const u = uniforms(1024, UNIFORMS_PER_DRAW, mulberry32(1), sampling);
      expect(u.length).toBe(1024 * UNIFORMS_PER_DRAW);
      expect(Math.min(...u)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...u)).toBeLessThan(1);
    }
  });
});

describe('bands (SPEC §8 "Uncertainty")', () => {
  const draws = 512;
  const mc = labMonteCarlo(general, rates, { seed: 1, draws });

  it('base equals the deterministic model', () => {
    const det = labEquivalents(simLab(scenarioParams(general, general.lab), rates));
    for (const a of APPROACHES)
      for (const k of EQUIVALENT_KEYS) {
        const b = mc.bands[a][k];
        if (det[a][k] === null) expect(b).toBeNull();
        else expect(b?.base).toBe(det[a][k]);
      }
  });

  it('the same seed gives identical bands; another seed does not', () => {
    expect(labMonteCarlo(general, rates, { seed: 1, draws })).toEqual(mc);
    expect(labMonteCarlo(general, rates, { seed: 2, draws }).bands.std.total).not.toEqual(mc.bands.std.total);
  });

  it('orders lower ≤ median ≤ upper, and 90 % is at least as wide as 80 %', () => {
    const wide = labMonteCarlo(general, rates, { seed: 1, draws, confidence: 0.9 });
    for (const a of APPROACHES)
      for (const k of EQUIVALENT_KEYS) {
        const b = mc.bands[a][k],
          w = wide.bands[a][k];
        if (!b || !w) continue;
        expect(b.lower).toBeLessThanOrEqual(b.median);
        expect(b.median).toBeLessThanOrEqual(b.upper);
        expect(w.lower).toBeLessThanOrEqual(b.lower);
        expect(w.upper).toBeGreaterThanOrEqual(b.upper);
      }
  });

  it('gives the cumulative band at each year end, ending on the total band', () => {
    const M = (general.lab['years'] as number) * 12 + (general.lab['hold'] as number) * 12;
    for (const a of APPROACHES) {
      const c = mc.bands[a].cumulative;
      expect(c.months).toEqual(Array.from({ length: M / 12 }, (_, y) => 12 * (y + 1)));
      const t = mc.bands[a].total;
      expect(c.lower.at(-1)).toBe(t?.lower);
      expect(c.median.at(-1)).toBe(t?.median);
      expect(c.upper.at(-1)).toBe(t?.upper);
      expect(c.base.at(-1)).toBeCloseTo(t?.base as number, 6);
      for (let y = 1; y < c.months.length; y++) expect(c.upper[y]).toBeGreaterThanOrEqual(c.upper[y - 1] as number);
    }
  });

  it('names the draw nearest the upper total, with inputs that reproduce it', () => {
    const d = mc.bands.it.conservativeDraw;
    const run = simLab(scenarioParams(general, d.lab), rates, { priceChange: d.priceChange / 100 });
    expect(run.it.total).toBe(d.total);
    expect(Math.abs(d.total - (mc.bands.it.total?.upper as number))).toBeLessThan(0.01 * d.total);
  });

  it('runs with plain random sampling too', () => {
    const r = labMonteCarlo(general, rates, { seed: 1, draws, sampling: 'random' });
    expect(r.sampling).toBe('random');
    expect(r.bands.std.total?.base).toBe(mc.bands.std.total?.base);
  });
});

describe(`stability: P10/P90 move < 1 % across 5 seeds at ${DEFAULT_DRAWS} draws (SPEC §8)`, () => {
  /** (max − min) / mean of a band edge across seeds. */
  const moves = (runs: McResult[]) => {
    const out: { at: string; move: number }[] = [];
    const add = (at: string, v: number[]) => {
      const mean = v.reduce((x, y) => x + y, 0) / v.length;
      out.push({ at, move: mean === 0 ? 0 : (Math.max(...v) - Math.min(...v)) / Math.abs(mean) });
    };
    for (const a of APPROACHES) {
      for (const k of EQUIVALENT_KEYS)
        for (const e of ['lower', 'upper'] as const) {
          const v = runs.map((r) => r.bands[a][k]?.[e]).filter((x): x is number => x !== undefined);
          if (v.length) add(`${a} ${k} ${e}`, v);
        }
      const months = (runs[0] as McResult).bands[a].cumulative.months;
      months.forEach((m, y) => {
        for (const e of ['lower', 'upper'] as const) add(`${a} cumulative month ${m} ${e}`, runs.map((r) => r.bands[a].cumulative[e][y] as number));
      });
    }
    return out;
  };

  it.each(presets.map((p) => [p.id, p] as const))('%s', (_id, p) => {
    const s = scenario(p);
    const runs = [1, 2, 3, 4, 5].map((seed) => labMonteCarlo(s, rates, { seed }));
    const worst = moves(runs).reduce((w, x) => (x.move > w.move ? x : w));
    expect(worst.move, worst.at).toBeLessThan(0.01);
  }, 120_000);
});

describe('price change per year', () => {
  const p = { ...labParamsFromPage((presets[0] as Preset).lab), enterprise: false, replica: true };

  it('g = 0 leaves every number unchanged', () => {
    expect(simLab(p, rates, { priceChange: 0 })).toEqual(simLab(p, rates));
  });

  it('indexes S3 lines by (1 + g)^year and leaves the campus rate alone', () => {
    const g = 0.05;
    const flat = simLab(p, rates),
      up = simLab(p, rates, { priceChange: g });
    expect(up.priceIndex.slice(0, 13)).toEqual([...Array<number>(12).fill(1), 1.05]);
    expect(up.priceIndex.at(-1)).toBeCloseTo(Math.pow(1 + g, up.M / 12 - 1), 12);
    expect(up.campus.total).toBe(flat.campus.total);
    for (const a of APPROACHES.filter((x) => x !== 'campus')) {
      expect(up[a].total).toBeGreaterThan(flat[a].total);
      for (let i = 0; i < 12; i++) expect(up[a].monthly[i]).toBe(flat[a].monthly[i]);
      expect(up[a].monthly[12]).toBeCloseTo((flat[a].monthly[12] as number) * 1.05, 6);
    }
  });

  it('a falling price lowers S3 costs', () => {
    expect(simLab(p, rates, { priceChange: -0.05 }).std.total).toBeLessThan(simLab(p, rates).std.total);
  });

  it('lean runs give the same sums as full runs', () => {
    const full = simLab(p, rates, { priceChange: 0.03 }),
      lean = simLab(p, rates, { priceChange: 0.03, panels: false });
    for (const a of APPROACHES) expect(lean[a]).toEqual(full[a]);
    expect(lean.lines.every((l) => l.cost.length === 0)).toBe(true);
  });
});

describe('draw blocks (parallel workers, #20)', () => {
  const opts = { seed: 8, draws: 300 };
  const s = scenario(presets[7] as Preset);
  const whole = labMonteCarlo(s, rates, opts);

  it('merging blocks gives the same bands as one run, in any order and any split', () => {
    for (const cuts of [[0, 300], [0, 1, 300], [0, 100, 200, 300], [0, 7, 150, 299, 300]]) {
      const blocks = cuts.slice(1).map((to, i) => labDraws(s, rates, opts, cuts[i] as number, to));
      expect(labBands(s, rates, opts, blocks)).toEqual(whole);
      expect(labBands(s, rates, opts, [...blocks].reverse())).toEqual(whole);
    }
  });

  it('rejects blocks that miss or repeat iterations', () => {
    const a = labDraws(s, rates, opts, 0, 150),
      b = labDraws(s, rates, opts, 150, 300);
    expect(() => labBands(s, rates, opts, [a])).toThrow(RangeError);
    expect(() => labBands(s, rates, opts, [a, a, b])).toThrow(RangeError);
    expect(() => labDraws(s, rates, opts, 0, 301)).toThrow(RangeError);
  });
});
