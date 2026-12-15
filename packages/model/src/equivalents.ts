// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Fixed-cost equivalents (#13, SPEC §4.5). S3 bills a different amount each month;
 * budgets, grant lines, campus rates and storage-array purchases are fixed amounts.
 * Each approach's total C over its horizon H (active period plus hold, in months) is
 * converted into the four fixed equivalents below. The same functions serve the
 * on-prem build-up's cost stream (#19).
 */
import { APPROACHES, type Approach, type LabResult } from './types.ts';

export type Equivalents = {
  /** C: the sum of the monthly bills. */
  total: number;
  /** H, months. */
  months: number;
  /** C ÷ (H/12): a grant budget line or recharge account. */
  flatAnnual: number;
  /** Present value of the monthly bills at the discount rate: a one-time purchase. Equals C at r = 0. */
  upfront: number;
  /** C ÷ (Σₘ S(m)/12): a campus rate charged on stored bytes. Null when nothing is stored. */
  perTBYrStored: number | null;
  /** C ÷ (P × H/12): capacity bought for the peak and held for the whole period. Null when nothing is stored. */
  perTBYrPeak: number | null;
  /** Σₘ S(m)/12: TB-years of data stored. */
  tbYears: number;
  /** P = maxₘ S(m), TB. */
  peakTB: number;
};

/**
 * Present value of a monthly stream, each bill paid at the end of its month and
 * discounted at the annual rate r: Σₘ cₘ / (1+r)^(m/12). At r = 0 this is the plain
 * sum, in month order, so it equals the total exactly.
 */
export function presentValue(monthly: ArrayLike<number>, r: number): number {
  let pv = 0;
  for (let i = 0; i < monthly.length; i++) {
    const c = monthly[i] as number;
    pv += r === 0 ? c : c / Math.pow(1 + r, (i + 1) / 12);
  }
  return pv;
}

/** The four fixed equivalents of one monthly cost stream against the stored-TB series. */
export function equivalents(monthly: ArrayLike<number>, storedTB: ArrayLike<number>, r = 0): Equivalents {
  if (storedTB.length !== monthly.length) throw new Error('monthly and stored series differ in length');
  const H = monthly.length;
  let total = 0,
    tbMonths = 0,
    peakTB = 0;
  for (let i = 0; i < H; i++) {
    total += monthly[i] as number;
    const s = storedTB[i] as number;
    tbMonths += s;
    if (s > peakTB) peakTB = s;
  }
  const years = H / 12;
  const tbYears = tbMonths / 12;
  return {
    total,
    months: H,
    flatAnnual: H > 0 ? total / years : 0,
    upfront: presentValue(monthly, r),
    perTBYrStored: tbYears > 0 ? total / tbYears : null,
    perTBYrPeak: peakTB > 0 && H > 0 ? total / (peakTB * years) : null,
    tbYears,
    peakTB,
  };
}

/** Fixed equivalents for every approach of a lab run. */
export function labEquivalents(res: Pick<LabResult, Approach | 'stored'>, r = 0): Record<Approach, Equivalents> {
  return Object.fromEntries(APPROACHES.map((a) => [a, equivalents(res[a].monthly, res.stored, r)])) as Record<Approach, Equivalents>;
}

/** Cumulative spend after each month. */
export function cumulative(monthly: readonly number[]): number[] {
  const out: number[] = [];
  let c = 0;
  for (const x of monthly) out.push((c += x));
  return out;
}

/**
 * When cumulative spend first reaches `amount`, in months (fractional, interpolated
 * within the month); null if it never does within the series. The analogue of the
 * reference's "storage equals one recompute after". An amount within 1e-12 relative of
 * a cumulative value counts as reached, so an amount rebuilt from an equivalent is not
 * missed by one unit in the last place.
 */
export function crossingMonth(cum: readonly number[], amount: number): number | null {
  if (amount <= 0) return 0;
  const target = amount * (1 - 1e-12);
  let prev = 0;
  for (let i = 0; i < cum.length; i++) {
    const c = cum[i] as number;
    if (c >= target) return i + (c > prev ? Math.min(1, (amount - prev) / (c - prev)) : 1);
    prev = c;
  }
  return null;
}

/** A fixed purchase equal to capacity at `perTBYr` for the peak, over H months. */
export function fixedPurchase(perTBYr: number, peakTB: number, months: number): number {
  return perTBYr * peakTB * (months / 12);
}

/**
 * The decision sentence's three cases (SPEC §4.5): a fixed price per TB-year of
 * capacity against the band [lax, conservative] of S3's equivalent.
 *  - 'fixed': below the lax end, fixed storage costs less even if the data behaves at the lax end
 *  - 'depends': between the two ends
 *  - 's3': above the conservative end, S3 costs less even at the conservative end
 */
export function compareFixed(price: number, band: { lax: number; conservative: number }): 'fixed' | 'depends' | 's3' {
  const lo = Math.min(band.lax, band.conservative),
    hi = Math.max(band.lax, band.conservative);
  if (price < lo) return 'fixed';
  if (price > hi) return 's3';
  return 'depends';
}
