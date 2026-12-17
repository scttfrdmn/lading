// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** lading-calc's pure parts (#38): building the estimate, the text sheet, the report. No browser. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { RateFile } from '@lading/model';
import { usd } from './browser.ts';
import { buildEstimate, report, sheet, TOLERANCE } from './cli.ts';

const rates = JSON.parse(readFileSync(new URL('../../rates/us-east-1.json', import.meta.url), 'utf8')) as RateFile;

describe('buildEstimate', () => {
  it('builds a preset estimate with the shape and case asked for', () => {
    const f = buildEstimate({ preset: 'genomics', approach: 'cs', shape: 'by-year', case: 'base' }, [], rates);
    expect(f.format).toBe('lading-estimate');
    expect(f.calc.name).toBe('lading genomics cs by-year base');
    expect(f.rateDate).toBe(rates.offers.find((o) => o.serviceCode === 'AmazonS3' && o.region === 'us-east-1')?.publicationDate);
  });
  it('builds a portfolio, one group per row', () => {
    const f = buildEstimate({ portfolio: 'general:2,ml:1', approach: 'std' }, [], rates);
    expect(f.calc.groups.map((g) => g.name)).toEqual(['general × 2', 'ml × 1']);
  });
  it('refuses unknown presets, approaches and shapes', () => {
    expect(() => buildEstimate({ preset: 'nope', approach: 'std' }, [], rates)).toThrow('no preset nope');
    expect(() => buildEstimate({ preset: 'general', approach: 'naive' }, [], rates)).toThrow('--approach must be one of std, it, cs');
    expect(() => buildEstimate({ preset: 'general', approach: 'std', shape: 'weekly' }, [], rates)).toThrow('--shape');
    expect(() => buildEstimate({ portfolio: 'general:0', approach: 'std' }, [], rates)).toThrow('--portfolio');
    expect(() => buildEstimate({}, [], rates)).toThrow('give an estimate file');
  });
});

describe('sheet and report', () => {
  const e = buildEstimate({ preset: 'genomics', approach: 'it', replica: true }, [], rates).calc;
  it('lists each service and its values in the form’s order', () => {
    const s = sheet(e).split('\n');
    expect(s[0]).toBe('lading genomics it run-rate base');
    const at = (t: string) => s.findIndex((l) => l.includes(t));
    expect(at('Amazon S3 in us-east-1 (it)')).toBeLessThan(at('S3 INT storage Value'));
    expect(at('S3 INT storage Value')).toBeLessThan(at('Percentage of Storage in INT-Frequent Access Tier'));
    expect(at('Amazon S3 in us-west-2 (replica)')).toBeGreaterThan(at('Outbound Data Transfer Data transfer to'));
  });
  it(`passes within ${TOLERANCE * 100}% of the expected figure and fails outside it`, () => {
    const rb = (monthly: number) => ({ upfront: 0, monthly, twelveMonths: 12 * monthly, services: [], groups: [] });
    expect(report(e, rb(e.expected.monthly * (1 + TOLERANCE / 2))).pass).toBe(true);
    expect(report(e, rb(e.expected.monthly * (1 + 2 * TOLERANCE))).pass).toBe(false);
    expect(report(e, null).text).toContain('expected on calculator.aws');
    expect(report(e, rb(e.expected.monthly)).text).toContain('not shared (pass --share for a link)');
  });
  it('reads the calculator’s amounts', () => {
    expect([usd('1,454.73 USD'), usd('Total 12 months cost 17,456.76 USD'), usd('0.00 USD')]).toEqual([1454.73, 17456.76, 0]);
    expect(() => usd('n/a')).toThrow('no USD amount');
  });
});
