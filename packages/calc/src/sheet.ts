// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * The manual entry sheet (SPEC §6.4, #44): for anyone who cannot run lading-calc, each
 * service's values in the order the calculator.aws S3 form asks for them, under the
 * labels a person sees there. The labels, order, feature switches and Regions come from
 * the form map that lading-calc fills from and that the nightly smoke run checks against
 * the live form, so the sheet carries the date they were read.
 */
import type { CalcEstimate, FieldValue, ServiceKey } from './estimate.ts';
import { FORM_MAP, SECTIONS, field, section, type FormMap, type Section, type SectionId } from './form-map.ts';

export type SheetRow = {
  /** The section's heading on the form. */
  heading: string;
  /** The label as the form shows it. */
  label: string;
  value: string;
  /** Type it in a box, or pick it from a dropdown. */
  how: 'type' | 'pick';
};
export type SheetService = {
  key: ServiceKey;
  /** The Region as the form names it; the form opens on `defaultRegion`. */
  region: string;
  description: string;
  switchOn: string[];
  /** Features on by default that this service leaves off. */
  switchOff: string[];
  rows: SheetRow[];
  /** What the calculator should show for it, monthly. */
  expected: number;
};
export type SheetGroup = { name: string | null; services: SheetService[]; expected: number };
export type EntrySheet = {
  name: string;
  /** When the form map's field names and order were read from calculator.aws. */
  observed: string;
  site: string;
  defaultRegion: string;
  groups: SheetGroup[];
  expected: { monthly: number; twelveMonths: number };
};

const HEADING: Record<SectionId, string> = Object.fromEntries(SECTIONS.map((s) => [s.id, s.heading])) as Record<SectionId, string>;

/**
 * A control's label as a person sees it. The accessible names in the form map add the
 * box's placeholder ("… Value", "… Enter amount of requests") or put "Unit" around a unit
 * dropdown; the transfer amounts repeat one name and are told apart by the row above.
 */
export function fieldLabel(v: Pick<FieldValue, 'field' | 'nth'>, s: Section): string {
  const n = v.field;
  let m: RegExpExecArray | null;
  if (n === 'Enter Amount Enter amount') {
    const i = s.fields.findIndex((f) => f.name === n && (f.nth ?? 0) === (v.nth ?? 0));
    const row = /^(Inbound|Outbound) Data Transfer/.exec(s.fields[i - 1]?.name ?? '');
    return row ? `${row[0]}: amount` : 'Amount';
  }
  if ((m = /^(Inbound|Outbound) Data Transfer (.+)$/.exec(n))) return `${m[1]} Data Transfer: ${(m[2] as string).replace(/^Data amount$/, 'unit')}`;
  if ((m = /^Unit (.+)$/.exec(n)) || (m = /^(.+) Unit$/.exec(n))) return `${m[1]}: unit`;
  if ((m = /^(.+) Value$/.exec(n)) || (m = /^(.+) Enter amount of requests$/.exec(n))) return m[1] as string;
  return n;
}

/** The sheet for an estimate: per group, per service, the switches, then every value in form order. */
export function entrySheet(e: CalcEstimate, map: FormMap = FORM_MAP): EntrySheet {
  const forms = map.forms;
  const onByDefault = forms.s3.features.filter((f) => f.on).map((f) => f.name);
  return {
    name: e.name,
    observed: forms.observed,
    site: forms.site,
    defaultRegion: forms.start.defaultRegion,
    expected: e.expected,
    groups: e.groups.map((g) => ({
      name: g.name,
      expected: g.expected,
      services: g.services.map((s) => ({
        key: s.key,
        region: forms.start.regions[s.region] ?? s.region,
        description: s.description,
        switchOn: s.features,
        switchOff: onByDefault.filter((f) => !s.features.includes(f)),
        expected: s.expected,
        rows: s.values.map((v) => {
          const sec = section(map, v.section);
          const f = field(sec, v.field, v.nth);
          if (!f) throw new Error(`the form map has no ${v.section} › ${v.field}`);
          return { heading: HEADING[v.section], label: fieldLabel(v, sec), value: v.value, how: f.role === 'button' ? 'pick' : 'type' };
        }),
      })),
    })),
  };
}
