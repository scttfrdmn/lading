// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Golden fixtures from the reference artifact (#9).
 *
 * Loads reference/lab-storage-cost-model.html in Chromium (all network blocked) and
 * records what its model computes for every domain preset, every example chip and
 * RANDOM_COUNT seeded random input sets inside the reference's own slider ranges.
 *
 * The reference exposes window.__model = {simLab, keepYears, breakeven}. To also
 * reach cum, yearCost, stdCost, the form readers and the preset tables without
 * reimplementing them, the harness widens that one assignment in memory before
 * loading the page. The file on disk is never modified, and no model code changes.
 *
 * Inputs are set on the page's own form controls and read back through its
 * readLab()/readRc(), so browser range snapping is part of the recorded input.
 *
 * Output (stable key order, no timestamps, byte-identical on re-run):
 *   fixtures/golden/meta.json     reference hash, browser, seed, slider ranges
 *   fixtures/golden/tables.json   RATE, RES, DOMAINS, LABEX, LABKEYS, CLS, REWARM, GB, BASE
 *   fixtures/golden/lab.json      simLab(p) in full, plus the reread=12 ceiling totals
 *   fixtures/golden/rc.json       keepYears / breakeven / cum-derived figures per class
 *   fixtures/golden/stdcost.json  stdCost(gb) around every tier edge, enterprise on and off
 *
 * Usage: npm run golden
 */
import { chromium, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REFERENCE = 'reference/lab-storage-cost-model.html';
const OUT = join(ROOT, 'fixtures/golden');
const SEED = 20261214;
const RANDOM_COUNT = 200;

const EXPOSE_FROM = 'window.__model={simLab:simLab,keepYears:keepYears,breakeven:breakeven};';
const EXPOSE_TO =
  'window.__model={simLab:simLab,keepYears:keepYears,breakeven:breakeven,' +
  'cum:cum,yearCost:yearCost,stdCost:stdCost,readLab:readLab,setLab:setLab,readRc:readRc,setRc:setRc,' +
  'RATE:RATE,RES:RES,DOMAINS:DOMAINS,LABEX:LABEX,LABKEYS:LABKEYS,CLS:CLS,REWARM:REWARM,GB:GB,BASE:BASE};';

/** The random rc inputs are number fields with no max in the reference; these spans cover its presets and chips. */
const RC_SPANS = { count: [1, 1024], hours: [0.5, 72, 0.5], outGB: [10, 2000, 10] } as const;

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type Range = { kind: 'range'; min: number; max: number; step: number } | { kind: 'select'; options: string[] };
type Ranges = { lab: Record<string, Range>; rc: Record<string, Range>; res: string[]; labChecks: string[] };
type LabCase = { id: string; kind: 'preset' | 'chip' | 'random'; set: SetLab };
type RcCase = { id: string; kind: 'preset' | 'chip' | 'random'; set: SetRc };
/** How to put the page's lab form into a state: a reference vector (setLab) or explicit control values. */
type SetLab = { vector: number[] } | { values: Record<string, string>; checks: Record<string, boolean> };
type SetRc = { vector: string[]; p1: string; decay: string; horizon: string; spot: boolean };

/** mulberry32: small, fast, seedable; enough for picking slider positions. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pickRange(r: Range, rnd: () => number): string {
  if (r.kind === 'select') return r.options[Math.floor(rnd() * r.options.length)] as string;
  const n = Math.round((r.max - r.min) / r.step);
  return String(Number((r.min + Math.floor(rnd() * (n + 1)) * r.step).toFixed(6)));
}

/** Recursively sorted keys; numbers must be finite (JSON has no Infinity/NaN). */
function canonical(v: unknown, path = '$'): Json {
  if (v === null || typeof v === 'boolean' || typeof v === 'string') return v;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error(`non-finite number at ${path}: ${v}`);
    return v;
  }
  if (Array.isArray(v)) return v.map((x, i) => canonical(x, `${path}[${i}]`));
  if (typeof v === 'object') {
    const o: Record<string, Json> = {};
    for (const k of Object.keys(v as object).sort()) o[k] = canonical((v as Record<string, unknown>)[k], `${path}.${k}`);
    return o;
  }
  throw new Error(`unsupported value at ${path}: ${typeof v}`);
}

/** One case per line keeps diffs readable and files reasonably small. */
function writeCases(file: string, meta: Json, cases: unknown[]): number {
  const lines = cases.map((c) => JSON.stringify(canonical(c)));
  const text = `{"meta":${JSON.stringify(canonical(meta))},\n"cases":[\n${lines.join(',\n')}\n]}\n`;
  writeFileSync(join(OUT, file), text);
  return text.length;
}

function writeJson(file: string, v: unknown): number {
  const text = JSON.stringify(canonical(v), null, 2) + '\n';
  writeFileSync(join(OUT, file), text);
  return text.length;
}

async function readRanges(page: Page): Promise<Ranges> {
  return page.evaluate(() => {
    const m = (window as unknown as { __model: { LABKEYS: string[] } }).__model;
    const range = (id: string) => {
      const el = document.getElementById(id);
      if (el instanceof HTMLSelectElement) return { kind: 'select' as const, options: [...el.options].map((o) => o.value) };
      if (el instanceof HTMLInputElement && el.type === 'range')
        return { kind: 'range' as const, min: +el.min, max: +el.max, step: +el.step };
      throw new Error(`no range or select with id ${id}`);
    };
    const lab: Record<string, ReturnType<typeof range>> = {};
    for (const k of m.LABKEYS) lab[k] = range(k);
    const rc = { p1: range('p1'), decay: range('decay'), horizon: range('horizon') };
    const res = [...(document.getElementById('res') as HTMLSelectElement).options].map((o) => o.value);
    return { lab, rc, res, labChecks: ['enterprise', 'replica'] };
  });
}

async function chips(page: Page): Promise<{ lab: string[]; rc: string[] }> {
  return page.evaluate(() => ({
    lab: [...document.querySelectorAll('[data-lab]')].map((b) => b.getAttribute('data-lab') as string),
    rc: [...document.querySelectorAll('[data-rc]')].map((b) => b.getAttribute('data-rc') as string),
  }));
}

/** Runs every case inside the page, using only the reference's own functions and formulas. */
async function runCases(page: Page, lab: LabCase[], rc: RcCase[]) {
  return page.evaluate(
    ({ lab, rc }) => {
      type Rec = Record<string, unknown>;
      type Res = { id: string; od: number; spot: number | null };
      type M = {
        simLab(p: Rec): Rec & Record<'naive' | 'std' | 'it' | 'cs' | 'campus', { total: number }>;
        keepYears(k: string, R: number, gb: number, p1: number, d: number): number;
        breakeven(k: string, x: number): number;
        cum(k: string, m: number): number;
        yearCost(k: string, n: number): number;
        setLab(v: number[]): void;
        readLab(): Rec;
        setRc(v: string[]): void;
        readRc(): { r: Res; count: number; hours: number; gb: number; spot: boolean; p1: number; d: number; H: number };
        LABEX: Record<string, number[]>;
        CLS: { k: string }[];
        GB: number;
        BASE: number;
      };
      const m = (window as unknown as { __model: M }).__model;
      const el = (id: string) => document.getElementById(id) as HTMLInputElement;

      const labOut = lab.map((c) => {
        if ('vector' in c.set) m.setLab(c.set.vector);
        else {
          for (const [k, v] of Object.entries(c.set.values)) el(k).value = v;
          for (const [k, v] of Object.entries(c.set.checks)) el(k).checked = v;
        }
        const p = m.readLab();
        const base = m.simLab(p);
        // renderLab's ceiling line: the same inputs with every byte re-read 12 times a year.
        const oc = m.simLab(Object.assign({}, p, { reread: 12 }));
        const ceiling = { naive: oc.naive.total, std: oc.std.total, it: oc.it.total, cs: oc.cs.total, campus: oc.campus.total };
        return { id: c.id, kind: c.kind, p, base, ceiling };
      });

      const rcOut = rc.map((c) => {
        m.setRc(c.set.vector);
        el('p1').value = c.set.p1;
        el('decay').value = c.set.decay;
        el('horizon').value = c.set.horizon;
        el(c.set.spot ? 'price-spot' : 'price-od').checked = true;
        const p = m.readRc();
        // Formulas as in the reference's renderRc.
        const useSpot = p.spot && p.r.spot != null;
        const price = useSpot ? (p.r.spot as number) : p.r.od;
        const R = p.count * p.hours * price;
        const t = p.gb / m.GB;
        const units = (p.count * p.hours * (p.r.od / m.BASE)) / t;
        const keep: Rec = {}, be: Rec = {}, times: Rec = {}, y1: Rec = {}, y2: Rec = {}, series: Rec = {};
        for (const { k } of m.CLS) {
          keep[k] = m.keepYears(k, R, p.gb, p.p1, p.d);
          be[k] = m.breakeven(k, R / p.gb);
          times[k] = (p.gb * m.cum(k, 12 * p.H)) / R;
          y1[k] = p.gb * m.yearCost(k, 1);
          y2[k] = p.gb * m.yearCost(k, 2);
          const v: number[] = [];
          for (let mo = 1; mo <= 120; mo++) v.push(p.gb * m.cum(k, mo));
          series[k] = v;
        }
        const input = { res: p.r.id, count: p.count, hours: p.hours, gb: p.gb, spot: p.spot, p1: p.p1, d: p.d, H: p.H };
        return { id: c.id, kind: c.kind, p: input, out: { useSpot, price, R, perTB: R / t, units, keep, breakeven: be, times, y1, y2, series } };
      });

      // stdCost reads the ENTERPRISE flag that simLab sets, so set it through simLab first.
      const edges = [0, 1, 1024, 51199, 51200, 51201, 102400, 511999, 512000, 512001, 1048576, 10485760];
      const stdcost = [false, true].flatMap((enterprise) => {
        m.setLab(m.LABEX['general'] as number[]);
        m.simLab(Object.assign(m.readLab(), { enterprise }));
        return edges.map((gb) => ({ enterprise, gb, cost: (m as unknown as { stdCost(g: number): number }).stdCost(gb) }));
      });

      return { lab: labOut, rc: rcOut, stdcost };
    },
    { lab, rc },
  );
}

async function main(): Promise<void> {
  const raw = readFileSync(join(ROOT, REFERENCE));
  const sha256 = createHash('sha256').update(raw).digest('hex');
  const html = raw.toString('utf8');
  if (html.split(EXPOSE_FROM).length !== 2) throw new Error('reference: expected exactly one window.__model assignment');
  const patched = html.replace(EXPOSE_FROM, EXPOSE_TO);

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', (route) => route.abort()); // nothing leaves the machine; fonts fall back
    // tsx (esbuild, keepNames) wraps named functions in __name(); evaluate() callbacks run in the page,
    // which lacks that helper. A pass-through shim; it touches no reference code.
    await page.setContent(patched, { waitUntil: 'load' });
    await page.evaluate('globalThis.__name = function (f) { return f; };');
    if (errors.length) throw new Error(`reference raised: ${errors.join('; ')}`);

    const ranges = await readRanges(page);
    const chipIds = await chips(page);
    const tables = await page.evaluate(() => {
      const m = (window as unknown as { __model: Record<string, unknown> }).__model;
      const pick = ['RATE', 'RES', 'DOMAINS', 'LABEX', 'LABKEYS', 'CLS', 'REWARM', 'GB', 'BASE'];
      return Object.fromEntries(pick.map((k) => [k, m[k]]));
    });
    const domains = tables['DOMAINS'] as { id: string; lab: number[]; rc: (string | number)[]; reuse: number[] }[];

    const defaults = { p1: '50', decay: '50', horizon: '5', spot: false };
    const general = domains.find((d) => d.id === 'general');
    if (!general) throw new Error('reference: no general domain');
    const labCases: LabCase[] = [
      ...domains.map((d): LabCase => ({ id: `preset:${d.id}`, kind: 'preset', set: { vector: d.lab } })),
      ...chipIds.lab.map((id): LabCase => {
        const v = (tables['LABEX'] as Record<string, number[]>)[id];
        if (!v) throw new Error(`reference: chip ${id} has no LABEX entry`);
        return { id: `chip:${id}`, kind: 'chip', set: { vector: v } };
      }),
    ];
    const rcCases: RcCase[] = [
      ...domains.map((d): RcCase => ({
        id: `preset:${d.id}`,
        kind: 'preset',
        set: { ...defaults, vector: d.rc.map(String), p1: String(d.reuse[0]), decay: String(d.reuse[1]) },
      })),
      ...chipIds.rc.map((s): RcCase => ({ id: `chip:${s}`, kind: 'chip', set: { ...defaults, vector: s.split(',') } })),
    ];

    const rnd = mulberry32(SEED);
    for (let i = 0; i < RANDOM_COUNT; i++) {
      const values: Record<string, string> = {};
      for (const [k, r] of Object.entries(ranges.lab)) values[k] = pickRange(r, rnd);
      const checks = Object.fromEntries(ranges.labChecks.map((k) => [k, rnd() < 0.5]));
      labCases.push({ id: `random:${i}`, kind: 'random', set: { values, checks } });

      const [c0, c1] = RC_SPANS.count;
      const count = String(Math.round(Math.exp(rnd() * Math.log(c1 / c0)) * c0));
      const [h0, h1, hs] = RC_SPANS.hours;
      const hours = String(h0 + Math.floor(rnd() * ((h1 - h0) / hs + 1)) * hs);
      const [g0, g1, gs] = RC_SPANS.outGB;
      const outGB = String(g0 + Math.floor(rnd() * ((g1 - g0) / gs + 1)) * gs);
      const res = ranges.res[Math.floor(rnd() * ranges.res.length)] as string;
      const set: SetRc = {
        vector: [res, count, hours, outGB],
        p1: pickRange(ranges.rc['p1'] as Range, rnd),
        decay: pickRange(ranges.rc['decay'] as Range, rnd),
        horizon: pickRange(ranges.rc['horizon'] as Range, rnd),
        spot: rnd() < 0.5,
      };
      rcCases.push({ id: `random:${i}`, kind: 'random', set });
    }

    const out = await runCases(page, labCases, rcCases);
    if (errors.length) throw new Error(`reference raised: ${errors.join('; ')}`);

    const meta = {
      generator: 'tools/make-golden.ts',
      reference: { file: REFERENCE, sha256, bytes: raw.length },
      browser: `chromium ${browser.version()}`,
      seed: SEED,
      randomCount: RANDOM_COUNT,
      ranges,
      rcSpans: RC_SPANS,
    };
    mkdirSync(OUT, { recursive: true });
    const sizes = {
      'meta.json': writeJson('meta.json', meta),
      'tables.json': writeJson('tables.json', tables),
      'lab.json': writeCases('lab.json', { reference: sha256 }, out.lab),
      'rc.json': writeCases('rc.json', { reference: sha256 }, out.rc),
      'stdcost.json': writeCases('stdcost.json', { reference: sha256 }, out.stdcost),
    };
    for (const [f, n] of Object.entries(sizes)) console.log(`fixtures/golden/${f}: ${(n / 1024).toFixed(0)} KiB`);
    console.log(`lab cases ${out.lab.length}, rc cases ${out.rc.length}, stdcost ${out.stdcost.length}; reference ${sha256.slice(0, 12)}…`);
  } finally {
    await browser.close();
  }
}

await main();
