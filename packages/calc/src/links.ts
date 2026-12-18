// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * The pre-built calculator.aws estimates behind the site's "Open in AWS Pricing
 * Calculator" link (SPEC §6.2, #40). By the decision on #2, only the run rate × base
 * case is published: each preset × {std, it, cs}, 24 links, in site/calc-links.json.
 * A link is re-made only when what is typed into the calculator changes, or when the
 * figure lading expects the calculator to show moves (after a rate change): a shared
 * estimate keeps the prices of the day it was saved (measured 2026-12-17, #40).
 */
import type { CalcEstimate, ExportApproach } from './estimate.ts';

export const LINKS_FORMAT = 'lading-calc-links';
export const SITE_URL = 'https://scttfrdmn.github.io/lading/';

export type CalcLink = {
  preset: string;
  approach: ExportApproach;
  /** The shared estimate: https://calculator.aws/#/estimate?id=… */
  url: string;
  /** typedFingerprint of the estimate it was made from. */
  inputs: string;
  /** The monthly figure the shared estimate shows, USD, read back from the link. */
  monthly: number;
  /** What lading expected the calculator to show when the link was made, USD a month. */
  expected: number;
  /** When it was shared; when its figure was last read back from the link. */
  made: string;
  checked: string;
};
export type CalcLinks = { format: typeof LINKS_FORMAT; version: 1; links: CalcLink[] };

/** FNV-1a, 32 bits, from a chosen offset basis. */
function fnv(s: string, basis: number): number {
  let h = basis >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/**
 * A short fingerprint of what is typed into calculator.aws: the estimate's name, its
 * groups, and each service's Region, switches and values. It leaves out the description,
 * which carries the page URL and so differs between visits to one state. Two 32-bit
 * hashes in base 36, joined by a hyphen, so no run of 12 digits can occur.
 */
export function typedFingerprint(e: Pick<CalcEstimate, 'name' | 'groups'>): string {
  const typed = JSON.stringify([e.name, e.groups.map((g) => [g.name, g.services.map((s) => [s.key, s.region, s.features, s.values.map((v) => [v.section, v.field, v.nth ?? 0, v.value])])])]);
  return `${fnv(typed, 0x811c9dc5).toString(36)}-${fnv(typed, 0x01000193).toString(36)}`;
}

/** The page a preset opens on, for the estimate's description. */
export const presetUrl = (preset: string, first: string) => (preset === first ? SITE_URL : `${SITE_URL}?p=${encodeURIComponent(preset)}`);

/** The pre-built link for an estimate, if one was made from exactly these inputs. */
export function linkFor(links: Pick<CalcLinks, 'links'>, preset: string, e: Pick<CalcEstimate, 'name' | 'groups' | 'approach'>): CalcLink | undefined {
  const fp = typedFingerprint(e);
  return links.links.find((l) => l.preset === preset && l.approach === e.approach && l.inputs === fp);
}
