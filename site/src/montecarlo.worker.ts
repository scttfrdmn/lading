// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** Web Worker that runs the Monte Carlo off the main thread: lab (#14), recompute (#16) and portfolio (#18) bands. */
import { labMonteCarlo, portfolioMonteCarlo, rcMonteCarlo } from '@lading/model';
import type { McRequest, McResponse } from './montecarlo.ts';

type WorkerScope = {
  addEventListener(type: 'message', listener: (e: MessageEvent<McRequest>) => void): void;
  postMessage(message: McResponse): void;
};
const scope = globalThis as unknown as WorkerScope;

scope.addEventListener('message', (e) => {
  const req = e.data;
  const t0 = performance.now();
  try {
    if (req.kind === 'lab') scope.postMessage({ id: req.id, kind: 'lab', result: labMonteCarlo(req.scenario, req.rates, req.opts), ms: performance.now() - t0 });
    else if (req.kind === 'rc') scope.postMessage({ id: req.id, kind: 'rc', result: rcMonteCarlo(req.scenario, req.resources, req.rates, req.opts), ms: performance.now() - t0 });
    else scope.postMessage({ id: req.id, kind: 'portfolio', result: portfolioMonteCarlo(req.portfolio, req.rates, req.opts), ms: performance.now() - t0 });
  } catch (err) {
    scope.postMessage({ id: req.id, error: err instanceof Error ? err.message : String(err) });
  }
});
