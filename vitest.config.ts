// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'site/src/**/*.test.ts', 'tools/**/*.test.ts'],
  },
});
