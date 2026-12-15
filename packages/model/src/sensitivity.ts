// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * One-at-a-time runs over a lab's uncertain inputs (#15, SPEC §4.5): the worst-case
 * envelope and the tornado chart's swings.
 *
 * - One-at-a-time: each input moves to its lax end and to its conservative end while every
 *   other input stays at base; the price change per year counts as one more input.
 * - Envelope: for each approach and fixed equivalent, every input sits at whichever of
 *   lax / base / conservative gives the highest value in its one-at-a-time runs. Base wins
 *   only when neither end raises the value. It is a labelled worst case, not a confidence level.
 * - Tornado: the swing of a fixed equivalent between an input's lax and conservative runs,
 *   largest first, so the first row is the number worth measuring first.
 *
 * Deterministic: no random draws, so the envelope and the tornado do not depend on the seed.
 */
import { labEquivalents, type Equivalents } from './equivalents.ts';
import type { LabPageValues } from './inputs.ts';
import { EQUIVALENT_KEYS, scenarioParams, type EquivalentKey, type LabScenario } from './montecarlo.ts';
import { UNCERTAIN_LAB, type UncertainLabKey } from './ranges.ts';
import { simLab } from './storage.ts';
import { APPROACHES, type Approach, type S3Rates } from './types.ts';

export type UncertainInput = UncertainLabKey | 'priceChange';
export const UNCERTAIN_INPUTS: readonly UncertainInput[] = [...UNCERTAIN_LAB, 'priceChange'];
export type End = 'lax' | 'base' | 'conservative';

/** Equivalents of every approach for one set of inputs. */
type Eq = Record<Approach, Equivalents>;

/** The base run and each input's runs at its two ends. */
export type OneAtATime = {
  base: Eq;
  runs: Record<UncertainInput, { lax: Eq; conservative: Eq }>;
};

const valueOf = (s: LabScenario, k: UncertainInput, end: End): number => (k === 'priceChange' ? s.priceChange : s.ranges[k])[end];

/** Page inputs and the price change with each listed input at the given end, the rest at base. */
export function inputsAt(s: LabScenario, ends: Partial<Record<UncertainInput, End>>): { lab: LabPageValues; priceChange: number } {
  const lab: LabPageValues = { ...s.lab };
  for (const k of UNCERTAIN_LAB) lab[k] = valueOf(s, k, ends[k] ?? 'base');
  return { lab, priceChange: valueOf(s, 'priceChange', ends.priceChange ?? 'base') };
}

function run(s: LabScenario, rates: S3Rates, ends: Partial<Record<UncertainInput, End>>, r: number): Eq {
  const x = inputsAt(s, ends);
  return labEquivalents(simLab(scenarioParams(s, x.lab), rates, { panels: false, priceChange: x.priceChange / 100 }), r);
}

/** 1 + 2 × 13 runs: the base, then each input at lax and at conservative. */
export function oneAtATime(s: LabScenario, rates: S3Rates, discountRate = 0): OneAtATime {
  const runs = {} as OneAtATime['runs'];
  for (const k of UNCERTAIN_INPUTS) runs[k] = { lax: run(s, rates, { [k]: 'lax' }, discountRate), conservative: run(s, rates, { [k]: 'conservative' }, discountRate) };
  return { base: run(s, rates, {}, discountRate), runs };
}

export type EnvelopeValue = {
  /** The equivalent with every input at its chosen end; null where the equivalent is undefined. */
  value: number | null;
  ends: Record<UncertainInput, End>;
  lab: LabPageValues;
  priceChange: number;
};
export type Envelope = Record<Approach, Record<EquivalentKey, EnvelopeValue>>;

/** The worst-case envelope for every approach and fixed equivalent. */
export function envelope(s: LabScenario, rates: S3Rates, discountRate = 0, oat: OneAtATime = oneAtATime(s, rates, discountRate)): Envelope {
  const out = {} as Envelope;
  for (const a of APPROACHES) {
    out[a] = {} as Record<EquivalentKey, EnvelopeValue>;
    for (const key of EQUIVALENT_KEYS) {
      const ends = {} as Record<UncertainInput, End>;
      const b = oat.base[a][key] ?? -Infinity;
      for (const k of UNCERTAIN_INPUTS) {
        const lo = oat.runs[k].lax[a][key] ?? -Infinity,
          hi = oat.runs[k].conservative[a][key] ?? -Infinity;
        ends[k] = hi > b && hi >= lo ? 'conservative' : lo > b ? 'lax' : 'base';
      }
      const x = inputsAt(s, ends);
      out[a][key] = { value: run(s, rates, ends, discountRate)[a][key], ends, ...x };
    }
  }
  return out;
}

export type Swing = {
  input: UncertainInput;
  /** The input's lax and conservative values, page units (percent for shares and the price change). */
  lax: number;
  conservative: number;
  /** The equivalent with this input at each end, every other input at base. */
  atLax: number | null;
  atConservative: number | null;
  /** |atConservative − atLax|; 0 when either is undefined. */
  swing: number;
};

/** Tornado rows for one approach and fixed equivalent, largest swing first (ties in input order). */
export function tornado(s: LabScenario, oat: OneAtATime, approach: Approach, key: EquivalentKey): { base: number | null; swings: Swing[] } {
  const swings = UNCERTAIN_INPUTS.map((k): Swing => {
    const atLax = oat.runs[k].lax[approach][key],
      atConservative = oat.runs[k].conservative[approach][key];
    return {
      input: k,
      lax: valueOf(s, k, 'lax'),
      conservative: valueOf(s, k, 'conservative'),
      atLax,
      atConservative,
      swing: atLax === null || atConservative === null ? 0 : Math.abs(atConservative - atLax),
    };
  });
  const order = new Map(UNCERTAIN_INPUTS.map((k, i) => [k, i]));
  swings.sort((x, y) => y.swing - x.swing || (order.get(x.input) as number) - (order.get(y.input) as number));
  return { base: oat.base[approach][key], swings };
}
