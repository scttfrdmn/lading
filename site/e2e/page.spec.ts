// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import {
  labParamsFromPage,
  rcPageValues,
  rcParamsFromPage,
  recompute,
  resources as toResources,
  s3Rates,
  simLab,
  type Examples,
  type Preset,
  type PresetIndex,
  type RateFile,
  type SpotFile,
} from '../../packages/model/src/index.ts';
import { longDate, money } from '../src/shell/format.ts';

const read = <T>(f: string): T => JSON.parse(readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')) as T;
const index = read<PresetIndex>('presets/index.json');
const examples = read<Examples>('presets/examples.json');
const rateFile = read<RateFile>('rates/us-east-1.json');
const spotFile = read<SpotFile>('rates/spot.json');
const rates = s3Rates(rateFile);
const resources = toResources(rateFile, spotFile);
const presets = index.order.map((id) => read<Preset>(`presets/${id}.json`));
const APPROACHES = ['naive', 'std', 'it', 'cs'] as const;

const amount = (page: Page, k: string) => page.locator(`#lab-bars [data-approach="${k}"] .amt`);

test('the page frame renders and bundles the storage model', async ({ page }) => {
  await page.goto('./');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Lab Storage Cost Model');
  await expect(page.locator('html')).toHaveAttribute('data-model', 'storage');
  await expect(page.locator('#domain option')).toHaveCount(presets.length + 1);
  for (const id of ['storage', 'recompute']) await expect(page.locator(`section#${id}`)).toBeVisible();
});

test('the basis line gives the publication dates of the rates in use', async ({ page }) => {
  await page.goto('./');
  const offer = (code: string) => rateFile.offers.find((o) => o.serviceCode === code && o.region === rateFile.region)?.publicationDate ?? 'missing';
  const spotAsOf = [...spotFile.snapshots].sort((a, b) => b.asOf.localeCompare(a.asOf))[0]?.asOf ?? 'missing';
  const basis = page.locator('#basis');
  await expect(basis).toContainText(`published ${longDate(offer('AmazonS3'))}`);
  await expect(basis).toContainText(`published ${longDate(offer('AmazonEC2'))}`);
  await expect(basis).toContainText(`Spot prices as of ${longDate(spotAsOf)}`);
});

// SPEC §8: each preset's totals on the page equal the model's.
for (const p of presets) {
  test(`preset ${p.id}: totals on the page equal the model`, async ({ page }) => {
    await page.goto('./');
    await page.selectOption('#domain', p.id);
    await expect(page.locator('#domain-note')).toContainText(p.note);
    const o = simLab(labParamsFromPage(p.lab), rates);
    for (const k of APPROACHES) await expect(amount(page, k)).toHaveText(money(o[k].total));
    await expect(page.locator('#lab-bars [data-approach="campus"]')).toHaveCount(p.lab.campus ? 1 : 0);
    for (const k of ['std', 'it', 'cs'] as const) await expect(page.locator(`#lab-table [data-approach="${k}"] td`).last()).toHaveText(money(o[k].total));
    const rc = recompute(rcParamsFromPage(rcPageValues(p)), resources, rates);
    await expect(page.locator('#rc-cost')).toHaveText(money(rc.R));
    await expect(page.locator('#rc-pertb')).toHaveText(money(rc.perTB));
  });
}

test('changing an input marks the values custom and recomputes', async ({ page }) => {
  await page.goto('./');
  const first = presets[0] as Preset;
  await page.locator('#tbYr').fill('40');
  await expect(page.locator('#domain')).toHaveValue('custom');
  await expect(page.locator('#domain-note')).toContainText('Custom values.');
  const o = simLab(labParamsFromPage({ ...first.lab, tbYr: 40 }), rates);
  await expect(amount(page, 'it')).toHaveText(money(o.it.total));
  await page.selectOption('#domain', first.id);
  await expect(page.locator('#tbYr')).toHaveValue(String(first.lab.tbYr));
});

test('example chips set the inputs they name', async ({ page }) => {
  await page.goto('./');
  const ex = examples.lab.find((e) => e.id === 'tiny') ?? examples.lab[0];
  if (!ex) throw new Error('no lab examples');
  await page.locator(`[data-lab="${ex.id}"]`).click();
  const o = simLab(labParamsFromPage(ex.lab), rates);
  await expect(amount(page, 'it')).toHaveText(money(o.it.total));
  await expect(page.locator('#lab-note')).toBeVisible();
  const job = examples.recompute[0];
  if (!job) throw new Error('no recompute examples');
  await page.locator('[data-rc="0"]').click();
  await expect(page.locator('#outGB')).toHaveValue(String(job.gb));
  await expect(page.locator('#domain')).toHaveValue('custom');
});

test('Spot pricing cites the snapshot date and changes the recompute cost', async ({ page }) => {
  await page.goto('./');
  const od = await page.locator('#rc-cost').textContent();
  await page.locator('label[for="price-spot"]').click();
  await expect(page.locator('#price-s')).toContainText('Spot snapshot of');
  await expect(page.locator('#rc-cost')).not.toHaveText(od ?? '');
});

test('every input has an accessible name', async ({ page }) => {
  await page.goto('./');
  const unnamed = await page.$$eval('input, select', (els) =>
    els
      .filter((e) => {
        const labelled = (e as HTMLInputElement).labels?.length || e.getAttribute('aria-label') || e.getAttribute('aria-labelledby');
        return !labelled;
      })
      .map((e) => e.id || e.outerHTML),
  );
  expect(unnamed).toEqual([]);
});

test('file size moves the approaches but not the list-price estimate, and its bar says why (#99)', async ({ page }) => {
  await page.goto('./?p=genomics');
  const naive = await amount(page, 'naive').textContent();
  const std = await amount(page, 'std').textContent();
  const size = page.locator('#objKB');
  const other = await size.evaluate((s: HTMLSelectElement) => [...s.options].map((o) => o.value).find((v) => v !== s.value) ?? '');
  await size.selectOption(other);
  await expect(amount(page, 'std')).not.toHaveText(std ?? '');
  await expect(amount(page, 'naive')).toHaveText(naive ?? '');
  await expect(page.locator('#lab-bars [data-approach="naive"] .sub')).toContainText('storage alone on the final size, no requests or monitoring');
  await expect(page.locator('#lab-chart-cap')).toContainText('It counts storage alone, with no requests');
});
