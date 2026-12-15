// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
import { expect, test } from '@playwright/test';

test('placeholder page renders and bundles the model package', async ({ page }) => {
  await page.goto('./');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('lading');
  await expect(page.locator('html')).toHaveAttribute('data-model', 'storage');
});
