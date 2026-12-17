// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
import { expect, test, type Page } from '@playwright/test';
import { readdirSync, readFileSync } from 'node:fs';
import { randomise, ready } from './state.ts';

// SPEC §8 "Static": the built site makes no network requests outside its own origin.
const watch = (page: Page, origin: string) => {
  const off: string[] = [];
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.protocol.startsWith('http') && url.origin !== origin) off.push(req.url());
  });
  page.on('websocket', (ws) => off.push(ws.url()));
  return off;
};

test('no request leaves the origin', async ({ page, baseURL }) => {
  const off = watch(page, new URL(baseURL ?? '').origin);
  await page.goto('./', { waitUntil: 'networkidle' });
  expect(off).toEqual([]);
});

test('nor through a whole session: every preset, every toggle, every chart, the settings file and the rate sheet', async ({ page, baseURL }) => {
  const off = watch(page, new URL(baseURL ?? '').origin);
  const workers: string[] = [];
  page.on('worker', (w) => workers.push(w.url()));
  await page.goto('./');
  await ready(page);
  for (const id of await page.locator('#domain option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value).filter((v) => v !== 'custom'))) {
    await page.selectOption('#domain', id);
    await ready(page);
  }
  await randomise(page, 7);
  await ready(page);
  await page.evaluate(() => document.querySelectorAll('details').forEach((d) => (d.open = true)));
  for (const id of ['lab-chart', 'fx-chart', 'rc-chart']) {
    const c = page.locator(`#${id}`);
    await c.scrollIntoViewIfNeeded();
    await c.hover({ position: { x: 200, y: 60 } });
  }
  await page.locator('#fx-tornado .row').first().focus();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#settings-save').click()]);
  await page.locator('#settings-file').setInputFiles(await dl.path());
  await expect(page.locator('#settings-note')).toContainText('Loaded the settings');
  await page.locator('#tools').scrollIntoViewIfNeeded();
  await page.waitForLoadState('networkidle');
  expect(off).toEqual([]);
  // The bands come from Web Workers, served by the site itself.
  expect(workers.length).toBeGreaterThan(0);
  for (const w of workers) expect(new URL(w).origin).toBe(new URL(baseURL ?? '').origin);
});

test('the built files load nothing from elsewhere', () => {
  const dist = new URL('../dist/', import.meta.url);
  const files = ['index.html', ...readdirSync(new URL('assets/', dist)).map((f) => `assets/${f}`)].filter((f) => /\.(html|css|js)$/.test(f));
  expect(files.length).toBeGreaterThan(2);
  for (const f of files) {
    // A canonical link names the page's own address and is never fetched (#101).
    const text = readFileSync(new URL(f, dist), 'utf8').replace(/<link rel="canonical" href="https:\/\/scttfrdmn\.github\.io\/lading\/" \/?>/, '');
    // Links in the content are navigation; nothing may be loaded, imported or fetched from another origin.
    expect(text, f).not.toMatch(/<(?:script|link|img|iframe)[^>]+(?:src|href)=["']?(?:https?:)?\/\//i);
    expect(text, f).not.toMatch(/@import\s+(?:url\()?["']?(?:https?:)?\/\//i);
    expect(text, f).not.toMatch(/url\(\s*["']?(?:https?:)?\/\//i);
    expect(text, f).not.toMatch(/\b(?:fetch|importScripts|sendBeacon)\(\s*["'`]https?:/);
  }
});
