// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * The settings file (#48): for random states, download → load on a fresh page gives the
 * same controls, open groups, results and URL; a hand-edited file made under other rates
 * says so and shows the totals then and now; unknown and refused fields are reported; and
 * a file's scenarios can be added as portfolio rows.
 */
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { randomise, ready, snapshot } from './state.ts';

async function download(page: Page): Promise<string> {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#settings-save').click()]);
  expect(dl.suggestedFilename()).toMatch(/^lading-settings-\d{4}-\d{2}-\d{2}\.json$/);
  return readFileSync(await dl.path(), 'utf8');
}
const upload = (page: Page, input: string, text: string) => page.locator(input).setInputFiles({ name: 'settings.json', mimeType: 'application/json', buffer: Buffer.from(text) });

for (const seed of [11, 2026, 90210]) {
  test(`a random state round-trips through a settings file (seed ${seed})`, async ({ page }) => {
    // Two pages, four full band runs: on a loaded runner that nears 30 s (#109).
    test.slow();
    await page.goto('./');
    await ready(page);
    await randomise(page, seed);
    await ready(page);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const before = await snapshot(page);
    const url = page.url();
    const text = await download(page);
    expect(text).not.toMatch(/\b\d{12}\b/);
    expect(JSON.parse(text)).toMatchObject({ format: 'lading-settings', version: 1, model: 'storage' });

    const fresh = await page.context().newPage();
    await fresh.goto('./');
    await ready(fresh);
    await upload(fresh, '#settings-file', text);
    await expect(fresh.locator('#settings-note')).toContainText('Loaded the settings made on');
    await ready(fresh);
    const after = await snapshot(fresh);
    expect(after.controls).toEqual(before.controls);
    expect(after.open).toEqual(before.open);
    expect(after.results).toEqual(before.results);
    await expect.poll(() => fresh.url()).toBe(url);
    // Nothing to report on a file the page wrote itself.
    await expect(fresh.locator('#settings-note')).not.toContainText('Not recognised');
    await expect(fresh.locator('#settings-note')).not.toContainText('Not accepted');
    await expect(fresh.locator('#settings-totals')).toHaveCount(0);
  });
}

test('a hand-edited file made under older rates says so, shows the totals then and now, and reports what it left out', async ({ page }) => {
  await page.goto('./?p=genomics');
  await ready(page);
  type Edited = { rates: { offers: { serviceCode: string }[] }; totals: Record<string, number>; values: { lab: Record<string, unknown> }; [k: string]: unknown };
  const f = JSON.parse(await download(page)) as Edited;
  const itNow = await page.locator('#lab-bars [data-approach="it"] .amt').innerText();
  f.rates.offers = f.rates.offers.map((o: { serviceCode: string }) => (o.serviceCode === 'AmazonS3' ? { ...o, publicationDate: '2026-10-15T00:00:00Z' } : o));
  f.totals.it = 123456;
  f.values.lab.tbYr = 'lots';
  f.budgetLine = 'R01, year 2';

  const fresh = await page.context().newPage();
  await fresh.goto('./');
  await ready(fresh);
  await upload(fresh, '#settings-file', JSON.stringify(f));
  const note = fresh.locator('#settings-note');
  await expect(note).toContainText('They were made against other rates than this page has: AmazonS3 us-east-1 15 Oct 2026, now 14 Dec 2026');
  const it = fresh.locator('#settings-totals tr', { hasText: 'Intelligent-Tiering' });
  await expect(it).toContainText('$123,456');
  await expect(it.locator('td').nth(2)).toHaveText(itNow);
  await expect(note).toContainText('Not recognised, and ignored: budgetLine.');
  await expect(note).toContainText('values.lab.tbYr: "lots" is outside what the field accepts; used 40');
  await expect(fresh.locator('#domain')).toHaveValue('genomics');
});

test('a file that is not settings is refused, and the page is left as it was', async ({ page }) => {
  await page.goto('./');
  await ready(page);
  const before = await snapshot(page);
  await upload(page, '#settings-file', '{"format":"something-else"}');
  await expect(page.locator('#settings-note')).toContainText('Could not load the file. This is not a lading settings file');
  expect((await snapshot(page)).controls).toEqual(before.controls);
});

test('a file’s inputs and saved scenarios can be added as portfolio rows', async ({ page }) => {
  await page.goto('./?p=cryoem');
  await ready(page);
  await page.locator('#pf-save').click();
  await page.locator('#tbYr').fill('90');
  await page.locator('#tbYr').dispatchEvent('change');
  const text = await download(page);

  const fresh = await page.context().newPage();
  await fresh.goto('./');
  await ready(fresh);
  const rows = await fresh.locator('#pf-rows .pf-row').count();
  await upload(fresh, '#pf-file', text);
  await expect(fresh.locator('#pf-import-note')).toContainText('Added 2 rows, Custom 1 (its inputs), Custom 2, from the settings made on');
  await expect(fresh.locator('#pf-rows .pf-row')).toHaveCount(rows + 2);
  await expect(fresh.locator('#across')).toHaveAttribute('data-bands', 'ready', { timeout: 30_000 });
  await expect(fresh.locator('#pf-table')).toContainText('Custom 1');
  await expect(fresh.locator('#pf-table')).toContainText('Custom 2');
  // The rest of the page is unchanged.
  await expect(fresh.locator('#domain')).not.toHaveValue('cryoem');
});
