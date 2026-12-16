// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** On-prem ranges entered on the page (#81): checks, direction, and the text fields' cleaning. */
import { onPrem, type OnPremValues } from '@lading/model';
import { describe, expect, it } from 'vitest';
import { cleanText, groupFields, type TextField, type Values } from '../shell/fields.ts';
import { LAB_GROUPS, onPremRangeInputs, opHiId, opLoId, opSrcId, OP_UNSURE_COPY } from './fields.ts';
import { onPremGiven } from './scenario.ts';

const OP: OnPremValues = { rawPerTB: 30, usable: 80, secondCopy: 0, refreshYears: 5, headroom: 20, supportPct: 10, fteShare: 0.1, fteCost: 120000, powerSpace: 8 };
const page = (extra: Values): Values => ({ cmp: 'build', opRanges: true, ...extra });
// Ten years of a lab growing by 20 TB a year from 50 TB.
const stored = Array.from({ length: 120 }, (_, m) => 50 + (20 * (m + 1)) / 12);

describe('on-prem range inputs', () => {
  it('take a figure with both ends around the value entered, with its source', () => {
    const r = onPremRangeInputs(page({ [opLoId('rawPerTB')]: 20, [opHiId('rawPerTB')]: 45, [opSrcId('rawPerTB')]: 'vendor quote, 2026' }), OP);
    expect(r.given).toEqual({ rawPerTB: { lo: 20, hi: 45, source: 'vendor quote, 2026' } });
    expect(r.notes).toEqual(['1 of 9 figures carry a range into the band.']);
  });
  it('accept the ends in either order, and give a source when none is entered', () => {
    expect(onPremRangeInputs(page({ [opLoId('usable')]: 90, [opHiId('usable')]: 70 }), OP).given).toEqual({ usable: { lo: 70, hi: 90, source: 'entered on the page; no source given' } });
  });
  it('leave a figure fixed, and say why, when an end is missing, invalid or the value is outside', () => {
    const r = onPremRangeInputs(
      page({
        [opLoId('headroom')]: 10,
        [opLoId('usable')]: 0,
        [opHiId('usable')]: 90,
        [opLoId('supportPct')]: 12,
        [opHiId('supportPct')]: 15,
      }),
      OP,
    );
    expect(r.given).toEqual({});
    expect(r.notes).toEqual([
      'No figure has a range yet; the on-prem band has no width.',
      'Usable share (%): 0–90 is not a valid range for this figure; fixed at the value entered.',
      'Headroom (%): give both ends, or neither; fixed at the value entered.',
      'Support (% a year): 12–15 does not contain the value entered, 10; fixed at it.',
    ]);
  });
  it('draw the second copy from three points when unsure', () => {
    expect(onPremRangeInputs(page({ [OP_UNSURE_COPY]: true }), OP).given).toEqual({ secondCopy: { lo: 0, hi: 1, source: 'entered on the page; no source given' } });
  });
  it('are ignored until "Give a range" is ticked', () => {
    expect(onPremRangeInputs({ cmp: 'build', opRanges: false, [opLoId('rawPerTB')]: 20, [opHiId('rawPerTB')]: 45 }, OP)).toEqual({ given: {}, notes: [] });
  });
});

describe('lax and conservative', () => {
  it('are the cheaper and the dearer end, priced on the stored volume', () => {
    const given = onPremGiven(
      {
        rawPerTB: { lo: 20, hi: 45, source: 'a' },
        usable: { lo: 70, hi: 90, source: 'b' },
        refreshYears: { lo: 3, hi: 7, source: 'c' },
      },
      OP,
      stored,
    );
    const total = (k: keyof OnPremValues, x: number) => onPrem({ ...OP, [k]: x }, stored).equivalents.total;
    // A dearer disk costs more; a larger usable share less.
    expect(given.rawPerTB).toEqual({ lax: 20, conservative: 45, source: 'a' });
    expect(given.usable).toEqual({ lax: 90, conservative: 70, source: 'b' });
    // The refresh period goes whichever way the model prices it.
    const r = given.refreshYears;
    expect(r && total('refreshYears', r.lax) <= total('refreshYears', r.conservative)).toBe(true);
  });
});

describe('source fields', () => {
  const src = groupFields(LAB_GROUPS).find((f) => f.id === opSrcId('rawPerTB')) as TextField;
  it('keep text, without control characters, within their length', () => {
    expect(cleanText(src, '  vendor\tquote ')).toBe('vendor quote');
    expect(cleanText(src, 'x'.repeat(500))).toHaveLength(160);
  });
  it('drop any run of twelve or more digits, which could be an account ID (CLAUDE.md rule 1)', () => {
    // Built at run time, so no 12-digit literal sits in the repo (check:repo).
    expect(cleanText(src, `quote ${'7'.repeat(12)} from IT`)).toBe('quote  from IT');
    expect(cleanText(src, 'PO 12345678901')).toBe('PO 12345678901');
  });
});
