// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Repo hygiene checks run in CI (#5):
 *  1. No AWS account ID or access key in tracked files or in the paths given as
 *     arguments (e.g. the built site). SPEC §8 "No secrets".
 *  2. Every source file carries the Apache-2.0 header.
 *
 * Usage: tsx tools/check-repo.ts [extra-dir ...]
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** A standalone run of exactly 12 digits: not part of a longer number, not after a decimal point. */
export const ACCOUNT_ID = /(?<![\d.])\d{12}(?![\d])/;
/** AWS access key IDs (long-term AKIA, temporary ASIA). */
export const ACCESS_KEY = /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/;
export const HEADER = /Copyright 20\d\d Scott Friedman\. Licensed under the Apache License, Version 2\.0\./;

const SOURCE_EXT = new Set(['.ts', '.js', '.mjs', '.cjs', '.css', '.html', '.sh', '.yml', '.yaml']);
const BINARY_EXT = new Set(['.woff', '.woff2', '.ttf', '.otf', '.png', '.jpg', '.jpeg', '.gif', '.ico', '.pdf']);
/** Paths whose contents are not ours to relicense: the reference artifact is kept unchanged. */
const NO_HEADER = [/^reference\//, /^fixtures\//];

export type Finding = { file: string; line?: number; problem: string };

export function scanText(file: string, text: string): Finding[] {
  const out: Finding[] = [];
  text.split('\n').forEach((l, i) => {
    if (ACCOUNT_ID.test(l)) out.push({ file, line: i + 1, problem: '12-digit number (possible AWS account ID)' });
    if (ACCESS_KEY.test(l)) out.push({ file, line: i + 1, problem: 'AWS access key ID' });
  });
  return out;
}

export function needsHeader(file: string): boolean {
  return SOURCE_EXT.has(extname(file)) && !NO_HEADER.some((re) => re.test(file));
}

export function hasHeader(text: string): boolean {
  return HEADER.test(text.split('\n').slice(0, 3).join('\n'));
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

function main(extra: string[]): number {
  const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
  const findings: Finding[] = [];
  const scan = (file: string, checkHeader: boolean) => {
    if (BINARY_EXT.has(extname(file))) return;
    const text = readFileSync(file, 'utf8');
    findings.push(...scanText(file, text));
    if (checkHeader && needsHeader(file) && !hasHeader(text)) {
      findings.push({ file, problem: 'missing Apache-2.0 header in the first 3 lines' });
    }
  };
  tracked.forEach((f) => scan(f, true));
  extra.flatMap(walk).forEach((f) => scan(f, false));
  for (const f of findings) console.error(`${f.file}${f.line ? `:${f.line}` : ''}: ${f.problem}`);
  console.log(`check-repo: ${tracked.length} tracked files, ${extra.length} extra paths, ${findings.length} findings`);
  return findings.length ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
