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
export * from './billmap.ts';
export * from './billview.ts';
export * from './fit.ts';
export { lineItems, OVERHEAD_DA_GB, OVERHEAD_STD_GB, rewarm, simLab, stdCost, stdTierQuantities, type SimOptions } from './storage.ts';
export { breakeven, cum, keepYears, recompute, yearCost } from './recompute.ts';
export {
  EXTRA_LAB_KEYS,
  LAB_KEYS,
  PAGE_DEFAULTS,
  PAGE_KEYS,
  toModelUnits,
  labPageValuesFromVector,
  labParamsFromPage,
  labParamsFromVector,
  rcParamsFromPage,
  rcParamsFromVector,
  RC_PAGE_DEFAULTS,
  type LabKey,
  type LabPageValues,
  type PageKey,
  type RcPageValues,
} from './inputs.ts';
export { rcPageValues, type Examples, type Preset, type PresetIndex, type RecomputeDefaults } from './presets.ts';
export {
  DA_YEARS_OPTIONS,
  DEFAULT_RULES_SOURCE,
  DISCRETE,
  FILE_SIZE_STEPS_KB,
  NO_RANGE_SOURCE,
  DISCRETE_RC,
  RC_RULES_SOURCE,
  UNCERTAIN_LAB,
  UNCERTAIN_RC,
  defaultRange,
  defaultRcRange,
  labRanges,
  rcRanges,
  rcValue,
  type PriceChange,
  type Range,
  type RangeOverride,
  type RangeOverrides,
  type RcRangeOverrides,
  type Triple,
  type UncertainLabKey,
  type UncertainRcKey,
} from './ranges.ts';
export {
  compareFixed,
  crossingMonth,
  cumulative,
  equivalents,
  fixedPurchase,
  labEquivalents,
  presentValue,
  type Equivalents,
} from './equivalents.ts';
export {
  DEFAULT_DRAWS,
  EQUIVALENT_KEYS,
  childSeed,
  drawOnPrem,
  drawScenario,
  drawTriple,
  labBands,
  labDraws,
  labMonteCarlo,
  mulberry32,
  permutation,
  quantile,
  quantilesInPlace,
  scenarioParams,
  threePoint,
  triangular,
  uniforms,
  UNIFORMS_PER_DRAW,
  type ApproachBands,
  type Band,
  type Confidence,
  type EquivalentKey,
  type LabDraws,
  type LabScenario,
  type McOptions,
  type McResult,
  type OnPremBands,
  type Sampling,
  type SeriesBand,
} from './montecarlo.ts';
export { directionNumbers, sobolPoints, SOBOL_MAX_DIMS } from './sobol.ts';
export {
  envelope,
  inputsAt,
  oneAtATime,
  tornado,
  UNCERTAIN_INPUTS,
  type End,
  type Envelope,
  type EnvelopeValue,
  type OneAtATime,
  type Swing,
  type UncertainInput,
} from './sensitivity.ts';
export { drawRc, rcMonteCarlo, type RcBands, type RcScenario } from './rcbands.ts';
export {
  portfolioBands,
  portfolioDraws,
  portfolioMonteCarlo,
  portfolioSeries,
  type EquivalentBands,
  type Portfolio,
  type PortfolioBands,
  type PortfolioDraws,
  type PortfolioRow,
} from './portfolio.ts';
export {
  DISCRETE_ONPREM,
  ONPREM_COMPONENTS,
  ONPREM_KEYS,
  ONPREM_NO_RANGE_SOURCE,
  onPrem,
  onPremRanges,
  type OnPremComponent,
  type OnPremKey,
  type OnPremPurchase,
  type OnPremResult,
  type OnPremScenario,
  type OnPremValues,
} from './onprem.ts';
export {
  S3_RATE_KEYS,
  type Ec2Line,
  type OfferRef,
  type RateFile,
  type RateLine,
  type RateTier,
  type S3RateKey,
  type SpotFile,
} from './ratefile.ts';
export { CARGOSHIP_CHUNK_MB, resources, s3Rates, spotSnapshot } from './rates.ts';
