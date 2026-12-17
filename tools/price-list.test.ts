// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** Price List reading (#23) and the provenance row of SPEC §8 on the committed rate files. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { S3_RATE_KEYS, type RateFile } from '../packages/model/src/index.ts';
import {
  EC2_RESOURCES,
  S3_LINES,
  assumptionErrors,
  csvMeta,
  ec2Lines,
  parseCsvLine,
  pickLine,
  stringifyRates,
  versionFor,
  type Offer,
} from './price-list.ts';

const dim = (rateCode: string, begin: string, end: string, usd: string, unit = 'GB-Mo') => ({
  rateCode,
  description: ` $${usd} per ${unit} `,
  beginRange: begin,
  endRange: end,
  unit,
  pricePerUnit: { USD: usd },
});

function offer(): Offer {
  return {
    offerCode: 'AmazonS3',
    version: '20260101000000',
    publicationDate: '2026-01-01T00:00:00Z',
    products: {
      A: { sku: 'A', attributes: { usagetype: 'TimedStorage-ByteHrs', operation: '' } },
      B: { sku: 'B', attributes: { usagetype: 'Requests-Tier3', operation: 'RestoreObject' } },
      C: { sku: 'C', attributes: { usagetype: 'Requests-Tier3', operation: 'S3-GDATransition' } },
      D: { sku: 'D', attributes: { usagetype: 'Gappy' } },
    },
    terms: {
      OnDemand: {
        A: { 'A.T': { priceDimensions: { x: dim('A.T.2', '51200', 'Inf', '0.0220000000'), y: dim('A.T.1', '0', '51200', '0.0230000000') } } },
        B: { 'B.T': { priceDimensions: { x: dim('B.T.1', '0', 'Inf', '0.0000500000', 'Requests') } } },
        C: { 'C.T': { priceDimensions: { x: dim('C.T.1', '0', 'Inf', '0.0000500000', 'Requests') } } },
        D: { 'D.T': { priceDimensions: { x: dim('D.T.1', '0', '10', '1'), y: dim('D.T.2', '20', 'Inf', '2') } } },
      },
    },
  };
}

describe('pickLine', () => {
  it('reads a tiered line in ascending order with its provenance', () => {
    const l = pickLine(offer(), { serviceCode: 'AmazonS3', region: 'us-east-1', usageType: 'TimedStorage-ByteHrs', tiered: true });
    expect(l).toEqual({
      serviceCode: 'AmazonS3',
      region: 'us-east-1',
      sku: 'A',
      usageType: 'TimedStorage-ByteHrs',
      operation: '',
      unit: 'GB-Mo',
      description: '$0.0230000000 per GB-Mo',
      tiers: [
        { from: 0, to: 51200, price: 0.023, rateCode: 'A.T.1' },
        { from: 51200, to: null, price: 0.022, rateCode: 'A.T.2' },
      ],
      publicationDate: '2026-01-01T00:00:00Z',
      version: '20260101000000',
    });
  });
  it('tells products apart by operation, and refuses an ambiguous match', () => {
    const sel = { serviceCode: 'AmazonS3', region: 'us-east-1', usageType: 'Requests-Tier3' };
    expect(pickLine(offer(), { ...sel, operation: 'S3-GDATransition' }).sku).toBe('C');
    expect(() => pickLine(offer(), sel)).toThrow('2 products match');
    expect(() => pickLine(offer(), { ...sel, usageType: 'Nope' })).toThrow('0 products match');
  });
  it('refuses tiers on an untiered line, and gaps between tiers', () => {
    const sel = { serviceCode: 'AmazonS3', region: 'us-east-1', usageType: 'TimedStorage-ByteHrs' };
    expect(() => pickLine(offer(), sel)).toThrow('2 price dimensions on an untiered line');
    expect(() => pickLine(offer(), { ...sel, usageType: 'Gappy', tiered: true })).toThrow('not contiguous');
  });
});

describe('parseCsvLine', () => {
  it('handles quotes, embedded commas, doubled quotes and empty fields', () => {
    expect(parseCsvLine('"a","b,c","say ""hi""","",x,')).toEqual(['a', 'b,c', 'say "hi"', '', 'x', '']);
    expect(parseCsvLine('"only"')).toEqual(['only']);
  });
  it('throws on a broken record', () => {
    expect(() => parseCsvLine('"open')).toThrow('unterminated');
  });
  it('reads the metadata lines', () => {
    expect(
      csvMeta(['"FormatVersion","v1.0"', '"Disclaimer","x"', '"Publication Date","2026-10-29T17:56:34Z"', '"Version","20261029175634"', '"OfferCode","AmazonEC2"']),
    ).toEqual({ publicationDate: '2026-10-29T17:56:34Z', version: '20261029175634', offerCode: 'AmazonEC2' });
  });
});

describe('versionFor', () => {
  const index = {
    versions: {
      v1: { versionEffectiveBeginDate: '2026-09-01T00:00:00Z', versionEffectiveEndDate: '2026-10-01T00:00:00Z', offerVersionUrl: '' },
      v2: { versionEffectiveBeginDate: '2026-10-01T00:00:00Z', versionEffectiveEndDate: '2026-11-01T00:00:00Z', offerVersionUrl: '' },
      v3: { versionEffectiveBeginDate: '2026-11-01T00:00:00Z', versionEffectiveEndDate: '', offerVersionUrl: '' },
    },
  };
  it('picks the version in effect, with the end of a period exclusive', () => {
    expect(versionFor(index, '2026-10-15')).toBe('v2');
    expect(versionFor(index, '2026-10-01')).toBe('v2');
    expect(versionFor(index, '2027-03-01')).toBe('v3');
    expect(() => versionFor(index, '2026-01-01')).toThrow('0 offer versions');
  });
});

describe('ec2Lines', () => {
  const meta = { publicationDate: 'P', version: 'V', offerCode: 'AmazonEC2' };
  const row = (type: string, vcpu: string, gpu: string, price: string, extra: Record<string, string> = {}) => ({
    TermType: 'OnDemand',
    MarketOption: 'OnDemand',
    Tenancy: 'Shared',
    'Operating System': 'Linux',
    'Pre Installed S/W': 'NA',
    'License Model': 'No License required',
    CapacityStatus: 'Used',
    Unit: 'Hrs',
    'Instance Type': type,
    vCPU: vcpu,
    GPU: gpu,
    PricePerUnit: price,
    SKU: `S-${type}`,
    RateCode: `R-${type}`,
    usageType: `BoxUsage:${type}`,
    operation: 'RunInstances',
    ...extra,
  });
  const rows = EC2_RESOURCES.map((r) => row(r.instanceType, '64', r.per === 'GPU' ? '8' : '', '10.0000000000'));
  it('divides by vCPUs or GPUs from the offer and keeps provenance', () => {
    const lines = ec2Lines([...rows, row('c8g.16xlarge', '64', '', '99', { 'Operating System': 'Windows' })], meta);
    expect(lines.map((l) => l.id)).toEqual(EC2_RESOURCES.map((r) => r.id));
    const c8g = lines[0];
    expect(c8g).toMatchObject({ instanceType: 'c8g.16xlarge', count: 64, price: 10, sku: 'S-c8g.16xlarge', usageType: 'BoxUsage:c8g.16xlarge', operation: 'RunInstances', unit: 'Hrs', publicationDate: 'P', version: 'V' });
    expect(lines.find((l) => l.id === 'h100')?.count).toBe(8);
  });
  it('refuses a missing or duplicated instance type', () => {
    expect(() => ec2Lines(rows.slice(1), meta)).toThrow('c8g.16xlarge: 0 on-demand rows');
    expect(() => ec2Lines([...rows, rows[0] as Record<string, string>], meta)).toThrow('c8g.16xlarge: 2 on-demand rows');
  });
});

const ROOT = new URL('..', import.meta.url).pathname;
const files = ['rates/us-east-1.json', 'rates/reference/us-east-1.json'].map(
  (f) => [f, JSON.parse(readFileSync(ROOT + f, 'utf8')) as RateFile] as const,
);

describe.each(files)('%s (SPEC §8 rate provenance)', (_f, file) => {
  it('carries SKU, usage type, operation, unit, tiers and publication date from a listed offer on every rate', () => {
    const offers = new Map(file.offers.map((o) => [`${o.serviceCode}/${o.region}/${o.version}`, o]));
    // Every key, except lines AWS added after a past build date, which are listed as absent (#95).
    if (file.absent) expect(file.asOf, 'absent lines in a current build').toBeDefined();
    expect(Object.keys(file.s3)).toEqual(S3_RATE_KEYS.filter((k) => !file.absent?.includes(k)));
    const all = [...Object.entries(file.s3), ...file.ec2.map((e) => [e.id, e] as const)];
    for (const [k, l] of all) {
      expect(l.sku, k).toMatch(/^[A-Z0-9]{16}$/);
      expect(l.usageType, k).not.toBe('');
      expect(typeof l.operation, k).toBe('string');
      expect(l.unit, k).not.toBe('');
      const o = offers.get(`${l.serviceCode}/${l.region}/${l.version}`);
      expect(o?.publicationDate, k).toBe(l.publicationDate);
    }
    for (const [k, l] of Object.entries(file.s3)) {
      const sel = S3_LINES[k as keyof typeof S3_LINES];
      expect([l.serviceCode, l.region, l.usageType], k).toEqual([sel.serviceCode, sel.region, sel.usageType]);
      for (const t of l.tiers) expect(t.rateCode.startsWith(`${l.sku}.`), k).toBe(true);
    }
    for (const e of file.ec2) expect(e.rateCode.startsWith(`${e.sku}.`), e.id).toBe(true);
  });
  it('still meets the model assumptions, and is written in the stable form', () => {
    expect(assumptionErrors(file.s3)).toEqual([]);
    expect(readFileSync(ROOT + _f, 'utf8')).toBe(stringifyRates(file));
  });
});
