// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resources as toResources, type RateFile, type SpotFile } from '../../packages/model/src/index.ts';
import { longDate } from '../src/shell/format.ts';

// Rates and assumptions, and Tools the figures assume (#33): the sheet shows what the
// rate file says, with each offer's date, and fits its column.
const read = <T>(f: string): T => JSON.parse(readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')) as T;
const rateFile = read<RateFile>('rates/us-east-1.json');
const spotFile = read<SpotFile>('rates/spot.json');
const resources = toResources(rateFile, spotFile);
// The sheet's price format (site/src/storage/assumptions.ts usd).
const usd = (v: number) => (v === 0 ? '$0' : v >= 10 ? '$' + Math.round(v).toLocaleString('en-US') : v >= 1 ? '$' + v.toFixed(2) : '$' + v.toLocaleString('en-US', { maximumSignificantDigits: 4 }));
const hourly = (v: number | null) => (v === null ? 'none' : '$' + (v < 1 ? v.toFixed(4) : v.toFixed(2)));

test('the S3 table shows each line’s Price List rate and usage type', async ({ page }) => {
  await page.goto('./');
  const rows = page.locator('#s3-table tr[data-rate]');
  expect(await rows.count()).toBe(12);
  for (const row of await rows.all()) {
    const k = (await row.getAttribute('data-rate')) as keyof RateFile['s3'];
    const line = rateFile.s3[k];
    const cells = row.locator('td');
    await expect(cells.nth(0)).toContainText(line.usageType);
    await expect(cells.nth(1)).toHaveText(usd(line.tiers[0]?.price ?? NaN));
    await expect(cells.nth(2)).toHaveText(usd((line.tiers[0]?.price ?? NaN) * 1024 * 12));
  }
  const source = page.locator('#s3-table tr', { hasText: 'AWS Price List offers' });
  for (const o of rateFile.offers.filter((x) => x.serviceCode !== 'AmazonEC2')) await expect(source).toContainText(`${o.serviceCode} ${o.region}, published ${longDate(o.publicationDate)}`);
});

test('the compute table shows on-demand from the Price List and Spot from the dated snapshot', async ({ page }) => {
  await page.goto('./');
  const rows = page.locator('#ec2-table tr[data-resource]');
  expect(await rows.count()).toBe(resources.length);
  for (const r of resources) {
    const row = page.locator(`#ec2-table tr[data-resource="${r.id}"]`);
    await expect(row.locator('td').nth(1)).toHaveText(hourly(r.od));
    await expect(row.locator('td').nth(2)).toHaveText(hourly(r.spot));
  }
  const ec2 = rateFile.offers.find((o) => o.serviceCode === 'AmazonEC2');
  const source = page.locator('#ec2-table tr', { hasText: 'On demand:' });
  await expect(source).toContainText(`AmazonEC2 us-east-1, published ${longDate(ec2?.publicationDate ?? '')}`);
  await expect(source).toContainText(`Spot: snapshot of ${longDate(spotFile.snapshots[0]?.asOf ?? '')}`);
});

test('the prose quotes the rate file', async ({ page }) => {
  await page.goto('./');
  const s = page.locator('#assumptions');
  const p = (k: keyof RateFile['s3'], i = 0) => usd(rateFile.s3[k].tiers[i]?.price ?? NaN);
  await expect(s).toContainText(`${p('std', 0)} per GB-month for the first 50 TB, ${p('std', 1)} for the next 450 TB, ${p('std', 2)} above 500 TB`);
  await expect(s).toContainText(`From Glacier Instant Retrieval they cost ${p('girRet')} per GB`);
  await expect(s).toContainText(`Standard-IA (${p('sia')} per GB-month, ${p('iaRet')} per GB retrieval`);
  await expect(s).toContainText(`inter-Region transfer at ${p('xfer')} per GB`);
});

test('both sections are reached from the jump links, and the tables fit their column', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('./');
  for (const [href, title] of [
    ['#assumptions', 'Rates and assumptions'],
    ['#tools', 'Tools the figures assume'],
  ] as const) {
    await page.locator(`nav.jump a[href="${href}"]`).click();
    await expect(page).toHaveURL(new RegExp(`${href}$`));
    await expect(page.locator(`${href} h2`)).toHaveText(title);
    await expect(page.locator(`${href} h2`)).toBeInViewport();
  }
  for (const id of ['s3-table', 'ec2-table']) {
    const [sw, cw] = await page.locator(`.scroll:has(#${id})`).evaluate((d) => [d.scrollWidth, d.clientWidth]);
    expect(sw, id).toBeLessThanOrEqual(cw as number);
  }
  // Links in the content are to http(s) pages; none is a script or a relative path.
  for (const href of await page.locator('#assumptions a, #tools a').evaluateAll((as) => as.map((a) => a.getAttribute('href') ?? ''))) expect(href).toMatch(/^https:\/\//);
});
