// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** Main-thread client for the Monte Carlo worker: one request in, one result out, matched by id. */
import type { LabScenario, McOptions, McResult, S3Rates } from '@lading/model';

export type McRequest = { id: number; scenario: LabScenario; rates: S3Rates; opts: McOptions };
export type McResponse = { id: number; result: McResult; ms: number } | { id: number; error: string };
/** The bands, and how long the worker spent computing them. */
export type McRun = { result: McResult; ms: number };

export class MonteCarloWorker {
  private readonly worker = new Worker(new URL('./montecarlo.worker.ts', import.meta.url), { type: 'module' });
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (r: McRun) => void; reject: (e: Error) => void }>();

  constructor() {
    this.worker.addEventListener('message', (e: MessageEvent<McResponse>) => {
      const p = this.pending.get(e.data.id);
      if (!p) return;
      this.pending.delete(e.data.id);
      if ('error' in e.data) p.reject(new Error(e.data.error));
      else p.resolve({ result: e.data.result, ms: e.data.ms });
    });
    this.worker.addEventListener('error', (e) => {
      for (const p of this.pending.values()) p.reject(new Error(e.message));
      this.pending.clear();
    });
  }

  /** Requests run in the order sent. */
  run(scenario: LabScenario, rates: S3Rates, opts: McOptions): Promise<McRun> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, scenario, rates, opts } satisfies McRequest);
    });
  }

  terminate(): void {
    this.worker.terminate();
    for (const p of this.pending.values()) p.reject(new Error('worker terminated'));
    this.pending.clear();
  }
}
