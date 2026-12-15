// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Keep-or-recompute bands (#16, SPEC §4.5): the same seeded draws as the lab bands, over
 * reuse probability, decay, rerun hours and the on-demand / Spot choice. Reported as
 * "storing it costs as much as N (L–C) recomputes" and keep periods "n (L–C) years".
 * The price change per year does not enter: the workbench prices storage at today's rates.
 */
import { rcParamsFromPage, type RcPageValues } from './inputs.ts';
import { DEFAULT_DRAWS, drawTriple, mulberry32, quantilesInPlace, uniforms, type Band, type Confidence, type McOptions, type Sampling } from './montecarlo.ts';
import { DISCRETE_RC, UNCERTAIN_RC, type Range, type UncertainRcKey } from './ranges.ts';
import { recompute } from './recompute.ts';
import { STORAGE_CLASSES, type RcResult, type Resource, type S3Rates, type StorageClass } from './types.ts';

export type RcScenario = { values: RcPageValues; ranges: Record<UncertainRcKey, Range> };

export type RcBands = {
  seed: number;
  draws: number;
  confidence: Confidence;
  sampling: Sampling;
  /** Cost of one recompute. */
  R: Band;
  /** Recomputes that cost as much as storing the result for the horizon, by storage class. */
  times: Record<StorageClass, Band>;
  /** Years worth keeping, by storage class; quantiles are whole years (type 1). */
  keep: Record<StorageClass, Band>;
};

/** One draw's page values from its uniforms, in UNCERTAIN_RC order. */
export function drawRc(s: RcScenario, u: ArrayLike<number>, offset = 0): RcPageValues {
  const v: RcPageValues = { ...s.values };
  UNCERTAIN_RC.forEach((k, i) => {
    const x = drawTriple(u[offset + i] as number, s.ranges[k], DISCRETE_RC.has(k));
    if (k === 'spot') v.spot = x >= 0.5;
    else v[k] = x;
  });
  return v;
}

export function rcMonteCarlo(s: RcScenario, resources: readonly Resource[], rates: S3Rates, opts: McOptions): RcBands {
  const draws = opts.draws ?? DEFAULT_DRAWS;
  const confidence = opts.confidence ?? 0.8;
  const sampling = opts.sampling ?? 'sobol';
  const alpha = (1 - confidence) / 2;
  const dims = UNCERTAIN_RC.length;
  const U = uniforms(draws, dims, mulberry32(opts.seed), sampling);
  const base = recompute(rcParamsFromPage(s.values), resources, rates);

  const R = new Float64Array(draws);
  const times = Object.fromEntries(STORAGE_CLASSES.map((k) => [k, new Float64Array(draws)])) as Record<StorageClass, Float64Array>;
  const keep = Object.fromEntries(STORAGE_CLASSES.map((k) => [k, new Float64Array(draws)])) as Record<StorageClass, Float64Array>;
  for (let d = 0; d < draws; d++) {
    const r: RcResult = recompute(rcParamsFromPage(drawRc(s, U, d * dims)), resources, rates);
    R[d] = r.R;
    for (const k of STORAGE_CLASSES) {
      (times[k] as Float64Array)[d] = r.times[k];
      (keep[k] as Float64Array)[d] = r.keep[k];
    }
  }

  const band = (b: number, v: Float64Array, type: 1 | 7 = 7): Band => {
    const [lower, median, upper] = quantilesInPlace(v, [alpha, 0.5, 1 - alpha], type) as [number, number, number];
    return { base: b, median, lower, upper };
  };
  const perClass = (f: (k: StorageClass) => Band) => Object.fromEntries(STORAGE_CLASSES.map((k) => [k, f(k)])) as Record<StorageClass, Band>;
  return {
    seed: opts.seed,
    draws,
    confidence,
    sampling,
    R: band(base.R, R),
    times: perClass((k) => band(base.times[k], times[k])),
    keep: perClass((k) => band(base.keep[k], keep[k], 1)),
  };
}
