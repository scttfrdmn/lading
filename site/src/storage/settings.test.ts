// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** The settings file (#48): round trip, checks, reports, rates and migration. */
import { describe, expect, it } from 'vitest';
import { rateFile, spot } from './data.ts';
import { SETTINGS_VERSION, fromSettings, migrate, settingsJson, toSettings, type SettingsFile } from './settings.ts';
import { fromParams, type UrlState } from './url.ts';

const stateOf = (q: string): UrlState => {
  const s = fromParams(new URLSearchParams(q));
  if (!s) throw new Error('no state');
  return s;
};
const SAVED = 'sv=' + Buffer.from(JSON.stringify([{ n: 'Custom 1', b: 'genomics', v: { tbYr: 80, cold: 70, enterprise: true }, rc: { res: 'c8g', count: 32, hours: 6, gb: 100, p1: 40, decay: 60, horizon: 5, spot: true } }])).toString('base64url');
const STATE = stateOf(`p=custom&bp=genomics&tbYr=60&opRawPerTB=40&cmp=build&fxSeed=77&fxConf=90&pfEnterprise=1&res=h100&count=8&open=data,fxadv&rows=general:3,Custom%201:2&tv=cs&tm=cost&${SAVED}`);
const TOTALS = { naive: 1000, std: 800, it: 600, cs: 400, campus: 0 };
const file = (s = STATE) => toSettings(s, TOTALS, new Date('2026-12-15T12:00:00Z'));
const load = (f: unknown) => fromSettings(typeof f === 'string' ? f : JSON.stringify(f));

describe('settings file', () => {
  it('writes every value, the rate offers it was made against, and the totals', () => {
    const f = file();
    expect(f).toMatchObject({ format: 'lading-settings', version: SETTINGS_VERSION, model: 'storage', made: '2026-12-15', totals: TOTALS });
    expect(f.preset).toMatchObject({ picker: 'custom', base: 'genomics' });
    expect(f.preset.source.length).toBeGreaterThan(0);
    expect(f.rates.offers).toHaveLength(rateFile.offers.length);
    expect(f.rates.spot).toBe(spot.asOf);
    // Every field, not only the ones that differ: a blank on-prem figure is null.
    expect(f.values.lab['tbYr']).toBe(60);
    expect(f.values.lab['backlog']).toBeTypeOf('number');
    expect(f.values.lab['opUsable']).toBeNull();
    expect(f.values.fixed['fxSeed']).toBe(77);
    expect(f.rows).toEqual([
      { id: 'general', labs: 3 },
      { id: 'Custom 1', labs: 2 },
    ]);
    expect(f.saved[0]).toMatchObject({ name: 'Custom 1', base: 'genomics', rc: { res: 'c8g', spot: true } });
    expect(settingsJson(f)).not.toMatch(/\b\d{12}\b/);
    // Totals are written to the cent.
    expect(toSettings(STATE, { cs: 9419.161840941171 }).totals).toEqual({ cs: 9419.16 });
  });

  it('reads back to the same state, with nothing to report', () => {
    const r = load(settingsJson(file()));
    if (!r.ok) throw new Error(r.error);
    expect(r.state).toEqual(STATE);
    expect(r.report).toMatchObject({ migratedFrom: null, unknown: [], rejected: [], rates: [], totals: TOTALS, made: '2026-12-15' });
  });

  it('reports fields it does not know, and values a field refuses', () => {
    const f = file() as SettingsFile & Record<string, unknown>;
    f['note'] = 'for the R01 budget';
    (f.values.lab as Record<string, unknown>)['colour'] = 'blue';
    f.values.lab['tbYr'] = 99999;
    f.values.lab['objKB'] = 7;
    f.values.lab['replica'] = 'yes';
    f.values.rc['res'] = 'z99';
    f.rows.push({ id: 'nowhere', labs: 2 });
    f.open.push('bogus');
    const r = load(f);
    if (!r.ok) throw new Error(r.error);
    expect(r.report.unknown).toEqual(['note', 'values.lab.colour']);
    expect(r.report.rejected).toEqual(
      expect.arrayContaining([
        'values.lab.tbYr: 99999 is outside what the field accepts; used 40',
        'values.lab.objKB: 7 is outside what the field accepts; used 1048576',
        'values.lab.replica: "yes" is outside what the field accepts; used false',
        'values.rc.res: "z99" is outside what the field accepts; used "c8g"',
        'open: "bogus" is not a group here; left out',
      ]),
    );
    expect(r.report.rejected.some((x) => x.startsWith('rows: kept general:3,Custom 1:2;'))).toBe(true);
    // Everything else is as written.
    expect(r.state.fixed['fxSeed']).toBe(77);
    expect(r.state.rows).toEqual(STATE.rows);
  });

  it('says which rates a file was made against when they differ from the page’s', () => {
    const f = file();
    f.rates.offers = f.rates.offers.map((o) => (o.serviceCode === 'AmazonS3' && o.region === 'us-east-1' ? { ...o, publicationDate: '2026-10-15T00:00:00Z' } : o));
    f.rates.spot = '2026-01-01';
    const r = load(f);
    if (!r.ok) throw new Error(r.error);
    const s3 = rateFile.offers.find((o) => o.serviceCode === 'AmazonS3' && o.region === 'us-east-1');
    expect(r.report.rates).toEqual([
      { what: 'AmazonS3 us-east-1', was: '2026-10-15T00:00:00Z', now: s3?.publicationDate },
      { what: 'Spot snapshot', was: '2026-01-01', now: spot.asOf },
    ]);
  });

  it('refuses what is not a settings file of this version or older', () => {
    expect(load('{not json')).toEqual({ ok: false, error: 'This file is not JSON.' });
    expect(load({ format: 'something-else', version: 1 })).toMatchObject({ ok: false, error: expect.stringContaining('not a lading settings file') });
    expect(load({ ...file(), version: SETTINGS_VERSION + 1 })).toMatchObject({ ok: false, error: expect.stringContaining('written by a newer lading') });
    expect(load({ ...file(), version: 0 })).toMatchObject({ ok: false, error: 'The file has no valid "version".' });
    expect(load({ ...file(), model: 'gpu' })).toMatchObject({ ok: false, error: expect.stringContaining('"gpu" model') });
  });

  it('migrates older versions one step at a time', () => {
    // A stand-in history: version 1 named the picker "domain"; 2 moved the seed under "bands".
    const steps = {
      1: (f: Record<string, unknown>) => ({ ...f, picker: f['domain'], domain: undefined }),
      2: (f: Record<string, unknown>) => ({ ...f, bands: { seed: f['seed'] }, seed: undefined }),
    };
    expect(migrate({ version: 1, domain: 'genomics', seed: 5 }, 1, 3, steps)).toEqual({ version: 3, picker: 'genomics', domain: undefined, bands: { seed: 5 }, seed: undefined });
    expect(() => migrate({ version: 1 }, 1, 3, { 1: steps[1] })).toThrow('no migration from version 2');
    // The current version needs none.
    expect(migrate({ version: SETTINGS_VERSION }, SETTINGS_VERSION)).toEqual({ version: SETTINGS_VERSION });
  });
});
