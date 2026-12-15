// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** Keep-or-recompute bands (#16, SPEC §4.5). */
import { Ajv2020 } from 'ajv/dist/2020.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  RC_RULES_SOURCE,
  STORAGE_CLASSES,
  UNCERTAIN_RC,
  drawRc,
  quantilesInPlace,
  rcMonteCarlo,
  rcPageValues,
  rcParamsFromPage,
  rcRanges,
  recompute,
  type Preset,
  type PresetIndex,
  type RcScenario,
  type Resource,
  type S3Rates,
} from '../src/index.ts';

const read = <T>(f: string): T => JSON.parse(readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8')) as T;
const index = read<PresetIndex>('presets/index.json');
const presets = index.order.map((id) => read<Preset>(`presets/${id}.json`));
const tables = read<{ RATE: S3Rates; RES: Resource[] }>('fixtures/golden/tables.json');
const { RATE: rates, RES: resources } = tables;
const scenario = (p: Preset, page: { spot?: boolean } = {}): RcScenario => {
  const values = rcPageValues(p, page);
  return { values, ranges: rcRanges(values, p.recomputeRanges) };
};

describe('default recompute ranges (#16)', () => {
  const v = rcPageValues(presets[0] as Preset);
  it.each([
    ['p1', 50, 30, 70],
    ['p1', 90, 70, 100],
    ['p1', 10, 0, 30],
    ['decay', 50, 30, 70],
    ['hours', 24, 12, 48],
  ] as const)('%s %d → lax %d, conservative %d', (k, base, lax, conservative) => {
    expect(rcRanges({ ...v, [k]: base })[k]).toEqual({ lax, base, conservative, source: RC_RULES_SOURCE });
  });

  it('Spot is lax and on-demand conservative, around the page choice', () => {
    expect(rcRanges({ ...v, spot: false }).spot).toMatchObject({ lax: 1, base: 0, conservative: 0 });
    expect(rcRanges({ ...v, spot: true }).spot).toMatchObject({ lax: 1, base: 1, conservative: 0 });
  });

  it('takes an explicit override with its source', () => {
    expect(rcRanges(v, { hours: { lax: 3, conservative: 9, source: 'measured' } }).hours).toEqual({ lax: 3, base: v.hours, conservative: 9, source: 'measured' });
  });

  it('the preset schema accepts recomputeRanges for exactly these inputs', () => {
    const schema = read<{ properties: { recomputeRanges: { propertyNames: { enum: string[] } } } }>('presets/preset.schema.json');
    expect(schema.properties.recomputeRanges.propertyNames.enum).toEqual([...UNCERTAIN_RC]);
    const validate = new Ajv2020({ allErrors: true }).compile(schema);
    const ok = { ...(presets[0] as Preset), recomputeRanges: { spot: { lax: 1, conservative: 0, source: 'x' } } };
    expect(validate(ok) ? [] : validate.errors).toEqual([]);
    expect(validate({ ...ok, recomputeRanges: { count: { lax: 1, conservative: 2, source: 'x' } } })).toBe(false);
  });
});

describe('type-1 quantiles', () => {
  it('return one of the values: the inverse of the empirical CDF', () => {
    const v = Float64Array.from([3, 1, 2, 4, 5, 6, 7, 8, 9, 10]);
    expect(quantilesInPlace(v, [0, 0.1, 0.11, 0.5, 0.9, 1], 1)).toEqual([1, 1, 2, 5, 9, 10]);
  });
});

describe('recompute bands', () => {
  const draws = 1024;

  it.each(presets.map((p) => [p.id, p] as const))('%s: base equals the deterministic result; N (L–C) recomputes and keep years', (_id, p) => {
    const s = scenario(p);
    const det = recompute(rcParamsFromPage(s.values), resources, rates);
    const b = rcMonteCarlo(s, resources, rates, { seed: 1, draws });
    expect(b.R.base).toBe(det.R);
    for (const k of STORAGE_CLASSES) {
      const t = b.times[k],
        y = b.keep[k];
      expect(t.base).toBe(det.times[k]);
      expect(y.base).toBe(det.keep[k]);
      expect(t.lower).toBeGreaterThan(0);
      expect(t.lower).toBeLessThanOrEqual(t.median);
      expect(t.median).toBeLessThanOrEqual(t.upper);
      expect(y.lower).toBeLessThanOrEqual(y.upper);
      for (const x of [y.lower, y.median, y.upper]) expect(Number.isInteger(x)).toBe(true);
    }
  });

  it('the same seed gives identical bands', () => {
    const s = scenario(presets[0] as Preset);
    expect(rcMonteCarlo(s, resources, rates, { seed: 9, draws })).toEqual(rcMonteCarlo(s, resources, rates, { seed: 9, draws }));
  });

  it('with only the Spot choice uncertain, the band runs from the Spot price to on-demand', () => {
    const p = presets.find((x) => resources.find((r) => r.id === x.recompute.resource)?.spot != null) as Preset;
    const values = rcPageValues(p);
    const fixed = (k: 'p1' | 'decay' | 'hours') => ({ lax: values[k], conservative: values[k], source: 'fixed' });
    const s: RcScenario = { values, ranges: rcRanges(values, { p1: fixed('p1'), decay: fixed('decay'), hours: fixed('hours') }) };
    const b = rcMonteCarlo(s, resources, rates, { seed: 1, draws });
    const od = recompute(rcParamsFromPage(values), resources, rates).R,
      spot = recompute(rcParamsFromPage({ ...values, spot: true }), resources, rates).R;
    // P(Spot) = ¼ when the page is on-demand: P10 is Spot, the median and P90 on-demand.
    expect(spot).toBeLessThan(od);
    expect(b.R).toEqual({ base: od, lower: spot, median: od, upper: od });
  });

  it('draws one uniform per input, in order', () => {
    const s = scenario(presets[0] as Preset);
    const v = drawRc(s, [0, 0, 0, 0]);
    expect(v).toMatchObject({ p1: s.ranges.p1.lax, decay: s.ranges.decay.lax, hours: s.ranges.hours.lax, spot: true });
    const top = drawRc(s, [1 - 1e-12, 1 - 1e-12, 1 - 1e-12, 1 - 1e-12]);
    expect(top.p1).toBeCloseTo(s.ranges.p1.conservative, 3);
    expect(top.hours).toBeCloseTo(s.ranges.hours.conservative, 3);
    expect(top.spot).toBe(false);
  });
});
