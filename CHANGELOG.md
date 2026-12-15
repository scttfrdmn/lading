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
