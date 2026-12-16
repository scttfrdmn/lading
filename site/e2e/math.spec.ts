// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import type { RateFile } from '../../packages/model/src/index.ts';
import { longDate } from '../src/shell/format.ts';

// "Show the math" (#32): each bar's billing lines sum to it, each Price List rate names
// its offer's publication date, and a toggle a reader opened stays open as inputs change.
const rateFile = JSON.parse(readFileSync(new URL('../../rates/us-east-1.json', import.meta.url), 'utf8')) as RateFile;
const offerDate = (serviceCode: string, region: string) => rateFile.offers.find((o) => o.serviceCode === serviceCode && o.region === region)?.publicationDate;
const dollars = (s: string) => Number(s.replace(/[$,\s]/g, ''));
const ready = (page: Page, id: string) => expect(page.locator(`#${id}`)).toHaveAttribute('data-bands', 'ready', { timeout: 30_000 });
const open = async (toggle: Locator) => {
  await toggle.locator('summary').click();
  await expect(toggle).toHaveJSProperty('open', true);
};

test('each bar’s lines sum to its total', async ({ page }) => {
  await page.goto('./');
  const bars = page.locator('#lab-bars .bar-row');
  const n = await bars.count();
  expect(n).toBeGreaterThanOrEqual(4);
  for (let i = 0; i < n; i++) {
    const bar = bars.nth(i);
    const toggle = bar.locator('details.math');
    await open(toggle);
    const total = dollars(await bar.locator('.amt').innerText());
    expect(dollars(await toggle.locator('tfoot td').last().innerText())).toBe(total);
    const costs = await toggle.locator('tbody tr td:last-child').allInnerTexts();
    expect(costs.length).toBeGreaterThan(0);
    // Each cost is rounded for display, to the dollar at worst.
    expect(Math.abs(costs.reduce((s, c) => s + dollars(c), 0) - total)).toBeLessThanOrEqual(costs.length * 0.5 + 0.01);
  }
});

test('each Price List rate names its offer and publication date', async ({ page }) => {
  await page.goto('./?replica=1');
  const bars = page.locator('#lab-bars .bar-row');
  for (let i = 0; i < (await bars.count()); i++) await open(bars.nth(i).locator('details.math'));
  const cites = await page.locator('#lab-bars details.math td small:has(code)').allInnerTexts();
  expect(cites.length).toBeGreaterThan(10);
  for (const c of cites) {
    const m = /^(\S+).*, ((?:Amazon|AWS)\w+), published (.+)$/s.exec(c.replace(/\s+/g, ' ').trim());
    expect(m, c).not.toBeNull();
    const [, usageType = '', service = '', date = ''] = m ?? [];
    const iso = offerDate(service, usageType.startsWith('USW2-') ? 'us-west-2' : rateFile.region);
    expect(iso, c).toBeDefined();
    expect(date).toBe(longDate(iso ?? ''));
  }
  // The second copy is billed in US West (Oregon), from that Region's offer.
  expect(cites.some((c) => c.startsWith('USW2-'))).toBe(true);
});

test('an open toggle stays open while inputs change', async ({ page }) => {
  await page.goto('./');
  await ready(page, 'fixed');
  const it = page.locator('[data-math="lab-it"]'),
    fx = page.locator('[data-math="fx"]'),
    rc = page.locator('[data-math="rc"]');
  await open(it);
  await open(fx);
  const before = await page.locator('#lab-bars [data-approach="it"] .amt').innerText();
  await page.locator('#tbYr').fill('75');
  await page.locator('#tbYr').dispatchEvent('change');
  await expect(page.locator('#lab-bars [data-approach="it"] .amt')).not.toHaveText(before);
  await ready(page, 'fixed');
  await expect(it).toHaveJSProperty('open', true);
  await expect(fx).toHaveJSProperty('open', true);
  await expect(rc).toHaveJSProperty('open', false);
  // The working follows the new figures.
  const total = await page.locator('#lab-bars [data-approach="it"] .amt').innerText();
  await expect(it.locator('tfoot')).toContainText(total);
  await expect(fx.locator('li').first()).toContainText(total);
});

test('the fixed-cost and recompute working cite their inputs and prices', async ({ page }) => {
  await page.goto('./');
  await ready(page, 'fixed');
  const fx = page.locator('[data-math="fx"]');
  await open(fx);
  await expect(fx).toContainText('Flat annual budget = C ÷ years');
  await expect(fx).toContainText('scrambled Sobol’ draws, seed 1');
  await expect(fx.locator('table.ranges tbody tr').first()).toContainText('Existing data migrated');
  await expect(fx.locator('table.ranges')).toContainText('S3 price change');

  const rc = page.locator('[data-math="rc"]');
  await open(rc);
  await expect(rc).toContainText(`AmazonEC2, published ${longDate(offerDate('AmazonEC2', rateFile.region) ?? '')}`);
  await expect(rc).toContainText('One recompute =');
});

test('toggles work from the keyboard', async ({ page }) => {
  await page.goto('./');
  const toggle = page.locator('[data-math="lab-std"]');
  await toggle.locator('summary').focus();
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveJSProperty('open', true);
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveJSProperty('open', false);
});
