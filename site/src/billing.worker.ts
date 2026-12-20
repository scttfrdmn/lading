// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Web Worker that reads billing files (#51) and fits the storage model to them (#52) off
 * the main thread, so a large Data Exports file or a fit does not hold up the page. The
 * files never leave the browser: the worker reads them from the File objects the page
 * hands it and posts back the monthly series, then the fit.
 */
import { parseBills, type BillRow, type BillSeries, type ParseOptions } from '@lading/billing';
import { fitBill, type FitOptions, type FitResult, type RateFile, type S3Rates } from '@lading/model';

export type BillRequest =
  | { id: number; kind: 'read'; files: File[]; options: ParseOptions }
  | { id: number; kind: 'fit'; rows: BillRow[]; rates: S3Rates; file: Pick<RateFile, 's3'>; options: FitOptions };
export type BillResponse = { id: number; series: BillSeries; ms: number } | { id: number; fit: FitResult; ms: number } | { id: number; error: string };

type WorkerScope = {
  addEventListener(type: 'message', listener: (e: MessageEvent<BillRequest>) => void): void;
  postMessage(message: BillResponse): void;
};
const scope = globalThis as unknown as WorkerScope;
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

scope.addEventListener('message', (e) => {
  const req = e.data;
  const t0 = performance.now();
  if (req.kind === 'fit') {
    try {
      scope.postMessage({ id: req.id, fit: fitBill(req.rows, req.rates, req.file, req.options), ms: performance.now() - t0 });
    } catch (err) {
      scope.postMessage({ id: req.id, error: message(err) });
    }
    return;
  }
  parseBills(
    req.files.map((f) => ({ name: f.name, blob: f, lastModified: f.lastModified })),
    req.options,
  ).then(
    (series) => scope.postMessage({ id: req.id, series, ms: performance.now() - t0 }),
    (err: unknown) => scope.postMessage({ id: req.id, error: message(err) }),
  );
});
