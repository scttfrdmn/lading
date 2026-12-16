// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * The uncertain inputs as the rail names them, and their values as it shows them, for
 * the tornado's rows and the ranges in "show the math".
 */
import type { OnPremKey, UncertainInput } from '@lading/model';
import { groupFields } from '../shell/fields.ts';
import { mos, num, tb, yrs } from '../shell/format.ts';
import { FILE_SIZES, LAB_GROUPS, opId } from './fields.ts';

const fileLabel = (v: number) => {
  const l = FILE_SIZES.find(([k]) => k === v)?.[1] ?? num(v) + ' KB';
  const cut = l.indexOf(' (');
  return cut < 0 ? l : l.slice(0, cut);
};

const INPUT: Record<UncertainInput, [string, (v: number) => string]> = {
  backlog: ['Existing data migrated', (v) => tb(v)],
  tbYr: ['New data per year', (v) => tb(v) + ' a year'],
  growth: ['Growth in new data', (v) => num(v) + '% a year'],
  cold: ['Share untouched 6+ months', (v) => num(v) + '%'],
  reread: ['Older data restored per year', (v) => num(v, v < 10 && v % 1 ? 1 : 0) + '%'],
  wsReads: ['Full reads of the working set', (v) => num(v, v % 1 ? 1 : 0) + '× a year'],
  ratio: ['CargoShip compression', (v) => v.toFixed(2) + ' : 1'],
  expiredShare: ['Derived data deleted at expiry', (v) => num(v) + '%'],
  expire: ['Expiry age of derived data', (v) => mos(Math.round(v))],
  dup: ['Duplicates and old versions', (v) => num(v) + '%'],
  objKB: ['Typical file size', fileLabel],
  daYears: ['Deep Archive after', (v) => (v === 0 ? 'never' : yrs(v))],
  priceChange: ['S3 price change', (v) => (v > 0 ? '+' : '') + num(v) + '% a year'],
};

export const inputName = (k: UncertainInput): string => INPUT[k][0];
export const inputAt = (k: UncertainInput, v: number): string => INPUT[k][1](v);

/** An on-prem input's rail label, without its unit in brackets, and its value. */
export function onPremName(k: OnPremKey): string {
  const f = groupFields(LAB_GROUPS).find((x) => x.id === opId(k));
  return (f?.label ?? k).replace(/ \([^)]*\)$/, '');
}
export function onPremAt(k: OnPremKey, v: number): string {
  if (k === 'secondCopy') return v >= 0.5 ? 'yes' : 'no';
  if (k === 'usable' || k === 'headroom' || k === 'supportPct') return num(v, v % 1 ? 1 : 0) + '%';
  if (k === 'refreshYears') return yrs(v);
  if (k === 'fteShare') return num(v, 2);
  return '$' + num(v, v % 1 ? 2 : 0);
}
