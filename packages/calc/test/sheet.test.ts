// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** The manual entry sheet (#44): labels as a person sees them, in form order, from the form map. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Preset, PresetIndex, RateFile } from '@lading/model';
import { entrySheet, fieldLabel, FORM_MAP, presetEstimate } from '../src/index.ts';

const ROOT = new URL('../../../', import.meta.url);
const read = <T>(f: string): T => JSON.parse(readFileSync(new URL(f, ROOT), 'utf8')) as T;
const file = read<RateFile>('rates/us-east-1.json');
const index = read<PresetIndex>('presets/index.json');
const genomics = read<Preset>('presets/genomics.json');

describe('fieldLabel', () => {
  it('drops the placeholders the accessible names add, and every label in a section is distinct', () => {
    for (const s of FORM_MAP.forms.s3.sections) {
      const labels = s.fields.map((f) => fieldLabel({ field: f.name, ...(f.nth !== undefined ? { nth: f.nth } : {}) }, s));
      for (const l of labels) expect(l, s.id).not.toMatch(/ Value$| Enter amount( of requests)?$|^Unit /);
      expect(new Set(labels).size, s.id).toBe(labels.length);
    }
  });
  it('names the transfer amounts by their row', () => {
    const dt = FORM_MAP.forms.s3.sections.find((s) => s.id === 'dataTransfer');
    if (!dt) throw new Error('no dataTransfer');
    expect(fieldLabel({ field: 'Enter Amount Enter amount' }, dt)).toBe('Inbound Data Transfer: amount');
    expect(fieldLabel({ field: 'Enter Amount Enter amount', nth: 1 }, dt)).toBe('Outbound Data Transfer: amount');
    expect(fieldLabel({ field: 'Outbound Data Transfer Data transfer to' }, dt)).toBe('Outbound Data Transfer: Data transfer to');
    expect(fieldLabel({ field: 'Outbound Data Transfer Data amount' }, dt)).toBe('Outbound Data Transfer: unit');
  });
});

describe('entrySheet', () => {
  it('lists each service: Region, switches, then every value in form order, typed or picked', () => {
    const e = presetEstimate(genomics, index, 'it', 'run-rate', 'base', file, { replica: true });
    const s = entrySheet(e);
    expect(s.observed).toBe(FORM_MAP.forms.observed);
    expect(s.defaultRegion).toBe('US East (Ohio)');
    const [main, replica] = s.groups[0]?.services ?? [];
    expect(main?.region).toBe('US East (N. Virginia)');
    expect(main?.switchOn).toEqual(['S3 Intelligent - Tiering', 'Data Transfer']);
    expect(main?.switchOff).toEqual(['S3 Standard']);
    expect(main?.rows[0]).toEqual({ heading: 'S3 Intelligent - Tiering (S3 INT)', label: 'S3 INT storage', value: e.groups[0]?.services[0]?.values[0]?.value, how: 'type' });
    expect(main?.rows.find((r) => r.label === 'S3 INT storage: unit')).toMatchObject({ value: 'GB per month', how: 'pick' });
    expect(main?.rows.find((r) => r.label === 'Outbound Data Transfer: Data transfer to')).toMatchObject({ value: 'US West (Oregon)', how: 'pick' });
    expect(replica?.region).toBe('US West (Oregon)');
    expect(replica?.switchOn).toEqual(['S3 Glacier Deep Archive']);
    // Every value lading-calc types is on the sheet, in the same order.
    expect(main?.rows.map((r) => r.value)).toEqual(e.groups[0]?.services[0]?.values.map((v) => v.value));
  });
  it('by year: one group per year with its figure', () => {
    const e = presetEstimate(genomics, index, 'std', 'by-year', 'base', file);
    const s = entrySheet(e);
    expect(s.groups.map((g) => g.name)).toEqual(e.groups.map((g) => g.name));
    expect(s.groups.map((g) => g.expected)).toEqual(e.groups.map((g) => g.expected));
    // The form opens with Data Transfer on; without the second copy it goes off.
    expect(s.groups[0]?.services[0]?.switchOff).toEqual(['Data Transfer']);
  });
});
