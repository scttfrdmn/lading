// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * The storage model's input rails: labels and <small> lines in the reference's wording
 * wherever behaviour is unchanged (SPEC §3.3), its ranges and steps, and its groups in
 * its order (SPEC §3.2).
 */
import { ONPREM_KEYS, type OnPremKey, type OnPremValues } from '@lading/model';
import type { Group, Item, NumberField, RangeField, TextField, Values } from '../shell/fields.ts';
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

const vol = (v: number) => (v >= 1000 ? '1 PB' : v + ' TB');
const n = (v: Values, k: string) => Number(v[k]);

/** On-prem field ids: the model's keys with an `op` prefix. */
export const opId = (k: OnPremKey) => 'op' + k.charAt(0).toUpperCase() + k.slice(1);
/** Figures a person must type (the second copy is a checkbox and always set). */
const OP_TYPED = ONPREM_KEYS.filter((k) => k !== 'secondCopy');
export const onPremEntered = (v: Values) => OP_TYPED.filter((k) => Number.isFinite(n(v, opId(k)))).length;
/** The build-up's inputs, or null until every figure is entered and in range. */
export function onPremValues(v: Values): OnPremValues | null {
  const out = {} as OnPremValues;
  for (const k of ONPREM_KEYS) {
    const x = k === 'secondCopy' ? (v[opId(k)] ? 1 : 0) : n(v, opId(k));
    if (!Number.isFinite(x) || x < 0) return null;
    out[k] = x;
  }
  return out.usable > 0 && out.usable <= 100 && out.refreshYears > 0 ? out : null;
}
export const usesOnPrem = (v: Values) => v['cmp'] === 'build';

/** Range fields for the build-up's figures (#81): a low and a high end, and where they come from. */
const cap = (k: OnPremKey) => k.charAt(0).toUpperCase() + k.slice(1);
export const opLoId = (k: OnPremKey) => 'opLo' + cap(k);
export const opHiId = (k: OnPremKey) => 'opHi' + cap(k);
export const opSrcId = (k: OnPremKey) => 'opSrc' + cap(k);
export const OP_UNSURE_COPY = 'opUnsureSecondCopy';
export const usesOnPremRanges = (v: Values) => usesOnPrem(v) && v['opRanges'] === true;
const OP_SHORT: Record<OnPremKey, string> = {
  rawPerTB: 'Price per raw TB ($)',
  usable: 'Usable share (%)',
  secondCopy: 'Second copy',
  refreshYears: 'Refresh period (years)',
  headroom: 'Headroom (%)',
  supportPct: 'Support (% a year)',
  fteShare: 'Staff (FTE share)',
  fteCost: 'FTE cost ($ a year)',
  powerSpace: 'Power and space ($ per raw TB a year)',
};
const OP_STEP: Record<OnPremKey, number> = { rawPerTB: 1, usable: 1, secondCopy: 1, refreshYears: 0.5, headroom: 5, supportPct: 1, fteShare: 0.05, fteCost: 1000, powerSpace: 1 };
/** Twelve or more digits in a row could be an AWS account ID, which the page never holds (CLAUDE.md rule 1). */
const noAccountIds = (s: string) => s.replace(/\d{12,}/g, '');
const srcField = (k: OnPremKey): TextField => ({ kind: 'text', id: opSrcId(k), label: `${OP_SHORT[k]}: source`, value: '', maxLength: 160, placeholder: 'e.g. vendor quote, 2026', clean: noAccountIds });
const endField = (k: OnPremKey, end: 'low' | 'high'): NumberField => ({
  kind: 'number',
  id: end === 'low' ? opLoId(k) : opHiId(k),
  label: `${OP_SHORT[k]}: ${end}`,
  min: 0,
  step: OP_STEP[k],
  value: NaN,
  inputmode: 'decimal',
  ...(k === 'usable' ? { max: 100 } : {}),
});
const OP_RANGE_ITEMS: Item[] = [
  ...OP_TYPED.flatMap((k): Item[] => [{ kind: 'pair', fields: [endField(k, 'low'), endField(k, 'high')] }, srcField(k)]),
  {
    kind: 'check',
    id: OP_UNSURE_COPY,
    label: 'Unsure whether a second copy will be needed',
    value: false,
    small: 'In the band, a quarter of draws go without a second copy, half as ticked above, and a quarter with one.',
  },
  srcField('secondCopy'),
  { kind: 'note', id: 'op-ranges-note' },
];

export type OnPremRangeInput = { lo: number; hi: number; source: string };
const NO_SOURCE = 'entered on the page; no source given';

/**
 * The ranges entered for the build-up, checked: both ends, each a valid figure, and the
 * value entered between them. A figure that fails stays fixed, and the note says why.
 */
export function onPremRangeInputs(v: Values, op: OnPremValues): { given: Partial<Record<OnPremKey, OnPremRangeInput>>; notes: string[] } {
  const given: Partial<Record<OnPremKey, OnPremRangeInput>> = {},
    notes: string[] = [];
  if (!usesOnPremRanges(v)) return { given, notes };
  const src = (k: OnPremKey) => (typeof v[opSrcId(k)] === 'string' && v[opSrcId(k)] !== '' ? String(v[opSrcId(k)]) : NO_SOURCE);
  for (const k of OP_TYPED) {
    const lo = n(v, opLoId(k)),
      hi = n(v, opHiId(k));
    if (Number.isNaN(lo) && Number.isNaN(hi)) continue;
    const name = OP_SHORT[k];
    if (Number.isNaN(lo) || Number.isNaN(hi)) {
      notes.push(`${name}: give both ends, or neither; fixed at the value entered.`);
      continue;
    }
    const a = Math.min(lo, hi),
      b = Math.max(lo, hi);
    const valid = a >= 0 && (k !== 'usable' || (a > 0 && b <= 100)) && (k !== 'refreshYears' || a > 0);
    if (!valid) {
      notes.push(`${name}: ${a}–${b} is not a valid range for this figure; fixed at the value entered.`);
      continue;
    }
    if (!(a <= op[k] && op[k] <= b)) {
      notes.push(`${name}: ${a}–${b} does not contain the value entered, ${op[k]}; fixed at it.`);
      continue;
    }
    if (a === b) continue;
    given[k] = { lo: a, hi: b, source: src(k) };
  }
  if (v[OP_UNSURE_COPY] === true) given.secondCopy = { lo: 0, hi: 1, source: src('secondCopy') };
  const count = Object.keys(given).length;
  notes.unshift(count === 0 ? 'No figure has a range yet; the on-prem band has no width.' : `${count} of ${ONPREM_KEYS.length} figures carry a range into the band.`);
  return { given, notes };
}

const opNum = (k: OnPremKey, label: string, step: number, small: string, max?: number): NumberField => ({
  kind: 'number',
  id: opId(k),
  label,
  min: 0,
  step,
  value: NaN,
  inputmode: 'decimal',
  small,
  ...(max === undefined ? {} : { max }),
});

export const FILE_SIZES = [
  [64, '64 KB (tiles, chunks, small logs)'],
  [1024, '1 MB'],
  [10240, '10 MB'],
  [102400, '100 MB'],
  [1048576, '1 GB'],
] as const;
const fileLabel = (kb: number) => (FILE_SIZES.find(([k]) => k === kb)?.[1] ?? `${kb} KB`).replace(/ \(.*\)$/, '') + ' files';

export const LAB_GROUPS: Group[] = [
  {
    id: 'data',
    title: 'Data',
    as: 'details',
    open: true,
    summary: (v) =>
      (n(v, 'backlog') > 0 ? `${vol(n(v, 'backlog'))} existing, ${pct(n(v, 'cold'))} cold; ` : '') +
      `${n(v, 'tbYr')} TB a year for ${yrs(n(v, 'years'))}, ${fileLabel(n(v, 'objKB'))}` +
      (n(v, 'ratio') > 1 ? `, ${n(v, 'ratio').toFixed(1)} : 1` : ''),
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
    as: 'details',
    summary: (v) =>
      `${pct(n(v, 'reread'))} restored a year, ` +
      (n(v, 'ws') > 0 ? `${pct(n(v, 'ws'))} read in place ${n(v, 'wsReads')}× a year` : 'no working set') +
      (n(v, 'derived') > 0 ? `, ${pct(n(v, 'derived'))} derived, expiring at ${mos(n(v, 'expire'))}` : ', nothing derived'),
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
    as: 'details',
    summary: (v) => (n(v, 'daYears') > 0 ? `Deep Archive after ${yrs(n(v, 'daYears'))}` : 'no Deep Archive') + ', ' + (n(v, 'hold') > 0 ? `held ${yrs(n(v, 'hold'))}` : 'not held'),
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
    as: 'details',
    summary: (v) => {
      const d = [n(v, 'edp') > 0 ? `EDP ${pct(n(v, 'edp'))}` : '', n(v, 'ppa') > 0 ? `private pricing ${pct(n(v, 'ppa'))}` : ''].filter(Boolean);
      return (v['enterprise'] ? 'enterprise top tier' : 'list tiers') + ', ' + (d.length ? d.join(', ') : 'no discounts');
    },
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
    summary: (v) =>
      [
        n(v, 'growth') > 0 ? `growing ${pct(n(v, 'growth'))} a year` : 'steady rate',
        n(v, 'dup') > 0 ? `${pct(n(v, 'dup'))} duplicates` : 'no duplicates',
        n(v, 'expiredShare') < 100 ? `${pct(n(v, 'expiredShare'))} of expired data deleted` : '',
        v['replica'] ? 'replica in a second Region' : '',
      ]
        .filter(Boolean)
        .join(', '),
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
    as: 'details',
    summary: (v) => {
      if (usesOnPrem(v)) return onPremValues(v) ? `on-prem build-up${usesOnPremRanges(v) ? ', with ranges' : ''}` : `on-prem build-up, ${onPremEntered(v)} of ${OP_TYPED.length} figures entered`;
      return n(v, 'campus') > 0 ? `campus rate $${n(v, 'campus')} / TB-yr` : 'none';
    },
    items: [
      {
        kind: 'seg',
        id: 'cmp',
        label: 'Campus storage, as',
        options: [
          ['rate', 'One rate per TB'],
          ['build', 'Built up from costs'],
        ],
        value: 'rate',
        small: 'A single campus rate, or the on-prem cost built up from purchase, support, staff, and power and space.',
      },
      {
        kind: 'block',
        id: 'cmp-rate',
        when: (v) => !usesOnPrem(v),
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
      {
        kind: 'block',
        id: 'cmp-build',
        when: usesOnPrem,
        items: [
          opNum('rawPerTB', 'Purchase price per raw TB ($)', 1, 'Dollars per TB of raw disk as bought. No figure is filled in: enter your own. The build-up shows once all eight are entered.'),
          opNum('usable', 'Usable share of raw capacity (%)', 1, 'After RAID or erasure coding: 8 data + 2 parity is 80%.', 100),
          { kind: 'check', id: opId('secondCopy'), label: 'Keep a second copy on separate hardware', value: false, small: 'Doubles the raw capacity bought, its support, and its power and space.' },
          opNum('refreshYears', 'Hardware refreshed every (years)', 0.5, 'Each refresh buys capacity for the peak of the period it serves and is paid in full when it starts.'),
          opNum('headroom', 'Capacity bought ahead of need (%)', 5, 'Bought above the peak of each refresh period.'),
          opNum('supportPct', 'Annual support (% of purchase)', 1, 'Vendor support and maintenance per year, as a share of the hardware installed.'),
          {
            kind: 'pair',
            fields: [opNum('fteShare', 'Staff (FTE share)', 0.05, 'Share of one person.'), opNum('fteCost', 'FTE cost ($ a year)', 1000, 'Loaded: salary and benefits.')],
          },
          opNum('powerSpace', 'Power and space ($ per raw TB a year)', 1, 'Power, cooling and floor space for the installed raw capacity.'),
          {
            kind: 'check',
            id: 'opRanges',
            label: 'Give a range for these figures',
            value: false,
            small: 'A low and a high end for any figure, with where they come from. The band draws each from a triangle on low, entered and high; a figure without both ends stays fixed.',
          },
          { kind: 'block', id: 'op-ranges', when: usesOnPremRanges, items: OP_RANGE_ITEMS },
        ],
      },
    ],
  },
];

export const RC_GROUPS: Group[] = [
  {
    id: 'rc',
    title: 'Result',
    as: 'plain',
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
