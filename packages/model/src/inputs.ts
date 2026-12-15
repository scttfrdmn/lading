// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Preset vectors → model inputs, as the reference's setLab()/readLab() and
 * setRc()/readRc() turn them into simLab and renderRc inputs (#10).
 */
import type { LabParams, RcParams } from './types.ts';

/** Order of a lab preset vector (the reference's LABKEYS). */
export const LAB_KEYS = [
  'backlog',
  'cold',
  'tbYr',
  'years',
  'objKB',
  'ratio',
  'reread',
  'derived',
  'expire',
  'daYears',
  'hold',
  'campus',
  'ws',
  'wsReads',
  'edp',
  'ppa',
  'growth',
  'dup',
] as const;
export type LabKey = (typeof LAB_KEYS)[number];

/** Inputs entered as percentages on the page and divided by 100 by readLab. */
const PERCENT: ReadonlySet<LabKey> = new Set(['cold', 'reread', 'derived', 'ws', 'edp', 'ppa', 'growth', 'dup']);

/** Lab inputs in page units (percentages as 0..100), keyed by name, as a preset file holds them. */
export type LabPageValues = Partial<Record<LabKey, number>>;

/**
 * Named page values → LabParams. A missing input is 0, except working-set reads, which
 * is 4; both checkboxes are cleared. For every reference preset and example this is
 * exactly what setLab then readLab does with its vector.
 */
export function labParamsFromPage(values: LabPageValues): LabParams {
  const p = {} as Record<LabKey, number>;
  for (const k of LAB_KEYS) {
    const v = values[k] ?? (k === 'wsReads' ? 4 : 0);
    p[k] = PERCENT.has(k) ? v / 100 : v;
  }
  return { ...p, enterprise: false, replica: false };
}

/** A reference preset vector (LAB_KEYS order, page units) → named page values. */
export function labPageValuesFromVector(v: readonly number[]): LabPageValues {
  const out: LabPageValues = {};
  v.forEach((x, i) => {
    const k = LAB_KEYS[i];
    if (k) out[k] = x;
  });
  return out;
}

/**
 * A reference preset vector → LabParams, as setLab then readLab: missing trailing values
 * are 0, and a vector of 12 or fewer sets 4 working-set reads a year.
 */
export function labParamsFromVector(v: readonly number[]): LabParams {
  const page = {} as Record<LabKey, number>;
  LAB_KEYS.forEach((k, i) => {
    page[k] = i < v.length ? (v[i] as number) : 0;
  });
  if (v.length <= 12) page.wsReads = 4;
  return labParamsFromPage(page);
}

/**
 * A recompute vector [resource, count, hours, GB] plus the reuse settings (page units)
 * → RcParams, with readRc's floors (count ≥ 1, hours ≥ 0.01, GB ≥ 0.01).
 */
export function rcParamsFromVector(
  v: readonly [string, number | string, number | string, number | string],
  reuse: { p1: number; decay: number; horizon: number; spot: boolean },
): RcParams {
  const pos = (x: number | string, min: number) => {
    const n = typeof x === 'number' ? x : parseFloat(x);
    return Number.isFinite(n) && n >= min ? n : min;
  };
  return {
    res: v[0],
    count: pos(v[1], 1),
    hours: pos(v[2], 0.01),
    gb: pos(v[3], 0.01),
    spot: reuse.spot,
    p1: reuse.p1 / 100,
    d: reuse.decay / 100,
    H: reuse.horizon,
  };
}
