// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * The calculator.aws form map (#37). It holds what the S3 forms ask for, in order, and
 * the summary page around them. The automation (#38), the manual entry sheet (#44) and
 * the nightly smoke run (#41) all read it.
 *
 * `forms` is written by tools/calc-aws/map-forms.ts from the live site; nothing in it is
 * typed by hand. `services`, `lines`, `summary` and `measured` are written by hand from
 * browser sessions on the date in `measuredOn`; the measured behaviours are on #37 with
 * their evidence. test/form-map.test.ts checks the hand-written parts against `forms` and
 * the model.
 */
import FORM_MAP_JSON from './form-map.json' with { type: 'json' };

export const FORM_MAP_FORMAT = 'lading-calc-form-map';

/** The sections lading fills: id, the feature switch that shows it, and its heading. */
export const SECTIONS = [
  { id: 'standard', feature: 'S3 Standard', heading: 'S3 Standard' },
  { id: 'intelligentTiering', feature: 'S3 Intelligent - Tiering', heading: 'S3 Intelligent - Tiering (S3 INT)' },
  { id: 'glacierInstant', feature: 'S3 Glacier Instant Retrieval', heading: 'S3 Glacier Instant Retrieval' },
  { id: 'deepArchive', feature: 'S3 Glacier Deep Archive', heading: 'S3 Glacier Deep Archive' },
  { id: 'dataTransfer', feature: 'Data Transfer', heading: 'Data Transfer' },
] as const;
export type SectionId = (typeof SECTIONS)[number]['id'];

export type Role = 'spinbutton' | 'textbox' | 'button';

/**
 * One control, as the accessibility tree names it. A dropdown's accessible name ends with
 * its current value; `name` drops that tail, so it is the prefix to match on, and `value`
 * is the default. `nth` tells apart controls whose names repeat within a section.
 */
export type Field = { role: Role; name: string; nth?: number; value?: string; options?: string[] };
/** A storage class or feature switch at the top of the S3 form. */
export type Feature = { name: string; on: boolean; locked: boolean };
/** A feature's section: the group its fields sit in, and its "Show calculations" group. */
export type Section = { id: string; feature: string; group: string; calc: string; fields: Field[] };

export type Forms = {
  observed: string;
  site: string;
  start: { url: string; defaultRegion: string; regions: Record<string, string> };
  s3: { search: string; configure: string; url: string; description: Field; features: Feature[]; sections: Section[]; footer: string[] };
};

/** One service entry in an estimate: a form in a Region with some features switched on. */
export type ServiceSpec = {
  form: 's3';
  region: string;
  features: string[];
  /**
   * Settings that are not a line's quantity: object sizes, tier shares, destinations and
   * units. A dropdown's `value` is one of its options (or the start of one); a box's is a
   * literal or the name of the model quantity that goes in it.
   */
  settings: { section: string; field: string; nth?: number; value: string; note?: string }[];
  note: string;
};

/** Where a model line goes in the calculator, or why it does not. */
export type Target = { service: string; section: string; field: string; nth?: number; unit?: string };
export type LineEntry =
  | (Target & { how: string; alt?: Target & { when: string } })
  | { entered: false; reason: string };

export type Measured = { id: string; finding: string; evidence: string; effect: string; issue?: number };

export type FormMap = {
  format: typeof FORM_MAP_FORMAT;
  version: 1;
  forms: Forms;
  measuredOn: string;
  services: Record<string, ServiceSpec>;
  /** Keyed by model line name; a key ending `.t*` covers that line's volume tiers. */
  lines: Record<string, LineEntry>;
  summary: Record<string, unknown>;
  measured: Measured[];
};

/** Checks a parsed form map's format. */
export function asFormMap(json: unknown): FormMap {
  const map = json as FormMap;
  if (map?.format !== FORM_MAP_FORMAT || map.version !== 1) throw new Error(`not a ${FORM_MAP_FORMAT} version 1 file`);
  return map;
}

/** The form map in this package, embedded at build time. */
export const FORM_MAP: FormMap = asFormMap(FORM_MAP_JSON);

/** The map entry for a model line: its own key, or its `.t*` tier key. */
export function lineEntry(map: Pick<FormMap, 'lines'>, line: string): LineEntry | undefined {
  return map.lines[line] ?? map.lines[line.replace(/\.t\d+$/, '.t*')];
}

export function section(map: Pick<FormMap, 'forms'>, id: string): Section {
  const s = map.forms.s3.sections.find((x) => x.id === id);
  if (!s) throw new Error(`no section ${id} in the form map`);
  return s;
}

export function field(s: Section, name: string, nth = 0): Field | undefined {
  return s.fields.find((f) => f.name === name && (f.nth ?? 0) === nth);
}

/** One YAML scalar from an aria snapshot line: single-quoted lines double their quotes. */
function unquoteLine(line: string): string {
  const body = line.replace(/^\s*-\s/, '');
  return body.startsWith("'") && body.endsWith("'") ? body.slice(1, -1).replace(/''/g, "'") : body;
}

const CONTROL = /^(spinbutton|textbox|button) "((?:[^"\\]|\\.)*)"(?: \[[^\]]*\])*(?::\s?(.*))?$/;

/**
 * The fields of one section from its Playwright aria snapshot, in page order. Buttons are
 * kept only when they are dropdowns, i.e. when their name ends with the value they show
 * (Info, Add and Show calculations buttons are not fields).
 */
export function parseFields(snapshot: string): Field[] {
  const out: Field[] = [];
  const seen = new Map<string, number>();
  for (const raw of snapshot.split('\n')) {
    if (!/^\s*- /.test(raw)) continue;
    const m = CONTROL.exec(unquoteLine(raw));
    if (!m) continue;
    const role = m[1] as Role;
    const name = (m[2] as string).replace(/\\(.)/g, '$1');
    let tail = (m[3] ?? '').trim();
    if (tail.startsWith('"') && tail.endsWith('"')) tail = tail.slice(1, -1).replace(/\\(.)/g, '$1');
    let f: Field;
    if (role === 'button') {
      if (!tail || tail === 'Info' || !name.endsWith(` ${tail}`)) continue;
      f = { role, name: name.slice(0, -(tail.length + 1)), value: tail };
    } else {
      f = { role, name };
      if (tail) f.value = tail;
    }
    const key = `${f.role} ${f.name}`;
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    if (n > 0) f.nth = n;
    out.push(f);
  }
  return out;
}

/**
 * Dropdown options as read. The selected option's text carries its label twice on two
 * lines, so each option is its first line; repeats are dropped.
 */
export function cleanOptions(texts: string[]): string[] {
  const out: string[] = [];
  for (const t of texts.map((s) => (s.split('\n')[0] ?? '').trim()).filter(Boolean)) if (!out.includes(t)) out.push(t);
  return out;
}

/** Differences between two `forms` records, one line each; empty when they agree. */
export function diffForms(want: Forms, got: Forms): string[] {
  const d: string[] = [];
  const cmp = (path: string, a: unknown, b: unknown) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) d.push(`${path}: map ${JSON.stringify(a)}, site ${JSON.stringify(b)}`);
  };
  cmp('start', want.start, got.start);
  for (const k of ['search', 'configure', 'url', 'description', 'footer'] as const) cmp(`s3.${k}`, want.s3[k], got.s3[k]);
  cmp('s3.features', want.s3.features, got.s3.features);
  const ids = [...new Set([...want.s3.sections.map((s) => s.id), ...got.s3.sections.map((s) => s.id)])];
  for (const id of ids) {
    const a = want.s3.sections.find((s) => s.id === id);
    const b = got.s3.sections.find((s) => s.id === id);
    if (!a || !b) {
      d.push(`section ${id}: ${a ? 'missing on the site' : 'not in the map'}`);
      continue;
    }
    for (const k of ['feature', 'group', 'calc'] as const) cmp(`${id}.${k}`, a[k], b[k]);
    const n = Math.max(a.fields.length, b.fields.length);
    for (let i = 0; i < n; i++) cmp(`${id}.fields[${i}]`, a.fields[i], b.fields[i]);
  }
  return d;
}
