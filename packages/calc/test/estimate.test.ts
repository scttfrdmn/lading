// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * The calculator half of lading-estimate.json (#38): what the calculator should show,
 * checked against the working calculator.aws showed on 2026-12-16 (#37), and the
 * estimates built from every preset.
 *
 * The emulator cases use rates/us-east-1.json; their figures are the calculator's own
 * from that day. If a rates PR moves one of these lines, re-take the measurement.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { labMonteCarlo, labParamsFromPage, s3Rates, simLab, type Preset, type PresetIndex, type RateFile } from '@lading/model';
import {
  calculatorCost,
  caseInputs,
  conservativeInputs,
  DIFFERENCES,
  estimateFile,
  EXPORT_APPROACHES,
  field,
  FORM_MAP,
  labEstimate,
  lineEntry,
  MADE_BY,
  objects,
  presetScenario,
  portfolioEstimate,
  presetEstimate,
  section,
  typed,
  wholeShares,
  type CalcEstimate,
  type S3Entry,
} from '../src/index.ts';

const ROOT = new URL('../../../', import.meta.url);
const read = <T>(f: string): T => JSON.parse(readFileSync(new URL(f, ROOT), 'utf8')) as T;
const file = read<RateFile>('rates/us-east-1.json');
const index = read<PresetIndex>('presets/index.json');
const presets = index.order.map((id) => read<Preset>(`presets/${id}.json`));

describe('calculatorCost, against the working calculator.aws showed (2026-12-16)', () => {
  const cost = (e: Omit<S3Entry, 'region'>, region: S3Entry['region'] = 'us-east-1') => calculatorCost({ region, ...e }, file);
  it('S3 Standard: 102,400 GB and 1,000 PUTs = 1,177.60 + 1,126.40 + 0.005', () => {
    expect(cost({ standard: { gb: 102400, put: 1000 } }).total).toBeCloseTo(2304.005, 9);
  });
  it('Intelligent-Tiering: 102,400 GB of 1 GB objects at 40/30/30 and 1,000 PUTs = 1,449.22', () => {
    const c = cost({ int: { gb: 102400, objectSize: 1024, objectUnit: 'MB', fa: 40, ia: 30, aia: 30, put: 1000 } });
    expect(c.total).toBeCloseTo(942.08 + 384 + 122.88 + 0.256 + 0.005, 9);
  });
  it('Intelligent-Tiering: 1,234.567 GB of 1.5 MB objects at 33/33/33 = 18.20, 842,798 objects', () => {
    expect(objects(1234.567, 1.5, 'MB')).toBe(842798);
    expect(cost({ int: { gb: 1234.567, objectSize: 1.5, objectUnit: 'MB', fa: 33, ia: 33, aia: 33, put: 0 } }).total).toBeCloseTo(18.1996, 3);
  });
  it('Intelligent-Tiering: 1,024 KB objects count as the calculator rounds them, 1,024,000 for 1,000 GB = 25.56', () => {
    expect(objects(1000, 1024, 'KB')).toBe(1024000);
    expect(cost({ int: { gb: 1000, objectSize: 1024, objectUnit: 'KB', fa: 100, ia: 0, aia: 0, put: 0 } }).total).toBeCloseTo(25.56, 9);
  });
  it('Glacier Instant Retrieval: 1,000 GB, 1,000 PUTs, 10 GB retrieved = 4.32', () => {
    expect(cost({ gir: { gb: 1000, put: 1000, retrievalGB: 10 } }).total).toBeCloseTo(4.32, 9);
  });
  it('Deep Archive: 1,000 GB of 200 MB objects and 10 GB Standard retrieval = 0.991053 + 0.20', () => {
    const c = cost({ da: { gb: 1000, objectSize: 200, objectUnit: 'MB', retrievalGB: 10 } });
    expect(c.daOverhead).toBeCloseTo(0.0001547 + 0.0008984, 6);
    expect(c.total).toBeCloseTo(1.191053, 6);
  });
  it('Deep Archive in US West (Oregon): 1,000 GB of 1 MB objects = 1.200625', () => {
    expect(cost({ da: { gb: 1000, objectSize: 1, objectUnit: 'MB', retrievalGB: 0 } }, 'us-west-2').total).toBeCloseTo(1.200625, 9);
  });
  it('transfer to US West (Oregon): 1,000 GB = 20.00 + 30.00', () => {
    const c = cost({ transferGB: 1000 });
    expect([c.transfer, c.transferMpr]).toEqual([50, 30]);
  });
  it('refuses a section the replica Region does not price here', () => {
    expect(() => cost({ standard: { gb: 1, put: 0 } }, 'us-west-2')).toThrow('us-east-1');
  });
});

describe('typed values', () => {
  it('writes numbers as a person types them', () => {
    expect([typed(1234.5678912), typed(1e-7), typed(100), typed(0.5, 0), typed(102400 / 1024, 2)]).toEqual(['1234.567891', '0', '100', '1', '100']);
  });
  it('whole shares sum to 100 by largest remainder', () => {
    expect(wholeShares([1, 1, 1])).toEqual([34, 33, 33]);
    expect(wholeShares([0.333, 0.333, 0.334])).toEqual([33, 33, 34]);
    expect(wholeShares([0, 0, 0])).toEqual([100, 0, 0]);
    for (const p of [[3, 5, 92], [0.1, 0.2, 99.7], [7, 0, 0]]) expect(wholeShares(p).reduce((a, b) => a + b, 0)).toBe(100);
  });
});

const close = (a: number, b: number, rel = 1e-9) => Math.abs(a - b) <= rel * Math.max(1, Math.abs(a), Math.abs(b));
/** Every estimate: values the form has, dropdowns on an option, and differences that add up. */
function checkEstimate(e: CalcEstimate) {
  const sum = e.differences.reduce((t, d) => t + d.monthly, 0);
  expect(close(e.model.monthly + sum, e.expected.monthly), `${e.name}: model + differences`).toBe(true);
  expect(e.differences.map((d) => d.id)).toEqual(Object.keys(DIFFERENCES));
  // The lines with no input make up the notEntered difference.
  const skipped = e.notEntered.reduce((t, x) => t + x.monthly, 0);
  expect(close(-skipped, e.differences.find((d) => d.id === 'notEntered')?.monthly ?? NaN), `${e.name}: notEntered lines`).toBe(true);
  const rounding = e.differences.find((d) => d.id === 'rounding')?.monthly ?? NaN;
  const services = e.groups.reduce((t, g) => t + g.services.length, 0);
  expect(Math.abs(rounding), `${e.name}: rounding ${rounding}`).toBeLessThan(1e-3 * e.expected.monthly + 0.005 * services);
  for (const g of e.groups)
    for (const s of g.services) {
      expect(s.features.length, `${e.name} ${s.key}`).toBeGreaterThan(0);
      for (const v of s.values) {
        const f = field(section(FORM_MAP, v.section), v.field, v.nth);
        expect(f, `${v.section} › ${v.field}`).toBeDefined();
        if (f?.role === 'button') expect(f.options?.some((o) => o === v.value || o.startsWith(`${v.value} `)), `${v.field} = ${v.value}`).toBe(true);
        else expect(v.value, `${v.field}`).toMatch(/^\d+(\.\d+)?$/);
      }
    }
}

describe.each(presets.map((p) => [p.id, p] as const))('preset %s', (_id, preset) => {
  it.each(EXPORT_APPROACHES.flatMap((a) => [false, true].map((replica) => [a, replica] as const)))('%s, replica %s: run rate and by year add up', (a, replica) => {
    const rr = presetEstimate(preset, index, a, 'run-rate', 'base', file, { replica });
    const by = presetEstimate(preset, index, a, 'by-year', 'base', file, { replica });
    checkEstimate(rr);
    checkEstimate(by);
    const run = simLab({ ...labParamsFromPage(preset.lab), replica }, s3Rates(file));
    // Run rate: the last active month, as the explorer shows it.
    expect(rr.month).toBe(run.N);
    expect(close(rr.model.monthly, run[a].monthly[run.N - 1] as number)).toBe(true);
    // By year: one group per year; the 12-month figure is the explorer's total over the horizon.
    expect(by.groups.map((g) => g.name)).toEqual(Array.from({ length: run.M / 12 }, (_, i) => `Year ${i + 1}`));
    expect(close(by.model.twelveMonths, run[a].total)).toBe(true);
    // Without discounts, price change or re-warming, what is left is the calculator's own pricing.
    expect(rr.groups[0]?.services.map((s) => s.key)).toEqual(replica ? [a, 'replica'] : [a]);
  });
});

describe('cases and shapes', () => {
  const genomics = presets.find((p) => p.id === 'genomics') as Preset;
  it('the conservative case enters the draw nearest the upper quantile and states the band', () => {
    const base = presetEstimate(genomics, index, 'it', 'run-rate', 'base', file, { bands: { seed: 1, confidence: 0.8, draws: 512 } });
    const cons = presetEstimate(genomics, index, 'it', 'run-rate', 'conservative', file, { bands: { seed: 1, confidence: 0.8, draws: 512 } });
    checkEstimate(cons);
    expect(cons.name).toBe('lading genomics it run-rate conservative');
    expect(cons.description).toMatch(/80% band of the total \$[\d,]+–\$[\d,]+ \(base \$[\d,]+\); these are the inputs of draw \d+ of 512/);
    expect(cons.model.monthly).toBeGreaterThan(base.model.monthly);
  });

  it('the conservative case from bands already drawn is the one it draws itself', () => {
    const s = presetScenario(genomics, index);
    const mc = labMonteCarlo(s, s3Rates(file), { seed: 3, confidence: 0.9, draws: 256 });
    for (const a of EXPORT_APPROACHES) expect(conservativeInputs(s, mc, a)).toEqual(caseInputs(s, a, 'conservative', file, { seed: 3, confidence: 0.9, draws: 256 }));
    expect(conservativeInputs(s, mc, 'it').band).toMatch(/^90% band/);
  });

  it('by year says its monthly total is a sum of yearly averages', () => {
    expect(presetEstimate(genomics, index, 'std', 'by-year', 'base', file).description).toContain('not a run rate');
  });

  it('names the shape, approach and case, and carries the scenario URL', () => {
    const e = presetEstimate(genomics, index, 'cs', 'run-rate', 'base', file, { url: 'https://scttfrdmn.github.io/lading/?p=genomics' });
    expect(e.name).toBe('lading genomics cs run-rate base');
    expect(e.description.endsWith('https://scttfrdmn.github.io/lading/?p=genomics')).toBe(true);
    // Who made it, since a share link can travel far from the page (#101).
    expect(e.description).toContain(`· ${MADE_BY} ·`);
    expect(MADE_BY).toMatch(/independent project not affiliated with AWS/);
    expect(e.groups[0]?.services[0]?.features).toEqual(['S3 Glacier Instant Retrieval', 'S3 Glacier Deep Archive']);
  });

  it('labs with files under 128 KB enter Intelligent-Tiering as S3 Standard', () => {
    const ml = presets.find((p) => p.id === 'ml') as Preset;
    expect(ml.lab.objKB).toBeLessThan(128);
    const e = presetEstimate(ml, index, 'it', 'run-rate', 'base', file);
    expect(e.groups[0]?.services[0]?.features).toEqual(['S3 Standard']);
  });

  it('names each difference by its cause: discounts, price change, re-warming', () => {
    const p = { ...labParamsFromPage(genomics.lab), edp: 0.1, reread: 0.2 };
    const e = labEstimate({ preset: 'x', approach: 'it', shape: 'run-rate', case: 'base', params: p, priceChange: -0.05 }, file);
    checkEstimate(e);
    const d = Object.fromEntries(e.differences.map((x) => [x.id, x.monthly]));
    // Calculator minus explorer: the explorer is cheaper by its discount and by falling prices.
    expect(d['discount']).toBeGreaterThan(0);
    expect(d['priceChange']).toBeGreaterThan(0);
    // Re-warming is in the tier shares, and fits.
    expect(d['notEntered']).toBe(0);
    expect(e.notEntered).toEqual([]);
    expect(Math.abs(d['tiers'] ?? NaN)).toBeLessThan(0.01 * e.expected.monthly);
  });

  it('Deep Archive’s per-object overhead is in the explorer, so it differs from the calculator by under a cent', () => {
    const cases = [
      ['ml', 'std'],
      ['genomics', 'it'],
      ['general', 'cs'],
    ] as const;
    for (const [id, a] of cases) {
      const e = presetEstimate(presets.find((p) => p.id === id) as Preset, index, a, 'run-rate', 'base', file, { replica: true });
      checkEstimate(e);
      expect(Math.abs(e.differences.find((d) => d.id === 'overhead')?.monthly ?? NaN), `${id} ${a}`).toBeLessThan(0.01);
    }
  });

  it('re-warming that Archive Instant Access cannot hold yet stays out, and is itemized', () => {
    const p = { ...labParamsFromPage(genomics.lab), backlog: 0, ws: 0.6, wsReads: 12 };
    const e = labEstimate({ preset: 'x', approach: 'it', shape: 'run-rate', case: 'base', params: p, priceChange: 0, month: 4 }, file);
    checkEstimate(e);
    expect(e.differences.find((x) => x.id === 'notEntered')?.monthly).toBeLessThan(0);
    expect(e.notEntered.map((x) => x.line)).toEqual(['it.rewarm']);
    expect(e.notEntered[0]?.monthly).toBeGreaterThan(0);
  });

  it('the file has no run of 12 digits, so nothing in it can read as an account ID', () => {
    for (const a of EXPORT_APPROACHES)
      for (const shape of ['run-rate', 'by-year'] as const) {
        const e = presetEstimate(genomics, index, a, shape, 'base', file, { replica: true });
        const text = JSON.stringify(estimateFile(e, file, '2026-12-16'));
        expect(text).not.toMatch(/\d{12}/);
        expect(close(JSON.parse(text).calc.expected.monthly, e.expected.monthly, 1e-9)).toBe(true);
      }
  });

  it('the transfer to the second Region is typed in whole GB, which is all the calculator takes', () => {
    for (const preset of presets)
      for (const a of EXPORT_APPROACHES)
        for (const shape of ['run-rate', 'by-year'] as const) {
          const e = presetEstimate(preset, index, a, shape, 'base', file, { replica: true });
          checkEstimate(e);
          const typed = e.groups.flatMap((g) => g.services.flatMap((s) => s.values.filter((v) => v.section === 'dataTransfer' && v.field === 'Enter Amount Enter amount')));
          expect(typed.length, `${preset.id} ${a} ${shape}`).toBeGreaterThan(0);
          for (const v of typed) expect(v.value, `${preset.id} ${a} ${shape}`).toMatch(/^\d+$/);
        }
  });

  it('the portfolio has a group per row and shows the pooled tiers as a difference', () => {
    const rows = ['general', 'genomics', 'climate'].map((id, i) => ({ id, labs: i + 1, params: labParamsFromPage((presets.find((p) => p.id === id) as Preset).lab) }));
    const e = portfolioEstimate({ rows, approach: 'std', priceChange: 0 }, file);
    checkEstimate(e);
    expect(e.groups.map((g) => g.name)).toEqual(['general × 1', 'genomics × 2', 'climate × 3']);
    expect(e.description).toContain(MADE_BY);
    expect(e.differences.find((d) => d.id === 'tiers')?.monthly).toBeGreaterThan(0);
  });
});

describe('the builder and the form map agree', () => {
  it('every field a map line names is one the builder fills', () => {
    const filled = new Set<string>();
    for (const preset of presets)
      for (const a of EXPORT_APPROACHES)
        for (const g of presetEstimate(preset, index, a, 'run-rate', 'base', file, { replica: true }).groups)
          for (const s of g.services) for (const v of s.values) filled.add(`${v.section} ${v.field} ${v.nth ?? 0}`);
    for (const [line, e] of Object.entries(FORM_MAP.lines)) {
      if ('entered' in e) continue;
      expect(filled.has(`${e.section} ${e.field} ${e.nth ?? 0}`), line).toBe(true);
      if (e.alt) expect(filled.has(`${e.alt.section} ${e.alt.field} ${e.alt.nth ?? 0}`), `${line} alt`).toBe(true);
    }
    expect(lineEntry(FORM_MAP, 'std.storage.t2')).toBeDefined();
  });
});
