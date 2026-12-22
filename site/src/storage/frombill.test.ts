// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** "From your bill" (#52): the fit in the rail's terms, and what "Use these inputs" sets. */
import { describe, expect, it } from 'vitest';
import { fitBill, labParamsFromPage, simLab, syntheticBill } from '@lading/model';
import { PRESETS, rateFile, rates } from './data.ts';
import { fitSummary, fitValues, inputText, notDeterminedText, pageGrid, rangeText, replayHtml, replaySummary } from './frombill.ts';

const genomics = PRESETS.find((p) => p.id === 'genomics');
if (!genomics) throw new Error('no genomics preset');

describe('the fit in the rail’s terms', () => {
  it('takes its bounds and steps from the storage rail, in model units', () => {
    const g = pageGrid();
    expect(g.backlog).toEqual({ min: 0, max: 1000, step: 1 });
    expect(g.tbYr).toEqual({ min: 1, max: 200, step: 1 });
    expect(g.growth).toEqual({ min: 0, max: 1, step: 0.05 });
    expect(g.reread).toEqual({ min: 0, max: 1, step: 0.01 });
    expect(g.derived?.max).toBe(0.8);
  });

  it('writes values and ranges the way the rail does, with enough digits to tell a range’s ends apart', () => {
    expect(inputText('backlog', 100)).toBe('100 TB');
    expect(inputText('reread', 0.1)).toBe('10%');
    expect(inputText('ws', 0.075)).toBe('7.5%');
    expect(inputText('objKB', 1048576)).toBe('1 GB');
    expect(inputText('objKB', 64)).toBe('64 KB');
    expect(inputText('daYears', 2)).toBe('2 years');
    expect(rangeText('backlog', 99.96, 100.04)).toBe('99.96 TB to 100.04 TB');
    expect(rangeText('tbYr', 38, 42)).toBe('38 TB to 42 TB');
    expect(rangeText('growth', 0, 0.012)).toBe('0% to 1%');
    expect(rangeText('objKB', 1048576, 1048576)).toBe('—');
  });

  it('puts the fitted inputs and the second copy on the rail in page units, and names what it left', () => {
    const truth = { ...labParamsFromPage(genomics.lab), replica: true };
    const rows = syntheticBill(simLab(truth, rates), 'cs', rates, rateFile, '2025-01', 24).map((r) => ({ ...r, charge: 'usage' }));
    const fit = fitBill(rows, rates, rateFile, { base: truth, grid: pageGrid(), baseName: 'the Genomics preset’s' });
    const v = fitValues(fit);
    expect(v['replica']).toBe(true);
    expect(v['backlog']).toBe(100);
    expect(v['tbYr']).toBe(40);
    expect(v['cold']).toBe(80);
    expect(v['reread']).toBe(10);
    expect(v['derived']).toBe(40);
    // Nothing a bill does not show goes on the rail.
    for (const k of ['ratio', 'expire', 'hold', 'campus', 'edp', 'ppa']) expect(v).not.toHaveProperty(k);
    const base = `the ${genomics.name} preset’s`;
    const label = genomics.source === 'illustrative' ? ', which are illustrative' : `, from ${genomics.source}`;
    expect(notDeterminedText(fit, base)).toContain(`Not shown by this bill, so left at ${base} values${label}: `);
    expect(notDeterminedText(fit, base)).toContain('CargoShip compression');
    expect(notDeterminedText(fit, 'this page’s')).toContain('left at this page’s values, as entered: ');
    expect(fitSummary(fit)).toMatch(/^Measured from the bill, Jan 2025 to Dec 2026 \(24 months\), mostly in Glacier Instant Retrieval and Deep Archive/);
    expect(replayHtml(fit).match(/<tr>/g)).toHaveLength(25);
  });

  it('says the first month is billed for part of it where the data arrived during it (#123)', () => {
    const general = PRESETS.find((p) => p.id === 'general');
    if (!general) throw new Error('no general preset');
    const truth = { ...labParamsFromPage(general.lab), replica: false, backlog: 8, tbYr: 8 };
    const rows = syntheticBill(simLab(truth, rates), 'std', rates, rateFile, '2025-01', 12).map((r) => ({
      ...r,
      charge: 'usage',
      ...(r.month === '2025-01' && r.unit === 'GB-Mo' ? { quantity: r.quantity / 2, cost: r.cost / 2 } : {}),
    }));
    const fit = fitBill(rows, rates, rateFile, { base: { ...truth, backlog: 50, tbYr: 20 }, grid: pageGrid() });
    expect(fitValues(fit)['backlog']).toBe(8);
    expect(replaySummary(fit)).toMatch(/It is within 0\.\d% of it in every month after the first; the first, billed for only part of the month, reads \+\d+%\.$/);
  }, 30_000);
});
