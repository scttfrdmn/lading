// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** Web Worker that runs a lab's Monte Carlo off the main thread (SPEC §4.5, #14). */
import { labMonteCarlo } from '@lading/model';
import type { McRequest, McResponse } from './montecarlo.ts';

type WorkerScope = {
  addEventListener(type: 'message', listener: (e: MessageEvent<McRequest>) => void): void;
  postMessage(message: McResponse): void;
};
const scope = globalThis as unknown as WorkerScope;

scope.addEventListener('message', (e) => {
  const { id, scenario, rates, opts } = e.data;
  const t0 = performance.now();
  try {
    const result = labMonteCarlo(scenario, rates, opts);
    scope.postMessage({ id, result, ms: performance.now() - t0 });
  } catch (err) {
    scope.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
});
