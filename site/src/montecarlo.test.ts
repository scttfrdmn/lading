// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
import { describe, expect, it } from 'vitest';
import { poolSize } from './montecarlo.ts';

describe('worker pool size (#20)', () => {
  it('leaves one core for the page, keeps at least one worker and at most eight', () => {
    expect([1, 2, 4, 8, 14, 64].map((c) => poolSize(c))).toEqual([1, 1, 3, 7, 8, 8]);
  });
});
