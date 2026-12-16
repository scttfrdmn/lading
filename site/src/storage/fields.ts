// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * The storage model's input rails: labels and <small> lines in the reference's wording
 * wherever behaviour is unchanged (SPEC §3.3), its ranges and steps, and its groups in
 * its order (SPEC §3.2).
 */
import type { Group, RangeField } from '../shell/fields.ts';
import { mos, rate, yrs } from '../shell/format.ts';
import { RESOURCES, rates } from './data.ts';

const topTier = rate((rates.stdTiers[rates.stdTiers.length - 1] as readonly [number, number])[1]);

const pct = (v: number) => Math.round(v) + '%';
const range = (id: string, label: string, min: number, max: number, step: number, value: number, out: (v: number) => string, small?: string): RangeField => ({
  kind: 'range',
  id,
  label,
  min,
  max,
  step,
  value,
  out,
  ...(small ? { small } : {}),
});

export const FILE_SIZES = [
  [64, '64 KB (tiles, chunks, small logs)'],
  [1024, '1 MB'],
  [10240, '10 MB'],
  [102400, '100 MB'],
  [1048576, '1 GB'],
] as const;

export const LAB_GROUPS: Group[] = [
  {
    id: 'data',
    title: 'Data',
    as: 'heading',
    items: [
      range('backlog', 'Existing data migrated at the start', 0, 1000, 10, 0, (v) => (v >= 1000 ? '1 PB' : v + ' TB')),
      range(
        'cold',
        'Share of it untouched for 6+ months',
        0,
        100,
        5,
        80,
        pct,
        'CargoShip reads file ages at upload and sends this share straight to Deep Archive. Intelligent-Tiering cannot see age and starts everything in its most expensive tier.',
      ),
      range('tbYr', 'New data added per year', 1, 200, 1, 20, (v) => v + ' TB'),
      range('years', 'Active period', 1, 10, 1, 5, yrs),
      { kind: 'select', id: 'objKB', label: 'Typical file size', options: FILE_SIZES, value: 102400, small: 'Sets the object count. Files under 128 KB never move to a cheaper tier.' },
      range('ratio', 'CargoShip compression', 1, 4, 0.1, 1, (v) => v.toFixed(1) + ' : 1', '1.0 for data that is already compressed (BAM, JPEG). Text-like data (FASTQ, CSV, logs) is often 2 or more.'),
    ],
  },
  {
    id: 'use',
    title: 'Use',
    as: 'heading',
    items: [
      range('reread', 'Older data restored per year', 0, 100, 1, 5, pct, 'Share of data older than 90 days that someone pulls back each year.'),
      range('ws', 'Working set read in place by compute', 0, 100, 1, 0, pct),
      range(
        'wsReads',
        'Full reads of it per year',
        1,
        52,
        1,
        4,
        (v) => v + '×',
        'Pipelines reading the data where it sits, for example through lith. Standard bills nothing per read; Intelligent-Tiering keeps read data warm; Glacier Instant Retrieval bills every byte read.',
      ),
      range('derived', 'New data that is derived and cheap to regenerate', 0, 80, 5, 0, pct),
      range('expire', 'Expire derived data after', 3, 36, 1, 12, mos, 'Applied to every billed approach. Needs the pipeline to mark its outputs when it writes them.'),
    ],
  },
  {
    id: 'lifecycle',
    title: 'Lifecycle',
    as: 'heading',
    items: [
      {
        kind: 'select',
        id: 'daYears',
        label: 'Move CargoShip archives to Deep Archive after',
        options: [
          [0, 'Never'],
          [1, '1 year'],
          [2, '2 years'],
          [3, '3 years'],
          [5, '5 years'],
        ],
        value: 0,
        small: 'A lifecycle rule on the archive prefix. Restores from Deep Archive take hours.',
      },
      range('hold', 'Then hold everything, untouched, for', 0, 10, 1, 0, (v) => (v === 0 ? 'not held' : yrs(v)), 'Retention after the project ends.'),
    ],
  },
  {
    id: 'account',
    title: 'Account',
    as: 'heading',
    items: [
      {
        kind: 'check',
        id: 'enterprise',
        label: 'Under an enterprise payer account already above 500 TB',
        value: false,
        small: `Standard and the Frequent tier bill at ${topTier} from the first byte: the volume tiers are per payer account, so every lab gets the top tier.`,
      },
      range('edp', 'Enterprise Discount Program', 0, 30, 1, 0, pct),
      range('ppa', 'Private pricing on S3', 0, 50, 1, 0, pct, 'Both applied to every S3 line, one after the other. Enter what your agreement says; neither is public.'),
    ],
  },
  {
    id: 'advanced',
    title: 'Advanced',
    as: 'details',
    items: [
      range('growth', 'Growth in new data per year', 0, 100, 5, 0, (v) => Math.round(v) + '% / yr', '0% is a steady rate. Instrument upgrades and new grants usually compound.'),
      range(
        'dup',
        'Duplicate copies and old versions',
        0,
        100,
        5,
        0,
        pct,
        'Extra bytes stored as a share of new data: the same dataset in three project folders, or S3 Versioning keeping every overwrite. CargoShip with <code>--enable-dedup</code> stores one copy, so this applies to the loose-file paths only.',
      ),
      range(
        'expiredShare',
        'Derived data actually deleted at its expiry age',
        0,
        100,
        5,
        100,
        pct,
        'Expiry rules are often not followed: researchers keep data even when deleting is cheaper. What is not deleted stays stored as derived data.',
      ),
      {
        kind: 'check',
        id: 'replica',
        label: 'Second copy of raw data in another Region, in Deep Archive',
        value: false,
        small: `For data that cannot be regenerated. Adds Deep Archive storage for the non-derived share plus ${rate(rates.xfer)} per GB of inter-Region transfer once.`,
      },
    ],
  },
  {
    id: 'comparison',
    title: 'Comparison',
    as: 'heading',
    items: [
      range(
        'campus',
        'Campus storage rate',
        0,
        400,
        10,
        0,
        (v) => (v === 0 ? 'off' : '$' + v + ' / TB-yr'),
        'Per TB-year, applied to the volume stored. Leave at $0 to hide. Campus rates usually charge allocated capacity, not stored bytes, so this flatters them.',
      ),
    ],
  },
];

export const RC_GROUPS: Group[] = [
  {
    id: 'rc',
    title: 'Result',
    as: 'heading',
    items: [
      { kind: 'select', id: 'res', label: 'Compute that produced it', options: RESOURCES.map((r) => [r.id, r.name] as const), value: RESOURCES[0]?.id ?? '' },
      {
        kind: 'pair',
        fields: [
          { kind: 'number', id: 'count', label: 'vCPUs', min: 1, step: 1, value: 64, inputmode: 'numeric' },
          { kind: 'number', id: 'hours', label: 'Hours', min: 0.1, step: 0.5, value: 4, inputmode: 'decimal' },
        ],
      },
      { kind: 'number', id: 'outGB', label: 'Size of the result (GB)', min: 0.1, step: 10, value: 200, inputmode: 'decimal' },
      {
        kind: 'seg',
        id: 'price',
        label: 'Price a rerun would pay',
        options: [
          ['od', 'On demand'],
          ['spot', 'Spot (snapshot)'],
        ],
        value: 'od',
      },
      range('horizon', 'Horizon for counting reuses', 1, 10, 1, 5, yrs, 'How many recomputes would cost the same as storing the result this long.'),
      range('p1', 'Chance of reuse in year one', 0, 100, 1, 50, pct),
      range('decay', 'Each later year, relative to the one before', 10, 100, 5, 50, pct, '50% means the chance halves every year. These two are illustrative defaults, not measurements.'),
    ],
  },
];
