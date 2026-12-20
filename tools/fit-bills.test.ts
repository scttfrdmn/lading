// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * The synthetic billing fixtures, read as the page reads them and fitted (#52): every
 * format gives back the inputs the model made them from.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseBills, type BillInput, type ParseOptions } from '@lading/billing';
import { fitBill, labParamsFromPage, s3Rates, type Preset, type RateFile } from '@lading/model';
import { BILL_INPUTS, OUT } from './make-bills.ts';

const ROOT = join(OUT, '../..');
const read = <T>(p: string): T => JSON.parse(readFileSync(join(ROOT, p), 'utf8')) as T;
const file = read<RateFile>(BILL_INPUTS.rates);
const rates = s3Rates(file);
const truth = { ...labParamsFromPage(read<Preset>(`presets/${BILL_INPUTS.preset}.json`).lab), replica: BILL_INPUTS.replica };
const options: ParseOptions = { products: read<{ products: string[] }>('fixtures/billing/expected.json').products, units: Object.fromEntries(Object.values(file.s3).map((l) => [l.usageType, l.unit])) };
const fixture = (name: string): BillInput => ({ name, blob: new Blob([readFileSync(join(OUT, name))]) });

const FORMATS: [string, string[]][] = [
  ['Cost Explorer, cost download only', ['ce-cost.csv']],
  ['Cost Explorer, cost and usage', ['ce-cost.csv', 'ce-usage.csv']],
  ['Data Exports (CUR 2.0), CSV', ['cur2-2025-00001.csv.gz', 'cur2-2026-00001.csv.gz']],
  ['Data Exports (CUR 2.0), Parquet', ['cur2-00001.snappy.parquet']],
  ['legacy CUR names', ['cur-legacy.csv']],
  ['eCSV monthly report', ['ecsv.csv']],
];

describe('the billing fixtures, read and fitted (#52)', () => {
  for (const [what, names] of FORMATS)
    it(`${what}: gives back the inputs and replays the bill`, async () => {
      const bill = await parseBills(names.map(fixture), options);
      // A base far from the truth, with discounts of its own (the bill's EDP is not read, #114).
      const f = fitBill(bill.rows, rates, file, { base: { ...truth, backlog: 1, tbYr: 1, growth: 0.1, reread: 0.05, objKB: 1024, edp: 0.1 } });
      expect(f.approach).toBe(BILL_INPUTS.approach);
      expect(f.start).toBe(1);
      expect(f.months.length).toBe(BILL_INPUTS.months);
      expect(f.params.replica).toBe(true);
      expect(f.params.edp).toBe(0.1);
      for (const k of ['backlog', 'tbYr'] as const) expect(Math.abs(f.params[k] - truth[k]) / truth[k], k).toBeLessThan(0.02);
      expect(Math.abs(f.params.growth - truth.growth)).toBeLessThan(0.01);
      expect(Math.abs(f.params.derived - truth.derived)).toBeLessThan(0.02);
      // Re-reads and the working set both show as re-warmed bytes; from this base the bill
      // cannot tell them apart, so one stays at the base and the other takes up its share.
      const right = (k: 'reread' | 'ws') => Math.abs(f.params[k] - truth[k]) <= Math.max(0.005, 0.2 * truth[k]);
      expect(right('reread') || f.notDetermined.includes('reread')).toBe(true);
      expect(right('ws') || f.notDetermined.includes('ws')).toBe(true);
      if (f.notDetermined.includes('reread')) expect(f.notes.join(' ')).toMatch(/the share re-read anywhere/);
      expect(f.params.objKB).toBe(truth.objKB);
      expect(f.worst).toBeLessThan(0.01);
      // The EC2 line and the bill's discount and tax are not S3 usage.
      expect(f.replay.every((m) => m.other === 0)).toBe(true);
    }, 30_000);
});
