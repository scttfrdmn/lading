// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** Line-item refactor (#11, SPEC §8): Σ line items = every displayed total, for every golden input. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { APPROACHES, lineItems, simLab, type Component, type LabParams } from '../src/index.ts';
import { referenceRates } from './rates.ts';

const load = <T>(f: string): T => JSON.parse(readFileSync(new URL(`../../../fixtures/golden/${f}`, import.meta.url), 'utf8')) as T;
const rates = referenceRates;
const cases = load<{ cases: { id: string; p: LabParams }[] }>('lab.json').cases.map((c) => ({ ...c, p: { ...c.p, expiredShare: 1 } }));

const close = (a: number, b: number) => a === b || Math.abs(a - b) <= 1e-12 * Math.max(Math.abs(a), Math.abs(b));
const COMPONENTS: Component[] = ['storage', 'monitoring', 'reread', 'put'];

describe('Σ line items = every total', () => {
  it.each(cases.map((c) => [c.id, c.p] as const))('%s', (_id, p) => {
    for (const params of [p, { ...p, reread: 12 }]) {
      const r = simLab(params, rates);
      const items = lineItems(r);
      for (const a of APPROACHES) {
        const lines = r.lines.filter((s) => s.approach === a);
        const sum = (f: (i: number) => number) => {
          let t = 0;
          for (let i = 0; i < r.M; i++) t += f(i);
          return t;
        };
        // monthly series, components, total and tail
        for (let i = 0; i < r.M; i++) {
          expect(close(lines.reduce((t, s) => t + (s.cost[i] as number), 0), r[a].monthly[i] as number)).toBe(true);
        }
        for (const c of COMPONENTS) {
          const want = lines.filter((s) => s.component === c).reduce((t, s) => t + sum((i) => s.cost[i] as number), 0);
          expect(close(want, r[a][c])).toBe(true);
        }
        expect(close(lines.reduce((t, s) => t + sum((i) => s.cost[i] as number), 0), r[a].total)).toBe(true);
        expect(close(lines.reduce((t, s) => t + sum((i) => (i + 1 > r.N ? (s.cost[i] as number) : 0)), 0), r[a].tail)).toBe(true);
        // the row form carries the same money
        expect(close(items.filter((x) => x.approach === a).reduce((t, x) => t + x.cost, 0), r[a].total)).toBe(true);
      }
    }
  });
});

describe('line series', () => {
  const r = simLab(cases[1]?.p as LabParams, rates);

  it('have unique ids prefixed by their approach', () => {
    const ids = r.lines.map((s) => s.line);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of r.lines) expect(s.line.startsWith(`${s.approach}.`)).toBe(true);
  });

  it('cost = quantity × rate × discount in every month', () => {
    for (const s of r.lines) s.quantity.forEach((q, i) => expect(s.cost[i]).toBe(q * s.rate * s.discount));
  });

  it('apply the EDP/PPA factor to S3 lines and not to the campus rate', () => {
    const p = { ...(cases[1]?.p as LabParams), edp: 0.1, ppa: 0.2 };
    const d = simLab(p, rates);
    for (const s of d.lines) expect(s.discount).toBeCloseTo(s.approach === 'campus' ? 1 : 0.9 * 0.8, 15);
  });

  it('emit LineItem rows with month 1..M and no zero-quantity rows', () => {
    const items = lineItems(r);
    expect(items.every((x) => x.month >= 1 && x.month <= r.M && x.quantity !== 0)).toBe(true);
    expect(items.some((x) => x.line === 'cs.gir.storage')).toBe(true);
  });
});
