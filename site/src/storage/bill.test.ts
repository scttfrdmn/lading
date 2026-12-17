// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** The bill of lading (#45): rows that add up to the page's totals, by month and by year. */
import { describe, expect, it } from 'vitest';
import { labParamsFromPage, simLab } from '@lading/model';
import { defaults } from '../shell/fields.ts';
import { billByYearCsv, billCsv, billInputs, billJson, cell } from './bill.ts';
import { PRESETS, rateFile, rates, spot } from './data.ts';
import { LAB_GROUPS } from './fields.ts';
import { LAB } from './lab.ts';
import { labValuesFrom } from './presetvalues.ts';

const genomics = PRESETS.find((p) => p.id === 'genomics');
if (!genomics) throw new Error('no genomics preset');
const o = simLab({ ...labParamsFromPage(genomics.lab), replica: true, campus: 120 }, rates, { priceChange: -0.03 });
const meta = { made: '2026-12-16', url: 'https://scttfrdmn.github.io/lading/?p=genomics', preset: 'genomics', basePreset: 'genomics', offers: rateFile.offers.map((x) => ({ serviceCode: x.serviceCode, region: x.region, publicationDate: x.publicationDate })), spot: spot.asOf };
const inputs = billInputs(LAB_GROUPS, { ...defaults(LAB_GROUPS), ...labValuesFrom(genomics.lab) });
const APPROACHES = LAB.map((L) => L.k);

/** The table under the preamble: header and rows, split on commas (no field here holds one). */
const table = (csv: string) => {
  const lines = csv.trimEnd().split('\r\n');
  const at = lines.indexOf('');
  const head = (lines[at + 1] as string).split(',');
  return lines.slice(at + 2).map((l) => Object.fromEntries(l.split(',').map((v, i) => [head[i], v])));
};

describe('bill of lading', () => {
  it('opens with the inputs and the rate dates, then a row per month, approach and line', () => {
    const csv = billCsv(o, meta, inputs);
    expect(csv.startsWith('lading bill of lading by month\r\nmade,2026-12-16\r\n')).toBe(true);
    for (const x of rateFile.offers) expect(csv).toContain(`rates,${x.serviceCode} ${x.region},${x.publicationDate}`);
    expect(csv).toContain('input,tbYr,');
    const rows = table(csv);
    expect(Object.keys(rows[0] ?? {})).toEqual(['month', 'year', 'approach', 'line', 'unit', 'quantity', 'rate', 'price_index', 'discount', 'cost', 'service_code', 'usage_type', 'operation']);
    expect(new Set(rows.map((r) => `${r['month']}|${r['approach']}|${r['line']}`)).size).toBe(rows.length);
  });

  it('adds up to every approach’s total, by month and by year', () => {
    const month = table(billCsv(o, meta, inputs));
    const year = table(billByYearCsv(o, meta, inputs));
    for (const a of APPROACHES) {
      const sum = (rows: Record<string, string | undefined>[]) => rows.filter((r) => r['approach'] === a).reduce((t, r) => t + Number(r['cost']), 0);
      const tol = 1e-6 * month.length + 1e-9 * o[a].total;
      expect(Math.abs(sum(month) - o[a].total), a).toBeLessThan(tol);
      expect(Math.abs(sum(year) - o[a].total), a).toBeLessThan(tol);
    }
    // Year 1's Standard storage is its twelve months.
    const y1 = year.find((r) => r['year'] === '1' && r['line'] === 'std.storage.t1');
    const m1 = month.filter((r) => r['year'] === '1' && r['line'] === 'std.storage.t1').reduce((t, r) => t + Number(r['cost']), 0);
    expect(Number(y1?.['cost'])).toBeCloseTo(m1, 5);
  });

  it('JSON carries the same rows and the totals', () => {
    const j = JSON.parse(billJson(o, APPROACHES, meta, inputs)) as { format: string; totals: Record<string, number>; rows: unknown[]; inputs: { id: string }[] };
    expect(j.format).toBe('lading-bill');
    expect(j.rows.length).toBe(table(billCsv(o, meta, inputs)).length);
    for (const a of APPROACHES) expect(Math.abs((j.totals[a] ?? NaN) - o[a].total)).toBeLessThan(1e-6 * j.rows.length);
    expect(j.inputs.map((x) => x.id)).toContain('objKB');
  });

  it('has no run of 12 digits, and quotes what needs quoting', () => {
    for (const f of [billCsv(o, meta, inputs), billByYearCsv(o, meta, inputs), billJson(o, APPROACHES, meta, inputs)]) expect(f).not.toMatch(/\d{12}/);
    expect(cell('a,b')).toBe('"a,b"');
    expect(cell('say "x"')).toBe('"say ""x"""');
    expect(cell(null)).toBe('');
  });
});
