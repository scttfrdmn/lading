// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * What calculator.aws will charge for one S3 service entry, from Price List rates and
 * the formulas its "Show calculations" working sets out (#37, measured 2026-12-16; the
 * form map's `measured` entries give the evidence). lading-calc compares the read-back
 * with this, and the reconciliation explains the gap between it and the model.
 */
import type { RateFile, RateLine, S3RateKey } from '@lading/model';

/** The calculator's KB → GB factor: 1/1048576, rounded as its working shows. */
export const KB_GB = 9.5367432e-7;
export const MB_GB = 1 / 1024;
/** The smallest Intelligent-Tiering average object size the form accepts, GB. */
export const INT_MIN_OBJECT_GB = 0.000128;
/** Deep Archive's per-object overhead: 32 KB at its own rate, 8 KB at S3 Standard's. */
export const DA_OVERHEAD_KB = 32;
export const DA_STD_OVERHEAD_KB = 8;
const KB_PER_GB = 1048576;

export type SizeUnit = 'KB' | 'MB';
export const sizeGB = (v: number, unit: SizeUnit): number => v * (unit === 'KB' ? KB_GB : MB_GB);

export type Region = 'us-east-1' | 'us-west-2';

/** The values typed into one S3 service entry, by section. Shares are whole percents. */
export type S3Entry = {
  region: Region;
  standard?: { gb: number; put: number };
  int?: { gb: number; objectSize: number; objectUnit: SizeUnit; fa: number; ia: number; aia: number; put: number };
  gir?: { gb: number; put: number; retrievalGB: number };
  da?: { gb: number; objectSize: number; objectUnit: SizeUnit; retrievalGB: number };
  /** Outbound to US West (Oregon), from the S3 form's Data Transfer section. */
  transferGB?: number;
};

export type CalcParts = {
  standard: number;
  int: number;
  gir: number;
  da: number;
  /** Deep Archive's per-object overhead, inside `da`. */
  daOverhead: number;
  transfer: number;
  /** The Multipath Resilience line inside `transfer`. */
  transferMpr: number;
  total: number;
};

/** Cost of `gb` over a line's volume tiers. */
export function tiered(gb: number, line: RateLine): number {
  let c = 0;
  for (const t of line.tiers) c += Math.max(0, Math.min(gb, t.to ?? Infinity) - t.from) * t.price;
  return c;
}

function rateLine(file: RateFile, k: S3RateKey): RateLine {
  const l = file.s3[k] as RateLine | undefined;
  if (!l) throw new Error(`the rate file has no ${k} line`);
  return l;
}
const flat = (file: RateFile, k: S3RateKey): number => {
  const l = rateLine(file, k);
  if (l.tiers.length !== 1) throw new Error(`${k} is tiered`);
  return (l.tiers[0] as RateLine['tiers'][number]).price;
};

/** Objects the calculator counts: GB over the average object size, rounded up. */
export const objects = (gb: number, size: number, unit: SizeUnit): number => (gb > 0 ? Math.ceil(gb / sizeGB(size, unit)) : 0);

/** Intelligent-Tiering storage, monitoring and PUTs for the given whole-percent shares. */
export function intCost(e: NonNullable<S3Entry['int']>, file: RateFile): number {
  const fa = tiered((e.gb * e.fa) / 100, rateLine(file, 'itFa'));
  const ia = ((e.gb * e.ia) / 100) * flat(file, 'ia');
  const aia = ((e.gb * e.aia) / 100) * flat(file, 'aia');
  const mon = objects(e.gb, e.objectSize, e.objectUnit) * flat(file, 'mon');
  return fa + ia + aia + mon + e.put * flat(file, 'putIt');
}

/** What calculator.aws shows as the entry's monthly cost, before its rounding to cents. */
export function calculatorCost(e: S3Entry, file: RateFile): CalcParts {
  const west = e.region === 'us-west-2';
  const only = (what: string) => {
    if (west) throw new Error(`${what} is priced only in us-east-1 here`);
  };
  const p: CalcParts = { standard: 0, int: 0, gir: 0, da: 0, daOverhead: 0, transfer: 0, transferMpr: 0, total: 0 };
  if (e.standard) {
    only('S3 Standard');
    p.standard = tiered(e.standard.gb, rateLine(file, 'std')) + e.standard.put * flat(file, 'putStd');
  }
  if (e.int) {
    only('Intelligent-Tiering');
    p.int = intCost(e.int, file);
  }
  if (e.gir) {
    only('Glacier Instant Retrieval');
    p.gir = e.gir.gb * flat(file, 'gir') + e.gir.put * flat(file, 'putGir') + e.gir.retrievalGB * flat(file, 'girRet');
  }
  if (e.da) {
    const daRate = flat(file, west ? 'replicaDa' : 'da');
    const n = objects(e.da.gb, e.da.objectSize, e.da.objectUnit);
    p.daOverhead = ((n * DA_OVERHEAD_KB) / KB_PER_GB) * daRate + tiered((n * DA_STD_OVERHEAD_KB) / KB_PER_GB, rateLine(file, west ? 'replicaStd' : 'std'));
    // Standard retrieval is priced at the lab Region's rate; the replica is never restored here.
    p.da = e.da.gb * daRate + p.daOverhead + e.da.retrievalGB * flat(file, 'daRet');
  }
  if (e.transferGB) {
    only('Data Transfer to US West (Oregon)');
    p.transferMpr = e.transferGB * flat(file, 'xferMpr');
    p.transfer = e.transferGB * flat(file, 'xfer') + p.transferMpr;
  }
  p.total = p.standard + p.int + p.gir + p.da + p.transfer;
  return p;
}
