// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Uncertainty ranges for the lab inputs (#17, SPEC §4.5): every uncertain input
 * carries {lax, base, conservative} in page units. Lax is the low-cost end and
 * conservative the high-cost end. A preset may set a range explicitly, with a source.
 * Otherwise the default rules below fill it, labelled illustrative.
 */
import type { LabPageValues, PageKey, RcPageValues } from './inputs.ts';
import { PAGE_DEFAULTS } from './inputs.ts';

/** Lab inputs that carry a range. Contract terms, horizon and campus rate do not. */
export const UNCERTAIN_LAB = [
  'backlog',
  'tbYr',
  'growth',
  'cold',
  'reread',
  'wsReads',
  'ratio',
  'expiredShare',
  'expire',
  'dup',
  'objKB',
  'daYears',
] as const satisfies readonly PageKey[];
export type UncertainLabKey = (typeof UNCERTAIN_LAB)[number];

/** Drawn from three points with weights ¼, ½, ¼ instead of a triangle (SPEC §4.5). */
export const DISCRETE: ReadonlySet<UncertainLabKey> = new Set(['objKB', 'daYears']);

/** The reference's file-size choices, KB (its objKB select). */
export const FILE_SIZE_STEPS_KB = [64, 1024, 10240, 102400, 1048576] as const;
/** The reference's Deep Archive lifecycle choices, years (its daYears select; 0 = never). */
export const DA_YEARS_OPTIONS = [0, 1, 2, 3, 5] as const;

export type Triple = { lax: number; base: number; conservative: number };
export type Range = Triple & { source: string };
/** What a preset file may set for one input; base is the preset's own value. */
export type RangeOverride = { lax: number; conservative: number; source: string };
export type RangeOverrides = Partial<Record<UncertainLabKey, RangeOverride>>;

export const DEFAULT_RULES_SOURCE = 'illustrative: default range rules (SPEC §4.5)';
export const NO_RANGE_SOURCE = 'illustrative: no default range; fixed at the preset value';

/** Page values carry no binary noise from ×0.8 and the like. */
const tidy = (x: number) => Number(x.toFixed(10));

function step(base: number, by: 1 | -1): number {
  const i = FILE_SIZE_STEPS_KB.indexOf(base as (typeof FILE_SIZE_STEPS_KB)[number]);
  if (i < 0) return base;
  return FILE_SIZE_STEPS_KB[Math.min(FILE_SIZE_STEPS_KB.length - 1, Math.max(0, i + by))] as number;
}

/**
 * Default {lax, conservative} for one input (page units), from SPEC §4.5's table.
 * Shares stay within 0..100 %; the compression ratio stays ≥ 1.0. Deep Archive
 * lifecycle has no rule, so its range is the preset value alone.
 */
export function defaultRange(k: UncertainLabKey, base: number): { lax: number; conservative: number } {
  switch (k) {
    case 'backlog':
    case 'tbYr':
      return { lax: tidy(base * 0.8), conservative: tidy(base * 1.5) };
    case 'growth':
      return { lax: base, conservative: tidy(base + 15) };
    case 'cold':
      return { lax: Math.min(100, tidy(base + 10)), conservative: Math.max(0, tidy(base - 10)) };
    case 'reread':
      return { lax: tidy(base * 0.5), conservative: tidy(base * 3) };
    case 'wsReads':
      return { lax: tidy(base * 0.5), conservative: tidy(base * 2) };
    case 'ratio':
      return { lax: tidy(base * 1.1), conservative: Math.max(1, tidy(base * 0.9)) };
    case 'expiredShare':
      return { lax: base, conservative: tidy(base * 0.5) };
    case 'expire':
      return { lax: base, conservative: tidy(base * 2) };
    case 'dup':
      return { lax: base, conservative: tidy(base + 20) };
    case 'objKB':
      return { lax: step(base, 1), conservative: step(base, -1) };
    case 'daYears':
      return { lax: base, conservative: base };
  }
}

/** Every uncertain input's range for a lab: explicit overrides first, then the default rules. */
export function labRanges(lab: LabPageValues, overrides: RangeOverrides = {}): Record<UncertainLabKey, Range> {
  const out = {} as Record<UncertainLabKey, Range>;
  for (const k of UNCERTAIN_LAB) {
    const base = lab[k] ?? PAGE_DEFAULTS[k] ?? 0;
    const o = overrides[k];
    if (o) out[k] = { lax: o.lax, base, conservative: o.conservative, source: o.source };
    else {
      const d = defaultRange(k, base);
      const fixed = d.lax === base && d.conservative === base && k === 'daYears';
      out[k] = { ...d, base, source: fixed ? NO_RANGE_SOURCE : DEFAULT_RULES_SOURCE };
    }
  }
  return out;
}

/** Price change per year for S3 list prices, drawn once per run and shared by every lab. */
export type PriceChange = Range;

/**
 * Keep-or-recompute inputs that carry a range (SPEC §4.5). Lax is the end where
 * recomputing costs less or is needed less (lower reuse, faster decay, shorter rerun,
 * Spot); conservative the other. Spot is 1 and on-demand 0.
 */
export const UNCERTAIN_RC = ['p1', 'decay', 'hours', 'spot'] as const;
export type UncertainRcKey = (typeof UNCERTAIN_RC)[number];
/** Drawn from three points (¼, ½, ¼): Spot, the preset's choice, on-demand. */
export const DISCRETE_RC: ReadonlySet<UncertainRcKey> = new Set(['spot']);
export type RcRangeOverrides = Partial<Record<UncertainRcKey, RangeOverride>>;

export const RC_RULES_SOURCE = 'illustrative: default recompute ranges (#16)';

/**
 * Default {lax, conservative} for a recompute input (page units). SPEC §4.5 names the
 * inputs but gives no table for them; these rules are lading's, recorded on #16.
 */
export function defaultRcRange(k: UncertainRcKey, base: number): { lax: number; conservative: number } {
  switch (k) {
    case 'p1':
    case 'decay':
      return { lax: Math.max(0, tidy(base - 20)), conservative: Math.min(100, tidy(base + 20)) };
    case 'hours':
      return { lax: tidy(base * 0.5), conservative: tidy(base * 2) };
    case 'spot':
      return { lax: 1, conservative: 0 };
  }
}

/** Page value of a recompute input as a number (Spot 1, on-demand 0). */
export function rcValue(v: RcPageValues, k: UncertainRcKey): number {
  return k === 'spot' ? (v.spot ? 1 : 0) : v[k];
}

/** Every recompute input's range: explicit overrides first, then the default rules. */
export function rcRanges(v: RcPageValues, overrides: RcRangeOverrides = {}): Record<UncertainRcKey, Range> {
  const out = {} as Record<UncertainRcKey, Range>;
  for (const k of UNCERTAIN_RC) {
    const base = rcValue(v, k);
    const o = overrides[k];
    out[k] = o ? { lax: o.lax, base, conservative: o.conservative, source: o.source } : { ...defaultRcRange(k, base), base, source: RC_RULES_SOURCE };
  }
  return out;
}
