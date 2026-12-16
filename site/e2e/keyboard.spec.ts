// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * SPEC §8 "Accessible": keyboard-operable controls. Tab reaches every control on the page
 * in order, each shows where focus is, and each kind of control works from the keyboard
 * alone: sliders, checkboxes, segmented choices, groups, buttons, links and chart rows.
 */
import { expect, test, type Page } from '@playwright/test';
import { ready } from './state.ts';

const amt = (page: Page, a: string) => page.locator(`#lab-bars [data-approach="${a}"] .amt`).innerText();

test('Tab reaches every control, and each shows focus', async ({ page }) => {
  await page.goto('./');
  await ready(page);
  // Open every group, so every input is on the page to reach.
  await page.evaluate(() => document.querySelectorAll('details').forEach((d) => (d.open = true)));
  const expected = await page.evaluate(() => {
    const visible = (e: Element) => (e as HTMLElement).getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
    const all = [...document.querySelectorAll<HTMLElement>('a[href], button, input, select, summary, [tabindex="0"]')].filter((e) => {
      if (e instanceof HTMLInputElement && (e.hidden || e.type === 'hidden')) return false;
      // One radio per group is in the tab order: the checked one; arrows move within it.
      if (e instanceof HTMLInputElement && e.type === 'radio' && !e.checked) return false;
      return visible(e) || (e instanceof HTMLInputElement && e.type === 'radio');
    });
    all.forEach((e, i) => (e.dataset['kb'] = String(i)));
    return all.length;
  });
  expect(expected).toBeGreaterThan(80);
  const seen = new Set<string>();
  const noOutline: string[] = [];
  for (let i = 0; i < expected * 2 + 20 && seen.size < expected; i++) {
    await page.keyboard.press('Tab');
    const f = await page.evaluate(() => {
      const e = document.activeElement as HTMLElement | null;
      if (!e || e === document.body) return null;
      // A segmented choice draws focus on its label; everything else on itself.
      const shown = e instanceof HTMLInputElement && e.type === 'radio' ? (e.nextElementSibling as HTMLElement | null) : e;
      const s = shown ? getComputedStyle(shown) : null;
      const ring = s ? s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0 : false;
      const hit = e.querySelector('.hit');
      const svgRing = hit ? getComputedStyle(hit).stroke !== 'none' : false;
      return { kb: e.dataset['kb'] ?? null, id: e.id || e.getAttribute('aria-label') || e.tagName, ring: ring || svgRing };
    });
    if (!f || f.kb === null) continue;
    seen.add(f.kb);
    if (!f.ring) noOutline.push(f.id);
  }
  const missed = await page.evaluate((seen) => [...document.querySelectorAll<HTMLElement>('[data-kb]')].filter((e) => !seen.includes(e.dataset['kb'] ?? '')).map((e) => e.id || e.getAttribute('aria-label') || e.outerHTML.slice(0, 80)), [...seen]);
  expect(missed).toEqual([]);
  expect(noOutline).toEqual([]);
});

test('sliders, checkboxes and segmented choices work from the keyboard', async ({ page }) => {
  await page.goto('./?p=genomics');
  await ready(page);
  const slider = page.locator('#tbYr');
  const v0 = Number(await slider.inputValue()),
    it0 = await amt(page, 'it');
  await slider.focus();
  await page.keyboard.press('ArrowRight');
  expect(Number(await slider.inputValue())).toBeGreaterThan(v0);
  await expect.poll(() => amt(page, 'it')).not.toBe(it0);
  await page.keyboard.press('ArrowLeft');
  expect(Number(await slider.inputValue())).toBe(v0);
  await expect.poll(() => amt(page, 'it')).toBe(it0);

  // The second copy is a checkbox in a closed group: open the group with Enter, then Space.
  const box = page.locator('#replica');
  await box.locator('xpath=ancestor::details[1]/summary').focus();
  await page.keyboard.press('Enter');
  await expect(box).toBeVisible();
  await box.focus();
  await page.keyboard.press('Space');
  await expect(box).toBeChecked();
  await expect.poll(() => amt(page, 'it')).not.toBe(it0);

  // Comparison: arrows move between the campus rate and the on-prem build-up.
  const cmp = page.locator('#cmp-rate');
  const group = cmp.locator('xpath=ancestor::details[1]/summary');
  await group.focus();
  await page.keyboard.press('Enter');
  await cmp.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#cmp-build')).toBeChecked();
  await expect(page.locator('#blk-cmp-build')).toBeVisible();
});

test('groups, buttons, links and chart rows work from the keyboard', async ({ page }) => {
  await page.goto('./');
  await ready(page);
  // A closed rail group opens and closes with Enter.
  const id = await page.locator('details[data-group]:not([open])').first().getAttribute('data-group');
  const group = page.locator(`details[data-group="${id}"]`);
  await group.locator('summary').focus();
  await page.keyboard.press('Enter');
  await expect(group).toHaveJSProperty('open', true);
  await page.keyboard.press('Enter');
  await expect(group).toHaveJSProperty('open', false);

  // Portfolio buttons: add a domain, then remove it.
  const rows = page.locator('#pf-rows .pf-row');
  const n = await rows.count();
  await page.locator('#pf-add').focus();
  await page.keyboard.press('Enter');
  await expect(rows).toHaveCount(n + 1);
  await page.locator(`#pf-rows [data-rm="${n}"]`).focus();
  await page.keyboard.press('Space');
  await expect(rows).toHaveCount(n);

  // The settings file downloads from the keyboard.
  await page.locator('#settings-save').focus();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]);
  expect(dl.suggestedFilename()).toMatch(/^lading-settings-/);

  // A jump link moves to its section.
  await page.locator('nav.jump a[href="#recompute"]').focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#recompute$/);

  // Chart rows take focus and show their tooltip.
  const row = page.locator('#fx-tornado .row').first();
  await row.focus();
  await expect(page.locator('#fx-tornado .tip')).toBeVisible();
});
