// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** Main-thread clients for the Monte Carlo worker, and a pool that splits a portfolio across workers. */
import { portfolioBands, type LabScenario, type McOptions, type McResult, type Portfolio, type PortfolioBands, type PortfolioDraws, type RcBands, type RcScenario, type Resource, type S3Rates } from '@lading/model';

export type McRequest =
  | { id: number; kind: 'lab'; scenario: LabScenario; rates: S3Rates; opts: McOptions }
  | { id: number; kind: 'rc'; scenario: RcScenario; resources: Resource[]; rates: S3Rates; opts: McOptions }
  | { id: number; kind: 'portfolio'; portfolio: Portfolio; rates: S3Rates; opts: McOptions }
  | { id: number; kind: 'portfolio-draws'; portfolio: Portfolio; rates: S3Rates; opts: McOptions; from: number; to: number };
export type McResponse =
  | { id: number; kind: 'lab'; result: McResult; ms: number }
  | { id: number; kind: 'rc'; result: RcBands; ms: number }
  | { id: number; kind: 'portfolio'; result: PortfolioBands; ms: number }
  | { id: number; kind: 'portfolio-draws'; result: PortfolioDraws; ms: number }
  | { id: number; error: string };
/** The result, and how long it took: in one worker, or from request to merged result for a pool. */
export type Timed<T> = { result: T; ms: number };

type Result = McResult | RcBands | PortfolioBands | PortfolioDraws;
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

  /** Portfolio bands in this one worker (#18). */
  portfolio(portfolio: Portfolio, rates: S3Rates, opts: McOptions): Promise<Timed<PortfolioBands>> {
    return this.send({ kind: 'portfolio', portfolio, rates, opts }) as Promise<Timed<PortfolioBands>>;
  }

  /** Iterations from..to−1 of a portfolio, to be merged with the other blocks. */
  portfolioDraws(portfolio: Portfolio, rates: S3Rates, opts: McOptions, from: number, to: number): Promise<Timed<PortfolioDraws>> {
    return this.send({ kind: 'portfolio-draws', portfolio, rates, opts, from, to }) as Promise<Timed<PortfolioDraws>>;
  }

  terminate(): void {
    this.worker.terminate();
    for (const p of this.pending.values()) p.reject(new Error('worker terminated'));
    this.pending.clear();
  }
}

/** Workers to start: one per core, leaving one for the page, at most eight. */
export function poolSize(cores = globalThis.navigator?.hardwareConcurrency ?? 2): number {
  return Math.max(1, Math.min(8, cores - 1));
}

/**
 * A pool of workers. Lab and recompute bands run on the first; a portfolio's iterations
 * are split into one block per worker and merged here. Each iteration depends only on the
 * seed and its index, so the bands are the same for any pool size.
 */
export class MonteCarloPool {
  private readonly workers: MonteCarloWorker[];

  constructor(size = poolSize()) {
    this.workers = Array.from({ length: Math.max(1, size) }, () => new MonteCarloWorker());
  }

  get size(): number {
    return this.workers.length;
  }

  private get first(): MonteCarloWorker {
    return this.workers[0] as MonteCarloWorker;
  }

  lab(...a: Parameters<MonteCarloWorker['lab']>): ReturnType<MonteCarloWorker['lab']> {
    return this.first.lab(...a);
  }

  recompute(...a: Parameters<MonteCarloWorker['recompute']>): ReturnType<MonteCarloWorker['recompute']> {
    return this.first.recompute(...a);
  }

  async portfolio(portfolio: Portfolio, rates: S3Rates, opts: McOptions, draws: number): Promise<Timed<PortfolioBands>> {
    const t0 = performance.now();
    const k = Math.min(this.workers.length, draws);
    const blocks = await Promise.all(
      this.workers.slice(0, k).map((w, i) => w.portfolioDraws(portfolio, rates, opts, Math.floor((i * draws) / k), Math.floor(((i + 1) * draws) / k))),
    );
    const result = portfolioBands(portfolio, rates, opts, blocks.map((b) => b.result));
    return { result, ms: performance.now() - t0 };
  }

  terminate(): void {
    for (const w of this.workers) w.terminate();
  }
}
