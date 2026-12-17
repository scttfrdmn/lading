// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
import { describe, expect, it } from 'vitest';
import { pick, summary } from './smoke.ts';

const ORDER = ['general', 'genomics', 'cryoem'];
const day = (iso: string) => new Date(`${iso}T00:00:00Z`);

describe('pick', () => {
  it('turns through every preset × approach, one a night, approach fastest', () => {
    const start = Date.UTC(2026, 11, 16);
    const nights = Array.from({ length: 9 }, (_, i) => pick(new Date(start + i * 86_400_000), ORDER));
    expect(new Set(nights.map((n) => `${n.preset}/${n.approach}`)).size).toBe(9);
    // Consecutive nights change the approach, so every form section comes round within three.
    for (let i = 1; i < nights.length; i++) expect(nights[i]?.approach).not.toBe(nights[i - 1]?.approach);
  });
  it('is the same all day, whatever the hour', () => {
    expect(pick(new Date('2026-12-16T23:59:00Z'), ORDER)).toEqual(pick(day('2026-12-16'), ORDER));
  });
});

describe('summary', () => {
  const r = { name: 'lading general std run-rate base', rateDate: '2026-12-14T23:07:27Z', expected: { monthly: 100 }, model: { monthly: 98 }, readBack: { monthly: 100.01, services: [{ key: 'std', monthly: 100.01 }] }, pass: true };
  it('tables both checks and the figures', () => {
    const s = summary(r, '0', '0');
    expect(s).toContain('| Form map against the live S3 form (`calc:map`) | pass |');
    expect(s).toContain('| calculator.aws read back | 100.01 |');
    expect(s).toContain('(0.010%)');
    expect(s).toContain('Nothing was shared.');
  });
  it('says when it stopped at a bot check', () => {
    expect(summary(null, '3', '-')).toContain('stopped at a bot check');
    expect(summary(null, '3', '-')).toContain('rule 6');
    expect(summary(null, '3', '-')).toContain('| Fill, read back, compare (`lading-calc`) | not run |');
  });
});
