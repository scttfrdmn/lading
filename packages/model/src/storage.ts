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
  type S3Rates,
} from './types.ts';

const GB = GB_PER_TB;

/** GB in each Standard volume tier for `gb` stored; enterprise puts everything in the top tier. */
export function stdTierQuantities(gb: number, rates: S3Rates, enterprise: boolean): number[] {
  const t = rates.stdTiers;
  if (t.length === 0) throw new Error('stdTiers is empty');
  if (enterprise) return t.map((_, i) => (i === t.length - 1 ? gb : 0));
  return t.map(([lo], i) => {
    const next = t[i + 1];
    return Math.max(0, Math.min(gb, next ? next[0] : Infinity) - lo);
  });
}

/** Standard volume tiers; an enterprise payer account bills at the top tier from the first byte. */
export function stdCost(gb: number, rates: S3Rates, enterprise: boolean): number {
  const q = stdTierQuantities(gb, rates, enterprise);
  let c = 0;
  rates.stdTiers.forEach(([, rate], i) => {
    c += (q[i] as number) * rate;
  });
  return c;
}

/** Re-warming a cold IT object: back to Frequent for a month, then two months in Infrequent. */
export function rewarm(rates: S3Rates): number {
  return rates.std - rates.aia + 2 * (rates.ia - rates.aia);
}

type Cohort = { gb: number; m0: number; cold: boolean; derived: boolean; expires: boolean };

/** Collects one quantity per line per month; costs and sums are taken once at the end. */
class LineBook {
  readonly lines: LineSeries[] = [];
  private byId = new Map<string, LineSeries>();
  constructor(private readonly months: number) {}

  def(line: string, approach: Approach, component: Component, unit: string, rate: number, discount: number): void {
    const s: LineSeries = { line, approach, component, unit, rate, discount, quantity: new Array<number>(this.months).fill(0), cost: [] };
    this.lines.push(s);
    this.byId.set(line, s);
  }

  set(line: string, m: number, quantity: number): void {
    (this.byId.get(line) as LineSeries).quantity[m - 1] = quantity;
  }
}

/** Month-by-month cohort simulation of one lab under each approach. */
export function simLab(p: LabParams, rates: S3Rates): LabResult {
  const R = rates;
  const REWARM = rewarm(R);
  const enterprise = p.enterprise;
  const tierQ = (gb: number) => stdTierQuantities(gb, R, enterprise);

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
  const tiers = (prefix: string, approach: Approach, discount: number) =>
    R.stdTiers.forEach(([, rate], i) => book.def(`${prefix}.t${i + 1}`, approach, 'storage', 'GB-Mo', rate, discount));
  // naive: final size × Standard list price × whole horizon
  tiers('naive.storage', 'naive', disc);
  book.def('naive.replica.storage', 'naive', 'storage', 'GB-Mo', R.da, disc);
  // std: S3 Standard on what is stored
  tiers('std.storage', 'std', disc);
  book.def('std.replica.storage', 'std', 'storage', 'GB-Mo', R.da, disc);
  book.def('std.replica.transfer', 'std', 'storage', 'GB', R.xfer, disc);
  book.def('std.put', 'std', 'put', 'Requests', R.putStd, disc);
  // it: Intelligent-Tiering; objects under 128 KB stay in Frequent (Standard rates), unmonitored
  tiers('it.fa.storage', 'it', disc);
  book.def('it.ia.storage', 'it', 'storage', 'GB-Mo', R.ia, disc);
  book.def('it.aia.storage', 'it', 'storage', 'GB-Mo', R.aia, disc);
  book.def('it.replica.storage', 'it', 'storage', 'GB-Mo', R.da, disc);
  book.def('it.replica.transfer', 'it', 'storage', 'GB', R.xfer, disc);
  book.def('it.monitoring', 'it', 'monitoring', 'Objects', R.mon, disc);
  book.def('it.rewarm', 'it', 'reread', 'GB', REWARM, disc);
  book.def('it.ws.rewarm', 'it', 'reread', 'GB-Mo', itWsPerGB, disc);
  book.def('it.put', 'it', 'put', 'Requests', R.putStd, disc);
  // cs: CargoShip archives in GIR, cold share and lifecycle to Deep Archive
  book.def('cs.gir.storage', 'cs', 'storage', 'GB-Mo', R.gir, disc);
  book.def('cs.da.storage', 'cs', 'storage', 'GB-Mo', R.da, disc);
  book.def('cs.replica.storage', 'cs', 'storage', 'GB-Mo', R.da, disc);
  book.def('cs.replica.transfer', 'cs', 'storage', 'GB', R.xfer, disc);
  book.def('cs.gir.retrieval', 'cs', 'reread', 'GB', R.girRet, disc);
  book.def('cs.da.retrieval', 'cs', 'reread', 'GB', R.daRet, disc);
  book.def('cs.ws.retrieval', 'cs', 'reread', 'GB', R.girRet, disc);
  book.def('cs.put', 'cs', 'put', 'Requests', R.putGir, disc);
  // campus rate on the stored volume; S3 discounts do not apply
  book.def('campus.storage', 'campus', 'storage', 'TB-Mo', p.campus / 12, 1);

  const itTiers: [number, number, number][] = [],
    csTiers: [number, number][] = [],
    itCost: [number, number, number][] = [],
    csCost: [number, number][] = [],
    storedTB: number[] = [];

  const cohorts: Cohort[] = [];
  if (p.backlog > 0) {
    const bg = p.backlog * GB;
    if (p.cold > 0) cohorts.push({ gb: bg * p.cold, m0: 1, cold: true, derived: false, expires: false });
    if (p.cold < 1) cohorts.push({ gb: bg * (1 - p.cold), m0: 1, cold: false, derived: false, expires: false });
  }
  let peak = p.backlog * GB;
  for (let yy = 0; yy < p.years; yy++) peak += p.tbYr * GB * Math.pow(1 + p.growth, yy);

  for (let m = 1; m <= M; m++) {
    if (m <= N) {
      const add = add0 * Math.pow(1 + p.growth, Math.floor((m - 1) / 12));
      if (p.derived < 1) cohorts.push({ gb: add * (1 - p.derived), m0: m, cold: false, derived: false, expires: false });
      if (p.derived > 0) {
        // The reference expires all derived data (expiredShare = 1: one cohort, as there).
        if (p.expiredShare >= 1) cohorts.push({ gb: add * p.derived, m0: m, cold: false, derived: true, expires: true });
        else {
          const dgb = add * p.derived;
          if (p.expiredShare > 0) cohorts.push({ gb: dgb * p.expiredShare, m0: m, cold: false, derived: true, expires: true });
          cohorts.push({ gb: dgb * (1 - p.expiredShare), m0: m, cold: false, derived: true, expires: false });
        }
      }
    }
    let stored = 0,
      fa = 0,
      ia = 0,
      aia = 0,
      gir = 0,
      girOld = 0,
      da = 0,
      newGB = 0,
      raw = 0,
      newRaw = 0;
    for (const k of cohorts) {
      const a = m - k.m0;
      if (k.expires && a >= E) continue;
      stored += k.gb;
      if (!k.derived) {
        raw += k.gb;
        if (a === 0) newRaw += k.gb;
      }
      if (a === 0) newGB += k.gb;
      if (a === 0) fa += k.gb;
      else if (a < 3) ia += k.gb;
      else aia += k.gb;
      const sb = k.gb * cs;
      if (k.cold || a >= S) da += sb;
      else {
        gir += sb;
        if (a >= 3) girOld += sb;
      }
    }
    const setTiers = (prefix: string, gb: number) => tierQ(gb).forEach((q, i) => book.set(`${prefix}.t${i + 1}`, m, q));
    /* loose-file paths carry duplicates and versions; packed archives are deduplicated */
    setTiers('naive.storage', peak * dupf);
    setTiers('std.storage', stored * dupf);
    setTiers('it.fa.storage', (tiny ? stored : fa) * dupf);
    book.set('std.put', m, newGB * objPerGB);
    book.set('it.put', m, newGB * objPerGB);
    if (!tiny) {
      book.set('it.ia.storage', m, ia * dupf);
      book.set('it.aia.storage', m, aia * dupf);
      book.set('it.monitoring', m, stored * dupf * objPerGB);
      book.set('it.rewarm', m, aia * dupf * rr);
      book.set('it.ws.rewarm', m, stored * p.ws);
    }
    book.set('cs.gir.storage', m, gir);
    book.set('cs.da.storage', m, da);
    book.set('cs.gir.retrieval', m, girOld * rr);
    book.set('cs.da.retrieval', m, da * rr);
    book.set('cs.ws.retrieval', m, gir * wsr);
    book.set('cs.put', m, newGB * cs * chunkPerGB);
    if (p.replica) {
      book.set('naive.replica.storage', m, raw);
      book.set('std.replica.storage', m, raw);
      book.set('std.replica.transfer', m, newRaw);
      book.set('it.replica.storage', m, raw);
      book.set('it.replica.transfer', m, newRaw);
      book.set('cs.replica.storage', m, raw * cs);
      book.set('cs.replica.transfer', m, newRaw * cs);
    }
    book.set('campus.storage', m, stored / GB);

    // "Where the bytes sit" panels, as in the reference (storage cost before duplicates and discounts).
    itTiers.push(tiny ? [stored / GB, 0, 0] : [fa / GB, ia / GB, aia / GB]);
    csTiers.push([gir / GB, da / GB]);
    // For small files the reference shows the Standard bill here: with the replica and after discounts.
    let tinyStd = 0;
    if (tiny) {
      tinyStd = stdCost(stored * dupf, R, enterprise);
      if (p.replica) tinyStd += raw * R.da + newRaw * R.xfer;
      tinyStd *= disc;
    }
    itCost.push(tiny ? [tinyStd, 0, 0] : [stdCost(fa, R, enterprise), ia * R.ia, aia * R.aia]);
    csCost.push([gir * R.gir, da * R.da]);
    storedTB.push(stored / GB);
  }

  // Costs, then every sum from them.
  const byApproach = Object.fromEntries(APPROACHES.map((a) => [a, emptyApproach(M)])) as Record<Approach, ApproachResult>;
  for (const s of book.lines) {
    const v = byApproach[s.approach];
    for (let i = 0; i < M; i++) {
      const c = (s.quantity[i] as number) * s.rate * s.discount;
      s.cost.push(c);
      v.monthly[i] = (v.monthly[i] as number) + c;
      v[s.component] += c;
    }
  }
  for (const a of APPROACHES) {
    const v = byApproach[a];
    for (let i = 0; i < M; i++) {
      v.total += v.monthly[i] as number;
      if (i + 1 > N) v.tail += v.monthly[i] as number;
    }
  }

  return { ...byApproach, lines: book.lines, itTiers, csTiers, itCost, csCost, stored: storedTB, peakTB: peak / GB, tiny, N, M };
}

function emptyApproach(M: number): ApproachResult {
  return { storage: 0, monitoring: 0, reread: 0, put: 0, total: 0, tail: 0, monthly: new Array<number>(M).fill(0) };
}

/** Row form of the line series: one LineItem per line per month with a non-zero quantity. */
export function lineItems(result: Pick<LabResult, 'lines'>): LineItem[] {
  const out: LineItem[] = [];
  for (const s of result.lines) {
    s.quantity.forEach((quantity, i) => {
      if (quantity === 0) return;
      const item: LineItem = {
        month: i + 1,
        approach: s.approach,
        line: s.line,
        quantity,
        unit: s.unit,
        rate: s.rate,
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
