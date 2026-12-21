// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * The page's inputs → the uncertainty model's scenarios (SPEC §4.5). Ranges are the
 * preset's explicit ones, with their sources, for inputs still at the preset's value;
 * any input moved off it takes the default range rules around the new value, since a
 * preset's range describes its own value and not the one typed in. A fit to a bill does
 * the same for the inputs it determined.
 */
import {
  labRanges,
  onPrem,
  onPremRanges,
  PAGE_DEFAULTS,
  rcPageValues,
  rcRanges,
  rcValue,
  type LabScenario,
  type OnPremKey,
  type OnPremValues,
  type RangeOverrides,
  type RcPageValues,
  type RcRangeOverrides,
  type RcScenario,
  type UncertainLabKey,
  type UncertainRcKey,
} from '@lading/model';
import type { Values } from '../shell/fields.ts';
import { billFitOverrides, type BillFit } from './billfit.ts';
import { PRESETS, presetIndex } from './data.ts';
import type { OnPremRangeInput } from './fields.ts';
import { labPage } from './lab.ts';
import { rcPage } from './recompute.ts';

const presetOf = (id: string) => PRESETS.find((p) => p.id === id);

export type OnPremGiven = Partial<Record<OnPremKey, { lax: number; conservative: number; source: string }>>;

/**
 * Lax is the cheaper end and conservative the dearer one. Which end of an on-prem figure
 * is cheaper is not always plain (a longer refresh buys fewer times but for a higher
 * peak), so each range is placed by pricing the build-up at its two ends on the lab's
 * stored volume, the other figures as entered.
 */
export function onPremGiven(given: Partial<Record<OnPremKey, OnPremRangeInput>>, op: OnPremValues, stored: ArrayLike<number>): OnPremGiven {
  const out: OnPremGiven = {};
  for (const [k, g] of Object.entries(given) as [OnPremKey, OnPremRangeInput][]) {
    const at = (x: number) => onPrem({ ...op, [k]: x }, stored).equivalents.total;
    const loCheaper = at(g.lo) <= at(g.hi);
    out[k] = { lax: loCheaper ? g.lo : g.hi, conservative: loCheaper ? g.hi : g.lo, source: g.source };
  }
  return out;
}

/**
 * A fit to a bill (#120) sets the ranges of the inputs it determined, for as long as each
 * stays at its fitted value; a preset's explicit ranges hold for the rest at its values.
 */
export function labScenario(v: Values, presetId: string, op: OnPremValues | null, opRanges: OnPremGiven = {}, fit: BillFit | null = null): LabScenario {
  const lab = labPage(v);
  const preset = presetOf(presetId);
  const overrides: RangeOverrides = {};
  for (const [k, o] of Object.entries(preset?.ranges ?? {}) as [UncertainLabKey, NonNullable<RangeOverrides[UncertainLabKey]>][]) {
    const at = (x: typeof lab) => x[k] ?? PAGE_DEFAULTS[k] ?? 0;
    if (preset && at(lab) === at(preset.lab)) overrides[k] = o;
  }
  Object.assign(overrides, billFitOverrides(fit, lab));
  return {
    lab,
    enterprise: Boolean(v['enterprise']),
    replica: Boolean(v['replica']),
    ranges: labRanges(lab, overrides),
    priceChange: presetIndex.priceChangePerYear,
    ...(op ? { onPrem: { values: op, ranges: onPremRanges(op, opRanges) } } : {}),
  };
}

export function rcScenario(v: Values, presetId: string): RcScenario {
  const values: RcPageValues = rcPage(v);
  const preset = presetOf(presetId);
  const overrides: RcRangeOverrides = {};
  if (preset) {
    const at = rcPageValues(preset, { horizon: values.horizon, spot: values.spot });
    for (const [k, o] of Object.entries(preset.recomputeRanges ?? {}) as [UncertainRcKey, NonNullable<RcRangeOverrides[UncertainRcKey]>][])
      if (rcValue(values, k) === rcValue(at, k) && values.res === at.res) overrides[k] = o;
  }
  return { values, ranges: rcRanges(values, overrides) };
}
