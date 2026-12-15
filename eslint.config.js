// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
  {
    // reference/ holds the v3 artifact unchanged; it is a test oracle, not source.
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      'reference/**',
      'coverage/**',
      'playwright-report/**',
      'test-results/**',
    ],
  },
  js.configs.recommended,
  tseslint.configs.strict,
  {
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
  },
);
