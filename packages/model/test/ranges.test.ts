// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** Preset ranges and the SPEC §4.5 default-range rules (#17). */
import { Ajv2020 } from 'ajv/dist/2020.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DA_YEARS_OPTIONS,
  DEFAULT_RULES_SOURCE,
  FILE_SIZE_STEPS_KB,
  NO_RANGE_SOURCE,
  UNCERTAIN_LAB,
  defaultRange,
  labParamsFromPage,
  labRanges,
  simLab,
  type Preset,
  type PresetIndex,
  type S3Rates,
} from '../src/index.ts';

const read = <T>(f: string): T => JSON.parse(readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8')) as T;
const index = read<PresetIndex>('presets/index.json');
const presets = index.order.map((id) => read<Preset>(`presets/${id}.json`));
const rates = read<{ RATE: S3Rates }>('fixtures/golden/tables.json').RATE;

describe('default range rules (SPEC §4.5 table)', () => {
  it.each([
    ['backlog', 100, 80, 150],
    ['tbYr', 40, 32, 60],
    ['growth', 5, 5, 20],
    ['cold', 80, 90, 70],
    ['cold', 95, 100, 85],
    ['cold', 5, 15, 0],
    ['reread', 10, 5, 30],
    ['wsReads', 4, 2, 8],
    ['ratio', 1.5, 1.65, 1.35],
    ['ratio', 1, 1.1, 1],
    ['expiredShare', 100, 100, 50],
    ['expire', 12, 12, 24],
    ['dup', 0, 0, 20],
    ['objKB', 102400, 1048576, 10240],
    ['objKB', 64, 1024, 64],
    ['objKB', 1048576, 1048576, 102400],
    ['daYears', 2, 2, 2],
  ] as const)('%s at %d → lax %d, conservative %d', (k, base, lax, conservative) => {
    expect(defaultRange(k, base)).toEqual({ lax, conservative });
  });

  it('use the reference file-size and Deep Archive choices', () => {
    const meta = read<{ ranges: { lab: Record<string, { options: string[] }> } }>('fixtures/golden/meta.json');
    expect(FILE_SIZE_STEPS_KB.map(String)).toEqual(meta.ranges.lab['objKB']?.options);
    expect(DA_YEARS_OPTIONS.map(String)).toEqual(meta.ranges.lab['daYears']?.options);
  });
});

describe('labRanges', () => {
  it('fills every uncertain input, with the preset value as base', () => {
    const p = presets.find((x) => x.id === 'genomics') as Preset;
    const r = labRanges(p.lab, p.ranges);
    expect(Object.keys(r).sort()).toEqual([...UNCERTAIN_LAB].sort());
    expect(r.backlog).toEqual({ lax: 80, base: 100, conservative: 150, source: DEFAULT_RULES_SOURCE });
    expect(r.expiredShare.base).toBe(100);
    expect(r.wsReads.base).toBe(3);
    expect(r.daYears.source).toBe(NO_RANGE_SOURCE);
  });

  it('lets an explicit range with a citation replace the rule', () => {
    const r = labRanges({ backlog: 100 }, { backlog: { lax: 90, conservative: 120, source: 'Storage Lens, 2026-11' } });
    expect(r.backlog).toEqual({ lax: 90, base: 100, conservative: 120, source: 'Storage Lens, 2026-11' });
  });

  it('puts the conservative end at or above the lax end in S3 Standard cost, input by input', () => {
    // Direction check on every preset: moving one input to its conservative end never
    // lowers the Standard bill relative to its lax end (the rules' stated intent).
    for (const p of presets) {
      const r = labRanges(p.lab, p.ranges);
      for (const k of UNCERTAIN_LAB) {
        const at = (v: number) => simLab(labParamsFromPage({ ...p.lab, [k]: v }), rates).std.total;
        expect(at(r[k].conservative)).toBeGreaterThanOrEqual(at(r[k].lax) * (1 - 1e-12));
      }
    }
  });
});

describe('preset files', () => {
  const ajv = new Ajv2020({ allErrors: true });
  const validate = ajv.compile(read<object>('presets/preset.schema.json'));

  it.each(presets.map((p) => [p.id, p] as const))('%s validates against presets/preset.schema.json', (_id, p) => {
    expect(validate(p) ? [] : validate.errors).toEqual([]);
  });

  it('index carries a run-wide price change per year, lax from the cited S3 price record (#21)', () => {
    expect(index.priceChangePerYear).toMatchObject({ lax: -9, base: 0, conservative: 0 });
    // (0.023 / 0.15)^(1/20) − 1, rounded to whole percent
    expect(Math.round((Math.pow(0.023 / 0.15, 1 / 20) - 1) * 100)).toBe(index.priceChangePerYear.lax);
    expect(index.priceChangePerYear.source).toMatch(/aws\.amazon\.com\/blogs\/aws\/aws-storage-update-s3-glacier-price-reductions/);
    expect(index.priceChangePerYear.source).toMatch(/twenty-years-of-amazon-s3/);
  });
});

describe('expiredShare (derived data actually deleted at its expiry age)', () => {
  const p = labParamsFromPage((presets.find((x) => x.id === 'cryoem') as Preset).lab);
  it('keeps the unexpired part of each derived cohort and bills it', () => {
    const all = simLab(p, rates), half = simLab({ ...p, expiredShare: 0.5 }, rates), none = simLab({ ...p, expiredShare: 0 }, rates);
    const last = (r: typeof all) => r.stored[r.N - 1] as number;
    expect(last(half)).toBeGreaterThan(last(all));
    expect(last(none)).toBeGreaterThan(last(half));
    expect(half.std.total).toBeGreaterThan(all.std.total);
    // nothing derived expires at 0: stored equals the no-expiry run (summed through different series, so to 1e-12)
    const never = simLab({ ...p, expire: 10_000 }, rates).stored;
    none.stored.forEach((v, i) => expect(Math.abs(v - (never[i] as number))).toBeLessThanOrEqual(1e-12 * Math.abs(v)));
  });
});
