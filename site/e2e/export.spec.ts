// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * The export section and its reconciliation panel (#39, SPEC §6.2): for each shape, case
 * and scope, the page shows the estimate packages/calc builds from the same inputs; the
 * itemized causes add up from the explorer's figure to the calculator's; lines with no
 * calculator input are listed with their cost; and the estimate file it offers is the
 * one lading-calc takes, with the page's URL in its description and no 12-digit run.
 */
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { entrySheet, labEstimate, presetEstimate, type CalcEstimate, type EstimateFile } from '@lading/calc';
import { labParamsFromPage, s3Rates, simLab, type Preset, type PresetIndex, type RateFile } from '@lading/model';
import { money } from '../src/shell/format.ts';
import { ready } from './state.ts';

const ROOT = new URL('../../', import.meta.url);
const read = <T>(f: string): T => JSON.parse(readFileSync(new URL(f, ROOT), 'utf8')) as T;
const rates = read<RateFile>('rates/us-east-1.json');
const index = read<PresetIndex>('presets/index.json');
const preset = (id: string) => read<Preset>(`presets/${id}.json`);
const usd = (v: number) => (v < 0 ? '−' : '') + '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const cents = (s: string) => Number(s.replace(/[$,+]/g, '').replace('−', '-'));

/** The panel's figures and its reconciliation rows, as shown. */
const panel = (page: Page) =>
  page.evaluate(() => ({
    model: document.getElementById('ex-model')?.textContent ?? '',
    calc: document.getElementById('ex-calc')?.textContent ?? '',
    rows: [...document.querySelectorAll<HTMLTableRowElement>('#ex-recon tbody tr')].map((r) => ({ cause: r.dataset['cause'] ?? '', month: r.cells[1]?.textContent ?? '' })),
    groups: [...document.querySelectorAll<HTMLTableRowElement>('#ex-groups tbody tr')].map((r) => r.cells[0]?.textContent ?? ''),
    skipped: [...document.querySelectorAll<HTMLTableRowElement>('#ex-skipped tbody tr')].map((r) => r.dataset['line'] ?? ''),
  }));

async function open(page: Page, q: string) {
  await page.goto(`./?${q}`);
  await ready(page);
}

function expectShown(p: Awaited<ReturnType<typeof panel>>, e: CalcEstimate) {
  expect(p.model).toBe(usd(e.model.monthly));
  expect(p.calc).toBe(usd(e.expected.monthly));
  expect(p.rows.map((r) => r.cause)).toEqual(['model', ...e.differences.map((d) => d.id), 'calculator']);
  // Each cause as calculator minus explorer: shown to the cent, they add up to within a cent per line.
  const sum = p.rows.slice(1, -1).reduce((t, r) => t + cents(r.month), cents(p.model));
  expect(Math.abs(sum - cents(p.calc))).toBeLessThanOrEqual(0.01 * e.differences.length);
}

test('run rate, base: the estimate packages/calc builds from the preset, and its reconciliation', async ({ page }) => {
  await open(page, 'p=genomics&replica=1');
  const e = presetEstimate(preset('genomics'), index, 'it', 'run-rate', 'base', rates, { replica: true });
  const p = await panel(page);
  expectShown(p, e);
  // As calculator.aws showed it for this estimate on 2026-12-16 (#38).
  expect(p.calc).toBe('$1,707.20');
  expect(p.groups).toEqual(['The estimate’s top level']);
  await expect(page.locator('#ex-recon tr[data-cause="transfer"] td').nth(1)).toHaveText('+$61.44');
  await expect(page.locator('#exMonth')).toHaveAttribute('placeholder', String(e.month));
  await expect(page.locator('#ex-summary')).toContainText(`month ${e.month} of 120`);
});

test('by year: one group per year, and the 12-month figure is the whole period', async ({ page }) => {
  await open(page, 'p=general&exShape=by-year&exApproach=cs');
  const e = presetEstimate(preset('general'), index, 'cs', 'by-year', 'base', rates);
  const p = await panel(page);
  expectShown(p, e);
  expect(p.groups).toEqual(e.groups.map((g) => g.name));
  await expect(page.locator('#ex-summary')).toContainText('not a run rate');
  await expect(page.locator('#blk-ex-month')).toBeHidden();
});

test('conservative: the draw from the page’s own bands, with the band stated', async ({ page }) => {
  await open(page, 'p=genomics&exCase=conservative&exApproach=std');
  const e = presetEstimate(preset('genomics'), index, 'std', 'run-rate', 'conservative', rates);
  expectShown(await panel(page), e);
  await expect(page.locator('#ex-summary')).toContainText(/80% band of the total \$[\d,]+–\$[\d,]+/);
  await expect(page.locator('#ex-recon tr[data-cause="priceChange"]')).not.toHaveClass('nil');
});

test('the portfolio: one group per row, the pooled tiers itemized', async ({ page }) => {
  await open(page, 'exScope=portfolio&exApproach=std');
  const p = await panel(page);
  expect(p.groups.length).toBe(index.order.length);
  expect(p.groups.every((g) => / × \d+$/.test(g))).toBe(true);
  await expect(page.locator('#ex-recon tr[data-cause="tiers"]')).not.toHaveClass('nil');
  await expect(page.locator('#blk-ex-lab')).toBeHidden();
});

test('a discount and a month past the end: itemized, and the month is brought in', async ({ page }) => {
  await open(page, 'p=climate&edp=10&exMonth=200');
  await expect(page.locator('#ex-month-note')).toHaveText('The period is 120 months, so month 120 is entered.');
  const params = { ...labParamsFromPage(preset('climate').lab), edp: 0.1 };
  const e = labEstimate({ preset: 'climate', approach: 'it', shape: 'run-rate', case: 'base', params, priceChange: index.priceChangePerYear.base / 100, month: 120 }, rates);
  expectShown(await panel(page), e);
  await expect(page.locator('#ex-recon tr[data-cause="discount"]')).not.toHaveClass('nil');
});

test('re-warming the tier shares cannot hold is listed with its cost', async ({ page }) => {
  await open(page, 'p=genomics&backlog=0&ws=60&wsReads=12&exMonth=4');
  const p = await panel(page);
  expect(p.skipped).toEqual(['it.rewarm']);
  await expect(page.locator('#ex-skipped tbody td').nth(2)).toHaveText(/^\$[\d,]+\.\d\d$/);
});

test('the rail is in the URL, and the estimate file is the one lading-calc takes', async ({ page }) => {
  await open(page, 'p=genomics');
  await page.locator('label[for="exShape-by-year"]').click();
  await page.locator('#exApproach').selectOption('std');
  await expect(page).toHaveURL(/exShape=by-year/);
  await expect(page).toHaveURL(/exApproach=std/);
  const url = page.url();
  const shown = await panel(page);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#ex-download').click()]);
  expect(dl.suggestedFilename()).toBe('lading-estimate.json');
  const text = readFileSync(await dl.path(), 'utf8');
  expect(text).not.toMatch(/\d{12}/);
  const f = JSON.parse(text) as EstimateFile;
  expect(f).toMatchObject({ format: 'lading-estimate', version: 1, calc: { name: 'lading genomics std by-year base', shape: 'by-year', approach: 'std' } });
  expect(usd(f.calc.expected.monthly)).toBe(shown.calc);
  expect(f.calc.description.endsWith(url)).toBe(true);
  // The same state on a fresh page.
  await page.goto(url);
  await ready(page);
  expect(await panel(page)).toEqual(shown);
});

test('the manual entry sheet: every value lading-calc types, in form order, and it prints alone (#44)', async ({ page }) => {
  await open(page, 'p=genomics&replica=1');
  const e = presetEstimate(preset('genomics'), index, 'it', 'run-rate', 'base', rates, { replica: true });
  const s = entrySheet(e);
  await page.locator('#ex-sheet-d > summary').click();
  const tables = page.locator('#ex-sheet table.sheet-t');
  await expect(tables).toHaveCount(2);
  for (const [i, svc] of (s.groups[0]?.services ?? []).entries()) {
    const t = tables.nth(i);
    await expect(t.locator('caption')).toContainText(`Amazon S3 in ${svc.region}`);
    await expect(t.locator('caption')).toContainText(usd(svc.expected));
    const rows = await t.locator('tbody tr').evaluateAll((trs) => trs.map((tr) => [tr.querySelector('th')?.firstChild?.textContent ?? '', tr.querySelector('td.v')?.textContent ?? null]));
    const values = rows.filter((r) => r[1] !== null);
    expect(values).toEqual(svc.rows.map((r) => [r.label, r.value]));
  }
  await expect(page.locator('#ex-sheet')).toContainText(`as calculator.aws showed them on ${new Date(`${s.observed}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}`);
  await expect(page.locator('#ex-sheet')).toContainText('the form opens on US East (Ohio)');
  // Printed from its button, with the sheet closed: it opens, and only the sheet shows.
  await page.locator('#ex-sheet-d > summary').click();
  await expect(page.locator('#ex-sheet-d')).not.toHaveAttribute('open', '');
  await page.evaluate(() => {
    window.print = () => undefined;
  });
  await page.locator('#ex-print').click();
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('#ex-sheet table.sheet-t').first()).toBeVisible();
  for (const hidden of ['header.top', '#storage', '#ex-recon', 'footer', '#form-export', '#ex-sheet-d > summary']) await expect(page.locator(hidden)).toBeHidden();
});

test('the entry sheet by year has a group per year', async ({ page }) => {
  await open(page, 'p=general&exShape=by-year&exApproach=std');
  const e = presetEstimate(preset('general'), index, 'std', 'by-year', 'base', rates);
  await expect(page.locator('#ex-sheet .sheet-g h5')).toHaveText(e.groups.map((g) => `Group ${g.name}: should show ${usd(g.expected)} a month`));
  await expect(page.locator('#ex-sheet ol.steps')).toContainText('choose Create group');
});

test('the bill of lading: CSV by month and by year, and JSON, adding up to the bars (#45)', async ({ page }) => {
  await open(page, 'p=genomics&replica=1');
  const o = simLab({ ...labParamsFromPage(preset('genomics').lab), replica: true }, s3Rates(rates));
  const got = async (id: string) => {
    const [dl] = await Promise.all([page.waitForEvent('download'), page.locator(`#${id}`).click()]);
    return { name: dl.suggestedFilename(), text: readFileSync(await dl.path(), 'utf8') };
  };
  const json = await got('bill-json');
  expect(json.name).toMatch(/^lading-bill-genomics-\d{4}-\d{2}-\d{2}\.json$/);
  const j = JSON.parse(json.text) as { totals: Record<string, number>; rows: { approach: string; cost: number }[]; page: string };
  for (const a of ['naive', 'std', 'it', 'cs'] as const) {
    expect(Math.abs((j.totals[a] ?? NaN) - o[a].total), a).toBeLessThan(1e-6 * j.rows.length);
    await expect(page.locator(`#lab-bars [data-approach="${a}"] .amt`)).toHaveText(money(o[a].total));
  }
  expect(j.page).toBe(page.url());
  const month = await got('bill-csv');
  expect(month.name).toMatch(/^lading-bill-genomics-\d{4}-\d{2}-\d{2}\.csv$/);
  expect(month.text).toContain('\r\nmonth,year,approach,line,unit,quantity,rate,price_index,discount,cost,service_code,usage_type,operation\r\n');
  const year = await got('bill-year');
  expect(year.name).toMatch(/-by-year\.csv$/);
  expect(year.text).toContain('\r\nyear,approach,line,unit,quantity,cost\r\n');
  for (const f of [json.text, month.text, year.text]) expect(f).not.toMatch(/\d{12}/);
});
