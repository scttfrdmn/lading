// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Input rails from field definitions (SPEC §3.2, §3.3). A model describes its inputs
 * (label, the reference's <small> line, range, how the value reads back) and the shell
 * draws them in the reference's markup, reads and writes their values, and keeps each
 * output and group summary current. Nothing here knows what the inputs mean.
 */
import { esc } from './dom.ts';

export type Value = number | string | boolean;
export type Values = Record<string, Value>;

type Base = { id: string; label: string; small?: string };
export type RangeField = Base & { kind: 'range'; min: number; max: number; step: number; value: number; out: (v: number) => string };
export type SelectField = Base & { kind: 'select'; options: readonly (readonly [number | string, string])[]; value: number | string };
export type CheckField = Base & { kind: 'check'; value: boolean };
/** `value` NaN starts the field blank; a blank field reads back as NaN. */
export type NumberField = Base & { kind: 'number'; min: number; max?: number; step: number; value: number; inputmode: 'numeric' | 'decimal' };
export type SegField = Base & { kind: 'seg'; options: readonly (readonly [string, string])[]; value: string };
/** Free text, trimmed and cut to `maxLength`, with control characters dropped; `clean` may remove more. */
export type TextField = Base & { kind: 'text'; value: string; maxLength: number; placeholder?: string; clean?: (s: string) => string };
export type Field = RangeField | SelectField | CheckField | NumberField | SegField | TextField;

/** A text field's value as it is kept: what `clean` leaves of the trimmed text, within its length. */
export function cleanText(f: TextField, raw: string): string {
  // eslint-disable-next-line no-control-regex
  const s = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, f.maxLength);
  return (f.clean ? f.clean(s) : s).trim();
}
/** Two fields side by side, as the reference sets vCPUs and hours. */
export type Pair = { kind: 'pair'; fields: [Field, Field] };
/** Items shown only while `when` holds for the current values, e.g. one branch of a choice. */
export type Block = { kind: 'block'; id: string; items: Item[]; when: (v: Values) => boolean };
/** A line the model fills in, such as a check on what was entered. */
export type Note = { kind: 'note'; id: string };
export type Item = Field | Pair | Block | Note;

export type Group = {
  id: string;
  title: string;
  items: Item[];
  /** 'heading': an <h4> over the fields; 'details': a collapsible group, as the reference's Advanced; 'plain': the fields alone. */
  as: 'heading' | 'details' | 'plain';
  open?: boolean;
  /** What the group holds, shown on its summary line so a closed group still says it. */
  summary?: (v: Values) => string;
};

export const fieldsOf = (items: readonly Item[]): Field[] => items.flatMap((i) => (i.kind === 'pair' ? i.fields : i.kind === 'block' ? fieldsOf(i.items) : i.kind === 'note' ? [] : [i]));
export const groupFields = (groups: readonly Group[]): Field[] => groups.flatMap((g) => fieldsOf(g.items));

export function defaults(groups: readonly Group[]): Values {
  return Object.fromEntries(groupFields(groups).map((f) => [f.id, f.value]));
}

function fieldHtml(f: Field): string {
  const small = f.small ? `<small id="${f.id}-s">${f.small}</small>` : '';
  switch (f.kind) {
    case 'range':
      return `<div class="field"><div class="row"><label for="${f.id}" id="${f.id}-l">${esc(f.label)}</label><output id="${f.id}-o" for="${f.id}"></output></div><input type="range" id="${f.id}" min="${f.min}" max="${f.max}" step="${f.step}" value="${f.value}">${small}</div>`;
    case 'select':
      return `<div class="field"><label for="${f.id}" id="${f.id}-l">${esc(f.label)}</label><select id="${f.id}">${f.options
        .map(([v, l]) => `<option value="${esc(v)}"${v === f.value ? ' selected' : ''}>${esc(l)}</option>`)
        .join('')}</select>${small}</div>`;
    case 'check':
      return `<label class="check"><input type="checkbox" id="${f.id}"${f.value ? ' checked' : ''}> <span id="${f.id}-l">${esc(f.label)}${f.small ? `<br><small style="font-weight:400">${f.small}</small>` : ''}</span></label>`;
    case 'number':
      return `<div class="field"><label for="${f.id}" id="${f.id}-l">${esc(f.label)}</label><input type="number" id="${f.id}" min="${f.min}"${f.max === undefined ? '' : ` max="${f.max}"`} step="${f.step}"${Number.isNaN(f.value) ? '' : ` value="${f.value}"`} inputmode="${f.inputmode}">${small}</div>`;
    case 'seg':
      return `<div class="field"><span class="lab" id="${f.id}-l">${esc(f.label)}</span><div class="seg" role="radiogroup" aria-labelledby="${f.id}-l">${f.options
        .map(([v, l]) => `<input type="radio" name="${f.id}" id="${f.id}-${v}" value="${esc(v)}"${v === f.value ? ' checked' : ''}><label for="${f.id}-${v}">${esc(l)}</label>`)
        .join('')}</div><small id="${f.id}-s">${f.small ?? ''}</small></div>`;
    case 'text':
      return `<div class="field"><label for="${f.id}" id="${f.id}-l">${esc(f.label)}</label><input type="text" id="${f.id}" maxlength="${f.maxLength}" value="${esc(f.value)}"${f.placeholder ? ` placeholder="${esc(f.placeholder)}"` : ''} autocomplete="off">${small}</div>`;
  }
}

function itemHtml(i: Item): string {
  if (i.kind === 'pair') return `<div class="pair">${i.fields.map(fieldHtml).join('')}</div>`;
  if (i.kind === 'block') return `<div class="sub" id="blk-${i.id}">${i.items.map(itemHtml).join('')}</div>`;
  if (i.kind === 'note') return `<p class="note" id="${i.id}" role="status" aria-live="polite"></p>`;
  return fieldHtml(i);
}

const blocksOf = (items: readonly Item[]): Block[] => items.flatMap((i) => (i.kind === 'block' ? [i, ...blocksOf(i.items)] : []));

/** The rail's groups, in the reference's markup. */
export function railHtml(groups: readonly Group[]): string {
  return groups
    .map((g, n) => {
      const body = g.items.map(itemHtml).join('');
      const first = n === 0 ? ' style="border-top:0;padding-top:0"' : '';
      if (g.as === 'plain') return body;
      if (g.as === 'heading') return `<h4${first} id="grp-${g.id}">${esc(g.title)}</h4>${body}`;
      return `<details class="adv" id="grp-${g.id}" data-group="${g.id}"${g.open ? ' open' : ''}${first}><summary><span class="t">${esc(g.title)}</span><span class="sv" id="grp-${g.id}-sv"></span></summary><div class="inner">${body}</div></details>`;
    })
    .join('');
}

const input = (id: string) => document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null;

export function readValues(groups: readonly Group[]): Values {
  const out: Values = {};
  for (const f of groupFields(groups)) {
    if (f.kind === 'seg') {
      const c = document.querySelector<HTMLInputElement>(`input[name="${f.id}"]:checked`);
      out[f.id] = c ? c.value : f.value;
      continue;
    }
    const e = input(f.id);
    if (!e) continue;
    if (f.kind === 'check') out[f.id] = (e as HTMLInputElement).checked;
    else if (f.kind === 'text') {
      const t = cleanText(f, e.value);
      // Show what is kept, so nothing is held that the reader cannot see.
      if (t !== e.value.trim()) e.value = t;
      out[f.id] = t;
    } else if (f.kind === 'select') out[f.id] = typeof f.value === 'number' ? Number(e.value) : e.value;
    else out[f.id] = e.value.trim() === '' ? NaN : Number(e.value);
  }
  return out;
}

/** Sets the given values (others untouched). Range values snap as the browser snaps them. */
export function writeValues(groups: readonly Group[], v: Values): void {
  for (const f of groupFields(groups)) {
    if (!(f.id in v)) continue;
    const x = v[f.id] as Value;
    if (f.kind === 'seg') {
      const r = document.getElementById(`${f.id}-${String(x)}`) as HTMLInputElement | null;
      if (r) r.checked = true;
      continue;
    }
    const e = input(f.id);
    if (!e) continue;
    if (f.kind === 'check') (e as HTMLInputElement).checked = Boolean(x);
    else e.value = typeof x === 'number' && Number.isNaN(x) ? '' : String(x);
  }
}

/** Refreshes every range output, block visibility and group summary from the current values. */
export function refreshOutputs(groups: readonly Group[], v: Values): void {
  for (const b of groups.flatMap((g) => blocksOf(g.items))) {
    const e = document.getElementById(`blk-${b.id}`);
    if (e) e.hidden = !b.when(v);
  }
  for (const f of groupFields(groups)) {
    if (f.kind !== 'range') continue;
    const o = document.getElementById(`${f.id}-o`);
    if (o) o.textContent = f.out(Number(v[f.id]));
  }
  for (const g of groups) {
    const sv = document.getElementById(`grp-${g.id}-sv`);
    if (sv && g.summary) sv.textContent = g.summary(v);
  }
}
