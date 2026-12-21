// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Every explorer setting as a versioned JSON file (#48): the state the URL holds (#30),
 * as a file that can be kept, mailed or committed beside a grant budget. Every value is
 * written out, not only those that differ from a preset, so a file reads the same after
 * presets change. It also records the rate offers the settings were made against, and
 * the totals they gave, so an import under newer rates can show how the totals moved.
 *
 * Reading one back goes through the URL's checks (storage/url.ts): a value is kept only
 * if its field accepts it. Unknown fields and rejected values are reported, not dropped
 * silently. Older versions are migrated step by step to this one.
 *
 * The file holds no account ID, profile name or credential: only rail values, preset and
 * resource ids, scenario names of the form "Custom N" or "Bill N", offer dates, totals,
 * and for a fit to a bill (#120) its first and last month and its ranges.
 *
 * Version 2 (#120) adds `fit` and `saved[].fit`; a version 1 file has neither.
 */
import { groupFields, type Group, type Value, type Values } from '../shell/fields.ts';
import { fmtValue, packJson } from '../shell/url.ts';
import { ACROSS_GROUPS, type SavedScenario } from './across.ts';
import { PRESETS, rateFile, spot } from './data.ts';
import { LAB_GROUPS, RC_GROUPS } from './fields.ts';
import { EXPORT_GROUPS } from './export.ts';
import { FIXED_GROUPS } from './fixed.ts';
import { PRESET_FIELD_IDS } from './presetvalues.ts';
import { fromParams, type UrlState } from './url.ts';
import type { BillFit } from './billfit.ts';

export const SETTINGS_FORMAT = 'lading-settings';
export const SETTINGS_VERSION = 2;

type FileValue = number | boolean | string | null;
type FileValues = Record<string, FileValue>;
export type Offer = { serviceCode: string; region: string; publicationDate: string };
export type SettingsFile = {
  format: typeof SETTINGS_FORMAT;
  version: number;
  model: 'storage';
  /** The day the file was written, YYYY-MM-DD. */
  made: string;
  rates: { region: string; offers: Offer[]; spot: string };
  /** The picker, the preset the values started from, and that preset's source. */
  preset: { picker: string; base: string; source: string };
  /** `exp` (the export rail) arrived after version 1's first files; a file without it takes the defaults. */
  values: { lab: FileValues; fixed: FileValues; across: FileValues; rc: FileValues; exp: FileValues };
  open: string[];
  rows: { id: string; labs: number }[];
  saved: { name: string; base: string; values: FileValues; rc: SavedScenario['rc']; fit?: BillFit }[];
  /** The fit to a bill whose ranges the storage section's bands use, or null. */
  fit: BillFit | null;
  tiers: { view: string; measure: string };
  /** Each approach's total over the horizon when the file was made. */
  totals: Record<string, number>;
};

const SECTIONS = { lab: LAB_GROUPS, fixed: FIXED_GROUPS, across: ACROSS_GROUPS, rc: RC_GROUPS, exp: EXPORT_GROUPS } as const satisfies Record<string, readonly Group[]>;
type Section = keyof typeof SECTIONS;

/** NaN (a blank number field) is written as null. */
const toFile = (v: Value): FileValue => (typeof v === 'number' && Number.isNaN(v) ? null : v);
const fileValues = (v: Values, ids?: readonly string[]): FileValues => Object.fromEntries((ids ?? Object.keys(v)).filter((k) => k in v).map((k) => [k, toFile(v[k] as Value)]));

export function toSettings(u: UrlState, totals: Record<string, number>, today = new Date()): SettingsFile {
  const values = Object.fromEntries(
    (Object.keys(SECTIONS) as Section[]).map((s) => [
      s,
      fileValues(
        u[s],
        groupFields(SECTIONS[s]).map((f) => f.id),
      ),
    ]),
  ) as SettingsFile['values'];
  return {
    format: SETTINGS_FORMAT,
    version: SETTINGS_VERSION,
    model: 'storage',
    // The reader's own calendar day, not UTC's.
    made: `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`,
    rates: { region: rateFile.region, offers: rateFile.offers.map((o) => ({ serviceCode: o.serviceCode, region: o.region, publicationDate: o.publicationDate })), spot: spot.asOf },
    preset: { picker: u.preset, base: u.basePreset, source: PRESETS.find((p) => p.id === u.basePreset)?.source ?? '' },
    values,
    open: [...u.open],
    rows: u.rows.map((r) => ({ id: r.id, labs: r.labs })),
    saved: u.saved.map((x) => ({ name: x.name, base: x.base, values: fileValues(x.values, PRESET_FIELD_IDS), rc: { ...x.rc }, ...(x.fit ? { fit: x.fit } : {}) })),
    fit: u.fit,
    tiers: { view: u.tierView, measure: u.tierMeasure },
    // To the cent: a float's long fraction could read as a 12-digit account ID (CLAUDE.md rule 1).
    totals: Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, Math.round(v * 100) / 100])),
  };
}

export const settingsJson = (f: SettingsFile): string => JSON.stringify(f, null, 2) + '\n';

type Json = Record<string, unknown>;
/** Steps from version n to n + 1. Version 1 is the first; each change to the file format adds the next step. */
export type Migration = (f: Json) => Json;
export const MIGRATIONS: Readonly<Record<number, Migration>> = {
  // 1 → 2 (#120): fits to a bill. A version 1 file has none.
  1: (f) => ({ ...f, fit: null }),
};

/** Brings a file of an older version up to `to`, one step at a time. */
export function migrate(f: Json, from: number, to = SETTINGS_VERSION, steps: Readonly<Record<number, Migration>> = MIGRATIONS): Json {
  let out = f;
  for (let v = from; v < to; v++) {
    const step = steps[v];
    if (!step) throw new Error(`no migration from version ${v}`);
    out = { ...step(out), version: v + 1 };
  }
  return out;
}

export type RateChange = { what: string; was: string; now: string };
export type ImportReport = {
  /** The version the file was written as, when it was older than this one. */
  migratedFrom: number | null;
  /** Fields this version does not know, by path. */
  unknown: string[];
  /** Values a field did not accept, and what was used instead. */
  rejected: string[];
  /** Offers whose publication date differs from the rates on the page. */
  rates: RateChange[];
  /** The totals the file was made with. */
  totals: Record<string, number>;
  made: string;
};
export type ImportResult = { ok: true; state: UrlState; report: ImportReport } | { ok: false; error: string };

const isObj = (x: unknown): x is Json => typeof x === 'object' && x !== null && !Array.isArray(x);

/** Keys of `o` outside `known`, as paths under `at`. */
function extra(o: Json, known: readonly string[], at: string): string[] {
  return Object.keys(o)
    .filter((k) => !known.includes(k))
    .map((k) => (at ? `${at}.${k}` : k));
}

const TOP = ['format', 'version', 'model', 'made', 'rates', 'preset', 'values', 'open', 'rows', 'saved', 'fit', 'tiers', 'totals'] as const;
const SAVED_RC = ['res', 'count', 'hours', 'gb', 'p1', 'decay', 'horizon', 'spot'] as const;

const asParam = (v: unknown): string | null => {
  if (v === null) return '';
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : null;
  if (typeof v === 'string') return v;
  return null;
};
/** What a fit to a bill lost on the way in, if anything. */
function fitIssue(raw: unknown, kept: BillFit | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  if (!kept) return 'not a well-formed fit to a bill; the default ranges are used instead';
  const given = isObj(raw) && isObj(raw['ranges']) ? Object.keys(raw['ranges']).length : 0;
  const n = Object.keys(kept.ranges).length;
  return n < given ? `kept ${n} of its ${given} ranges; the others name an input without a range, or a value its field does not accept` : null;
}
const shown = (v: unknown) => (v === null ? 'blank' : typeof v === 'string' ? `"${v}"` : String(v));

/** Reads a settings file: the state it describes and what had to be reported. */
export function fromSettings(text: string): ImportResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: 'This file is not JSON.' };
  }
  if (!isObj(raw) || raw['format'] !== SETTINGS_FORMAT) return { ok: false, error: 'This is not a lading settings file (its "format" is not "lading-settings").' };
  const version = raw['version'];
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) return { ok: false, error: 'The file has no valid "version".' };
  if (version > SETTINGS_VERSION) return { ok: false, error: `The file is version ${version}, written by a newer lading than this page (version ${SETTINGS_VERSION}).` };
  if (raw['model'] !== undefined && raw['model'] !== 'storage') return { ok: false, error: `The file is for the "${String(raw['model'])}" model, not storage.` };
  let f: Json;
  try {
    f = migrate(raw, version);
  } catch (e) {
    return { ok: false, error: `The file is version ${version} and cannot be migrated: ${(e as Error).message}.` };
  }

  const unknown = extra(f, TOP, '');
  const rejected: string[] = [];
  const q = new URLSearchParams();

  const preset = isObj(f['preset']) ? f['preset'] : {};
  unknown.push(...extra(preset, ['picker', 'base', 'source'], 'preset'));
  if (typeof preset['picker'] === 'string') q.set('p', preset['picker']);
  if (typeof preset['base'] === 'string') q.set('bp', preset['base']);

  const values = isObj(f['values']) ? f['values'] : {};
  unknown.push(...extra(values, Object.keys(SECTIONS), 'values'));
  const given: [Section, string, unknown][] = [];
  for (const s of Object.keys(SECTIONS) as Section[]) {
    const sec = values[s];
    if (!isObj(sec)) continue;
    const ids = groupFields(SECTIONS[s]).map((x) => x.id);
    unknown.push(...extra(sec, ids, `values.${s}`));
    for (const id of ids) {
      if (!(id in sec)) continue;
      const p = asParam(sec[id]);
      if (p === null) rejected.push(`values.${s}.${id}: ${shown(sec[id])} is not a value; used the default`);
      else {
        q.set(id, p);
        given.push([s, id, sec[id]]);
      }
    }
  }

  if (Array.isArray(f['open'])) q.set('open', f['open'].filter((g): g is string => typeof g === 'string').join(','));
  const saved = Array.isArray(f['saved']) ? f['saved'] : [];
  saved.forEach((x, i) => {
    if (!isObj(x)) return;
    unknown.push(...extra(x, ['name', 'base', 'values', 'rc', 'fit'], `saved[${i}]`));
    if (isObj(x['values'])) unknown.push(...extra(x['values'], PRESET_FIELD_IDS, `saved[${i}].values`));
    if (isObj(x['rc'])) unknown.push(...extra(x['rc'], SAVED_RC, `saved[${i}].rc`));
  });
  if (saved.length) q.set('sv', packJson(saved.filter(isObj).map((x) => ({ n: x['name'], b: x['base'], v: x['values'], rc: x['rc'], ...(x['fit'] !== undefined ? { f: x['fit'] } : {}) }))));
  if (f['fit'] !== null && f['fit'] !== undefined) q.set('fit', packJson(f['fit']));
  const rows = Array.isArray(f['rows']) ? f['rows'] : [];
  rows.forEach((r, i) => isObj(r) && unknown.push(...extra(r, ['id', 'labs'], `rows[${i}]`)));
  if (rows.length) q.set('rows', rows.map((r) => (isObj(r) ? `${String(r['id'])}:${String(r['labs'])}` : '')).join(','));
  const tiers = isObj(f['tiers']) ? f['tiers'] : {};
  unknown.push(...extra(tiers, ['view', 'measure'], 'tiers'));
  if (typeof tiers['view'] === 'string') q.set('tv', tiers['view']);
  if (typeof tiers['measure'] === 'string') q.set('tm', tiers['measure']);

  // Every setting is written, so the URL reader always finds some; an empty file gets the defaults.
  if (![...q.keys()].length) q.set('p', PRESETS[0]?.id ?? '');
  const state = fromParams(q);
  if (!state) return { ok: false, error: 'The file holds no settings.' };

  // What the checks refused.
  for (const [s, id, v] of given) {
    const got = state[s][id];
    if (got === undefined || fmtValue(got) !== asParam(v)) rejected.push(`values.${s}.${id}: ${shown(v)} is outside what the field accepts; used ${got === undefined ? 'the default' : shown(toFile(got))}`);
  }
  if (typeof preset['picker'] === 'string' && preset['picker'] !== state.preset) rejected.push(`preset.picker: "${preset['picker']}" is not a domain here; used "${state.preset}"`);
  if (typeof preset['base'] === 'string' && preset['base'] !== state.basePreset) rejected.push(`preset.base: "${preset['base']}" is not a domain here; used "${state.basePreset}"`);
  const savedOk = new Set(state.saved.map((x) => x.name));
  saved.forEach((x, i) => {
    if (!isObj(x) || !savedOk.has(String(x['name']))) rejected.push(`saved[${i}]: not a well-formed saved scenario; left out`);
    else {
      const issue = fitIssue(x['fit'], state.saved.find((y) => y.name === x['name'])?.fit);
      if (issue) rejected.push(`saved[${i}].fit: ${issue}`);
    }
  });
  const issue = fitIssue(f['fit'], state.fit);
  if (issue) rejected.push(`fit: ${issue}`);
  const rowsKept = state.rows.map((r) => `${r.id}:${r.labs}`).join(',');
  if (rows.length && rowsKept !== q.get('rows')) rejected.push(`rows: kept ${rowsKept}; rows naming an unknown domain or scenario, or a lab count outside 1–10,000, were left out`);
  if (Array.isArray(f['open'])) for (const g of f['open']) if (typeof g !== 'string' || !state.open.includes(g)) rejected.push(`open: "${String(g)}" is not a group here; left out`);

  // The rates the file was made against.
  const ratesMoved: RateChange[] = [];
  const r = isObj(f['rates']) ? f['rates'] : {};
  unknown.push(...extra(r, ['region', 'offers', 'spot'], 'rates'));
  const offers = Array.isArray(r['offers']) ? (r['offers'].filter(isObj) as Json[]) : [];
  for (const o of rateFile.offers) {
    const was = offers.find((x) => x['serviceCode'] === o.serviceCode && x['region'] === o.region);
    const wasDate = typeof was?.['publicationDate'] === 'string' ? was['publicationDate'] : 'not recorded';
    if (wasDate !== o.publicationDate) ratesMoved.push({ what: `${o.serviceCode} ${o.region}`, was: wasDate, now: o.publicationDate });
  }
  if (typeof r['spot'] === 'string' && r['spot'] !== spot.asOf) ratesMoved.push({ what: 'Spot snapshot', was: r['spot'], now: spot.asOf });

  const totals: Record<string, number> = {};
  if (isObj(f['totals'])) for (const [k, v] of Object.entries(f['totals'])) if (typeof v === 'number' && Number.isFinite(v)) totals[k] = v;

  return {
    ok: true,
    state,
    report: { migratedFrom: version < SETTINGS_VERSION ? version : null, unknown, rejected, rates: ratesMoved, totals, made: typeof f['made'] === 'string' ? f['made'] : '' },
  };
}
