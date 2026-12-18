// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * "Open in AWS Pricing Calculator" beside the summary sentence (#40, SPEC §6.2): a preset
 * as it opens links the pre-built estimates in site/calc-links.json, one per approach,
 * and any change to what the calculator would be given replaces them with a pointer to
 * the export.
 */
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import type { CalcLinks } from '@lading/calc';
import type { PresetIndex } from '@lading/model';
import { ready } from './state.ts';

const ROOT = new URL('../../', import.meta.url);
const read = <T>(f: string): T => JSON.parse(readFileSync(new URL(f, ROOT), 'utf8')) as T;
const links = read<CalcLinks>('site/calc-links.json');
const index = read<PresetIndex>('presets/index.json');

for (const id of index.order) {
  test(`${id} as it opens links its pre-built calculator estimates`, async ({ page }) => {
    await page.goto(id === index.order[0] ? './' : `./?p=${id}`);
    await ready(page);
    const want = links.links.filter((l) => l.preset === id);
    const line = page.locator('#lab-calc');
    const shown = await line.locator('a[data-approach]').evaluateAll((as) => as.map((a) => ({ approach: (a as HTMLAnchorElement).dataset['approach'], href: (a as HTMLAnchorElement).href, target: (a as HTMLAnchorElement).target })));
    expect(shown).toEqual(want.map((l) => ({ approach: l.approach, href: l.url, target: '_blank' })));
    if (want.length) await expect(line).toContainText('Open in AWS Pricing Calculator');
    else await expect(line).toContainText('No pre-built AWS Pricing Calculator estimate matches these inputs');
  });
}

test('a change to the inputs replaces the links with the export', async ({ page }) => {
  const id = links.links[0]?.preset;
  test.skip(!id, 'no links made yet');
  await page.goto(id === index.order[0] ? './' : `./?p=${id}`);
  await ready(page);
  await expect(page.locator('#lab-calc a[data-approach]').first()).toBeVisible();
  await page.evaluate(() => {
    const r = document.getElementById('replica') as HTMLInputElement;
    r.checked = true;
    r.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await ready(page);
  await expect(page.locator('#lab-calc a[data-approach]')).toHaveCount(0);
  await expect(page.locator('#lab-calc')).toContainText('No pre-built AWS Pricing Calculator estimate matches these inputs');
  await expect(page.locator('#lab-calc a[href="#export"]')).toHaveCount(1);
});
