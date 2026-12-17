// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_DRAWS,
  labRanges,
  portfolioMonteCarlo,
  s3Rates,
  type McOptions,
  type Portfolio,
  type Preset,
  type PresetIndex,
  type RateFile,
} from '../../packages/model/src/index.ts';
import { money } from '../src/shell/format.ts';

const read = <T>(f: string): T => JSON.parse(readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')) as T;
const index = read<PresetIndex>('presets/index.json');
const rates = s3Rates(read<RateFile>('rates/us-east-1.json'));
const presets = index.order.map((id) => read<Preset>(`presets/${id}.json`));
const opts: McOptions = { seed: 1, confidence: 0.8, discountRate: 0, draws: DEFAULT_DRAWS };
/**
 * For checks of base figures only. A band's base is the deterministic run, whatever the
 * draw count, so a few draws give the same base at a fraction of the time (#96: 8,192
 * draws twice in this process took the test past its 30 s limit).
 */
const baseOnly: McOptions = { ...opts, draws: 64 };
const portfolio = (labs: number[], enterprise = false): Portfolio => ({
  rows: presets.map((p, i) => ({ id: p.id, labs: labs[i] ?? 1, scenario: { lab: p.lab, enterprise: false, replica: false, ranges: labRanges(p.lab, p.ranges ?? {}), priceChange: index.priceChangePerYear } })),
  enterprise,
  priceChange: index.priceChangePerYear,
});
const ready = (page: Page) => expect(page.locator('#across')).toHaveAttribute('data-bands', 'ready', { timeout: 30_000 });

test('the default portfolio, one lab per domain, equals the model', async ({ page }) => {
  await page.goto('./');
  await ready(page);
  const b = portfolioMonteCarlo(portfolio([]), rates, opts);
  const flat = b.institution.it.flatAnnual;
  if (!flat) throw new Error('no institution band');
  await expect(page.locator('#pf-summary')).toContainText(`${money(flat.base)} a year`);
  await expect(page.locator('#pf-summary')).toContainText(`(${money(flat.lower)}–${money(flat.upper)} at 80%)`);
  await expect(page.locator('#pf-pooling')).toContainText(`${Math.round((b.pooling.it ?? NaN) * 100)}% as wide`);
  const total = b.institution.it.total;
  if (!total) throw new Error('no total');
  await expect(page.locator('#pf-tiers')).toContainText(money(total.base));
  await expect(page.locator('#pf-tiers')).toContainText(money(b.perLabTiers.it.base));
  await expect(page.locator('#pf-table tbody tr')).toHaveCount(presets.length);
  for (const [i, r] of b.rows.entries()) {
    const f = r.bands.it.flatAnnual;
    if (f) await expect(page.locator(`#pf-table [data-row="${i}"] td`).nth(2)).toContainText(`${money(f.base)}${money(f.lower)}–${money(f.upper)}`);
  }
});

test('lab counts, the payer account and the approach drive the portfolio; lab edits do not', async ({ page }) => {
  await page.goto('./');
  await ready(page);
  await page.locator('#tbYr').fill('60');
  await expect(page.locator('#across')).toHaveAttribute('data-bands', 'ready');

  await page.locator('#pf-n-0').fill('3');
  await ready(page);
  const b3 = portfolioMonteCarlo(portfolio([3]), rates, baseOnly);
  await expect(page.locator('#pf-summary')).toContainText(money(b3.institution.it.flatAnnual?.base ?? NaN));
  await expect(page.locator('#pf-summary')).toContainText('Across 10 labs in 8 domains');

  await page.locator('#pfEnterprise').check();
  await ready(page);
  const be = portfolioMonteCarlo(portfolio([3], true), rates, baseOnly);
  await expect(page.locator('#pf-summary')).toContainText(money(be.institution.it.flatAnnual?.base ?? NaN));

  await page.selectOption('#pfApproach', 'cs');
  await expect(page.locator('#pf-summary')).toContainText(`S3 CargoShip archives comes to a flat ${money(be.institution.cs.flatAnnual?.base ?? NaN)} a year`);
});

test('rows can be removed, added, and saved from the current inputs', async ({ page }) => {
  await page.goto('./');
  await ready(page);
  await page.getByRole('button', { name: /Remove row 1,/ }).click();
  await expect(page.locator('#pf-rows .pf-row')).toHaveCount(presets.length - 1);
  await expect(page.locator('#pf-add')).toBeFocused();
  await ready(page);
  await page.locator('#pf-add').click();
  await expect(page.locator('#pf-rows .pf-row')).toHaveCount(presets.length);
  await expect(page.locator(`#pf-d-${presets.length - 1}`)).toHaveValue(presets[0]?.id ?? '');

  await page.selectOption('#domain', 'genomics');
  await page.locator('#tbYr').fill('80');
  await page.locator('#pf-save').click();
  await expect(page.locator('#pf-rows .pf-row')).toHaveCount(presets.length + 1);
  await expect(page.locator(`#pf-d-${presets.length}`)).toHaveValue('Custom 1');
  await ready(page);
  await expect(page.locator(`#pf-table [data-row="${presets.length}"] td`).first()).toHaveText('Custom 1');
});

test('the fixed-cost and by-domain tables fit their blocks on a desktop screen', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('./');
  await ready(page);
  for (const id of ['fx-table', 'pf-table']) {
    const [sw, cw] = await page.locator(`#${id}`).evaluate((t) => [t.parentElement?.scrollWidth ?? 0, t.parentElement?.clientWidth ?? 0]);
    expect(sw, id).toBeLessThanOrEqual(cw);
  }
});
