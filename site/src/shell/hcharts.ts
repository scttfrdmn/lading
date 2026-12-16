// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Horizontal charts on one value axis (SPEC §3.3, §4.5, §4.6): a tornado of one-at-a-time
 * swings, and an interval plot of bands. Each is an <svg role="group"> with an accessible
 * label. Each row is named on the left and labelled with its values on the right, and is
 * a focusable image whose label reads those values, with a tooltip on hover and on focus.
 * Nothing here knows what the rows mean.
 */
import { esc } from './dom.ts';
import { axisMoney, money } from './format.ts';

type Common = {
  /** Accessible label of the chart as a whole. */
  label: string;
  fmt?: (v: number) => string;
  axisFmt?: (v: number) => string;
};

export type TornadoRow = {
  name: string;
  /** The value with this input at its lax end and at its conservative end. */
  atLax: number;
  atConservative: number;
  /** Tooltip lines (plain text). */
  tip: string[];
};
/** One colour, the entity's: the lax side drawn lighter, the conservative side solid. */
export type TornadoConfig = Common & { base: number; rows: TornadoRow[]; color: string };

export type IntervalRow = { name: string; lower: number; upper: number; median: number; base: number; color: string; strong?: boolean; tip: string[] };
export type IntervalConfig = Common & { rows: IntervalRow[] };

/** Average advance of the 12.5 px label face, for sizing the label column. */
const CHAR_W = 6.7,
  VALUE_W = 132,
  ROW_H = 26,
  TOP = 8,
  AXIS_H = 26;
const f = (v: number) => v.toFixed(1);

function niceTicks(lo: number, hi: number): number[] {
  const span = hi - lo || Math.abs(hi) || 1,
    raw = span / 4,
    p = Math.pow(10, Math.floor(Math.log10(raw))),
    q = raw / p,
    st = (q <= 1 ? 1 : q <= 2 ? 2 : q <= 2.5 ? 2.5 : q <= 5 ? 5 : 10) * p;
  const out: number[] = [];
  for (let t = Math.floor(lo / st) * st; t <= hi + st * 1e-9; t += st) out.push(Number(t.toPrecision(12)));
  return out;
}

/** Frame shared by both charts: scale, gridlines, axis labels, rows with hover and focus tooltips. */
function frame(host: HTMLElement, c: Common, rows: { name: string; strong?: boolean; tip: string[] }[], lo: number, hi: number, body: (x: (v: number) => number, i: number, yMid: number) => string, valueText: (i: number) => string): void {
  const W = Math.max(300, Math.floor(host.clientWidth)),
    H = TOP + rows.length * ROW_H + AXIS_H;
  const afmt = c.axisFmt ?? axisMoney;
  const ticks = niceTicks(lo, hi);
  const t0 = Math.min(lo, ticks[0] as number),
    t1 = Math.max(hi, ticks[ticks.length - 1] as number);
  // The label column fits the longest name, up to two fifths of the width; longer names are cut with an ellipsis (the full name is in the row's label and tooltip).
  const LABEL_W = Math.round(Math.min(W * 0.4, Math.max(90, Math.max(...rows.map((r) => r.name.length)) * CHAR_W + 14)));
  const fit = Math.floor((LABEL_W - 14) / CHAR_W);
  const shown = (name: string) => (name.length <= fit ? name : name.slice(0, Math.max(1, fit - 1)).trimEnd() + '…');
  const x0 = LABEL_W,
    x1 = W - VALUE_W;
  const x = (v: number) => x0 + ((v - t0) / (t1 - t0 || 1)) * (x1 - x0);
  let s = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="group" aria-label="${esc(c.label)}">`;
  for (const t of ticks) {
    s += `<line x1="${f(x(t))}" x2="${f(x(t))}" y1="${TOP}" y2="${TOP + rows.length * ROW_H}" stroke="var(--rule)" stroke-width="1"/>`;
    s += `<text x="${f(x(t))}" y="${H - 8}" text-anchor="middle" font-size="11" fill="var(--muted)" font-family="var(--font-data)">${afmt(t)}</text>`;
  }
  rows.forEach((r, i) => {
    const yMid = TOP + i * ROW_H + ROW_H / 2;
    s += `<g class="row" data-i="${i}" tabindex="0" role="img" aria-label="${esc(r.name + ': ' + r.tip.join('; '))}">`;
    s += `<rect class="hit" x="0" y="${f(yMid - ROW_H / 2)}" width="${W}" height="${ROW_H}" fill="transparent" stroke="none" rx="3"/>`;
    s += `<text x="${LABEL_W - 10}" y="${f(yMid + 4)}" text-anchor="end" font-size="12.5" fill="var(--ink)" font-family="var(--font-body)"${r.strong ? ' font-weight="600"' : ''}>${esc(shown(r.name))}</text>`;
    s += body(x, i, yMid);
    s += `<text x="${W - 4}" y="${f(yMid + 4)}" text-anchor="end" font-size="11.5" fill="var(--ink2)" font-family="var(--font-data)">${esc(valueText(i))}</text>`;
    s += `</g>`;
  });
  s += `</svg><div class="tip" hidden></div>`;
  host.innerHTML = s;
  const svg = host.querySelector('svg') as SVGSVGElement,
    tip = host.querySelector('.tip') as HTMLElement;
  const show = (g: SVGGElement) => {
    const r = rows[Number(g.dataset['i'])];
    if (!r) return;
    tip.innerHTML = `<b>${esc(r.name)}</b>` + r.tip.map((t) => `<div>${esc(t)}</div>`).join('');
    tip.hidden = false;
    const box = svg.getBoundingClientRect(),
      gb = g.getBoundingClientRect();
    tip.style.top = gb.bottom - box.top + 4 + 'px';
    tip.style.left = Math.max(0, Math.min(box.width - tip.offsetWidth, LABEL_W * (box.width / W))) + 'px';
    tip.style.top = Math.min(parseFloat(tip.style.top), box.height) + 'px';
  };
  const hide = () => (tip.hidden = true);
  host.querySelectorAll<SVGGElement>('.row').forEach((g) => {
    g.addEventListener('pointerenter', () => show(g));
    g.addEventListener('pointerleave', hide);
    g.addEventListener('focus', () => show(g));
    g.addEventListener('blur', hide);
  });
}

/**
 * Tornado: one bar per input from its lax-end value to its conservative-end value around
 * the base line; the part below base in one colour, above in the other. Rows in the order
 * given (largest swing first).
 */
export function drawTornado(host: HTMLElement, c: TornadoConfig): void {
  const fmt = c.fmt ?? money;
  const vals = c.rows.flatMap((r) => [r.atLax, r.atConservative]).concat(c.base);
  frame(
    host,
    c,
    c.rows,
    Math.min(...vals),
    Math.max(...vals),
    (x, i, y) => {
      const r = c.rows[i] as TornadoRow;
      const seg = (v: number, opacity: number) => {
        const a = Math.min(x(v), x(c.base)),
          b = Math.max(x(v), x(c.base));
        return b - a < 0.5 ? '' : `<rect x="${f(a)}" y="${f(y - 5)}" width="${f(b - a)}" height="10" rx="2" fill="${c.color}" fill-opacity="${opacity}"/>`;
      };
      let g = seg(r.atLax, 0.45) + seg(r.atConservative, 1);
      if (i === 0) g += `<line x1="${f(x(c.base))}" x2="${f(x(c.base))}" y1="${TOP}" y2="${TOP + c.rows.length * ROW_H}" stroke="var(--ink2)" stroke-width="1.5"/>`;
      return g;
    },
    (i) => {
      const r = c.rows[i] as TornadoRow;
      return `${fmt(r.atLax)} – ${fmt(r.atConservative)}`;
    },
  );
}

/** Interval plot: a line from lower to upper per row, the median as a dot and the base as a tick. */
export function drawIntervals(host: HTMLElement, c: IntervalConfig): void {
  const fmt = c.fmt ?? money;
  const vals = c.rows.flatMap((r) => [r.lower, r.upper, r.base]);
  frame(
    host,
    c,
    c.rows,
    Math.min(0, ...vals),
    Math.max(...vals),
    (x, i, y) => {
      const r = c.rows[i] as IntervalRow;
      const w = r.strong ? 6 : 4;
      return (
        `<line x1="${f(x(r.lower))}" x2="${f(x(r.upper))}" y1="${f(y)}" y2="${f(y)}" stroke="${r.color}" stroke-width="${w}" stroke-linecap="round"/>` +
        `<line x1="${f(x(r.base))}" x2="${f(x(r.base))}" y1="${f(y - 7)}" y2="${f(y + 7)}" stroke="var(--ink)" stroke-width="2"/>` +
        `<circle cx="${f(x(r.median))}" cy="${f(y)}" r="4.5" fill="${r.color}" stroke="var(--panel)" stroke-width="2"/>`
      );
    },
    (i) => {
      const r = c.rows[i] as IntervalRow;
      return `${fmt(r.lower)}–${fmt(r.upper)}`;
    },
  );
}
