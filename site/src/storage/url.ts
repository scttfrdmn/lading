// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * The storage page's state as URL parameters (SPEC §3.2, §8 "Shareable"): every rail
 * value that differs from where it started, the domain picker and the preset the values
 * came from, open groups, the portfolio's rows and saved scenarios, the tier view, and
 * (as rail values) the band settings and seed. Everything read back is checked against
 * the fields it names; anything unknown or malformed falls back to the default.
 *
 *   p    domain picker (a preset id, or "custom")      bp    preset the values started from
 *   open open groups, comma-separated                  rows  portfolio rows, id:labs,…
 *   sv   saved scenarios (base64url JSON)               tv tm tier view and measure
 *   fit  the fit to a bill the storage rail came from (base64url JSON: its months and ranges only, #120)
 *   any rail field id: its value
 */
import { PAGE_KEYS } from '@lading/model';
import { defaults, groupFields, type Group, type Values } from '../shell/fields.ts';
import { applyParams, diffParams, packJson, unpackJson, type Params } from '../shell/url.ts';
import { ACROSS_GROUPS, defaultRows, type AcrossRow, type SavedScenario } from './across.ts';
import { PRESETS, RESOURCES } from './data.ts';
import { LAB_GROUPS, RC_GROUPS } from './fields.ts';
import { EXPORT_GROUPS } from './export.ts';
import { FIXED_GROUPS } from './fixed.ts';
import { FIRST_PRESET, PRESET_FIELD_IDS, labReference, rcReference } from './presetvalues.ts';
import { labScenario } from './scenario.ts';
import { billFitFrom, type BillFit } from './billfit.ts';

export type UrlState = {
  preset: string;
  basePreset: string;
  lab: Values;
  fixed: Values;
  across: Values;
  rc: Values;
  exp: Values;
  rows: AcrossRow[];
  saved: SavedScenario[];
  /** The fit to a bill whose ranges the storage section's bands use, if any (#120). */
  fit: BillFit | null;
  open: string[];
  tierView: string;
  tierMeasure: string;
};

const ALL_GROUPS: readonly Group[] = [...LAB_GROUPS, ...FIXED_GROUPS, ...ACROSS_GROUPS, ...RC_GROUPS, ...EXPORT_GROUPS];
export const DEFAULT_OPEN: readonly string[] = ALL_GROUPS.filter((g) => g.as === 'details' && g.open).map((g) => g.id);
const GROUP_IDS = new Set(ALL_GROUPS.filter((g) => g.as === 'details').map((g) => g.id));
const TIER_VIEWS = ['it', 'cs'],
  TIER_MEASURES = ['tb', 'cost'];
const SAVED_NAME = /^(Custom|Bill) \d{1,4}$/;

const isPreset = (id: string) => PRESETS.some((p) => p.id === id);
const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const rowsText = (rows: readonly AcrossRow[]) => rows.map((r) => `${r.id}:${r.labs}`).join(',');

export function toParams(s: UrlState): Params {
  const p: Params = [];
  if (s.preset !== FIRST_PRESET) p.push(['p', s.preset]);
  if (s.basePreset !== (s.preset === 'custom' ? FIRST_PRESET : s.preset)) p.push(['bp', s.basePreset]);
  p.push(...diffParams(LAB_GROUPS, s.lab, labReference(s.basePreset)));
  p.push(...diffParams(FIXED_GROUPS, s.fixed, defaults(FIXED_GROUPS)));
  p.push(...diffParams(ACROSS_GROUPS, s.across, defaults(ACROSS_GROUPS)));
  p.push(...diffParams(RC_GROUPS, s.rc, rcReference(s.basePreset)));
  p.push(...diffParams(EXPORT_GROUPS, s.exp, defaults(EXPORT_GROUPS)));
  if (!sameList(s.open, DEFAULT_OPEN)) p.push(['open', s.open.join(',')]);
  if (s.saved.length) p.push(['sv', packJson(s.saved.map((x) => ({ n: x.name, b: x.base, v: x.values, rc: x.rc, ...(x.fit ? { f: x.fit } : {}) })))]);
  if (s.fit) p.push(['fit', packJson(s.fit)]);
  if (rowsText(s.rows) !== rowsText(defaultRows())) p.push(['rows', rowsText(s.rows)]);
  if (s.tierView !== TIER_VIEWS[0]) p.push(['tv', s.tierView]);
  if (s.tierMeasure !== TIER_MEASURES[0]) p.push(['tm', s.tierMeasure]);
  return p;
}

/** Saved scenarios from `sv`, keeping only well-formed entries. */
function savedFrom(raw: string | null): SavedScenario[] {
  if (!raw) return [];
  let list: unknown;
  try {
    list = unpackJson(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  const out: SavedScenario[] = [];
  const labIds = new Set(PRESET_FIELD_IDS);
  for (const e of list as unknown[]) {
    if (typeof e !== 'object' || e === null) continue;
    const { n, b, v, rc, f } = e as Record<string, unknown>;
    if (typeof n !== 'string' || !SAVED_NAME.test(n) || out.some((x) => x.name === n)) continue;
    if (typeof v !== 'object' || v === null || typeof rc !== 'object' || rc === null) continue;
    const base = typeof b === 'string' && isPreset(b) ? b : FIRST_PRESET;
    const values: Values = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (!labIds.has(k)) continue;
      if ((PAGE_KEYS as readonly string[]).includes(k) && typeof x === 'number' && Number.isFinite(x)) values[k] = x;
      else if ((k === 'enterprise' || k === 'replica') && typeof x === 'boolean') values[k] = x;
    }
    const r = rc as Record<string, unknown>;
    const num = (k: string, min: number) => (typeof r[k] === 'number' && Number.isFinite(r[k]) && (r[k] as number) >= min ? (r[k] as number) : null);
    const res = typeof r['res'] === 'string' && RESOURCES.some((x) => x.id === r['res']) ? r['res'] : null;
    const count = num('count', 0),
      hours = num('hours', 0),
      gb = num('gb', 0),
      p1 = num('p1', 0),
      decay = num('decay', 0),
      horizon = num('horizon', 1);
    if (res === null || count === null || hours === null || gb === null || p1 === null || decay === null || horizon === null) continue;
    // A "Bill N" carries its fit; a fit that does not read back leaves it a plain scenario.
    const fit = n.startsWith('Bill ') ? billFitFrom(f) : null;
    out.push({ name: n, base, values, scenario: labScenario(values, base, null, {}, fit), rc: { res, count, hours, gb, p1, decay, horizon, spot: r['spot'] === true }, ...(fit ? { fit } : {}) });
  }
  return out;
}

/** The fit to a bill from `fit`, or null if it does not read back. */
function fitFrom(raw: string | null): BillFit | null {
  if (!raw) return null;
  try {
    return billFitFrom(unpackJson(raw));
  } catch {
    return null;
  }
}

/** Portfolio rows from `rows`: known ids only, whole lab counts from 1. */
function rowsFrom(raw: string | null, saved: readonly SavedScenario[]): AcrossRow[] {
  if (raw === null) return defaultRows();
  const rows: AcrossRow[] = [];
  for (const part of raw.split(',')) {
    const i = part.lastIndexOf(':');
    if (i < 1) continue;
    const id = part.slice(0, i),
      labs = Number(part.slice(i + 1));
    if ((isPreset(id) || saved.some((s) => s.name === id)) && Number.isInteger(labs) && labs >= 1 && labs <= 10000) rows.push({ id, labs });
  }
  return rows.length ? rows : defaultRows();
}

/** The state a URL describes, or null when it carries none (a plain visit). */
export function fromParams(q: URLSearchParams): UrlState | null {
  const known = new Set(['p', 'bp', 'open', 'rows', 'sv', 'fit', 'tv', 'tm', ...groupFields(ALL_GROUPS).map((f) => f.id)]);
  if (![...q.keys()].some((k) => known.has(k))) return null;
  const p = q.get('p');
  const preset = p !== null && (isPreset(p) || p === 'custom') ? p : FIRST_PRESET;
  const bp = q.get('bp');
  const basePreset = bp !== null && isPreset(bp) ? bp : preset === 'custom' ? FIRST_PRESET : preset;
  const saved = savedFrom(q.get('sv'));
  const fit = fitFrom(q.get('fit'));
  const open = q.has('open') ? (q.get('open') ?? '').split(',').filter((g) => GROUP_IDS.has(g)) : [...DEFAULT_OPEN];
  const tv = q.get('tv'),
    tm = q.get('tm');
  return {
    preset,
    basePreset,
    lab: applyParams(LAB_GROUPS, q, labReference(basePreset)),
    fixed: applyParams(FIXED_GROUPS, q, defaults(FIXED_GROUPS)),
    across: applyParams(ACROSS_GROUPS, q, defaults(ACROSS_GROUPS)),
    rc: applyParams(RC_GROUPS, q, rcReference(basePreset)),
    exp: applyParams(EXPORT_GROUPS, q, defaults(EXPORT_GROUPS)),
    rows: rowsFrom(q.get('rows'), saved),
    saved,
    fit,
    open,
    tierView: tv !== null && TIER_VIEWS.includes(tv) ? tv : (TIER_VIEWS[0] as string),
    tierMeasure: tm !== null && TIER_MEASURES.includes(tm) ? tm : (TIER_MEASURES[0] as string),
  };
}
