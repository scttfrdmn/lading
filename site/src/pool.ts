// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** The page's one Monte Carlo worker pool, started on first use. */
import { MonteCarloPool } from './montecarlo.ts';

let pool: MonteCarloPool | undefined;
export const workers = (): MonteCarloPool => (pool ??= new MonteCarloPool());
