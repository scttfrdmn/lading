// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OUT, fixtureText, makeBills } from './make-bills.ts';

describe('the synthetic billing fixtures (#51)', () => {
  const made = makeBills();

  it('are what the model makes from the inputs: regenerated, never edited', () => {
    for (const [name, bytes] of made) expect(fixtureText(name, readFileSync(join(OUT, name))), name).toBe(fixtureText(name, bytes));
    expect(readdirSync(OUT).sort()).toEqual([...made.keys()].sort());
  });

  it('hold no run of 12 digits, so nothing in them can read as an account ID', () => {
    // The text inside, and the bytes as they sit in the repo (which check:repo reads).
    for (const [name, bytes] of made) for (const t of [fixtureText(name, bytes), Buffer.from(bytes).toString('latin1')]) expect(t, name).not.toMatch(/(?<![\d.])\d{12}(?!\d)/);
  });
});
