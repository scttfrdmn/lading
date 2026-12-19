// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** Bill lines → roles in the storage model (#50). */
import { describe, expect, it } from 'vitest';
import { classifyUsage, DETERMINES, NOT_IN_BILL, RATE_ROLES, S3_RATE_KEYS, splitPrefix } from '../src/index.ts';
import { currentRateFile as file } from './rates.ts';

describe('classifyUsage', () => {
  it('gives every rate line its own role, under its own name', () => {
    for (const k of S3_RATE_KEYS) {
      const l = file.s3[k];
      const c = classifyUsage({ serviceCode: l.serviceCode, usageType: l.usageType, operation: l.operation }, file);
      expect(c.role, k).toEqual(RATE_ROLES[k]);
    }
  });

  it('reads the Region off the prefix, and us-east-1 as no prefix', () => {
    expect(splitPrefix('USW2-TimedStorage-ByteHrs')).toEqual({ prefix: 'USW2', base: 'TimedStorage-ByteHrs' });
    expect(splitPrefix('TimedStorage-ByteHrs')).toEqual({ prefix: '', base: 'TimedStorage-ByteHrs' });
    expect(classifyUsage({ usageType: 'USW2-TimedStorage-GDA-ByteHrs' }, file)).toMatchObject({ role: { kind: 'storage', cls: 'da' }, prefix: 'USW2' });
    expect(classifyUsage({ usageType: 'TimedStorage-INT-AIA-ByteHrs' }, file)).toMatchObject({ role: { kind: 'storage', cls: 'itAia' }, prefix: '' });
  });

  it('tells transfer between Regions by both ends', () => {
    expect(classifyUsage({ usageType: file.s3.xfer.usageType }, file)).toMatchObject({ role: { kind: 'transfer' }, prefix: 'USE1', to: 'USW2' });
  });

  it('tells a Deep Archive restore from a Glacier Flexible Retrieval one by service and operation', () => {
    const da = file.s3.daRet,
      gfr = file.s3.gfrRet;
    expect(da.usageType).toBe(gfr.usageType);
    expect(classifyUsage({ serviceCode: da.serviceCode, usageType: da.usageType, operation: da.operation }, file).role).toEqual({ kind: 'retrieval', cls: 'da', tier: 'standard' });
    expect(classifyUsage({ serviceCode: gfr.serviceCode, usageType: gfr.usageType, operation: gfr.operation }, file).role).toEqual({ kind: 'retrieval', cls: 'gfr', tier: 'standard' });
  });

  it('calls anything else S3 bills other, so it stays in the observed total', () => {
    expect(classifyUsage({ serviceCode: 'AmazonS3', usageType: 'DataTransfer-Out-Bytes' }, file).role).toEqual({ kind: 'other' });
  });
});

describe('what the bill determines', () => {
  it('names each input once, either determined by a line or left at its preset', () => {
    const named = DETERMINES.flatMap((d) => d.inputs);
    expect(new Set(named).size).toBe(named.length);
    for (const k of NOT_IN_BILL) expect(named).not.toContain(k);
  });
});
