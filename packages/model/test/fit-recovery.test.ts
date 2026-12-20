// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** Inputs from a bill (#52): every preset on every approach, fitted back from the bill it makes. */
import { describe, it } from 'vitest';
import { fitBill, labParamsFromPage } from '../src/index.ts';
import { APPROACHES, bill, expectRecovered, presets, wrong } from './fitbills.ts';
import { referenceRateFile as file, referenceRates as rates } from './rates.ts';

describe('fitBill: recovery from bills the model makes', () => {
  it('recovers every preset on every approach from 24 months, starting from a wrong base', () => {
    for (const p of presets)
      for (const a of APPROACHES) {
        const truth = { ...labParamsFromPage(p.lab), replica: true };
        const f = fitBill(bill(truth, a, 1, 24), rates, file, { base: wrong(truth) });
        expectRecovered(f, truth, a, 1, `${p.id} ${a}`);
      }
  }, 120_000);

});
