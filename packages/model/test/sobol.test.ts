// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** Scrambled Sobol' points (#14): the direction numbers, and what scrambling keeps. */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { mulberry32, SOBOL_MAX_DIMS, sobolPoints } from '../src/index.ts';

describe('Sobol direction numbers', () => {
  it('match SciPy (Joe–Kuo 6.21201) on the first 65,536 points in 14 dimensions', () => {
    // Reference: SciPy 1.18.1, qmc.Sobol(d=14, scramble=False, bits=32).random(65536), each
    // coordinate × 2^32 as an integer, rows joined by ",", sorted, joined by "\n", SHA-256.
    // Sorting makes the check independent of point order (Gray code here).
    const n = 65536,
      d = SOBOL_MAX_DIMS;
    const u = sobolPoints(n, d, () => 0, false);
    const rows: string[] = [];
    for (let i = 0; i < n; i++) {
      const r: number[] = [];
      for (let k = 0; k < d; k++) r.push(Math.round((u[i * d + k] as number) * 2 ** 32));
      rows.push(r.join(','));
    }
    rows.sort();
    expect(createHash('sha256').update(rows.join('\n')).digest('hex')).toBe('abaa4472f10f8fe8e8c263d37a8ec2e2f3ded080a10115ebdd420fa4fad0e18b');
  });

  it('stops at the dimensions it has', () => {
    expect(SOBOL_MAX_DIMS).toBe(14);
    expect(() => sobolPoints(4, SOBOL_MAX_DIMS + 1, mulberry32(1))).toThrow(RangeError);
  });
});

describe('scrambled points', () => {
  const n = 8192,
    d = 13,
    u = sobolPoints(n, d, mulberry32(42));

  it('lie in [0, 1)', () => {
    for (const x of u) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });

  it('keep one point per stratum in every dimension, for each power-of-two prefix', () => {
    for (let k = 0; k < d; k++)
      for (const m of [1, 4, 8, 13]) {
        const cells = new Int32Array(2 ** m);
        for (let i = 0; i < 2 ** m; i++) cells[Math.floor((u[i * d + k] as number) * 2 ** m)]++;
        expect(cells.every((c) => c === 1)).toBe(true);
      }
  });

  it('are reproducible from the seed and differ between seeds', () => {
    expect(sobolPoints(n, d, mulberry32(42))).toEqual(u);
    expect(sobolPoints(n, d, mulberry32(43))).not.toEqual(u);
  });
});
