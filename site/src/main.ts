// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
import { DEFAULT_DRAWS, MODEL_ID } from '@lading/model';
import './fonts.ts';
import { MonteCarloPool } from './montecarlo.ts';
import { mountStorage } from './storage/page.ts';

// The model this page shows; the shell is model-agnostic (CLAUDE.md rule 9).
document.documentElement.dataset['model'] = MODEL_ID;
const app = document.getElementById('app');
if (!app) throw new Error('index.html has no #app');
mountStorage(app);

// Hook for the e2e checks and the worker benchmark (#14, #16, #18, #20); the page uses the same pool.
let pool: MonteCarloPool | undefined;
const workers = () => (pool ??= new MonteCarloPool());
const hook = {
  monteCarlo: (scenario: Parameters<MonteCarloPool['lab']>[0], rates: Parameters<MonteCarloPool['lab']>[1], opts: Parameters<MonteCarloPool['lab']>[2]) =>
    workers().lab(scenario, rates, opts, opts.draws ?? DEFAULT_DRAWS),
  recomputeBands: (...a: Parameters<MonteCarloPool['recompute']>) => workers().recompute(...a),
  portfolio: (portfolio: Parameters<MonteCarloPool['portfolio']>[0], rates: Parameters<MonteCarloPool['portfolio']>[1], opts: Parameters<MonteCarloPool['portfolio']>[2]) =>
    workers().portfolio(portfolio, rates, opts, opts.draws ?? DEFAULT_DRAWS),
  poolSize: () => workers().size,
};
declare global {
  interface Window {
    __lading: typeof hook;
  }
}
window.__lading = hook;
