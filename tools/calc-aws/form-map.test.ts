// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * The calculator.aws form map (#37). The hand-written parts (services, lines) must point
 * at fields the live form has, as map-forms.ts recorded them. Every billing line the
 * model emits must have an entry. No network: the live check is `npm run calc:map`.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { s3Rates, simLab, type LabParams, type RateFile } from '../../packages/model/src/index.ts';
import { cleanOptions, diffForms, field, lineEntry, loadFormMap, parseFields, section, type Field, type Target } from './form-map.ts';
import { SECTIONS } from './map-forms.ts';

const map = loadFormMap();
const ROOT = new URL('../../', import.meta.url);
const rates = s3Rates(JSON.parse(readFileSync(new URL('rates/us-east-1.json', ROOT), 'utf8')) as RateFile);
const cases = (JSON.parse(readFileSync(new URL('fixtures/golden/lab.json', ROOT), 'utf8')) as { cases: { id: string; p: LabParams }[] }).cases;

/** Dropdowns show their value; a placeholder value ends the field's own name. */
const valueOk = (f: Field) => f.role !== 'button' || f.options?.includes(f.value ?? '') || f.name.endsWith(f.value ?? '');

describe('forms, as read from calculator.aws', () => {
  it('has every section lading fills, each with fields, in the order map-forms reads them', () => {
    expect(map.forms.s3.sections.map((s) => s.id)).toEqual(SECTIONS.map((s) => s.id));
    for (const s of map.forms.s3.sections) expect(s.fields.length, s.id).toBeGreaterThan(0);
    expect(map.forms.observed).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('dropdowns have options and show one of them, or their placeholder', () => {
    for (const s of map.forms.s3.sections)
      for (const f of s.fields) {
        if (f.role !== 'button') continue;
        expect(f.options?.length, `${s.id} ${f.name}`).toBeGreaterThan(1);
        expect(valueOk(f), `${s.id} ${f.name} = ${f.value}`).toBe(true);
      }
  });

  it('knows both Regions an estimate uses and the S3 switches for every section', () => {
    expect(Object.keys(map.forms.start.regions).sort()).toEqual(['us-east-1', 'us-west-2']);
    const names = map.forms.s3.features.map((f) => f.name);
    for (const s of map.forms.s3.sections) expect(names, s.id).toContain(s.feature);
  });
});

describe('services', () => {
  it('switch on features the form has, and set fields their sections have', () => {
    const names = map.forms.s3.features.map((f) => f.name);
    for (const [id, svc] of Object.entries(map.services)) {
      expect(Object.keys(map.forms.start.regions), id).toContain(svc.region);
      for (const f of svc.features) expect(names, `${id} ${f}`).toContain(f);
      for (const st of svc.settings) {
        const s = section(map, st.section);
        expect(svc.features, `${id}: ${st.section} is not switched on`).toContain(s.feature);
        const f = field(s, st.field, st.nth);
        expect(f, `${id}: no ${st.field} in ${st.section}`).toBeDefined();
        if (f?.role === 'button') {
          expect(f.options?.some((o) => o === st.value || o.startsWith(`${st.value} `)), `${id}: ${st.value} is not an option of ${st.field}`).toBe(true);
        }
      }
    }
  });
});

describe('lines', () => {
  const lineNames = new Set<string>();
  for (const c of cases) {
    for (const p of [{ ...c.p, replica: true, expiredShare: 1 }, { ...c.p, replica: true, expiredShare: 1, objKB: 64 }]) {
      for (const s of simLab(p, rates, { panels: false }).lines) lineNames.add(s.line);
    }
  }

  it('cover every line the model emits, tiny files and the replica included', () => {
    expect(lineNames.size).toBeGreaterThan(20);
    const missing = [...lineNames].filter((l) => !lineEntry(map, l));
    expect(missing).toEqual([]);
  });

  it('have no entry for a line the model does not emit', () => {
    const stale = Object.keys(map.lines).filter((k) => ![...lineNames].some((l) => l === k || l.replace(/\.t\d+$/, '.t*') === k));
    expect(stale).toEqual([]);
  });

  it('point at a quantity box in a section their service switches on', () => {
    const check = (where: string, t: Target, needFeature: boolean) => {
      const svc = map.services[t.service];
      expect(svc, `${where}: no service ${t.service}`).toBeDefined();
      const s = section(map, t.section);
      if (needFeature) expect(svc?.features, `${where}: ${t.section} is not switched on in ${t.service}`).toContain(s.feature);
      const f = field(s, t.field, t.nth);
      expect(f, `${where}: no ${t.field} in ${t.section}`).toBeDefined();
      expect(f?.role, `${where}: ${t.field} is a dropdown`).not.toBe('button');
      if (t.unit) {
        const units = s.fields.filter((x) => x.role === 'button').flatMap((x) => x.options ?? []);
        expect(units, `${where}: ${t.unit}`).toContain(t.unit);
      }
    };
    for (const [line, e] of Object.entries(map.lines)) {
      if ('entered' in e) {
        expect(e.reason.length, line).toBeGreaterThan(10);
        continue;
      }
      check(line, e, true);
      // A tiny-file lab switches Intelligent-Tiering off and S3 Standard on (services.it.note).
      if (e.alt) check(`${line} (${e.alt.when})`, e.alt, false);
    }
  });

  it('every approach exported (std, it, cs) has its storage entered', () => {
    for (const a of ['std', 'it', 'cs']) {
      const entered = [...lineNames].filter((l) => l.startsWith(`${a}.`) && l.includes('storage') && !('entered' in (lineEntry(map, l) ?? { entered: false })));
      expect(entered.length, a).toBeGreaterThan(0);
    }
  });
});

describe('measured', () => {
  it('has unique ids and says what each finding means for lading', () => {
    const ids = map.measured.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const m of map.measured) for (const k of ['finding', 'evidence', 'effect'] as const) expect(m[k].length, `${m.id}.${k}`).toBeGreaterThan(3);
  });
});

describe('parseFields', () => {
  const snap = [
    '- group "S3 INT S3 INT Info":',
    '  - text: S3 INT storage',
    '  - spinbutton "S3 INT storage Value": "102400"',
    '  - text: Unit',
    '  - button "Unit S3 INT storage GB per month": GB per month',
    '  - button "S3 INT Info": Info',
    '  - spinbutton "S3 INT Average Object Size Value": "16"',
    '  - button "S3 INT Average Object Size Unit MB": MB',
    `  - spinbutton "Percentage of Storage in INT-Infrequent Access Tier (% of storage that hasn't been accessed in the last 30 days)"`,
    '  - textbox "PUT, COPY, POST, LIST requests to S3 INT Enter amount of requests":',
    '    - /placeholder: Enter amount of requests',
    `  - 'textbox "Group name e.g., \\"My service group\\"": My service group'`,
    '  - spinbutton "Enter Amount Enter amount"',
    '  - spinbutton "Enter Amount Enter amount"',
    '  - button "Add outbound data transfer"',
    '  - heading "Show calculations for S3 INT" [level=4]:',
    '    - button "Show calculations for S3 INT": Show calculations',
  ].join('\n');

  it('keeps boxes and dropdowns in order, with the dropdown value split off the name', () => {
    expect(parseFields(snap)).toEqual([
      { role: 'spinbutton', name: 'S3 INT storage Value', value: '102400' },
      { role: 'button', name: 'Unit S3 INT storage', value: 'GB per month' },
      { role: 'spinbutton', name: 'S3 INT Average Object Size Value', value: '16' },
      { role: 'button', name: 'S3 INT Average Object Size Unit', value: 'MB' },
      { role: 'spinbutton', name: "Percentage of Storage in INT-Infrequent Access Tier (% of storage that hasn't been accessed in the last 30 days)" },
      { role: 'textbox', name: 'PUT, COPY, POST, LIST requests to S3 INT Enter amount of requests' },
      { role: 'textbox', name: 'Group name e.g., "My service group"', value: 'My service group' },
      { role: 'spinbutton', name: 'Enter Amount Enter amount' },
      { role: 'spinbutton', name: 'Enter Amount Enter amount', nth: 1 },
    ]);
  });

  it('cleanOptions keeps the first line of each option, once', () => {
    expect(cleanOptions(['GB per month\nGB per month', ' TB per month ', 'TB per month', ''])).toEqual(['GB per month', 'TB per month']);
  });
});

describe('diffForms', () => {
  it('is empty for the same forms and names each difference', () => {
    expect(diffForms(map.forms, structuredClone(map.forms))).toEqual([]);
    const changed = structuredClone(map.forms);
    const s = changed.s3.sections[0];
    if (!s?.fields[0]) throw new Error('no fields');
    s.fields[0].name = 'renamed';
    changed.start.defaultRegion = 'Somewhere';
    changed.s3.sections.pop();
    const d = diffForms(map.forms, changed);
    expect(d.some((l) => l.startsWith('start:'))).toBe(true);
    expect(d.some((l) => l.startsWith(`${s.id}.fields[0]:`))).toBe(true);
    expect(d.some((l) => l.endsWith('missing on the site'))).toBe(true);
  });
});
