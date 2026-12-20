# lading

A static, progressive-disclosure explorer of what research data costs to keep
in Amazon S3, hosted on GitHub Pages, with exports to the AWS Pricing
Calculator. Named for a bill of lading, which lists the cargo and its charges,
as the export does.

Owner: Scott Friedman. Apache-2.0, `Copyright 2026 Scott Friedman` on every
source file. Version 0.x; never 1.0 until Scott says so.

## What the project is for

Show that cloud storage does not cost what people think it does. It gives the
order of magnitude and where the money sits, not an exact bill. It rests on
observed researcher behaviour (nobody declares an access pattern; nobody
deletes), labels every assumption, and lets people move the knobs.

The reference implementation is the v3 "Lab Storage Cost Model" artifact,
kept unchanged in `reference/lab-storage-cost-model.html`. The model is ported
from it and checked against golden fixtures generated from it.

## Where status and the spec live

On GitHub only: https://github.com/scttfrdmn/lading

- **Spec:** issues only. #1 is the index: a section → issue table, plus
  SPEC.md and the kickoff prompt archived verbatim in its first two comments.
  Each work issue quotes the SPEC text it governs. Read the issue before
  changing the code it covers.
- **Milestones:**
  - 0.1.0 scaffold
  - 0.2.0 golden fixtures and model port
  - 0.3.0 fixed equivalents and uncertainty
  - 0.4.0 rates from the Price List
  - 0.5.0 site
  - 0.6.0 exports
  - 0.7.0 inputs from S3 billing data
- **Gate issues:** each milestone has one (`type: gate`): #3, #8, #12, #22,
  #27, #36, #49. A phase's status note, with numbers, is a comment on its gate.
- **Labels:** `type:`, `priority:`, `area:`, `status:`. `status: needs-aws`
  means confirm with Scott before the first run; `status: needs-scott` means
  his ruling is needed.
- **Board:** GitHub project "lading" (users/scttfrdmn/projects/104). Every
  issue and PR goes on it.
- **Decisions:** #2, one dated comment per decision with its reason, or a
  comment on the issue the decision concerns.

Do not add status, plan, progress, decision or TODO files to the repo. The
repo holds README, LICENSE, CHANGELOG, CLAUDE.md, CITATION.cff, code, tests,
config, fixtures and data (`rates/`, `presets/`, `results/`).

## Workflow

- One branch and one PR per issue. The PR title ends `(#N)` and the body says
  `Closes #N`. CI must be green. Scott merges; never merge a PR yourself.
- While a PR waits, stack the next branch on it and rebase after the merge.
- Add each CHANGELOG line under `[0.1.0] - Unreleased` (or the current 0.x)
  in the PR that makes the change.
- Releases and tags are Scott's. Do not tag.

## Layout

```
packages/model/     pure TS storage + recompute model, and its fit to a bill (#52) (no DOM, no network)
packages/calc/      pure TS calculator export: form map, lading-estimate.json, what calculator.aws will show
packages/billing/   pure TS billing-file parser: Cost Explorer CSV, Data Exports (CSV, Parquet), eCSV → monthly series, identifiers dropped (#51)
site/               Vite app for GitHub Pages (base /lading/); e2e in site/e2e
site/content/       page content, e.g. methodology.md (0.5.0)
tools/              tsx scripts: check-repo.ts, make-golden.ts (#9), refresh-rates.ts (#23), make-bills.ts (#51)
tools/calc-aws/     Playwright: calculator.aws filler and form mapper, `lading-calc` bin (#38)
reference/          the v3 artifact, unchanged (test oracle; no header added)
fixtures/golden/    generated from reference/ by make-golden.ts
fixtures/billing/   synthetic billing files in each format, generated from a model run by make-bills.ts
presets/            domain presets with {lax, base, conservative} ranges and source
rates/              us-east-1.json (Price List), reference/us-east-1.json (pinned), spot.json (dated)
results/            dated raw run output, e.g. YYYY-MM-DD-reconciliation-calc.json
.github/workflows/  ci.yml, pages.yml, later rates.yml and calc-smoke.yml
```

## Commands

```
npm ci                      # install (Node from .nvmrc)
npm run check:repo          # license headers, 12-digit account IDs, access keys
npm run lint                # ESLint
npm run typecheck           # tsc, root and every workspace
npm test                    # Vitest
npm run build               # site → site/dist
npm run test:e2e            # Playwright against vite preview (npx playwright install chromium once)
npm run dev                 # local dev server
npm run rates               # current Price List offers → rates/us-east-1.json
npm run rates:reference     # the reference's rates, rebuilt from the offers in effect then
npm run bills               # synthetic billing fixtures from a model run → fixtures/billing (--check compares, writes nothing)
npx lading-calc --preset genomics --approach it [--shape by-year] [--case conservative] [--replica] [--dry-run] [--share]
                            # fill calculator.aws at a person's pace and read it back; --share publishes a link
npm run calc:map            # compare the live calculator.aws S3 form with the form map (--write records it)
npx tsx tools/reconcile.ts  # fill every preset × approach × shape × case into calculator.aws and record the read-back (results/)
npm run calc:links          # check the site's 24 pre-built calculator.aws links (--write re-makes the ones that moved, and shares them)
```

TypeScript is pinned to ~6.0 until typescript-eslint supports TS 7 (#4).

## Rules

1. Never write an AWS account ID, profile name or credential into the repo, a
   fixture, a generated file, the URL state, a commit message, an issue or a
   PR. `check:repo` runs in CI on tracked files and on the built site.
2. Every rate comes from the AWS Price List with its publication date. No
   hand-typed prices except `rates/spot.json`, which is dated.
3. If the Price List, the Pricing Calculator API or calculator.aws behaves
   differently from the spec, the measured behaviour wins. Change the
   implementation to match it, record the difference and the evidence on the
   issue, and carry on.
4. Solve problems with tooling you control; do not stop at a blocked path.
   Bring to Scott only scope, repo name and visibility, releases, spend, and
   what the project is for. Make every other decision yourself and record it
   (see "Where status and the spec live").
5. Do not describe the work as done. Report state against the SPEC §8
   acceptance rows on the gate issues, with numbers.
6. calculator.aws is driven the way a person uses it, at a person's pace. If
   it presents a CAPTCHA or bot check, stop and report it on the issue; never
   work around it, and use no undocumented endpoints.
7. In-console (BCM) workload estimates are free, but they touch Scott's
   account. Confirm with him before the first run, and delete each test
   estimate after reading it. The Cost Explorer API is billed; anything that
   calls it carries `status: needs-aws`.
8. The site is static: no server, no runtime calls to AWS or anywhere else,
   and never ask for or hold AWS credentials or account IDs. Billing files
   that users load are parsed in the browser with identifiers dropped.
9. Keep the shell (disclosure, URL state, presets, rate pipeline, export)
   separate from the storage model, so a second model (GPU right-sizing) can
   plug in later. No GPU work in this project.
10. `reference/` is kept byte-for-byte unchanged. Golden fixtures are
    regenerated from it, never edited by hand.
11. Scratch, caches and large downloads (e.g. the EC2 price CSV, if it is ever
    cached) go under `~/.xtmp/lading-*`, never into the repo, and are removed
    when the task is done.
