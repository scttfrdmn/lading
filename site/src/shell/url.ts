// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Page state in the URL (SPEC §3.2, §8 "Shareable"). A model lists its state as query
 * parameters; this keeps the URL current without adding history entries, and reads it
 * back. Rail values are written only where they differ from a reference (the defaults,
 * or the preset they started from), so a shared link stays short and still restores
 * every input exactly. No identifier, credential or account detail ever goes here: only
 * the values a person typed into the rails.
 */
import { cleanText, groupFields, type Group, type Value, type Values } from './fields.ts';

export type Params = [string, string][];

/** A value as it appears in the URL: booleans as 1/0, blank numbers as empty. */
export function fmtValue(v: Value): string {
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (typeof v === 'number') return Number.isNaN(v) ? '' : String(v);
  return v;
}

const same = (a: Value | undefined, b: Value | undefined) =>
  typeof a === 'number' && typeof b === 'number' ? (Number.isNaN(a) && Number.isNaN(b)) || a === b : a === b;

/** The fields of `groups` whose current value differs from the reference, as parameters. */
export function diffParams(groups: readonly Group[], current: Values, reference: Values): Params {
  return groupFields(groups)
    .filter((f) => f.id in current && !same(current[f.id], reference[f.id]))
    .map((f) => [f.id, fmtValue(current[f.id] as Value)]);
}

/** The reference with every parameter that names one of `groups`' fields applied, typed by the field. */
export function applyParams(groups: readonly Group[], params: URLSearchParams, reference: Values): Values {
  const out: Values = { ...reference };
  for (const f of groupFields(groups)) {
    const s = params.get(f.id);
    if (s === null) continue;
    if (f.kind === 'check') out[f.id] = s === '1';
    else if (f.kind === 'text') out[f.id] = cleanText(f, s);
    else if (f.kind === 'number') {
      const n = Number(s);
      if (s === '') out[f.id] = NaN;
      else if (Number.isFinite(n) && n >= f.min && (f.max === undefined || n <= f.max)) out[f.id] = n;
    } else if (f.kind === 'range') {
      const n = Number(s);
      if (Number.isFinite(n) && n >= f.min && n <= f.max) out[f.id] = n;
    } else if (f.kind === 'select' && typeof f.value === 'number') {
      const n = Number(s);
      if (f.options.some(([o]) => o === n)) out[f.id] = n;
    } else if (f.kind === 'select') {
      if (f.options.some(([o]) => o === s)) out[f.id] = s;
    } else if (f.options.some(([o]) => o === s)) out[f.id] = s;
  }
  return out;
}

/** Ids of the collapsible groups that are open now. */
export function openGroups(): string[] {
  return [...document.querySelectorAll<HTMLDetailsElement>('details[data-group]')].filter((d) => d.open).map((d) => d.dataset['group'] ?? '');
}

export function setOpenGroups(ids: readonly string[]): void {
  for (const d of document.querySelectorAll<HTMLDetailsElement>('details[data-group]')) d.open = ids.includes(d.dataset['group'] ?? '');
}

/** JSON as URL-safe base64, for the few structured values (saved scenarios). */
export function packJson(v: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(v));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function unpackJson(s: string): unknown {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
}

/** Replaces the query string, keeping the path and any #section the reader jumped to. */
export function writeUrl(params: Params): void {
  const q = new URLSearchParams(params).toString();
  const url = location.pathname + (q ? '?' + q : '') + location.hash;
  if (url !== location.pathname + location.search + location.hash) history.replaceState(null, '', url);
}

export const readUrl = (): URLSearchParams => new URLSearchParams(location.search);
