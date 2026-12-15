// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
import { expect, test } from '@playwright/test';

// SPEC §8 "Static": the built site makes no network requests outside its own origin.
test('no request leaves the origin', async ({ page, baseURL }) => {
  const origin = new URL(baseURL ?? '').origin;
  const offOrigin: string[] = [];
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.protocol.startsWith('http') && url.origin !== origin) offOrigin.push(req.url());
  });
  await page.goto('./', { waitUntil: 'networkidle' });
  expect(offOrigin).toEqual([]);
});
