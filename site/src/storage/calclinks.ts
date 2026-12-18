// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * "Open in AWS Pricing Calculator" beside the summary sentence (SPEC §6.2, #40). For a
 * preset as it opens, the line links its pre-built estimates from site/calc-links.json:
 * the run rate at the base case, one per approach. It shows a link only when the page's
 * own estimate would type exactly what that link was made from. Otherwise it points to
 * the export, which builds the estimate from whatever the rail holds.
 */
import { EXPORT_APPROACHES, labEstimate, linkFor, type CalcLink, type CalcLinks, type ExportApproach } from '@lading/calc';
import { scenarioParams, type LabScenario } from '@lading/model';
import linksJson from '../../calc-links.json';
import { esc } from '../shell/dom.ts';
import { longDate, num } from '../shell/format.ts';
import { rateFile } from './data.ts';

export const CALC_LINKS = linksJson as unknown as CalcLinks;
const NAMES: Record<ExportApproach, string> = { std: 'S3 Standard', it: 'Intelligent-Tiering', cs: 'CargoShip archives' };

/** The pre-built links that match the page as it stands, by approach. */
export function matchingLinks(preset: string, s: LabScenario, links: CalcLinks = CALC_LINKS): { approach: ExportApproach; link: CalcLink; month: number }[] {
  if (preset === 'custom' || !links.links.some((l) => l.preset === preset)) return [];
  const params = scenarioParams(s, s.lab);
  return EXPORT_APPROACHES.flatMap((approach) => {
    const e = labEstimate({ preset, approach, shape: 'run-rate', case: 'base', params, priceChange: s.priceChange.base / 100 }, rateFile);
    const link = linkFor(links, preset, e);
    return link ? [{ approach, link, month: e.month ?? 0 }] : [];
  });
}

export function calcLinksHtml(preset: string, s: LabScenario, links: CalcLinks = CALC_LINKS): string {
  const found = matchingLinks(preset, s, links);
  if (!found.length)
    return 'No pre-built AWS Pricing Calculator estimate matches these inputs; <a href="#export">the export</a> builds one from them.';
  const a = found.map((f) => `<a href="${esc(f.link.url)}" target="_blank" rel="noopener noreferrer" data-approach="${f.approach}">${NAMES[f.approach]}</a>`).join(' · ');
  const made = [...new Set(found.map((f) => f.link.made))].sort().map(longDate).join(', ');
  const month = found[0]?.month ?? 0;
  return `Open in AWS Pricing Calculator: ${a}. Each is this preset’s month ${num(month)} at list price, the run rate the calculator shows, saved on ${esc(made)} at that day’s prices. <a href="#export">The export</a> says how its figure differs from the totals here.`;
}
