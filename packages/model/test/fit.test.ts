// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Inputs from a bill (#52): bills the model makes from known inputs are fitted back to
 * them, and the fitted inputs replay the bill.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { billView, fitBill, labParamsFromPage, observe, simLab, syntheticBill, type Approach, type FitResult, type LabParams, type Preset } from '../src/index.ts';
import { referenceRateFile as file, referenceRates as rates } from './rates.ts';

const dir = new URL('../../../presets/', import.meta.url);
const presets = readdirSync(dir)
  .filter((f) => /^[a-z]+\.json$/.test(f) && !['index.json', 'examples.json'].includes(f))
  .map((f) => JSON.parse(readFileSync(new URL(f, dir), 'utf8')) as Preset);
const APPROACHES: Approach[] = ['std', 'it', 'cs'];

/** A bill from these inputs, from the lab's month `start`, for `months` months. */
function bill(truth: LabParams, a: Approach, start: number, months: number, noise?: () => number) {
  const all = syntheticBill(simLab(truth, rates), a, rates, file, '2025-01', start - 1 + months);
  const keep = new Set([...new Set(all.map((r) => r.month))].sort().slice(start - 1));
  return all
    .filter((r) => keep.has(r.month))
    .map((r) => {
      const e = noise ? 1 + noise() : 1;
      return { ...r, quantity: r.quantity * e, cost: r.cost * e, charge: 'usage' };
    });
}
/** A base preset deliberately far from the truth. */
const wrong = (truth: LabParams): LabParams => ({ ...truth, backlog: 1, tbYr: 1, growth: 0, cold: 0.5, reread: 0.05, objKB: 1024, daYears: 3 });
const value = (f: FitResult, k: string) => f.fitted.find((x) => x.key === k)?.value;

/** The recovery tolerances stated on gate #49, for bills without noise. */
function expectRecovered(f: FitResult, truth: LabParams, a: Approach, start: number, label: string) {
  expect(f.approach, label).toBe(a);
  expect(f.start, label).toBe(start);
  expect(f.params.replica, label).toBe(truth.replica);
  const near = (k: 'backlog' | 'tbYr', rel: number) => {
    const v = value(f, k);
    if (v !== undefined) expect(Math.abs(v - truth[k]), `${label} ${k}`).toBeLessThanOrEqual(rel * Math.max(truth[k], 1));
  };
  near('backlog', 0.02);
  near('tbYr', 0.02);
  if (value(f, 'growth') !== undefined) expect(Math.abs((value(f, 'growth') as number) - truth.growth), `${label} growth`).toBeLessThanOrEqual(0.01);
  if (value(f, 'cold') !== undefined) expect(Math.abs((value(f, 'cold') as number) - truth.cold), `${label} cold`).toBeLessThanOrEqual(0.02);
  if (value(f, 'reread') !== undefined) expect(Math.abs((value(f, 'reread') as number) - truth.reread), `${label} reread`).toBeLessThanOrEqual(Math.max(0.005, 0.2 * truth.reread));
  if (value(f, 'objKB') !== undefined) expect(value(f, 'objKB'), `${label} objKB`).toBe(truth.objKB);
  if (value(f, 'daYears') !== undefined) expect(value(f, 'daYears'), `${label} daYears`).toBe(truth.daYears);
  expect(f.worst, `${label} replay`).toBeLessThanOrEqual(0.01);
}

describe('fitBill: recovery from bills the model makes', () => {
  it('recovers every preset on every approach from 24 months, starting from a wrong base', () => {
    for (const p of presets)
      for (const a of APPROACHES) {
        const truth = { ...labParamsFromPage(p.lab), replica: true };
        const f = fitBill(bill(truth, a, 1, 24), rates, file, { base: wrong(truth) });
        expectRecovered(f, truth, a, 1, `${p.id} ${a}`);
      }
  }, 120_000);

  it('recovers growth, a later start, and a Deep Archive lifecycle inside the bill', () => {
    const by = (id: string) => presets.find((p) => p.id === id) as Preset;
    const cases: [string, Approach, Partial<LabParams>, number, number][] = [
      ['genomics', 'it', { growth: 0.3 }, 7, 30],
      ['genomics', 'cs', { growth: 0.3, daYears: 1 }, 4, 30],
      ['climate', 'cs', { daYears: 2 }, 1, 36],
      ['ml', 'std', { growth: 0.5 }, 13, 24],
      ['general', 'it', { growth: 0.2, backlog: 5 }, 3, 18],
    ];
    for (const [id, a, over, start, months] of cases) {
      const truth = { ...labParamsFromPage(by(id).lab), replica: true, ...over, years: 10 };
      const f = fitBill(bill(truth, a, start, months), rates, file, { base: wrong(truth) });
      expectRecovered(f, truth, a, start, `${id} ${a} from month ${start}`);
      if (a === 'cs') expect(value(f, 'daYears'), id).toBe(truth.daYears);
    }
  }, 60_000);

  it('says what the bill does not determine, and leaves it at the preset', () => {
    const genomics = presets.find((p) => p.id === 'genomics') as Preset;
    const truth = { ...labParamsFromPage(genomics.lab), replica: false };
    // Six months: too few to see growth, which steps once a year.
    const short = fitBill(bill(truth, 'it', 1, 6), rates, file, { base: wrong(truth) });
    expect(short.notDetermined).toContain('growth');
    expect(short.params.growth).toBe(0);
    expect(short.params.replica).toBe(false);
    expect(short.notes.join(' ')).toMatch(/too few to see growth/);
    // A lab with no backlog says nothing about how much of it is cold.
    const general = presets.find((p) => p.id === 'general') as Preset;
    const g = { ...labParamsFromPage(general.lab), replica: true, backlog: 0 };
    const cs = fitBill(bill(g, 'cs', 1, 24), rates, file, { base: wrong(g) });
    expect(cs.notDetermined).toContain('cold');
    expect(cs.params.cold).toBe(0.5);
    // A Deep Archive lifecycle the bill ends before.
    const late = fitBill(bill({ ...truth, daYears: 3 }, 'cs', 1, 24), rates, file, { base: { ...wrong(truth), daYears: 5 } });
    expect(late.notDetermined).toContain('daYears');
    expect(late.params.daYears).toBe(5);
    // Never in a bill (#50).
    for (const k of ['ratio', 'derived', 'expire', 'hold', 'campus', 'dup'] as const) expect(short.notDetermined).toContain(k);
  }, 60_000);

  it('gives ranges that hold the truth under 2% noise on every line, and keeps the base preset’s discounts', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
    const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
    const genomics = presets.find((p) => p.id === 'genomics') as Preset;
    const truth = { ...labParamsFromPage(genomics.lab), replica: true, growth: 0.2 };
    let held = 0,
      total = 0;
    for (let s = 0; s < 6; s++) {
      const f = fitBill(bill(truth, 'cs', 1, 30, () => 0.02 * gauss()), rates, file, { base: { ...truth, edp: 0.1 } });
      expect(f.params.edp).toBe(0.1);
      for (const x of f.fitted) {
        total++;
        if (truth[x.key] >= Math.min(x.lax, x.conservative) - 1e-9 && truth[x.key] <= Math.max(x.lax, x.conservative) + 1e-9) held++;
        expect(Math.abs((value(f, 'tbYr') as number) - truth.tbYr) / truth.tbYr).toBeLessThan(0.05);
      }
    }
    expect(held / total).toBeGreaterThanOrEqual(0.8);
  }, 60_000);

  it('orders each range from the cheaper end to the dearer', () => {
    const genomics = presets.find((p) => p.id === 'genomics') as Preset;
    const truth = { ...labParamsFromPage(genomics.lab), replica: true, growth: 0.2 };
    let seed = 3;
    const noise = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32 - 0.5) * 0.04;
    const f = fitBill(bill(truth, 'cs', 1, 30, noise), rates, file, { base: truth });
    for (const x of f.fitted) {
      if (x.key === 'cold') expect(x.lax, x.key).toBeGreaterThanOrEqual(x.conservative);
      else expect(x.lax, x.key).toBeLessThanOrEqual(x.conservative);
    }
  }, 30_000);
});

describe('observe', () => {
  const genomics = presets.find((p) => p.id === 'genomics') as Preset;
  const truth = { ...labParamsFromPage(genomics.lab), replica: true };

  it('finds the home Region, the second copy and the approach the bill holds most in', () => {
    for (const a of APPROACHES) {
      const o = observe(bill(truth, a, 1, 12), file);
      expect(o.home, a).toBe('');
      expect(o.second, a).toBe('USW2');
      expect(o.approach, a).toBe(a);
    }
  });

  it('leaves out the months asked, other charges, and other products', () => {
    const rows = [
      ...bill(truth, 'std', 1, 3),
      { month: '2025-01', charge: 'discount', serviceCode: 'AmazonS3', usageType: 'TimedStorage-ByteHrs', quantity: 0, unit: 'GB-Mo', cost: -50 },
      { month: '2025-01', charge: 'usage', serviceCode: 'AmazonEC2', usageType: 'BoxUsage:m7i.large', quantity: 720, unit: 'Hrs', cost: 72 },
    ];
    const o = observe(rows, file, ['2025-03']);
    expect(o.months).toEqual(['2025-01', '2025-02']);
    expect(o.dropped).toEqual(['2025-03']);
    const view = billView(simLab(truth, rates, { panels: false }), 'std', rates, file);
    expect(o.profile.cost.std[0]).toBeCloseTo(view.cost.std[0] as number, 6);
  });

  it('reads quantities from cost where a file carries cost only', () => {
    const rows = bill(truth, 'std', 1, 12).map((r) => ({ ...r, quantity: 0 }));
    const o = observe(rows, file);
    expect(o.fromCost).toBeGreaterThan(0);
    const view = billView(simLab(truth, rates, { panels: false }), 'std', rates, file);
    for (let j = 0; j < 12; j++) expect(o.profile.quantity.std[j] as number).toBeCloseTo(view.quantity.std[j] as number, 3);
  });
});

describe('billView', () => {
  it('books Intelligent-Tiering re-warming as storage, moving data between tiers without adding any', () => {
    const genomics = presets.find((p) => p.id === 'genomics') as Preset;
    const run = simLab({ ...labParamsFromPage(genomics.lab), replica: false }, rates);
    const v = billView(run, 'it', rates, file);
    // The model's own storage lines in each tier, before re-warming is booked.
    const raw = (key: 'itFa' | 'ia' | 'aia', i: number) => run.lines.filter((l) => l.approach === 'it' && l.usageType === file.s3[key].usageType).reduce((t, l) => t + ((l.quantity[i] as number | undefined) ?? 0), 0);
    const months = v.quantity.itFa.length;
    let moved = 0;
    for (let i = 0; i < months; i++) {
      const tiers = (v.quantity.itFa[i] as number) + (v.quantity.itIa[i] as number) + (v.quantity.itAia[i] as number);
      expect(tiers).toBeCloseTo(raw('itFa', i) + raw('ia', i) + raw('aia', i), 6);
      expect(v.quantity.itAia[i] as number).toBeGreaterThanOrEqual(-1e-9);
      moved += Math.abs((v.quantity.itFa[i] as number) - raw('itFa', i));
    }
    expect(moved).toBeGreaterThan(0);
  });
});
