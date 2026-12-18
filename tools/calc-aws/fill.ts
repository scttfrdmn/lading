// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Fills a lading estimate into calculator.aws, saves it in the browser, and reads back
 * the figures (SPEC §6.2, #38). Field names and order come from the form map. "Save and
 * view summary" keeps the estimate in this browser only; nothing is published unless
 * `share` is asked for, which stores the estimate on AWS public servers and returns its
 * link (decision on #2, 2026-12-16).
 */
import { field, FORM_MAP, section, SECTIONS, type CalcEstimate, type FieldValue, type ServiceEntry } from '@lading/calc';
import type { Page } from '@playwright/test';
import { dropdown, escapeRe, openS3, pause, PACE, SITE, stopAtBotCheck, usd } from './browser.ts';

export type ServiceReadBack = { group: string | null; key: string; monthly: number };
export type ReadBack = {
  upfront: number;
  monthly: number;
  twelveMonths: number;
  /** Each service's monthly figure, from its form's footer before saving. */
  services: ServiceReadBack[];
  /** Each group's monthly subtotal, from the estimate's table. */
  groups: { name: string; monthly: number }[];
  /** Only when shared. */
  link?: string;
};

/** The features a service needs on, then the defaults it does not need off (the last one on cannot be switched off). */
async function setFeatures(page: Page, want: readonly string[]): Promise<void> {
  const sw = (name: string) => page.getByRole('switch', { name, exact: true });
  for (const name of want) {
    if (!(await sw(name).isChecked())) {
      await sw(name).click();
      await pause(2000);
    }
  }
  for (const s of SECTIONS) {
    if (want.includes(s.feature) || !(await sw(s.feature).isChecked())) continue;
    await sw(s.feature).click();
    await pause(1500);
  }
}

async function setValue(page: Page, v: FieldValue): Promise<void> {
  const s = section(FORM_MAP, v.section);
  const f = field(s, v.field, v.nth);
  if (!f) throw new Error(`the form map has no ${v.section} › ${v.field}`);
  const scope = page.getByRole('group', { name: s.group, exact: true });
  if (f.role === 'button') {
    if (f.value === v.value) return; // already the default
    await dropdown(scope, f).click();
    await pause(1000);
    await page.getByRole('option', { name: new RegExp(`^${escapeRe(v.value)}( |$)`) }).first().click();
    await pause(1000);
    return;
  }
  if (v.value === (f.value ?? '0') || (v.value === '0' && f.value === undefined)) return; // already the default
  const box = scope.getByRole(f.role, { name: f.name, exact: true }).nth(f.nth ?? 0);
  await box.click();
  await box.fill('');
  await box.pressSequentially(v.value, { delay: PACE.key });
  await pause(700);
}

/** One service: open its form, set it, check it took, save. Returns the form's monthly total. */
async function fillService(page: Page, s: ServiceEntry, from: 'start' | 'summary'): Promise<number> {
  await openS3(page, s.region, from);
  // The description is pasted, as a person pastes a link.
  await page.getByRole('textbox', { name: 'Description - optional' }).fill(s.description);
  await pause();
  await setFeatures(page, s.features);
  for (const v of s.values) await setValue(page, v);
  await pause(1500);
  const errors = (await page.locator('[class*="error"]').allInnerTexts()).map((t) => t.trim()).filter(Boolean);
  if (errors.length) throw new Error(`calculator.aws refused the ${s.key} service: ${[...new Set(errors)].join('; ')}`);
  const monthly = usd(/Total Monthly cost:\s*([\d,]+\.\d+ USD)/.exec(await page.locator('body').innerText())?.[1] ?? '');
  await page.getByRole('button', { name: 'Save and view summary', exact: true }).click();
  await page.waitForLoadState('networkidle');
  await pause(2500);
  await stopAtBotCheck(page, 'the estimate summary');
  return monthly;
}

async function toTopLevel(page: Page): Promise<void> {
  const top = page.getByRole('navigation', { name: 'Breadcrumbs' }).getByRole('link', { name: 'My Estimate', exact: true });
  if ((await top.count()) && !(await top.isDisabled())) {
    await top.click();
    await pause(2000);
  }
}

async function createGroup(page: Page, name: string): Promise<void> {
  await toTopLevel(page);
  await page.getByRole('button', { name: 'Create group', exact: true }).click();
  await pause();
  const dialog = page.getByRole('dialog', { name: 'Create group' });
  const box = dialog.getByRole('textbox').first();
  await box.click();
  await box.fill('');
  await box.pressSequentially(name, { delay: PACE.key });
  await pause();
  await dialog.getByRole('button', { name: 'Create group', exact: true }).click();
  await pause(2500);
}

async function rename(page: Page, name: string): Promise<void> {
  await toTopLevel(page);
  await page.getByRole('link', { name: 'Edit My Estimate' }).click();
  await pause();
  const box = page.getByRole('textbox', { name: 'Enter Name' });
  await box.fill('');
  await box.pressSequentially(name, { delay: PACE.key });
  await pause();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await pause(2000);
}

/** The summary's three figures and the top level's group rows. */
export async function readSummary(page: Page): Promise<Omit<ReadBack, 'services'>> {
  const text = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
  const fig = (label: string) => usd(new RegExp(`${label} ([\\d,]+\\.\\d+ USD)`).exec(text)?.[1] ?? '');
  const groups: { name: string; monthly: number }[] = [];
  for (const row of await page.getByRole('row').all()) {
    const cells = (await row.getByRole('cell').allInnerTexts()).map((c) => c.trim());
    if (cells.length >= 6 && /^Services \(\d+\), Groups \(\d+\)$/.test(cells[5] ?? '')) groups.push({ name: (cells[1] ?? '').split('\n')[0]?.trim() ?? '', monthly: usd(cells[4] ?? '') });
  }
  return { upfront: fig('Upfront cost'), monthly: fig('Monthly cost'), twelveMonths: fig('Total 12 months cost'), groups };
}

/**
 * Saves the estimate on AWS public servers and returns its share link. Only on request:
 * the link is public, if obscure.
 */
async function share(page: Page): Promise<string> {
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await pause(2000);
  const agree = page.getByRole('dialog', { name: 'Save estimate' }).getByRole('button', { name: 'Agree and continue' });
  if (await agree.count()) {
    await agree.click();
    await pause(4000);
  }
  const link = new RegExp(`${escapeRe(SITE)}#/estimate\\?id=[\\w-]+`);
  for (const box of await page.getByRole('dialog').getByRole('textbox').all()) {
    const v = await box.inputValue();
    if (link.test(v)) return (link.exec(v) as RegExpExecArray)[0];
  }
  const hit = link.exec(await page.locator('body').innerText());
  if (!hit) throw new Error('saved, but no share link was found on the page');
  return hit[0];
}

/**
 * Opens a shared estimate and reads its figures. The page is a read-only copy at the
 * prices of the day it was saved (measured 2026-12-17, #40); opening it publishes nothing.
 */
export async function readShared(page: Page, url: string): Promise<Omit<ReadBack, 'services'> & { name: string }> {
  await page.goto(url, { waitUntil: 'networkidle', timeout: 60_000 });
  await pause(3000);
  await stopAtBotCheck(page, 'a shared estimate');
  const text = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
  const name = /Your (.+?) was last updated on /.exec(text)?.[1] ?? '';
  return { ...(await readSummary(page)), name };
}

/** Fills, saves in the browser, names and reads back an estimate; shares it only if asked. */
export async function fillEstimate(page: Page, e: CalcEstimate, opts: { share?: boolean; log?: (s: string) => void } = {}): Promise<ReadBack> {
  const log = opts.log ?? (() => {});
  const services: ServiceReadBack[] = [];
  let first = true;
  for (const g of e.groups) {
    if (g.name) {
      if (first) {
        // Groups are made on the estimate page, so open it before the first service.
        await page.goto(`${SITE}#/estimate`, { waitUntil: 'networkidle', timeout: 60_000 });
        await pause(2500);
        await stopAtBotCheck(page, 'the estimate page');
      }
      await createGroup(page, g.name);
      first = false;
    }
    for (const s of g.services) {
      log(`${g.name ? `${g.name}: ` : ''}${s.key} in ${s.region}`);
      const monthly = await fillService(page, s, first ? 'start' : 'summary');
      first = false;
      services.push({ group: g.name, key: s.key, monthly });
    }
  }
  await rename(page, e.name);
  const summary = await readSummary(page);
  return { ...summary, services, ...(opts.share ? { link: await share(page) } : {}) };
}
