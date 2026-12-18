// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** The calculator reconciliation's plan and its record (#46); calculator.aws is not visited here. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { PresetIndex } from '@lading/model';
import { calcIds, off, type Results } from './reconcile.ts';

const read = <T>(f: string): T => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')) as T;
const index = read<PresetIndex>('presets/index.json');

describe('reconcile', () => {
  it('plans every preset × approach × shape × case', () => {
    const c = calcIds(index.order);
    expect(c).toHaveLength(index.order.length * 3 * 2 * 2);
    expect(new Set(c.map((x) => x.id)).size).toBe(c.length);
    expect(c[0]).toEqual({ id: `${index.order[0]}:std:run-rate:base`, preset: index.order[0], approach: 'std', shape: 'run-rate', case: 'base' });
  });

  it('measures the difference as a share of the expected figure', () => {
    expect(off(101, 100)).toBeCloseTo(0.01, 12);
    expect(off(0, 0)).toBe(0);
  });
});

describe('results/2026-12-17-reconciliation-calc.json', () => {
  const r = read<Results>('results/2026-12-17-reconciliation-calc.json');
  const planned = new Set(calcIds(index.order).map((x) => x.id));

  it('records planned runs, each once, with its summary', () => {
    expect(r.kind).toBe('calc');
    expect(r.runs.every((x) => planned.has(x.id))).toBe(true);
    expect(new Set(r.runs.map((x) => x.id)).size).toBe(r.runs.length);
    expect(r.summary).toEqual({ runs: r.runs.length, pass: r.runs.filter((x) => x.pass).length });
  });

  it('passes each run only within 1% of the expected figure, and its causes add up from the explorer’s figure', () => {
    for (const x of r.runs) {
      expect(x.pass, x.id).toBe(Math.abs(off(x.readBack.monthly, x.expected.monthly)) <= r.tolerance);
      const sum = Object.values(x.differences).reduce((t, d) => t + d, 0);
      expect(Math.abs(x.model.monthly + sum - x.expected.monthly), x.id).toBeLessThan(0.01);
    }
  });
});
