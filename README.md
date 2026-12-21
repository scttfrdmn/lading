# lading

What research data costs to keep in Amazon S3: a static, progressive-disclosure explorer with an export to the AWS Pricing Calculator. It gives the order of magnitude and where the money sits, not an exact bill. Every assumption is labelled, and every rate comes from the AWS Price List with its publication date.

The name comes from the bill of lading, which lists a cargo and its charges, as the export does.

**Status: development (0.x).** The site at https://scttfrdmn.github.io/lading/ is live and changes as work lands. Work is tracked in [issues](https://github.com/scttfrdmn/lading/issues), [milestones](https://github.com/scttfrdmn/lading/milestones) and the [project board](https://github.com/users/scttfrdmn/projects/104). The specification is indexed in [#1](https://github.com/scttfrdmn/lading/issues/1).

## What it does

- Simulates a lab's storage month by month across S3 Standard, Intelligent-Tiering, archive packing (CargoShip) and a campus rate, starting from eight research-domain presets (genomics, cryo-EM, microscopy, climate, molecular dynamics, ML, sensors, general).
- Expresses the variable S3 bill as fixed-cost equivalents (flat annual budget, $/TB-yr stored, $/TB-yr of peak capacity), with a confidence band from a seeded Monte Carlo run.
- Compares keeping a result with recomputing it, and rolls many labs up into an institution portfolio.
- Exports to the AWS Pricing Calculator. Each preset, as it opens, links to estimates already built on calculator.aws, one per approach. For other inputs:
  - the page reconciles its figures with the explorer's;
  - `lading-calc` enters the estimate into calculator.aws;
  - a manual entry sheet lists every value to type;
  - a bill of lading gives every line item by month, as CSV or JSON.
- Reads a lab's own S3 billing files in the browser: Cost Explorer downloads, Data Exports (CUR 2.0) files and eCSV monthly reports. It shows what the account paid month by month, and it drops identifiers as it reads. Nothing is uploaded. It then fits the explorer's inputs to the bill (how much data, how fast it arrives and grows, how cold it is, how often it comes back, what expires) and replays the same months through the model to show how close the fit is. It lists what the bill could not determine. The fitted inputs can be put on the storage rail, where the bands use the fit's ranges, or saved as a portfolio row; the URL and the settings file keep only the bill's months and the fitted ranges.
- Planned (0.7.0): fitting the explorer's inputs to that series.

## Run it

Requires Node (version in `.nvmrc`).

```
npm ci
npm run dev          # local dev server
npm test             # unit tests
npm run build        # static site in site/dist
npx playwright install chromium && npm run test:e2e
```

## Add a preset

Presets live in `presets/*.json` (format in [#17](https://github.com/scttfrdmn/lading/issues/17)). Each one holds the reference values, a `{lax, base, conservative}` range for each uncertain input, a one-line note and a `source`. Today every preset is `"illustrative"`. To replace a value with a measured one, change the value and its range, and set `source` to a citation. The page shows which presets carry measured values.

## Credits

- **The model:** ported from the [Lab Storage Cost Model](https://scttfrdmn.github.io/lab-storage-cost-model/), kept unchanged in `reference/` as the test oracle.
- **Rates:**
  - [AWS Price List](https://aws.amazon.com/blogs/aws/new-aws-price-list-api/) for every S3 and EC2 on-demand rate, each with its publication date;
  - [Vantage EC2 instance pricing](https://instances.vantage.sh/) for the dated Spot snapshot.
- **Billing rules:**
  - [Amazon S3 pricing](https://aws.amazon.com/s3/pricing/);
  - the [AWS Global Data Egress Waiver](https://aws.amazon.com/blogs/publicsector/data-egress-waiver-available-for-eligible-researchers-and-institutions/);
  - the [AWS Pricing Calculator](https://calculator.aws/), whose S3 form and pricing were measured for the export.
- **Tools the figures assume:** [CargoShip](https://cargoship.app/) and [lith](https://github.com/scttfrdmn/lith).
- **Typeface:** [IBM Plex](https://github.com/IBM/plex), copyright IBM Corp., under the SIL Open Font License 1.1. It is served from the site with its licenses in `site/public/fonts/`.
- **Parquet reader:** [hyparquet](https://github.com/hyparam/hyparquet), under the MIT License. It is bundled into the billing worker, with its license in `site/public/licenses/`.

## Disclaimer

This is an independent project. It is not affiliated with, endorsed by or sponsored by Amazon Web Services, Inc. or its affiliates. Amazon Web Services, AWS, Amazon S3, Amazon S3 Glacier, Amazon EC2, AWS Pricing Calculator and AWS Billing and Cost Management are trademarks of Amazon.com, Inc. or its affiliates, used here only to name the services being priced. Estimates that lading creates in the AWS Pricing Calculator are made by this project from its own inputs, and AWS has not reviewed them.

The figures are estimates for discussion, not quotes. The software is provided "as is", without warranties or conditions of any kind, and makes no representation that any figure is accurate, complete or current; see sections 7 and 8 of the [LICENSE](LICENSE).

## License

Apache License 2.0. Copyright 2026 Scott Friedman.
