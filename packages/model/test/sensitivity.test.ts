// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** Envelope and one-at-a-time sensitivity (#15, SPEC §4.5). */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  APPROACHES,
  EQUIVALENT_KEYS,
  UNCERTAIN_INPUTS,
  envelope,
  inputsAt,
  labEquivalents,
  labMonteCarlo,
  labRanges,
  oneAtATime,
  scenarioParams,
  simLab,
  tornado,
  type LabScenario,
  type Preset,
  type PresetIndex,
  type S3Rates,
} from '../src/index.ts';

const read = <T>(f: string): T => JSON.parse(readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8')) as T;
const index = read<PresetIndex>('presets/index.json');
const presets = index.order.map((id) => read<Preset>(`presets/${id}.json`));
const rates = read<{ RATE: S3Rates }>('fixtures/golden/tables.json').RATE;
const scenario = (p: Preset): LabScenario => ({ lab: p.lab, ranges: labRanges(p.lab, p.ranges), priceChange: index.priceChangePerYear });
const general = scenario(presets[0] as Preset);

describe('one-at-a-time runs', () => {
  const oat = oneAtATime(general, rates);

  it('the base run is the deterministic model', () => {
    expect(oat.base).toEqual(labEquivalents(simLab(scenarioParams(general, general.lab), rates)));
  });

  it('move one input at a time', () => {
    const x = inputsAt(general, { tbYr: 'conservative' });
    expect(x.lab['tbYr']).toBe(general.ranges.tbYr.conservative);
    expect(x.lab['growth']).toBe(general.ranges.growth.base);
    expect(oat.runs.tbYr.conservative.std.total).toBeGreaterThan(oat.base.std.total);
    expect(oat.runs.tbYr.lax.std.total).toBeLessThan(oat.base.std.total);
  });
});

describe('envelope (SPEC §4.5)', () => {
  it('puts each input at the end that raises that approach, base when neither does', () => {
    const env = envelope(general, rates);
    expect(env.std.total.ends.tbYr).toBe('conservative');
    // The cold share applies to the backlog: with none, it moves nothing.
    expect(env.cs.total.ends.cold).toBe('base');
    // With a backlog, S3 Standard still bills every byte alike; CargoShip sends the cold share to Deep Archive.
    const withBacklog = envelope(scenario(presets.find((p) => (p.lab['backlog'] ?? 0) > 0) as Preset), rates);
    expect(withBacklog.std.total.ends.cold).toBe('base');
    expect(withBacklog.cs.total.ends.cold).toBe('conservative');
    expect(env.std.total.value).toBe(
      labEquivalents(simLab(scenarioParams(general, env.std.total.lab), rates, { priceChange: env.std.total.priceChange / 100 })).std.total,
    );
  });

  it.each(presets.map((p) => [p.id, p] as const))('%s: at or above the base, every one-at-a-time run and the 90 %% upper quantile', (_id, p) => {
    const s = scenario(p);
    const oat = oneAtATime(s, rates);
    const env = envelope(s, rates, 0, oat);
    const mc = labMonteCarlo(s, rates, { seed: 1, confidence: 0.9 });
    for (const a of APPROACHES)
      for (const k of EQUIVALENT_KEYS) {
        const e = env[a][k].value;
        if (e === null) continue;
        const at = `${a} ${k}`;
        expect(e, at).toBeGreaterThanOrEqual(oat.base[a][k] as number);
        // Spend measures rise with every input moved toward cost; $/TB measures need not.
        if (k === 'total' || k === 'flatAnnual' || k === 'upfront')
          for (const i of UNCERTAIN_INPUTS)
            for (const end of ['lax', 'conservative'] as const) expect(e, `${at} ${i} ${end}`).toBeGreaterThanOrEqual((oat.runs[i][end][a][k] ?? -Infinity) * (1 - 1e-12));
        const upper = mc.bands[a][k]?.upper;
        if (upper !== undefined) expect(e, at).toBeGreaterThanOrEqual(upper);
      }
  }, 60_000);
});

describe('tornado', () => {
  const oat = oneAtATime(general, rates);

  it('sorts swings largest first, each the gap between the two ends', () => {
    for (const a of APPROACHES) {
      const t = tornado(general, oat, a, 'flatAnnual');
      expect(t.base).toBe(oat.base[a].flatAnnual);
      expect(t.swings.map((x) => x.input).sort()).toEqual([...UNCERTAIN_INPUTS].sort());
      for (let i = 1; i < t.swings.length; i++) expect(t.swings[i - 1]?.swing).toBeGreaterThanOrEqual(t.swings[i]?.swing as number);
      for (const x of t.swings) expect(x.swing).toBe(Math.abs((x.atConservative as number) - (x.atLax as number)));
    }
  });

  it('gives a fixed input no swing', () => {
    // Deep Archive years have no default rule, so the range is the preset value alone.
    const t = tornado(general, oat, 'cs', 'total');
    const da = t.swings.find((x) => x.input === 'daYears');
    expect(da).toMatchObject({ lax: 0, conservative: 0, swing: 0 });
  });

  it('a falling S3 price moves the S3 approaches, not the campus rate', () => {
    const pc = (a: 'std' | 'campus') => tornado(general, oat, a, 'total').swings.find((x) => x.input === 'priceChange');
    expect(pc('std')?.swing).toBeGreaterThan(0);
    expect(pc('campus')?.swing).toBe(0);
  });

  it('is the same on every call: one-at-a-time runs take no random draws', () => {
    expect(tornado(general, oneAtATime(general, rates), 'it', 'total')).toEqual(tornado(general, oat, 'it', 'total'));
  });
});
