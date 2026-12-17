// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Port fidelity (#10, SPEC §8): every golden total and monthly series from the
 * reference artifact reproduced to ≤ 1e-9 relative. Fixtures: tools/make-golden.ts.
 */
import { readFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import {
  labParamsFromVector,
  rcParamsFromVector,
  recompute,
  simLab,
  stdCost,
  type LabParams,
  type RcParams,
  type Resource,
  type S3Rates,
} from '../src/index.ts';
import { referenceRates, referenceResources } from './rates.ts';

const REL = 1e-9;
const load = <T>(f: string): T => JSON.parse(readFileSync(new URL(`../../../fixtures/golden/${f}`, import.meta.url), 'utf8')) as T;

type Domain = { id: string; lab: number[]; rc: [string, number, number, number]; reuse: [number, number] };
type Tables = { RATE: S3Rates; RES: Resource[]; DOMAINS: Domain[]; LABEX: Record<string, number[]> };
type Cases<C> = { cases: C[] };
type LabCase = { id: string; kind: string; p: LabParams; base: unknown; ceiling: Record<string, number> };
type RcCase = { id: string; kind: string; p: RcParams; out: unknown };
type StdCase = { enterprise: boolean; gb: number; cost: number };

/** Fixture inputs predate lading's added inputs; give them the values that reproduce the reference. */
const ref = (p: LabParams): LabParams => ({ ...p, expiredShare: 1 });

const tables = load<Tables>('tables.json');
const rates = referenceRates;
const lab = load<Cases<LabCase>>('lab.json').cases;
const rc = load<Cases<RcCase>>('rc.json').cases;
const std = load<Cases<StdCase>>('stdcost.json').cases;

let maxRel = 0;
let compared = 0;
afterAll(() => console.log(`golden: ${compared} numbers compared, max relative error ${maxRel.toExponential(2)}`));

/** Walks `want`, checking every number in `got` to REL; returns the paths that differ. */
function diff(got: unknown, want: unknown, path: string, out: string[]): void {
  if (typeof want === 'number') {
    if (typeof got !== 'number') return void out.push(`${path}: got ${typeof got}`);
    compared++;
    if (got === want) return;
    const rel = Math.abs(got - want) / Math.max(Math.abs(got), Math.abs(want));
    maxRel = Math.max(maxRel, rel);
    if (!(rel <= REL)) out.push(`${path}: got ${got}, want ${want} (rel ${rel.toExponential(2)})`);
    return;
  }
  if (Array.isArray(want)) {
    if (!Array.isArray(got) || got.length !== want.length) return void out.push(`${path}: length differs`);
    want.forEach((w, i) => diff(got[i], w, `${path}[${i}]`, out));
    return;
  }
  if (want && typeof want === 'object') {
    if (!got || typeof got !== 'object') return void out.push(`${path}: missing`);
    for (const [k, w] of Object.entries(want)) diff((got as Record<string, unknown>)[k], w, `${path}.${k}`, out);
    return;
  }
  if (got !== want) out.push(`${path}: got ${String(got)}, want ${String(want)}`);
}

const check = (got: unknown, want: unknown, id: string) => {
  const out: string[] = [];
  diff(got, want, id, out);
  expect(out.slice(0, 10)).toEqual([]);
};

/** The reference's billing: without Deep Archive's per-object overhead, which it did not charge (#93). */
const REF = { daOverhead: false } as const;

describe('simLab matches the reference', () => {
  it.each(lab.map((c) => [c.id, c] as const))('%s', (_id, c) => {
    // The reference leaves out Deep Archive's per-object overhead (#93).
    check(simLab(ref(c.p), rates, REF), c.base, c.id);
    const oc = simLab({ ...ref(c.p), reread: 12 }, rates, REF);
    check({ naive: oc.naive.total, std: oc.std.total, it: oc.it.total, cs: oc.cs.total, campus: oc.campus.total }, c.ceiling, `${c.id}.ceiling`);
  });
});

describe('recompute matches the reference', () => {
  it.each(rc.map((c) => [c.id, c] as const))('%s', (_id, c) => {
    check(recompute(c.p, referenceResources, rates), c.out, c.id);
  });
});

describe('stdCost matches the reference at every tier edge', () => {
  it('enterprise off and on', () => {
    for (const c of std) check(stdCost(c.gb, rates, c.enterprise), c.cost, `stdCost(${c.gb}, ${c.enterprise})`);
  });
});

describe('preset and chip vectors give the inputs the reference page read', () => {
  it('lab presets and chips', () => {
    const want = (id: string) => ref(lab.find((c) => c.id === id)?.p as LabParams);
    for (const d of tables.DOMAINS) expect(labParamsFromVector(d.lab)).toEqual(want(`preset:${d.id}`));
    for (const [id, v] of Object.entries(tables.LABEX)) expect(labParamsFromVector(v)).toEqual(want(`chip:${id}`));
  });
  it('recompute presets and chips', () => {
    for (const d of tables.DOMAINS) {
      const want = rc.find((c) => c.id === `preset:${d.id}`)?.p;
      expect(rcParamsFromVector(d.rc, { p1: d.reuse[0], decay: d.reuse[1], horizon: 5, spot: false })).toEqual(want);
    }
    for (const c of rc.filter((x) => x.kind === 'chip')) {
      const v = c.id.slice('chip:'.length).split(',') as [string, string, string, string];
      expect(rcParamsFromVector(v, { p1: 50, decay: 50, horizon: 5, spot: false })).toEqual(c.p);
    }
  });
});
