// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Reads the calculator.aws S3 form in a real browser and compares it with the `forms`
 * record in tools/calc-aws/form-map.json (#37). It reads the add-service page's default
 * Region, the feature switches, and the fields of the sections lading fills: their
 * accessible names, order, defaults and dropdown options.
 *
 * It uses the page as a person would, at a person's pace. It types nothing but the
 * service search and saves nothing, so no estimate is created and nothing is shared. If
 * the site shows a CAPTCHA or bot check it stops and says so (exit 3); it does not try
 * to get past it.
 *
 * Usage:
 *   npm run calc:map              compare the live form with the map (exit 1 on a difference)
 *   npm run calc:map -- --write   record what it read as the map's `forms`
 *   npm run calc:map -- --headed  watch it work
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium, type Locator, type Page } from '@playwright/test';
import { cleanOptions, diffForms, FORM_MAP_PATH, loadFormMap, parseFields, type Feature, type Field, type Forms, type Section } from './form-map.ts';

export const SITE = 'https://calculator.aws/';
const START = `${SITE}#/addService`;
/** Regions lading's estimates use, by code, with the option label the site shows. */
export const REGIONS: Record<string, string> = { 'us-east-1': 'US East (N. Virginia)', 'us-west-2': 'US West (Oregon)' };
/** The sections lading fills: id, the feature switch that shows it, and its heading. */
export const SECTIONS = [
  { id: 'standard', feature: 'S3 Standard', heading: 'S3 Standard' },
  { id: 'intelligentTiering', feature: 'S3 Intelligent - Tiering', heading: 'S3 Intelligent - Tiering (S3 INT)' },
  { id: 'glacierInstant', feature: 'S3 Glacier Instant Retrieval', heading: 'S3 Glacier Instant Retrieval' },
  { id: 'deepArchive', feature: 'S3 Glacier Deep Archive', heading: 'S3 Glacier Deep Archive' },
  { id: 'dataTransfer', feature: 'Data Transfer', heading: 'Data Transfer' },
] as const;
const FOOTER = ['Show Details', 'Cancel', 'Save and view summary', 'Save and add service'];

const PACE_MS = 1500;
const pause = (ms = PACE_MS) => new Promise((r) => setTimeout(r, ms));

export class BotCheck extends Error {}

/** Stops at anything that looks like a bot check; the caller reports it on the issue. */
export async function stopAtBotCheck(page: Page, where: string): Promise<void> {
  const text = await page.locator('body').innerText();
  if (/captcha|verify (that )?you are (a )?human|are you a robot|unusual traffic/i.test(text)) {
    throw new BotCheck(`calculator.aws showed a bot check at ${where}; stopped without going further`);
  }
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A dropdown by the name prefix the map keeps (its accessible name ends with its value). */
export const dropdown = (scope: Page | Locator, f: Pick<Field, 'name' | 'nth'>) =>
  scope.getByRole('button', { name: new RegExp(`^${escape(f.name)} `) }).nth(f.nth ?? 0);

/** Opens the add-service page, picks a Region and opens the S3 form. Returns the default Region. */
export async function openS3(page: Page, region: string): Promise<string> {
  await page.goto(START, { waitUntil: 'networkidle', timeout: 60_000 });
  await pause(2500);
  await stopAtBotCheck(page, 'the add-service page');
  const regionField = parseFields(await page.locator('body').ariaSnapshot()).find((f) => f.name === 'Choose a Region');
  const label = REGIONS[region];
  if (!label) throw new Error(`no option label for ${region}`);
  await dropdown(page, { name: 'Choose a Region' }).click();
  await pause();
  await page.getByRole('option', { name: label }).first().click();
  await pause();
  await page.getByRole('searchbox', { name: 'Find Service' }).pressSequentially('Amazon S3', { delay: 120 });
  await pause(2000);
  await page.getByRole('button', { name: 'Configure Amazon Simple Storage Service (S3)' }).click();
  await page.waitForLoadState('networkidle');
  await pause(3000);
  await stopAtBotCheck(page, 'the S3 form');
  return regionField?.value ?? '';
}

async function regionOptions(page: Page): Promise<Record<string, string>> {
  await dropdown(page, { name: 'Choose a Region' }).click();
  await pause();
  const all = cleanOptions(await page.getByRole('option').allInnerTexts());
  await page.keyboard.press('Escape');
  await pause();
  const out: Record<string, string> = {};
  for (const [code, label] of Object.entries(REGIONS)) if (all.some((o) => o.startsWith(label))) out[code] = label;
  return out;
}

async function readFeatures(page: Page): Promise<Feature[]> {
  const out: Feature[] = [];
  for (const line of (await page.locator('body').ariaSnapshot()).split('\n')) {
    const m = /^\s*- switch "([^"]+)"( \[checked\])?/.exec(line);
    if (!m) continue;
    const name = m[1] as string;
    // A switch a person cannot click is locked in its state: another element (Data
    // Transfer's wrapper) sits on top of it and takes the click.
    const sw = page.getByRole('switch', { name, exact: true });
    await sw.scrollIntoViewIfNeeded();
    const locked = await sw.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return !(hit === el || el.contains(hit));
    });
    out.push({ name, on: Boolean(m[2]), locked });
  }
  return out;
}

async function readSection(page: Page, s: (typeof SECTIONS)[number]): Promise<Section> {
  const group = `${s.heading} ${s.heading} Info`;
  const scope = page.getByRole('group', { name: group, exact: true });
  const fields = parseFields(await scope.ariaSnapshot());
  for (const f of fields) {
    if (f.role !== 'button') continue;
    await dropdown(scope, f).click();
    await pause();
    f.options = cleanOptions(await page.getByRole('option').allInnerTexts());
    await page.keyboard.press('Escape');
    await pause(900);
  }
  return { id: s.id, feature: s.feature, group, calc: `Show calculations for ${s.heading}`, fields };
}

/** Reads the live S3 form into a `forms` record. */
export async function readForms(page: Page, today: string): Promise<Forms> {
  const defaultRegion = await openS3(page, 'us-east-1');
  const regions = await regionOptions(page);
  const features = await readFeatures(page);
  for (const s of SECTIONS) {
    const sw = page.getByRole('switch', { name: s.feature, exact: true });
    if (!(await sw.isChecked())) {
      await sw.click();
      await pause(2000);
    }
  }
  const sections: Section[] = [];
  for (const s of SECTIONS) sections.push(await readSection(page, s));
  const description = parseFields(await page.locator('body').ariaSnapshot()).find((f) => f.name === 'Description - optional');
  if (!description) throw new Error('no description box on the S3 form');
  const footer: string[] = [];
  for (const name of FOOTER) if ((await page.getByRole('button', { name, exact: true }).count()) > 0) footer.push(name);
  return {
    observed: today,
    site: SITE,
    start: { url: START, defaultRegion, regions },
    s3: {
      search: 'Amazon S3',
      configure: 'Configure Amazon Simple Storage Service (S3)',
      url: page.url(),
      description,
      features,
      sections,
      footer,
    },
  };
}

function localDate(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

async function main(): Promise<number> {
  const { values } = parseArgs({ options: { write: { type: 'boolean' }, headed: { type: 'boolean' } } });
  const browser = await chromium.launch({ headless: !values.headed });
  let got: Forms;
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    got = await readForms(page, localDate());
  } catch (e) {
    if (e instanceof BotCheck) {
      console.error(e.message);
      return 3;
    }
    throw e;
  } finally {
    await browser.close();
  }
  if (values.write) {
    const map = JSON.parse(readFileSync(FORM_MAP_PATH, 'utf8')) as Record<string, unknown>;
    map.forms = got;
    writeFileSync(FORM_MAP_PATH, `${JSON.stringify(map, null, 2)}\n`);
    console.log(`wrote forms (${got.s3.sections.map((s) => `${s.id} ${s.fields.length}`).join(', ')}) to ${FORM_MAP_PATH}`);
    return 0;
  }
  const diff = diffForms(loadFormMap().forms, got);
  if (diff.length === 0) {
    console.log(`calculator.aws S3 form matches the map (observed ${loadFormMap().forms.observed})`);
    return 0;
  }
  console.log(`calculator.aws S3 form differs from the map in ${diff.length} place(s):`);
  for (const l of diff) console.log(`  ${l}`);
  return 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = await main();
