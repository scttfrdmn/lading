// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * The nightly smoke run's two helpers (.github/workflows/calc-smoke.yml, #41).
 *
 *   tsx tools/calc-aws/smoke.ts pick [YYYY-MM-DD]   the night's preset and approach, as GITHUB_OUTPUT lines
 *   tsx tools/calc-aws/smoke.ts summary F M L        the run's summary in Markdown, from
 *                                                    lading-calc's --results file F and the
 *                                                    exit statuses of calc:map (M) and lading-calc (L)
 *
 * One estimate a night, at a person's pace: each preset × approach in turn, run rate,
 * base, with the second copy in US West (Oregon), so every form section lading fills
 * (Standard, Intelligent-Tiering, Glacier Instant Retrieval, Deep Archive, Data Transfer,
 * and the Oregon entry) is entered at least every three nights. It never shares (#2).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { EXPORT_APPROACHES, type ExportApproach } from '@lading/calc';
import type { PresetIndex } from '@lading/model';

const ROOT = new URL('../../', import.meta.url);
const DAY = 86_400_000;

/** The night's estimate: the UTC day number picks one of presets × approaches, approach turning fastest. */
export function pick(day: Date, presets: readonly string[]): { preset: string; approach: ExportApproach } {
  const n = presets.length * EXPORT_APPROACHES.length;
  if (!n) throw new Error('no presets');
  const i = (((Math.floor(day.getTime() / DAY) % n) + n) % n) as number;
  return { preset: presets[Math.floor(i / EXPORT_APPROACHES.length)] as string, approach: EXPORT_APPROACHES[i % EXPORT_APPROACHES.length] as ExportApproach };
}

const STATUS: Record<string, string> = { '0': 'pass', '1': 'fail', '2': 'bad arguments', '3': 'stopped at a bot check', '-': 'not run' };
/** An exit status as the workflow passes it: a number, or "-" for a step that did not run. */
const said = (code: string) => STATUS[code] ?? `exit ${code}`;
const usd = (v: number) => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

type Results = {
  name: string;
  rateDate: string;
  expected: { monthly: number };
  model: { monthly: number };
  readBack: { monthly: number; services: { key: string; monthly: number }[] } | null;
  pass: boolean;
};

/** The run in Markdown: what was checked, its outcome, and the figures when there are some. */
export function summary(r: Results | null, mapStatus: string, fillStatus: string): string {
  const lines = ['## calc-smoke', '', '| Check | Outcome |', '|---|---|', `| Form map against the live S3 form (\`calc:map\`) | ${said(mapStatus)} |`, `| Fill, read back, compare (\`lading-calc\`) | ${said(fillStatus)} |`, ''];
  if (mapStatus === '3' || fillStatus === '3') lines.push('calculator.aws showed a bot check. The run stopped there, as CLAUDE.md rule 6 asks, and later runs skip until the issue is closed.', '');
  if (r?.readBack) {
    const off = r.expected.monthly > 0 ? (100 * (r.readBack.monthly - r.expected.monthly)) / r.expected.monthly : 0;
    lines.push(
      `**${r.name}**, rates published ${r.rateDate}.`,
      '',
      '| | A month (USD) |',
      '|---|--:|',
      `| calculator.aws read back | ${usd(r.readBack.monthly)} |`,
      `| expected | ${usd(r.expected.monthly)} |`,
      `| explorer | ${usd(r.model.monthly)} |`,
      `| read back − expected | ${usd(r.readBack.monthly - r.expected.monthly)} (${off.toFixed(3)}%) |`,
      '',
      `Services read back: ${r.readBack.services.map((s) => `${s.key} ${usd(s.monthly)}`).join(', ')}. Nothing was shared.`,
    );
  }
  return lines.join('\n') + '\n';
}

function main(argv: string[]): number {
  const [cmd, ...rest] = argv;
  if (cmd === 'pick') {
    const day = rest[0] ? new Date(`${rest[0]}T00:00:00Z`) : new Date();
    if (Number.isNaN(day.getTime())) throw new Error(`not a date: ${rest[0]}`);
    const order = (JSON.parse(readFileSync(new URL('presets/index.json', ROOT), 'utf8')) as PresetIndex).order;
    const p = pick(day, order);
    console.log(`preset=${p.preset}\napproach=${p.approach}`);
    return 0;
  }
  if (cmd === 'summary' && rest.length === 3) {
    const [file, map, fill] = rest as [string, string, string];
    let r: Results | null;
    try {
      r = JSON.parse(readFileSync(file, 'utf8')) as Results;
    } catch {
      // No results file: lading-calc did not get as far as reading back.
      r = null;
    }
    process.stdout.write(summary(r, map, fill));
    return 0;
  }
  console.error('usage: smoke.ts pick [YYYY-MM-DD] | smoke.ts summary RESULTS MAP_STATUS FILL_STATUS');
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main(process.argv.slice(2));
