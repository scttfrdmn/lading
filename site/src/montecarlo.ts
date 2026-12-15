// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** Main-thread client for the Monte Carlo worker: one request in, one result out, matched by id. */
import type { LabScenario, McOptions, McResult, Portfolio, PortfolioBands, RcBands, RcScenario, Resource, S3Rates } from '@lading/model';

export type McRequest =
  | { id: number; kind: 'lab'; scenario: LabScenario; rates: S3Rates; opts: McOptions }
  | { id: number; kind: 'rc'; scenario: RcScenario; resources: Resource[]; rates: S3Rates; opts: McOptions }
  | { id: number; kind: 'portfolio'; portfolio: Portfolio; rates: S3Rates; opts: McOptions };
export type McResponse =
  | { id: number; kind: 'lab'; result: McResult; ms: number }
  | { id: number; kind: 'rc'; result: RcBands; ms: number }
  | { id: number; kind: 'portfolio'; result: PortfolioBands; ms: number }
  | { id: number; error: string };
/** The bands, and how long the worker spent computing them. */
export type Timed<T> = { result: T; ms: number };

type Result = McResult | RcBands | PortfolioBands;
type Pending = { resolve: (r: Timed<Result>) => void; reject: (e: Error) => void };
type Body = McRequest extends infer R ? (R extends McRequest ? Omit<R, 'id'> : never) : never;

export class MonteCarloWorker {
  private readonly worker = new Worker(new URL('./montecarlo.worker.ts', import.meta.url), { type: 'module' });
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();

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

  private send(body: Body): Promise<Timed<Result>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ ...body, id } as McRequest);
    });
  }

  /** Lab bands. Requests run in the order sent. */
  lab(scenario: LabScenario, rates: S3Rates, opts: McOptions): Promise<Timed<McResult>> {
    return this.send({ kind: 'lab', scenario, rates, opts }) as Promise<Timed<McResult>>;
  }

  /** Keep-or-recompute bands. */
  recompute(scenario: RcScenario, resources: Resource[], rates: S3Rates, opts: McOptions): Promise<Timed<RcBands>> {
    return this.send({ kind: 'rc', scenario, resources, rates, opts }) as Promise<Timed<RcBands>>;
  }

  /** Portfolio bands across domains (#18). */
  portfolio(portfolio: Portfolio, rates: S3Rates, opts: McOptions): Promise<Timed<PortfolioBands>> {
    return this.send({ kind: 'portfolio', portfolio, rates, opts }) as Promise<Timed<PortfolioBands>>;
  }

  terminate(): void {
    this.worker.terminate();
    for (const p of this.pending.values()) p.reject(new Error('worker terminated'));
    this.pending.clear();
  }
}
