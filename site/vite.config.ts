// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
import { defineConfig } from 'vite';

// Served from https://scttfrdmn.github.io/lading/ on GitHub Pages.
export default defineConfig({
  base: '/lading/',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
  // The Monte Carlo runs in a module worker (#14).
  worker: { format: 'es' },
});
