// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * SPEC §8 "Accessible": light and dark themes as in the reference, and labelled charts.
 * The page follows the system's colour scheme, as the reference does; each theme's
 * colours are the reference's own, read from its stylesheet; text meets WCAG AA contrast
 * on the page and panel colours; and every chart carries an accessible label.
 */
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { ready } from './state.ts';

/** #fff and #ffffff are the same colour. */
const long = (h: string) => (h = h.toLowerCase()).length === 4 ? '#' + [...h.slice(1)].map((c) => c + c).join('') : h;
const reference = readFileSync(new URL('../../reference/lab-storage-cost-model.html', import.meta.url), 'utf8');
/** The colour custom properties of the first CSS block whose selector matches and that sets the page colours. */
function colours(selector: RegExp): Record<string, string> {
  const m = [...reference.matchAll(new RegExp(selector.source + String.raw`\s*\{([^}]*)\}`, 'g'))].find((x) => (x[1] as string).includes('--bg:'));
  if (!m) throw new Error(`no ${selector} block with the page colours in the reference`);
  return Object.fromEntries([...(m[1] as string).matchAll(/(--[\w-]+)\s*:\s*(#[0-9a-f]{3,8})/gi)].map((x) => [x[1] as string, long(x[2] as string)]));
}
const THEMES = {
  light: colours(/:root/),
  dark: colours(/:root\[data-theme="dark"\]/),
};

const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
};

for (const scheme of ['light', 'dark'] as const) {
  test(`${scheme}: the reference's colours, readable text, and the bars drawn in them`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto('./');
    await ready(page);
    const want = THEMES[scheme];
    expect(Object.keys(want).length).toBeGreaterThan(15);
    const got = await page.evaluate((names) => {
      const s = getComputedStyle(document.documentElement);
      return Object.fromEntries(names.map((n) => [n, s.getPropertyValue(n).trim()]));
    }, Object.keys(want));
    expect(Object.fromEntries(Object.entries(got).map(([k, v]) => [k, long(v)]))).toEqual(want);

    // Body text, secondary and muted text, and links, on the page and on panels: AA, 4.5 : 1.
    for (const fg of ['--ink', '--ink2', '--muted', '--accent'])
      for (const bg of ['--bg', '--panel']) expect(contrast(want[fg] as string, want[bg] as string), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);

    // The page wears the theme: its background, and a bar in its series colour.
    const hexToRgb = (h: string) => `rgb(${[1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)).join(', ')})`;
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(hexToRgb(want['--bg'] as string));
    const fill = page.locator('#lab-bars [data-approach="it"] .fill > i, #lab-bars [data-approach="it"] .fill').first();
    expect(await fill.evaluate((e) => getComputedStyle(e).backgroundColor)).toBe(hexToRgb(want['--s2'] as string));
  });
}

test('every chart carries an accessible label, and each of its rows one too', async ({ page }) => {
  await page.goto('./');
  await ready(page);
  const charts = await page.locator('#app svg').evaluateAll((svgs) =>
    svgs.map((s) => ({ role: s.getAttribute('role'), label: s.getAttribute('aria-label') ?? '', where: s.parentElement?.id ?? '' })),
  );
  expect(charts.length).toBeGreaterThanOrEqual(5);
  for (const c of charts) {
    expect(['img', 'group'], c.where).toContain(c.role);
    expect(c.label.length, c.where).toBeGreaterThan(10);
  }
  for (const r of await page.locator('#app svg[role="group"] .row').evaluateAll((rows) => rows.map((x) => x.getAttribute('aria-label') ?? ''))) expect(r).toMatch(/\$/);
});
