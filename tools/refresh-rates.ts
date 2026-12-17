// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Rates from the AWS Price List bulk offer files (SPEC §5, #23).
 *
 * Reads the us-east-1 offers for AmazonS3, AmazonS3GlacierDeepArchive (and its
 * us-west-2 offer for the second copy) and AWSDataTransfer, streams the AmazonEC2
 * region CSV keeping only the recompute resources' instance types, and writes every
 * rate with its service code, SKU, rate code, usage type, operation, unit, tiers and
 * the offer's publication date and version. No credentials; nothing is cached, and
 * the EC2 CSV (about 300 MB) is read as a stream and never stored.
 *
 * Usage:
 *   npm run rates                         current offers → rates/us-east-1.json
 *   npm run rates -- --as-of 2026-10-15 --ec2-as-of 2026-10-12 --out rates/reference/us-east-1.json
 *
 * With --as-of, each offer is the version whose effective period contains that date,
 * from the offer's version index; this rebuilds the reference artifact's rates (#24).
 * The output depends only on the offer versions read: same versions, same bytes.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { S3_RATE_KEYS, type OfferRef, type RateFile, type RateLine, type S3RateKey } from '../packages/model/src/index.ts';
import {
  EC2_RESOURCES,
  PRICING_HOST,
  REGION,
  S3_LINES,
  assumptionErrors,
  csvMeta,
  ec2Lines,
  parseCsvLine,
  pickLine,
  regionOfferPath,
  stringifyRates,
  versionFor,
  type Offer,
  type VersionIndex,
} from './price-list.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

async function get(path: string): Promise<Response> {
  let last: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(PRICING_HOST + path);
      if (res.ok) return res;
      last = new Error(`${res.status} ${res.statusText} for ${path}`);
      if (res.status < 500) break;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, 2000 * attempt));
  }
  throw last;
}

const getJson = async <T>(path: string): Promise<T> => (await get(path)).json() as Promise<T>;

async function versionOn(serviceCode: string, date: string | undefined): Promise<string> {
  if (!date) return 'current';
  return versionFor(await getJson<VersionIndex>(`/offers/v1.0/aws/${serviceCode}/index.json`), date);
}

/** Streams the EC2 region CSV and returns the metadata and the rows for the resources' instance types. */
async function ec2Rows(path: string) {
  const res = await get(path);
  if (!res.body) throw new Error(`no body for ${path}`);
  const lines = createInterface({ input: Readable.fromWeb(res.body as never), crlfDelay: Infinity });
  const tokens = EC2_RESOURCES.map((r) => `"${r.instanceType}"`);
  const head: string[] = [];
  let header: string[] | undefined;
  const rows: Record<string, string>[] = [];
  let n = 0;
  for await (const raw of lines) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    n++;
    if (head.length < 5) {
      head.push(line);
      continue;
    }
    if (!header) {
      header = parseCsvLine(line);
      continue;
    }
    if (!line.includes('"OnDemand"') || !tokens.some((t) => line.includes(t))) continue;
    const f = parseCsvLine(line);
    if (f.length !== header.length) throw new Error(`EC2 CSV line ${n}: ${f.length} fields, header has ${header.length}`);
    rows.push(Object.fromEntries(header.map((h, i) => [h, f[i] ?? ''])));
  }
  return { meta: csvMeta(head), rows, lines: n };
}

async function main() {
  const { values } = parseArgs({
    options: {
      'as-of': { type: 'string' },
      'ec2-as-of': { type: 'string' },
      out: { type: 'string', default: 'rates/us-east-1.json' },
    },
  });
  const asOf = values['as-of'],
    ec2AsOf = values['ec2-as-of'] ?? asOf;
  const t0 = performance.now();

  // One fetch per offer file; several rates come from each.
  const wanted = new Map<string, { serviceCode: string; region: string }>();
  for (const sel of Object.values(S3_LINES)) wanted.set(`${sel.serviceCode}/${sel.region}`, sel);
  const offers = new Map<string, Offer>();
  const refs: OfferRef[] = [];
  for (const [key, { serviceCode, region }] of wanted) {
    const version = await versionOn(serviceCode, asOf);
    const offer = await getJson<Offer>(regionOfferPath(serviceCode, version, region));
    if (offer.offerCode !== serviceCode) throw new Error(`${key}: offer file says ${offer.offerCode}`);
    if (version !== 'current' && offer.version !== version) throw new Error(`${key}: asked for ${version}, got ${offer.version}`);
    offers.set(key, offer);
    refs.push({ serviceCode, region, version: offer.version, publicationDate: offer.publicationDate, url: regionOfferPath(serviceCode, offer.version, region) });
    console.log(`${key}: version ${offer.version}, published ${offer.publicationDate}`);
  }
  // Built for a past date, a line AWS added later has no product yet: it is left out and
  // listed as absent (#95). In a current build every line must be there.
  const absent: S3RateKey[] = [];
  const s3 = Object.fromEntries(
    S3_RATE_KEYS.flatMap((k) => {
      const sel = S3_LINES[k];
      try {
        return [[k, pickLine(offers.get(`${sel.serviceCode}/${sel.region}`) as Offer, sel)]];
      } catch (e) {
        if (!asOf || !/: 0 products match$/.test(String((e as Error).message))) throw e;
        console.log(`${k}: no ${sel.usageType} line in the ${sel.serviceCode} offer in effect on ${asOf}; left out`);
        absent.push(k);
        return [];
      }
    }),
  ) as Record<S3RateKey, RateLine>;

  const ec2Version = await versionOn('AmazonEC2', ec2AsOf);
  const csvPath = regionOfferPath('AmazonEC2', ec2Version, REGION, 'csv');
  const { meta, rows, lines } = await ec2Rows(csvPath);
  if (meta.offerCode !== 'AmazonEC2') throw new Error(`EC2 CSV says ${meta.offerCode}`);
  if (ec2Version !== 'current' && meta.version !== ec2Version) throw new Error(`EC2: asked for ${ec2Version}, got ${meta.version}`);
  const ec2 = ec2Lines(rows, meta);
  refs.push({ serviceCode: 'AmazonEC2', region: REGION, version: meta.version, publicationDate: meta.publicationDate, url: regionOfferPath('AmazonEC2', meta.version, REGION, 'csv') });
  console.log(`AmazonEC2/${REGION}: version ${meta.version}, published ${meta.publicationDate}; ${lines.toLocaleString('en-US')} CSV lines streamed, ${rows.length} kept`);

  const errs = assumptionErrors(s3);
  if (errs.length) {
    for (const e of errs) console.error(`model assumption no longer holds: ${e}`);
    process.exit(1);
  }

  const file: RateFile = {
    format: 1,
    region: REGION,
    source: `AWS Price List bulk API, ${PRICING_HOST}; written by tools/refresh-rates.ts`,
    ...(asOf ? { asOf: { s3: asOf, ec2: ec2AsOf as string } } : {}),
    offers: refs,
    ...(absent.length ? { absent } : {}),
    s3,
    ec2,
  };
  const out = join(ROOT, values.out);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, stringifyRates(file));
  console.log(`wrote ${values.out}: ${Object.keys(s3).length} S3 rates, ${ec2.length} EC2 prices in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
