// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** On-prem build-up (#19, SPEC §4.7): purchase, refresh steps and each cost component. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  APPROACHES,
  EQUIVALENT_KEYS,
  ONPREM_COMPONENTS,
  ONPREM_KEYS,
  ONPREM_NO_RANGE_SOURCE,
  equivalents,
  labMonteCarlo,
  labRanges,
  onPrem,
  onPremRanges,
  scenarioParams,
  simLab,
  type LabScenario,
  type OnPremValues,
  type Preset,
  type PresetIndex,
  type S3Rates,
} from '../src/index.ts';

// Test figures only: the model and the page carry no on-prem defaults (SPEC §4.7).
const v: OnPremValues = {
  rawPerTB: 100,
  usable: 80,
  secondCopy: 0,
  refreshYears: 5,
  headroom: 25,
  supportPct: 10,
  fteShare: 0.1,
  fteCost: 120_000,
  powerSpace: 12,
};
/** 10 TB growing by 1 TB a month for 60 months, then flat for 60. */
const stored = Array.from({ length: 120 }, (_, m) => 10 + Math.min(m, 59));

describe('purchase', () => {
  it('buys raw capacity for the peak plus headroom, after the usable share', () => {
    const r = onPrem({ ...v, refreshYears: 20 }, stored);
    expect(r.purchases).toHaveLength(1);
    const p = r.purchases[0];
    expect(p?.month).toBe(1);
    expect(p?.peakTB).toBe(69);
    expect(p?.usableTB).toBeCloseTo(69 * 1.25, 12);
    expect(p?.rawTB).toBeCloseTo((69 * 1.25) / 0.8, 12);
    expect(p?.cost).toBeCloseTo(((69 * 1.25) / 0.8) * 100, 9);
    expect(r.components.purchase[0]).toBe(p?.cost);
    expect(r.components.purchase.slice(1).every((x) => x === 0)).toBe(true);
  });

  it('a second copy doubles raw capacity and its cost', () => {
    const one = onPrem(v, stored),
      two = onPrem({ ...v, secondCopy: 1 }, stored);
    two.purchases.forEach((p, i) => {
      expect(p.rawTB).toBeCloseTo(2 * (one.purchases[i]?.rawTB as number), 12);
      expect(p.cost).toBeCloseTo(2 * (one.purchases[i]?.cost as number), 9);
    });
  });
});

describe('refresh steps', () => {
  const r = onPrem({ ...v, refreshYears: 2 }, stored);

  it('refreshes on schedule, each purchase sized for its own cycle', () => {
    expect(r.purchases.map((p) => p.month)).toEqual([1, 25, 49, 73, 97]);
    expect(r.purchases.map((p) => p.peakTB)).toEqual([33, 57, 69, 69, 69]);
  });

  it('charges a purchase in full even when the horizon ends inside its cycle', () => {
    const odd = onPrem({ ...v, refreshYears: 4 }, stored);
    expect(odd.purchases.map((p) => p.month)).toEqual([1, 49, 97]);
    expect(odd.components.purchase[96]).toBeCloseTo((odd.purchases[2]?.rawTB as number) * 100, 9);
  });

  it('draws the cumulative line as steps at each purchase', () => {
    for (const p of r.purchases) {
      const i = p.month - 1;
      const jump = (r.cumulative[i] as number) - (i > 0 ? (r.cumulative[i - 1] as number) : 0);
      expect(jump).toBeCloseTo(r.monthly[i] as number, 9);
      expect(jump).toBeGreaterThan(p.cost);
    }
    expect(r.cumulative.at(-1)).toBeCloseTo(r.equivalents.total, 6);
  });
});

describe('cost components', () => {
  const r = onPrem({ ...v, refreshYears: 2 }, stored);

  it('support is a share of the installed purchase per year', () => {
    for (const p of r.purchases) expect(r.components.support[p.month - 1]).toBeCloseTo((0.1 * p.cost) / 12, 12);
    expect(r.components.support[23]).toBe(r.components.support[0]);
    expect(r.components.support[24]).not.toBe(r.components.support[23]);
  });

  it('staff is a flat FTE share at its loaded cost', () => {
    expect(new Set(r.components.staff)).toEqual(new Set([(0.1 * 120_000) / 12]));
  });

  it('power and space follow the installed raw TB', () => {
    for (const p of r.purchases) expect(r.components.powerSpace[p.month - 1]).toBeCloseTo((12 * p.rawTB) / 12, 12);
  });

  it('components sum to the monthly bill, and the equivalents are those of #13', () => {
    r.monthly.forEach((m, i) => expect(m).toBeCloseTo(ONPREM_COMPONENTS.reduce((s, c) => s + (r.components[c][i] as number), 0), 9));
    expect(r.equivalents).toEqual(equivalents(r.monthly, stored));
    expect(onPrem(v, stored, 0.05).equivalents.upfront).toBeLessThan(r.equivalents.total);
  });

  it('an empty store still pays its staff', () => {
    const z = onPrem(v, new Array<number>(12).fill(0));
    expect(z.purchases[0]?.cost).toBe(0);
    expect(z.equivalents.total).toBeCloseTo(0.1 * 120_000, 6);
    expect(z.equivalents.perTBYrStored).toBeNull();
  });

  it('rejects a usable share outside (0, 100] %, a refresh period ≤ 0 and negative inputs', () => {
    for (const bad of [{ usable: 0 }, { usable: 120 }, { refreshYears: 0 }, { rawPerTB: -1 }, { fteCost: Number.NaN }]) expect(() => onPrem({ ...v, ...bad }, stored)).toThrow(RangeError);
  });
});

describe('ranges and bands', () => {
  const read = <T>(f: string): T => JSON.parse(readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8')) as T;
  const index = read<PresetIndex>('presets/index.json');
  const p = read<Preset>('presets/genomics.json');
  const rates = read<{ RATE: S3Rates }>('fixtures/golden/tables.json').RATE;
  const lab: LabScenario = { lab: p.lab, ranges: labRanges(p.lab, p.ranges), priceChange: index.priceChangePerYear };

  it('inputs without a range are fixed and say so', () => {
    const r = onPremRanges(v, { rawPerTB: { lax: 60, conservative: 150, source: 'vendor quote' } });
    expect(r.rawPerTB).toEqual({ lax: 60, base: 100, conservative: 150, source: 'vendor quote' });
    for (const k of ONPREM_KEYS.filter((x) => x !== 'rawPerTB')) expect(r[k]).toEqual({ lax: v[k], base: v[k], conservative: v[k], source: ONPREM_NO_RANGE_SOURCE });
  });

  it('bands the build-up on the lab draws: base is the deterministic build-up; the S3 bands are unchanged', () => {
    const withOp = labMonteCarlo({ ...lab, onPrem: { values: v, ranges: onPremRanges(v) } }, rates, { seed: 4, draws: 512 });
    const without = labMonteCarlo(lab, rates, { seed: 4, draws: 512 });
    expect(withOp.bands).toEqual(without.bands);
    const det = onPrem(v, simLab(scenarioParams(lab, lab.lab), rates).stored);
    for (const k of EQUIVALENT_KEYS) expect(withOp.onPrem?.[k]?.base).toBe(det.equivalents[k]);
    expect(withOp.onPrem?.cumulative.months).toEqual(withOp.bands.std.cumulative.months);
    expect(without.onPrem).toBeUndefined();
    expect(APPROACHES).not.toContain('onprem');
  });

  it('a range on an on-prem input widens its band', () => {
    const fixed = labMonteCarlo({ ...lab, onPrem: { values: v, ranges: onPremRanges(v) } }, rates, { seed: 4, draws: 512 });
    const ranged = labMonteCarlo({ ...lab, onPrem: { values: v, ranges: onPremRanges(v, { rawPerTB: { lax: 60, conservative: 200, source: 'test' } }) } }, rates, { seed: 4, draws: 512 });
    const w = (b: { lower: number; upper: number } | null | undefined) => (b ? b.upper - b.lower : NaN);
    expect(w(ranged.onPrem?.total)).toBeGreaterThan(w(fixed.onPrem?.total));
  });
});
