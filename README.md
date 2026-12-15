# lading

What research data costs to keep in Amazon S3: a static, progressive-disclosure explorer with an export to the AWS Pricing Calculator. It gives the order of magnitude and where the money sits, not an exact bill. Every assumption is labelled, and every rate comes from the AWS Price List with its publication date.

The name comes from the bill of lading, which lists a cargo and its charges, as the export does.

**Status: early development (0.x).** The site at https://scttfrdmn.github.io/lading/ is a placeholder. Work is tracked in [issues](https://github.com/scttfrdmn/lading/issues), [milestones](https://github.com/scttfrdmn/lading/milestones) and the [project board](https://github.com/users/scttfrdmn/projects/104). The specification is indexed in [#1](https://github.com/scttfrdmn/lading/issues/1).

## What it will do

- Simulate a lab's storage month by month across S3 Standard, Intelligent-Tiering, archive packing (CargoShip) and a campus rate, starting from eight research-domain presets (genomics, cryo-EM, microscopy, climate, molecular dynamics, ML, sensors, general).
- Express the variable S3 bill as fixed-cost equivalents (flat annual budget, $/TB-yr stored, $/TB-yr of peak capacity), with a confidence band from a seeded Monte Carlo run.
- Compare keeping a result with recomputing it, and roll many labs up into an institution portfolio.
- Export a calculator.aws estimate with its share link, an in-console Pricing Calculator workload estimate, a manual entry sheet, and a bill of lading (CSV/JSON of every line item by month).
- Fit the inputs from a lab's own S3 billing data, parsed in the browser.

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

Presets will live in `presets/*.json` (format in [#17](https://github.com/scttfrdmn/lading/issues/17)). Each one holds the reference values, a `{lax, base, conservative}` range for each uncertain input, a one-line note and a `source`. Today every preset is `"illustrative"`. To replace a value with a measured one, change the value and its range, and set `source` to a citation. The page shows which presets carry measured values.

## License

Apache License 2.0. Copyright 2026 Scott Friedman.
