// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Rates for the model tests: the pinned reference rates, rebuilt from the Price List
 * offers in effect on the reference artifact's dates (#24), and its Spot snapshot.
 */
import { readFileSync } from 'node:fs';
import { resources, s3Rates, type RateFile, type SpotFile } from '../src/index.ts';

const read = <T>(f: string): T => JSON.parse(readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8')) as T;

export const REFERENCE_SPOT_AS_OF = '2026-10-12';
export const referenceRateFile = read<RateFile>('rates/reference/us-east-1.json');
export const currentRateFile = read<RateFile>('rates/us-east-1.json');
export const spotFile = read<SpotFile>('rates/spot.json');
export const referenceRates = s3Rates(referenceRateFile);
export const referenceResources = resources(referenceRateFile, spotFile, REFERENCE_SPOT_AS_OF);
