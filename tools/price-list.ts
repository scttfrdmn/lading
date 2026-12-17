// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Reading AWS Price List bulk offer files (SPEC §5, #23): which line each model rate
 * comes from, how a line is picked out of an offer, and how the EC2 CSV is filtered.
 * No network here; tools/refresh-rates.ts fetches and calls these.
 */
import type { Ec2Line, RateFile, RateLine, RateTier, S3RateKey } from '../packages/model/src/index.ts';
import { S3_RATE_KEYS } from '../packages/model/src/index.ts';

export const PRICING_HOST = 'https://pricing.us-east-1.amazonaws.com';
export const REGION = 'us-east-1';
/** Region of the second copy ("another Region", in Deep Archive). Transfer there is $0.02/GB, as the reference has. */
export const REPLICA_REGION = 'us-west-2';

/** How one rate is found in an offer file: exactly one product must match. */
export type LineSelector = {
  serviceCode: string;
  region: string;
  usageType: string;
  /** If given, the product's operation must equal it ('' for none). */
  operation?: string;
  /** Tiered lines may have several price dimensions; others must have exactly one. */
  tiered?: boolean;
};

const s3 = (usageType: string, operation?: string, tiered?: boolean): LineSelector => ({
  serviceCode: 'AmazonS3',
  region: REGION,
  usageType,
  ...(operation !== undefined ? { operation } : {}),
  ...(tiered ? { tiered } : {}),
});
const gda = (usageType: string, operation?: string, region = REGION): LineSelector => ({
  serviceCode: 'AmazonS3GlacierDeepArchive',
  region,
  usageType,
  ...(operation !== undefined ? { operation } : {}),
});

/**
 * The Price List line behind each rate the model or the page uses (the reference's
 * RATE table, plus the lines its line items name). Deep Archive has its own service
 * code, AmazonS3GlacierDeepArchive, with a standalone storage line; the reference read
 * the rate from the Intelligent-Tiering Deep Archive Access line (itDaa), which is kept
 * for the comparison. Inter-Region transfer is in AWSDataTransfer: the AmazonS3 offer
 * only carries the S3 RTC and Multi-Region Access Point transfer lines.
 */
export const S3_LINES: Record<S3RateKey, LineSelector> = {
  std: s3('TimedStorage-ByteHrs', undefined, true),
  itFa: s3('TimedStorage-INT-FA-ByteHrs', undefined, true),
  ia: s3('TimedStorage-INT-IA-ByteHrs'),
  aia: s3('TimedStorage-INT-AIA-ByteHrs'),
  gir: s3('TimedStorage-GIR-ByteHrs'),
  da: gda('TimedStorage-GDA-ByteHrs'),
  itAa: s3('TimedStorage-INT-AA-ByteHrs'),
  itDaa: s3('TimedStorage-INT-DAA-ByteHrs'),
  gfr: s3('TimedStorage-GlacierByteHrs'),
  zia: s3('TimedStorage-ZIA-ByteHrs'),
  xz: s3('TimedStorage-XZ-ByteHrs'),
  // Quoted on the reference sheet (#87), as are itAa above; the model does not use these.
  sia: s3('TimedStorage-SIA-ByteHrs'),
  girRet: s3('Retrieval-GIR'),
  iaRet: s3('Retrieval-SIA'),
  ziaRet: s3('Retrieval-ZIA'),
  xzRet: s3('Retrieval-XZ'),
  gfrRet: s3('Standard-Retrieval-Bytes', 'RestoreObject'),
  gfrRetBulk: s3('Bulk-Retrieval-Bytes', 'RestoreObject'),
  daRet: gda('Standard-Retrieval-Bytes', 'DeepArchiveRestoreObject'),
  daRetBulk: gda('Bulk-Retrieval-Bytes', 'DeepArchiveRestoreObject'),
  mon: s3('Monitoring-Automation-INT'),
  putStd: s3('Requests-Tier1'),
  putIt: s3('Requests-INT-Tier1'),
  getStd: s3('Requests-Tier2'),
  putGir: s3('Requests-GIR-Tier1'),
  toDa: gda('Requests-Tier3', 'S3-GDATransition'),
  xfer: { serviceCode: 'AWSDataTransfer', region: REGION, usageType: 'USE1-USW2-AWS-Out-Bytes' },
  replicaDa: gda('USW2-TimedStorage-GDA-ByteHrs', undefined, REPLICA_REGION),
  // calculator.aws adds this line to xfer for transfer to US West (Oregon) (#37, #95).
  xferMpr: { serviceCode: 'AWSDataTransfer', region: REGION, usageType: 'USE1-USW2-MultipathResilience-Out-Bytes' },
  // S3 Standard in the second copy's Region: the calculator prices Deep Archive's 8 KB per-object overhead at it (#93, #95).
  replicaStd: { serviceCode: 'AmazonS3', region: REPLICA_REGION, usageType: 'USW2-TimedStorage-ByteHrs', tiered: true },
};

/** Recompute resources, in the reference's order; the first is the weighting base. */
export const EC2_RESOURCES: readonly { id: string; name: string; per: 'vCPU' | 'GPU'; instanceType: string }[] = [
  { id: 'c8g', name: 'Graviton4 vCPU (c8g)', per: 'vCPU', instanceType: 'c8g.16xlarge' },
  { id: 'c7g', name: 'Graviton3 vCPU (c7g)', per: 'vCPU', instanceType: 'c7g.16xlarge' },
  { id: 'hpc7g', name: 'Graviton3 HPC vCPU (hpc7g)', per: 'vCPU', instanceType: 'hpc7g.16xlarge' },
  { id: 'm9g', name: 'Graviton5 vCPU (m9g)', per: 'vCPU', instanceType: 'm9g.16xlarge' },
  { id: 'c8i', name: 'Intel vCPU (c8i)', per: 'vCPU', instanceType: 'c8i.16xlarge' },
  { id: 'c8a', name: 'AMD vCPU (c8a)', per: 'vCPU', instanceType: 'c8a.16xlarge' },
  { id: 'l4', name: 'NVIDIA L4 GPU (g6)', per: 'GPU', instanceType: 'g6.xlarge' },
  { id: 'l40s', name: 'NVIDIA L40S GPU (g6e)', per: 'GPU', instanceType: 'g6e.xlarge' },
  { id: 'rtx', name: 'RTX PRO 6000 GPU (g7e)', per: 'GPU', instanceType: 'g7e.2xlarge' },
  { id: 'h100', name: 'NVIDIA H100 GPU (p5)', per: 'GPU', instanceType: 'p5.48xlarge' },
  { id: 'h200', name: 'NVIDIA H200 GPU (p5en)', per: 'GPU', instanceType: 'p5en.48xlarge' },
  { id: 'b200', name: 'NVIDIA B200 GPU (p6-b200)', per: 'GPU', instanceType: 'p6-b200.48xlarge' },
];

/** The slice of an offer file (formatVersion v1.0, JSON) that is read. */
export type Offer = {
  offerCode: string;
  version: string;
  publicationDate: string;
  products: Record<string, { sku: string; productFamily?: string; attributes: Record<string, string> }>;
  terms: {
    OnDemand?: Record<
      string,
      Record<
        string,
        {
          priceDimensions: Record<
            string,
            { rateCode: string; description: string; beginRange: string; endRange: string; unit: string; pricePerUnit: { USD?: string } }
          >;
        }
      >
    >;
  };
};

/** A version index file (`/offers/v1.0/aws/{code}/index.json`). */
export type VersionIndex = {
  versions: Record<string, { versionEffectiveBeginDate: string; versionEffectiveEndDate: string; offerVersionUrl: string }>;
};

/** The offer version whose effective period contains `date` (YYYY-MM-DD). */
export function versionFor(index: VersionIndex, date: string): string {
  const t = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(t)) throw new Error(`bad date ${date}`);
  const hits = Object.entries(index.versions).filter(([, v]) => {
    const b = Date.parse(v.versionEffectiveBeginDate);
    const e = v.versionEffectiveEndDate ? Date.parse(v.versionEffectiveEndDate) : Infinity;
    return b <= t && t < e;
  });
  if (hits.length !== 1) throw new Error(`${hits.length} offer versions in effect on ${date}`);
  return (hits[0] as [string, unknown])[0];
}

export function regionOfferPath(serviceCode: string, version: string, region: string, ext: 'json' | 'csv' = 'json'): string {
  return `/offers/v1.0/aws/${serviceCode}/${version}/${region}/index.${ext}`;
}

const num = (s: string, what: string): number => {
  const v = Number(s);
  if (!Number.isFinite(v)) throw new Error(`${what}: not a number: ${s}`);
  return v;
};

/** Picks one on-demand line from an offer; throws unless exactly one product matches. */
export function pickLine(offer: Offer, sel: LineSelector): RateLine {
  const what = `${sel.serviceCode} ${sel.region} ${sel.usageType}${sel.operation !== undefined ? ` op=${sel.operation}` : ''}`;
  const skus = Object.values(offer.products).filter(
    (p) => p.attributes.usagetype === sel.usageType && (sel.operation === undefined || (p.attributes.operation ?? '') === sel.operation),
  );
  if (skus.length !== 1) throw new Error(`${what}: ${skus.length} products match`);
  const product = skus[0] as Offer['products'][string];
  const terms = Object.values(offer.terms.OnDemand?.[product.sku] ?? {});
  if (terms.length !== 1) throw new Error(`${what}: ${terms.length} on-demand terms`);
  const dims = Object.values((terms[0] as (typeof terms)[number]).priceDimensions)
    .map((d) => ({
      from: num(d.beginRange, what),
      to: d.endRange === 'Inf' ? null : num(d.endRange, what),
      price: num(d.pricePerUnit.USD ?? '', what),
      rateCode: d.rateCode,
      unit: d.unit,
      description: d.description,
    }))
    .sort((a, b) => a.from - b.from);
  if (!dims.length) throw new Error(`${what}: no price dimensions`);
  if (!sel.tiered && dims.length !== 1) throw new Error(`${what}: ${dims.length} price dimensions on an untiered line`);
  dims.forEach((d, i) => {
    const next = dims[i + 1];
    if (i === 0 && d.from !== 0) throw new Error(`${what}: first tier starts at ${d.from}`);
    if (next ? d.to !== next.from : d.to !== null) throw new Error(`${what}: tiers are not contiguous`);
    if (d.unit !== (dims[0] as (typeof dims)[number]).unit) throw new Error(`${what}: mixed units`);
  });
  const first = dims[0] as (typeof dims)[number];
  const tiers: RateTier[] = dims.map(({ from, to, price, rateCode }) => ({ from, to, price, rateCode }));
  return {
    serviceCode: sel.serviceCode,
    region: sel.region,
    sku: product.sku,
    usageType: sel.usageType,
    operation: product.attributes.operation ?? '',
    unit: first.unit,
    description: first.description.trim(),
    tiers,
    publicationDate: offer.publicationDate,
    version: offer.version,
  };
}

/** Splits one CSV record (RFC 4180 quoting, as the Price List writes it). */
export function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let i = 0;
  const n = line.length;
  for (;;) {
    let field = '';
    if (line[i] === '"') {
      i++;
      for (;;) {
        const q = line.indexOf('"', i);
        if (q < 0) throw new Error('unterminated quoted field');
        field += line.slice(i, q);
        i = q + 1;
        if (line[i] === '"') {
          field += '"';
          i++;
        } else break;
      }
    } else {
      const c = line.indexOf(',', i);
      const end = c < 0 ? n : c;
      field = line.slice(i, end);
      i = end;
    }
    out.push(field);
    if (i >= n) return out;
    if (line[i] !== ',') throw new Error(`unexpected character after field at ${i}`);
    i++;
  }
}

/** The metadata lines before the EC2 CSV's header. */
export type CsvMeta = { publicationDate: string; version: string; offerCode: string };

export function csvMeta(lines: readonly string[]): CsvMeta {
  const kv = Object.fromEntries(lines.map((l) => parseCsvLine(l) as [string, string]));
  const publicationDate = kv['Publication Date'],
    version = kv['Version'],
    offerCode = kv['OfferCode'];
  if (!publicationDate || !version || !offerCode) throw new Error('EC2 CSV: missing metadata lines');
  return { publicationDate, version, offerCode };
}

/** On-demand Linux, shared tenancy, no pre-installed software, as most research runs are. */
export function isPlainOnDemand(row: Record<string, string>): boolean {
  return (
    row['TermType'] === 'OnDemand' &&
    row['MarketOption'] === 'OnDemand' &&
    row['Tenancy'] === 'Shared' &&
    row['Operating System'] === 'Linux' &&
    row['Pre Installed S/W'] === 'NA' &&
    row['License Model'] === 'No License required' &&
    row['CapacityStatus'] === 'Used' &&
    row['Unit'] === 'Hrs'
  );
}

/** Turns the matching CSV rows into one Ec2Line per resource; throws unless each has exactly one row. */
export function ec2Lines(rows: readonly Record<string, string>[], meta: CsvMeta, region = REGION): Ec2Line[] {
  return EC2_RESOURCES.map((r) => {
    const hits = rows.filter((x) => x['Instance Type'] === r.instanceType && isPlainOnDemand(x));
    if (hits.length !== 1) throw new Error(`AmazonEC2 ${region} ${r.instanceType}: ${hits.length} on-demand rows`);
    const x = hits[0] as Record<string, string>;
    const count = num(x[r.per === 'GPU' ? 'GPU' : 'vCPU'] ?? '', `${r.instanceType} ${r.per}`);
    if (!(count > 0)) throw new Error(`${r.instanceType}: ${r.per} count ${count}`);
    return {
      id: r.id,
      name: r.name,
      per: r.per,
      instanceType: r.instanceType,
      count,
      serviceCode: 'AmazonEC2',
      region,
      sku: x['SKU'] ?? '',
      rateCode: x['RateCode'] ?? '',
      usageType: x['usageType'] ?? '',
      operation: x['operation'] ?? '',
      unit: x['Unit'] ?? '',
      price: num(x['PricePerUnit'] ?? '', r.instanceType),
      publicationDate: meta.publicationDate,
      version: meta.version,
    };
  });
}

/**
 * Checks that the model's simplifications still hold on these rates. Each is a place
 * where the model prices one line with another's rate, as the reference does; when one
 * fails, the model has to change before the rates can be used.
 */
export function assumptionErrors(s3rates: Record<S3RateKey, RateLine>): string[] {
  const errs: string[] = [];
  const sameTiers = (a: S3RateKey, b: S3RateKey) =>
    JSON.stringify(s3rates[a].tiers.map((t) => [t.from, t.to, t.price])) ===
    JSON.stringify(s3rates[b].tiers.map((t) => [t.from, t.to, t.price]));
  if (!sameTiers('itFa', 'std')) errs.push('Intelligent-Tiering Frequent Access tiers differ from S3 Standard; the model prices IT Frequent with the Standard tiers');
  for (const [k, u] of [['std', 'GB-Mo'], ['ia', 'GB-Mo'], ['aia', 'GB-Mo'], ['gir', 'GB-Mo'], ['da', 'GB-Mo'], ['replicaDa', 'GB-Mo'], ['girRet', 'GB'], ['daRet', 'GB'], ['xfer', 'GB'], ['mon', 'Objects'], ['putStd', 'Requests'], ['putIt', 'Requests'], ['putGir', 'Requests']] as const)
    if (s3rates[k].unit !== u) errs.push(`${k}: unit ${s3rates[k].unit}, the model expects ${u}`);
  return errs;
}

/** Stable serialisation: the same offers always give the same bytes. */
export function stringifyRates(file: RateFile): string {
  const ordered: RateFile = {
    format: file.format,
    region: file.region,
    source: file.source,
    ...(file.asOf ? { asOf: file.asOf } : {}),
    offers: [...file.offers].sort((a, b) => `${a.serviceCode}/${a.region}`.localeCompare(`${b.serviceCode}/${b.region}`)),
    ...(file.absent?.length ? { absent: S3_RATE_KEYS.filter((k) => file.absent?.includes(k)) } : {}),
    s3: Object.fromEntries(S3_RATE_KEYS.filter((k) => k in file.s3).map((k) => [k, file.s3[k]])) as RateFile['s3'],
    ec2: file.ec2,
  };
  return JSON.stringify(ordered, null, 2) + '\n';
}
