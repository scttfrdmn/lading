// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * A streaming CSV reader (RFC 4180: quoted fields, doubled quotes, CR LF or LF). Text is
 * pushed in chunks as it is decoded; complete rows come back as they close.
 *
 * Once the caller has seen the header it names the columns it keeps. The reader then
 * builds strings for those columns only: every other field is scanned past to find
 * where it ends and never becomes a value. That is how account IDs, ARNs, resource IDs
 * and tag values are dropped at parse (#51).
 */
export class CsvReader {
  /**
   * Called with each row until it names the columns to keep, so the header (and any note
   * line before it) never comes back as data, and the data rows are built with only those
   * columns from the first one on.
   */
  constructor(private readonly pick?: (row: string[]) => readonly number[] | undefined) {}

  private buf = '';
  private row: string[] = [];
  private field = '';
  private quoted = false;
  /** Inside a quoted field, the last character was a quote: either an escape or the close. */
  private quote = false;
  private col = 0;
  /** Nothing of the current field read yet (a dropped field's text is never kept, so this is tracked apart). */
  private fresh = true;
  private started = false;
  private keep: boolean[] | undefined;
  private width = 0;

  /** From the next row on, build only these columns; the rest come back as ''. */
  select(columns: readonly number[], width: number): void {
    this.width = width;
    this.keep = Array.from({ length: width }, (_, i) => columns.includes(i));
  }

  private kept(i: number): boolean {
    return this.keep === undefined || this.keep[i] === true;
  }

  private endField(): void {
    if (this.kept(this.col)) this.row.push(this.field);
    else this.row.push('');
    this.field = '';
    this.fresh = true;
    this.col++;
  }

  private endRow(out: string[][]): void {
    this.endField();
    // A blank line is one empty field: skip it.
    if (!(this.row.length === 1 && this.row[0] === '')) {
      if (this.pick && !this.keep) {
        const columns = this.pick(this.row);
        if (columns) this.select(columns, this.row.length);
      } else {
        if (this.keep && this.row.length < this.width) while (this.row.length < this.width) this.row.push('');
        out.push(this.row);
      }
    }
    this.row = [];
    this.col = 0;
  }

  /** Feeds decoded text; returns the rows it completed. */
  push(text: string): string[][] {
    const out: string[][] = [];
    let s = this.buf + text;
    this.buf = '';
    if (!this.started && s.length > 0) {
      this.started = true;
      if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
    }
    let i = 0;
    const n = s.length;
    while (i < n) {
      const keep = this.kept(this.col);
      if (this.quoted) {
        if (this.quote) {
          this.quote = false;
          if (s[i] === '"') {
            if (keep) this.field += '"';
            i++;
            continue;
          }
          this.quoted = false;
          continue; // the quote closed the field; read this character unquoted
        }
        const q = s.indexOf('"', i);
        if (q < 0) {
          if (keep) this.field += s.slice(i);
          break;
        }
        if (keep) this.field += s.slice(i, q);
        i = q + 1;
        this.quote = true;
        continue;
      }
      const c = s[i];
      if (c === '"' && this.fresh) {
        this.quoted = true;
        this.fresh = false;
        i++;
      } else if (c === ',') {
        this.endField();
        i++;
      } else if (c === '\n') {
        this.endRow(out);
        i++;
      } else if (c === '\r') {
        // CR LF or a lone CR ends the row. A CR at the end of the chunk waits for the next.
        if (i + 1 >= n) {
          this.buf = '\r';
          break;
        }
        this.endRow(out);
        i += s[i + 1] === '\n' ? 2 : 1;
      } else {
        // Run to the next delimiter in one step.
        let j = i;
        while (j < n) {
          const d = s.charCodeAt(j);
          if (d === 44 || d === 10 || d === 13) break;
          j++;
        }
        if (keep) this.field += s.slice(i, j);
        this.fresh = false;
        i = j;
      }
    }
    return out;
  }

  /** Ends the input; returns the last row if the text did not end with a newline. */
  end(): string[][] {
    const out: string[][] = [];
    if (this.buf === '\r') this.buf = '';
    this.quoted = false;
    this.quote = false;
    if (!this.fresh || this.row.length > 0) this.endRow(out);
    return out;
  }
}

/** Parses a whole CSV string (for tests and small files). */
export function parseCsv(text: string): string[][] {
  const r = new CsvReader();
  return [...r.push(text), ...r.end()];
}
