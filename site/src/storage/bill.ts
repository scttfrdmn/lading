// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * The bill of lading (SPEC §6.5, #45): the storage section's run as files for spreadsheets
 * and for checking the page's numbers. Each file opens with the scenario's inputs and
 * the publication dates of the rates; then one row per (month, approach, line item),
 * from the model's own line items (lineItems), so the rows add up to the totals the page
 * shows. A second CSV sums them by year.
 *
 * Numbers are rounded (quantities and costs to 6 decimals, rates to 10, the price index
 * to 8) so no float's long fraction reads as a 12-digit account ID (CLAUDE.md rule 1).
 * The files hold no account ID or credential: inputs, preset and offer names, dates.
 */
import { lineItems, type LabResult, type LineItem } from '@lading/model';
import { groupFields, type Group, type Values } from '../shell/fields.ts';

export const BILL_FORMAT = 'lading-bill';

export type BillMeta = {
  made: string;
  /** The page's address with its state. */
  url: string;
  preset: string;
  basePreset: string;
  /** Publication date of each offer the rates come from. */
  offers: { serviceCode: string; region: string; publicationDate: string }[];
  spot: string;
};

type Input = { id: string; label: string; value: number | string | boolean | null };

const round = (x: number, dp: number) => (Number.isFinite(x) ? Math.round(x * 10 ** dp) / 10 ** dp : x);

/** The rail's inputs with their labels; a blank number is null. */
export function billInputs(groups: readonly Group[], v: Values): Input[] {
  return groupFields(groups)
    .filter((f) => f.id in v)
    .map((f) => {
      const x = v[f.id];
      return { id: f.id, label: f.label, value: typeof x === 'number' && Number.isNaN(x) ? null : typeof x === 'number' ? round(x, 6) : (x ?? null) };
    });
}

type Row = { month: number; year: number; approach: string; line: string; unit: string; quantity: number; rate: number; priceIndex: number; discount: number; cost: number; serviceCode: string; usageType: string; operation: string };

function rows(o: Pick<LabResult, 'lines' | 'priceIndex'>): Row[] {
  return lineItems(o).map((x: LineItem) => ({
    month: x.month,
    year: Math.ceil(x.month / 12),
    approach: x.approach,
    line: x.line,
    unit: x.unit,
    quantity: round(x.quantity, 6),
    rate: round(x.rate, 10),
    priceIndex: x.approach === 'campus' ? 1 : round(o.priceIndex[x.month - 1] as number, 8),
    discount: round(x.discount, 6),
    cost: round(x.cost, 6),
    serviceCode: x.serviceCode ?? '',
    usageType: x.usageType ?? '',
    operation: x.operation ?? '',
  }));
}

/** One CSV field: quoted when it holds a comma, quote or line break. */
export function cell(v: string | number | boolean | null): string {
  const s = v === null ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const line = (xs: (string | number | boolean | null)[]) => xs.map(cell).join(',');

/** The preamble every CSV opens with: what it is, the scenario, its inputs and the rate dates. */
function preamble(title: string, m: BillMeta, inputs: readonly Input[]): string[] {
  return [
    line([title]),
    line(['made', m.made]),
    line(['page', m.url]),
    line(['preset', m.preset]),
    line(['values started from', m.basePreset]),
    ...m.offers.map((o) => line(['rates', `${o.serviceCode} ${o.region}`, o.publicationDate])),
    line(['spot snapshot', m.spot]),
    ...inputs.map((x) => line(['input', x.id, x.label, x.value])),
    '',
  ];
}

const MONTH_HEAD = ['month', 'year', 'approach', 'line', 'unit', 'quantity', 'rate', 'price_index', 'discount', 'cost', 'service_code', 'usage_type', 'operation'];

/** Every line item, every month. */
export function billCsv(o: Pick<LabResult, 'lines' | 'priceIndex'>, m: BillMeta, inputs: readonly Input[]): string {
  const out = preamble('lading bill of lading by month', m, inputs);
  out.push(line(MONTH_HEAD));
  for (const r of rows(o)) out.push(line([r.month, r.year, r.approach, r.line, r.unit, r.quantity, r.rate, r.priceIndex, r.discount, r.cost, r.serviceCode, r.usageType, r.operation]));
  return out.join('\r\n') + '\r\n';
}

/** Each line item summed over each year: quantity and cost. */
export function billByYearCsv(o: Pick<LabResult, 'lines' | 'priceIndex'>, m: BillMeta, inputs: readonly Input[]): string {
  const sums = new Map<string, { year: number; approach: string; line: string; unit: string; quantity: number; cost: number }>();
  for (const r of rows(o)) {
    const k = `${r.year}\u0000${r.approach}\u0000${r.line}`;
    const s = sums.get(k) ?? { year: r.year, approach: r.approach, line: r.line, unit: r.unit, quantity: 0, cost: 0 };
    s.quantity += r.quantity;
    s.cost += r.cost;
    sums.set(k, s);
  }
  const out = preamble('lading bill of lading by year', m, inputs);
  out.push(line(['year', 'approach', 'line', 'unit', 'quantity', 'cost']));
  for (const s of sums.values()) out.push(line([s.year, s.approach, s.line, s.unit, round(s.quantity, 6), round(s.cost, 6)]));
  return out.join('\r\n') + '\r\n';
}

/** The same as JSON: the inputs, the rate dates, each approach's total, and the rows. */
export function billJson(o: Pick<LabResult, 'lines' | 'priceIndex'> & Record<string, unknown>, approaches: readonly string[], m: BillMeta, inputs: readonly Input[]): string {
  const r = rows(o);
  const totals = Object.fromEntries(approaches.map((a) => [a, round(r.filter((x) => x.approach === a).reduce((t, x) => t + x.cost, 0), 6)]));
  return (
    JSON.stringify(
      {
        format: BILL_FORMAT,
        version: 1,
        model: 'storage',
        made: m.made,
        page: m.url,
        preset: { picker: m.preset, base: m.basePreset },
        rates: { offers: m.offers, spot: m.spot },
        inputs,
        totals,
        rows: r,
      },
      null,
      1,
    ) + '\n'
  );
}
