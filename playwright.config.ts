// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
import { defineConfig, devices } from '@playwright/test';

const PORT = 4173;

export default defineConfig({
  testDir: 'site/e2e',
  forbidOnly: !!process.env.CI,
  // One test at a time: the worker benchmark (#20) times the CPU, and the Monte Carlo specs use every core.
  workers: 1,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: `http://localhost:${PORT}/lading/`,
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `npm run build && npm run preview -w site -- --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/lading/`,
    reuseExistingServer: !process.env.CI,
  },
});
