// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Web Worker that reads billing files off the main thread (#51), so a large Data Exports
 * file does not hold up the page. The files never leave the browser: the worker reads
 * them from the File objects the page hands it and posts back the monthly series.
 */
import { parseBills, type BillSeries, type ParseOptions } from '@lading/billing';

export type BillRequest = { id: number; files: File[]; options: ParseOptions };
export type BillResponse = { id: number; series: BillSeries; ms: number } | { id: number; error: string };

type WorkerScope = {
  addEventListener(type: 'message', listener: (e: MessageEvent<BillRequest>) => void): void;
  postMessage(message: BillResponse): void;
};
const scope = globalThis as unknown as WorkerScope;

scope.addEventListener('message', (e) => {
  const { id, files, options } = e.data;
  const t0 = performance.now();
  parseBills(
    files.map((f) => ({ name: f.name, blob: f, lastModified: f.lastModified })),
    options,
  ).then(
    (series) => scope.postMessage({ id, series, ms: performance.now() - t0 }),
    (err: unknown) => scope.postMessage({ id, error: err instanceof Error ? err.message : String(err) }),
  );
});
