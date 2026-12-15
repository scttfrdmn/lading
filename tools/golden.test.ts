// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url));
const json = <T>(f: string) => JSON.parse(read(f).toString('utf8')) as T;

type Meta = { reference: { sha256: string; bytes: number }; randomCount: number };
type Cases = { meta: { reference: string }; cases: { id: string; kind: string }[] };

describe('golden fixtures (#9)', () => {
  const sha = createHash('sha256').update(read('reference/lab-storage-cost-model.html')).digest('hex');
  const meta = json<Meta>('fixtures/golden/meta.json');

  it('were generated from the committed reference, unchanged', () => {
    expect(meta.reference.sha256).toBe(sha);
    expect(sha).toBe('04e6807365bd4aa69891d2389290fcc3df12e40a203eb110e67d598958b40c65');
    for (const f of ['lab', 'rc', 'stdcost']) expect(json<Cases>(`fixtures/golden/${f}.json`).meta.reference).toBe(sha);
  });

  it('cover every preset, every example chip and the seeded random sets', () => {
    const count = (f: string, kind: string) => json<Cases>(f).cases.filter((c) => c.kind === kind).length;
    expect(count('fixtures/golden/lab.json', 'preset')).toBe(8);
    expect(count('fixtures/golden/lab.json', 'chip')).toBe(8);
    expect(count('fixtures/golden/lab.json', 'random')).toBe(meta.randomCount);
    expect(count('fixtures/golden/rc.json', 'preset')).toBe(8);
    expect(count('fixtures/golden/rc.json', 'chip')).toBe(4);
    expect(count('fixtures/golden/rc.json', 'random')).toBe(meta.randomCount);
    expect(meta.randomCount).toBe(200);
  });
});
