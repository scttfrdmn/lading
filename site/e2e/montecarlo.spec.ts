// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import {
  labMonteCarlo,
  labRanges,
  portfolioMonteCarlo,
  rcMonteCarlo,
  rcPageValues,
  rcRanges,
  type LabScenario,
  type McOptions,
  type Portfolio,
  type Preset,
  type PresetIndex,
  type RateFile,
  type RcScenario,
  type SpotFile,
  resources as toResources,
  s3Rates,
} from '../../packages/model/src/index.ts';

const read = <T>(f: string): T => JSON.parse(readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')) as T;
const index = read<PresetIndex>('presets/index.json');
const rateFile = read<RateFile>('rates/us-east-1.json');
const rates = s3Rates(rateFile);
const resources = toResources(rateFile, read<SpotFile>('rates/spot.json'));
const preset = read<Preset>(`presets/${index.order[0] ?? ''}.json`);
const opts: McOptions = { seed: 20261214 };

// SPEC §8 "Uncertainty": the same seed gives identical bands, here in the browser's worker and in Node.
test('the worker gives the same lab bands as the model in Node', async ({ page }) => {
  const scenario: LabScenario = { lab: preset.lab, ranges: labRanges(preset.lab, preset.ranges), priceChange: index.priceChangePerYear };
  await page.goto('./');
  const run = await page.evaluate(([s, r, o]) => window.__lading.monteCarlo(s, r, o), [scenario, rates, opts] as const);
  expect(run.result).toEqual(labMonteCarlo(scenario, rates, opts));
  test.info().annotations.push({ type: 'worker ms', description: `${preset.id} lab: ${run.ms.toFixed(0)} ms for ${run.result.draws} draws` });
});

test('the worker gives the same recompute bands as the model in Node', async ({ page }) => {
  const values = rcPageValues(preset);
  const scenario: RcScenario = { values, ranges: rcRanges(values, preset.recomputeRanges) };
  await page.goto('./');
  const run = await page.evaluate(([s, res, r, o]) => window.__lading.recomputeBands(s, res, r, o), [scenario, resources, rates, opts] as const);
  expect(run.result).toEqual(rcMonteCarlo(scenario, resources, rates, opts));
  test.info().annotations.push({ type: 'worker ms', description: `${preset.id} recompute: ${run.ms.toFixed(0)} ms for ${run.result.draws} draws` });
});

test('the worker gives the same portfolio bands as the model in Node', async ({ page }) => {
  const portfolio: Portfolio = {
    rows: index.order.map((id) => {
      const p = read<Preset>(`presets/${id}.json`);
      return { id, scenario: { lab: p.lab, ranges: labRanges(p.lab, p.ranges), priceChange: index.priceChangePerYear }, labs: 1 };
    }),
    priceChange: index.priceChangePerYear,
  };
  const o: McOptions = { seed: 20261214, draws: 2048 };
  await page.goto('./');
  const run = await page.evaluate(([pf, r, op]) => window.__lading.portfolio(pf, r, op), [portfolio, rates, o] as const);
  expect(run.result).toEqual(portfolioMonteCarlo(portfolio, rates, o));
  test.info().annotations.push({ type: 'worker ms', description: `8 domains × 1 lab: ${run.ms.toFixed(0)} ms for ${run.result.draws} draws` });
});
