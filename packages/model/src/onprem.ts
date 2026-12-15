// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * On-prem build-up (#19, SPEC §4.7): what keeping the same data on campus hardware costs,
 * built up from purchase, support, staff, and power and space, in place of a single campus
 * $/TB-yr rate.
 *
 * - The volume is the lab's stored series, the one the campus rate is charged on.
 * - Capacity is bought for the peak plus headroom and refreshed on schedule: each refresh
 *   cycle (month 1, then every refresh period) buys raw capacity for that cycle's peak:
 *   peak × (1 + headroom) ÷ usable fraction, doubled with a second copy. A purchase is paid
 *   in full in the cycle's first month, even when the horizon ends before the cycle does.
 * - Support (a share of the installed purchase per year) and power and space ($/raw TB-yr)
 *   follow the installed hardware; staff is a flat FTE share at a loaded cost.
 * - No input has a default: the page starts blank until someone supplies figures. Ranges
 *   are optional, per input, with their source; without one an input is fixed.
 */
import { cumulative, equivalents, type Equivalents } from './equivalents.ts';
import type { Range } from './ranges.ts';

/** On-prem inputs in page units. */
export type OnPremValues = {
  /** $ per raw TB purchased. */
  rawPerTB: number;
  /** Usable share of raw capacity after RAID or erasure coding, percent (0, 100]. */
  usable: number;
  /** A second copy: 1 (yes) or 0 (no). */
  secondCopy: number;
  /** Years between hardware refreshes (> 0). */
  refreshYears: number;
  /** Capacity bought ahead of need, percent of the peak. */
  headroom: number;
  /** Annual support, percent of the installed purchase price. */
  supportPct: number;
  /** Share of one staff FTE. */
  fteShare: number;
  /** Loaded cost of one FTE, $ per year. */
  fteCost: number;
  /** Power and space, $ per installed raw TB per year. */
  powerSpace: number;
};

export const ONPREM_KEYS = ['rawPerTB', 'usable', 'secondCopy', 'refreshYears', 'headroom', 'supportPct', 'fteShare', 'fteCost', 'powerSpace'] as const satisfies readonly (keyof OnPremValues)[];
export type OnPremKey = (typeof ONPREM_KEYS)[number];
/** Drawn from three points (¼, ½, ¼) rather than a triangle. */
export const DISCRETE_ONPREM: ReadonlySet<OnPremKey> = new Set(['secondCopy']);
export const ONPREM_NO_RANGE_SOURCE = 'no range given; fixed at the value entered';

export type OnPremComponent = 'purchase' | 'support' | 'staff' | 'powerSpace';
export const ONPREM_COMPONENTS: readonly OnPremComponent[] = ['purchase', 'support', 'staff', 'powerSpace'];

export type OnPremPurchase = {
  /** Month the purchase is paid, 1-based. */
  month: number;
  /** Peak stored TB in the cycle it serves. */
  peakTB: number;
  usableTB: number;
  rawTB: number;
  cost: number;
};

export type OnPremResult = {
  monthly: number[];
  /** Monthly cost by component; they sum to `monthly`. */
  components: Record<OnPremComponent, number[]>;
  purchases: OnPremPurchase[];
  /** The cumulative step line. */
  cumulative: number[];
  equivalents: Equivalents;
};

export type OnPremScenario = { values: OnPremValues; ranges: Record<OnPremKey, Range> };

/** Every on-prem input's range: the given ones with their sources, the rest fixed. */
export function onPremRanges(v: OnPremValues, given: Partial<Record<OnPremKey, { lax: number; conservative: number; source: string }>> = {}): Record<OnPremKey, Range> {
  const out = {} as Record<OnPremKey, Range>;
  for (const k of ONPREM_KEYS) {
    const g = given[k];
    out[k] = g ? { lax: g.lax, base: v[k], conservative: g.conservative, source: g.source } : { lax: v[k], base: v[k], conservative: v[k], source: ONPREM_NO_RANGE_SOURCE };
  }
  return out;
}

/** The build-up's monthly costs against a stored-TB series. */
export function onPrem(v: OnPremValues, storedTB: ArrayLike<number>, discountRate = 0): OnPremResult {
  if (!(v.usable > 0 && v.usable <= 100)) throw new RangeError('usable share must be in (0, 100] percent');
  if (!(v.refreshYears > 0)) throw new RangeError('refresh period must be > 0 years');
  for (const k of ONPREM_KEYS) if (!Number.isFinite(v[k]) || v[k] < 0) throw new RangeError(`${k} must be a number ≥ 0`);

  const M = storedTB.length;
  const cycle = Math.max(1, Math.round(v.refreshYears * 12));
  const copies = v.secondCopy >= 0.5 ? 2 : 1;
  const comp = Object.fromEntries(ONPREM_COMPONENTS.map((c) => [c, new Array<number>(M).fill(0)])) as Record<OnPremComponent, number[]>;
  const purchases: OnPremPurchase[] = [];
  const staff = (v.fteShare * v.fteCost) / 12;

  for (let start = 0; start < M; start += cycle) {
    const end = Math.min(M, start + cycle);
    let peakTB = 0;
    for (let m = start; m < end; m++) peakTB = Math.max(peakTB, storedTB[m] as number);
    const usableTB = peakTB * (1 + v.headroom / 100);
    const rawTB = (usableTB / (v.usable / 100)) * copies;
    const cost = rawTB * v.rawPerTB;
    purchases.push({ month: start + 1, peakTB, usableTB, rawTB, cost });
    comp.purchase[start] = cost;
    for (let m = start; m < end; m++) {
      comp.support[m] = ((v.supportPct / 100) * cost) / 12;
      comp.powerSpace[m] = (v.powerSpace * rawTB) / 12;
      comp.staff[m] = staff;
    }
  }

  const monthly = Array.from({ length: M }, (_, m) => (comp.purchase[m] as number) + (comp.support[m] as number) + (comp.staff[m] as number) + (comp.powerSpace[m] as number));
  return { monthly, components: comp, purchases, cumulative: cumulative(monthly), equivalents: equivalents(monthly, storedTB, discountRate) };
}
