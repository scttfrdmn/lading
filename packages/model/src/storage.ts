// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Storage model: port of the reference artifact's stdCost and simLab (#10), behaviour
 * unchanged. Arithmetic follows the reference term for term, in the same order, so
 * results match it to floating point. The one structural change: the reference keeps
 * the enterprise flag in module state set by simLab; here it is an argument.
 */
import { GB_PER_TB, type ApproachResult, type LabParams, type LabResult, type S3Rates } from './types.ts';

const GB = GB_PER_TB;

/** Standard volume tiers; an enterprise payer account bills at the top tier from the first byte. */
export function stdCost(gb: number, rates: S3Rates, enterprise: boolean): number {
  const t = rates.stdTiers;
  const top = t[t.length - 1];
  if (!top) throw new Error('stdTiers is empty');
  if (enterprise) return gb * top[1];
  let c = 0;
  for (let i = 0; i < t.length; i++) {
    const [lo, rate] = t[i] as readonly [number, number];
    const next = t[i + 1];
    const hi = next ? next[0] : Infinity;
    c += Math.max(0, Math.min(gb, hi) - lo) * rate;
  }
  return c;
}

/** Re-warming a cold IT object: back to Frequent for a month, then two months in Infrequent. */
export function rewarm(rates: S3Rates): number {
  return rates.std - rates.aia + 2 * (rates.ia - rates.aia);
}

type Cohort = { gb: number; m0: number; cold: boolean; derived: boolean };

function approach(): ApproachResult {
  return { storage: 0, monitoring: 0, reread: 0, put: 0, total: 0, tail: 0, monthly: [] };
}

/** Month-by-month cohort simulation of one lab under each approach. */
export function simLab(p: LabParams, rates: S3Rates): LabResult {
  const R = rates;
  const REWARM = rewarm(R);
  const enterprise = p.enterprise;
  const std$ = (gb: number) => stdCost(gb, R, enterprise);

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

  const o: LabResult = {
    naive: approach(),
    std: approach(),
    it: approach(),
    cs: approach(),
    campus: approach(),
    itTiers: [],
    csTiers: [],
    itCost: [],
    csCost: [],
    stored: [],
    peakTB: 0,
    tiny,
    N,
    M,
  };

  const cohorts: Cohort[] = [];
  if (p.backlog > 0) {
    const bg = p.backlog * GB;
    if (p.cold > 0) cohorts.push({ gb: bg * p.cold, m0: 1, cold: true, derived: false });
    if (p.cold < 1) cohorts.push({ gb: bg * (1 - p.cold), m0: 1, cold: false, derived: false });
  }
  let peak = p.backlog * GB;
  for (let yy = 0; yy < p.years; yy++) peak += p.tbYr * GB * Math.pow(1 + p.growth, yy);

  for (let m = 1; m <= M; m++) {
    if (m <= N) {
      const add = add0 * Math.pow(1 + p.growth, Math.floor((m - 1) / 12));
      if (p.derived < 1) cohorts.push({ gb: add * (1 - p.derived), m0: m, cold: false, derived: false });
      if (p.derived > 0) cohorts.push({ gb: add * p.derived, m0: m, cold: false, derived: true });
    }
    let stored = 0,
      fa = 0,
      ia = 0,
      aia = 0,
      gir = 0,
      girOld = 0,
      da = 0,
      putStd = 0,
      putCs = 0,
      raw = 0,
      newRaw = 0;
    for (const k of cohorts) {
      const a = m - k.m0;
      if (k.derived && a >= E) continue;
      stored += k.gb;
      if (!k.derived) {
        raw += k.gb;
        if (a === 0) newRaw += k.gb;
      }
      if (a === 0) {
        putStd += k.gb * objPerGB * R.putStd;
        putCs += k.gb * cs * chunkPerGB * R.putGir;
      }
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
    /* loose-file paths carry duplicates and versions; packed archives are deduplicated */
    let naive = std$(peak * dupf);
    let std = std$(stored * dupf);
    let its = tiny ? std : std$(fa * dupf) + ia * dupf * R.ia + aia * dupf * R.aia;
    let mon = tiny ? 0 : stored * dupf * objPerGB * R.mon,
      ire = tiny ? 0 : aia * dupf * rr * REWARM;
    if (!tiny) ire += stored * p.ws * itWsPerGB;
    let cst = gir * R.gir + da * R.da;
    let cre = girOld * rr * R.girRet + da * rr * R.daRet + gir * wsr * R.girRet;
    if (p.replica) {
      const rc = raw * cs * R.da + newRaw * cs * R.xfer;
      cst += rc;
      std += raw * R.da + newRaw * R.xfer;
      its += raw * R.da + newRaw * R.xfer;
      naive += raw * R.da;
    }
    naive *= disc;
    std *= disc;
    its *= disc;
    mon *= disc;
    ire *= disc;
    cst *= disc;
    cre *= disc;
    const camp = ((stored / GB) * p.campus) / 12;
    const tail = m > N;
    const acc = (v: ApproachResult, st: number, mo: number, re: number, pu: number) => {
      const t = st + mo + re + pu;
      v.storage += st;
      v.monitoring += mo;
      v.reread += re;
      v.put += pu;
      v.total += t;
      if (tail) v.tail += t;
      v.monthly.push(t);
    };
    acc(o.naive, naive, 0, 0, 0);
    acc(o.std, std, 0, 0, putStd * disc);
    acc(o.it, its, mon, ire, putStd * disc);
    acc(o.cs, cst, 0, cre, putCs * disc);
    acc(o.campus, camp, 0, 0, 0);
    o.itTiers.push(tiny ? [stored / GB, 0, 0] : [fa / GB, ia / GB, aia / GB]);
    o.csTiers.push([gir / GB, da / GB]);
    o.itCost.push(tiny ? [std, 0, 0] : [std$(fa), ia * R.ia, aia * R.aia]);
    o.csCost.push([gir * R.gir, da * R.da]);
    o.stored.push(stored / GB);
  }
  o.peakTB = peak / GB;
  return o;
}
