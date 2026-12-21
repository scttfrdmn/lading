// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * A fit to a bill as the page keeps it (#120): its ranges in the bands, and its round
 * trips through the URL and the settings file, alone and as a "Bill N" scenario.
 */
import { describe, expect, it } from 'vitest';
import { fitBill, labParamsFromPage, simLab, syntheticBill, type LabParams } from '@lading/model';
import { billFitFrom, billFitOf, billFitOverrides, billFitSource } from './billfit.ts';
import { PRESETS, rateFile, rates } from './data.ts';
import { fitValues, pageGrid } from './frombill.ts';
import { labReference, PRESET_FIELD_IDS } from './presetvalues.ts';
import { rcPage } from './recompute.ts';
import { labScenario } from './scenario.ts';
import { fromSettings, settingsJson, toSettings, MIGRATIONS } from './settings.ts';
import { fromParams, toParams, type UrlState } from './url.ts';

const genomics = PRESETS.find((p) => p.id === 'genomics');
if (!genomics) throw new Error('no genomics preset');
const truth: LabParams = { ...labParamsFromPage(genomics.lab), replica: true };
const rows = syntheticBill(simLab(truth, rates), 'cs', rates, rateFile, '2025-01', 24).map((r) => ({ ...r, charge: 'usage' }));
const result = fitBill(rows, rates, rateFile, { base: truth, grid: pageGrid() });
const fit = billFitOf(result);

const stateOf = (q: string): UrlState => {
  const s = fromParams(new URLSearchParams(q));
  if (!s) throw new Error('no state');
  return s;
};

describe('a fit as the page keeps it', () => {
  it('holds the bill’s months and, for the inputs the bands draw on, the fitted value and its range: nothing else', () => {
    expect(fit).toMatchObject({ from: '2025-01', to: '2026-12', months: 24 });
    expect(Object.keys(fit).sort()).toEqual(['from', 'months', 'ranges', 'to']);
    // Page units; working set and derived share have no range in the bands, so none is kept.
    expect(fit.ranges.backlog?.base).toBe(100);
    expect(fit.ranges.cold?.base).toBe(80);
    expect(fit.ranges.reread?.base).toBe(10);
    expect(fit.ranges).not.toHaveProperty('ws');
    expect(fit.ranges).not.toHaveProperty('derived');
    for (const [k, r] of Object.entries(fit.ranges)) expect(Math.min(r.lax, r.conservative) <= r.base && r.base <= Math.max(r.lax, r.conservative), k).toBe(true);
    // Cold is cheaper high, as every lax end is the cheaper one.
    expect(fit.ranges.cold?.lax).toBeGreaterThanOrEqual(fit.ranges.cold?.conservative as number);
    expect(billFitSource(fit)).toBe('measured: 90% range of the fit to an S3 bill, Jan 2025 to Dec 2026 (24 months)');
  });

  it('sets the bands’ ranges for each input while it stays at its fitted value, and the default rules once moved', () => {
    const values = { ...labReference('genomics'), ...fitValues(result) };
    const s = labScenario(values, 'genomics', null, {}, fit);
    expect(s.ranges.backlog).toMatchObject({ base: 100, lax: fit.ranges.backlog?.lax, conservative: fit.ranges.backlog?.conservative, source: billFitSource(fit) });
    expect(s.ranges.ratio.source).not.toContain('S3 bill');
    const moved = labScenario({ ...values, backlog: 200 }, 'genomics', null, {}, fit);
    expect(moved.ranges.backlog.source).not.toContain('S3 bill');
    expect(moved.ranges.cold.source).toBe(billFitSource(fit));
    expect(billFitOverrides(null, {})).toEqual({});
  });

  it('reads back only well-formed months and values the rail accepts', () => {
    expect(billFitFrom(JSON.parse(JSON.stringify(fit)))).toEqual(fit);
    expect(billFitFrom({ ...fit, from: '2025-13' })).toBeNull();
    expect(billFitFrom({ ...fit, from: '2027-01' })).toBeNull();
    expect(billFitFrom({ ...fit, months: 0 })).toBeNull();
    expect(billFitFrom({ ...fit, ranges: { tbYr: { lax: 1, base: 5000, conservative: 6000 } } })).toBeNull();
    const mixed = billFitFrom({ ...fit, ranges: { objKB: { lax: 7, base: 7, conservative: 7 }, ws: { lax: 1, base: 2, conservative: 3 }, backlog: fit.ranges.backlog, note: 'R01' } });
    expect(mixed?.ranges).toEqual({ backlog: fit.ranges.backlog });
    expect(billFitFrom('fit')).toBeNull();
  });
});

describe('a fit through the URL and the settings file', () => {
  const values = Object.fromEntries(PRESET_FIELD_IDS.map((k) => [k, { ...labReference('genomics'), ...fitValues(result) }[k] as number | boolean]));
  const bill = { name: 'Bill 1', base: 'genomics', values, scenario: labScenario(values, 'genomics', null, {}, fit), rc: rcPage(stateOf('p=genomics').rc), fit };
  const base = stateOf('p=custom&bp=genomics&backlog=100&tbYr=40');
  const state: UrlState = { ...base, fit, saved: [bill], rows: [...base.rows, { id: 'Bill 1', labs: 2 }] };

  it('round-trips through the URL: the rail’s fit and a Bill N scenario with its own', () => {
    const back = fromParams(new URLSearchParams(toParams(state)));
    expect(back?.fit).toEqual(fit);
    expect(back?.saved).toEqual([bill]);
    expect(back?.rows).toContainEqual({ id: 'Bill 1', labs: 2 });
    // The URL holds months and ranges, no bill line, cost or identifier.
    const text = new URLSearchParams(toParams(state)).toString();
    expect(text).not.toMatch(/(?<![\d.])\d{12}(?!\d)/);
  });

  it('drops a fit that does not read back, and keeps a Bill N scenario as plain values', () => {
    const q = new URLSearchParams(toParams(state));
    q.set('fit', 'not-base64');
    expect(fromParams(q)?.fit).toBeNull();
    const sv = JSON.parse(Buffer.from(q.get('sv') as string, 'base64url').toString()) as Record<string, unknown>[];
    q.set('sv', Buffer.from(JSON.stringify(sv.map((x) => ({ ...x, f: { from: 'x' } })))).toString('base64url'));
    const saved = fromParams(q)?.saved ?? [];
    expect(saved.map((x) => x.name)).toEqual(['Bill 1']);
    expect(saved[0]?.fit).toBeUndefined();
    expect(saved[0]?.scenario.ranges.backlog.source).not.toContain('S3 bill');
    // A Custom N never carries one.
    q.set('sv', Buffer.from(JSON.stringify(sv.map((x) => ({ ...x, n: 'Custom 1' })))).toString('base64url'));
    expect(fromParams(q)?.saved[0]?.fit).toBeUndefined();
  });

  it('round-trips through the settings file, version 2, and reports a fit it could not keep', () => {
    const f = toSettings(state, {}, new Date('2026-12-20T12:00:00Z'));
    expect(f.version).toBe(2);
    expect(f.fit).toEqual(fit);
    expect(f.saved[0]?.fit).toEqual(fit);
    const r = fromSettings(settingsJson(f));
    if (!r.ok) throw new Error(r.error);
    expect(r.state.fit).toEqual(fit);
    expect(r.state.saved).toEqual([bill]);
    expect(r.report.rejected).toEqual([]);
    expect(r.report.unknown).toEqual([]);
    const bad = fromSettings(JSON.stringify({ ...f, fit: { ...fit, ranges: { ...fit.ranges, tbYr: { lax: 1, base: 9999, conservative: 1 } } } }));
    if (!bad.ok) throw new Error(bad.error);
    expect(bad.report.rejected.join(' ')).toMatch(/^fit: kept \d+ of its \d+ ranges/);
  });

  it('migrates a version 1 file, which has no fit', () => {
    const f = toSettings(state, {}) as unknown as Record<string, unknown>;
    const v1: Record<string, unknown> = { ...f, version: 1, saved: [] };
    delete v1['fit'];
    const r = fromSettings(JSON.stringify(v1));
    if (!r.ok) throw new Error(r.error);
    expect(r.report.migratedFrom).toBe(1);
    expect(r.state.fit).toBeNull();
    expect(MIGRATIONS[1]?.({ version: 1 })).toEqual({ version: 1, fit: null });
  });
});
