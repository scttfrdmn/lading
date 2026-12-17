// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * calculator.aws in a real browser, as a person uses it (CLAUDE.md rule 6): one page at a
 * time, pauses between actions, typing at a person's speed, and a stop at any bot check.
 * No undocumented endpoints: everything goes through the page.
 */
import { parseFields, type Field } from '@lading/calc';
import type { Locator, Page } from '@playwright/test';

export const SITE = 'https://calculator.aws/';
export const START = `${SITE}#/addService`;
/** Regions lading's estimates use, by code, with the option label the site shows. */
export const REGIONS: Record<string, string> = { 'us-east-1': 'US East (N. Virginia)', 'us-west-2': 'US West (Oregon)' };

/** A person's pace: the pause between actions, and the delay between keys. */
export const PACE = { ms: 1500, key: 100 };
export const pause = (ms = PACE.ms) => new Promise((r) => setTimeout(r, ms));

export class BotCheck extends Error {}

/** Stops at anything that looks like a bot check; the caller reports it on the issue. */
export async function stopAtBotCheck(page: Page, where: string): Promise<void> {
  const text = await page.locator('body').innerText();
  if (/captcha|verify (that )?you are (a )?human|are you a robot|unusual traffic/i.test(text)) {
    throw new BotCheck(`calculator.aws showed a bot check at ${where}; stopped without going further`);
  }
}

export const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A dropdown by the name prefix the map keeps (its accessible name ends with its value). */
export const dropdown = (scope: Page | Locator, f: Pick<Field, 'name' | 'nth'>) =>
  scope.getByRole('button', { name: new RegExp(`^${escapeRe(f.name)} `) }).nth(f.nth ?? 0);

/**
 * Opens the S3 form in a Region and returns the Region the add-service page started on.
 * From `start` it loads the add-service page; from `summary` it clicks "Add service" on
 * the estimate (inside a group's view, the service goes into that group).
 */
export async function openS3(page: Page, region: string, from: 'start' | 'summary' = 'start'): Promise<string> {
  if (from === 'start') await page.goto(START, { waitUntil: 'networkidle', timeout: 60_000 });
  else {
    await page.getByRole('button', { name: 'Add service', exact: true }).first().click();
    await page.waitForLoadState('networkidle');
  }
  await pause(2500);
  await stopAtBotCheck(page, 'the add-service page');
  const regionField = parseFields(await page.locator('body').ariaSnapshot()).find((f) => f.name === 'Choose a Region');
  const label = REGIONS[region];
  if (!label) throw new Error(`no option label for ${region}`);
  await dropdown(page, { name: 'Choose a Region' }).click();
  await pause();
  await page.getByRole('option', { name: label }).first().click();
  await pause();
  await page.getByRole('searchbox', { name: 'Find Service' }).pressSequentially('Amazon S3', { delay: PACE.key + 20 });
  await pause(2000);
  await page.getByRole('button', { name: 'Configure Amazon Simple Storage Service (S3)' }).click();
  await page.waitForLoadState('networkidle');
  await pause(3000);
  await stopAtBotCheck(page, 'the S3 form');
  return regionField?.value ?? '';
}

/** "1,454.73 USD" → 1454.73. */
export function usd(text: string): number {
  const m = /([\d,]+(?:\.\d+)?)\s*USD/.exec(text);
  if (!m) throw new Error(`no USD amount in "${text}"`);
  return Number((m[1] as string).replace(/,/g, ''));
}
