// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** Number formatting, ported from the reference artifact unchanged (SPEC §3.3). */

export function money(v: number): string {
  if (!Number.isFinite(v)) return 'n/a';
  const a = Math.abs(v),
    d = a >= 100 || a < 0.005 ? 0 : 2;
  return '$' + v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}

export function axisMoney(v: number): string {
  if (v >= 1e6) return '$' + (v / 1e6).toFixed(v % 1e6 === 0 ? 0 : 1) + 'M';
  if (v >= 1e3) return '$' + (v / 1e3).toFixed(v % 1e3 === 0 ? 0 : 1) + 'k';
  if (v >= 1) return '$' + Math.round(v);
  return '$' + v.toPrecision(1);
}

export function num(v: number, d = 0): string {
  return v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}

export function tb(v: number): string {
  return num(v, v < 10 ? 1 : 0) + ' TB';
}

export function dur(m: number): string {
  if (!Number.isFinite(m) || m > 600) return '50+ years';
  if (m < 1) return Math.max(1, Math.round(m * 30)) + ' days';
  if (m < 24) return m.toFixed(1) + ' months';
  return (m / 12).toFixed(1) + ' years';
}

export function yrs(n: number): string {
  return n === 1 ? '1 year' : n + ' years';
}

export function mos(n: number): string {
  return n === 1 ? '1 month' : n % 12 === 0 ? yrs(n / 12) : n + ' months';
}

/** A price as a rate is quoted: $0.023, $0.0000025, without exponent notation. */
export function rate(v: number): string {
  return '$' + v.toLocaleString('en-US', { maximumFractionDigits: 12, useGrouping: false });
}

/** A date from the Price List (ISO) as the reference writes it: 15 Oct 2026. */
export function longDate(iso: string): string {
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso);
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}
