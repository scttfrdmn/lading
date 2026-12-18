// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * lading-calc (SPEC §6.2, #38): fills a lading estimate into calculator.aws, reads back
 * the calculator's monthly and 12-month figures, and prints them beside what the
 * calculator should show and the explorer's own figure, with each difference.
 *
 *   lading-calc lading-estimate.json
 *   lading-calc --preset genomics --approach it --shape run-rate --case base [--replica] [--month 60]
 *   lading-calc --portfolio general:3,genomics:2 --approach std
 *
 * --share     save the estimate on calculator.aws (public servers, obscure public URL) and print its link
 * --dry-run   print what would be typed, and the expected figures, without a browser
 * --write F   write the estimate file built from --preset or --portfolio to F
 * --results F write the run (expected, read back, differences, link) to F
 * --headed    show the browser
 *
 * Exit status: 0 when the read-back is within 1% of the expected figure, 1 when it is
 * not, 2 on bad arguments, 3 when calculator.aws shows a bot check (it stops there).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  ESTIMATE_FORMAT,
  EXPORT_APPROACHES,
  estimateFile,
  confirmedTriples,
  portfolioEstimate,
  presetBcm,
  presetEstimate,
  type BcmEstimate,
  type CalcEstimate,
  type Case,
  type EstimateFile,
  type ExportApproach,
  type Shape,
} from '@lading/calc';
import { labParamsFromPage, type Preset, type PresetIndex, type RateFile } from '@lading/model';
import { chromium } from '@playwright/test';
import { BotCheck } from './browser.ts';
import { fillEstimate, type ReadBack } from './fill.ts';

const ROOT = new URL('../../', import.meta.url);
const readRepo = <T>(f: string): T => JSON.parse(readFileSync(new URL(f, ROOT), 'utf8')) as T;
/** Within this share of the expected figure, the read-back passes (SPEC §8). */
export const TOLERANCE = 0.01;

const fmt = (x: number) => x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct = (a: number, b: number) => (b === 0 ? (a === 0 ? 0 : Infinity) : (a - b) / b);

function localDate(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

class Usage extends Error {}
function pick<T extends string>(v: string | undefined, allowed: readonly T[], what: string, dflt?: T): T {
  const x = v ?? dflt;
  if (x === undefined || !(allowed as readonly string[]).includes(x)) throw new Usage(`--${what} must be one of ${allowed.join(', ')}`);
  return x as T;
}

/** The estimate to run: a file, a preset, or a portfolio of presets. */
export function buildEstimate(values: Record<string, string | boolean | undefined>, positional: string[], rates: RateFile): EstimateFile {
  if (positional[0]) {
    const f = JSON.parse(readFileSync(positional[0], 'utf8')) as EstimateFile;
    if (f.format !== ESTIMATE_FORMAT || f.version !== 1 || !f.calc) throw new Usage(`${positional[0]} is not a ${ESTIMATE_FORMAT} version 1 file with a calc part`);
    return f;
  }
  const index = readRepo<PresetIndex>('presets/index.json');
  const preset = (id: string) => {
    if (!index.order.includes(id)) throw new Usage(`no preset ${id}; presets: ${index.order.join(', ')}`);
    return readRepo<Preset>(`presets/${id}.json`);
  };
  if (typeof values['portfolio'] !== 'string' && typeof values['preset'] !== 'string') throw new Usage('give an estimate file, --preset or --portfolio');
  const approach = pick<ExportApproach>(values['approach'] as string | undefined, EXPORT_APPROACHES, 'approach');
  const month = values['month'] === undefined ? undefined : Number(values['month']);
  let calc: CalcEstimate;
  let bcm: BcmEstimate | undefined;
  if (typeof values['portfolio'] === 'string') {
    const rows = values['portfolio'].split(',').map((r) => {
      const [id, labs] = r.split(':');
      const n = Number(labs ?? 1);
      if (!id || !Number.isInteger(n) || n < 1) throw new Usage(`--portfolio takes id:labs,id:labs; got ${r}`);
      return { id, labs: n, params: { ...labParamsFromPage(preset(id).lab), replica: Boolean(values['replica']) } };
    });
    calc = portfolioEstimate({ rows, approach, priceChange: index.priceChangePerYear.base / 100, ...(month !== undefined ? { month } : {}) }, rates);
  } else {
    const shape = pick<Shape>(values['shape'] as string | undefined, ['run-rate', 'by-year'], 'shape', 'run-rate');
    const c = pick<Case>(values['case'] as string | undefined, ['base', 'conservative'], 'case', 'base');
    const opts = { replica: Boolean(values['replica']), ...(month !== undefined ? { month } : {}) };
    calc = presetEstimate(preset(String(values['preset'])), index, approach, shape, c, rates, opts);
    // The in-console part: a lab's run rate only (SPEC §6.3).
    if (shape === 'run-rate') bcm = presetBcm(preset(String(values['preset'])), index, approach, c, rates, confirmedTriples(readRepo('rates/bcm-mapping.json')), opts);
  }
  return estimateFile(calc, rates, localDate(), bcm);
}

/** The values to type, service by service: the manual entry sheet as text. */
export function sheet(e: CalcEstimate): string {
  const out = [`${e.name}`, `  ${e.description}`];
  for (const g of e.groups) {
    if (g.name) out.push(`group ${g.name}`);
    for (const s of g.services) {
      out.push(`  Amazon S3 in ${s.region} (${s.key}): ${s.features.join(', ')}; expected ${fmt(s.expected)} USD a month`);
      for (const v of s.values) out.push(`    ${v.field}${v.nth ? ` (#${v.nth + 1})` : ''}: ${v.value}`);
    }
  }
  return out.join('\n');
}

export function report(e: CalcEstimate, rb: ReadBack | null): { text: string; pass: boolean } {
  const out: string[] = [e.name];
  let pass = true;
  if (rb) {
    const off = pct(rb.monthly, e.expected.monthly);
    pass = Math.abs(off) <= TOLERANCE;
    out.push(`  calculator.aws: ${fmt(rb.monthly)} USD a month, ${fmt(rb.twelveMonths)} USD over 12 months`);
    out.push(`  expected:       ${fmt(e.expected.monthly)} USD a month (${(off * 100).toFixed(2)}% off; ${pass ? 'within' : 'outside'} ${TOLERANCE * 100}%)`);
    e.groups.forEach((g) =>
      g.services.forEach((s) => {
        const got = rb.services.find((x) => x.group === g.name && x.key === s.key);
        out.push(`    ${g.name ? `${g.name} ` : ''}${s.key}: ${got ? fmt(got.monthly) : '—'} read, ${fmt(s.expected)} expected`);
      }),
    );
  } else out.push(`  expected on calculator.aws: ${fmt(e.expected.monthly)} USD a month, ${fmt(e.expected.twelveMonths)} USD over 12 months`);
  out.push(`  explorer:       ${fmt(e.model.monthly)} USD a month`);
  out.push('  calculator − explorer, a month:');
  for (const d of e.differences) if (Math.abs(d.monthly) >= 0.005) out.push(`    ${d.monthly >= 0 ? '+' : '−'}${fmt(Math.abs(d.monthly)).padStart(12)}  ${d.label}`);
  if (rb) out.push(rb.link ? `  share link: ${rb.link}` : '  not shared (pass --share for a link)');
  return { text: out.join('\n'), pass };
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        preset: { type: 'string' },
        portfolio: { type: 'string' },
        approach: { type: 'string' },
        shape: { type: 'string' },
        case: { type: 'string' },
        month: { type: 'string' },
        replica: { type: 'boolean' },
        share: { type: 'boolean' },
        'dry-run': { type: 'boolean' },
        write: { type: 'string' },
        results: { type: 'string' },
        headed: { type: 'boolean' },
      },
    });
  } catch (e) {
    console.error(String((e as Error).message));
    return 2;
  }
  const { values, positionals } = parsed;
  let f: EstimateFile;
  try {
    f = buildEstimate(values, positionals, readRepo<RateFile>('rates/us-east-1.json'));
  } catch (e) {
    if (e instanceof Usage) {
      console.error(e.message);
      return 2;
    }
    throw e;
  }
  if (values.write) writeFileSync(values.write, `${JSON.stringify(f, null, 2)}\n`);
  if (values['dry-run']) {
    console.log(sheet(f.calc));
    console.log(report(f.calc, null).text);
    return 0;
  }
  const browser = await chromium.launch({ headless: !values.headed });
  let rb: ReadBack;
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    rb = await fillEstimate(page, f.calc, { share: Boolean(values.share), log: (s) => console.error(`  … ${s}`) });
  } catch (e) {
    if (e instanceof BotCheck) {
      console.error(e.message);
      return 3;
    }
    throw e;
  } finally {
    await browser.close();
  }
  const r = report(f.calc, rb);
  console.log(r.text);
  if (values.results) writeFileSync(values.results, `${JSON.stringify({ date: localDate(), rateDate: f.rateDate, name: f.calc.name, expected: f.calc.expected, model: f.calc.model, differences: f.calc.differences, readBack: rb, pass: r.pass }, null, 2)}\n`);
  return r.pass ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = await main();
