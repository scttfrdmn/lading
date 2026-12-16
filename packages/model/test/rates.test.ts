// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Rate files into the model (#24): the pinned reference rates reproduce the reference
 * artifact's RATE and RES tables, and line items carry their Price List provenance.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CARGOSHIP_CHUNK_MB,
  labParamsFromPage,
  lineItems,
  resources,
  s3Rates,
  simLab,
  spotSnapshot,
  type RateFile,
  type Resource,
  type S3Rates,
  type SpotFile,
} from '../src/index.ts';
import { currentRateFile, referenceRateFile, referenceRates, referenceResources, spotFile } from './rates.ts';

const tables = JSON.parse(readFileSync(new URL('../../../fixtures/golden/tables.json', import.meta.url), 'utf8')) as {
  RATE: Record<string, unknown>;
  RES: Resource[];
};

describe('pinned reference rates', () => {
  it('equal the reference artifact’s RATE on every key the model reads', () => {
    const keys = ['std', 'stdTiers', 'ia', 'aia', 'gir', 'da', 'girRet', 'daRet', 'mon', 'putStd', 'putGir', 'xfer', 'chunkMB'] as const;
    for (const k of keys) expect(referenceRates[k], k).toEqual(tables.RATE[k]);
    expect(CARGOSHIP_CHUNK_MB).toBe(tables.RATE.chunkMB);
  });
  it('price the lines the reference priced with another line’s rate the same way', () => {
    // The reference used putStd for IT PUTs and da for the second copy; both have their own lines now.
    expect(referenceRates.putIt).toBe(referenceRates.putStd);
    expect(referenceRates.replicaDa).toBe(referenceRates.da);
  });
  it('equal the reference’s RES with the 2026-10-12 Spot snapshot', () => {
    expect(referenceResources).toEqual(tables.RES);
  });
  it('read the rates of the page’s own reference sheet from the same offers', () => {
    const p = (k: keyof RateFile['s3']) => referenceRateFile.s3[k].tiers[0]?.price;
    for (const k of ['gfr', 'zia', 'xz', 'daRetBulk', 'gfrRet', 'iaRet', 'getStd', 'toDa'] as const) expect(p(k), k).toBe(tables.RATE[k]);
  });
});

describe('s3Rates and resources', () => {
  it('build from the current rate file too', () => {
    const r = s3Rates(currentRateFile);
    for (const [k, v] of Object.entries(r)) if (k !== 'refs' && k !== 'stdTiers') expect(Number.isFinite(v), k).toBe(true);
    expect(resources(currentRateFile, spotFile).map((x) => x.id)).toEqual(tables.RES.map((x) => x.id));
  });
  it('refuse a tiered line where the model takes one price', () => {
    const f = structuredClone(referenceRateFile);
    f.s3.ia.tiers.push({ from: 1, to: null, price: 1, rateCode: 'x' });
    (f.s3.ia.tiers[0] as { to: number | null }).to = 1;
    expect(() => s3Rates(f)).toThrow('ia: 2 tiers');
  });
  it('take the newest Spot snapshot unless a date is given', () => {
    const two: SpotFile = { ...spotFile, snapshots: [{ ...(spotFile.snapshots[0] as SpotFile['snapshots'][number]), asOf: '2027-01-05' }, ...spotFile.snapshots] };
    expect(spotSnapshot(two).asOf).toBe('2027-01-05');
    expect(spotSnapshot(two, '2026-10-12').asOf).toBe('2026-10-12');
    expect(() => spotSnapshot(two, '2020-01-01')).toThrow('no Spot snapshot for 2020-01-01');
    const gap = structuredClone(spotFile);
    delete (gap.snapshots[0] as SpotFile['snapshots'][number]).prices['p5.48xlarge'];
    expect(() => resources(referenceRateFile, gap)).toThrow('no Spot entry for p5.48xlarge');
  });
});

describe('line provenance (SPEC §4.2)', () => {
  const p = labParamsFromPage({
    backlog: 100, cold: 50, tbYr: 50, years: 5, objKB: 102400, ratio: 1.5, reread: 10, derived: 30, expire: 12,
    daYears: 2, hold: 2, campus: 100, edp: 0, ppa: 0, growth: 0, dup: 0, ws: 10,
  });
  const r = simLab({ ...p, replica: true }, referenceRates);
  const by = new Map(r.lines.map((l) => [l.line, l]));
  const want: Record<string, [string, string, string]> = {
    'std.storage.t1': ['AmazonS3', 'TimedStorage-ByteHrs', ''],
    'std.storage.t3': ['AmazonS3', 'TimedStorage-ByteHrs', ''],
    'std.put': ['AmazonS3', 'Requests-Tier1', ''],
    'std.replica.storage': ['AmazonS3GlacierDeepArchive', 'USW2-TimedStorage-GDA-ByteHrs', ''],
    'std.replica.transfer': ['AWSDataTransfer', 'USE1-USW2-AWS-Out-Bytes', ''],
    'it.fa.storage.t1': ['AmazonS3', 'TimedStorage-INT-FA-ByteHrs', ''],
    'it.ia.storage': ['AmazonS3', 'TimedStorage-INT-IA-ByteHrs', ''],
    'it.aia.storage': ['AmazonS3', 'TimedStorage-INT-AIA-ByteHrs', ''],
    'it.monitoring': ['AmazonS3', 'Monitoring-Automation-INT', ''],
    'it.put': ['AmazonS3', 'Requests-INT-Tier1', ''],
    'it.replica.storage': ['AmazonS3GlacierDeepArchive', 'USW2-TimedStorage-GDA-ByteHrs', ''],
    'cs.gir.storage': ['AmazonS3', 'TimedStorage-GIR-ByteHrs', ''],
    'cs.da.storage': ['AmazonS3GlacierDeepArchive', 'TimedStorage-GDA-ByteHrs', ''],
    'cs.gir.retrieval': ['AmazonS3', 'Retrieval-GIR', ''],
    'cs.ws.retrieval': ['AmazonS3', 'Retrieval-GIR', ''],
    'cs.da.retrieval': ['AmazonS3GlacierDeepArchive', 'Standard-Retrieval-Bytes', 'DeepArchiveRestoreObject'],
    'cs.put': ['AmazonS3', 'Requests-GIR-Tier1', ''],
    'cs.replica.transfer': ['AWSDataTransfer', 'USE1-USW2-AWS-Out-Bytes', ''],
  };
  it('names the Price List line behind every billed S3 line', () => {
    for (const [id, [serviceCode, usageType, operation]] of Object.entries(want))
      expect(by.get(id), id).toMatchObject({ serviceCode, usageType, operation });
  });
  it('names none for the naive, campus and model-derived lines', () => {
    for (const l of r.lines)
      if (l.approach === 'naive' || l.approach === 'campus' || l.line === 'it.rewarm' || l.line === 'it.ws.rewarm')
        expect(l.serviceCode, l.line).toBeUndefined();
      else expect(l.serviceCode, l.line).toBeDefined();
  });
  it('carries it into the line items', () => {
    const items = lineItems(r).filter((i) => i.line === 'cs.da.retrieval');
    expect(items.length).toBeGreaterThan(0);
    for (const i of items) expect([i.serviceCode, i.usageType, i.operation]).toEqual(want['cs.da.retrieval']);
  });
  it('leaves the totals alone: rates without provenance give the same bill', () => {
    const bare: S3Rates = { ...referenceRates };
    delete bare.refs;
    const q = simLab({ ...p, replica: true }, bare);
    for (const a of ['naive', 'std', 'it', 'cs', 'campus'] as const) expect(q[a].total, a).toBe(r[a].total);
    expect(q.lines.every((l) => l.serviceCode === undefined)).toBe(true);
  });
});
