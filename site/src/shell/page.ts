// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * The page frame (SPEC §3.1): header with title, lede, basis line and jump links; the
 * preset picker band; the model's sections in order; the footer. A model supplies the
 * content and the shell lays it out in the reference's structure.
 */
import { esc } from './dom.ts';

export type PageSpec = {
  title: string;
  lede: string;
  basis: string;
  /** The "order of magnitude, not an exact bill" line. */
  aside: string;
  jump: { href: string; label: string }[];
  picker: { label: string; options: { id: string; name: string }[]; customLabel: string };
  /** Controls under the picker that act on the whole page, such as saving its settings. */
  actions?: string;
  /** Section markup, in page order. */
  sections: string[];
  /** Lines of the footer; one with an id can be linked to, as the header links the disclaimer. */
  footer: (string | { id: string; html: string })[];
};

export function pageHtml(s: PageSpec): string {
  return `
  <header class="top">
    <h1>${esc(s.title)}</h1>
    <p class="lede">${s.lede}</p>
    <p class="basis" id="basis">${s.basis}</p>
    <p class="lede" style="font-size:14px">${s.aside}</p>
    <nav class="jump" aria-label="Sections">${s.jump.map((j) => `<a href="${j.href}">${esc(j.label)}</a>`).join('')}</nav>
  </header>
  <div class="domain">
    <label for="domain">${esc(s.picker.label)}</label>
    <select id="domain">${s.picker.options.map((o) => `<option value="${esc(o.id)}">${esc(o.name)}</option>`).join('')}<option value="custom">${esc(s.picker.customLabel)}</option></select>
    <p id="domain-note"></p>
    ${s.actions ?? ''}
  </div>
  ${s.sections.join('\n')}
  <footer>${s.footer.map((f) => (typeof f === 'string' ? `<span>${f}</span>` : `<span id="${f.id}">${f.html}</span>`)).join('')}</footer>`;
}
