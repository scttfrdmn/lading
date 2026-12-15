// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
import { MODEL_ID, type LabScenario, type McOptions, type S3Rates } from '@lading/model';
import { MonteCarloWorker, type McRun } from './montecarlo.ts';

// Placeholder: proves the site bundles the model package. The page itself lands in 0.5.0.
document.documentElement.dataset['model'] = MODEL_ID;

// Hook for the e2e checks and the worker benchmark (#14, #20); the page uses the same worker.
let mc: MonteCarloWorker | undefined;
declare global {
  interface Window {
    __lading: { monteCarlo(scenario: LabScenario, rates: S3Rates, opts: McOptions): Promise<McRun> };
  }
}
window.__lading = { monteCarlo: (scenario, rates, opts) => (mc ??= new MonteCarloWorker()).run(scenario, rates, opts) };
