// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * From rate files to model inputs (#24). The model reads rates/us-east-1.json (and
 * rates/spot.json) through these; the golden suite reads the pinned
 * rates/reference/us-east-1.json the same way. No prices here.
 */
import { S3_RATE_KEYS, type RateFile, type S3RateKey, type SpotFile } from './ratefile.ts';
import type { RateRef, Resource, S3Rates } from './types.ts';

/** CargoShip's archive chunk size, MB: a property of the tool, not a price (the reference's RATE.chunkMB). */
export const CARGOSHIP_CHUNK_MB = 200;

function flat(file: RateFile, k: S3RateKey): number {
  const t = file.s3[k].tiers;
  if (t.length !== 1) throw new Error(`${k}: ${t.length} tiers where the model expects one price`);
  return (t[0] as RateFile['s3'][S3RateKey]['tiers'][number]).price;
}

/** A tiered line's first-tier price. */
function firstTier(file: RateFile, k: S3RateKey): number {
  const t = file.s3[k]?.tiers[0];
  if (!t) throw new Error(`${k}: no tiers`);
  return t.price;
}

/** The S3 rates the storage and recompute models take, with each line's provenance. */
export function s3Rates(file: RateFile): S3Rates {
  const tiers = file.s3.std.tiers;
  if (!tiers.length) throw new Error('std: no tiers');
  // A file written before a key was added (#87) has no line for it; the model prices none of those.
  const refs = Object.fromEntries(
    S3_RATE_KEYS.filter((k) => k in file.s3).map((k) => {
      const l = file.s3[k];
      return [k, { serviceCode: l.serviceCode, usageType: l.usageType, operation: l.operation } satisfies RateRef];
    }),
  ) as Record<S3RateKey, RateRef>;
  return {
    std: (tiers[0] as (typeof tiers)[number]).price,
    stdTiers: tiers.map((t) => [t.from, t.price] as const),
    ia: flat(file, 'ia'),
    aia: flat(file, 'aia'),
    gir: flat(file, 'gir'),
    da: flat(file, 'da'),
    girRet: flat(file, 'girRet'),
    daRet: flat(file, 'daRet'),
    mon: flat(file, 'mon'),
    putStd: flat(file, 'putStd'),
    putGir: flat(file, 'putGir'),
    putIt: flat(file, 'putIt'),
    xfer: flat(file, 'xfer'),
    replicaDa: flat(file, 'replicaDa'),
    replicaStd: firstTier(file, 'replicaStd'),
    chunkMB: CARGOSHIP_CHUNK_MB,
    refs,
  };
}

/** The Spot snapshot taken on `asOf`, or the newest. */
export function spotSnapshot(spot: SpotFile, asOf?: string): SpotFile['snapshots'][number] {
  const s = asOf === undefined ? spot.snapshots[0] : spot.snapshots.find((x) => x.asOf === asOf);
  if (!s) throw new Error(asOf === undefined ? 'no Spot snapshots' : `no Spot snapshot for ${asOf}`);
  return s;
}

/** Recompute resources: on-demand from the Price List and Spot from the snapshot, per vCPU or GPU. */
export function resources(file: RateFile, spot: SpotFile, asOf?: string): Resource[] {
  const snap = spotSnapshot(spot, asOf);
  return file.ec2.map((e) => {
    const s = snap.prices[e.instanceType];
    if (s === undefined) throw new Error(`no Spot entry for ${e.instanceType} in the ${snap.asOf} snapshot`);
    return { id: e.id, name: e.name, unit: e.per, od: e.price / e.count, spot: s === null ? null : s / e.count };
  });
}
