// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * The shape of rates/us-east-1.json, written by tools/refresh-rates.ts from the AWS
 * Price List bulk offer files (SPEC §5, #23). Every price carries the fields the
 * Pricing Calculator export needs (§6.2): service code, SKU, usage type, operation,
 * unit, tier range, and the offer's publication date. None is typed by hand.
 */

/** One price tier: quantity from `from` up to `to` (null: no upper bound), in the line's unit. */
export type RateTier = { from: number; to: number | null; price: number; rateCode: string };

/** One on-demand line from an offer file. */
export type RateLine = {
  serviceCode: string;
  region: string;
  sku: string;
  usageType: string;
  operation: string;
  /** Price List unit, e.g. 'GB-Mo', 'GB', 'Requests', 'Objects'. */
  unit: string;
  description: string;
  /** Ascending and contiguous; one tier from 0 with no upper bound for an untiered line. */
  tiers: RateTier[];
  publicationDate: string;
  version: string;
};

/** Rates kept from the S3, Deep Archive and data transfer offers, by the model's name for them. */
export const S3_RATE_KEYS = [
  'std',
  'itFa',
  'ia',
  'aia',
  'gir',
  'da',
  'itAa',
  'itDaa',
  'gfr',
  'zia',
  'xz',
  'sia',
  'girRet',
  'iaRet',
  'ziaRet',
  'xzRet',
  'gfrRet',
  'gfrRetBulk',
  'daRet',
  'daRetBulk',
  'mon',
  'putStd',
  'putIt',
  'getStd',
  'putGir',
  'toDa',
  'xfer',
  'replicaDa',
  // What calculator.aws charges beside the model's lines (#95); the model uses neither.
  'xferMpr',
  'replicaStd',
] as const;
export type S3RateKey = (typeof S3_RATE_KEYS)[number];

/** One EC2 on-demand instance price, and how the recompute model divides it per vCPU or GPU. */
export type Ec2Line = Omit<RateLine, 'tiers' | 'unit' | 'description'> & {
  /** Resource id the recompute model uses, e.g. 'c8g'. */
  id: string;
  name: string;
  /** What the model prices per hour. */
  per: 'vCPU' | 'GPU';
  instanceType: string;
  /** vCPUs or GPUs in the instance, from the offer's own vCPU / GPU column. */
  count: number;
  /** Price List unit: 'Hrs'. */
  unit: string;
  /** USD per instance-hour. */
  price: number;
  rateCode: string;
};

/** Which offer file each price came from. */
export type OfferRef = {
  serviceCode: string;
  region: string;
  version: string;
  publicationDate: string;
  /** Path on https://pricing.us-east-1.amazonaws.com. */
  url: string;
};

export type RateFile = {
  format: 1;
  region: string;
  source: string;
  /**
   * Set when the file was built from the offer versions in effect on past dates (the
   * pinned reference rates) instead of the current ones.
   */
  asOf?: { s3: string; ec2: string };
  offers: OfferRef[];
  /**
   * Keys with no line in the offers in effect on `asOf` (a line AWS added later), left
   * out of `s3`. Only a file built for past dates has any; the model uses none of them.
   */
  absent?: S3RateKey[];
  s3: Record<S3RateKey, RateLine>;
  ec2: Ec2Line[];
};

/**
 * rates/spot.json (#25). The Price List has no Spot prices, so these are dated
 * snapshots typed by hand: the only such prices in the repo. Newest first.
 */
export type SpotFile = {
  region: string;
  note: string;
  snapshots: {
    /** YYYY-MM-DD the prices were looked up; shown on the page. */
    asOf: string;
    source: string;
    /** USD per instance-hour by instance type; null where the instance is not offered as Spot. */
    prices: Record<string, number | null>;
  }[];
};
