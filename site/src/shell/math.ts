// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * "Show the math" toggles (SPEC §3.2, §4.2): a closed <details> under a figure that
 * opens on the working behind it. Results re-render on every input, so the toggles
 * remember which ones a reader has open and stay open across renders. Nothing here
 * knows what the working says.
 */
const open = new Set<string>();
let listening = false;

/** A toggle with a stable id; it renders open if the reader left it open. */
export function mathHtml(id: string, body: string, label = 'Show the math'): string {
  if (!listening) {
    listening = true;
    document.addEventListener(
      'toggle',
      (e) => {
        const d = e.target;
        if (!(d instanceof HTMLDetailsElement) || !d.classList.contains('math')) return;
        const k = d.dataset['math'] ?? '';
        if (d.open) open.add(k);
        else open.delete(k);
      },
      true,
    );
  }
  const live = document.querySelector<HTMLDetailsElement>(`details.math[data-math="${id}"]`);
  const isOpen = live ? live.open : open.has(id);
  return `<details class="math" data-math="${id}"${isOpen ? ' open' : ''}><summary>${label}</summary><div class="math-body">${body}</div></details>`;
}
