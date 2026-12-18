// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * "Rates and assumptions" and "Tools the figures assume" (SPEC §3.1 items 7, 8): the
 * reference's reference sheet, with its S3 and compute tables generated from
 * rates/us-east-1.json and its prose from site/content. Every price in the prose is a
 * token filled here from the rate file, so the sheet moves with the rates.
 */
import { CARGOSHIP_CHUNK_MB, rewarm, type RateFile } from '@lading/model';
import { contentSection, renderContent, type ContentContext } from '../shell/content.ts';
import { esc } from '../shell/dom.ts';
import { longDate, num, tb } from '../shell/format.ts';
import methodologyMd from '../../content/methodology.md?raw';
import toolsMd from '../../content/tools.md?raw';
import { rateFile, rates, RESOURCES, spot } from './data.ts';

type S3Key = keyof RateFile['s3'];

/** A price as the sheet writes it: whole dollars from $10, cents from $1, else four significant figures. */
export function usd(v: number, sig = 4): string {
  if (v === 0) return '$0';
  if (v >= 10) return '$' + num(Math.round(v));
  if (v >= 1) return '$' + v.toFixed(2);
  return '$' + v.toLocaleString('en-US', { maximumSignificantDigits: sig });
}
const pct = (v: number) => num(v * 100) + '%';
const price = (k: S3Key, tier = 0) => rateFile.s3[k].tiers[tier]?.price ?? NaN;

/** Every token the content may use: each line's tiers, per 1,000 and per TB, and the figures derived from them. */
export function sheetTokens(): Record<string, string> {
  const t: Record<string, string> = {};
  for (const [k, line] of Object.entries(rateFile.s3)) {
    t[k] = usd(line.tiers[0]?.price ?? NaN);
    line.tiers.forEach((x, i) => (t[`${k}@${i + 1}`] = usd(x.price)));
    t[`${k}*1000`] = usd((line.tiers[0]?.price ?? NaN) * 1000);
    t[`${k}*1024`] = usd((line.tiers[0]?.price ?? NaN) * 1024);
  }
  const st = rateFile.s3.std.tiers;
  const from = (i: number) => (st[i]?.from ?? NaN) / 1024;
  t['tier2'] = tb(from(1));
  t['tier3'] = tb(from(2));
  t['tier2to3'] = tb(from(2) - from(1));
  t['rewarm'] = usd(rewarm(rates), 2);
  // One GET per 100 MB file over a TB read.
  t['getPerTB100MB'] = usd(((1024 * 1024) / 100) * price('getStd'), 2);
  t['ziaOverGir'] = num(price('zia') / price('gir'), 1);
  // Reads a year at which One Zone-IA's lower retrieval fee pays for its higher storage.
  t['ziaReads'] = num(((price('zia') - price('gir')) * 12) / (price('girRet') - price('ziaRet')), 1);
  t['gfrSaving'] = pct((price('gir') - price('gfr')) / price('gir'));
  t['daShareOfGfr'] = pct(price('da') / price('gfr'));
  t['chunkMB'] = `${CARGOSHIP_CHUNK_MB} MB`;
  return t;
}

const src = (k: S3Key) => {
  const l = rateFile.s3[k];
  return `<br><small><code>${esc(l.usageType)}</code>${l.operation ? ` <code>${esc(l.operation)}</code>` : ''}</small>`;
};
const yr = (v: number) => usd(v * 1024 * 12);

/** The S3 table: each class or tier, a TB for a year, retrieval and minimum, then the request lines and the offers. */
export function s3Table(): string {
  const st = rateFile.s3.std.tiers;
  const tok = sheetTokens();
  type Row = [label: string, key: S3Key, retrieval: string, minimum: string];
  const rows: Row[] = [
    [`S3 Standard (first ${tok['tier2']}; ${usd(st[1]?.price ?? NaN)} to ${tok['tier3']}, ${usd(st[2]?.price ?? NaN)} above)`, 'std', 'none', 'none'],
    ['Intelligent-Tiering: Frequent', 'itFa', 'none', 'none'],
    ['Intelligent-Tiering: Infrequent (30 days)', 'ia', 'none', 'none'],
    ['Intelligent-Tiering: Archive Instant (90 days)', 'aia', 'none', 'none'],
    ['Glacier Instant Retrieval', 'gir', usd(price('girRet')), '90 days'],
    ['Glacier Deep Archive', 'da', `${usd(price('daRet'))} std<br>${usd(price('daRetBulk'))} bulk`, '180 days'],
    ['Standard-IA (not modeled)', 'sia', usd(price('iaRet')), '30 days'],
    ['One Zone-IA (not modeled)', 'zia', usd(price('ziaRet')), '30 days'],
    ['Glacier Flexible Retrieval (not modeled)', 'gfr', `${usd(price('gfrRet'))} std<br>${usd(price('gfrRetBulk'))} bulk`, '90 days'],
    ['Intelligent-Tiering: Archive Access, opt-in (90 days; not modeled)', 'itAa', 'none', 'none'],
    ['Intelligent-Tiering: Deep Archive Access, opt-in (180 days; not modeled)', 'itDaa', 'none', 'none'],
    ['Express One Zone (not modeled)', 'xz', usd(price('xzRet')), 'none'],
  ];
  const body = rows
    .map(([label, k, ret, min]) => `<tr data-rate="${k}"><td>${esc(label)}${src(k)}</td><td class="r">${usd(price(k))}</td><td class="r">${yr(price(k))}</td><td class="r">${ret}</td><td class="r">${min}</td></tr>`)
    .join('');
  const wide = (label: string, text: string) => `<tr><td>${label}</td><td class="wide" colspan="4">${text}</td></tr>`;
  const offers = rateFile.offers
    .filter((o) => o.serviceCode !== 'AmazonEC2')
    .map((o) => `${esc(o.serviceCode)} ${esc(o.region)}, published ${longDate(o.publicationDate)}`)
    .join('; ');
  return (
    `<div class="scroll"><table id="s3-table"><thead><tr><th>Class or tier</th><th class="r">$/GB-month</th><th class="r">1 TB for a year</th><th class="r">Retrieval/GB</th><th class="r">Minimum</th></tr></thead><tbody>${body}` +
    wide('Intelligent-Tiering monitoring', `${tok['mon*1000']} per 1,000 objects a month`) +
    wide(
      'Requests',
      `${tok['putStd*1000']} per 1,000 uploads to Standard, ${tok['putIt*1000']} to Intelligent-Tiering; ${tok['putGir*1000']} per 1,000 to Glacier Instant Retrieval; ${tok['toDa*1000']} per 1,000 lifecycle transitions to Deep Archive; ${tok['getStd*1000']} per 1,000 GETs`,
    ) +
    wide('Second copy', `Deep Archive in US West (Oregon) ${tok['replicaDa']} per GB-month, with each object’s 8 KB of overhead at US West (Oregon) Standard, ${tok['replicaStd']}; inter-Region transfer ${tok['xfer']} per GB`) +
    wide('Source', `AWS Price List offers: ${offers}`) +
    `</tbody></table></div>`
  );
}

/** The compute table: on-demand and Spot per vCPU- or GPU-hour, and the weight against the first resource. */
export function ec2Table(): string {
  const base = RESOURCES[0]?.od ?? NaN;
  const f = (v: number | null) => (v === null ? 'none' : '$' + (v < 1 ? v.toFixed(4) : v.toFixed(2)));
  const body = RESOURCES.map((r) => {
    const line = rateFile.ec2.find((e) => e.id === r.id);
    const w = r.od / base;
    const sub = line ? `<br><small><code>${esc(line.instanceType)}</code> ÷ ${line.count} ${r.unit}s</small>` : '';
    return `<tr data-resource="${esc(r.id)}"><td>${esc(r.name)}${sub}</td><td class="r">${f(r.od)}</td><td class="r">${f(r.spot)}</td><td class="r">${w < 10 ? w.toFixed(2) : Math.round(w)}</td></tr>`;
  }).join('');
  const ec2 = rateFile.offers.find((o) => o.serviceCode === 'AmazonEC2');
  const spotSrc = spot.source.split(' (')[0] ?? spot.source;
  return (
    `<div class="scroll"><table id="ec2-table"><thead><tr><th>Resource</th><th class="r">On demand/hr</th><th class="r">Spot/hr</th><th class="r">Weight</th></tr></thead><tbody>${body}` +
    `<tr><td>Source</td><td class="wide" colspan="3">On demand: AWS Price List, AmazonEC2 ${esc(ec2?.region ?? '')}, published ${ec2 ? longDate(ec2.publicationDate) : 'n/a'}, Linux, shared tenancy, no pre-installed software. Spot: snapshot of ${longDate(spot.asOf)}, ${esc(spotSrc)}.</td></tr>` +
    `</tbody></table></div>`
  );
}

export function sheetContext(): ContentContext {
  return { tokens: sheetTokens(), blocks: { 's3-table': s3Table(), 'ec2-table': ec2Table() } };
}

/** Both sections, in page order. */
export function contentSections(): string[] {
  return [contentSection('assumptions', renderContent(methodologyMd, sheetContext())), contentSection('tools', renderContent(toolsMd, { tokens: {} }))];
}

/** The content files as written, for the tests. */
export const CONTENT = { methodology: methodologyMd, tools: toolsMd };
