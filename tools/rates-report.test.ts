// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** The old → new rates report (#24, #26). */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { RateFile, SpotFile } from '../packages/model/src/index.ts';
import { report } from './rates-report.ts';

const ROOT = new URL('..', import.meta.url).pathname;
const read = <T>(f: string) => JSON.parse(readFileSync(ROOT + f, 'utf8')) as T;
const current = read<RateFile>('rates/us-east-1.json');
const spot = read<SpotFile>('rates/spot.json');
// One price line per S3 tier and per EC2 instance.
const LINES = Object.values(current.s3).reduce((n, l) => n + l.tiers.length, 0) + current.ec2.length;

describe('rates report', () => {
  it('says so when nothing changed', () => {
    const r = report(current, current, spot);
    expect(r).toMatchObject({ changed: false, pricesChanged: false });
    expect(r.markdown).toContain('**No change.**');
    expect(r.markdown).toContain(`0 of ${LINES} price lines changed.`);
  });
  it('lists every changed line, and the presets it moves', () => {
    const next = structuredClone(current);
    (next.s3.gir.tiers[0] as { price: number }).price = 0.0044;
    (next.ec2[0] as { price: number }).price = 2.8;
    next.offers = next.offers.map((o) => (o.serviceCode === 'AmazonS3' ? { ...o, version: '20270101000000', publicationDate: '2027-01-01T00:00:00Z' } : o));
    const r = report(current, next, spot);
    expect(r).toMatchObject({ changed: true, pricesChanged: true });
    expect(r.markdown).toContain('| `gir` | AmazonS3 TimedStorage-GIR-ByteHrs | GB-Mo | 0.004 | 0.0044 | +10.00 % |');
    expect(r.markdown).toContain('| `c8g` | AmazonEC2 BoxUsage:c8g.16xlarge (64 vCPU) | Hrs | 2.55232 | 2.8 | +9.70 % |');
    expect(r.markdown).toContain(`2 of ${LINES} price lines changed; unchanged lines are not listed.`);
    expect(r.markdown).toContain('| AmazonS3 | us-east-1 | 20261214230727 (2026-12-14) | 20270101000000 (2027-01-01) |');
    // CargoShip keeps archives in GIR, so its total moves; S3 Standard does not.
    expect(r.markdown).toMatch(/\| Cryo-EM \| CargoShip \| \$[\d,]+ \(\+[\d.]+ %\)/);
    expect(r.markdown).toMatch(/\| Cryo-EM \| S3 Standard \| \$[\d,]+ \(0\)/);
  });
  it('reports a line added to the rate file as new, not as a crash', () => {
    const old = structuredClone(current);
    delete (old.s3 as Partial<RateFile['s3']>).sia;
    const r = report(old, current, spot);
    expect(r).toMatchObject({ changed: true, pricesChanged: true });
    expect(r.markdown).toContain('| `sia` | AmazonS3 TimedStorage-SIA-ByteHrs (new line) | GB-Mo | — | 0.0125 | added |');
    expect(r.markdown).toContain(`1 of ${LINES} price lines changed; unchanged lines are not listed.`);
  });
  it('reports new offer versions with no price change as such', () => {
    const next = structuredClone(current);
    next.offers = next.offers.map((o) => ({ ...o, publicationDate: '2027-01-01T00:00:00Z' }));
    const r = report(current, next, spot);
    expect(r).toMatchObject({ changed: true, pricesChanged: false });
    expect(r.markdown).toContain('**New offer versions, no price change.**');
  });
});
