// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
import { expect, test } from '@playwright/test';

// #34: IBM Plex is served from the site's own origin, and every face the page asks for loads.
test('IBM Plex loads from the site itself', async ({ page, baseURL }) => {
  const origin = new URL(baseURL ?? '').origin;
  const fonts: string[] = [];
  page.on('request', (req) => {
    if (req.resourceType() === 'font') fonts.push(req.url());
  });
  await page.goto('./', { waitUntil: 'networkidle' });
  const faces = await page.evaluate(async () => {
    const want: [string, number[]][] = [
      ['IBM Plex Sans', [400, 500, 600]],
      ['IBM Plex Mono', [400, 500]],
      ['IBM Plex Sans Condensed', [600]],
    ];
    const out: Record<string, boolean> = {};
    for (const [family, weights] of want)
      for (const w of weights) {
        const spec = `${w} 16px "${family}"`;
        await document.fonts.load(spec);
        out[`${family} ${w}`] = document.fonts.check(spec);
      }
    return out;
  });
  expect(Object.values(faces).every(Boolean), JSON.stringify(faces)).toBe(true);
  expect(fonts.length).toBeGreaterThan(0);
  for (const f of fonts) expect(new URL(f).origin).toBe(origin);
  const licence = await page.request.get('fonts/LICENSE-ibm-plex-sans.txt');
  expect(licence.ok()).toBe(true);
  expect(await licence.text()).toContain('SIL Open Font License, Version 1.1');
});
