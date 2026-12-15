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

/** Inputs lading adds to the reference's (#17); not part of reference vectors. */
export const EXTRA_LAB_KEYS = ['expiredShare'] as const;
export type PageKey = LabKey | (typeof EXTRA_LAB_KEYS)[number];
export const PAGE_KEYS: readonly PageKey[] = [...LAB_KEYS, ...EXTRA_LAB_KEYS];

/** Inputs entered as percentages on the page and divided by 100 by readLab. */
const PERCENT: ReadonlySet<PageKey> = new Set(['cold', 'reread', 'derived', 'ws', 'edp', 'ppa', 'growth', 'dup', 'expiredShare']);

/** Page value of an input a preset leaves out. */
export const PAGE_DEFAULTS: Readonly<Partial<Record<PageKey, number>>> = { wsReads: 4, expiredShare: 100 };

/** Lab inputs in page units (percentages as 0..100), keyed by name, as a preset file holds them. */
export type LabPageValues = Partial<Record<PageKey, number>>;

/** A page value → the model's unit (percentages to fractions). */
export function toModelUnits(k: PageKey, v: number): number {
  return PERCENT.has(k) ? v / 100 : v;
}

/**
 * Named page values → LabParams. A missing input takes PAGE_DEFAULTS, else 0; both
 * checkboxes are cleared. For every reference preset and example this is exactly what
 * setLab then readLab does with its vector, plus expiredShare = 1 (the reference rule).
 */
export function labParamsFromPage(values: LabPageValues): LabParams {
  const p = {} as Record<PageKey, number>;
  for (const k of PAGE_KEYS) p[k] = toModelUnits(k, values[k] ?? PAGE_DEFAULTS[k] ?? 0);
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
  const page: LabPageValues = {};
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

/** Recompute inputs in page units: reuse and decay as percentages, horizon in years. */
export type RcPageValues = {
  res: string;
  count: number;
  hours: number;
  gb: number;
  p1: number;
  decay: number;
  horizon: number;
  spot: boolean;
};

/** The reference page's starting horizon (years) and pricing for the recompute workbench. */
export const RC_PAGE_DEFAULTS = { horizon: 5, spot: false } as const;

/** Page values → RcParams, through the same floors as rcParamsFromVector. */
export function rcParamsFromPage(v: RcPageValues): RcParams {
  return rcParamsFromVector([v.res, v.count, v.hours, v.gb], { p1: v.p1, decay: v.decay, horizon: v.horizon, spot: v.spot });
}
