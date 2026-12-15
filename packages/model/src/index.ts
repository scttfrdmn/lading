// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.

/**
 * Storage and recompute cost model for lading.
 *
 * Pure TypeScript: no DOM, no network, no rates typed by hand. The port of the
 * reference model (simLab, keepYears, breakeven, cum, stdCost) lands in #10.
 * Kept apart from the site shell so a second model can plug into it later.
 */
export const MODEL_ID = 'storage' as const;
