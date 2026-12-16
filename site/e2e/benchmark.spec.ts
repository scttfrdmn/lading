// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * SPEC §8 "Performance" (#20): one scenario in < 1 s and an 8-domain portfolio in < 5 s,
 * in the worker pool, asserted at SPEC's 2,000 draws; at the default 8,192 the single
 * scenario is asserted and the portfolio reported. Each figure is the page's wall time for one request
 * (post, compute, transfer back, merge), after warm-up requests so worker start-up is
 * reported on its own line.
 */
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { DEFAULT_DRAWS, labRanges, type LabScenario, type Portfolio, type Preset, type PresetIndex, type RateFile, s3Rates } from '../../packages/model/src/index.ts';

const read = <T>(f: string): T => JSON.parse(readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')) as T;
const index = read<PresetIndex>('presets/index.json');
const rates = s3Rates(read<RateFile>('rates/us-east-1.json'));
const scenarios = index.order.map((id) => {
  const p = read<Preset>(`presets/${id}.json`);
  return { id, scenario: { lab: p.lab, ranges: labRanges(p.lab, p.ranges), priceChange: index.priceChangePerYear } satisfies LabScenario };
});
const portfolio: Portfolio = { rows: scenarios.map((s) => ({ ...s, labs: 1 })), priceChange: index.priceChangePerYear };

test.describe.configure({ mode: 'serial' });
test.setTimeout(180_000);

test('worker benchmark (SPEC §8 "Performance")', async ({ page }) => {
  await page.goto('./');
  // The page computes its own bands on load; let them finish so they are not timed here.
  for (const id of ['fixed', 'recompute']) await expect(page.locator(`#${id}`)).toHaveAttribute('data-bands', 'ready', { timeout: 30_000 });
  const note = (description: string) => {
    test.info().annotations.push({ type: 'benchmark', description });
    console.log(`benchmark: ${description}`);
  };
  const startup = await page.evaluate(async ([s, r]) => {
    const t0 = performance.now();
    await window.__lading.monteCarlo(s, r, { seed: 1, draws: 16 });
    return performance.now() - t0;
  }, [scenarios[0]?.scenario as LabScenario, rates] as const);
  note(`first request after the page's own bands (workers already started): ${startup.toFixed(0)} ms`);
  note(`pool: ${await page.evaluate(() => window.__lading.poolSize())} workers (${await page.evaluate(() => navigator.hardwareConcurrency)} cores reported)`);

  const wall = (draws: number, s: LabScenario) =>
    page.evaluate(async ([sc, r, d]) => {
      const t0 = performance.now();
      const run = await window.__lading.monteCarlo(sc, r, { seed: 1, draws: d });
      return { wall: performance.now() - t0, worker: run.ms };
    }, [s, rates, draws] as const);
  const wallPortfolio = (draws: number) =>
    page.evaluate(async ([pf, r, d]) => {
      const t0 = performance.now();
      const run = await window.__lading.portfolio(pf, r, { seed: 1, draws: d });
      return { wall: performance.now() - t0, worker: run.ms };
    }, [portfolio, rates, draws] as const);
  // Warm every worker in the pool before timing the portfolio.
  await wallPortfolio(64);

  // SPEC §8 states the gate at 2,000 draws: asserted for both. At the default 8,192 the
  // single scenario (rerun on every knob change) is asserted too; the portfolio there is
  // reported, since a shared 4-vCPU CI runner gives it 2.5–4.1 s from run to run (#20).
  for (const draws of [2000, DEFAULT_DRAWS]) {
    let worst = { id: '', wall: 0 };
    for (const { id, scenario } of scenarios) {
      const t = await wall(draws, scenario);
      note(`${id}, ${draws} draws: ${t.wall.toFixed(0)} ms (pool, merged ${t.worker.toFixed(0)} ms)`);
      if (t.wall > worst.wall) worst = { id, wall: t.wall };
    }
    expect(worst.wall, `one scenario at ${draws} draws, worst ${worst.id}`).toBeLessThan(1000);
    const p = await wallPortfolio(draws);
    note(`8-domain portfolio, 1 lab each, ${draws} draws: ${p.wall.toFixed(0)} ms (pool, merged ${p.worker.toFixed(0)} ms)`);
    if (draws === 2000) expect(p.wall, `8-domain portfolio at ${draws} draws`).toBeLessThan(5000);
  }
});
