// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** Fixed-cost equivalents (#13): SPEC §8 identities, exact to floating point, on every golden input. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  APPROACHES,
  compareFixed,
  crossingMonth,
  cumulative,
  equivalents,
  fixedPurchase,
  labEquivalents,
  presentValue,
  simLab,
  type LabParams,
} from '../src/index.ts';
import { referenceRates } from './rates.ts';

const load = <T>(f: string): T => JSON.parse(readFileSync(new URL(`../../../fixtures/golden/${f}`, import.meta.url), 'utf8')) as T;
const rates = referenceRates;
const cases = load<{ cases: { id: string; p: LabParams }[] }>('lab.json').cases.map((c) => ({ ...c, p: { ...c.p, expiredShare: 1 } }));

/** Floating-point exact: a few units in the last place. */
const ulps = (a: number, b: number, n = 4) => Math.abs(a - b) <= n * Number.EPSILON * Math.max(Math.abs(a), Math.abs(b), Number.MIN_VALUE);

describe('fixed-equivalent identities (SPEC §8)', () => {
  it.each(cases.map((c) => [c.id, c.p] as const))('%s', (_id, p) => {
    const r = simLab(p, rates);
    const eq = labEquivalents(r);
    for (const a of APPROACHES) {
      const e = eq[a];
      expect(e.total).toBe(r[a].total);
      expect(ulps(e.flatAnnual * (e.months / 12), e.total)).toBe(true);
      if (e.perTBYrStored !== null) expect(ulps(e.perTBYrStored * e.tbYears, e.total)).toBe(true);
      if (e.perTBYrPeak !== null) expect(ulps(e.perTBYrPeak * e.peakTB * (e.months / 12), e.total)).toBe(true);
      expect(e.upfront).toBe(e.total); // r = 0: nominal
    }
    // the campus approach charges the campus rate on stored bytes, so its $/TB-yr stored is that rate
    if (p.campus > 0) expect(eq.campus.perTBYrStored as number).toBeCloseTo(p.campus, 9);
  });
});

describe('equivalents', () => {
  it('discounts later bills when r > 0', () => {
    const m = [100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100];
    expect(presentValue(m, 0)).toBe(1200);
    expect(presentValue(m, 0.05)).toBeLessThan(1200);
    expect(presentValue(m, 0.1)).toBeLessThan(presentValue(m, 0.05));
    expect(presentValue([100], 0.12)).toBeCloseTo(100 / Math.pow(1.12, 1 / 12), 12);
  });

  it('uses stored TB-years and the stored peak', () => {
    const e = equivalents([10, 20, 30], [1, 2, 3]);
    expect(e).toMatchObject({ total: 60, months: 3, tbYears: 0.5, peakTB: 3 });
    expect(e.flatAnnual).toBe(240);
    expect(e.perTBYrStored).toBe(120);
    expect(e.perTBYrPeak).toBe(80);
  });

  it('reports no per-TB equivalent when nothing is stored', () => {
    const e = equivalents([0, 0], [0, 0]);
    expect(e.perTBYrStored).toBeNull();
    expect(e.perTBYrPeak).toBeNull();
  });
});

describe('cumulative spend against a fixed purchase', () => {
  it('finds the month cumulative spend reaches the amount, interpolated', () => {
    const cum = cumulative([10, 10, 10, 10]);
    expect(cum).toEqual([10, 20, 30, 40]);
    expect(crossingMonth(cum, 25)).toBe(2.5);
    expect(crossingMonth(cum, 40)).toBe(4);
    expect(crossingMonth(cum, 41)).toBeNull();
    expect(crossingMonth(cum, 0)).toBe(0);
  });

  it('a purchase at the S3 $/TB-yr-at-peak equivalent is reached exactly at the end of the horizon', () => {
    const r = simLab(cases[1]?.p as LabParams, rates);
    const e = labEquivalents(r).std;
    const amount = fixedPurchase(e.perTBYrPeak as number, e.peakTB, e.months);
    expect(crossingMonth(cumulative(r.std.monthly), amount)).toBeCloseTo(e.months, 6);
  });

  it('sorts a fixed price into the three decision cases', () => {
    const band = { lax: 40, conservative: 90 };
    expect(compareFixed(30, band)).toBe('fixed');
    expect(compareFixed(60, band)).toBe('depends');
    expect(compareFixed(120, band)).toBe('s3');
  });
});
