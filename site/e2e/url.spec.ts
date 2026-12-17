// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * SPEC §8 "Shareable": full state, including open rail groups, portfolio rows and seed,
 * round-trips through the URL. Each run sets a random state from a fixed seed, reloads
 * from the URL alone, and compares every control, every open group and every result.
 */
import { expect, test } from '@playwright/test';
import { randomise, ready, snapshot } from './state.ts';

for (const seed of [11, 2026, 90210]) {
  test(`a random state round-trips through the URL (seed ${seed})`, async ({ page }) => {
    // Two pages, four full band runs: on a loaded runner that nears 30 s (#109).
    test.slow();
    await page.goto('./');
    await ready(page);
    await randomise(page, seed);
    await ready(page);
    await expect.poll(() => page.evaluate(() => location.search.length)).toBeGreaterThan(1);
    // Let the URL catch up with the last change (it is written once per frame).
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const before = await snapshot(page);
    const url = page.url();
    expect(url).not.toMatch(/\b\d{12}\b/);

    const fresh = await page.context().newPage();
    await fresh.goto(url);
    await ready(fresh);
    const after = await snapshot(fresh);
    expect(after.controls).toEqual(before.controls);
    expect(after.open).toEqual(before.open);
    expect(after.results).toEqual(before.results);
    expect(fresh.url()).toBe(url);
  });
}

test('a plain visit writes nothing to the URL, and malformed parameters fall back to defaults', async ({ page }) => {
  await page.goto('./');
  await ready(page);
  expect(new URL(page.url()).search).toBe('');
  const plain = await snapshot(page);
  await page.goto('./?tbYr=abc&objKB=7&p=nope&rows=zzz:3,general:-1&sv=%%%&open=bogus&tv=x&fxSeed=-5');
  await ready(page);
  const odd = await snapshot(page);
  expect(odd.controls).toEqual(plain.controls);
  expect(odd.results).toEqual(plain.results);
  expect(odd.open).toEqual([]);
});
