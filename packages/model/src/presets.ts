// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Shape of the files in presets/ (#10; ranges and sources are extended in #17).
 * Values are in page units: percentages as 0..100, as a person would type them.
 */
import { RC_PAGE_DEFAULTS, type LabPageValues, type RcPageValues } from './inputs.ts';
import type { PriceChange, RangeOverrides, RcRangeOverrides } from './ranges.ts';

export type RecomputeDefaults = { resource: string; count: number; hours: number; gb: number };

export type Preset = {
  id: string;
  name: string;
  /** The reference's one-line description of what the preset assumes. */
  note: string;
  /** "illustrative" until a value is replaced by a measured one; then a citation. */
  source: string;
  lab: LabPageValues;
  recompute: RecomputeDefaults;
  /** Reuse probability in the first year and its yearly decay, percent. */
  reuse: { p1: number; decay: number };
  /**
   * Explicit {lax, conservative} for uncertain inputs, each with its own source. Inputs
   * not listed take the default range rules (SPEC §4.5), labelled illustrative.
   */
  ranges?: RangeOverrides;
  /** The same for the keep-or-recompute inputs (p1, decay, hours, spot). */
  recomputeRanges?: RcRangeOverrides;
};

/** A preset's recompute job and reuse as page values, with the page's horizon and pricing. */
export function rcPageValues(p: Pick<Preset, 'recompute' | 'reuse'>, page: { horizon?: number; spot?: boolean } = {}): RcPageValues {
  return {
    res: p.recompute.resource,
    count: p.recompute.count,
    hours: p.recompute.hours,
    gb: p.recompute.gb,
    p1: p.reuse.p1,
    decay: p.reuse.decay,
    horizon: page.horizon ?? RC_PAGE_DEFAULTS.horizon,
    spot: page.spot ?? RC_PAGE_DEFAULTS.spot,
  };
}

/** presets/index.json: preset order and the run-wide price change per year (percent). */
export type PresetIndex = {
  order: string[];
  priceChangePerYear: PriceChange;
};

/** The reference's example chips: lab variations and recompute jobs, labelled as on the page. */
export type Examples = {
  lab: { id: string; label: string; lab: LabPageValues }[];
  recompute: ({ label: string } & RecomputeDefaults)[];
};
