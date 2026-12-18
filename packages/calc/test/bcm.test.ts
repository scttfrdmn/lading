// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** The in-console part of lading-estimate.json (#43, SPEC §6.3). */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { labParamsFromPage, s3Rates, simLab, type Preset, type PresetIndex, type RateFile } from '@lading/model';
import { bcmCost, bcmEstimate, confirmedTriples, EXPORT_APPROACHES, estimateFile, presetBcm, presetEstimate, tripleKey } from '../src/index.ts';

const ROOT = new URL('../../../', import.meta.url);
const read = <T>(f: string): T => JSON.parse(readFileSync(new URL(f, ROOT), 'utf8')) as T;
const file = read<RateFile>('rates/us-east-1.json');
const index = read<PresetIndex>('presets/index.json');
const preset = (id: string) => read<Preset>(`presets/${id}.json`);
const mapping = read<Parameters<typeof confirmedTriples>[0]>('rates/bcm-mapping.json');
const confirmed = confirmedTriples(mapping);

describe('bcmEstimate', () => {
  it.each(index.order.flatMap((id) => EXPORT_APPROACHES.map((a) => [id, a] as const)))('%s %s: lines, figures and what is left out add up', (id, a) => {
    const b = presetBcm(preset(id), index, a, 'base', file, confirmed, { replica: true });
    expect(b.rateType).toBe('BEFORE_DISCOUNTS');
    expect(b.name).toMatch(/^[a-zA-Z0-9-]{1,64}$/);
    expect(b.lines.length).toBeGreaterThan(0);
    const keys = new Set<string>();
    for (const l of b.lines) {
      expect(l.key).toMatch(/^[a-zA-Z0-9]{1,10}$/);
      expect(l.group).toMatch(/^[a-zA-Z0-9-]{0,30}$/);
      expect(confirmed.has(tripleKey(l))).toBe(true);
      expect(l.amount).toBeGreaterThan(0);
      expect(keys.has(tripleKey(l)), 'one line per usage type').toBe(false);
      keys.add(tripleKey(l));
    }
    expect(b).not.toHaveProperty('lines.0.usageAccountId');
    // expectedCost is the explorer's month at list: no discount, no price change.
    const run = simLab({ ...labParamsFromPage(preset(id).lab), replica: true }, s3Rates(file));
    const list = run.lines.filter((l) => l.approach === a).reduce((t, l) => t + (l.cost[b.month - 1] as number), 0);
    expect(b.expectedCost).toBeCloseTo(list, 6);
    const skipped = b.notExported.reduce((t, n) => t + n.cost, 0);
    expect(b.expectedCost - skipped + b.tiers).toBeCloseTo(b.bcmExpected, 6);
    for (const n of b.notExported) expect(n.line).toMatch(/rewarm/);
  });

  it('prices each line whole at the tier its quantity reaches, as measured (#42)', () => {
    expect(bcmCost(file.s3.std, 100_000)).toBeCloseTo(2200, 9);
    const b = presetBcm(preset('cryoem'), index, 'std', 'base', file, confirmed);
    const std = b.lines.find((l) => l.usageType === file.s3.std.usageType);
    expect(std && bcmCost(file.s3.std, std.amount)).toBeLessThan(b.expectedCost);
    expect(b.tiers).toBeLessThan(0);
  });

  it('leaves out a line the mapping check has not confirmed, with its cost', () => {
    const without = new Set([...confirmed].filter((k) => !k.includes(file.s3.putStd.usageType)));
    const b = bcmEstimate({ preset: 'general', approach: 'std', params: labParamsFromPage(preset('general').lab) }, file, without);
    expect(b.notExported.map((n) => n.line)).toEqual(['std.put']);
    expect(b.notExported[0]?.reason).toMatch(/not confirmed/);
  });

  it('records the page’s discounts for --after-discounts to compare with', () => {
    const b = bcmEstimate({ preset: 'x', approach: 'it', params: { ...labParamsFromPage(preset('genomics').lab), edp: 0.1, ppa: 0.05 } }, file, confirmed);
    expect(b.discount).toBeCloseTo(0.9 * 0.95, 12);
    // and prices at list all the same
    expect(b.expectedCost).toBeCloseTo(bcmEstimate({ preset: 'x', approach: 'it', params: labParamsFromPage(preset('genomics').lab) }, file, confirmed).expectedCost, 9);
  });

  it('goes into lading-estimate.json with no 12-digit run', () => {
    for (const id of index.order) {
      const opts = { replica: true };
      const f = estimateFile(presetEstimate(preset(id), index, 'it', 'run-rate', 'base', file, opts), file, '2026-12-17', presetBcm(preset(id), index, 'it', 'base', file, confirmed, opts));
      expect(f.bcm?.lines.length).toBeGreaterThan(0);
      expect(JSON.stringify(f)).not.toMatch(/(?<![\d.])\d{12}(?!\d)/);
    }
  });
});
