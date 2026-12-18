// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * The calculator half of lading-estimate.json (SPEC §6.2, #38): the explorer's run turned
 * into what to type into calculator.aws, what the calculator should then show, and why
 * that differs from the explorer's figure.
 *
 * - Run rate: one month (default the last of the active period), services in the
 *   estimate's top level.
 * - By year: one group per year (`Year 1` … `Year N`), each with that year's average
 *   monthly usage, so each group's 12-month figure is that year's cost.
 * - Case: base (the preset's own inputs) or conservative (the draw nearest the upper
 *   quantile of the approach's total, with its inputs; see conservativeCase).
 * - Portfolio: a run rate with one group per domain row.
 *
 * One approach per estimate. Each estimate's differences add up exactly: model figure +
 * Σ differences = what the calculator should show. The last one, rounding, is what is
 * left over and stays near zero.
 */
import {
  CARGOSHIP_CHUNK_MB,
  labMonteCarlo,
  labRanges,
  rewarm,
  s3Rates,
  scenarioParams,
  simLab,
  stdCost,
  type Confidence,
  type LabParams,
  type LabResult,
  type LabScenario,
  type LineSeries,
  type McResult,
  type Preset,
  type PresetIndex,
  type RateFile,
  type RateLine,
} from '@lading/model';
import { calculatorCost, intCost, INT_MIN_OBJECT_GB, KB_GB, tiered, type Region, type S3Entry, type SizeUnit } from './calculator.ts';
import { FORM_MAP, lineEntry, SECTIONS, type SectionId } from './form-map.ts';
import type { BcmEstimate } from './bcm.ts';

export const ESTIMATE_FORMAT = 'lading-estimate';
export const EXPORT_APPROACHES = ['std', 'it', 'cs'] as const;
export type ExportApproach = (typeof EXPORT_APPROACHES)[number];
export type Shape = 'run-rate' | 'by-year';
export type Case = 'base' | 'conservative';
export type ServiceKey = 'std' | 'it' | 'cs' | 'replica';

/** One value to type or pick, in the order the form asks for it. */
export type FieldValue = { section: SectionId; field: string; nth?: number; value: string };

export type ServiceEntry = {
  key: ServiceKey;
  region: Region;
  description: string;
  /** Feature switches on, in the form's order; every other one off. */
  features: string[];
  values: FieldValue[];
  entry: S3Entry;
  /** What the calculator should show for this service, monthly, to the cent. */
  expected: number;
};

export type GroupEntry = {
  /** null: the estimate's top level. */
  name: string | null;
  services: ServiceEntry[];
  /** The explorer's figure for the group, monthly: discounts and price change included. */
  model: number;
  expected: number;
};

export const DIFFERENCES = {
  discount: 'EDP and PPA discounts: the calculator prices at list',
  priceChange: 'price change per year: the calculator prices at today’s rates',
  notEntered: 'Intelligent-Tiering re-warming beyond what Archive Instant Access holds',
  tiers: 'volume tiers, priced by the calculator on each entry’s own usage',
  shares: 'Intelligent-Tiering tier shares rounded to whole percents',
  transfer: 'Multipath Resilience line the calculator adds to transfer to US West (Oregon)',
  overhead: 'Deep Archive per-object overhead as the calculator counts it: whole objects, the 8 KB at Standard tiered on its own',
  rounding: 'rounding: object counts, requests, decimals, cents',
} as const;
export type DifferenceId = keyof typeof DIFFERENCES;
/** Calculator minus explorer, monthly, for one cause. */
export type Difference = { id: DifferenceId; label: string; monthly: number };
/** A line, or the part of one, that the calculator has no input for: the explorer's list cost of it, monthly. */
export type NotEntered = { line: string; reason: string; monthly: number };

export type CalcEstimate = {
  /** `lading {preset} {approach} {shape} {case}`. */
  name: string;
  approach: ExportApproach;
  shape: Shape;
  case: Case | 'portfolio';
  /** Run rate: the month entered, 1-based. */
  month?: number;
  /** Every service's description: the name, what the figures mean, the band, the URL. */
  description: string;
  groups: GroupEntry[];
  model: { monthly: number; twelveMonths: number };
  expected: { monthly: number; twelveMonths: number };
  /** model.monthly + Σ monthly = expected.monthly. */
  differences: Difference[];
  /** What the notEntered difference is made of, line by line. */
  notEntered: NotEntered[];
};

export type EstimateFile = {
  format: typeof ESTIMATE_FORMAT;
  version: 1;
  made: string;
  /** Publication date of the S3 offer the figures use. */
  rateDate: string;
  calc: CalcEstimate;
  /** The in-console workload estimate (SPEC §6.3): a lab's run rate only. */
  bcm?: BcmEstimate;
};

// ---------------------------------------------------------------------------------------
// Typed values

const FEATURE: Record<SectionId, string> = Object.fromEntries(SECTIONS.map((s) => [s.id, s.feature])) as Record<SectionId, string>;
const OREGON = 'US West (Oregon)';
const GB_MO = 'GB per month';

/** A number as typed: at most `dp` decimals, no exponent, no trailing zeros. */
export function typed(x: number, dp = 6): string {
  if (!Number.isFinite(x) || x < 0) throw new RangeError(`cannot enter ${x}`);
  const s = x.toFixed(dp);
  return s.includes('.') ? s.replace(/\.?0+$/, '') : s;
}
const r6 = (x: number) => Math.round(x * 1e6) / 1e6;

/** Whole percents summing to 100, by largest remainder; all in the first if there is nothing. */
export function wholeShares(parts: readonly number[]): number[] {
  const total = parts.reduce((a, b) => a + b, 0);
  if (!(total > 0)) return parts.map((_, i) => (i === 0 ? 100 : 0));
  const exact = parts.map((p) => (p / total) * 100);
  const out = exact.map(Math.floor);
  let left = 100 - out.reduce((a, b) => a + b, 0);
  const order = exact.map((e, i) => [e - Math.floor(e), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) {
    if (left <= 0) break;
    out[i] = (out[i] as number) + 1;
    left--;
  }
  return out;
}

/** An object size as the form takes it: MB from 1 MB up, else KB. */
function objectSize(kb: number): { objectSize: number; objectUnit: SizeUnit } {
  return kb >= 1024 ? { objectSize: kb / 1024, objectUnit: 'MB' } : { objectSize: kb, objectUnit: 'KB' };
}
/** Intelligent-Tiering refuses sizes under 0.000128 GB: such a size is raised to the least it takes. */
function intObjectSize(kb: number): { objectSize: number; objectUnit: SizeUnit } {
  const min = Math.ceil((INT_MIN_OBJECT_GB / KB_GB) * 100) / 100;
  return objectSize(kb * KB_GB < INT_MIN_OBJECT_GB ? min : kb);
}

/** The typed values for an entry, in the form's order (the filler skips what equals a default). */
export function fieldValues(e: S3Entry): FieldValue[] {
  const v: FieldValue[] = [];
  const add = (section: SectionId, field: string, value: string, nth?: number) => v.push({ section, field, value, ...(nth ? { nth } : {}) });
  if (e.standard) {
    add('standard', 'S3 Standard storage Value', typed(e.standard.gb));
    add('standard', 'Unit S3 Standard storage', GB_MO);
    add('standard', 'PUT, COPY, POST, LIST requests to S3 Standard Enter amount of requests', typed(e.standard.put, 0));
  }
  if (e.int) {
    const i = e.int;
    add('intelligentTiering', 'S3 INT storage Value', typed(i.gb));
    add('intelligentTiering', 'Unit S3 INT storage', GB_MO);
    add('intelligentTiering', 'S3 INT Average Object Size Value', typed(i.objectSize, 2));
    add('intelligentTiering', 'S3 INT Average Object Size Unit', i.objectUnit);
    add('intelligentTiering', 'Percentage of Storage in INT-Frequent Access Tier', String(i.fa));
    add('intelligentTiering', "Percentage of Storage in INT-Infrequent Access Tier (% of storage that hasn't been accessed in the last 30 days)", String(i.ia));
    add('intelligentTiering', "Percentage of Storage in INT-Archive Instant Access Tier (% of storage that hasn't been accessed in the last 90 days)", String(i.aia));
    add('intelligentTiering', "Percentage of Storage in INT-Archive Access Tier (% of storage that hasn't been accessed for a minimum of 90 days)", '0');
    add('intelligentTiering', "Percentage of Storage in INT-Deep Archive Access Tier (% of storage that hasn't been accessed for a minimum of 180 days)", '0');
    add('intelligentTiering', 'PUT, COPY, POST, LIST requests to S3 INT Enter amount of requests', typed(i.put, 0));
  }
  if (e.gir) {
    add('glacierInstant', 'S3 Glacier Instant Retrieval storage Value', typed(e.gir.gb));
    add('glacierInstant', 'Unit S3 Glacier Instant Retrieval storage', GB_MO);
    add('glacierInstant', 'PUT, COPY, POST, LIST requests to S3 Glacier Instant Retrieval Enter amount of requests', typed(e.gir.put, 0));
    add('glacierInstant', 'Data Retrievals Value', typed(e.gir.retrievalGB));
    add('glacierInstant', 'Data Retrievals Unit', GB_MO);
  }
  if (e.da) {
    add('deepArchive', 'S3 Glacier Deep Archive storage Value', typed(e.da.gb));
    add('deepArchive', 'Unit S3 Glacier Deep Archive storage', GB_MO);
    add('deepArchive', 'S3 Glacier Deep Archive Average Object Size Value', typed(e.da.objectSize, 2));
    add('deepArchive', 'S3 Glacier Deep Archive Average Object Size Unit', e.da.objectUnit);
    add('deepArchive', 'Data retrievals (Standard) Value', typed(e.da.retrievalGB));
    add('deepArchive', 'Data retrievals (Standard) Unit', GB_MO);
  }
  if (e.transferGB !== undefined) {
    add('dataTransfer', 'Outbound Data Transfer Data transfer to', OREGON);
    add('dataTransfer', 'Enter Amount Enter amount', typed(e.transferGB), 1);
    add('dataTransfer', 'Outbound Data Transfer Data amount', GB_MO);
  }
  // The form's order: sections as the form lists them, fields as each section lists them.
  const sections = FORM_MAP.forms.s3.sections;
  const rank = (f: FieldValue) => {
    const si = sections.findIndex((s) => s.id === f.section);
    const fi = (sections[si]?.fields ?? []).findIndex((x) => x.name === f.field && (x.nth ?? 0) === (f.nth ?? 0));
    if (si < 0 || fi < 0) throw new Error(`the form map has no ${f.section} › ${f.field}`);
    return si * 1000 + fi;
  };
  return v.sort((a, b) => rank(a) - rank(b));
}

/** Feature switches an entry needs, in the form's order. */
export function features(e: S3Entry): string[] {
  const on = new Set<SectionId>();
  if (e.standard) on.add('standard');
  if (e.int) on.add('intelligentTiering');
  if (e.gir) on.add('glacierInstant');
  if (e.da) on.add('deepArchive');
  if (e.transferGB !== undefined) on.add('dataTransfer');
  return SECTIONS.filter((s) => on.has(s.id)).map((s) => FEATURE[s.id]);
}

// ---------------------------------------------------------------------------------------
// From the model's lines

type Sums = Record<DifferenceId, number>;
const zero = (): Sums => ({ discount: 0, priceChange: 0, notEntered: 0, tiers: 0, shares: 0, transfer: 0, overhead: 0, rounding: 0 });

type GroupOptions = {
  /** Identical labs in the group (portfolio rows). */
  scale?: number;
  /** List $/GB-month for tiered lines when tiers are priced on a pooled aggregate (portfolio). */
  pooledPerGB?: number;
  description: string;
};

/** One group: an approach's lines averaged over `months` (1-based), as entries and their reconciliation. */
type Part = { g: GroupEntry; d: Sums; skipped: NotEntered[] };

const REWARM_LEFT = 're-warming beyond what Archive Instant Access holds that month: the tier shares cannot move more of it to Frequent and Infrequent';

function group(run: LabResult, p: LabParams, a: ExportApproach, months: readonly number[], file: RateFile, name: string | null, o: GroupOptions): Part {
  const scale = o.scale ?? 1;
  const lines = run.lines.filter((s) => s.approach === a);
  const byName = new Map(lines.map((s) => [s.line, s]));
  const avg = (f: (i: number) => number) => (months.reduce((t, m) => t + f(m - 1), 0) / months.length) * scale;
  const q = (s: LineSeries | undefined) => (s ? avg((i) => s.quantity[i] as number) : 0);
  const Q = (name: string) => q(byName.get(name));
  const tierLines = (prefix: string) => lines.filter((s) => s.line.startsWith(`${prefix}.t`));
  const QT = (prefix: string) => tierLines(prefix).reduce((t, s) => t + q(s), 0);
  const isTier = (s: LineSeries) => s.stdTier !== undefined;
  const rate = (s: LineSeries) => (isTier(s) && o.pooledPerGB !== undefined ? o.pooledPerGB : s.rate);

  // The explorer's figure, and the steps from it to list price.
  const d = zero();
  const skipped: NotEntered[] = [];
  let model = 0;
  for (const s of lines) {
    const page = avg((i) => (s.quantity[i] as number) * rate(s) * (run.priceIndex[i] as number) * s.discount);
    const atIndex = avg((i) => (s.quantity[i] as number) * rate(s) * (run.priceIndex[i] as number));
    const l = avg((i) => (s.quantity[i] as number) * rate(s));
    model += page;
    d.discount += atIndex - page;
    d.priceChange += l - atIndex;
    const e = lineEntry(FORM_MAP, s.line);
    if (!e) throw new Error(`the form map has no entry for ${s.line}`);
    // The explorer charges Deep Archive's per-object overhead too (#93); what differs is how it is counted.
    if (/\.overhead(\.std)?$/.test(s.line)) d.overhead -= l;
    if ('entered' in e) {
      d.notEntered -= l;
      skipped.push({ line: s.line, reason: e.reason, monthly: l });
    }
    // Re-warming is entered through the tier shares below, as far as it fits.
  }

  // What is typed.
  const std = (gb: number, put: number): NonNullable<S3Entry['standard']> => ({ gb: r6(gb), put: Math.round(put) });
  const main: S3Entry = { region: 'us-east-1' };
  const replica: S3Entry | null = p.replica ? { region: 'us-west-2' } : null;
  const tierModel = (prefix: string) => tierLines(prefix).reduce((t, s) => t + q(s) * rate(s), 0);
  let tierCalc = 0,
    tierList = 0;
  const stdLine = file.s3.std as RateLine;
  const itFaLine = file.s3.itFa as RateLine;
  if (a === 'std') {
    main.standard = std(QT('std.storage'), Q('std.put'));
    tierCalc = tiered(QT('std.storage'), stdLine);
    tierList = tierModel('std.storage');
  } else if (a === 'it') {
    const fa = QT('it.fa.storage'),
      ia = Q('it.ia.storage'),
      aia = Q('it.aia.storage');
    tierList = tierModel('it.fa.storage');
    if (run.tiny) {
      // Files under 128 KB stay in Frequent, unmonitored, at Standard rates (form map services.it).
      main.standard = std(fa, Q('it.put'));
      tierCalc = tiered(fa, stdLine);
    } else {
      // Re-warming goes into the tier state, as AWS bills it: a re-read GB spends a month in
      // Frequent and two in Infrequent instead of Archive Instant Access (rewarm()), and a
      // working set kept warm all year stays in Frequent. What Archive Instant Access cannot
      // give up stays out, as notEntered.
      const rw = byName.get('it.rewarm'),
        ws = byName.get('it.ws.rewarm');
      const R = q(rw);
      const W = q(ws);
      const rates = s3Rates(file);
      const capped = ws !== undefined && Math.abs(ws.rate - (rates.std - rates.aia)) < 1e-12;
      const read = R + (capped || !ws ? 0 : (W * ws.rate) / rewarm(rates));
      const warm = capped ? W : 0;
      const want = 3 * read + warm;
      const k = want > 0 ? Math.min(1, aia / want) : 1;
      const shift = { fa: k * (read + warm), ia: k * 2 * read, aia: k * want };
      const rewarmList = (rw ? R * rw.rate : 0) + (ws ? W * ws.rate : 0);
      d.notEntered -= (1 - k) * rewarmList;
      if (k < 1) skipped.push({ line: 'it.rewarm', reason: REWARM_LEFT, monthly: (1 - k) * rewarmList });
      const fa2 = fa + shift.fa,
        ia2 = ia + shift.ia,
        aia2 = aia - shift.aia;
      const gb = fa2 + ia2 + aia2;
      const [sFa, sIa, sAia] = wholeShares([fa2, ia2, aia2]) as [number, number, number];
      main.int = { gb: r6(gb), ...intObjectSize(p.objKB), fa: sFa, ia: sIa, aia: sAia, put: Math.round(Q('it.put')) };
      const exact = gb > 0 ? { ...main.int, fa: (fa2 / gb) * 100, ia: (ia2 / gb) * 100, aia: (aia2 / gb) * 100 } : main.int;
      d.shares = intCost(main.int, file) - intCost(exact, file);
      // The model prices re-warmed Frequent time at the first tier's rate; the calculator tiers it.
      tierCalc = tiered(gb > 0 ? fa2 : 0, itFaLine);
      tierList += shift.fa * rates.std;
    }
  } else {
    main.gir = { gb: r6(Q('cs.gir.storage')), put: Math.round(Q('cs.put')), retrievalGB: r6(Q('cs.gir.retrieval') + Q('cs.ws.retrieval')) };
    main.da = { gb: r6(Q('cs.da.storage')), objectSize: CARGOSHIP_CHUNK_MB, objectUnit: 'MB', retrievalGB: r6(Q('cs.da.retrieval')) };
  }
  if (replica) {
    main.transferGB = r6(Q(`${a}.replica.transfer`));
    replica.da = { gb: r6(Q(`${a}.replica.storage`)), ...(a === 'cs' ? { objectSize: CARGOSHIP_CHUNK_MB, objectUnit: 'MB' as const } : objectSize(p.objKB)), retrievalGB: 0 };
  }
  d.tiers = tierCalc - tierList;

  const services: ServiceEntry[] = [];
  for (const [key, entry] of [[a, main], ['replica', replica]] as const) {
    if (!entry) continue;
    const c = calculatorCost(entry, file);
    d.transfer += c.transferMpr;
    d.overhead += c.daOverhead;
    // The calculator shows each service to the cent and adds those up.
    services.push({ key, region: entry.region, description: o.description, features: features(entry), values: fieldValues(entry), entry, expected: Math.round(c.total * 100) / 100 });
  }
  const expected = services.reduce((t, s) => t + s.expected, 0);
  // What is left over once every named cause is taken out.
  d.rounding = expected - model - (Object.values(d) as number[]).reduce((t, x) => t + x, 0);
  return { g: { name, services, model, expected }, d, skipped };
}

function assemble(head: Omit<CalcEstimate, 'groups' | 'model' | 'expected' | 'differences' | 'notEntered'>, parts: Part[]): CalcEstimate {
  const groups = parts.map((x) => x.g);
  const total = zero();
  for (const { d } of parts) for (const k of Object.keys(total) as DifferenceId[]) total[k] += d[k];
  const model = groups.reduce((t, g) => t + g.model, 0);
  const expected = groups.reduce((t, g) => t + g.expected, 0);
  const notEntered = new Map<string, NotEntered>();
  for (const x of parts.flatMap((q) => q.skipped)) {
    const was = notEntered.get(x.line);
    notEntered.set(x.line, { ...x, monthly: (was?.monthly ?? 0) + x.monthly });
  }
  return {
    ...head,
    groups,
    model: { monthly: model, twelveMonths: 12 * model },
    expected: { monthly: expected, twelveMonths: 12 * expected },
    differences: (Object.keys(DIFFERENCES) as DifferenceId[]).map((id) => ({ id, label: DIFFERENCES[id], monthly: total[id] })),
    notEntered: [...notEntered.values()],
  };
}

const money = (x: number) => `$${Math.round(x).toLocaleString('en-US')}`;

/** Every estimate says who made it: it sits in the calculator, and a share link can travel far from this page (#101). */
export const MADE_BY = 'Made with lading, an independent project not affiliated with AWS, from its own inputs; AWS has not reviewed it';

export type LabExport = {
  /** Preset id, or a name for a modified scenario. */
  preset: string;
  approach: ExportApproach;
  shape: Shape;
  case: Case;
  params: LabParams;
  /** Price change per year as a fraction, as simLab takes it. */
  priceChange: number;
  /** Run rate: the month to enter, 1-based; default the last month of the active period. */
  month?: number;
  /** The scenario's explorer URL. */
  url?: string;
  /** The band the calculator cannot show, e.g. from conservativeCase. */
  band?: string;
};

/** A lab's estimate in one shape and case. */
export function labEstimate(x: LabExport, file: RateFile): CalcEstimate {
  const run = simLab(x.params, s3Rates(file), { priceChange: x.priceChange });
  const name = `lading ${x.preset} ${x.approach} ${x.shape} ${x.case}`;
  const month = x.month ?? run.N;
  if (!(Number.isInteger(month) && month >= 1 && month <= run.M)) throw new RangeError(`month ${month} is outside 1..${run.M}`);
  const what =
    x.shape === 'run-rate'
      ? `Run rate: month ${month} of ${run.M}.`
      : `By year: each group is one year's average month, so its 12-month figure is that year's cost; the estimate's monthly total is a sum of yearly averages, not a run rate.`;
  const description = [name, what, x.band, MADE_BY, x.url].filter(Boolean).join(' · ');
  const parts =
    x.shape === 'run-rate'
      ? [group(run, x.params, x.approach, [month], file, null, { description })]
      : Array.from({ length: Math.ceil(run.M / 12) }, (_, y) => {
          const months = Array.from({ length: Math.min(12, run.M - 12 * y) }, (_, i) => 12 * y + i + 1);
          return group(run, x.params, x.approach, months, file, `Year ${y + 1}`, { description });
        });
  return assemble({ name, approach: x.approach, shape: x.shape, case: x.case, ...(x.shape === 'run-rate' ? { month } : {}), description }, parts);
}

export type PortfolioExport = {
  rows: { id: string; labs: number; params: LabParams }[];
  approach: ExportApproach;
  /** One payer account in the top tier from the first byte. */
  enterprise?: boolean;
  priceChange: number;
  /** Default: the last month of the longest active period. */
  month?: number;
  url?: string;
};

/**
 * The portfolio run rate: one group per row, `labs` identical labs each. The model prices
 * Standard tiers on the aggregate GB, pro rata (portfolio.ts); the calculator tiers each
 * group's entry on its own, which the tiers difference shows.
 */
export function portfolioEstimate(x: PortfolioExport, file: RateFile): CalcEstimate {
  const rates = s3Rates(file);
  const runs = x.rows.map((r) => simLab({ ...r.params, enterprise: x.enterprise ?? false }, rates, { priceChange: x.priceChange }));
  const month = x.month ?? Math.max(...runs.map((r) => r.N));
  const name = `lading portfolio ${x.approach} run-rate base`;
  const description = [name, `Run rate: month ${month}; one group per domain row.`, MADE_BY, x.url].filter(Boolean).join(' · ');
  // Pooled tiers: the payer account's tiered GB that month, priced once.
  const tierGB = runs.reduce((t, run, i) => {
    if (month > run.M) return t;
    const labs = (x.rows[i] as PortfolioExport['rows'][number]).labs;
    return t + labs * run.lines.filter((s) => s.approach === x.approach && s.stdTier !== undefined).reduce((u, s) => u + (s.quantity[month - 1] as number), 0);
  }, 0);
  const pooledPerGB = tierGB > 0 ? stdCost(tierGB, rates, x.enterprise ?? false) / tierGB : (rates.stdTiers[0]?.[1] ?? 0);
  const parts = x.rows.flatMap((r, i) => {
    const run = runs[i] as LabResult;
    if (month > run.M) return [];
    return [group(run, { ...r.params, enterprise: x.enterprise ?? false }, x.approach, [month], file, `${r.id} × ${r.labs}`, { scale: r.labs, pooledPerGB, description })];
  });
  return assemble({ name, approach: x.approach, shape: 'run-rate', case: 'portfolio', month, description }, parts);
}

// ---------------------------------------------------------------------------------------
// Presets and the conservative case

/** An unmodified preset's scenario, as the page builds it (site/src/storage/scenario.ts). */
export function presetScenario(preset: Preset, index: Pick<PresetIndex, 'priceChangePerYear'>, opts: { replica?: boolean; enterprise?: boolean } = {}): LabScenario {
  return {
    lab: preset.lab,
    enterprise: opts.enterprise ?? false,
    replica: opts.replica ?? false,
    ranges: labRanges(preset.lab, preset.ranges ?? {}),
    priceChange: index.priceChangePerYear,
  };
}

export type CaseInputs = { params: LabParams; priceChange: number; band?: string };

/** The page's band settings: seed 1, 80% of 8,192 Sobol' draws (site/src/storage/fixed.ts). */
export const PAGE_BANDS = { seed: 1, confidence: 0.8 as Confidence };

/**
 * A case's inputs. Base: the scenario's own, at its base price change. Conservative: the
 * draw nearest the upper quantile of the approach's total (labBands' conservativeDraw),
 * with the band stated, since the calculator cannot show one.
 */
export function caseInputs(s: LabScenario, approach: ExportApproach, c: Case, file: RateFile, bands: { seed: number; confidence: Confidence; draws?: number } = PAGE_BANDS): CaseInputs {
  if (c === 'base') return { params: scenarioParams(s, s.lab), priceChange: s.priceChange.base / 100 };
  return conservativeInputs(s, labMonteCarlo(s, s3Rates(file), { seed: bands.seed, confidence: bands.confidence, ...(bands.draws ? { draws: bands.draws } : {}) }), approach);
}

/** The conservative case from bands already drawn for `s` (the page's, from its worker pool). */
export function conservativeInputs(s: Pick<LabScenario, 'enterprise' | 'replica'>, mc: Pick<McResult, 'bands' | 'draws' | 'confidence'>, approach: ExportApproach): CaseInputs {
  const b = mc.bands[approach];
  const t = b.total;
  const cd = b.conservativeDraw;
  if (!t || !cd) throw new Error(`no band for ${approach}`);
  const pct = Math.round(mc.confidence * 100);
  return {
    params: scenarioParams(s, cd.lab),
    priceChange: cd.priceChange / 100,
    band: `${pct}% band of the total ${money(t.lower)}–${money(t.upper)} (base ${money(t.base)}); these are the inputs of draw ${cd.index + 1} of ${mc.draws}, nearest the upper end`,
  };
}

/** A preset's estimate in one shape and case. */
export function presetEstimate(
  preset: Preset,
  index: Pick<PresetIndex, 'priceChangePerYear'>,
  approach: ExportApproach,
  shape: Shape,
  c: Case,
  file: RateFile,
  opts: { replica?: boolean; month?: number; url?: string; bands?: { seed: number; confidence: Confidence; draws?: number } } = {},
): CalcEstimate {
  const s = presetScenario(preset, index, { replica: opts.replica ?? false });
  const inputs = caseInputs(s, approach, c, file, opts.bands ?? PAGE_BANDS);
  return labEstimate(
    {
      preset: preset.id,
      approach,
      shape,
      case: c,
      params: inputs.params,
      priceChange: inputs.priceChange,
      ...(opts.month !== undefined ? { month: opts.month } : {}),
      ...(opts.url ? { url: opts.url } : {}),
      ...(inputs.band ? { band: inputs.band } : {}),
    },
    file,
  );
}

/** Every number to at most 6 decimals: what is typed already is, and a long float fraction could read as a 12-digit account ID (CLAUDE.md rule 1). */
function tidy<T>(x: T): T {
  if (typeof x === 'number') return (Number.isFinite(x) ? Math.round(x * 1e6) / 1e6 : x) as T;
  if (Array.isArray(x)) return x.map(tidy) as T;
  if (typeof x === 'object' && x !== null) return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, tidy(v)])) as T;
  return x;
}

/** lading-estimate.json: the calculator part, and for a lab's run rate the in-console one. */
export function estimateFile(calc: CalcEstimate, file: RateFile, made: string, bcm?: BcmEstimate): EstimateFile {
  const s3 = file.offers.find((o) => o.serviceCode === 'AmazonS3' && o.region === file.region);
  return { format: ESTIMATE_FORMAT, version: 1, made, rateDate: s3?.publicationDate ?? '', calc: tidy(calc), ...(bcm ? { bcm: tidy(bcm) } : {}) };
}

