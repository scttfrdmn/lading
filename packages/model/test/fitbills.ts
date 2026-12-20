// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** Bills the model makes from known inputs, and the recovery tolerances stated on gate #49 (#52). */
import { readFileSync, readdirSync } from 'node:fs';
import { expect } from 'vitest';
import { simLab, syntheticBill, type Approach, type FitResult, type LabParams, type Preset } from '../src/index.ts';
import { referenceRateFile as file, referenceRates as rates } from './rates.ts';

const dir = new URL('../../../presets/', import.meta.url);
export const presets = readdirSync(dir)
  .filter((f) => /^[a-z]+\.json$/.test(f) && !['index.json', 'examples.json'].includes(f))
  .map((f) => JSON.parse(readFileSync(new URL(f, dir), 'utf8')) as Preset);
export const APPROACHES: Approach[] = ['std', 'it', 'cs'];

/** A bill from these inputs, from the lab's month `start`, for `months` months. */
export function bill(truth: LabParams, a: Approach, start: number, months: number, noise?: () => number) {
  const all = syntheticBill(simLab(truth, rates), a, rates, file, '2025-01', start - 1 + months);
  const keep = new Set([...new Set(all.map((r) => r.month))].sort().slice(start - 1));
  return all
    .filter((r) => keep.has(r.month))
    .map((r) => {
      const e = noise ? 1 + noise() : 1;
      return { ...r, quantity: r.quantity * e, cost: r.cost * e, charge: 'usage' };
    });
}
/** A base preset deliberately far from the truth. */
export const wrong = (truth: LabParams): LabParams => ({ ...truth, backlog: 1, tbYr: 1, growth: 0, cold: 0.5, reread: 0.05, objKB: 1024, daYears: 3 });
export const value = (f: FitResult, k: string) => f.fitted.find((x) => x.key === k)?.value;

/** The recovery tolerances stated on gate #49, for bills without noise. */
export function expectRecovered(f: FitResult, truth: LabParams, a: Approach, start: number, label: string) {
  expect(f.approach, label).toBe(a);
  expect(f.start, label).toBe(start);
  expect(f.params.replica, label).toBe(truth.replica);
  const near = (k: 'backlog' | 'tbYr', rel: number) => {
    const v = value(f, k);
    if (v !== undefined) expect(Math.abs(v - truth[k]), `${label} ${k}`).toBeLessThanOrEqual(rel * Math.max(truth[k], 1));
  };
  near('backlog', 0.02);
  near('tbYr', 0.02);
  if (value(f, 'growth') !== undefined) expect(Math.abs((value(f, 'growth') as number) - truth.growth), `${label} growth`).toBeLessThanOrEqual(0.01);
  if (value(f, 'cold') !== undefined) expect(Math.abs((value(f, 'cold') as number) - truth.cold), `${label} cold`).toBeLessThanOrEqual(0.02);
  // Re-reads and a working set both show as re-warmed bytes: where the bill cannot tell
  // them apart, one stays at the base and the other takes up its share, so each is
  // checked only where the other is right.
  const right = (k: 'reread' | 'ws') => Math.abs(f.params[k] - truth[k]) <= Math.max(0.005, 0.2 * truth[k]);
  if (value(f, 'reread') !== undefined && right('ws')) expect(right('reread'), `${label} reread ${f.params.reread}`).toBe(true);
  if (value(f, 'ws') !== undefined && right('reread')) expect(right('ws'), `${label} ws ${f.params.ws}`).toBe(true);
  if (value(f, 'derived') !== undefined) expect(Math.abs((value(f, 'derived') as number) - truth.derived), `${label} derived`).toBeLessThanOrEqual(0.02);
  if (value(f, 'objKB') !== undefined) expect(value(f, 'objKB'), `${label} objKB`).toBe(truth.objKB);
  if (value(f, 'daYears') !== undefined) expect(value(f, 'daYears'), `${label} daYears`).toBe(truth.daYears);
  expect(f.worst, `${label} replay`).toBeLessThanOrEqual(0.01);
}

export const preset = (id: string) => presets.find((p) => p.id === id) as Preset;
