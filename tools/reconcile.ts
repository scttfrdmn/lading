// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * The public-calculator reconciliation of SPEC §8 (#46), written as dated raw output in
 * results/.
 *
 *   tsx tools/reconcile.ts [--only genomics:it:run-rate:base,...]   → results/DATE-reconciliation-calc.json
 *
 * Each preset × {std, it, cs} × {run rate, by year} × {base, conservative} is filled into
 * calculator.aws with lading-calc's filler, at a person's pace, in a fresh browser
 * context. It is read back and compared with the expected figure, within 1%. Nothing is
 * shared, so nothing is published (#2). The run stops at a bot check (rule 6). The
 * nightly smoke run (#41) repeats one of these estimates a night.
 *
 * The file is written after each run, and a run already in the day's file is skipped, so
 * an interrupted pass picks up where it stopped.
 *
 * Exit status: 0 when every run in the file passes, 1 when any does not, 3 at a bot check.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { EXPORT_APPROACHES, presetEstimate, type Case, type ExportApproach, type Shape } from '@lading/calc';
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
export type Results = { date: string; kind: 'calc'; rateDate: string; tolerance: number; runs: CalcRun[]; summary: { runs: number; pass: number } };

/** (a − b) / b, 0 when both are 0. */
export const off = (a: number, b: number) => (b === 0 ? (a === 0 ? 0 : Infinity) : (a - b) / b);

export function calcIds(order: readonly string[]): { id: string; preset: string; approach: ExportApproach; shape: Shape; case: Case }[] {
  return order.flatMap((preset) => EXPORT_APPROACHES.flatMap((approach) => SHAPES.flatMap((shape) => CASES.map((c) => ({ id: `${preset}:${approach}:${shape}:${c}`, preset, approach, shape, case: c })))));
}

function load(path: string, date: string, rateDate: string): Results {
  if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8')) as Results;
  return { date, kind: 'calc', rateDate, tolerance: TOLERANCE, runs: [], summary: { runs: 0, pass: 0 } };
}
function save(path: string, r: Results): void {
  r.summary = { runs: r.runs.length, pass: r.runs.filter((x) => x.pass).length };
  const text = `${JSON.stringify(r, null, 2)}\n`;
  if (/(?<![\d.])\d{12}(?!\d)/.test(text)) throw new Error('refusing to write a 12-digit run');
  writeFileSync(path, text);
}

async function main(): Promise<number> {
  const { values } = parseArgs({ options: { only: { type: 'string' }, headed: { type: 'boolean' } } });
  const file = readRepo<RateFile>('rates/us-east-1.json');
  const index = readRepo<PresetIndex>('presets/index.json');
  const preset = (id: string) => readRepo<Preset>(`presets/${id}.json`);
  const rateDate = file.offers.find((o) => o.serviceCode === 'AmazonS3' && o.region === file.region)?.publicationDate ?? '';
  const date = localDate();
  mkdirSync(new URL('results/', ROOT), { recursive: true });
  const path = fileURLToPath(new URL(`results/${date}-reconciliation-calc.json`, ROOT));
  const only = values.only?.split(',').map((s) => s.trim());

  const res = load(path, date, rateDate);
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
