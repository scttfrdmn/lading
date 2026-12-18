// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * The two reconciliations of SPEC §8 (#46), written as dated raw output in results/.
 *
 *   tsx tools/reconcile.ts calc [--only genomics:it:run-rate:base,...]   → results/DATE-reconciliation-calc.json
 *   tsx tools/reconcile.ts bcm  [--only genomics:it,...]                 → results/DATE-reconciliation-bcm.json
 *
 * calc: each preset × {std, it, cs} × {run rate, by year} × {base, conservative},
 *   filled into calculator.aws with lading-calc's filler at a person's pace in a fresh
 *   browser context, read back and compared with the expected figure (within 1%). It
 *   never shares, so nothing is published (#2). It stops at a bot check (rule 6).
 * bcm: each preset × {std, it, cs} at the default month, through lading-estimate.sh with
 *   --delete, so every workload estimate is deleted after it is read (rule 7).
 *
 * The file is written after each run, and a run already in the day's file is skipped, so
 * an interrupted pass picks up where it stopped.
 *
 * Exit status: 0 when every run in the file passes, 1 when any does not, 3 at a bot check.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { confirmedTriples, EXPORT_APPROACHES, estimateFile, presetBcm, presetEstimate, type Case, type ExportApproach, type Shape } from '@lading/calc';
import type { Preset, PresetIndex, RateFile } from '@lading/model';
import { chromium } from '@playwright/test';
import { BotCheck, pause } from './calc-aws/browser.ts';
import { TOLERANCE } from './calc-aws/cli.ts';
import { fillEstimate } from './calc-aws/fill.ts';

const ROOT = new URL('../', import.meta.url);
const readRepo = <T>(f: string): T => JSON.parse(readFileSync(new URL(f, ROOT), 'utf8')) as T;
const SHAPES: Shape[] = ['run-rate', 'by-year'];
const CASES: Case[] = ['base', 'conservative'];
const r2 = (x: number) => Math.round(x * 100) / 100;
const r6 = (x: number) => Math.round(x * 1e6) / 1e6;
const fmt = (x: number) => x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function localDate(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export type CalcRun = {
  id: string;
  preset: string;
  approach: ExportApproach;
  shape: Shape;
  case: Case;
  /** The explorer's figure, what the calculator should show, and what it showed, USD. */
  model: { monthly: number; twelveMonths: number };
  expected: { monthly: number; twelveMonths: number };
  readBack: { monthly: number; twelveMonths: number };
  /** Calculator minus explorer, monthly, by cause: they add up from model to expected. */
  differences: Record<string, number>;
  /** (readBack − expected) / expected, monthly. */
  off: number;
  pass: boolean;
};
export type BcmRun = {
  id: string;
  preset: string;
  approach: ExportApproach;
  month: number;
  totalCost: number;
  status: string;
  expectedCost: number;
  notExported: number;
  tiers: number;
  bcmExpected: number;
  /** (totalCost − bcmExpected) / bcmExpected; and against SPEC's expectedCost − Σ notExported. */
  off: number;
  offSpec: number;
  pass: boolean;
};
export type Results<R> = { date: string; kind: 'calc' | 'bcm'; rateDate: string; tolerance: number; runs: R[]; summary: { runs: number; pass: number } };

/** (a − b) / b, 0 when both are 0. */
export const off = (a: number, b: number) => (b === 0 ? (a === 0 ? 0 : Infinity) : (a - b) / b);

export function calcIds(order: readonly string[]): { id: string; preset: string; approach: ExportApproach; shape: Shape; case: Case }[] {
  return order.flatMap((preset) => EXPORT_APPROACHES.flatMap((approach) => SHAPES.flatMap((shape) => CASES.map((c) => ({ id: `${preset}:${approach}:${shape}:${c}`, preset, approach, shape, case: c })))));
}
export const bcmIds = (order: readonly string[]) => order.flatMap((preset) => EXPORT_APPROACHES.map((approach) => ({ id: `${preset}:${approach}`, preset, approach })));

/** The summary line the script prints, read back: "AWS: $X a month" and "status: S, …". */
export function parseScript(out: string): { totalCost: number; status: string } {
  const total = /AWS:\s+\$(-?[\d.]+) a month/.exec(out)?.[1];
  const status = /status:\s+(\w+)/.exec(out)?.[1];
  if (total === undefined || status === undefined) throw new Error(`lading-estimate.sh printed no figure:\n${out}`);
  return { totalCost: Number(total), status };
}

function load<R>(path: string, kind: 'calc' | 'bcm', date: string, rateDate: string): Results<R> {
  if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8')) as Results<R>;
  return { date, kind, rateDate, tolerance: TOLERANCE, runs: [], summary: { runs: 0, pass: 0 } };
}
function save<R extends { pass: boolean }>(path: string, r: Results<R>): void {
  r.summary = { runs: r.runs.length, pass: r.runs.filter((x) => x.pass).length };
  const text = `${JSON.stringify(r, null, 2)}\n`;
  if (/(?<![\d.])\d{12}(?!\d)/.test(text)) throw new Error('refusing to write a 12-digit run');
  writeFileSync(path, text);
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { only: { type: 'string' }, headed: { type: 'boolean' } } });
  const kind = positionals[0];
  if (kind !== 'calc' && kind !== 'bcm') {
    console.error('usage: tsx tools/reconcile.ts calc|bcm [--only id,id]');
    return 2;
  }
  const file = readRepo<RateFile>('rates/us-east-1.json');
  const index = readRepo<PresetIndex>('presets/index.json');
  const preset = (id: string) => readRepo<Preset>(`presets/${id}.json`);
  const rateDate = file.offers.find((o) => o.serviceCode === 'AmazonS3' && o.region === file.region)?.publicationDate ?? '';
  const date = localDate();
  mkdirSync(new URL('results/', ROOT), { recursive: true });
  const path = fileURLToPath(new URL(`results/${date}-reconciliation-${kind}.json`, ROOT));
  const only = values.only?.split(',').map((s) => s.trim());

  if (kind === 'bcm') {
    const res = load<BcmRun>(path, 'bcm', date, rateDate);
    const confirmed = confirmedTriples(readRepo('rates/bcm-mapping.json'));
    const dir = mkdtempSync(join(tmpdir(), 'lading-bcm-'));
    try {
      for (const t of bcmIds(index.order)) {
        if ((only && !only.includes(t.id)) || res.runs.some((r) => r.id === t.id)) continue;
        const b = presetBcm(preset(t.preset), index, t.approach, 'base', file, confirmed);
        const calc = presetEstimate(preset(t.preset), index, t.approach, 'run-rate', 'base', file);
        const f = join(dir, 'lading-estimate.json');
        writeFileSync(f, JSON.stringify(estimateFile(calc, file, date, b)));
        const out = execFileSync('bash', [fileURLToPath(new URL('site/public/lading-estimate.sh', ROOT)), f, '--delete'], { encoding: 'utf8' });
        const { totalCost, status } = parseScript(out);
        const ne = b.notExported.reduce((s, n) => s + n.cost, 0);
        const o = off(totalCost, b.bcmExpected);
        const run: BcmRun = { id: t.id, preset: t.preset, approach: t.approach, month: b.month, totalCost, status, expectedCost: r6(b.expectedCost), notExported: r6(ne), tiers: r6(b.tiers), bcmExpected: r6(b.bcmExpected), off: r6(o), offSpec: r6(off(totalCost, b.expectedCost - ne)), pass: status === 'VALID' && Math.abs(o) <= TOLERANCE };
        res.runs.push(run);
        save(path, res);
        console.log(`${t.id.padEnd(14)} AWS ${fmt(totalCost).padStart(10)}  expected ${fmt(b.bcmExpected).padStart(10)}  ${(o * 100).toFixed(2)}%  (vs expectedCost − notExported ${(run.offSpec * 100).toFixed(2)}%)  ${run.pass ? 'pass' : 'FAIL'}`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    console.log(`${res.summary.runs} runs, ${res.summary.pass} pass → ${path}`);
    return res.summary.pass === res.summary.runs ? 0 : 1;
  }

  const res = load<CalcRun>(path, 'calc', date, rateDate);
  const browser = await chromium.launch({ headless: !values.headed });
  try {
    for (const t of calcIds(index.order)) {
      if ((only && !only.includes(t.id)) || res.runs.some((r) => r.id === t.id)) continue;
      const e = presetEstimate(preset(t.preset), index, t.approach, t.shape, t.case, file);
      const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
      let rb;
      try {
        rb = await fillEstimate(await ctx.newPage(), e, { log: (s) => console.error(`  … ${s}`) });
      } finally {
        await ctx.close();
      }
      const o = off(rb.monthly, e.expected.monthly);
      const run: CalcRun = {
        id: t.id,
        preset: t.preset,
        approach: t.approach,
        shape: t.shape,
        case: t.case,
        model: { monthly: r6(e.model.monthly), twelveMonths: r6(e.model.twelveMonths) },
        expected: { monthly: r2(e.expected.monthly), twelveMonths: r2(e.expected.twelveMonths) },
        readBack: { monthly: rb.monthly, twelveMonths: rb.twelveMonths },
        differences: Object.fromEntries(e.differences.map((d) => [d.id, r6(d.monthly)])),
        off: r6(o),
        pass: Math.abs(o) <= TOLERANCE,
      };
      res.runs.push(run);
      save(path, res);
      console.log(`${t.id.padEnd(36)} calculator ${fmt(rb.monthly).padStart(10)}  expected ${fmt(e.expected.monthly).padStart(10)}  explorer ${fmt(e.model.monthly).padStart(10)}  ${(o * 100).toFixed(2)}%  ${run.pass ? 'pass' : 'FAIL'}`);
      await pause(10_000);
    }
  } catch (e) {
    if (e instanceof BotCheck) {
      console.error(e.message);
      return 3;
    }
    throw e;
  } finally {
    await browser.close();
  }
  console.log(`${res.summary.runs} runs, ${res.summary.pass} pass → ${path}`);
  return res.summary.pass === res.summary.runs ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = await main();
