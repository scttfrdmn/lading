// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * The in-console workload estimate in the export (#43, SPEC §6.3): for a lab's run rate the
 * page shows what BCM should show and every usage line, puts the same lines in
 * lading-estimate.json with no account ID, and offers lading-estimate.sh as it is in the repo.
 */
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { confirmedTriples, presetBcm, type EstimateFile } from '@lading/calc';
import type { Preset, PresetIndex, RateFile } from '@lading/model';
import { ready } from './state.ts';

const ROOT = new URL('../../', import.meta.url);
const read = <T>(f: string): T => JSON.parse(readFileSync(new URL(f, ROOT), 'utf8')) as T;
const rates = read<RateFile>('rates/us-east-1.json');
const index = read<PresetIndex>('presets/index.json');
const confirmed = confirmedTriples(read('rates/bcm-mapping.json'));
const usd = (v: number) => (v < 0 ? '−' : '') + '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

test('a lab’s run rate carries the workload estimate, on the page and in the file', async ({ page }) => {
  await page.goto('./?p=genomics&replica=1&exApproach=cs');
  await ready(page);
  const want = presetBcm(read<Preset>('presets/genomics.json'), index, 'cs', 'base', rates, confirmed, { replica: true });
  await expect(page.locator('#ex-bcm-expected')).toHaveText(usd(want.bcmExpected));
  await expect(page.locator('#ex-bcm-lines tbody tr')).toHaveCount(want.lines.length);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#ex-download').click()]);
  const text = readFileSync(await dl.path(), 'utf8');
  expect(text).not.toMatch(/\d{12}/);
  expect(text).not.toMatch(/usageAccountId/);
  const f = JSON.parse(text) as EstimateFile;
  expect(f.bcm?.lines.map((l) => [l.key, l.usageType, l.operation])).toEqual(want.lines.map((l) => [l.key, l.usageType, l.operation]));
  expect(f.bcm?.bcmExpected).toBeCloseTo(want.bcmExpected, 5);
});

test('by year and portfolio estimates say the workload estimate is a lab’s run rate', async ({ page }) => {
  for (const q of ['p=general&exShape=by-year', 'exScope=portfolio']) {
    await page.goto(`./?${q}`);
    await ready(page);
    await expect(page.locator('#ex-bcm-lines tbody tr')).toHaveCount(0);
    await expect(page.locator('#ex-bcm-cap')).toContainText('covers one lab’s run rate');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#ex-download').click()]);
    expect(JSON.parse(readFileSync(await dl.path(), 'utf8'))).not.toHaveProperty('bcm');
  }
});

test('the script on the page and in the download is the repo’s lading-estimate.sh', async ({ page }) => {
  await page.goto('./');
  await ready(page);
  const repo = readFileSync(new URL('site/public/lading-estimate.sh', ROOT), 'utf8');
  await page.locator('#ex-script-d summary').click();
  expect(await page.locator('#ex-script-text').textContent()).toBe(repo);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#ex-script').click()]);
  expect(dl.suggestedFilename()).toBe('lading-estimate.sh');
  expect(readFileSync(await dl.path(), 'utf8')).toBe(repo);
});
