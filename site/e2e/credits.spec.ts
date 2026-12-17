// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Credits and disclosures (#101), as the predecessor page carries them: the header's
 * independent-project line links the footer's disclaimer; the footer names the trademarks,
 * the copyright and license with its "as is" terms, and credits IBM Plex with its license,
 * served from this site; the head names the author.
 */
import { expect, test } from '@playwright/test';

test('the header links the disclaimer, and the footer carries it', async ({ page }) => {
  await page.goto('./');
  const link = page.locator('header.top a[href="#disclaimer"]');
  await expect(link).toHaveText('disclaimer');
  await expect(page.locator('header.top')).toContainText('This is an independent project, not affiliated with AWS');
  const d = page.locator('footer #disclaimer');
  await expect(d).toContainText('not affiliated with, endorsed by or sponsored by Amazon Web Services, Inc. or its affiliates');
  await expect(d).toContainText('are trademarks of Amazon.com, Inc. or its affiliates');
  await expect(d).toContainText('AWS has not reviewed them');
  await link.click();
  await expect(page).toHaveURL(/#disclaimer$/);
  await expect(d).toBeInViewport();
});

test('copyright, license and the "as is" terms', async ({ page }) => {
  await page.goto('./');
  const f = page.locator('footer');
  await expect(f).toContainText('Copyright 2026 Scott Friedman.');
  await expect(f.locator('a', { hasText: 'Apache License, Version 2.0' })).toHaveAttribute('href', 'https://github.com/scttfrdmn/lading/blob/main/LICENSE');
  await expect(f).toContainText('Provided “as is”, without warranties or conditions of any kind');
  await expect(f).toContainText('See sections 7 and 8 of the License.');
  await expect(f).toContainText('An estimate for discussion, not a quote.');
  // The model's origin.
  await expect(f.locator('a', { hasText: 'Lab Storage Cost Model' })).toHaveAttribute('href', 'https://scttfrdmn.github.io/lab-storage-cost-model/');
});

test('IBM Plex is credited, and its licenses are served from this site', async ({ page, request }) => {
  await page.goto('./');
  await expect(page.locator('footer')).toContainText('under the SIL Open Font License 1.1');
  const hrefs = await page.locator('footer a[href^="fonts/LICENSE-"]').evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href));
  expect(hrefs).toHaveLength(3);
  for (const h of hrefs) {
    expect(new URL(h).origin).toBe(new URL(page.url()).origin);
    const r = await request.get(h);
    expect(r.ok(), h).toBe(true);
    expect(await r.text()).toContain('SIL Open Font License, Version 1.1');
  }
});

test('the head names the author and describes the page', async ({ page }) => {
  await page.goto('./');
  await expect(page.locator('meta[name="author"]')).toHaveAttribute('content', 'Scott Friedman');
  await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /not affiliated with AWS/);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://scttfrdmn.github.io/lading/');
});
