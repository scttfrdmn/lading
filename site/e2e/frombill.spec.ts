// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
// #51 / gate #49 "Privacy": billing files are read in the page, in a worker; no request
// leaves the origin while they are, and no identifier from them reaches the page, the
// URL or storage.
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { money } from '../src/shell/format.ts';

const ROOT = new URL('../../', import.meta.url);
const fixture = (name: string) => ({ name, mimeType: 'application/octet-stream', buffer: readFileSync(new URL(`fixtures/billing/${name}`, ROOT)) });
type Expected = { inputs: { months: number }; rows: { usageType: string; cost: number }[] };
const expected = JSON.parse(readFileSync(new URL('fixtures/billing/expected.json', ROOT), 'utf8')) as Expected;

const watch = (page: Page, origin: string) => {
  const off: string[] = [];
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.protocol.startsWith('http') && url.origin !== origin) off.push(req.url());
  });
  page.on('websocket', (ws) => off.push(ws.url()));
  return off;
};

/** Everything the page holds that a visitor or a later visit could see. */
const held = (page: Page) =>
  page.evaluate(() => ({
    html: document.documentElement.outerHTML,
    url: location.href,
    storage: JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }),
    title: document.title,
  }));

const load = async (page: Page, files: Parameters<Page['setInputFiles']>[1]) => {
  await page.setInputFiles('#fb-file', files);
  await expect(page.locator('#fb-status')).toContainText('Read in', { timeout: 30_000 });
};

test('a Data Exports Parquet file: the months, read in the page, and nothing leaves it', async ({ page, baseURL }) => {
  const off = watch(page, new URL(baseURL ?? '').origin);
  await page.goto('./');
  const before = page.url();
  await load(page, fixture('cur2-00001.snappy.parquet'));
  // S3's products only: the parquet bills the transfer between Regions under S3, so all of it is here.
  const usage = expected.rows.reduce((t, r) => t + r.cost, 0);
  await expect(page.locator('#fb-summary')).toContainText(`${expected.inputs.months} months of S3 billing, Jan 2025 to Dec 2026: ${money(usage)} of usage`);
  await expect(page.locator('#fb-months tbody tr')).toHaveCount(expected.inputs.months);
  await expect(page.locator('#fb-files tbody tr td').nth(1)).toHaveText('Data Exports (CUR 2.0), Parquet');
  await expect(page.locator('#fb-files tbody tr td').nth(4)).toContainText('24 billed under another product');
  const h = await held(page);
  expect(h.url).toBe(before);
  for (const t of [h.html, h.url, h.storage]) {
    expect(t).not.toContain('fixture-');
    expect(t).not.toMatch(/(?<![\d.])\d{12}(?!\d)/);
  }
  expect(off).toEqual([]);
});

test('Cost Explorer downloads together, and the eCSV, which bills transfer as its own service', async ({ page }) => {
  await page.goto('./');
  await load(page, [fixture('ce-cost.csv'), fixture('ce-usage.csv')]);
  await expect(page.locator('#fb-files tbody tr')).toHaveCount(2);
  await expect(page.locator('#fb-months tbody tr')).toHaveCount(expected.inputs.months);
  const ce = await page.locator('#fb-summary').innerText();

  await load(page, fixture('ecsv.csv'));
  const transfer = expected.rows.filter((r) => r.usageType === 'USE1-USW2-AWS-Out-Bytes').reduce((t, r) => t + r.cost, 0);
  const usage = expected.rows.reduce((t, r) => t + r.cost, 0);
  await expect(page.locator('#fb-summary')).toContainText(`${money(usage - transfer)} of usage`);
  expect(ce).toContain(`${money(usage)} of usage`);
  expect((await held(page)).html).not.toContain('fixture-');
});

test('account IDs, ARNs and addresses in a file never reach the page; its name is masked', async ({ page }) => {
  await page.goto('./');
  const acct = ['2109', '8765', '4321'].join('');
  const head = 'bill_payer_account_id,line_item_usage_account_id,bill_billing_period_start_date,line_item_product_code,line_item_usage_type,line_item_operation,line_item_resource_id,line_item_usage_amount,line_item_unblended_cost,resource_tags';
  const rows = [`${acct},${acct},2026-01-01T00:00:00Z,AmazonS3,TimedStorage-ByteHrs,StandardStorage,arn:aws:s3:::a-lab-bucket,1024,23.55,"{""user_owner"":""lab-owner-x7@example.org""}"`, `${acct},${acct},2026-01-01T00:00:00Z,AmazonS3,odd-${acct},PutObject,a-lab-bucket,1,0.01,{}`];
  await load(page, { name: `${acct}-export-00001.csv.gz`, mimeType: 'application/gzip', buffer: gzipSync([head, ...rows].join('\n')) });
  await expect(page.locator('#fb-summary')).toContainText('1 month of S3 billing, Jan 2026');
  await expect(page.locator('#fb-summary')).toContainText('1 value that looked like an identifier was withheld.');
  await expect(page.locator('#fb-files tbody tr td').first()).toHaveText('[account]-export-00001.csv.gz');
  const h = await held(page);
  for (const t of [h.html, h.url, h.storage]) {
    expect(t).not.toContain(acct);
    expect(t).not.toContain('arn:');
    expect(t).not.toContain('a-lab-bucket');
    expect(t).not.toContain('lab-owner-x7');
  }
});

test('a file it cannot read says why', async ({ page }) => {
  await page.goto('./');
  await load(page, { name: 'notes.csv', mimeType: 'text/csv', buffer: Buffer.from('name,age\nAda,36\n') });
  await expect(page.locator('#fb-summary')).toHaveText('No file could be read: see why below.');
  await expect(page.locator('#fb-files tbody tr td').nth(1)).toContainText('Not read: not a billing file this page reads');
  await expect(page.locator('#fb-months-block')).toBeHidden();
});

test('the Parquet reader bundled for it is credited, with its license served from the site', async ({ page, request }) => {
  await page.goto('./');
  const a = page.locator('footer a[href="licenses/LICENSE-hyparquet.txt"]');
  await expect(a).toHaveCount(1);
  const r = await request.get(await a.evaluate((x) => (x as HTMLAnchorElement).href));
  expect(r.ok()).toBe(true);
  expect(await r.text()).toContain('The MIT License');
});

// #52: the fit, in the page, from the fixtures the model made (genomics on
// Intelligent-Tiering with a copy in Oregon), and its inputs put on the storage rail.
test('a bill fitted in the page: the inputs it was made from, the months replayed, and the inputs used', async ({ page, baseURL }) => {
  const off = watch(page, new URL(baseURL ?? '').origin);
  // Read in the bill's last month, which is still in progress, so the fit leaves it out.
  await page.clock.setFixedTime(new Date('2026-12-15T12:00:00Z'));
  await page.goto('./');
  await page.selectOption('#domain', 'climate');
  await page.selectOption('#fb-base', 'genomics');
  await load(page, [fixture('cur2-2025-00001.csv.gz'), fixture('cur2-2026-00001.csv.gz')]);
  await expect(page.locator('#fb-status')).toContainText('fitted in', { timeout: 60_000 });
  await expect(page.locator('#fb-fit-summary')).toContainText('Measured from the bill, Jan 2025 to Nov 2026 (23 months), mostly in Intelligent-Tiering');
  await expect(page.locator('#fb-notes')).toContainText('Left out as still in progress: 2026-12.');
  await expect(page.locator('#fb-fit-summary')).toContainText('It starts in the month the existing data arrived. A second copy is kept in another Region.');
  const cell = (label: string) => page.locator('#fb-fit tr', { hasText: label }).locator('td').nth(1);
  await expect(cell('Existing data migrated')).toHaveText('100 TB');
  await expect(cell('New data added per year')).toHaveText('40 TB');
  await expect(cell('derived and cheap to regenerate')).toHaveText('40%');
  await expect(cell('Typical file size')).toHaveText('1 GB');
  await expect(page.locator('#fb-nd')).toContainText('left at the Genomics');
  await expect(page.locator('#fb-replay tbody tr')).toHaveCount(23);
  await expect(page.locator('#fb-replay-summary')).toContainText('within 0.0% of it in every month');

  await page.click('#fb-use');
  await expect(page.locator('#domain')).toHaveValue('custom');
  await expect(page.locator('#backlog')).toHaveValue('100');
  await expect(page.locator('#tbYr')).toHaveValue('40');
  await expect(page.locator('#reread')).toHaveValue('10');
  await expect(page.locator('#ws')).toHaveValue('10');
  await expect(page.locator('#derived')).toHaveValue('40');
  await expect(page.locator('#replica')).toBeChecked();
  await expect(page.locator('#fb-use-note')).toContainText('on the storage rail, the rest from Genomics');
  // The fitted inputs reach the URL as rail values, as any edit does; nothing from the files does.
  const h = await held(page);
  for (const t of [h.html, h.url, h.storage]) expect(t).not.toContain('fixture-');
  expect(off).toEqual([]);
});

// #120: the fit's ranges in the bands, in the URL, after a reload, and as a "Bill N" row.
test('the fit’s ranges reach the bands, survive a reload, and go into the portfolio as Bill 1', async ({ page, baseURL }) => {
  const off = watch(page, new URL(baseURL ?? '').origin);
  await page.clock.setFixedTime(new Date('2026-12-15T12:00:00Z'));
  await page.goto('./');
  await page.selectOption('#fb-base', 'genomics');
  await load(page, [fixture('cur2-2025-00001.csv.gz'), fixture('cur2-2026-00001.csv.gz')]);
  await expect(page.locator('#fb-status')).toContainText('fitted in', { timeout: 60_000 });
  await page.click('#fb-use');
  await expect(page.locator('#fb-use-note')).toContainText('The bands use the fit’s ranges');
  const source = 'measured: 90% range of the fit to an S3 bill, Jan 2025 to Nov 2026 (23 months)';
  const fx = page.locator('[data-math="fx"]');
  const rangeRow = (label: string) => fx.locator('table.ranges tr', { hasText: label });
  const check = async () => {
    await expect(page.locator('#fixed')).toHaveAttribute('data-bands', 'ready', { timeout: 30_000 });
    if (!(await fx.evaluate((d) => (d as HTMLDetailsElement).open))) await fx.locator('summary').click();
    await expect(rangeRow('Existing data migrated')).toContainText(source);
    await expect(rangeRow('New data per year')).toContainText(source);
    // What the bill does not show keeps the preset's ranges.
    await expect(rangeRow('CargoShip compression')).not.toContainText('S3 bill');
  };
  await check();
  expect(page.url()).toContain('fit=');

  await page.click('#fb-save');
  await expect(page.locator('#pf-rows')).toContainText('Bill 1');
  await expect(page.locator('#fb-use-note')).toContainText('Added Bill 1 to the portfolio');

  // The URL carries both; a reload brings them back with no billing file loaded.
  await page.reload();
  await expect(page.locator('#fb-summary')).toHaveText('No billing file loaded.');
  await expect(page.locator('#pf-rows')).toContainText('Bill 1');
  await check();

  // An input moved off its fitted value takes the default rules; a preset clears the fit.
  await page.locator('#backlog').fill('300');
  await expect(rangeRow('Existing data migrated')).not.toContainText('S3 bill');
  await expect(rangeRow('New data per year')).toContainText(source);
  await page.selectOption('#domain', 'climate');
  await expect.poll(() => page.url()).not.toContain('fit=');

  const h = await held(page);
  for (const t of [h.html, h.url, h.storage]) expect(t).not.toContain('fixture-');
  expect(off).toEqual([]);
});
