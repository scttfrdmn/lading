// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * The explorer's inputs fitted to an S3 bill, and the bill replayed from them (#52).
 *
 * The bill is read into the series a model run also yields (billview.ts): storage by
 * class, requests, monitoring objects, retrieval and transfer, month by month. The
 * approach is the storage class the bill holds most in. The fit then finds the inputs
 * that bill determines (#50, DETERMINES) by least squares on those quantities, which do
 * not depend on prices or discounts. Every other input stays at the base preset's
 * value, so the fit is of this lab given that preset.
 *
 * The model's month 1 is the month the backlog arrives. A bill can start then or later:
 * the month of the lab the bill starts at is fitted too, from 1 to 13 (beyond the
 * first year only the phase of the yearly growth step tells months apart).
 *
 * Ranges come from the fit: a 90% interval from the curvature of the misfit at the best
 * fit (Gauss–Newton), with residual noise of at least 1% of each series' level.
 */
import { DETERMINES } from './billmap.ts';
import { BILL_SERIES, billView, emptyProfile, quantityFromCost, rateKeyOf, seriesOf, type BillProfile, type SeriesId } from './billview.ts';
import { FILE_SIZE_STEPS_KB, DA_YEARS_OPTIONS } from './ranges.ts';
import type { RateFile } from './ratefile.ts';
import { simLab } from './storage.ts';
import { GB_PER_TB, type LabParams, type S3Rates } from './types.ts';

/** A bill row as the parser (#51) gives it; only usage charges are read. */
export type BillRowIn = { month: string; charge: string; serviceCode?: string; usageType: string; operation?: string; quantity: number; unit: string; cost: number };

export type FitApproach = 'std' | 'it' | 'cs';

/** The bill read into series, with what was found about it. */
export type Observed = {
  months: string[];
  profile: BillProfile;
  /** Region prefixes: '' is us-east-1. */
  home: string;
  /** The Region holding the second copy, if the bill shows one. */
  second?: string;
  /** Other Regions' storage that is not a second copy, with its share of all storage: not modelled. */
  elsewhere: { region: string; share: number }[];
  approach: FitApproach;
  /** Storage GB-months by group over the whole bill, for the page. */
  share: { std: number; it: number; cs: number; other: number };
  /** Usage rows priced from their cost because the file had no quantity. */
  fromCost: number;
  dropped: string[];
};

const STORAGE: readonly SeriesId[] = ['std', 'itFa', 'itIa', 'itAia', 'gir', 'da'];

/** The bill's usage rows into series. `drop`: months to leave out (a month still in progress). */
export function observe(rows: readonly BillRowIn[], file: Pick<RateFile, 's3'>, drop: readonly string[] = []): Observed {
  const usage = rows.filter((r) => r.charge === 'usage');
  const dropped = [...new Set(usage.map((r) => r.month).filter((m) => drop.includes(m)))].sort();
  const kept = usage.filter((r) => !drop.includes(r.month));
  const months = [...new Set(kept.map((r) => r.month))].sort();
  const at = new Map(months.map((m, i) => [m, i]));
  let fromCost = 0;
  const quantity = (r: BillRowIn) => {
    if (r.quantity !== 0 || r.cost === 0) return r.quantity;
    const k = rateKeyOf(r, file);
    const q = k ? quantityFromCost(file.s3[k], r.cost) : undefined;
    if (q === undefined) return 0;
    fromCost++;
    return q;
  };
  // The home Region sends the transfer to the second, if the bill has any; else it holds
  // the most storage outside Deep Archive (a full second copy in Deep Archive can hold more
  // than the original: each object adds 40 KB there). The second holds storage too.
  const out = new Map<string, number>(),
    warm = new Map<string, number>(),
    all = new Map<string, number>();
  const bump = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v);
  for (const r of kept) {
    const t = BETWEEN_PAIR.exec(r.usageType);
    if (t && /-Out-Bytes$/.test(r.usageType)) {
      bump(out, t[1] === 'USE1' ? '' : (t[1] as string), Math.abs(quantity(r)) + Math.abs(r.cost));
      continue;
    }
    const p = prefixOf(r.usageType);
    const s = seriesOf(r, file, p, undefined);
    if (!STORAGE.includes(s)) continue;
    bump(all, p, Math.abs(quantity(r)));
    if (s !== 'da') bump(warm, p, Math.abs(quantity(r)));
  }
  fromCost = 0;
  const top = (m: Map<string, number>) => [...m.entries()].sort((x, y) => y[1] - x[1])[0]?.[0];
  const home = top(out) ?? top(warm) ?? top(all) ?? '';
  const total = [...all.values()].reduce((t, v) => t + v, 0);
  // The explorer's second copy is the whole of the data again, in Deep Archive, in another
  // Region (#52). Storage elsewhere that is not that (data of its own in Oregon, say) is
  // not modelled: it is reported, not fitted.
  const homeStore = all.get(home) ?? 0;
  const isCopy = (p: string, v: number) => v - (warm.get(p) ?? 0) >= 0.5 * v && v >= 0.5 * homeStore && v <= 2 * homeStore;
  const second = [...all.entries()].filter(([p, v]) => p !== home && v > 0.001 * total && isCopy(p, v)).sort((x, y) => y[1] - x[1])[0]?.[0];
  const elsewhere = [...all.entries()]
    .filter(([p, v]) => p !== home && p !== second && v > 0.001 * total)
    .sort((x, y) => y[1] - x[1])
    .map(([region, v]) => ({ region, share: v / total }));
  const profile = emptyProfile(months.length);
  for (const r of kept) {
    const i = at.get(r.month) as number;
    const s = seriesOf(r, file, home, second);
    profile.quantity[s][i] = (profile.quantity[s][i] as number) + (s === 'other' ? 0 : quantity(r));
    profile.cost[s][i] = (profile.cost[s][i] as number) + r.cost;
  }
  const sum = (ss: readonly SeriesId[]) => ss.reduce((t, s) => t + profile.quantity[s].reduce((a, b) => a + b, 0), 0);
  const share = { std: sum(['std']), it: sum(['itFa', 'itIa', 'itAia']), cs: sum(['gir', 'da']), other: 0 };
  // Storage in classes the explorer does not model, by GB-months, from the home Region's other lines.
  share.other = kept.filter((r) => prefixOf(r.usageType) === home && seriesOf(r, file, home, second) === 'other' && r.unit === 'GB-Mo').reduce((t, r) => t + r.quantity, 0);
  const approach: FitApproach = share.it >= share.std && share.it >= share.cs ? 'it' : share.cs > share.std ? 'cs' : 'std';
  return { months, profile, home, ...(second !== undefined ? { second } : {}), elsewhere, approach, share, fromCost, dropped };
}

const PREFIX = /^([A-Z]{2,4}\d)-/;
const BETWEEN = /^[A-Z]{2,4}\d-[A-Z]{2,4}\d-/;
const BETWEEN_PAIR = /^([A-Z]{2,4}\d)-([A-Z]{2,4}\d)-/;
const prefixOf = (usageType: string) => (BETWEEN.test(usageType) ? '' : (PREFIX.exec(usageType)?.[1] ?? ''));

// ---------------------------------------------------------------------------------------
// The fit

/** Inputs a fit can set, in model units (LabParams). */
export const FIT_KEYS = ['backlog', 'tbYr', 'growth', 'cold', 'reread', 'ws', 'derived', 'objKB', 'daYears'] as const;
export type FitKey = (typeof FIT_KEYS)[number];

export type FittedInput = {
  key: FitKey;
  /** Model units; objKB and daYears as the page offers them. */
  value: number;
  /** The cheaper and the dearer end of the 90% interval, model units. */
  lax: number;
  conservative: number;
  /** What in the bill set it (#50). */
  from: string;
};

export type ReplayMonth = {
  month: string;
  /** Observed cost of the lines the model prices for this approach, before discounts. */
  observed: number;
  modelled: number;
  /** Observed cost of lines the explorer does not model. */
  other: number;
};

export type FitResult = {
  approach: FitApproach;
  /** The lab's month the bill starts at (1: the month the backlog arrived). */
  start: number;
  months: string[];
  /** The base preset's inputs with the fitted ones in. */
  params: LabParams;
  fitted: FittedInput[];
  /** Inputs the bill did not determine, left at the base preset's values. */
  notDetermined: (keyof LabParams)[];
  replay: ReplayMonth[];
  /** Largest |modelled − observed| / observed over the months. */
  worst: number;
  /**
   * Whether the first month holds less storage than the fit gives it (data that arrived
   * during it is billed for part of the month), and the largest difference after it.
   */
  firstPartial: boolean;
  worstAfterFirst: number;
  /** Root-mean-square misfit of the quantities, as a share of each series' level. */
  misfit: number;
  observed: Observed;
  notes: string[];
};

/** The series each approach's fit compares, and the replay prices. */
export const FIT_SERIES: Record<FitApproach, readonly SeriesId[]> = {
  std: ['std', 'put', 'second', 'xfer'],
  it: ['itFa', 'itIa', 'itAia', 'mon', 'put', 'second', 'xfer'],
  cs: ['gir', 'da', 'std', 'put', 'girRet', 'daRet', 'second', 'xfer'],
};

/** Months of the lab a bill can start at. */
const STARTS = Array.from({ length: 13 }, (_, i) => i + 1);
/** How much worse start 1 may fit, where the first month is partial, and still be taken. */
const START_TIE = 0.05;
/** Growth steps once a year: it takes this many months to see a step and what follows. */
const GROWTH_MONTHS = 15;

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const sq = (r: readonly number[]) => r.reduce((t, v) => t + v * v, 0);

/** Nelder–Mead on f from x0; returns the best point found. */
function nelderMead(f: (x: number[]) => number, x0: number[], step: number[], iters = 2000, tol = 1e-13): { x: number[]; f: number } {
  const n = x0.length;
  if (n === 0) return { x: [], f: f([]) };
  let pts = [x0, ...x0.map((_, i) => x0.map((v, j) => (i === j ? v + (step[j] as number) : v)))];
  let vals = pts.map(f);
  for (let it = 0; it < iters; it++) {
    const order = vals.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
    pts = order.map(([, i]) => pts[i] as number[]);
    vals = order.map(([v]) => v);
    const best = vals[0] as number,
      worst = vals[n] as number;
    if (Math.abs(worst - best) <= tol * (Math.abs(best) + tol)) break;
    const c = Array.from({ length: n }, (_, j) => pts.slice(0, n).reduce((t, p) => t + (p[j] as number), 0) / n);
    const at = (t: number) => c.map((v, j) => v + t * (v - ((pts[n] as number[])[j] as number)));
    const xr = at(1),
      fr = f(xr);
    if (fr < best) {
      const xe = at(2),
        fe = f(xe);
      if (fe < fr) [pts[n], vals[n]] = [xe, fe];
      else [pts[n], vals[n]] = [xr, fr];
    } else if (fr < (vals[n - 1] as number)) [pts[n], vals[n]] = [xr, fr];
    else {
      const xc = fr < worst ? at(0.5) : at(-0.5),
        fc = f(xc);
      if (fc < Math.min(fr, worst)) [pts[n], vals[n]] = [xc, fc];
      else {
        const b = pts[0] as number[];
        pts = pts.map((p, i) => (i === 0 ? p : p.map((v, j) => (b[j] as number) + 0.5 * (v - (b[j] as number)))));
        vals = pts.map((p, i) => (i === 0 ? (vals[0] as number) : f(p)));
      }
    }
  }
  const i = vals.indexOf(Math.min(...vals));
  return { x: pts[i] as number[], f: vals[i] as number };
}

/** min ‖b·u + t·v − w‖² over b, t ≥ 0. */
function nnls2(u: readonly number[], v: readonly number[], w: readonly number[]): [number, number] {
  let uu = 0,
    uv = 0,
    vv = 0,
    uw = 0,
    vw = 0;
  for (let i = 0; i < w.length; i++) {
    const a = u[i] as number,
      b = v[i] as number,
      c = w[i] as number;
    uu += a * a;
    uv += a * b;
    vv += b * b;
    uw += a * c;
    vw += b * c;
  }
  const det = uu * vv - uv * uv;
  if (det > 1e-12 * uu * vv) {
    const b = (uw * vv - vw * uv) / det,
      t = (vw * uu - uw * uv) / det;
    if (b >= 0 && t >= 0) return [b, t];
  }
  const onlyB: [number, number] = [uu > 0 ? Math.max(0, uw / uu) : 0, 0];
  const onlyT: [number, number] = [0, vv > 0 ? Math.max(0, vw / vv) : 0];
  const err = ([b, t]: [number, number]) => b * b * uu + t * t * vv + 2 * b * t * uv - 2 * b * uw - 2 * t * vw;
  return err(onlyB) <= err(onlyT) ? onlyB : onlyT;
}

export type FitOptions = {
  /** The base preset's inputs (model units): every input the bill does not determine comes from here. */
  base: LabParams;
  /** Months to leave out, e.g. the month in progress. */
  drop?: readonly string[];
  /** Fit as this approach instead of the one the bill holds most in. */
  approach?: FitApproach;
  /**
   * What the page can hold (model units): the fit searches within these bounds, and its
   * values are snapped to the steps, so the replay is what the page will show.
   */
  grid?: Partial<Record<GridKey, GridStep>>;
  /** Whose values the base holds, possessive, for the notes: "the preset’s" unless named. */
  baseName?: string;
};
export type GridKey = 'backlog' | 'tbYr' | 'growth' | 'cold' | 'reread' | 'ws' | 'derived';
export type GridStep = { min: number; max: number; step: number };

/** The inputs searched over for each approach, beyond backlog and new data a year (solved for directly). */
function outerKeys(a: FitApproach, months: number, tiny: boolean): FitKey[] {
  const keys: FitKey[] = [];
  if (months >= GROWTH_MONTHS) keys.push('growth');
  if (a === 'cs') keys.push('cold', 'reread', 'ws');
  if (a === 'it' && !tiny) keys.push('reread', 'ws');
  // Derived data shows as data that arrives (PUTs, transfer to a second copy) and then
  // leaves at its expiry age: a bill that sees no deletion leaves it undetermined.
  keys.push('derived');
  if (a === 'it' || a === 'std') keys.push('objKB');
  return keys;
}

/** Search coordinates ↔ inputs: file size in log, the rest as they are, within bounds. */
const BOUNDS: Record<FitKey, [number, number]> = { backlog: [0, 1e9], tbYr: [0, 1e9], growth: [-0.5, 2], cold: [0, 1], reread: [0, 1], ws: [0, 1], derived: [0, 0.95], objKB: [1, 1e8], daYears: [0, 5] };
const toX = (k: FitKey, v: number) => (k === 'objKB' ? Math.log(v) : v);
const fromX = (k: FitKey, x: number, lim: (k: FitKey) => [number, number] = (q) => BOUNDS[q]) => {
  const [lo, hi] = lim(k);
  return clamp(k === 'objKB' ? Math.exp(x) : x, lo, hi);
};
const STEP: Record<FitKey, number> = { backlog: 0, tbYr: 0, growth: 0.1, cold: 0.15, reread: 0.05, ws: 0.05, derived: 0.1, objKB: 1, daYears: 0 };
/** A change big enough to matter, to tell whether the bill responds to an input at all. */
const PROBE: Record<FitKey, number> = { backlog: 0.1, tbYr: 0.1, growth: 0.05, cold: 0.1, reread: 0.05, ws: 0.05, derived: 0.05, objKB: 0.7, daYears: 0 };

const snapKB = (kb: number) => FILE_SIZE_STEPS_KB.reduce((s, x) => (Math.abs(Math.log(x / kb)) < Math.abs(Math.log(s / kb)) ? x : s), FILE_SIZE_STEPS_KB[0] as number);

/** Fits the inputs to the bill, then replays them. */
export function fitBill(rows: readonly BillRowIn[], rates: S3Rates, file: Pick<RateFile, 's3'>, o: FitOptions): FitResult {
  const obs = observe(rows, file, o.drop);
  const a = o.approach ?? obs.approach;
  const J = obs.months.length;
  if (J === 0) throw new Error('the bill has no S3 usage to fit');
  const notes: string[] = [];
  const of = o.baseName ?? 'the preset’s';
  const grid = o.grid ?? {};
  const lim = (k: FitKey): [number, number] => {
    const g = grid[k as GridKey];
    return g ? [Math.max(BOUNDS[k][0], g.min), Math.min(BOUNDS[k][1], g.max)] : BOUNDS[k];
  };
  const q = obs.profile.quantity;
  const replica = obs.second !== undefined;
  const tiny = a === 'it' && q.mon.every((v) => v === 0) && q.itIa.every((v) => v === 0) && q.itAia.every((v) => v === 0);
  const series = FIT_SERIES[a];
  // Scales: storage series share the home Region's mean storage; the others their own
  // mean, or a hundredth of storage where the bill has none (so a model that makes some
  // is still penalised). Requests and monitoring the bill lacks are not compared.
  const mean = (xs: readonly number[]) => xs.reduce((t, v) => t + Math.abs(v), 0) / xs.length;
  const storage = Array.from({ length: J }, (_, j) => STORAGE.reduce((t, s) => t + (q[s][j] as number), 0));
  const sStore = Math.max(mean(storage), 1e-9);
  const scale: Partial<Record<SeriesId, number>> = {};
  for (const s of series) scale[s] = STORAGE.includes(s) || s === 'second' ? sStore : mean(q[s]) || (s === 'put' || s === 'mon' ? 0 : sStore / 100);
  const used = series.filter((s) => (scale[s] ?? 0) > 0);
  const target: number[] = [];
  for (const s of used) for (let j = 0; j < J; j++) target.push((q[s][j] as number) / (scale[s] as number));
  // Two kinds of figure only bound the model. PUT requests (#50): a real bill adds PUTs for
  // copies, multipart parts, overwrites and temporary files that no new data stands
  // behind, so the model is held to no more PUTs than the bill shows (+1). The first
  // month's storage: data that arrived during it is billed for part of the month, so the
  // model is held to no less than the bill shows (−1).
  const bound = used.flatMap((s) => Array.from({ length: J }, (_, j) => (s === 'put' ? 1 : j === 0 && (STORAGE.includes(s) || s === 'second') ? -1 : 0)));
  const side = (r: number, i: number) => (bound[i] === 1 ? Math.max(0, r) : bound[i] === -1 ? Math.min(0, r) : r);
  const twoSided = (xs: readonly number[]) => xs.filter((_, i) => bound[i] === 0);
  const targetTwo = twoSided(target);

  // The lab's active years must cover the latest start plus the bill. The fit runs only
  // the months it compares, with no hold period, at list price.
  const needed = Math.ceil(((STARTS[STARTS.length - 1] as number) + J) / 12);
  const base: LabParams = { ...o.base, edp: 0, ppa: 0, replica, years: Math.max(o.base.years, needed) };
  const fitBase: LabParams = { ...base, years: needed, hold: 0 };
  const run = (p: Partial<LabParams>) => billView(simLab({ ...fitBase, ...p }, rates, { panels: false }), a, rates, file);
  const sliceAt = (view: BillProfile, start: number): number[] => {
    const v: number[] = [];
    for (const s of used) for (let j = 0; j < J; j++) v.push((view.quantity[s][start - 1 + j] ?? 0) / (scale[s] as number));
    return v;
  };
  const vector = (p: Partial<LabParams>, start: number): number[] => sliceAt(run(p), start);
  const residuals = (p: Partial<LabParams>, start: number) =>
    vector(p, start).map((v, i) => side(v - (target[i] as number), i));

  // Backlog and new data a year enter every quantity in proportion, so for any choice of
  // the other inputs they are solved for directly: one run with only a backlog, one with
  // only new data, and the least-squares mix of the two.
  const keys = outerKeys(a, J, tiny);
  /** Search coordinates → inputs: `ks` from x, the rest from `fixed`. */
  const outerOf = (x: readonly number[], daYears: number, ks: readonly FitKey[] = keys, fixed: Partial<LabParams> = {}): Partial<LabParams> => {
    const p: Partial<LabParams> = { ...fixed, daYears };
    ks.forEach((k, i) => (p[k] = fromX(k, x[i] as number, lim)));
    return p;
  };
  const mix = (u: readonly number[], v: readonly number[]) => {
    const [b, t] = nnls2(twoSided(u), twoSided(v), targetTwo);
    const f = u.reduce((s, ui, i) => {
      const r = side(b * ui + t * (v[i] as number) - (target[i] as number), i);
      return s + r * r;
    }, 0);
    return { f, b, t };
  };
  const solve = (x: readonly number[], start: number, daYears: number, ks: readonly FitKey[] = keys, fixed: Partial<LabParams> = {}) => {
    const p = outerOf(x, daYears, ks, fixed);
    const m = mix(vector({ ...p, backlog: 1, tbYr: 0 }, start), vector({ ...p, backlog: 0, tbYr: 1 }, start));
    return { f: m.f, p: { ...p, backlog: m.b, tbYr: m.t } };
  };
  // The search starts from the preset, except file size, which the bill gives roughly
  // (#50): monitored GB per monitored object, or new GB per PUT.
  const sum = (xs: readonly number[]) => xs.reduce((t, v) => t + v, 0);
  const monitored = sum(q.itFa) + sum(q.itIa) + sum(q.itAia);
  const added = Math.max(0, (storage[J - 1] as number) - (J > 1 ? (storage[0] as number) : 0));
  const kbGuess = a === 'it' && sum(q.mon) > 0 ? (monitored / sum(q.mon)) * 1048576 : sum(q.put) > 0 && added > 0 ? (added / sum(q.put.slice(1))) * 1048576 : base.objKB;
  const x0 = keys.map((k) => toX(k, k === 'objKB' ? clamp(Number.isFinite(kbGuess) && kbGuess > 0 ? kbGuess : base.objKB, 1, 1e8) : k === 'growth' ? 0 : (base[k] as number)));
  const stepsOf = (ks: readonly FitKey[]) => ks.map((k) => STEP[k]);
  const steps = stepsOf(keys);

  // The Deep Archive lifecycle moves anything only if it falls inside the bill: lifecycles
  // past its end are all the same to it, and stand for one another.
  type Best = { f: number; p: Partial<LabParams>; start: number };
  // (0, no lifecycle, stands for them.)
  const visible = (d: number, start: number) => d > 0 && d * 12 < start + J - 1;
  const lifecycles = a === 'cs' ? [0, ...DA_YEARS_OPTIONS.filter((d) => visible(d, STARTS[STARTS.length - 1] as number))] : [base.daYears];
  // A short search at every (start, lifecycle) pair; the six best a little further; the
  // two best of those to the end.
  const quick: { start: number; daYears: number; x: number[]; f: number }[] = [];
  for (const daYears of lifecycles)
    for (const start of STARTS) {
      const r = nelderMead((x) => solve(x, start, daYears).f, x0, steps, 40 * Math.max(2, keys.length), 1e-6);
      quick.push({ start, daYears, x: r.x, f: r.f });
    }
  quick.sort((m, n) => m.f - n.f);
  const middle = quick.slice(0, 6).map((t) => {
    const r = nelderMead((x) => solve(x, t.start, t.daYears).f, t.x, steps, 300, 1e-9);
    return { ...t, x: r.x, f: r.f };
  });
  middle.sort((m, n) => m.f - n.f);
  /** The rest of the way from x: two passes, then every input at once. */
  const finish = (x: readonly number[], start: number, daYears: number, ks: readonly FitKey[], fixed: Partial<LabParams>): Best => {
    const st = stepsOf(ks);
    let r = nelderMead((y) => solve(y, start, daYears, ks, fixed).f, [...x], st);
    r = nelderMead((y) => solve(y, start, daYears, ks, fixed).f, r.x, st.map((v) => v / 10));
    const s0 = solve(r.x, start, daYears, ks, fixed);
    // Intelligent-Tiering's re-warming is capped by what Archive Instant Access holds,
    // which is not quite in proportion, so a last pass moves every input at once.
    const all: FitKey[] = ['backlog', 'tbYr', ...ks];
    const at = (y: readonly number[]): Partial<LabParams> => {
      const p: Partial<LabParams> = { ...s0.p };
      all.forEach((k, i) => (p[k] = fromX(k, y[i] as number, k === 'backlog' || k === 'tbYr' ? undefined : lim)));
      return p;
    };
    const xb = all.map((k) => toX(k, s0.p[k] as number));
    const sb = all.map((k, i) => (k === 'backlog' || k === 'tbYr' ? Math.max(Math.abs(xb[i] as number) * 0.02, (sStore / GB_PER_TB) * 1e-3) : STEP[k] / 5));
    const pol = nelderMead((y) => sq(residuals(at(y), start)), xb, sb);
    return pol.f < s0.f ? { f: pol.f, p: at(pol.x), start } : { f: s0.f, p: s0.p, start };
  };
  let b: Best | undefined;
  for (const t of middle.slice(0, 2)) {
    const r = finish(t.x, t.start, t.daYears, keys, {});
    if (!b || r.f < b.f * (1 - 1e-9) - 1e-15) b = r;
  }
  let best = b as Best;
  const daYears = best.p.daYears ?? base.daYears;
  // Storage that rises during the first month is data arriving in it (#123). Where the
  // floor on the first month holds the model above the bill, a later start with a smaller
  // backlog keeps the same data from the second month on and fits no better: the bill's
  // first month is taken as the backlog's wherever start 1 fits as well.
  const storeAt = used.flatMap((s, i) => (STORAGE.includes(s) ? [i * J] : []));
  const firstAbove = (p: Partial<LabParams>, start: number) => {
    const v = vector(p, start);
    return storeAt.reduce((t, i) => t + (v[i] as number), 0) > 1.05 * storeAt.reduce((t, i) => t + (target[i] as number), 0);
  };
  if (J > 1 && best.start > 1 && firstAbove(best.p, best.start)) {
    const q1 = quick.find((t) => t.start === 1 && t.daYears === daYears);
    const tries = [finish(keys.map((k) => xAt(best.p, k)), 1, daYears, keys, {}), ...(q1 ? [finish(q1.x, 1, daYears, keys, {})] : [])];
    const one = tries.reduce((m, n) => (n.f < m.f ? n : m));
    if (one.f <= best.f * (1 + START_TIE) + 1e-12 * target.length) best = one;
  }

  // What the bill determines. An input it does not respond to stays at the preset's
  // value. A share it leaves almost anywhere in its range (two inputs it cannot tell
  // apart, say) is not determined either: the widest is set at the preset's value and the
  // rest refitted, so they take up what it did, until every range left is informative.
  const NAMES: Partial<Record<FitKey, string>> = { growth: 'growth', cold: 'the share that is cold', reread: 'the share re-read', ws: 'the working set', derived: 'the derived share' };
  const fixed: Partial<LabParams> = {};
  let free: FitKey[] = [...keys];
  let kept: FitKey[] = [];
  let r0: number[] = [];
  let sds: number[] = [];
  for (;;) {
    r0 = residuals(best.p, best.start);
    kept = [];
    for (const k of ['backlog', 'tbYr', ...free] as FitKey[]) {
      const v = best.p[k] as number;
      // Both ways: a bound (PUTs, the first month) answers to a move one way only.
      const at = k === 'backlog' || k === 'tbYr' ? [v * (1 - PROBE[k]), v * (1 + PROBE[k]) + (sStore / GB_PER_TB) * 1e-4] : k === 'objKB' ? [v * PROBE[k], v / PROBE[k]] : [v - PROBE[k], v + PROBE[k]].map((x) => clamp(x, ...lim(k)));
      const moves = (x: number) => sq(residuals({ ...best.p, [k]: x }, best.start).map((m, i) => m - (r0[i] as number))) > 1e-10 * r0.length;
      // The base's value is kept only where it fits as well: else the fit's stays, as what the bill bounds.
      const atBase = sq(residuals({ ...best.p, [k]: base[k] as number }, best.start)) <= sq(r0) * (1 + 1e-6) + 1e-12 * r0.length;
      if (k === 'backlog' || k === 'tbYr' || at.some((x) => x !== v && moves(x)) || !atBase) kept.push(k);
      else {
        fixed[k] = base[k] as number;
        best = { ...best, p: { ...best.p, [k]: base[k] as number } };
      }
    }
    free = free.filter((k) => kept.includes(k));
    sds = sandwichSd(kept, best.p, best.start);
    const wide = kept
      .map((k, i) => ({ k, span: (2 * 1.645 * (sds[i] as number)) / (lim(k)[1] > 1 ? 1 : lim(k)[1] - lim(k)[0]) }))
      .filter((w) => w.k in NAMES && w.span >= 0.5)
      .sort((m, n) => n.span - m.span)[0];
    if (!wide) break;
    const x = xAt(best.p, wide.k);
    const sd = sds[kept.indexOf(wide.k)] as number;
    const pc = (v: number) => `${Math.round(clamp(v, ...lim(wide.k)) * 100)}%`;
    notes.push(`The bill leaves ${NAMES[wide.k] as string} anywhere from ${pc(x - 1.645 * sd)} to ${pc(x + 1.645 * sd)}: it stays at ${of} value, and what it cannot be told apart from takes up its share.`);
    fixed[wide.k] = base[wide.k] as number;
    free = free.filter((k) => k !== wide.k);
    best = finish(
      free.map((k) => xAt(best.p, k)),
      best.start,
      daYears,
      free,
      fixed,
    );
  }
  const nObs = r0.length;
  const fitted: Partial<LabParams> = { ...best.p };
  if (a === 'cs' && !visible(daYears, best.start)) {
    fitted.daYears = base.daYears;
    notes.push(`The bill ends before the Deep Archive lifecycle would move anything, so it stays at ${of} value.`);
  }

  // The page offers file sizes in steps: the fit snaps to the nearest (in log).
  const kbFit = fitted.objKB;
  if (kbFit !== undefined && kept.includes('objKB')) {
    fitted.objKB = snapKB(kbFit);
    if (Math.abs(Math.log(fitted.objKB / kbFit)) > 0.05) notes.push(`The bill gives a typical file of ${Math.round(kbFit).toLocaleString('en-US')} KB; the page’s nearest step is ${fitted.objKB.toLocaleString('en-US')} KB.`);
  }
  const params: LabParams = { ...base, ...fitted, edp: o.base.edp, ppa: o.base.ppa };
  // The page's steps and bounds.
  const LABEL: Record<GridKey, [string, (v: number) => string]> = {
    backlog: ['existing data', (v) => `${+v.toFixed(1)} TB`],
    tbYr: ['new data a year', (v) => `${+v.toFixed(1)} TB`],
    growth: ['growth', (v) => `${+(v * 100).toFixed(1)}%`],
    cold: ['the cold share', (v) => `${+(v * 100).toFixed(1)}%`],
    reread: ['the share restored a year', (v) => `${+(v * 100).toFixed(1)}%`],
    ws: ['the working set', (v) => `${+(v * 100).toFixed(1)}%`],
    derived: ['the derived share', (v) => `${+(v * 100).toFixed(1)}%`],
  };
  for (const k of Object.keys(grid) as GridKey[]) {
    const g = grid[k] as GridStep;
    if (!kept.includes(k)) continue;
    const v = params[k];
    const snapped = clamp(g.min + Math.round((v - g.min) / g.step) * g.step, g.min, g.max);
    if (v > g.max + g.step / 2 || v < g.min - g.step / 2) notes.push(`The bill gives ${LABEL[k][0]} of ${LABEL[k][1](v)}; the page goes ${v > g.max ? 'up' : 'down'} to ${LABEL[k][1](snapped)}, so that is what it uses.`);
    params[k] = +snapped.toFixed(10);
  }

  // Ranges: 90% from the sandwich covariance. Lax is the cheaper end: less data, slower
  // growth, fewer reads, more of it cold or derived, bigger files.
  const fittedInputs: FittedInput[] = kept.map((k, i): FittedInput => {
    const sd = sds[i] as number;
    const x = xAt(fitted, k, kbFit);
    let low = k === 'objKB' ? x - 1.645 * sd : clamp(x - 1.645 * sd, ...lim(k));
    let high = k === 'objKB' ? x + 1.645 * sd : clamp(x + 1.645 * sd, ...lim(k));
    if (k === 'objKB') {
      low = snapKB(Math.exp(clamp(low, 0, 20)));
      high = snapKB(Math.exp(clamp(high, 0, 20)));
    }
    const cheaperHigh = k === 'cold' || k === 'objKB' || k === 'derived';
    return { key: k, value: params[k] as number, lax: cheaperHigh ? high : low, conservative: cheaperHigh ? low : high, from: fromOf(k) };
  });
  if (a === 'cs' && params.daYears === daYears && visible(daYears, best.start)) fittedInputs.push({ key: 'daYears', value: daYears, lax: daYears, conservative: daYears, from: fromOf('daYears') });
  const b0 = best;

  /** An input in search coordinates. */
  function xAt(p: Partial<LabParams>, k: FitKey, kb?: number): number {
    return toX(k, (k === 'objKB' && kb !== undefined ? kb : p[k]) as number);
  }
  /**
   * Standard deviations of `ks` at p, from the sandwich covariance, which lets each month
   * and series carry its own misfit, with at least 1% of each series' level. A month that
   * alone sets an input (the backlog's month, say) is fitted almost exactly, so its misfit
   * is scaled by its leverage (HC3).
   */
  function sandwichSd(ks: readonly FitKey[], p: Partial<LabParams>, start: number): number[] {
    const r = residuals(p, start);
    const Jac = ks.map((k) => {
      const x = xAt(p, k);
      const h = k === 'backlog' || k === 'tbYr' ? Math.max(1e-6, Math.abs(x) * 1e-4) : 1e-4;
      const at = (xx: number) => residuals({ ...p, [k]: k === 'objKB' ? Math.exp(xx) : xx }, start);
      const up = at(x + h),
        dn = at(x - h);
      return up.map((u, i) => (u - (dn[i] as number)) / (2 * h));
    });
    const outer = (wt: readonly number[] | null) => ks.map((_, i) => ks.map((__, j) => (Jac[i] as number[]).reduce((t, x, m) => t + x * ((Jac[j] as number[])[m] as number) * (wt ? (wt[m] as number) : 1), 0)));
    const inv = invert(outer(null));
    if (!inv) return ks.map(() => Infinity);
    const lev = r.map((_, m) => ks.reduce((t, __, i) => t + ks.reduce((u, ___, j) => u + ((Jac[i] as number[])[m] as number) * ((inv[i] as number[])[j] as number) * ((Jac[j] as number[])[m] as number), 0), 0));
    const w = r.map((v, m) => Math.max((v / (1 - Math.min(lev[m] as number, 0.99))) ** 2, 1e-4));
    const meat = outer(w);
    const mul = (x: number[][], y: number[][]) => x.map((row) => ks.map((_, j) => row.reduce((t, v, m) => t + v * ((y[m] as number[])[j] as number), 0)));
    const cov = mul(mul(inv, meat), inv);
    return ks.map((_, i) => Math.sqrt(Math.max(0, (cov[i] as number[])[i] as number)));
  }

  // Replay: the inputs as the page will hold them, at list price, against the bill's cost
  // of the same kinds of line. Lines of kinds this approach does not bill count as other.
  const view = billView(simLab({ ...params, edp: 0, ppa: 0 }, rates), a, rates, file);
  const unpriced = BILL_SERIES.filter((s) => !series.includes(s));
  const replay: ReplayMonth[] = obs.months.map((month, j) => ({
    month,
    observed: series.reduce((t, s) => t + (obs.profile.cost[s][j] as number), 0),
    modelled: series.reduce((t, s) => t + (view.cost[s][b0.start - 1 + j] ?? 0), 0),
    other: unpriced.reduce((t, s) => t + (obs.profile.cost[s][j] as number), 0),
  }));
  const worst = replay.reduce((w, m) => Math.max(w, m.observed > 0 ? Math.abs(m.modelled - m.observed) / m.observed : m.modelled > 0 ? Infinity : 0), 0);

  if (fittedInputs.some((x) => x.key === 'ws')) notes.push(`The working set is fitted with its full reads a year at ${of} ${o.base.wsReads}: a bill shows the share kept warm or read, not how often each byte is.`);
  if (fittedInputs.some((x) => x.key === 'derived')) notes.push(`Derived data is fitted with its expiry age at ${of} ${o.base.expire} months: a bill shows data leaving, not why.`);
  if (a === 'cs') notes.push(`CargoShip archives are stored compressed, so the data sizes are read at ${of} compression of ${+o.base.ratio.toFixed(2)} : 1.`);
  if (J < GROWTH_MONTHS) notes.push(`${J} months is too few to see growth, which steps once a year: it stays at ${of} value.`);
  if (obs.home !== '') notes.push(`The bill’s storage is mostly in ${obs.home}; the explorer prices US East (N. Virginia), so the replay is at those rates.`);
  if (obs.fromCost) notes.push(`${obs.fromCost} lines had a cost and no quantity (a Cost Explorer cost download); their quantities are the cost at list price.`);
  const firstModel = STORAGE.reduce((t, sr) => t + (view.quantity[sr][b0.start - 1] ?? 0), 0);
  const firstPartial = J > 1 && firstModel > 1.05 * (storage[0] as number);
  const off = (m: ReplayMonth) => (m.observed > 0 ? Math.abs(m.modelled - m.observed) / m.observed : m.modelled > 0 ? Infinity : 0);
  const worstAfterFirst = replay.slice(1).reduce((w, m) => Math.max(w, off(m)), 0);
  if (firstPartial)
    notes.push(`The first month holds ${Math.round((100 * (storage[0] as number)) / firstModel)}% of the storage the fit gives it: data that arrived during that month is billed for part of it, so the fit holds the first month to no less than the bill, and its replay reads high.`);
  if (obs.elsewhere.length)
    notes.push(
      `Storage in ${obs.elsewhere.map((e) => `${e.region || 'US East (N. Virginia)'} (${Math.round(e.share * 100)}% of all storage)`).join(', ')} is not a second copy of the home Region’s data (the explorer’s copy is all of it again, in Deep Archive): it is left out of the fit and counted as not modelled.`,
    );
  if (obs.dropped.length) notes.push(`Left out as still in progress: ${obs.dropped.join(', ')}.`);
  const determined = new Set<keyof LabParams>([...fittedInputs.map((f) => f.key), 'replica']);
  const notDetermined = (Object.keys(o.base) as (keyof LabParams)[]).filter((k) => !determined.has(k) && k !== 'edp' && k !== 'ppa' && k !== 'enterprise');
  return { approach: a, start: b0.start, months: obs.months, params, fitted: fittedInputs, notDetermined, replay, worst, firstPartial, worstAfterFirst, misfit: Math.sqrt(b0.f / Math.max(1, nObs)), observed: obs, notes };
}

const fromOf = (key: FitKey): string => DETERMINES.find((d) => d.inputs.includes(key))?.from ?? '';

/** Inverse of a small symmetric matrix (Gauss–Jordan); null if singular. */
function invert(m: number[][]): number[][] | null {
  const n = m.length;
  const a = m.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs((a[r] as number[])[c] as number) > Math.abs((a[p] as number[])[c] as number)) p = r;
    if (Math.abs((a[p] as number[])[c] as number) < 1e-300) return null;
    [a[c], a[p]] = [a[p] as number[], a[c] as number[]];
    const row = a[c] as number[];
    const d = row[c] as number;
    for (let j = 0; j < 2 * n; j++) row[j] = (row[j] as number) / d;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const rr = a[r] as number[];
      const f = rr[c] as number;
      if (f !== 0) for (let j = 0; j < 2 * n; j++) rr[j] = (rr[j] as number) - f * (row[j] as number);
    }
  }
  return a.map((row) => row.slice(n));
}
