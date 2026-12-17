// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Storage model: the reference artifact's stdCost and simLab (#10), refactored so the
 * simulation emits billing lines (#11). Every total, monthly series and component is a
 * sum over LineSeries costs. Quantities follow the reference's rules unchanged; the
 * golden suite checks the result against the reference to ≤ 1e-9 relative.
 *
 * The reference keeps the enterprise flag in module state set by simLab; here it is an
 * argument.
 */
import {
  APPROACHES,
  GB_PER_TB,
  type Approach,
  type ApproachResult,
  type Component,
  type LabParams,
  type LabResult,
  type LineItem,
  type LineSeries,
  type RateRef,
  type S3Rates,
} from './types.ts';

const GB = GB_PER_TB;

/** GB in Standard volume tier i for `gb` stored; enterprise puts everything in the top tier. */
function tierQuantity(t: S3Rates['stdTiers'], i: number, gb: number, enterprise: boolean): number {
  if (enterprise) return i === t.length - 1 ? gb : 0;
  const next = t[i + 1];
  return Math.max(0, Math.min(gb, next ? next[0] : Infinity) - (t[i] as readonly [number, number])[0]);
}

/** GB in each Standard volume tier for `gb` stored; enterprise puts everything in the top tier. */
export function stdTierQuantities(gb: number, rates: S3Rates, enterprise: boolean): number[] {
  const t = rates.stdTiers;
  if (t.length === 0) throw new Error('stdTiers is empty');
  return t.map((_, i) => tierQuantity(t, i, gb, enterprise));
}

/** Standard volume tiers; an enterprise payer account bills at the top tier from the first byte. */
export function stdCost(gb: number, rates: S3Rates, enterprise: boolean): number {
  const t = rates.stdTiers;
  if (t.length === 0) throw new Error('stdTiers is empty');
  let c = 0;
  for (let i = 0; i < t.length; i++) c += tierQuantity(t, i, gb, enterprise) * (t[i] as readonly [number, number])[1];
  return c;
}

export type SimOptions = {
  /**
   * Compute the "where the bytes sit" display series (itTiers, csTiers, itCost, csCost)
   * and each line's monthly `cost`. Default true. Monte Carlo draws skip them (lines then
   * carry quantities but an empty `cost`); the approach sums do not depend on them.
   */
  panels?: boolean;
  /**
   * Change in S3 list prices per year, as a fraction (SPEC §4.5 "price change per year";
   * default 0). Every S3 line in month m costs (1 + g)^⌊(m−1)/12⌋ times its year-1
   * rate; the campus rate is an input and does not move.
   */
  priceChange?: number;
  /**
   * Deep Archive's per-object overhead (#93): for each object, 32 KB at the Deep Archive
   * rate and 8 KB at the S3 Standard rate, as AWS bills it and calculator.aws prices it.
   * Default true. The reference left it out, so the golden suite runs with false.
   */
  daOverhead?: boolean;
};

/** Re-warming a cold IT object: back to Frequent for a month, then two months in Infrequent. */
export function rewarm(rates: S3Rates): number {
  return rates.std - rates.aia + 2 * (rates.ia - rates.aia);
}

/** Collects one quantity per line per month; costs and sums are taken once at the end. */
class LineBook {
  readonly lines: LineSeries[] = [];
  constructor(private readonly months: number) {}

  def(line: string, approach: Approach, component: Component, unit: string, rate: number, discount: number, ref?: RateRef, stdTier?: number): LineSeries {
    const quantity: number[] = [];
    for (let i = 0; i < this.months; i++) quantity.push(0);
    const s: LineSeries = { line, approach, component, unit, rate, discount, quantity, cost: [] };
    if (ref) {
      s.serviceCode = ref.serviceCode;
      s.usageType = ref.usageType;
      s.operation = ref.operation;
    }
    if (stdTier !== undefined) s.stdTier = stdTier;
    this.lines.push(s);
    return s;
  }
}

/** Deep Archive's per-object overhead, GB: 32 KB at Deep Archive rates and 8 KB at Standard (S3 pricing; #93). */
export const OVERHEAD_DA_GB = 32 / 1048576;
export const OVERHEAD_STD_GB = 8 / 1048576;

/** Month-by-month cohort simulation of one lab under each approach. */
export function simLab(p: LabParams, rates: S3Rates, opts: SimOptions = {}): LabResult {
  const panels = opts.panels ?? true;
  const daOverhead = opts.daOverhead ?? true;
  const R = rates;
  const REWARM = rewarm(R);
  const enterprise = p.enterprise;

  const N = p.years * 12,
    T = p.hold * 12,
    M = N + T,
    add0 = (p.tbYr * GB) / 12,
    tiny = p.objKB < 128,
    objPerGB = 1048576 / p.objKB,
    rr = p.reread / 12;
  const disc = (1 - p.edp) * (1 - p.ppa),
    dupf = 1 + p.dup,
    wsr = (p.ws * p.wsReads) / 12;
  /* re-warm per read, capped at staying Frequent all year */
  const itWsPerGB = Math.min(p.wsReads * REWARM, 12 * (R.std - R.aia)) / 12;
  const S = p.daYears > 0 ? p.daYears * 12 : Infinity,
    E = p.expire,
    cs = 1 / p.ratio,
    chunkPerGB = 1024 / R.chunkMB;

  // Line definitions, in the order they are summed.
  const book = new LineBook(M);
  const def = book.def.bind(book);
  const ref = R.refs ?? {};
  const tiers = (prefix: string, approach: Approach, discount: number, r?: RateRef) =>
    R.stdTiers.map(([, rate], i) => def(`${prefix}.t${i + 1}`, approach, 'storage', 'GB-Mo', rate, discount, r, i).quantity);
  // naive: final size × Standard list price × whole horizon (no billing line behind it)
  const naiveT = tiers('naive.storage', 'naive', disc);
  const naiveRep = def('naive.replica.storage', 'naive', 'storage', 'GB-Mo', R.replicaDa, disc).quantity;
  // std: S3 Standard on what is stored
  const stdT = tiers('std.storage', 'std', disc, ref.std);
  const stdRep = def('std.replica.storage', 'std', 'storage', 'GB-Mo', R.replicaDa, disc, ref.replicaDa).quantity;
  // Deep Archive's per-object overhead, per copy: 32 KB at Deep Archive and 8 KB at Standard rates (#93).
  const overhead = (prefix: string, approach: Approach, da: number, daRef: RateRef | undefined, std: number, stdRef: RateRef | undefined) => [
    def(`${prefix}.overhead`, approach, 'storage', 'GB-Mo', da, disc, daRef).quantity,
    def(`${prefix}.overhead.std`, approach, 'storage', 'GB-Mo', std, disc, stdRef).quantity,
  ];
  const stdRepOv = overhead('std.replica', 'std', R.replicaDa, ref.replicaDa, R.replicaStd, ref.replicaStd);
  const stdXfer = def('std.replica.transfer', 'std', 'storage', 'GB', R.xfer, disc, ref.xfer).quantity;
  const stdPut = def('std.put', 'std', 'put', 'Requests', R.putStd, disc, ref.putStd).quantity;
  // it: Intelligent-Tiering; objects under 128 KB stay in Frequent (Standard rates), unmonitored
  const itT = tiers('it.fa.storage', 'it', disc, ref.itFa);
  const itIa = def('it.ia.storage', 'it', 'storage', 'GB-Mo', R.ia, disc, ref.ia).quantity;
  const itAia = def('it.aia.storage', 'it', 'storage', 'GB-Mo', R.aia, disc, ref.aia).quantity;
  const itRep = def('it.replica.storage', 'it', 'storage', 'GB-Mo', R.replicaDa, disc, ref.replicaDa).quantity;
  const itRepOv = overhead('it.replica', 'it', R.replicaDa, ref.replicaDa, R.replicaStd, ref.replicaStd);
  const itXfer = def('it.replica.transfer', 'it', 'storage', 'GB', R.xfer, disc, ref.xfer).quantity;
  const itMon = def('it.monitoring', 'it', 'monitoring', 'Objects', R.mon, disc, ref.mon).quantity;
  const itRewarm = def('it.rewarm', 'it', 'reread', 'GB', REWARM, disc).quantity;
  const itWs = def('it.ws.rewarm', 'it', 'reread', 'GB-Mo', itWsPerGB, disc).quantity;
  const itPut = def('it.put', 'it', 'put', 'Requests', R.putIt, disc, ref.putIt).quantity;
  // cs: CargoShip archives in GIR, cold share and lifecycle to Deep Archive
  const csGir = def('cs.gir.storage', 'cs', 'storage', 'GB-Mo', R.gir, disc, ref.gir).quantity;
  const csDa = def('cs.da.storage', 'cs', 'storage', 'GB-Mo', R.da, disc, ref.da).quantity;
  const csDaOv = overhead('cs.da', 'cs', R.da, ref.da, R.std, ref.std);
  const csRep = def('cs.replica.storage', 'cs', 'storage', 'GB-Mo', R.replicaDa, disc, ref.replicaDa).quantity;
  const csRepOv = overhead('cs.replica', 'cs', R.replicaDa, ref.replicaDa, R.replicaStd, ref.replicaStd);
  const csXfer = def('cs.replica.transfer', 'cs', 'storage', 'GB', R.xfer, disc, ref.xfer).quantity;
  const csGirRet = def('cs.gir.retrieval', 'cs', 'reread', 'GB', R.girRet, disc, ref.girRet).quantity;
  const csDaRet = def('cs.da.retrieval', 'cs', 'reread', 'GB', R.daRet, disc, ref.daRet).quantity;
  const csWsRet = def('cs.ws.retrieval', 'cs', 'reread', 'GB', R.girRet, disc, ref.girRet).quantity;
  const csPut = def('cs.put', 'cs', 'put', 'Requests', R.putGir, disc, ref.putGir).quantity;
  // campus rate on the stored volume; S3 discounts do not apply
  const campus = def('campus.storage', 'campus', 'storage', 'TB-Mo', p.campus / 12, 1).quantity;
  const tierRates = R.stdTiers;
  const setTiers = (q: number[][], m: number, gb: number) => {
    for (let i = 0; i < q.length; i++) (q[i] as number[])[m - 1] = tierQuantity(tierRates, i, gb, enterprise);
  };

  const itTiers: [number, number, number][] = [],
    csTiers: [number, number][] = [],
    itCost: [number, number, number][] = [],
    csCost: [number, number][] = [],
    storedTB: number[] = [];

  // Cohorts by arrival month 1..N: non-derived (ND), derived that expires (DE) and derived
  // that is kept (DK); the backlog arrives in month 1, warm (bw) and cold (bc). A cohort's
  // billing class depends only on its age, so prefix sums over arrival months give each
  // month's quantities in O(1) instead of a pass over every cohort (#20).
  const bg = p.backlog * GB;
  const bc = p.backlog > 0 && p.cold > 0 ? bg * p.cold : 0;
  const bw = p.backlog > 0 && p.cold < 1 ? bg * (1 - p.cold) : 0;
  const ND = new Float64Array(M + 1),
    PND = new Float64Array(M + 1),
    PDE = new Float64Array(M + 1),
    PDK = new Float64Array(M + 1);
  for (let m = 1; m <= M; m++) {
    let nd = 0,
      de = 0,
      dk = 0;
    if (m <= N) {
      const add = add0 * Math.pow(1 + p.growth, Math.floor((m - 1) / 12));
      if (p.derived < 1) nd = add * (1 - p.derived);
      if (p.derived > 0) {
        // The reference expires all derived data (expiredShare = 1).
        if (p.expiredShare >= 1) de = add * p.derived;
        else {
          const dgb = add * p.derived;
          if (p.expiredShare > 0) de = dgb * p.expiredShare;
          dk = dgb * (1 - p.expiredShare);
        }
      }
    }
    ND[m] = nd;
    PND[m] = (PND[m - 1] as number) + nd;
    PDE[m] = (PDE[m - 1] as number) + de;
    PDK[m] = (PDK[m - 1] as number) + dk;
  }
  /** Σ over arrival months lo..hi of a prefix-summed series. */
  const rs = (P: Float64Array, lo: number, hi: number) => {
    const a = Math.max(1, lo);
    return hi < a ? 0 : (P[hi] as number) - (P[a - 1] as number);
  };

  let peak = p.backlog * GB;
  for (let yy = 0; yy < p.years; yy++) peak += p.tbYr * GB * Math.pow(1 + p.growth, yy);

  // Derived data that arrived in month k has expired in month m once m - k >= E.
  let ke = 0;
  /** Warm data alive in the current month that arrived in months lo..hi. */
  const alive = (lo: number, hi: number) =>
    rs(PND, lo, hi) + rs(PDK, lo, hi) + (lo <= 1 && 1 <= hi ? bw : 0) + rs(PDE, Math.max(lo, ke + 1), hi);

  for (let m = 1; m <= M; m++) {
    ke = Math.floor(m - E);
    const stored = alive(1, m) + bc;
    const raw = rs(PND, 1, m) + bw + bc;
    const newRaw = (ND[m] as number) + (m === 1 ? bw + bc : 0);
    const newGB = alive(m, m) + (m === 1 ? bc : 0);
    const fa = newGB;
    const ia = alive(m - 2, m - 1) + (m === 2 || m === 3 ? bc : 0);
    const aia = alive(1, m - 3) + (m >= 4 ? bc : 0);
    // CargoShip: the cold backlog goes straight to Deep Archive; the rest after S months.
    const kS = Number.isFinite(S) ? Math.floor(m - S) : 0;
    const da = (bc + alive(1, kS)) * cs,
      gir = alive(kS + 1, m) * cs,
      girOld = alive(kS + 1, m - 3) * cs;

    const i = m - 1;
    /* loose-file paths carry duplicates and versions; packed archives are deduplicated */
    setTiers(naiveT, m, peak * dupf);
    setTiers(stdT, m, stored * dupf);
    setTiers(itT, m, (tiny ? stored : fa) * dupf);
    stdPut[i] = newGB * objPerGB;
    itPut[i] = newGB * objPerGB;
    if (!tiny) {
      itIa[i] = ia * dupf;
      itAia[i] = aia * dupf;
      itMon[i] = stored * dupf * objPerGB;
      itRewarm[i] = aia * dupf * rr;
      itWs[i] = stored * p.ws;
    }
    csGir[i] = gir;
    csDa[i] = da;
    csGirRet[i] = girOld * rr;
    csDaRet[i] = da * rr;
    csWsRet[i] = gir * wsr;
    csPut[i] = newGB * cs * chunkPerGB;
    if (p.replica) {
      naiveRep[i] = raw;
      stdRep[i] = raw;
      stdXfer[i] = newRaw;
      itRep[i] = raw;
      itXfer[i] = newRaw;
      csRep[i] = raw * cs;
      csXfer[i] = newRaw * cs;
    }
    if (daOverhead) {
      // Objects in Deep Archive: the lab's files in a loose-file copy, CargoShip's chunks in an archive one.
      const put = (q: number[][], objects: number) => {
        (q[0] as number[])[i] = objects * OVERHEAD_DA_GB;
        (q[1] as number[])[i] = objects * OVERHEAD_STD_GB;
      };
      put(csDaOv, da * chunkPerGB);
      if (p.replica) {
        put(stdRepOv, raw * objPerGB);
        put(itRepOv, raw * objPerGB);
        put(csRepOv, raw * cs * chunkPerGB);
      }
    }
    campus[i] = stored / GB;

    storedTB.push(stored / GB);
    if (!panels) continue;
    // "Where the bytes sit" panels, as in the reference (storage cost before duplicates and discounts).
    itTiers.push(tiny ? [stored / GB, 0, 0] : [fa / GB, ia / GB, aia / GB]);
    csTiers.push([gir / GB, da / GB]);
    // For small files the reference shows the Standard bill here: with the replica and after discounts.
    let tinyStd = 0;
    if (tiny) {
      tinyStd = stdCost(stored * dupf, R, enterprise);
      if (p.replica) tinyStd += raw * R.replicaDa + newRaw * R.xfer;
      if (p.replica && daOverhead) tinyStd += raw * objPerGB * (OVERHEAD_DA_GB * R.replicaDa + OVERHEAD_STD_GB * R.replicaStd);
      tinyStd *= disc;
    }
    itCost.push(tiny ? [tinyStd, 0, 0] : [stdCost(fa, R, enterprise), ia * R.ia, aia * R.aia]);
    csCost.push([gir * R.gir, da * R.da]);
  }

  // Price index by month for S3 lines (1 throughout unless a price change is given).
  const g = opts.priceChange ?? 0;
  const priceIndex: number[] = [];
  for (let i = 0; i < M; i++) priceIndex.push(g === 0 ? 1 : Math.pow(1 + g, Math.floor(i / 12)));

  // Costs, then every sum from them.
  const byApproach = Object.fromEntries(APPROACHES.map((a) => [a, emptyApproach(M)])) as Record<Approach, ApproachResult>;
  for (const s of book.lines) {
    const v = byApproach[s.approach];
    const indexed = g !== 0 && s.approach !== 'campus';
    const q = s.quantity,
      cost = s.cost,
      monthly = v.monthly;
    let sum = 0;
    for (let i = 0; i < M; i++) {
      const c = indexed ? (q[i] as number) * s.rate * (priceIndex[i] as number) * s.discount : (q[i] as number) * s.rate * s.discount;
      if (panels) cost.push(c);
      monthly[i] = (monthly[i] as number) + c;
      sum += c;
    }
    v[s.component] += sum;
  }
  for (const a of APPROACHES) {
    const v = byApproach[a];
    for (let i = 0; i < M; i++) {
      v.total += v.monthly[i] as number;
      if (i + 1 > N) v.tail += v.monthly[i] as number;
    }
  }

  return { ...byApproach, lines: book.lines, priceIndex, itTiers, csTiers, itCost, csCost, stored: storedTB, peakTB: peak / GB, tiny, N, M };
}

function emptyApproach(M: number): ApproachResult {
  const monthly: number[] = [];
  for (let i = 0; i < M; i++) monthly.push(0);
  return { storage: 0, monitoring: 0, reread: 0, put: 0, total: 0, tail: 0, monthly };
}

/** Row form of the line series: one LineItem per line per month with a non-zero quantity. */
export function lineItems(result: Pick<LabResult, 'lines' | 'priceIndex'>): LineItem[] {
  const out: LineItem[] = [];
  for (const s of result.lines) {
    const indexed = s.approach !== 'campus';
    s.quantity.forEach((quantity, i) => {
      if (quantity === 0) return;
      const item: LineItem = {
        month: i + 1,
        approach: s.approach,
        line: s.line,
        quantity,
        unit: s.unit,
        rate: indexed ? s.rate * (result.priceIndex[i] as number) : s.rate,
        discount: s.discount,
        cost: s.cost[i] as number,
      };
      if (s.serviceCode !== undefined) item.serviceCode = s.serviceCode;
      if (s.usageType !== undefined) item.usageType = s.usageType;
      if (s.operation !== undefined) item.operation = s.operation;
      out.push(item);
    });
  }
  return out;
}
