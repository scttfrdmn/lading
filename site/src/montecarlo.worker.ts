// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Web Worker that runs the Monte Carlo off the main thread: lab (#14), recompute (#16)
 * and portfolio (#18) bands, and blocks of lab or portfolio iterations for a worker pool (#20).
 */
import { labDraws, labMonteCarlo, portfolioDraws, portfolioMonteCarlo, rcMonteCarlo } from '@lading/model';
import type { McRequest, McResponse } from './montecarlo.ts';

type WorkerScope = {
  addEventListener(type: 'message', listener: (e: MessageEvent<McRequest>) => void): void;
  postMessage(message: McResponse, transfer?: Transferable[]): void;
};
const scope = globalThis as unknown as WorkerScope;

scope.addEventListener('message', (e) => {
  const req = e.data;
  const t0 = performance.now();
  const ms = () => performance.now() - t0;
  try {
    switch (req.kind) {
      case 'lab':
        scope.postMessage({ id: req.id, kind: 'lab', result: labMonteCarlo(req.scenario, req.rates, req.opts), ms: ms() });
        break;
      case 'rc':
        scope.postMessage({ id: req.id, kind: 'rc', result: rcMonteCarlo(req.scenario, req.resources, req.rates, req.opts), ms: ms() });
        break;
      case 'portfolio':
        scope.postMessage({ id: req.id, kind: 'portfolio', result: portfolioMonteCarlo(req.portfolio, req.rates, req.opts), ms: ms() });
        break;
      case 'lab-draws': {
        const result = labDraws(req.scenario, req.rates, req.opts, req.from, req.to);
        scope.postMessage({ id: req.id, kind: 'lab-draws', result, ms: ms() }, [result.data.buffer]);
        break;
      }
      case 'portfolio-draws': {
        const result = portfolioDraws(req.portfolio, req.rates, req.opts, req.from, req.to);
        scope.postMessage({ id: req.id, kind: 'portfolio-draws', result, ms: ms() }, [result.data.buffer]);
        break;
      }
    }
  } catch (err) {
    scope.postMessage({ id: req.id, error: err instanceof Error ? err.message : String(err) });
  }
});
