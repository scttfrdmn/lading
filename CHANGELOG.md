# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/) on 0.x.

## [0.1.0] - Unreleased

### Added

- Repo scaffold: npm workspaces (`packages/model`, `site`), TypeScript strict,
  ESLint, Vitest, Playwright, Vite with `base: '/lading/'`, Node 26 via
  `.nvmrc` (#4).
- CI: account-ID, access-key and license-header guard (`tools/check-repo.ts`),
  lint, typecheck, unit tests, build and e2e on every push and PR (#5).
- GitHub Pages deploy from `main` and an e2e check that the built site makes
  no request outside its origin (#6).
- `CLAUDE.md`, `README.md`, `CHANGELOG.md`, `CITATION.cff` (#7).
- The reference artifact, unchanged, in `reference/`, and golden fixtures
  generated from it by `tools/make-golden.ts`: 8 presets, 8 lab and 4
  recompute example chips, 200 seeded random input sets, and `stdCost` at
  every tier edge. CI checks that they regenerate byte-identically (#9).
- `@lading/model`: `simLab`, `stdCost`, `cum`, `breakeven`, `yearCost`,
  `keepYears` and the recompute workbench figures, ported from the reference
  with behaviour unchanged. The model holds no prices; every function takes
  the rates it uses. Reproduces all 525,576 golden numbers exactly (#10).
- `presets/*.json` and `presets/examples.json`: the reference's eight domain
  presets and its example chips, in page units with named inputs (#10).
- Line items: `simLab` emits one `LineSeries` per billing line (`it.fa.storage.t1`,
  `cs.gir.retrieval`, …) with quantity, unit, rate, discount and cost by
  month; every total, monthly series and component is a sum over them, and
  `lineItems()` gives the SPEC §4.2 row form (#11).
- Uncertainty ranges: `labRanges()` gives every uncertain input its
  `{lax, base, conservative}` from the SPEC §4.5 default rules, or from an
  explicit, cited override in the preset file; `presets/preset.schema.json`;
  run-wide price change per year in `presets/index.json` (#17).
- New input `expiredShare` (share of derived data actually deleted at its
  expiry age, default 100 %, which reproduces the reference) (#17).
- Fixed-cost equivalents: flat annual budget, upfront equivalent (present
  value at an optional discount rate), $/TB-yr stored and $/TB-yr of
  capacity at peak for every approach, with cumulative spend, the
  fixed-purchase crossing and the three-case decision helper (#13).
- Monte Carlo bands: `labMonteCarlo()` draws every uncertain input
  (triangular, or ¼-½-¼ for file size and Deep Archive years) and the price
  change per year, 8,192 scrambled Sobol' draws from a seed, and gives
  P10–P90 (or P5–P95) with the median beside the deterministic base for
  every approach and fixed equivalent, the cumulative band at each year end,
  and the draw at the upper total with its inputs. Runs in a module Web
  Worker on the site (#14).
- Envelope and tornado: `oneAtATime()` runs each uncertain input at its lax
  and conservative ends; `envelope()` puts every input at the end that raises
  each approach and fixed equivalent, a labelled worst case; `tornado()`
  sorts the one-at-a-time swings, largest first (#15).
- Keep-or-recompute bands: `rcMonteCarlo()` draws reuse probability, decay,
  rerun hours and the Spot / on-demand choice (`rcRanges()`, default rules
  recorded on #16, overridable per preset as `recomputeRanges`) and gives
  "storing it costs as much as N (L–C) recomputes" and keep years (L–C) per
  storage class, through the same worker (#16).
- Portfolio: `portfolioMonteCarlo()` over rows of domain scenarios with lab
  counts, each lab drawn independently and the price change shared; bands
  per row and for the institution with S3 Standard tiers on the aggregate GB
  (shared pro rata), the institution total with tiers per lab, and the
  pooling measure (#18).
- On-prem build-up: `onPrem()` buys raw capacity for each refresh cycle's
  peak plus headroom (after the usable share, doubled for a second copy), and
  adds support, staff, and power and space; gives the monthly bill by
  component, the purchases, the cumulative step line and the four fixed
  equivalents. No defaults; optional ranges per input, banded beside the S3
  approaches on the same draws (#19).
- `simLab` takes `{ priceChange }`: S3 lines move by (1 + g) per year, the
  campus rate does not (#14).
- Worker benchmark in the e2e suite: every preset and the 8-domain portfolio
  at 2,000 and 8,192 draws, asserting SPEC §8's < 1 s and < 5 s at 2,000;
  e2e runs one test at a time so the benchmark has the CPU (#20).
- Lab and portfolio iterations split across a pool of workers (one per core
  less one, at most eight) and merged on the page: `labDraws()` /
  `portfolioDraws()` compute a block, `labBands()` / `portfolioBands()` merge
  blocks; the bands are the same for any pool size. The benchmark also
  asserts one scenario at the 8,192-draw default (#20).
- Price change per year: lax −9 % a year, from AWS's published record of the
  S3 Standard list price ($0.15 per GB-month at launch in 2006, $0.023 from
  December 2016, unchanged since); base and conservative stay 0, cited in
  `presets/index.json` (#21).
- `tools/refresh-rates.ts` (`npm run rates`): every S3, Deep Archive,
  inter-Region transfer and EC2 on-demand rate the model uses, read from the
  AWS Price List bulk offer files with service code, SKU, rate code, usage
  type, operation, unit, tiers, publication date and version, into
  `rates/us-east-1.json`. The 300 MB EC2 CSV is streamed, never stored.
  `--as-of` reads the offer versions in effect on a past date;
  `rates/reference/us-east-1.json` is the reference artifact's rates rebuilt
  that way, and CI checks it regenerates byte-identically (#23).
- `rates/spot.json`: dated Spot snapshots, newest first, in USD per
  instance-hour for the 12 recompute instance types. The first is the
  reference artifact's, looked up 2026-10-12; hpc7g has no Spot (#25).
- The model reads the rate files: `s3Rates()` and `resources()` turn
  `rates/us-east-1.json` and `rates/spot.json` into model inputs, and every
  billed line item carries its service code, usage type and operation. The
  golden suite and all model tests run on the pinned reference rates.
  `tools/rates-report.ts` (`npm run rates:report`) tables two rate files
  old → new, line by line, with the change in each preset's totals, fixed
  equivalents and keep-or-recompute figures (#24).
- `.github/workflows/rates.yml`: weekly Price List refresh. When a price or
  an offer publication date changes it opens one pull request (or updates
  the open one) on `rates/refresh`, with the old → new report as its body,
  and dispatches CI on it. Pull requests that touch the rate pipeline run
  the refresh and report as a check (#26).
- The rate files carry the five Price List lines the reference's rate sheet
  quotes but the model does not use: Standard-IA and Intelligent-Tiering
  Archive Access storage, One Zone-IA and Express One Zone retrieval, and
  Glacier Flexible Retrieval bulk restores.
  The reference had borrowed or typed them. The rates report lists a line
  new to the rate file as added (#87).
- IBM Plex Sans, Mono and Sans Condensed, self-hosted from the
  `@fontsource` packages (Latin subset, the reference's weights), with the
  SIL Open Font License files in `/fonts/` (#34).
- The page: header with the basis line dated from the rate files, the
  domain picker, the storage and keep-or-recompute workbenches and the
  footer, in the reference's markup and stylesheet. A model-agnostic shell
  (`site/src/shell/`: frame, input rails from field definitions, charts,
  formatting) mounts the storage model (`site/src/storage/`). Every preset's
  totals on the page equal the model's (#28).
- Storage rail groups Data, Use, Lifecycle, Account, Advanced and Comparison
  are collapsible, Data open, each closed group's summary line showing its
  values ("5% restored a year, no working set, nothing derived"). The
  on-prem build-up opens from Comparison in place of the campus rate: eight
  figures, all blank until entered, then a bar with its total and its
  purchase, support, staff, and power and space. Presets leave the on-prem
  figures alone (#29).
- "What it comes to as a fixed cost" section: stat tiles for the flat
  annual budget and $/TB-yr at peak and stored, each with its band and
  median; the count and three-way decision sentences; a table of the four
  equivalents with bands for Standard, Intelligent-Tiering, CargoShip
  archives and the on-prem build-up, with when each one's spend reaches a
  fixed purchase; and the worst-case envelope, labelled as such. Its rail sets
  the approach, a fixed price to compare, the 80 % / 90 % band, the
  discount rate and the seed. Bands come from the worker pool for the
  latest inputs only. Keep-or-recompute counts and keep periods now carry
  their ranges, "4.7 (3.0–16) recomputes" (#76).
- "Across an institution's labs" section: rows of domain presets or saved
  scenarios, each with a number of labs, added and removed in its rail.
  Shows the institution's flat annual budget and $/TB-yr at peak with their
  bands, the pooling measure, the total with volume tiers on the aggregate
  against tiers per lab, and a table of each domain's equivalents, bands and
  recompute count. The portfolio reruns only when its rows, payer account or
  band settings change (#77).
- Charts: cumulative spend by approach with its band shaded, against the
  fixed purchase (dashed) and the flat annual budget (dotted), with the
  on-prem line when entered; a tornado of the one-at-a-time swings in
  $/TB-yr at peak, largest first; and an interval plot of every domain's and
  the institution's band on one axis. Each has an accessible label, a hover
  and keyboard-focus tooltip and a caption saying how to read it (#31).
- The page's full state is in the URL: every rail value that differs from
  where it started (defaults, or the preset it came from), the domain picker
  and base preset, open groups, portfolio rows and saved scenarios, the tier
  view, and the band settings and seed. It is kept current without new
  history entries; every value read back is checked against its field (#30).
- "Show the math" toggles under each bar, the fixed-cost section, the
  portfolio and the recompute workbench: the billing lines with quantity,
  rate, its Price List usage type and offer publication date, discount and
  cost, summing to the bar; the on-prem purchases; the fixed equivalents
  worked through; the ranges each band draws from, with their sources; and
  the recompute price and storage per class. Open toggles stay open as
  inputs change (#32).
- "Rates and assumptions" and "Tools the figures assume", from the
  reference's sections, with jump links. The prose lives in
  `site/content/methodology.md` and `tools.md`. Every price in it is a token
  filled from `rates/us-east-1.json`; a test fails on a typed dollar figure.
  The S3 and compute tables are generated from the rate file, with each
  line's usage type and each offer's publication date. New entries cover
  the fixed equivalents and bands, across domains and the on-prem build-up
  (#33).
- Settings as a file: "Download settings" writes every input, open group,
  portfolio row, saved scenario, tier view and band setting as versioned
  JSON (`lading-settings`, version 1), with the rate offers it was made
  against and the totals it gave. "Load settings" reads one back through the
  URL's checks, reports unknown fields and refused values, and when the
  rates differ shows each total then and now. "Add rows from a settings
  file" adds a file's inputs and saved scenarios as portfolio rows (#48).
- Site checks (Playwright) against SPEC §8 "Static", "Shareable" and
  "Accessible":
  - every preset's fixed equivalents and bands equal the model;
  - no request leaves the origin through a whole session (every preset,
    toggle, chart, the settings file and the rate sheet), and the built files
    load nothing from elsewhere;
  - Tab reaches every control with a visible focus ring, and sliders,
    checkboxes, segmented choices, groups, buttons, links and chart rows
    work from the keyboard;
  - light and dark use the reference's colours, with text at AA contrast;
  - every chart and chart row is labelled (#35).
- On-prem ranges on the page: under "Give a range for these figures", each
  build-up figure takes a low and a high end and a source, and the second
  copy can be marked unsure. Lax is the end that prices the build-up lower
  on the lab's stored volume. A range missing an end, invalid, or leaving out
  the value entered stays fixed and the note says why. The rail gains a
  text field kind, which drops control characters and, in source fields,
  any run of twelve or more digits (#81).
- calculator.aws form map in `packages/calc/src/form-map.json`. It covers the S3
  form's Standard, Intelligent-Tiering, Glacier Instant Retrieval, Deep
  Archive and Data Transfer sections: field names, order, defaults and
  dropdown options. `npm run calc:map` reads them from the live site at a
  person's pace, saving nothing; it compares them with the map, or rewrites
  the map with `--write`. Also in the map:
  - where each model line is entered;
  - the summary page, groups, Share and Export;
  - 18 behaviours measured on the site, each with its evidence and what it
    means for the export.

  A test checks that every model line has an entry pointing at a field the
  form has (#37).
- Rate lines that calculator.aws charges and the model does not use (#95):
  - `xferMpr`, the $0.03/GB Multipath Resilience transfer to US West
    (Oregon);
  - `replicaStd`, S3 Standard in US West (Oregon), for Deep Archive's
    per-object overhead.

  A rate file built for a past date leaves out a line AWS added later and
  lists it under `absent`. The reference file lacks `xferMpr` this way.
- `lading-calc` (`tools/calc-aws`, #38) fills a lading estimate into
  calculator.aws the way a person does and saves it in the browser only. It
  reads back the monthly and 12-month figures and prints them beside two
  others: what the calculator should show, and the explorer's own figure.
  The difference is broken down by cause:
  - discounts;
  - price change;
  - volume tiers;
  - tier-share rounding;
  - Multipath Resilience transfer;
  - Deep Archive overhead;
  - re-warming that cannot be entered;
  - rounding.

  `--share` publishes the estimate and prints its link. Nothing is shared
  otherwise (decision on #2). `--dry-run` prints what to type.
- `packages/calc` builds the calculator half of `lading-estimate.json` for
  each case:
  - presets, by approach, as run rate or by year, base or conservative;
  - the portfolio, as a run rate with a group per row.

  It also predicts what calculator.aws will charge, from Price List rates and
  the formulas in its working. Intelligent-Tiering re-warming goes into the
  tier shares, as AWS bills it.
- Export section with the reconciliation panel (#39). It builds the estimate
  in the browser for this lab or the portfolio, with a choice of:
  - approach;
  - run rate or by year;
  - base or conservative, the conservative case taken from the page's own
    bands;
  - the month to enter.

  The panel shows the explorer's figure, what the AWS Pricing Calculator will
  show, and the difference, itemized by cause. Lines with no calculator input
  are listed with their cost. The rail is in the URL and the settings file,
  and `lading-estimate.json` downloads for `lading-calc`. The estimate file
  rounds every figure to 6 decimals, so no run of 12 digits appears in it.
- Credits and disclosures, as the predecessor page has them (#101):
  - **Header:** a line saying this is an independent project, linking to the
    disclaimer.
  - **Footer:**
    - the disclaimer: not affiliated with, endorsed by or sponsored by AWS;
    - the trademark notice;
    - a note that AWS has not reviewed the exported estimates;
    - the copyright, the Apache-2.0 link and the "as is" terms;
    - a credit for IBM Plex, linking its OFL licenses;
    - in the Sources line, the Lab Storage Cost Model and the AWS Pricing
      Calculator.
  - **`index.html`:** author, description and canonical tags.
  - **README:** Credits and Disclaimer sections.
  - **Estimates:** each estimate's description says it was made with lading.
- Nightly `calc-smoke.yml` (#41). Each night it compares the live
  calculator.aws S3 form with the form map, then enters one estimate with
  `lading-calc` and checks the figure read back. The estimate turns through
  preset × approach, with the Oregon copy, so every form section is entered
  within three nights. It never shares.
  - **A failure** opens or updates an issue.
  - **A bot check** stops the run and opens its own issue; later runs skip
    until that issue is closed.
  - **A pull request** touching the smoke run gets a dry run only.
- Manual entry sheet in the Export section (#44): a printable sheet for
  entering the estimate by hand.
  - **Each service:** the Region, the description, the feature switches,
    then every value in the order the calculator.aws S3 form asks for it,
    with the form's own labels, typed or picked.
  - **Figures:** each service's, each group's and the estimate's expected
    figure.
  - **Dated** with the day the form map was read, which the nightly check
    keeps current.
  - **Printing:** "Print the entry sheet" prints the sheet alone.

  `packages/calc` gains `entrySheet()` and `fieldLabel()`.
- Bill of lading in the Export section (#45): the storage section's run as
  files.
  - **CSV by month:** the inputs, the rate publication dates, then one row
    per month, approach and line item, with its quantity, rate, price index,
    discount and cost.
  - **CSV by year:** each line summed over each year.
  - **JSON:** the same rows, with each approach's total.

  The rows add up to the totals in the bars.
- "Open in AWS Pricing Calculator" beside the summary sentence (#40).
  - **Links:** for each preset as it opens, one pre-built calculator.aws
    estimate per approach, at the run rate and base case: 24 links in
    `site/calc-links.json`.
  - **Matching:** a link shows only when the page's own estimate would type
    the same values. Otherwise the line points to the export.
  - **Tool:** `npm run calc:links` (`tools/calc-aws/links.ts`) checks the
    links, and with `--write` makes the ones that need it. It re-makes a link
    only when its inputs or its expected figure change, because a shared
    estimate keeps the prices of the day it was saved.
  - **Rates workflow:** after a rate change it runs the tool and adds the
    file to its pull request. If the run fails, the old links stay and an
    issue is opened.
- Calculator reconciliation record (#46). `tools/reconcile.ts` fills each
  preset × {std, it, cs} × {run rate, by year} × {base, conservative} into
  calculator.aws at a person's pace, without sharing. It reads each back and
  writes the run to `results/`, saving after each estimate.
  `results/2026-12-17-reconciliation-calc.json` holds 74 of the 96: every
  one within 0.0017% of the figure lading expected.
- Bill lines → model inputs (#50). `packages/model` gains
  `classifyUsage()`, which gives each S3 bill line its role (storage by
  class, PUT, GET, transition, retrieval, monitoring, transfer between
  Regions, or other). It reads the Region off the usage-type prefix and uses
  the names in the rate file. `DETERMINES` and `NOT_IN_BILL` say which
  inputs a bill can fit or bound, and which stay at preset values.
- Billing files read in the browser (#51). A new package, `packages/billing`,
  reads three formats: Cost Explorer's CSV grouped by usage type (cost, and
  usage quantity as a second download), Data Exports (CUR 2.0) as CSV, gzip
  or Parquet (legacy CUR column names too), and the eCSV monthly report. The
  Bills page no longer downloads the eCSV (since 2025-11-01, per AWS's
  guide). Every format parses to one normalized monthly series {month,
  charge, service, usage type, operation, quantity, unit, cost}, and each
  refused file is reported with the reason. Only the columns the series
  needs are read: other CSV fields are never built into strings, and other
  Parquet columns are never decoded, so account IDs, ARNs, bucket names,
  resource IDs and tag values are dropped at parse. A remaining value that
  looks like an identifier is withheld, and a 12-digit run in a file name is
  masked. Parsing runs in a worker. The page's new "From your bill" section
  shows the files read, what was left out, and S3 by month. The synthetic
  fixtures in `fixtures/billing/` come from a model run (`npm run bills`).
- The storage model's inputs fitted to a bill, and replayed against it
  (#52). `packages/model` gains `billView` (a run as a bill shows it, with
  Intelligent-Tiering re-warming booked as storage), `observe` (the bill's
  home Region, second copy and approach) and `fitBill`. Backlog and new data
  a year are solved directly for each choice of the other inputs; growth,
  cold share, reread, working set, derived share and file size are searched
  within the storage rail's bounds and snapped to its steps; start month and
  Deep Archive lifecycle are searched as a grid. 90% ranges come from an HC3
  sandwich covariance. What a bill does not determine stays at the base's
  values and is listed. Where two inputs cannot be told apart (re-reads and a
  working set in Intelligent-Tiering), one stays and the other takes up its
  share. In "From your bill" the fit runs in the billing worker after the
  files are read, leaving out the month in progress, and shows the inputs,
  their ranges, what set them, and every month replayed at list price. "Use
  these inputs" puts them on the storage rail. `make-bills` now bills
  re-warming as storage (`syntheticBill`). `NOT_IN_BILL` no longer lists
  derived data: a bill shows data arriving and leaving at its expiry age.
- A fit to a bill in the bands, the URL and the settings file (#120). "Use
  these inputs" now also gives the storage section's bands the fit's 90%
  ranges, sourced "measured: 90% range of the fit to an S3 bill, <months>",
  for each input while it stays at its fitted value; inputs the bill did not
  determine keep the preset's ranges or the default rules. "Add as a
  portfolio row" saves the fit as a "Bill N" scenario with its ranges. The
  page keeps only the bill's first and last month, its month count, and each
  fitted input's value and range: the URL carries them as `fit` and in `sv`,
  and the settings file, now version 2 (version 1 files migrate), as `fit`
  and `saved[].fit`. Loading checks every month and value against the rail,
  and reports what it could not keep. A preset or an example clears the fit.

### Changed

- Intelligent-Tiering PUTs are priced from their own line (`putIt`,
  `Requests-INT-Tier1`) and the second copy from Deep Archive in its own
  Region (`replicaDa`, us-west-2); both equal the rates the reference used,
  so no total moves (#24).
- `simLab` computes each month's cohort sums from prefix sums by arrival
  month (O(M) instead of O(M²)), writes tier quantities in place, and takes
  `{ panels: false }` to skip the display series; about 2x faster, golden
  suite unchanged (#20). Lean runs also skip per-line cost arrays and
  allocate less, about 3x faster again (#14).
- The list-price estimate says it is storage alone, on its bar, in the chart
  caption, in its math and in the methodology, so a reader does not expect
  file size to move it (#99).
- The model charges Deep Archive's per-object overhead, as AWS bills it and
  calculator.aws prices it: 32 KB at the Deep Archive rate and 8 KB at the
  S3 Standard rate for every object there. That covers each chunk the archive
  path holds in Deep Archive and each object in a second copy: each file
  under Standard and Intelligent-Tiering, each chunk under the archive path.
  On a second copy of 64 KB files the overhead costs 3.4 times the bytes
  themselves, mostly the 8 KB at Standard.
  Each charge is its own line in the math, and the calculator export's
  overhead difference falls to under a cent. The golden suite runs with it
  off, as the reference had it (#93).

### Fixed

- The e2e check that lab counts drive the portfolio no longer runs past its
  timeout. It compares base figures only, which do not depend on the draw
  count, so it computes them at 64 draws instead of 8,192 (#96).
- The URL and settings-file round-trip e2e tests get the slow-test time
  budget. Each computes full bands four times on two pages, which on a
  loaded CI runner can run past 30 s (#109).
- An estimate with the second copy enters the transfer to US West (Oregon)
  in whole GB. calculator.aws now refuses a decimal amount ("Data Transfer
  cannot be in decimal"), which stopped the nightly smoke run; the form map
  records it as `transfer-whole`, and the rounding is itemized (#116).
- The fit to a bill holds up on a real Data Exports file (#123). PUT
  requests only bound the model: a real bill has PUTs that no new data stands
  behind. The first month's storage only bounds it from below, since data
  that arrived during that month is billed for part of it. Where that bound
  holds, the backlog is taken to arrive in the bill's first month, and
  `firstPartial` and `worstAfterFirst` say so. Another Region's storage is
  the second copy only if it is mostly Deep Archive and about the home
  Region's size; otherwise it is listed in `observed.elsewhere` and counted
  as not modelled. Inputs are probed both ways before one is left at the
  base. Existing data steps by 1 TB on the page.
