// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
import { describe, expect, it } from 'vitest';
import { CsvReader, parseCsv } from '../src/csv.ts';

const TEXT = '\ufeff"a","b, with comma","c ""quoted"""\r\n1,"two\nlines",3\n\n4,,"6"\r\nlast,row,here';
const ROWS = [
  ['a', 'b, with comma', 'c "quoted"'],
  ['1', 'two\nlines', '3'],
  ['4', '', '6'],
  ['last', 'row', 'here'],
];

describe('the CSV reader', () => {
  it('reads quoted fields, doubled quotes, CR LF, a newline in quotes, a BOM and a last row with no newline', () => {
    expect(parseCsv(TEXT)).toEqual(ROWS);
  });

  it('gives the same rows however the text is cut into chunks', () => {
    for (let size = 1; size <= 7; size++) {
      const r = new CsvReader();
      const rows: string[][] = [];
      for (let i = 0; i < TEXT.length; i += size) rows.push(...r.push(TEXT.slice(i, i + size)));
      rows.push(...r.end());
      expect(rows, `chunks of ${size}`).toEqual(ROWS);
    }
  });

  it('builds only the columns the header picks: the others never become values', () => {
    const text = 'keep,drop,keep2\nx,"secret, ""quoted""",y\nx2,se"cret,y2\n';
    for (let size = 1; size <= 5; size++) {
      const r = new CsvReader((h) => (h[0] === 'keep' ? [0, 2] : undefined));
      const rows: string[][] = [];
      for (let i = 0; i < text.length; i += size) rows.push(...r.push(text.slice(i, i + size)));
      rows.push(...r.end());
      expect(rows, `chunks of ${size}`).toEqual([
        ['x', '', 'y'],
        ['x2', '', 'y2'],
      ]);
      expect(JSON.stringify(rows)).not.toContain('secret');
    }
  });

  it('passes lines before the header to the picker and returns none of them', () => {
    const r = new CsvReader((h) => (h[0] === 'h1' ? [0, 1] : undefined));
    expect([...r.push('"a note before the header"\nh1,h2\n1,2\n'), ...r.end()]).toEqual([['1', '2']]);
  });
});
