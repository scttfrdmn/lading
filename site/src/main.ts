// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
import { MODEL_ID } from '@lading/model';
import { MonteCarloWorker } from './montecarlo.ts';

// Placeholder: proves the site bundles the model package. The page itself lands in 0.5.0.
document.documentElement.dataset['model'] = MODEL_ID;

// Hook for the e2e checks and the worker benchmark (#14, #16, #18, #20); the page uses the same worker.
let mc: MonteCarloWorker | undefined;
const worker = () => (mc ??= new MonteCarloWorker());
const hook = {
  monteCarlo: (...a: Parameters<MonteCarloWorker['lab']>) => worker().lab(...a),
  recomputeBands: (...a: Parameters<MonteCarloWorker['recompute']>) => worker().recompute(...a),
  portfolio: (...a: Parameters<MonteCarloWorker['portfolio']>) => worker().portfolio(...a),
};
declare global {
  interface Window {
    __lading: typeof hook;
  }
}
window.__lading = hook;
