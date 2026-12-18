// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** The site's pre-built calculator links (#40): the fingerprint, the lookup, and site/calc-links.json. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Preset, PresetIndex, RateFile } from '@lading/model';
import { EXPORT_APPROACHES, linkFor, LINKS_FORMAT, presetEstimate, presetUrl, SITE_URL, typedFingerprint, type CalcLinks } from '../src/index.ts';

const ROOT = new URL('../../../', import.meta.url);
const read = <T>(f: string): T => JSON.parse(readFileSync(new URL(f, ROOT), 'utf8')) as T;
const file = read<RateFile>('rates/us-east-1.json');
const index = read<PresetIndex>('presets/index.json');
const preset = (id: string) => read<Preset>(`presets/${id}.json`);
const ACCOUNT_LIKE = /(?<![\d.])\d{12}(?!\d)/;

describe('typedFingerprint', () => {
  const e = presetEstimate(preset('genomics'), index, 'it', 'run-rate', 'base', file);

  it('depends on what is typed, not on the description', () => {
    const fp = typedFingerprint(e);
    expect(fp).toMatch(/^[0-9a-z]{1,7}-[0-9a-z]{1,7}$/);
    expect(typedFingerprint({ ...e, groups: e.groups.map((g) => ({ ...g, services: g.services.map((s) => ({ ...s, description: 'other' })) })) })).toBe(fp);
    const moved = structuredClone(e);
    const v = moved.groups[0]?.services[0]?.values[0];
    if (!v) throw new Error('no value');
    v.value = `${v.value}1`;
    expect(typedFingerprint(moved)).not.toBe(fp);
    expect(typedFingerprint({ ...e, name: 'lading other it run-rate base' })).not.toBe(fp);
  });

  it('differs across every preset × approach', () => {
    const fps = index.order.flatMap((id) => EXPORT_APPROACHES.map((a) => typedFingerprint(presetEstimate(preset(id), index, a, 'run-rate', 'base', file))));
    expect(new Set(fps).size).toBe(fps.length);
  });

  it('finds a link only for the same preset, approach and inputs', () => {
    const l = { preset: 'genomics', approach: 'it' as const, url: 'https://calculator.aws/#/estimate?id=x', inputs: typedFingerprint(e), monthly: 1, expected: 1, made: '2026-12-17', checked: '2026-12-17' };
    expect(linkFor({ links: [l] }, 'genomics', e)).toBe(l);
    expect(linkFor({ links: [l] }, 'ml', e)).toBeUndefined();
    expect(linkFor({ links: [{ ...l, inputs: 'x-y' }] }, 'genomics', e)).toBeUndefined();
  });

  it('points each estimate back at the page its preset opens on', () => {
    expect(presetUrl(index.order[0] as string, index.order[0] as string)).toBe(SITE_URL);
    expect(presetUrl('ml', index.order[0] as string)).toBe(`${SITE_URL}?p=ml`);
  });
});

describe('site/calc-links.json', () => {
  const f = read<CalcLinks>('site/calc-links.json');

  it('is a lading-calc-links file with at most one link per preset × approach', () => {
    expect(f.format).toBe(LINKS_FORMAT);
    expect(f.version).toBe(1);
    const keys = f.links.map((l) => `${l.preset}:${l.approach}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const l of f.links) {
      expect(index.order).toContain(l.preset);
      expect(EXPORT_APPROACHES).toContain(l.approach);
      expect(l.url).toMatch(/^https:\/\/calculator\.aws\/#\/estimate\?id=[\w-]+$/);
      expect(l.made <= l.checked).toBe(true);
    }
    expect(JSON.stringify(f)).not.toMatch(ACCOUNT_LIKE);
  });

  // A link at older prices is still honest: the calculator labels it with its date. One
  // made from other inputs would never be shown, so the change that moved them re-makes it.
  it('holds links made from the estimates the presets build today, each within 1% of what was expected', () => {
    for (const l of f.links) {
      const e = presetEstimate(preset(l.preset), index, l.approach, 'run-rate', 'base', file);
      expect(l.inputs, `${l.preset} ${l.approach}: re-run npm run calc:links -- --write`).toBe(typedFingerprint(e));
      expect(Math.abs(l.monthly - l.expected) / l.expected).toBeLessThanOrEqual(0.01);
    }
  });
});
