// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * The site's pre-built calculator.aws links (SPEC §6.2, #40): run rate × base for each
 * preset × {std, it, cs}, kept in site/calc-links.json.
 *
 *   npm run calc:links                     check every link and say what would change
 *   npm run calc:links -- --write          make or re-make the links that need it, and write the file
 *   npm run calc:links -- --only ml:cs     one or more preset:approach pairs
 *
 * For each pair it builds the estimate from presets/ and rates/us-east-1.json. A link is
 * kept when it was made from the same typed inputs, lading expects the same figure as
 * when it was made, and the link still opens on the figure it was made with; reading a
 * link publishes nothing. A shared estimate keeps the prices of the day it was saved, so
 * after a rate change that moves the expected figure the link is re-made. Otherwise, with --write, it fills the estimate in at a person's pace, checks
 * the read-back within 1%, shares it (which publishes it on AWS's servers: decision on #2)
 * and reads the new link back. A link whose id holds a 12-digit run is made again, so
 * the file passes check:repo. The file is written after each new link.
 *
 * Exit status: 0 when every link is current, 1 when any is not (or, with --write, could
 * not be made within 1%), 2 on bad arguments, 3 when calculator.aws shows a bot check.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { EXPORT_APPROACHES, LINKS_FORMAT, presetEstimate, presetUrl, typedFingerprint, type CalcLink, type CalcLinks, type ExportApproach } from '@lading/calc';
import type { Preset, PresetIndex, RateFile } from '@lading/model';
import { chromium, type Browser } from '@playwright/test';
import { BotCheck, pause } from './browser.ts';
import { TOLERANCE } from './cli.ts';
import { fillEstimate, readShared } from './fill.ts';

const ROOT = new URL('../../', import.meta.url);
const FILE = new URL('site/calc-links.json', ROOT);
const readRepo = <T>(f: string): T => JSON.parse(readFileSync(new URL(f, ROOT), 'utf8')) as T;
const ACCOUNT_LIKE = /(?<![\d.])\d{12}(?!\d)/;
const fmt = (x: number) => x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** The local calendar day, as lading-calc dates its results. */
const today = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function readLinks(): CalcLinks {
  if (!existsSync(FILE)) return { format: LINKS_FORMAT, version: 1, links: [] };
  const f = JSON.parse(readFileSync(FILE, 'utf8')) as CalcLinks;
  if (f.format !== LINKS_FORMAT || f.version !== 1) throw new Error('site/calc-links.json: not a lading-calc-links file, version 1');
  return f;
}

/** The file in preset order, approach turning fastest, one link per pair. */
export function withLink(f: CalcLinks, l: CalcLink, order: readonly string[]): CalcLinks {
  const rank = (x: CalcLink) => order.indexOf(x.preset) * EXPORT_APPROACHES.length + EXPORT_APPROACHES.indexOf(x.approach);
  const links = [...f.links.filter((x) => !(x.preset === l.preset && x.approach === l.approach)), l].sort((a, b) => rank(a) - rank(b));
  return { format: LINKS_FORMAT, version: 1, links };
}

const writeLinks = (f: CalcLinks) => writeFileSync(FILE, `${JSON.stringify(f, null, 2)}\n`);

/** Every pair, or the ones --only names. */
export function pairs(order: readonly string[], only?: string): { preset: string; approach: ExportApproach }[] {
  const all = order.flatMap((preset) => EXPORT_APPROACHES.map((approach) => ({ preset, approach })));
  if (!only) return all;
  const want = only.split(',').map((s) => s.trim());
  const bad = want.filter((w) => !all.some((p) => `${p.preset}:${p.approach}` === w));
  if (bad.length) throw new Error(`--only: no such preset:approach ${bad.join(', ')}`);
  return all.filter((p) => want.includes(`${p.preset}:${p.approach}`));
}

async function inPage<T>(browser: Browser, f: (page: import('@playwright/test').Page) => Promise<T>): Promise<T> {
  // A fresh context each time: calculator.aws keeps the estimate in the browser's storage.
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
  try {
    return await f(await ctx.newPage());
  } finally {
    await ctx.close();
  }
}

async function main(): Promise<number> {
  const { values } = parseArgs({ options: { write: { type: 'boolean' }, only: { type: 'string' }, headed: { type: 'boolean' } } });
  const file = readRepo<RateFile>('rates/us-east-1.json');
  const index = readRepo<PresetIndex>('presets/index.json');
  let todo: ReturnType<typeof pairs>;
  try {
    todo = pairs(index.order, values.only);
  } catch (e) {
    console.error((e as Error).message);
    return 2;
  }
  let links = readLinks();
  let stale = 0;
  const browser = await chromium.launch({ headless: !values.headed });
  try {
    for (const { preset, approach } of todo) {
      const p = readRepo<Preset>(`presets/${preset}.json`);
      const e = presetEstimate(p, index, approach, 'run-rate', 'base', file, { url: presetUrl(preset, index.order[0] as string) });
      const inputs = typedFingerprint(e);
      const want = e.expected.monthly;
      const had = links.links.find((l) => l.preset === preset && l.approach === approach);
      let why: string;
      if (!had) why = 'no link yet';
      else if (had.inputs !== inputs) why = 'the typed inputs changed';
      else if (Math.abs(had.expected - want) >= 0.005) why = `the expected figure moved from ${fmt(had.expected)} to ${fmt(want)} a month`;
      else {
        const shown = await inPage(browser, (page) => readShared(page, had.url));
        if (Math.abs(shown.monthly - had.monthly) < 0.005) {
          console.log(`${preset} ${approach}: kept, opens on ${fmt(shown.monthly)} a month (expected ${fmt(want)})`);
          if (values.write) writeLinks((links = withLink(links, { ...had, checked: today() }, index.order)));
          await pause(4000);
          continue;
        }
        why = `it opens on ${fmt(shown.monthly)} a month, not the ${fmt(had.monthly)} it was made with`;
      }
      if (!values.write) {
        console.log(`${preset} ${approach}: would re-make (${why})`);
        stale++;
        continue;
      }
      console.log(`${preset} ${approach}: making (${why})`);
      let made: CalcLink | null = null;
      for (let attempt = 0; attempt < 3 && !made; attempt++) {
        const rb = await inPage(browser, (page) => fillEstimate(page, e, { share: true, log: (s) => console.error(`  … ${s}`) }));
        const off = want === 0 ? 0 : Math.abs(rb.monthly - want) / want;
        if (off > TOLERANCE || !rb.link) {
          console.log(`  read back ${fmt(rb.monthly)} against ${fmt(want)}${rb.link ? '' : ', and no link'}: not kept`);
          break;
        }
        if (ACCOUNT_LIKE.test(rb.link)) {
          console.log('  the link id holds a 12-digit run, which check:repo cannot tell from an account ID; sharing again');
          continue;
        }
        await pause(4000);
        const shown = await inPage(browser, (page) => readShared(page, rb.link as string));
        made = { preset, approach, url: rb.link, inputs, monthly: shown.monthly, expected: want, made: today(), checked: today() };
        console.log(`  ${rb.link} shows ${fmt(shown.monthly)} a month (expected ${fmt(want)})`);
      }
      if (made) writeLinks((links = withLink(links, made, index.order)));
      else stale++;
      await pause(8000);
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
  console.log(`${todo.length} pairs, ${stale} ${values.write ? 'not made' : 'to re-make'}`);
  return stale ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = await main();
