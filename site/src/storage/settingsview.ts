// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** The settings file's controls and the report shown after a file is loaded (#48). */
import { esc } from '../shell/dom.ts';
import { longDate, money, num } from '../shell/format.ts';
import { LAB } from './lab.ts';
import type { ImportReport } from './settings.ts';

export const SETTINGS_HTML = `
  <div class="settings" id="settings">
    <button type="button" class="chip" id="settings-save">Download settings</button>
    <button type="button" class="chip" id="settings-load">Load settings…</button>
    <input type="file" id="settings-file" accept=".json,application/json" aria-label="Settings file to load" hidden>
    <small>Every input, open group, portfolio row and band setting as a JSON file, with the rate dates it was made against.</small>
  </div>
  <div class="settings-note" id="settings-note" role="status" aria-live="polite"></div>`;

const date = (iso: string) => (/^\d{4}-\d{2}-\d{2}/.test(iso) ? longDate(iso) : esc(iso));
const nameOf = (k: string) => LAB.find((L) => L.k === k)?.short ?? k;

/** What loading a file did: migration, older rates and the totals they moved, and anything left out. */
export function reportHtml(r: ImportReport, now: Record<string, number>, lead = 'Loaded the settings'): string {
  const parts: string[] = [];
  parts.push(`<p><b>${esc(lead)}${r.made ? ` made on ${date(r.made)}` : ''}.</b>${r.migratedFrom === null ? '' : ` The file was version ${r.migratedFrom} and has been brought up to date.`}</p>`);
  const moved = Object.keys(r.totals).filter((k) => k in now && Math.abs((now[k] as number) - (r.totals[k] as number)) >= 0.5);
  if (r.rates.length) {
    parts.push(
      `<p>They were made against other rates than this page has: ${r.rates.map((c) => `${esc(c.what)} ${date(c.was)}, now ${date(c.now)}`).join('; ')}.${moved.length ? ' The totals under current rates:' : ' No total moved.'}</p>`,
    );
  } else if (moved.length) parts.push('<p>The rates are the same, but the model has changed since; the totals now:</p>');
  if (moved.length || (r.rates.length && Object.keys(r.totals).length)) {
    const keys = Object.keys(r.totals).filter((k) => k in now);
    const rows = keys
      .map((k) => {
        const a = r.totals[k] as number,
          b = now[k] as number;
        const d = a === 0 ? '' : `${b >= a ? '+' : ''}${num(((b - a) / a) * 100, 1)}%`;
        return `<tr><td>${esc(nameOf(k))}</td><td class="r">${money(a)}</td><td class="r">${money(b)}</td><td class="r">${d}</td></tr>`;
      })
      .join('');
    parts.push(`<div class="scroll"><table id="settings-totals"><thead><tr><th>Approach</th><th class="r">When saved</th><th class="r">Now</th><th class="r">Change</th></tr></thead><tbody>${rows}</tbody></table></div>`);
  }
  if (r.unknown.length) parts.push(`<p>Not recognised, and ignored: ${r.unknown.map((u) => `<code>${esc(u)}</code>`).join(', ')}.</p>`);
  if (r.rejected.length) parts.push(`<p>Not accepted:</p><ul>${r.rejected.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`);
  return parts.join('');
}
