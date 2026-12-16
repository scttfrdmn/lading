// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { labRanges, oneAtATime, s3Rates, tornado, type LabScenario, type Preset, type PresetIndex, type RateFile } from '../../packages/model/src/index.ts';
import { money } from '../src/shell/format.ts';

const read = <T>(f: string): T => JSON.parse(readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')) as T;
const index = read<PresetIndex>('presets/index.json');
const rates = s3Rates(read<RateFile>('rates/us-east-1.json'));
const first = read<Preset>(`presets/${index.order[0] ?? 'general'}.json`);
const scenario: LabScenario = { lab: first.lab, enterprise: false, replica: false, ranges: labRanges(first.lab, first.ranges ?? {}), priceChange: index.priceChangePerYear };
const ready = async (page: Page) => {
  for (const id of ['fixed', 'across']) await expect(page.locator(`#${id}`)).toHaveAttribute('data-bands', 'ready', { timeout: 30_000 });
};

test('cumulative spend: shaded bands, the fixed purchase line, a labelled chart and a band tooltip', async ({ page }) => {
  await page.goto('./');
  await ready(page);
  const chart = page.locator('#fx-chart');
  await expect(chart.locator('svg[role="img"]')).toHaveAttribute('aria-label', /Cumulative spend by approach against the fixed purchase of \$/);
  await expect(chart.locator('path[fill-opacity="0.13"]')).toHaveCount(3);
  await expect(chart.locator('path[stroke-dasharray="6 5"]')).toHaveCount(1);
  await expect(chart.locator('path[stroke-dasharray="1.5 4"]')).toHaveCount(1);
  await expect(page.locator('#fx-chart-cap')).toContainText('where a line crosses the dashed one');
  await chart.locator('svg').scrollIntoViewIfNeeded();
  const box = await chart.locator('svg').boundingBox();
  if (!box) throw new Error('no chart box');
  await chart.locator('svg').hover({ position: { x: box.width * 0.8, y: box.height / 2 } });
  await expect(chart.locator('.tip')).toBeVisible();
  await expect(chart.locator('.tip')).toContainText(/Intelligent-Tiering\$[\d,]+ \(\$[\d,]+–\$[\d,]+\)/);
  // A fixed price replaces the upfront line in the legend.
  await page.locator('#fxPrice').fill('60');
  await expect(page.locator('#fx-legend')).toContainText('Fixed purchase at $60/TB-yr');
});

test('tornado: the model’s swings, largest first, readable from the keyboard', async ({ page }) => {
  await page.goto('./');
  await ready(page);
  const t = tornado(scenario, oneAtATime(scenario, rates, 0), 'it', 'perTBYrPeak');
  const rows = t.swings.filter((w) => w.atLax !== null && w.atConservative !== null && money(w.atLax) !== money(w.atConservative));
  const g = page.locator('#fx-tornado .row');
  await expect(g).toHaveCount(rows.length);
  const top = rows[0];
  if (!top || top.atLax === null || top.atConservative === null) throw new Error('no swing');
  await expect(g.first()).toContainText(`${money(top.atLax)} – ${money(top.atConservative)}`);
  await g.first().focus();
  await expect(page.locator('#fx-tornado .tip')).toBeVisible();
  await expect(page.locator('#fx-tornado .tip')).toContainText(`gives ${money(top.atConservative)}`);
  await expect(page.locator('#fx-tornado svg')).toHaveAttribute('aria-label', /How far each input moves/);
  await expect(page.locator('#fx-tornado-cap')).toContainText('longest first');
});

test('interval plot: one row per domain plus the institution, each labelled with its band', async ({ page }) => {
  await page.goto('./');
  await ready(page);
  const g = page.locator('#pf-intervals .row');
  await expect(g).toHaveCount(index.order.length + 1);
  await expect(g.last()).toHaveAttribute('aria-label', /^Institution: Band: \$[\d,.]+–\$[\d,.]+ \(80% of draws\); Median: \$[\d,.]+; Base: \$[\d,.]+$/);
  await g.nth(1).hover();
  await expect(page.locator('#pf-intervals .tip')).toContainText('Median');
  await expect(page.locator('#pf-intervals-cap')).toContainText('share one axis');
});
