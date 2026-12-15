// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** presets/*.json carry the reference's preset tables unchanged (#10). */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { labParamsFromPage, rcParamsFromVector, type Examples, type LabParams, type Preset, type RcParams } from '../src/index.ts';

const read = <T>(f: string): T => JSON.parse(readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8')) as T;
type Domain = { id: string; name: string; note: string; rc: [string, number, number, number]; reuse: [number, number] };
const tables = read<{ DOMAINS: Domain[] }>('fixtures/golden/tables.json');
const lab = read<{ cases: { id: string; p: LabParams }[] }>('fixtures/golden/lab.json').cases.map((c) => ({ ...c, p: { ...c.p, expiredShare: 1 } }));
const rc = read<{ cases: { id: string; p: RcParams }[] }>('fixtures/golden/rc.json').cases;
const order = read<{ order: string[] }>('presets/index.json').order;
const presets = order.map((id) => read<Preset>(`presets/${id}.json`));
const examples = read<Examples>('presets/examples.json');
const golden = <T extends { id: string }>(cases: T[], id: string) => cases.find((c) => c.id === id);

describe('presets/', () => {
  it('lists the reference domains in the reference order', () => {
    expect(order).toEqual(tables.DOMAINS.map((d) => d.id));
  });

  it.each(presets.map((p) => [p.id, p] as const))('%s matches the reference', (id, p) => {
    const d = tables.DOMAINS.find((x) => x.id === id) as Domain;
    expect(p.name).toBe(d.name);
    expect(p.note).toBe(d.note);
    expect(p.source).toBe('illustrative');
    expect(labParamsFromPage(p.lab)).toEqual(golden(lab, `preset:${id}`)?.p);
    const { resource, count, hours, gb } = p.recompute;
    expect([resource, count, hours, gb]).toEqual(d.rc);
    expect([p.reuse.p1, p.reuse.decay]).toEqual(d.reuse);
    const reuse = { p1: p.reuse.p1, decay: p.reuse.decay, horizon: 5, spot: false };
    expect(rcParamsFromVector([resource, count, hours, gb], reuse)).toEqual(golden(rc, `preset:${id}`)?.p);
  });

  it('examples give the inputs of the reference chips', () => {
    expect(examples.lab).toHaveLength(8);
    for (const c of examples.lab) expect(labParamsFromPage(c.lab)).toEqual(golden(lab, `chip:${c.id}`)?.p);
    expect(examples.recompute).toHaveLength(4);
    for (const c of examples.recompute) {
      const p = rcParamsFromVector([c.resource, c.count, c.hours, c.gb], { p1: 50, decay: 50, horizon: 5, spot: false });
      expect(p).toEqual(golden(rc, `chip:${c.resource},${c.count},${c.hours},${c.gb}`)?.p);
    }
  });
});
