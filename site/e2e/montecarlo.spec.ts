// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { labMonteCarlo, labRanges, type LabScenario, type McOptions, type Preset, type PresetIndex, type S3Rates } from '../../packages/model/src/index.ts';

const read = <T>(f: string): T => JSON.parse(readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')) as T;
const index = read<PresetIndex>('presets/index.json');
const rates = read<{ RATE: S3Rates }>('fixtures/golden/tables.json').RATE;

// SPEC §8 "Uncertainty": the same seed gives identical bands, here in the browser's worker and in Node.
test('the worker gives the same bands as the model in Node', async ({ page }) => {
  const p = read<Preset>(`presets/${index.order[0] ?? ''}.json`);
  const scenario: LabScenario = { lab: p.lab, ranges: labRanges(p.lab, p.ranges), priceChange: index.priceChangePerYear };
  const opts: McOptions = { seed: 20261214 };
  await page.goto('./');
  const run = await page.evaluate(([s, r, o]) => window.__lading.monteCarlo(s, r, o), [scenario, rates, opts] as const);
  expect(run.result).toEqual(labMonteCarlo(scenario, rates, opts));
  test.info().annotations.push({ type: 'worker ms', description: `${p.id}: ${run.ms.toFixed(0)} ms for ${run.result.draws} draws` });
});
