// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
import { describe, expect, it } from 'vitest';
import { hasHeader, needsHeader, scanText } from './check-repo.ts';

// Built at runtime so this file itself never contains a 12-digit run or a key-shaped string.
const planted = '1234567'.concat('89012');
const key = 'AKIA'.concat('ABCDEFGHIJKLMNOP');

describe('account-ID and key scan', () => {
  it('flags a standalone 12-digit number', () => {
    expect(scanText('f', `"usageAccountId": "${planted}"`)).toHaveLength(1);
    expect(scanText('f', `arn:aws:iam::${planted}:role/x`)).toHaveLength(1);
  });
  it('ignores decimals and longer digit runs', () => {
    expect(scanText('f', `0.${planted}345`)).toEqual([]);
    expect(scanText('f', `1.${planted}`)).toEqual([]);
    expect(scanText('f', `${planted}3`)).toEqual([]);
    expect(scanText('f', '12345678901')).toEqual([]);
  });
  it('flags an access key ID', () => {
    expect(scanText('f', `key=${key}`)).toHaveLength(1);
  });
});

describe('license header', () => {
  it('applies to source files outside reference/ and fixtures/', () => {
    expect(needsHeader('packages/model/src/sim.ts')).toBe(true);
    expect(needsHeader('.github/workflows/ci.yml')).toBe(true);
    expect(needsHeader('reference/lab-storage-cost-model.html')).toBe(false);
    expect(needsHeader('fixtures/golden/general.json')).toBe(false);
    expect(needsHeader('package.json')).toBe(false);
  });
  it('is found in the first three lines', () => {
    const h = '// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.';
    expect(hasHeader(`${h}\nexport {};`)).toBe(true);
    expect(hasHeader(`<!doctype html>\n<!-- ${h.slice(3)} -->`)).toBe(true);
    expect(hasHeader('export {};\n\n\n' + h)).toBe(false);
  });
});
