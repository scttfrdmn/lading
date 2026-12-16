// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * What a preset or example chip sets on the rails, as the reference's setLab and setRc
 * do, and the rail values a preset starts from (the reference the URL is written
 * against).
 */
import { PAGE_DEFAULTS, PAGE_KEYS, rcPageValues, type LabPageValues, type PageKey, type Preset } from '@lading/model';
import { defaults, groupFields, type Values } from '../shell/fields.ts';
import { PRESETS } from './data.ts';
import { LAB_GROUPS, RC_GROUPS } from './fields.ts';

/** The lab inputs and the reference's two checkboxes. The comparison and on-prem figures are the institution's and stay. */
const PRESET_FIELDS = groupFields(LAB_GROUPS).filter((f) => (PAGE_KEYS as readonly string[]).includes(f.id) || f.id === 'enterprise' || f.id === 'replica');
export const PRESET_FIELD_IDS: readonly string[] = PRESET_FIELDS.map((f) => f.id);

/** A preset's or chip's named values → those fields: what it leaves out is 0 or the page default, and the checkboxes clear. */
export function labValuesFrom(page: LabPageValues): Values {
  return Object.fromEntries(PRESET_FIELDS.map((f) => [f.id, f.kind === 'check' ? false : (page[f.id as PageKey] ?? PAGE_DEFAULTS[f.id as PageKey] ?? 0)]));
}

/** A preset's recompute job and reuse, keeping the page's horizon and pricing. */
export function rcValuesFrom(p: Pick<Preset, 'recompute' | 'reuse'>, keep: Values): Values {
  const r = rcPageValues(p, { horizon: Number(keep['horizon']), spot: keep['price'] === 'spot' });
  return { ...keep, res: r.res, count: r.count, hours: r.hours, outGB: r.gb, p1: r.p1, decay: r.decay };
}

export const FIRST_PRESET = PRESETS[0]?.id ?? 'custom';
const presetOf = (id: string) => PRESETS.find((p) => p.id === id);

/** The storage rail as it stands right after applying preset `id` to a fresh page. */
export function labReference(id: string): Values {
  const d = presetOf(id);
  return { ...defaults(LAB_GROUPS), ...(d ? labValuesFrom(d.lab) : {}) };
}

/** The recompute rail as it stands right after applying preset `id` to a fresh page. */
export function rcReference(id: string): Values {
  const base = defaults(RC_GROUPS);
  const d = presetOf(id);
  return d ? rcValuesFrom(d, base) : base;
}
