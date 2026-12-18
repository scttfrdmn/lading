// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.

import type { S3RateKey } from './ratefile.ts';

/** 1 TB = 1,024 GB, as S3 bills. */
export const GB_PER_TB = 1024;

/**
 * S3 and Glacier rates the storage and recompute models read, in USD.
 * Key names follow the reference artifact's RATE table. s3Rates() builds this from a
 * rate file (rates/us-east-1.json, or the pinned rates/reference/us-east-1.json the
 * golden suite uses, #24). Nothing in the model package holds a price of its own.
 */
export type S3Rates = {
  /** S3 Standard (and IT Frequent) $/GB-month, first tier. */
  std: number;
  /** Standard volume tiers: [lower bound in GB, $/GB-month], ascending. */
  stdTiers: readonly (readonly [number, number])[];
  /** IT Infrequent Access $/GB-month (after 30 days). */
  ia: number;
  /** IT Archive Instant Access $/GB-month (after 90 days). */
  aia: number;
  /** Glacier Instant Retrieval $/GB-month. */
  gir: number;
  /** Glacier Deep Archive $/GB-month. */
  da: number;
  /** GIR retrieval $/GB. */
  girRet: number;
  /** Deep Archive standard retrieval $/GB. */
  daRet: number;
  /** IT monitoring $/object-month. */
  mon: number;
  /** PUT to Standard / IT, $/request. */
  putStd: number;
  /** PUT to GIR, $/request. */
  putGir: number;
  /** PUT to Intelligent-Tiering, $/request: its own usage type, Requests-INT-Tier1. */
  putIt: number;
  /** Inter-Region transfer $/GB (replica). */
  xfer: number;
  /** Deep Archive $/GB-month in the second copy's Region (the reference used `da`). */
  replicaDa: number;
  /**
   * S3 Standard $/GB-month in the second copy's Region, first tier: Deep Archive's
   * per-object overhead there is billed partly at it (#93).
   */
  replicaStd: number;
  /** CargoShip archive chunk size, MB. Not a price. */
  chunkMB: number;
  /** Where each rate came from; line items carry it (SPEC §4.2, §6.2). Absent: lines carry none. */
  refs?: Partial<Record<S3RateKey, RateRef>>;
};

/** The Price List fields a line item needs to be entered in the Pricing Calculator. */
export type RateRef = { serviceCode: string; usageType: string; operation: string };

/** Lab inputs, as the reference's readLab() returns them (percentages already as fractions). */
export type LabParams = {
  backlog: number; // TB already stored
  cold: number; // share of backlog that is cold, 0..1
  tbYr: number; // new TB per year
  years: number; // active years
  objKB: number; // typical file size, KB
  ratio: number; // compression ratio for packed archives
  reread: number; // share of older data restored per year
  derived: number; // share of new data that is derived and expires
  expire: number; // derived-data expiry age, months
  daYears: number; // CargoShip lifecycle to Deep Archive after N years (0 = never)
  hold: number; // years held after the active period
  campus: number; // campus $/TB-year
  ws: number; // working-set share read by compute
  wsReads: number; // working-set reads per year
  edp: number; // EDP discount, 0..1
  ppa: number; // PPA discount, 0..1
  growth: number; // growth in new data per year
  dup: number; // duplicates and versions on loose-file paths
  /**
   * Share of derived data actually deleted at its expiry age, 0..1 (#17). Not in the
   * reference, which expires all of it; 1 reproduces the reference exactly. The rest
   * of each derived cohort is kept (still derived, so not replicated).
   */
  expiredShare: number;
  enterprise: boolean; // payer account already in the top Standard tier
  replica: boolean; // second copy in another Region (Deep Archive)
};

export const APPROACHES = ['naive', 'std', 'it', 'cs', 'campus'] as const;
export type Approach = (typeof APPROACHES)[number];

export type ApproachResult = {
  storage: number;
  monitoring: number;
  reread: number;
  put: number;
  total: number;
  /** Cost during the hold period (months after the active period). */
  tail: number;
  /** Total per month, 1..M. */
  monthly: number[];
};

/** Which of the reference's cost components a line belongs to. */
export type Component = 'storage' | 'monitoring' | 'reread' | 'put';

/**
 * One billing line over the whole run (SPEC §4.2), stored as series by month.
 * `rate` (year 1) and `discount` are constant over the run;
 * cost[m] = quantity[m] × rate × priceIndex[m] × discount, where priceIndex is 1 unless
 * a price change per year is simulated (campus lines are never indexed).
 * serviceCode / usageType / operation come from the rate file through S3Rates.refs
 * (#24); absent for campus, naive and model-derived lines (IT re-warm).
 */
export type LineSeries = {
  /** Stable id, e.g. 'it.fa.storage.t1', 'cs.gir.retrieval'. */
  line: string;
  approach: Approach;
  component: Component;
  serviceCode?: string;
  usageType?: string;
  operation?: string;
  /** Unit of quantity, e.g. 'GB-Mo', 'Requests', 'GB', 'Objects', 'TB-Mo'. */
  unit: string;
  /** Rate after tiering, before discounts. */
  rate: number;
  /** Combined EDP/PPA factor applied (1 = none). */
  discount: number;
  /**
   * For lines priced from the S3 Standard volume-tier table: which tier (0-based). A
   * portfolio re-prices these on the aggregate GB under one payer account (#18).
   */
  stdTier?: number;
  quantity: number[];
  cost: number[];
};

/** One line in one month, the row form of LineSeries (SPEC §4.2). */
export type LineItem = {
  month: number;
  approach: Approach;
  line: string;
  serviceCode?: string;
  usageType?: string;
  operation?: string;
  quantity: number;
  unit: string;
  /** Rate in this month after tiering and any price change, before discounts. */
  rate: number;
  discount: number;
  cost: number;
};

export type LabResult = Record<Approach, ApproachResult> & {
  /** Every billing line; all totals, monthly series and components are sums over these. */
  lines: LineSeries[];
  /** S3 price index by month, 1 throughout unless a price change per year is simulated. */
  priceIndex: number[];
  /** Per month: [Frequent, Infrequent, Archive Instant] TB (all in the first slot for files < 128 KB). */
  itTiers: [number, number, number][];
  /** Per month: [GIR, Deep Archive] TB. */
  csTiers: [number, number][];
  /** Per month: IT storage cost by tier, before duplicates and discounts. */
  itCost: [number, number, number][];
  /** Per month: CargoShip storage cost by class, before discounts. */
  csCost: [number, number][];
  /** Stored TB per month. */
  stored: number[];
  peakTB: number;
  /** Files under 128 KB: IT bills them at Standard with no monitoring fee. */
  tiny: boolean;
  /** Active months. */
  N: number;
  /** Active plus hold months. */
  M: number;
};

/** Compute resource for the recompute model; prices per unit-hour. */
export type Resource = {
  id: string;
  name: string;
  unit: 'vCPU' | 'GPU';
  od: number;
  spot: number | null;
};

export const STORAGE_CLASSES = ['std', 'it', 'gir', 'da'] as const;
export type StorageClass = (typeof STORAGE_CLASSES)[number];

/** Recompute inputs, as the reference's readRc() returns them. */
export type RcParams = {
  res: string;
  count: number;
  hours: number;
  /** Size of the result, GB. */
  gb: number;
  spot: boolean;
  /** Probability of reuse in the first year. */
  p1: number;
  /** Year-on-year decay of the reuse probability. */
  d: number;
  /** Horizon, years. */
  H: number;
};

export type RcResult = {
  useSpot: boolean;
  /** Price per unit-hour used. */
  price: number;
  /** Cost of one recompute. */
  R: number;
  perTB: number;
  /** Resource-hours per TB, weighted to the first resource. */
  units: number;
  keep: Record<StorageClass, number>;
  breakeven: Record<StorageClass, number>;
  /** Recomputes equal to storing the result for H years. */
  times: Record<StorageClass, number>;
  y1: Record<StorageClass, number>;
  y2: Record<StorageClass, number>;
  /** Cumulative storage cost by month, 1..120. */
  series: Record<StorageClass, number[]>;
};
