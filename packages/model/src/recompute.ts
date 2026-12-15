// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Keep-or-recompute model: port of the reference artifact's cum, breakeven, yearCost
 * and keepYears, plus the figures its renderRc derives from them (#10). Behaviour
 * unchanged; arithmetic in the reference's order.
 */
import {
  GB_PER_TB,
  STORAGE_CLASSES,
  type RcParams,
  type RcResult,
  type Resource,
  type S3Rates,
  type StorageClass,
} from './types.ts';

/** Cumulative storage cost of 1 GB kept m months in class k (IT: Frequent, then Infrequent, then Archive Instant). */
export function cum(k: StorageClass, m: number, r: S3Rates): number {
  if (k === 'std') return r.std * m;
  if (k === 'gir') return r.gir * m;
  if (k === 'da') return r.da * m;
  return r.std * Math.min(1, m) + r.ia * Math.max(0, Math.min(2, m - 1)) + r.aia * Math.max(0, m - 3);
}

/** Months until storing 1 GB in class k costs x. */
export function breakeven(k: StorageClass, x: number, r: S3Rates): number {
  if (k === 'std') return x / r.std;
  if (k === 'gir') return x / r.gir;
  if (k === 'da') return x / r.da;
  const a = r.std,
    b = a + 2 * r.ia;
  if (x <= a) return x / r.std;
  if (x <= b) return 1 + (x - a) / r.ia;
  return 3 + (x - b) / r.aia;
}

/** Storage cost of 1 GB in year n (1-based). */
export function yearCost(k: StorageClass, n: number, r: S3Rates): number {
  return cum(k, 12 * n, r) - cum(k, 12 * (n - 1), r);
}

/** Years to keep: while p(reuse) × recompute cost exceeds that year's storage, up to 15. */
export function keepYears(k: StorageClass, R: number, gb: number, p1: number, d: number, r: S3Rates): number {
  let n = 0;
  while (n < 15 && p1 * Math.pow(d, n) * R > gb * yearCost(k, n + 1, r)) n++;
  return n;
}

const perClass = <T>(f: (k: StorageClass) => T) =>
  Object.fromEntries(STORAGE_CLASSES.map((k) => [k, f(k)])) as Record<StorageClass, T>;

/**
 * The recompute workbench's figures, as the reference's renderRc computes them.
 * `resources[0]` is the weighting base for resource-hours (Graviton4 vCPU in the reference).
 */
export function recompute(p: RcParams, resources: readonly Resource[], rates: S3Rates): RcResult {
  const base = resources[0];
  const res = resources.find((x) => x.id === p.res) ?? base;
  if (!base || !res) throw new Error('no resources');
  const useSpot = p.spot && res.spot != null;
  const price = useSpot ? (res.spot as number) : res.od;
  const R = p.count * p.hours * price,
    t = p.gb / GB_PER_TB,
    units = (p.count * p.hours * (res.od / base.od)) / t;
  return {
    useSpot,
    price,
    R,
    perTB: R / t,
    units,
    keep: perClass((k) => keepYears(k, R, p.gb, p.p1, p.d, rates)),
    breakeven: perClass((k) => breakeven(k, R / p.gb, rates)),
    times: perClass((k) => (p.gb * cum(k, 12 * p.H, rates)) / R),
    y1: perClass((k) => p.gb * yearCost(k, 1, rates)),
    y2: perClass((k) => p.gb * yearCost(k, 2, rates)),
    series: perClass((k) => Array.from({ length: 120 }, (_, i) => p.gb * cum(k, i + 1, rates))),
  };
}
