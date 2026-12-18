// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** The reconciliation runner's plan and parsing (#46); the runs themselves are not made here. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { PresetIndex } from '@lading/model';
import { bcmIds, calcIds, off, parseScript } from './reconcile.ts';

const index = JSON.parse(readFileSync(new URL('../presets/index.json', import.meta.url), 'utf8')) as PresetIndex;

describe('reconcile', () => {
  it('plans every preset × approach × shape × case for the calculator, and every preset × approach in-console', () => {
    const c = calcIds(index.order);
    expect(c).toHaveLength(index.order.length * 3 * 2 * 2);
    expect(new Set(c.map((x) => x.id)).size).toBe(c.length);
    expect(c[0]).toEqual({ id: `${index.order[0]}:std:run-rate:base`, preset: index.order[0], approach: 'std', shape: 'run-rate', case: 'base' });
    expect(bcmIds(index.order)).toHaveLength(index.order.length * 3);
  });

  it('reads the figure and status lading-estimate.sh prints', () => {
    const out = 'Created workload estimate x (BEFORE_DISCOUNTS).\n  status:   VALID, 5 lines posted, 0 rejected\n  AWS:      $1090.16 a month (totalCost)\n';
    expect(parseScript(out)).toEqual({ totalCost: 1090.16, status: 'VALID' });
    expect(() => parseScript('nothing')).toThrow();
  });

  it('measures the difference as a share of the expected figure', () => {
    expect(off(101, 100)).toBeCloseTo(0.01, 12);
    expect(off(0, 0)).toBe(0);
  });
});
