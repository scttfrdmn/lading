// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** The BCM mapping check's pricing rules and file (#42); the AWS calls themselves are not run here. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { S3_RATE_KEYS, type RateFile } from '@lading/model';
import { amountFor, bcmCost, graduatedCost, mappingFile, mask, matches, quantitiesFor, type MappingFile } from './bcm-map.ts';

const read = <T>(f: string): T => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')) as T;
const file = read<RateFile>('rates/us-east-1.json');
const std = file.s3.std;

describe('bcm-map', () => {
  it('checks each line at a round quantity in its unit, and a tiered line inside each tier', () => {
    expect(amountFor('GB-Mo')).toBe(100_000);
    expect(amountFor('Requests')).toBe(1_000_000);
    expect(() => amountFor('Hrs')).toThrow();
    expect(quantitiesFor(file.s3.da)).toEqual([100_000]);
    const q = quantitiesFor(std);
    expect(q).toHaveLength(std.tiers.length);
    q.forEach((x, i) => {
      expect(x).toBeGreaterThan(std.tiers[i]?.from ?? NaN);
      expect(x).toBeLessThan(std.tiers[i + 1]?.from ?? Infinity);
    });
  });

  it('prices the whole quantity at its tier, as BCM was measured to (2026-12-17)', () => {
    expect(bcmCost(std, 1000)).toBeCloseTo(23, 9);
    expect(bcmCost(std, 100_000)).toBeCloseTo(2200, 9);
    expect(bcmCost(std, 600_000)).toBeCloseTo(12_600, 9);
    // AWS's bill graduates through the tiers.
    expect(graduatedCost(std, 100_000)).toBeCloseTo(51_200 * 0.023 + 48_800 * 0.022, 9);
    expect(graduatedCost(file.s3.da, 100_000)).toBeCloseTo(bcmCost(file.s3.da, 100_000), 12);
  });

  it('confirms a cost within half a cent', () => {
    expect(matches(2200, 2200.004)).toBe(true);
    expect(matches(2200, 2200.01)).toBe(false);
    expect(matches(null, 0)).toBe(false);
  });

  it('masks any 12-digit run in what it prints', () => {
    // Built from parts, so the repo itself holds no 12-digit run.
    const fake = ['123456', '789012'].join('');
    expect(mask(`arn:aws:iam::${fake}:user/x`)).toBe('arn:aws:iam::<account>:user/x');
  });

  it('writes a file naming the rates it checked against, with no account in it', () => {
    const m = mappingFile(file, '2026-12-17', {}, { tiers: 'x' });
    expect(m).toMatchObject({ format: 'lading-bcm-mapping', version: 1, rateType: 'BEFORE_DISCOUNTS' });
    expect(m.rates.offers.map((o) => o.serviceCode)).not.toContain('AmazonEC2');
  });
});

describe('rates/bcm-mapping.json', () => {
  const m = read<MappingFile>('rates/bcm-mapping.json');

  it('covers every rate line with the triple rates/us-east-1.json uses', () => {
    expect(m.format).toBe('lading-bcm-mapping');
    for (const k of S3_RATE_KEYS) {
      const l = m.lines[k];
      expect(l, k).toBeDefined();
      expect([l?.serviceCode, l?.usageType, l?.operation], k).toEqual([file.s3[k].serviceCode, file.s3[k].usageType, file.s3[k].operation]);
    }
  });

  it('records each check, and a line is confirmed only when every check matched', () => {
    for (const [k, l] of Object.entries(m.lines)) {
      expect(l.checks.length, k).toBeGreaterThan(0);
      expect(l.ok, k).toBe(l.checks.every((c) => matches(c.cost, c.expected)));
    }
  });

  it('has no 12-digit run', () => {
    expect(JSON.stringify(m)).not.toMatch(/(?<![\d.])\d{12}(?!\d)/);
  });
});
