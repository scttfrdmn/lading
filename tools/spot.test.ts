// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** rates/spot.json (#25): dated, newest first, one price (or null) per recompute instance type. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Resource, SpotFile } from '../packages/model/src/index.ts';
import { EC2_RESOURCES, REGION } from './price-list.ts';

const ROOT = new URL('..', import.meta.url).pathname;
const read = <T>(f: string) => JSON.parse(readFileSync(ROOT + f, 'utf8')) as T;
const spot = read<SpotFile>('rates/spot.json');

describe('rates/spot.json', () => {
  it('is for the model Region, dated and newest first', () => {
    expect(spot.region).toBe(REGION);
    expect(spot.snapshots.length).toBeGreaterThan(0);
    const dates = spot.snapshots.map((s) => s.asOf);
    for (const d of dates) expect(new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10)).toBe(d);
    expect([...dates].sort().reverse()).toEqual(dates);
    expect(new Set(dates).size).toBe(dates.length);
  });
  it.each(spot.snapshots.map((s) => [s.asOf, s] as const))('%s names a source and prices every instance type', (_d, s) => {
    expect(s.source.length).toBeGreaterThan(20);
    expect(Object.keys(s.prices).sort()).toEqual(EC2_RESOURCES.map((r) => r.instanceType).sort());
    for (const [t, p] of Object.entries(s.prices)) if (p !== null) expect(p, t).toBeGreaterThan(0);
  });
  it('holds the reference artifact’s Spot prices in its 2026-10-12 snapshot', () => {
    const snap = spot.snapshots.find((s) => s.asOf === '2026-10-12');
    const res = read<{ RES: Resource[] }>('fixtures/golden/tables.json').RES;
    const ec2 = read<{ ec2: { id: string; instanceType: string; count: number }[] }>('rates/reference/us-east-1.json').ec2;
    for (const r of res) {
      const e = ec2.find((x) => x.id === r.id);
      if (!e || !snap) throw new Error(`no ${r.id}`);
      const price = snap.prices[e.instanceType];
      expect(price === null ? null : (price as number) / e.count, r.id).toBe(r.spot);
    }
  });
});
