// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Deep Archive's per-object overhead (#93): 32 KB at the Deep Archive rate and 8 KB at
 * the S3 Standard rate for every object there, as AWS bills it and calculator.aws prices it.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { APPROACHES, OVERHEAD_DA_GB, OVERHEAD_STD_GB, simLab, type LabParams, type LabResult } from '../src/index.ts';
import { referenceRates as rates } from './rates.ts';

const lab = JSON.parse(readFileSync(new URL('../../../fixtures/golden/lab.json', import.meta.url), 'utf8')) as { cases: { p: LabParams }[] };
const base: LabParams = { ...(lab.cases[1]?.p as LabParams), expiredShare: 1, replica: true, daYears: 2, objKB: 1024 };
const series = (r: LabResult, id: string) => {
  const s = r.lines.find((l) => l.line === id);
  if (!s) throw new Error(`no line ${id}`);
  return s;
};
const total = (q: number[]) => q.reduce((t, x) => t + x, 0);
const OVERHEAD = /\.overhead(\.std)?$/;

describe('Deep Archive per-object overhead', () => {
  it('is 32 KB + 8 KB = 40 KB an object', () => {
    expect((OVERHEAD_DA_GB + OVERHEAD_STD_GB) * 1048576).toBe(40);
  });

  it('charges every object in a loose-file second copy: 32 KB and 8 KB per file', () => {
    const r = simLab(base, rates);
    for (const a of ['std', 'it'] as const) {
      const rep = series(r, `${a}.replica.storage`).quantity;
      const da = series(r, `${a}.replica.overhead`);
      const std = series(r, `${a}.replica.overhead.std`);
      expect(da.rate).toBe(rates.replicaDa);
      expect(std.rate).toBe(rates.replicaStd);
      rep.forEach((gb, i) => {
        expect(da.quantity[i]).toBeCloseTo((gb * 32) / base.objKB, 12);
        expect(std.quantity[i]).toBeCloseTo((gb * 8) / base.objKB, 12);
      });
    }
  });

  it('charges every chunk the archive path holds in Deep Archive, here and in the second copy', () => {
    const r = simLab(base, rates);
    const perGB = 1024 / rates.chunkMB;
    for (const [store, line, daRate, stdRate] of [
      ['cs.da.storage', 'cs.da', rates.da, rates.std],
      ['cs.replica.storage', 'cs.replica', rates.replicaDa, rates.replicaStd],
    ] as const) {
      const gb = series(r, store).quantity;
      expect(total(gb)).toBeGreaterThan(0);
      expect(series(r, `${line}.overhead`).rate).toBe(daRate);
      expect(series(r, `${line}.overhead.std`).rate).toBe(stdRate);
      gb.forEach((g, i) => {
        expect(series(r, `${line}.overhead`).quantity[i]).toBeCloseTo(g * perGB * OVERHEAD_DA_GB, 12);
        expect(series(r, `${line}.overhead.std`).quantity[i]).toBeCloseTo(g * perGB * OVERHEAD_STD_GB, 12);
      });
    }
  });

  it('adds exactly its own lines to each total, and nothing to naive or campus', () => {
    const on = simLab(base, rates);
    const off = simLab(base, rates, { daOverhead: false });
    for (const a of APPROACHES) {
      const added = on.lines.filter((l) => l.approach === a && OVERHEAD.test(l.line)).reduce((t, l) => t + total(l.cost), 0);
      expect(on[a].total - off[a].total).toBeCloseTo(added, 6);
      if (a === 'naive' || a === 'campus') expect(added).toBe(0);
      else expect(added).toBeGreaterThan(0);
    }
    for (const l of off.lines) if (OVERHEAD.test(l.line)) expect(total(l.quantity)).toBe(0);
  });

  it('is off without a second copy except on the archive path’s own Deep Archive', () => {
    const r = simLab({ ...base, replica: false }, rates);
    for (const l of r.lines) if (OVERHEAD.test(l.line)) expect(total(l.quantity) > 0).toBe(l.line.startsWith('cs.da.'));
    const never = simLab({ ...base, replica: false, daYears: 0, cold: 0 }, rates);
    for (const l of never.lines) if (OVERHEAD.test(l.line)) expect(total(l.quantity)).toBe(0);
  });

  it('at 64 KB files adds half the second copy’s bytes again at Deep Archive, and an eighth at Standard', () => {
    const p = { ...base, objKB: 64 };
    const r = simLab(p, rates);
    // Files under 128 KB keep Intelligent-Tiering at Standard rates; its panel carries the overhead too.
    const off = simLab(p, rates, { daOverhead: false });
    for (const a of ['std', 'it'] as const) {
      const rep = total(series(r, `${a}.replica.storage`).cost);
      const ov = total(series(r, `${a}.replica.overhead`).cost) + total(series(r, `${a}.replica.overhead.std`).cost);
      expect(ov / rep).toBeCloseTo(0.5 + (0.125 * rates.replicaStd) / rates.replicaDa, 9);
      expect(r[a].total - off[a].total).toBeCloseTo(ov, 6);
    }
    const panel = (x: LabResult) => x.itCost.reduce((t, m) => t + m.reduce((s, v) => s + v, 0), 0);
    expect(panel(r) - panel(off)).toBeGreaterThan(0);
  });
});
