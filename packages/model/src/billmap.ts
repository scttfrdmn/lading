// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Which lines of an S3 bill tell the storage model what (#50). A bill line is a usage
 * type and an operation, with a quantity and a cost for a month. This module names the
 * role each S3 line plays, and the model inputs each role can determine or bound. The
 * billing parser (#51) is generic and knows nothing of these roles; the fit (#52) uses them.
 *
 * Usage-type names come from the Price List offer in the rate file (rates/us-east-1.json),
 * not typed from memory. A bill's usage types carry a Region prefix outside us-east-1
 * (`USW2-TimedStorage-ByteHrs`), as the Price List's do. Until a real export has been
 * checked against them (#50), the names are the Price List's.
 */
import type { RateFile, S3RateKey } from './ratefile.ts';

/** The storage classes and Intelligent-Tiering tiers a bill can hold bytes in. */
export type BillClass = 'std' | 'itFa' | 'itIa' | 'itAia' | 'itAa' | 'itDaa' | 'gir' | 'da' | 'gfr' | 'sia' | 'zia' | 'xz';

export type BillRole =
  | { kind: 'storage'; cls: BillClass }
  | { kind: 'put'; cls: 'std' | 'it' | 'gir' }
  | { kind: 'get' }
  | { kind: 'transition'; to: 'da' }
  | { kind: 'retrieval'; cls: 'gir' | 'da' | 'gfr' | 'sia' | 'zia' | 'xz'; tier?: 'standard' | 'bulk' }
  | { kind: 'monitoring' }
  | { kind: 'transfer'; between: 'regions' }
  | { kind: 'other' };

/** The role of each rate line the model prices, keyed as in the rate file. */
export const RATE_ROLES: Record<S3RateKey, BillRole> = {
  std: { kind: 'storage', cls: 'std' },
  itFa: { kind: 'storage', cls: 'itFa' },
  ia: { kind: 'storage', cls: 'itIa' },
  aia: { kind: 'storage', cls: 'itAia' },
  gir: { kind: 'storage', cls: 'gir' },
  da: { kind: 'storage', cls: 'da' },
  itAa: { kind: 'storage', cls: 'itAa' },
  itDaa: { kind: 'storage', cls: 'itDaa' },
  gfr: { kind: 'storage', cls: 'gfr' },
  zia: { kind: 'storage', cls: 'zia' },
  xz: { kind: 'storage', cls: 'xz' },
  sia: { kind: 'storage', cls: 'sia' },
  girRet: { kind: 'retrieval', cls: 'gir' },
  iaRet: { kind: 'retrieval', cls: 'sia' },
  ziaRet: { kind: 'retrieval', cls: 'zia' },
  xzRet: { kind: 'retrieval', cls: 'xz' },
  gfrRet: { kind: 'retrieval', cls: 'gfr', tier: 'standard' },
  gfrRetBulk: { kind: 'retrieval', cls: 'gfr', tier: 'bulk' },
  daRet: { kind: 'retrieval', cls: 'da', tier: 'standard' },
  daRetBulk: { kind: 'retrieval', cls: 'da', tier: 'bulk' },
  mon: { kind: 'monitoring' },
  putStd: { kind: 'put', cls: 'std' },
  putIt: { kind: 'put', cls: 'it' },
  getStd: { kind: 'get' },
  putGir: { kind: 'put', cls: 'gir' },
  toDa: { kind: 'transition', to: 'da' },
  xfer: { kind: 'transfer', between: 'regions' },
  replicaDa: { kind: 'storage', cls: 'da' },
  xferMpr: { kind: 'transfer', between: 'regions' },
  replicaStd: { kind: 'storage', cls: 'std' },
};

/** A Region prefix: three or four capitals and a digit, then a hyphen (`USW2-`). */
const PREFIX = /^([A-Z]{2,4}\d)-/;
/**
 * Transfer between Regions: `USE1-USW2-AWS-Out-Bytes`, `USE1-USW2-MultipathResilience-Out-Bytes`,
 * from one Region prefix to another.
 */
const BETWEEN = /^([A-Z]{2,4}\d)-([A-Z]{2,4}\d)-.+-(?:Out|In)-Bytes$/;

export type Classified = {
  role: BillRole;
  /** The Region prefix of the line, '' for us-east-1, whose S3 usage types carry none. */
  prefix: string;
  /** For transfer between Regions, the destination prefix. */
  to?: string;
  /** The rate line it matches with the prefix taken off, if any. */
  key?: S3RateKey;
};

/** The usage type with its Region prefix taken off, and the prefix. */
export function splitPrefix(usageType: string): { prefix: string; base: string } {
  const m = PREFIX.exec(usageType);
  return m && !BETWEEN.test(usageType) ? { prefix: m[1] as string, base: usageType.slice(m[0].length) } : { prefix: '', base: usageType };
}

/** A bill line's identity: the service, usage type and operation it was billed under. */
export type BillLineId = { serviceCode?: string; usageType: string; operation?: string };

/**
 * The role of one bill line. It matches the rate file's lines on service where the bill
 * names one, usage type with the Region prefix taken off, and operation where both name
 * one. Deep Archive's restore and Glacier Flexible Retrieval's share a usage type and
 * differ in service and operation. Anything else S3 bills (egress to the internet,
 * early-deletion fees, inventory, analytics) is `other`: it stays in the observed total,
 * so the replay shows what the model leaves out.
 */
export function classifyUsage(line: BillLineId, file: Pick<RateFile, 's3'>): Classified {
  const { usageType } = line;
  const operation = line.operation ?? '';
  const between = BETWEEN.exec(usageType);
  if (between) {
    const key = (Object.keys(file.s3) as S3RateKey[]).find((k) => file.s3[k].usageType === usageType);
    return { role: { kind: 'transfer', between: 'regions' }, prefix: between[1] as string, to: between[2] as string, ...(key ? { key } : {}) };
  }
  const { prefix, base } = splitPrefix(usageType);
  for (const k of Object.keys(file.s3) as S3RateKey[]) {
    const l = file.s3[k];
    if (RATE_ROLES[k].kind === 'transfer') continue;
    if (splitPrefix(l.usageType).base !== base) continue;
    if (line.serviceCode && line.serviceCode !== l.serviceCode) continue;
    if (l.operation && operation && l.operation !== operation) continue;
    return { role: RATE_ROLES[k], prefix, key: k };
  }
  return { role: { kind: 'other' }, prefix };
}

export type Determines = {
  /** Model inputs, as LabParams keys. */
  inputs: string[];
  /** What in the bill does it. */
  from: string;
  how: string;
  /** Exact from the bill, a bound, or present/absent. */
  strength: 'fit' | 'bound' | 'flag';
};

/** Which bill lines determine which inputs (#50). The page shows it beside a fit. */
export const DETERMINES: Determines[] = [
  {
    inputs: ['backlog', 'tbYr', 'growth'],
    from: 'storage GB-months of every class in the home Region, month by month',
    how: 'the stored total over time: its level in the first month, its slope and its curvature',
    strength: 'fit',
  },
  {
    inputs: ['cold', 'daYears'],
    from: 'the class mix month by month: Standard, Intelligent-Tiering tiers, Glacier Instant Retrieval, Deep Archive',
    how: 'which approach the lab is on; the share in Archive Instant Access or Deep Archive from the start gives the cold backlog; when Deep Archive starts to grow gives the lifecycle age',
    strength: 'fit',
  },
  {
    inputs: ['reread'],
    from: 'Glacier Instant Retrieval retrieval and Deep Archive restore bytes; Intelligent-Tiering Frequent Access beyond what object ages imply',
    how: 'GB retrieved a year against the data older than 90 days; re-warmed bytes for Intelligent-Tiering',
    strength: 'fit',
  },
  {
    inputs: ['objKB'],
    from: 'Intelligent-Tiering monitoring objects against monitored GB; PUT requests against new GB',
    how: 'objects per GB gives the mean size of monitored objects (128 KB and up); PUTs per new GB bounds it from above, since multipart uploads, copies and lists add PUTs',
    strength: 'bound',
  },
  {
    inputs: ['derived'],
    from: 'PUT requests and transfer to a second Region (data arriving) against storage kept, month by month',
    how: 'new data that arrives and then leaves the bill at the expiry age; the age itself stays at the preset (#52: a bill shows data leaving, not why)',
    strength: 'fit',
  },
  {
    inputs: ['ws', 'wsReads'],
    from: 'Intelligent-Tiering Frequent Access held warm; Glacier Instant Retrieval retrieval bytes beyond restores; GET requests',
    how: 'the share kept warm or read in place, at the preset’s reads a year: the bill shows share × reads. In Intelligent-Tiering a working set and re-reads both show as re-warmed bytes, and may not be told apart (#52)',
    strength: 'fit',
  },
  {
    inputs: ['replica'],
    from: 'storage in a second Region and transfer between Regions',
    how: 'present or absent',
    strength: 'flag',
  },
  {
    inputs: ['edp', 'ppa'],
    from: 'EDP and private-rate discount line items',
    how: 'the discount against the list cost of the usage it applies to (#114)',
    strength: 'fit',
  },
];

/** Inputs no bill line determines: they stay at preset values, with their ranges. */
export const NOT_IN_BILL = ['ratio', 'expire', 'expiredShare', 'years', 'hold', 'campus', 'dup'] as const;
