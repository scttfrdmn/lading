// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Hand-written SVG charts, ported from the reference artifact (SPEC §2, §3.3): line,
 * area and stacked series on a linear or log axis, with a crosshair tooltip. Each chart
 * is an <svg role="img"> with an accessible label.
 */
import { esc } from './dom.ts';
import { axisMoney, money } from './format.ts';

export type Series = {
  name: string;
  color: string;
  values: readonly number[];
  dash?: boolean;
  area?: boolean;
};

export type ChartConfig = {
  n: number;
  series: Series[];
  xticks: { i: number; label: string }[];
  xlabel: string;
  /** Accessible label of the chart as a whole. */
  label: string;
  tipTitle: (j: number) => string;
  h?: number;
  kind?: 'stack';
  log?: boolean;
  fmt?: (v: number) => string;
  axisFmt?: (v: number) => string;
};

function niceStep(max: number): number {
  const raw = max / 4,
    p = Math.pow(10, Math.floor(Math.log10(raw))),
    f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}

export function drawChart(host: HTMLElement, cfg: ChartConfig): void {
  const W = Math.max(260, Math.floor(host.clientWidth)),
    H = cfg.h ?? 280,
    m = { l: 52, r: 12, t: 10, b: 38 };
  const iw = W - m.l - m.r,
    ih = H - m.t - m.b,
    n = cfg.n;
  const stack = cfg.kind === 'stack',
    fmt = cfg.fmt ?? money,
    afmt = cfg.axisFmt ?? axisMoney;
  const tops: number[] = [];
  let all: number[] = [];
  if (stack) {
    for (let k = 0; k < n; k++) {
      let t = 0;
      for (const s of cfg.series) t += s.values[k] as number;
      tops.push(t);
    }
    all = tops.slice();
  } else {
    for (const s of cfg.series) for (const v of s.values) if (v > 0 && Number.isFinite(v)) all.push(v);
  }
  if (!all.length || Math.max(...all) <= 0) all = [1];
  let y: (v: number) => number;
  const ticks: number[] = [];
  if (cfg.log) {
    const lo = Math.floor(Math.log10(Math.min(...all)));
    let hi = Math.ceil(Math.log10(Math.max(...all)));
    if (hi <= lo) hi = lo + 1;
    y = (v) => m.t + ih - ((Math.log10(Math.max(v, Math.pow(10, lo))) - lo) / (hi - lo)) * ih;
    for (let i = lo; i <= hi; i++) ticks.push(Math.pow(10, i));
  } else {
    const st = niceStep(Math.max(...all)),
      top = Math.ceil(Math.max(...all) / st) * st;
    y = (v) => m.t + ih - (v / top) * ih;
    for (let i = 0; i * st <= top + 1e-9; i++) ticks.push(i * st);
  }
  const x = (j: number) => m.l + (n <= 1 ? 0 : (j / (n - 1)) * iw);
  const f = (v: number) => v.toFixed(1);
  let s = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(cfg.label)}">`;
  for (const t of ticks) {
    s += `<line x1="${m.l}" x2="${W - m.r}" y1="${f(y(t))}" y2="${f(y(t))}" stroke="var(--rule)" stroke-width="1"/>`;
    s += `<text x="${m.l - 8}" y="${f(y(t) + 4)}" text-anchor="end" font-size="11" fill="var(--muted)" font-family="var(--font-data)">${afmt(t)}</text>`;
  }
  const xt = cfg.xticks;
  const gap = xt.length > 1 ? x((xt[1] as { i: number }).i) - x((xt[0] as { i: number }).i) : 99,
    skip = Math.max(1, Math.ceil(24 / gap));
  xt.forEach((t, j) => {
    if ((xt.length - 1 - j) % skip) return;
    s += `<text x="${f(x(t.i))}" y="${H - m.b + 16}" text-anchor="middle" font-size="11" fill="var(--muted)" font-family="var(--font-data)">${t.label}</text>`;
  });
  s += `<text x="${f(m.l + iw / 2)}" y="${H - 4}" text-anchor="middle" font-size="11" fill="var(--muted)" font-family="var(--font-body)">${esc(cfg.xlabel)}</text>`;
  if (stack) {
    let base = Array.from({ length: n }, () => 0);
    for (const se of cfg.series) {
      const tot = base.map((b, k) => b + (se.values[k] as number));
      let up = '',
        down = '';
      for (let k = 0; k < n; k++) up += (k ? 'L' : 'M') + f(x(k)) + ' ' + f(y(tot[k] as number));
      for (let k = n - 1; k >= 0; k--) down += 'L' + f(x(k)) + ' ' + f(y(base[k] as number));
      s += `<path d="${up}${down}Z" fill="${se.color}" stroke="var(--panel)" stroke-width="1.5" stroke-linejoin="round"/>`;
      base = tot;
    }
  } else {
    for (const se of cfg.series) {
      let d = '';
      se.values.forEach((v, j) => (d += (j ? 'L' : 'M') + f(x(j)) + ' ' + f(y(v))));
      if (se.area) s += `<path d="${d}L${f(x(se.values.length - 1))} ${f(y(0))}L${f(x(0))} ${f(y(0))}Z" fill="${se.color}" fill-opacity="0.16" stroke="none"/>`;
      s += `<path d="${d}" fill="none" stroke="${se.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"${se.dash ? ' stroke-dasharray="6 5"' : ''}/>`;
    }
  }
  s += `<line class="cross" x1="0" x2="0" y1="${m.t}" y2="${m.t + ih}" stroke="var(--ink2)" stroke-width="1" visibility="hidden"/>`;
  s += `<rect class="hit" x="${m.l}" y="${m.t}" width="${iw}" height="${ih}" fill="transparent"/></svg><div class="tip" hidden></div>`;
  host.innerHTML = s;
  const svg = host.querySelector('svg') as SVGSVGElement,
    cross = host.querySelector('.cross') as SVGLineElement,
    tip = host.querySelector('.tip') as HTMLElement;
  const move = (ev: PointerEvent) => {
    const r = svg.getBoundingClientRect(),
      px = (ev.clientX - r.left) * (W / r.width);
    const j = Math.max(0, Math.min(n - 1, Math.round(((px - m.l) / iw) * (n - 1))));
    cross.setAttribute('x1', String(x(j)));
    cross.setAttribute('x2', String(x(j)));
    cross.setAttribute('visibility', 'visible');
    let h = `<b>${esc(cfg.tipTitle(j))}</b>`;
    const list = stack ? cfg.series.slice().reverse() : cfg.series;
    for (const se of list) {
      const sw = stack
        ? `<i class="box" style="background:${se.color}"></i>`
        : `<i style="border-top-color:${se.color}${se.dash ? ';border-top-style:dashed' : ''}"></i>`;
      h += `<div>${sw}${esc(se.name)}<span class="v">${fmt(se.values[j] as number)}</span></div>`;
    }
    if (stack) h += `<div>Total<span class="v">${fmt(tops[j] as number)}</span></div>`;
    tip.innerHTML = h;
    tip.hidden = false;
    const sx = x(j) * (r.width / W),
      tw = tip.offsetWidth;
    let left = sx + 12;
    if (left + tw > r.width) left = Math.max(0, sx - tw - 12);
    tip.style.left = left + 'px';
  };
  const out = () => {
    cross.setAttribute('visibility', 'hidden');
    tip.hidden = true;
  };
  svg.addEventListener('pointermove', move);
  svg.addEventListener('pointerdown', move);
  svg.addEventListener('pointerleave', out);
}

export function legend(host: HTMLElement, series: readonly Series[], boxes = false): void {
  const list = boxes ? series.slice().reverse() : series;
  host.innerHTML = list
    .map((se) =>
      boxes
        ? `<span><i class="box" style="background:${se.color}"></i>${esc(se.name)}</span>`
        : `<span><i${se.dash ? ' class="dash"' : ''} style="border-top-color:${se.color}"></i>${esc(se.name)}</span>`,
    )
    .join('');
}
