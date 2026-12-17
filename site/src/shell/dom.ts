// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** Small DOM helpers shared by every section. */

/** The element with this id; throws if the page has none, so a typo fails loudly. */
export function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`no #${id} on the page`);
  return el as T;
}

export function esc(s: unknown): string {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);
}

/** Parses one HTML fragment into its first element. */
export function el<T extends Element = HTMLElement>(html: string): T {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  const first = t.content.firstElementChild;
  if (!first) throw new Error('empty fragment');
  return first as T;
}

/** Offers `text` as a file to save, named `name`; nothing leaves the browser. */
export function download(name: string, text: string, type = 'application/json'): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
