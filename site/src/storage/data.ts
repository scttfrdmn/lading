// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * What the storage page is built from, embedded at build time (SPEC §2): the rates
 * from the Price List with their publication dates, the dated Spot snapshot, and the
 * domain presets and example chips. Nothing is fetched at run time.
 */
import { resources, s3Rates, spotSnapshot, type Examples, type Preset, type PresetIndex, type RateFile, type SpotFile } from '@lading/model';
import examplesJson from '../../../presets/examples.json';
import indexJson from '../../../presets/index.json';
import rateJson from '../../../rates/us-east-1.json';
import spotJson from '../../../rates/spot.json';
import bcmJson from '../../../rates/bcm-mapping.json';

export const rateFile = rateJson as unknown as RateFile;
export const spotFile = spotJson as unknown as SpotFile;
/** The BCM mapping check's results (#42): which usage lines the in-console estimate may use. */
export const bcmMapping = bcmJson as unknown as { lines: Record<string, { serviceCode: string; usageType: string; operation: string; ok: boolean } | undefined> };
export const rates = s3Rates(rateFile);
export const spot = spotSnapshot(spotFile);
export const RESOURCES = resources(rateFile, spotFile);

export const presetIndex = indexJson as unknown as PresetIndex;
export const examples = examplesJson as unknown as Examples;
const files = import.meta.glob<Preset>('../../../presets/*.json', { eager: true, import: 'default' });
const byId = new Map(Object.values(files).filter((p) => typeof p === 'object' && p !== null && 'lab' in p && 'id' in p).map((p) => [p.id, p]));
export const PRESETS: Preset[] = presetIndex.order.map((id) => {
  const p = byId.get(id);
  if (!p) throw new Error(`presets/index.json lists ${id}, which has no preset file`);
  return p;
});

const offer = (code: string) => rateFile.offers.find((o) => o.serviceCode === code && o.region === rateFile.region);
/** Publication dates shown in the basis line and the reference sheet. */
export const DATES = {
  s3: offer('AmazonS3')?.publicationDate ?? '',
  ec2: offer('AmazonEC2')?.publicationDate ?? '',
  spot: spot.asOf,
};
