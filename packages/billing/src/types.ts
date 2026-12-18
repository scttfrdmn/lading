// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** The normalized monthly series every billing format parses to (#51). */

/** What kind of charge a line is. */
export type Charge = 'usage' | 'discount' | 'credit' | 'refund' | 'tax' | 'fee';

/**
 * The formats read:
 * - Cost Explorer's CSV download, grouped by usage type;
 * - a Data Exports file (CUR 2.0), CSV or Parquet, or a legacy CUR file with the same columns;
 * - the eCSV monthly report, which AWS still delivers to S3 for accounts that set it up.
 */
export type BillFormat = 'ce' | 'cur' | 'ecsv';

/** One month of one usage type, summed over every line of the files that bill it. */
export type BillRow = {
  /** 'YYYY-MM', the billing period. */
  month: string;
  charge: Charge;
  /** The service the line was billed under, when the format names one (Cost Explorer does not). */
  serviceCode?: string;
  usageType: string;
  /** The operation, when the format names one (Cost Explorer does not). */
  operation?: string;
  /** In `unit`; 0 where the file carries cost only. */
  quantity: number;
  /** The file's pricing unit, else the caller's unit for the usage type, else ''. */
  unit: string;
  /** Before discounts, in the file's currency: unblended cost, or the eCSV's CostBeforeTax. */
  cost: number;
  /** After discounts, where a Data Exports file has the column (it has it only when the account has a discount). */
  netCost?: number;
};

/** What happened to one file. */
export type FileReport = {
  /** The file name, with any run of 12 digits masked. */
  name: string;
  format?: BillFormat;
  /** What it was read as, e.g. 'Data Exports (CUR 2.0), Parquet'. */
  kind?: string;
  /** Data rows read. */
  read: number;
  /** Rows summed into the series. */
  kept: number;
  /** Rows left out, by reason. */
  left: Record<string, number>;
  /** Why the file was refused, if it was. */
  error?: string;
};

export type BillSeries = {
  /** Sorted by month, then charge, service, usage type, operation and unit. */
  rows: BillRow[];
  /** The months the rows cover, sorted. */
  months: string[];
  files: FileReport[];
  /** Currency codes the files name (Data Exports and the eCSV carry one). */
  currencies: string[];
  /** Values withheld because they looked like an identifier (a 12-digit run, an ARN, an address). */
  withheld: number;
};

export type ParseOptions = {
  /**
   * Keep lines billed under these product codes only (a Data Exports file's
   * line_item_product_code, an eCSV's ProductCode). Cost Explorer files carry no product:
   * filter them in the console. All lines are kept if absent.
   */
  products?: readonly string[];
  /**
   * Units by usage type, for formats that name none (the eCSV, Cost Explorer's cost
   * download). A Region prefix (`USW2-`) is tried off if the full name is not listed.
   */
  units?: Readonly<Record<string, string>>;
};

/** A file as the parser takes it: a File in the browser, a Blob in tests. */
export type BillInput = { name: string; blob: Blob; lastModified?: number };
