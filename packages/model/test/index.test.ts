// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
import { describe, expect, it } from 'vitest';
import { MODEL_ID } from '../src/index.ts';

describe('@lading/model', () => {
  it('exports the storage model id', () => {
    expect(MODEL_ID).toBe('storage');
  });
});
