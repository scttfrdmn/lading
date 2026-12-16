// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { labParamsFromPage, onPrem, s3Rates, simLab, type OnPremValues, type Preset, type PresetIndex, type RateFile } from '../../packages/model/src/index.ts';
import { money } from '../src/shell/format.ts';

const read = <T>(f: string): T => JSON.parse(readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')) as T;
const index = read<PresetIndex>('presets/index.json');
const rates = s3Rates(read<RateFile>('rates/us-east-1.json'));
const preset = (id: string) => read<Preset>(`presets/${id}.json`);
const GROUPS = ['data', 'use', 'lifecycle', 'account', 'advanced', 'comparison'];

// Illustrative figures for the test only; the page ships with every on-prem input blank.
const OP: OnPremValues = { rawPerTB: 30, usable: 80, secondCopy: 1, refreshYears: 5, headroom: 20, supportPct: 10, fteShare: 0.1, fteCost: 150000, powerSpace: 15 };
const OP_IDS: Record<Exclude<keyof OnPremValues, 'secondCopy'>, string> = {
  rawPerTB: 'opRawPerTB',
  usable: 'opUsable',
  refreshYears: 'opRefreshYears',
  headroom: 'opHeadroom',
  supportPct: 'opSupportPct',
  fteShare: 'opFteShare',
  fteCost: 'opFteCost',
  powerSpace: 'opPowerSpace',
};

test('storage rail groups are in the reference order, Data open and the rest closed', async ({ page }) => {
  await page.goto('./');
  const ids = await page.$$eval('#form-lab > details', (ds) => ds.map((d) => d.id));
  expect(ids).toEqual(GROUPS.map((g) => `grp-${g}`));
  await expect(page.locator('#grp-data')).toHaveAttribute('open', '');
  for (const g of GROUPS.slice(1)) await expect(page.locator(`#grp-${g}`)).not.toHaveAttribute('open', '');
  // The chips follow the groups.
  await expect(page.locator('#form-lab > details + .presets, #form-lab > .presets')).toHaveCount(1);
});

test('a closed group says what it holds', async ({ page }) => {
  await page.goto('./');
  const first = preset(index.order[0] ?? 'general');
  await expect(page.locator('#grp-use-sv')).toHaveText(`${first.lab.reread}% restored a year, no working set, nothing derived`);
  await expect(page.locator('#grp-lifecycle-sv')).toHaveText('no Deep Archive, not held');
  await expect(page.locator('#grp-account-sv')).toHaveText('list tiers, no discounts');
  await expect(page.locator('#grp-comparison-sv')).toHaveText('none');
  await page.selectOption('#domain', 'genomics');
  await expect(page.locator('#grp-use-sv')).toHaveText('10% restored a year, 10% read in place 3× a year, 40% derived, expiring at 1 year');
  await expect(page.locator('#grp-lifecycle-sv')).toHaveText('Deep Archive after 2 years, held 5 years');
  await expect(page.locator('#grp-data-sv')).toHaveText('100 TB existing, 80% cold; 40 TB a year for 5 years, 1 GB files, 1.1 : 1');
});

test('summaries follow the inputs, and groups open from the keyboard', async ({ page }) => {
  await page.goto('./');
  await page.locator('#grp-account summary').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#grp-account')).toHaveAttribute('open', '');
  await page.locator('#edp').fill('10');
  await page.locator('#enterprise').check();
  await page.locator('#grp-account summary').press('Enter');
  await expect(page.locator('#grp-account')).not.toHaveAttribute('open', '');
  await expect(page.locator('#grp-account-sv')).toHaveText('enterprise top tier, EDP 10%');
  await expect(page.locator('#grp-account-sv')).toBeVisible();
});

test('the on-prem build-up opens from Comparison in place of the campus rate', async ({ page }) => {
  await page.goto('./');
  await page.locator('#grp-comparison summary').click();
  await expect(page.locator('#campus')).toBeVisible();
  await expect(page.locator('#opRawPerTB')).toBeHidden();
  await page.locator('label[for="cmp-build"]').click();
  await expect(page.locator('#campus')).toBeHidden();
  for (const id of Object.values(OP_IDS)) await expect(page.locator(`#${id}`)).toHaveValue('');
  await expect(page.locator('#lab-onprem')).toBeVisible();
  await expect(page.locator('#lab-bars [data-approach="onprem"]')).toHaveCount(0);
  await expect(page.locator('#grp-comparison-sv')).toHaveText('on-prem build-up, 0 of 8 figures entered');

  for (const [k, id] of Object.entries(OP_IDS)) await page.locator(`#${id}`).fill(String(OP[k as keyof OnPremValues]));
  await page.locator('#opSecondCopy').check();
  const lab = simLab(labParamsFromPage(preset(index.order[0] ?? 'general').lab), rates);
  const want = onPrem(OP, lab.stored).equivalents.total;
  await expect(page.locator('#lab-bars [data-approach="onprem"] .amt')).toHaveText(money(want));
  await expect(page.locator('#lab-onprem')).toBeHidden();
  await expect(page.locator('#grp-comparison-sv')).toHaveText('on-prem build-up');
  await expect(page.locator('#lab-chart-cap')).toContainText('on-prem build-up is left out of this chart');

  // A preset resets the lab, not the institution's on-prem figures.
  await page.selectOption('#domain', 'cryoem');
  await expect(page.locator('#opRawPerTB')).toHaveValue(String(OP.rawPerTB));
  const cryo = simLab(labParamsFromPage(preset('cryoem').lab), rates);
  await expect(page.locator('#lab-bars [data-approach="onprem"] .amt')).toHaveText(money(onPrem(OP, cryo.stored).equivalents.total));
});
