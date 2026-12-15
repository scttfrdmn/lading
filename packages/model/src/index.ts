// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.

/**
 * Storage and recompute cost model for lading.
 *
 * Pure TypeScript: no DOM, no network, and no prices of its own; every function
 * takes the rates it uses. Kept apart from the site shell so a second model can
 * plug into it later.
 */
export const MODEL_ID = 'storage' as const;

export * from './types.ts';
export { lineItems, rewarm, simLab, stdCost, stdTierQuantities } from './storage.ts';
export { breakeven, cum, keepYears, recompute, yearCost } from './recompute.ts';
export {
  LAB_KEYS,
  labPageValuesFromVector,
  labParamsFromPage,
  labParamsFromVector,
  rcParamsFromVector,
  type LabKey,
  type LabPageValues,
} from './inputs.ts';
export type { Preset, Examples } from './presets.ts';
