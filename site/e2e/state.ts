// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** Page-state helpers shared by the URL (#30) and settings-file (#48) round-trip tests. */
import { expect, type Page } from '@playwright/test';

export const ready = async (page: Page) => {
  for (const id of ['fixed', 'across', 'recompute']) await expect(page.locator(`#${id}`)).toHaveAttribute('data-bands', 'ready', { timeout: 30_000 });
  // The export's conservative case waits on the same bands.
  await expect(page.locator('#export')).toHaveAttribute('data-ready', 'ready', { timeout: 30_000 });
};

/** Every control's value, the open groups, and the text of every result. */
export const snapshot = (page: Page) =>
  page.evaluate(() => {
    const controls: Record<string, string> = {};
    for (const e of document.querySelectorAll<HTMLInputElement | HTMLSelectElement>('#app input, #app select')) {
      const key = e.id || (e as HTMLInputElement).name;
      if (e instanceof HTMLInputElement && (e.type === 'checkbox' || e.type === 'radio')) controls[e.id] = String(e.checked);
      else controls[key] = e.value;
    }
    const open = [...document.querySelectorAll<HTMLDetailsElement>('details[data-group]')].filter((d) => d.open).map((d) => d.dataset['group']);
    const results = [...document.querySelectorAll<HTMLElement>('.results, #domain-note')].map((e) => e.innerText);
    return { controls, open, results };
  });

/** Sets a random state: preset, every rail control, groups, portfolio rows, tier view. */
export async function randomise(page: Page, seed: number): Promise<void> {
  await page.evaluate((seed) => {
    let a = seed >>> 0;
    const rnd = () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)] as T;
    const fire = (e: Element) => e.dispatchEvent(new Event('input', { bubbles: true }));
    const domain = document.getElementById('domain') as HTMLSelectElement;
    domain.value = pick([...domain.options].map((o) => o.value).filter((v) => v !== 'custom'));
    domain.dispatchEvent(new Event('change'));
    for (const form of ['form-lab', 'form-fixed', 'form-across', 'form-rc', 'form-export']) {
      const f = document.getElementById(form) as HTMLFormElement;
      for (const e of f.querySelectorAll<HTMLInputElement>('input[type=range]')) {
        if (rnd() < 0.4) continue;
        const min = Number(e.min),
          max = Number(e.max),
          step = Number(e.step);
        e.value = String(Number((min + Math.floor(rnd() * ((max - min) / step + 1)) * step).toFixed(6)));
      }
      for (const e of f.querySelectorAll<HTMLSelectElement>('select')) if (rnd() < 0.5) e.value = pick([...e.options].map((o) => o.value));
      for (const e of f.querySelectorAll<HTMLInputElement>('input[type=checkbox]')) if (rnd() < 0.5) e.checked = !e.checked;
      const segs = new Set([...f.querySelectorAll<HTMLInputElement>('input[type=radio]')].map((e) => e.name));
      for (const name of segs) if (rnd() < 0.5) pick([...f.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)]).checked = true;
      fire(f);
    }
    // The on-prem build-up, with figures, half the time.
    if (rnd() < 0.5) {
      (document.getElementById('cmp-build') as HTMLInputElement).checked = true;
      const figs: [string, number][] = [
        ['opRawPerTB', 20 + Math.round(rnd() * 40)],
        ['opUsable', 60 + Math.round(rnd() * 30)],
        ['opRefreshYears', 3 + Math.round(rnd() * 3)],
        ['opHeadroom', Math.round(rnd() * 40)],
        ['opSupportPct', Math.round(rnd() * 15)],
        ['opFteShare', Math.round(rnd() * 50) / 100],
        ['opFteCost', 100000 + Math.round(rnd() * 100) * 1000],
        ['opPowerSpace', Math.round(rnd() * 30)],
      ];
      for (const [id, v] of figs) if (rnd() < 0.9) (document.getElementById(id) as HTMLInputElement).value = String(v);
      fire(document.getElementById('form-lab') as HTMLElement);
    }
    for (const id of ['fxSeed', 'count', 'hours', 'outGB']) {
      const e = document.getElementById(id) as HTMLInputElement;
      e.value = String(id === 'fxSeed' ? 1 + Math.floor(rnd() * 99999) : id === 'hours' ? 0.5 + Math.floor(rnd() * 40) / 2 : 1 + Math.floor(rnd() * 500));
      fire(e);
    }
    if (rnd() < 0.5) {
      const e = document.getElementById('exMonth') as HTMLInputElement;
      e.value = String(1 + Math.floor(rnd() * 150));
      fire(e);
    }
    for (const d of document.querySelectorAll<HTMLDetailsElement>('details[data-group]')) d.open = rnd() < 0.5;
    if (rnd() < 0.5) (document.getElementById('tv-cs') as HTMLInputElement).click();
    if (rnd() < 0.5) (document.getElementById('tm-cost') as HTMLInputElement).click();
  }, seed);
  // Portfolio rows: change a count, remove one, save the current inputs as a row.
  await page.locator('#pf-n-1').fill(String(2 + (seed % 5)));
  await page.getByRole('button', { name: /Remove row 3,/ }).click();
  await page.locator('#pf-save').click();
  await page.locator('#pf-n-0').fill('3');
}
