// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_DRAWS,
  envelope,
  labEquivalents,
  labMonteCarlo,
  labParamsFromPage,
  labRanges,
  onPrem,
  rcMonteCarlo,
  rcPageValues,
  rcRanges,
  resources as toResources,
  s3Rates,
  simLab,
  type LabScenario,
  type McOptions,
  type OnPremValues,
  type Preset,
  type PresetIndex,
  type RateFile,
  type SpotFile,
} from '../../packages/model/src/index.ts';
import { money, num } from '../src/shell/format.ts';

const read = <T>(f: string): T => JSON.parse(readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')) as T;
const index = read<PresetIndex>('presets/index.json');
const rateFile = read<RateFile>('rates/us-east-1.json');
const rates = s3Rates(rateFile);
const resources = toResources(rateFile, read<SpotFile>('rates/spot.json'));
const preset = (id: string) => read<Preset>(`presets/${id}.json`);
// The reference's recompute-count format (site/src/storage/recompute.ts timesText).
const times = (n: number) => (n < 0.1 ? String(Number(n.toPrecision(1))) : n < 10 ? n.toFixed(1) : num(Math.round(n)));

const scenario = (p: Preset): LabScenario => ({ lab: p.lab, enterprise: false, replica: false, ranges: labRanges(p.lab, p.ranges ?? {}), priceChange: index.priceChangePerYear });
const opts = (o: Partial<McOptions> = {}): McOptions => ({ seed: 1, confidence: 0.8, discountRate: 0, draws: DEFAULT_DRAWS, ...o });
const ready = (page: Page, id: string) => expect(page.locator(`#${id}`)).toHaveAttribute('data-bands', 'ready', { timeout: 30_000 });

// Every preset (SPEC §8 via #35): totals, fixed equivalents and their bands, and the recompute bands.
for (const id of index.order) {
  test(`${id}: tiles, sentences and table equal the model, bands equal the Monte Carlo`, async ({ page }) => {
    await page.goto('./');
    await page.selectOption('#domain', id);
    await ready(page, 'fixed');
    const p = preset(id);
    const eq = labEquivalents(simLab(labParamsFromPage(p.lab), rates));
    const mc = labMonteCarlo(scenario(p), rates, opts());
    const b = mc.bands.it;
    await expect(page.locator('#fx-flat')).toHaveText(money(eq.it.flatAnnual));
    await expect(page.locator('#fx-peak')).toHaveText(money(eq.it.perTBYrPeak ?? NaN));
    await expect(page.locator('#fx-stored')).toHaveText(money(eq.it.perTBYrStored ?? NaN));
    const peak = b.perTBYrPeak;
    if (!peak) throw new Error('no peak band');
    await expect(page.locator('#fx-peak-b')).toHaveText(`${money(peak.lower)}–${money(peak.upper)} at 80% · median ${money(peak.median)}`);
    await expect(page.locator('#fx-count')).toContainText(`(${money(peak.lower)}–${money(peak.upper)} at 80%)`);
    await expect(page.locator('#fx-decision')).toContainText(`Fixed storage priced below ${money(peak.lower)}/TB-yr costs less than S3`);
    for (const k of ['std', 'it', 'cs'] as const) {
      const cells = page.locator(`#fx-table [data-approach="${k}"] td`);
      await expect(cells.nth(1)).toContainText(money(eq[k].flatAnnual));
      await expect(cells.nth(4)).toContainText(money(eq[k].perTBYrPeak ?? NaN));
      const kb = mc.bands[k].flatAnnual;
      if (kb) await expect(cells.nth(1)).toContainText(`${money(kb.lower)}–${money(kb.upper)}`);
    }
    const env = envelope(scenario(p), rates, 0).it.perTBYrPeak.value;
    await expect(page.locator('#fx-envelope')).toContainText(money(env ?? NaN));
    await expect(page.locator('#fx-envelope')).toContainText('Not a confidence level');

    // Keep-or-recompute ranges on the same seed.
    await ready(page, 'recompute');
    const values = rcPageValues(p);
    const rb = rcMonteCarlo({ values, ranges: rcRanges(values, p.recomputeRanges ?? {}) }, resources, rates, opts());
    await expect(page.locator('#rc-count')).toContainText(`(${times(rb.times.gir.lower)}–${times(rb.times.gir.upper)})`);
  });
}

test('a fixed price picks one of the three decision cases', async ({ page }) => {
  await page.goto('./');
  await ready(page, 'fixed');
  const peak = labMonteCarlo(scenario(preset(index.order[0] ?? 'general')), rates, opts()).bands.it.perTBYrPeak;
  if (!peak) throw new Error('no peak band');
  const decision = page.locator('#fx-decision strong');
  const set = async (v: number) => {
    await page.locator('#fxPrice').fill(String(v));
    await ready(page, 'fixed');
  };
  await set(Math.floor(peak.lower / 5) * 5 - 5);
  await expect(decision).toContainText('fixed storage costs less than S3 Intelligent-Tiering');
  await set(Math.ceil(peak.upper / 5) * 5 + 5);
  await expect(decision).toContainText('S3 Intelligent-Tiering costs less');
  await expect(page.locator('#fx-table [data-approach="it"] td').last()).not.toHaveText('n/a');
  await expect(page.locator('#domain')).not.toHaveValue('custom');
});

test('confidence and seed change the band, and the status says so', async ({ page }) => {
  await page.goto('./');
  await ready(page, 'fixed');
  await page.locator('label[for="fxConf-90"]').click();
  await ready(page, 'fixed');
  const p = preset(index.order[0] ?? 'general');
  const b90 = labMonteCarlo(scenario(p), rates, opts({ confidence: 0.9 })).bands.it.flatAnnual;
  if (!b90) throw new Error('no band');
  await expect(page.locator('#fx-flat-b')).toHaveText(`${money(b90.lower)}–${money(b90.upper)} at 90% · median ${money(b90.median)}`);
  await page.locator('#grp-fxadv summary').click();
  await page.locator('#fxSeed').fill('7');
  await expect(page.locator('#fx-status')).toHaveText(`Bands from ${num(DEFAULT_DRAWS)} draws, seed 7.`);
  await expect(page.locator('#grp-fxadv-sv')).toHaveText('nominal, seed 7');
});

test('the on-prem build-up gets a row in the table', async ({ page }) => {
  const OP: OnPremValues = { rawPerTB: 30, usable: 80, secondCopy: 0, refreshYears: 5, headroom: 20, supportPct: 10, fteShare: 0.1, fteCost: 150000, powerSpace: 15 };
  await page.goto('./');
  await page.locator('#grp-comparison summary').click();
  await page.locator('label[for="cmp-build"]').click();
  const ids: [keyof OnPremValues, string][] = [
    ['rawPerTB', 'opRawPerTB'],
    ['usable', 'opUsable'],
    ['refreshYears', 'opRefreshYears'],
    ['headroom', 'opHeadroom'],
    ['supportPct', 'opSupportPct'],
    ['fteShare', 'opFteShare'],
    ['fteCost', 'opFteCost'],
    ['powerSpace', 'opPowerSpace'],
  ];
  for (const [k, id] of ids) await page.locator(`#${id}`).fill(String(OP[k]));
  await ready(page, 'fixed');
  const lab = simLab(labParamsFromPage(preset(index.order[0] ?? 'general').lab), rates);
  const want = onPrem(OP, lab.stored).equivalents;
  const cells = page.locator('#fx-table [data-approach="onprem"] td');
  await expect(cells.nth(1)).toContainText(money(want.flatAnnual));
  await expect(cells.nth(4)).toContainText(money(want.perTBYrPeak ?? NaN));
});
