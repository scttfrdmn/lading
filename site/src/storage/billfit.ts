// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * A fit to a bill (#52) as the rest of the page keeps it (#120): the bill's first and
 * last month and how many it had, and for each input the bill determined that the bands
 * draw on, its fitted value and its 90% range. Nothing else from the bill: no line, no
 * cost, no file name, no identifier. This is what the URL, the settings file and a saved
 * "Bill N" scenario carry, and what the storage section's bands use in place of the
 * default range rules, for each input still at its fitted value.
 */
import { DA_YEARS_OPTIONS, FILE_SIZE_STEPS_KB, UNCERTAIN_LAB, toModelUnits, type FitResult, type LabPageValues, type PageKey, type RangeOverrides, type UncertainLabKey } from '@lading/model';
import { groupFields } from '../shell/fields.ts';
import { LAB_GROUPS } from './fields.ts';

export type FitRange = { lax: number; base: number; conservative: number };
export type BillFit = {
  /** The bill's first and last month, YYYY-MM, and how many months the fit used. */
  from: string;
  to: string;
  months: number;
  /** Page units. Lax is the cheaper end, as everywhere on the page. */
  ranges: Partial<Record<UncertainLabKey, FitRange>>;
};

export const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });

/** What the bands and the math say a fitted range came from. */
export function billFitSource(f: BillFit): string {
  const span = f.from === f.to ? monthName(f.from) : `${monthName(f.from)} to ${monthName(f.to)}`;
  return `measured: 90% range of the fit to an S3 bill, ${span} (${f.months} month${f.months === 1 ? '' : 's'})`;
}

const isPct = (k: string) => toModelUnits(k as PageKey, 100) === 1;
const tidy = (x: number) => Number(x.toFixed(6));

/** A fit as the page keeps it: page units, and each range widened if need be to hold the value the page uses. */
export function billFitOf(fit: FitResult): BillFit {
  const ranges: BillFit['ranges'] = {};
  for (const x of fit.fitted) {
    if (!(UNCERTAIN_LAB as readonly string[]).includes(x.key)) continue;
    const k = x.key as UncertainLabKey;
    const page = (v: number) => tidy(isPct(k) ? v * 100 : v);
    const base = page(x.value);
    let lax = page(x.lax),
      conservative = page(x.conservative);
    // The page's value is snapped to its steps; the range is the fit's, around the unsnapped one.
    if (lax <= conservative) {
      lax = Math.min(lax, base);
      conservative = Math.max(conservative, base);
    } else {
      lax = Math.max(lax, base);
      conservative = Math.min(conservative, base);
    }
    ranges[k] = { lax, base, conservative };
  }
  return { from: fit.months[0] as string, to: fit.months[fit.months.length - 1] as string, months: fit.months.length, ranges };
}

/** Range overrides for the inputs still at their fitted value, with the fit as their source. */
export function billFitOverrides(f: BillFit | null | undefined, lab: LabPageValues): RangeOverrides {
  const out: RangeOverrides = {};
  if (!f) return out;
  const source = billFitSource(f);
  for (const [k, r] of Object.entries(f.ranges) as [UncertainLabKey, FitRange][]) if (lab[k] === r.base) out[k] = { lax: r.lax, conservative: r.conservative, source };
  return out;
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const FIELDS = groupFields(LAB_GROUPS);
/** Whether a page value is one the storage rail can hold for this input. */
function accepts(k: UncertainLabKey, v: unknown): v is number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return false;
  if (k === 'objKB') return (FILE_SIZE_STEPS_KB as readonly number[]).includes(v);
  if (k === 'daYears') return (DA_YEARS_OPTIONS as readonly number[]).includes(v);
  const f = FIELDS.find((x) => x.id === k);
  return f?.kind === 'range' && v >= f.min && v <= f.max;
}

/** A fit read back from the URL or a settings file, or null: only well-formed months and accepted values are kept. */
export function billFitFrom(raw: unknown): BillFit | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const { from, to, months, ranges } = raw as Record<string, unknown>;
  if (typeof from !== 'string' || typeof to !== 'string' || !MONTH.test(from) || !MONTH.test(to) || from > to) return null;
  if (typeof months !== 'number' || !Number.isInteger(months) || months < 1 || months > 600) return null;
  if (typeof ranges !== 'object' || ranges === null || Array.isArray(ranges)) return null;
  const out: BillFit['ranges'] = {};
  for (const [k, r] of Object.entries(ranges as Record<string, unknown>)) {
    if (!(UNCERTAIN_LAB as readonly string[]).includes(k) || typeof r !== 'object' || r === null) continue;
    const key = k as UncertainLabKey;
    const { lax, base, conservative } = r as Record<string, unknown>;
    if (accepts(key, lax) && accepts(key, base) && accepts(key, conservative)) out[key] = { lax, base, conservative };
  }
  return Object.keys(out).length ? { from, to, months, ranges: out } : null;
}
