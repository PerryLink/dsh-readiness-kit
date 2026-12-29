# dsh-readiness-kit

[简体中文](README.md) · [English](README-en.md)

Read-only readiness and release audit toolkit for a portfolio of DeepSeek Harness (DSH) plugin repositories. It packages the maintainer-side checks behind the PerryLink `market-readiness` scripts: portfolio audit, Format 1 preflight, local-to-npm reconciliation, mechanical manifest fixes and OpenSSF/OIDC template rollout.

> Community tool, not affiliated with DeepSeek.

## What it is — and what it is not

- It is a maintainer-side CLI for auditing and releasing many DSH plugin repositories at once.
- It is not a DSH plugin and is not installed with `dsh plugin add`.
- It overlaps in scope with, but is not a replacement for:
  - `dshdev` — single-plugin author CLI (preflight / scaffold / clinic / score / codemod);
  - `dsh-check-action` — CI gate for one plugin repository;
  - `perrylink-dsh-kit` — market index and installation-pack toolkit for the PerryLink roster;
  - third-party `dsh-audit` / `dsh-audit-kit` — ecosystem-wide plugin health scanners.

  This kit focuses on portfolio-level compliance, version reconciliation and release-template operations.

## Commands

| Command | What it does | Read-only |
| :--- | :--- | :--- |
| `audit` | Scan every repository under `--repos-dir` and write `portfolio-audit-report.md` + `portfolio-audit-ledger.csv` | yes |
| `preflight` | Format 1 + 2026 supply-chain preflight for one or more plugin directories, or the built-in PerryLink flagship list (`--all-flagships`) | yes |
| `npm-sync` | Compare local package versions against the npm registry and write `npm-sync-report.csv` + `.md` | yes (network read) |
| `fix-manifests` | Mechanical `package.json` fixes (`engines.dsh`, `homepage`/`bugs`, junk `files` entries, duplicate peer ranges) | dry-run by default; `--apply` writes |
| `sync-templates` | Roll out `SECURITY.md`, `.github/dependabot.yml` and `.github/workflows/release-oidc.yml` from the bundled templates | dry-run by default; `--apply` writes |

Run `dsh-readiness-kit <command> --help` for command-specific options.

## Requirements

Node.js `>=24.9.0 <25 || >=26.13.1`. No runtime dependencies.

## Quick start

```sh
# 1. Audit a portfolio of repositories
npx dsh-readiness-kit audit --repos-dir ./repos --out-dir ./readiness-reports

# 2. Preflight one plugin, or the built-in flagship list
npx dsh-readiness-kit preflight ./repos/dsh-fast
npx dsh-readiness-kit preflight --all-flagships --repos-dir ./repos

# 3. Reconcile local versions against npm
npx dsh-readiness-kit npm-sync --repos-dir ./repos --out-dir ./readiness-reports

# 4. Dry-run mechanical manifest fixes, then apply
npx dsh-readiness-kit fix-manifests --root ./repos --owner PerryLink
npx dsh-readiness-kit fix-manifests --root ./repos --owner PerryLink --apply

# 5. Dry-run template rollout, then apply
npx dsh-readiness-kit sync-templates --repos-dir ./repos --owner PerryLink
npx dsh-readiness-kit sync-templates --repos-dir ./repos --owner PerryLink --apply
```

## sync-templates

- Default scope: immediate subdirectories whose `package.json` declares `dsh.bundle.patch`.
- `--repos a,b,c` selects repositories explicitly.
- Placeholders `{{OWNER}}`, `{{REPO}}` and `{{PACKAGE_NAME}}` are filled from each repository's `package.json`; `--owner` is the fallback when `repository.url` is not a GitHub URL.
- `--setup-node-sha <40-hex>` overrides the pinned `actions/setup-node` commit SHA in the generated `release-oidc.yml`.
- `release-oidc.yml` is skipped when the repository already has `.github/workflows/release.yml` or `publish.yml`, unless `--force` is passed.
- Existing destination files are skipped unless `--force` is passed.
- No file is written without `--apply`.

## Built-in PerryLink defaults

- `preflight --all-flagships` uses the built-in 24-repository flagship list (see `src/scripts/market-preflight.mjs`).
- `fix-manifests` skips known frozen/retired repositories by default and derives GitHub URLs for `--owner PerryLink` unless another owner is passed.
- Report bodies and console messages are currently Chinese-first; the CLI and this README are English.

## Status (0.1.1)

Extracted from the internal `market-readiness` scripts. Included: portfolio audit, preflight, npm sync, manifest fixer and template rollout. One-off internal scripts (batch commit/tag, awesome-dsh-plugin PR YAML batches, cleanup helpers) are not part of 0.1.0.

## Templates

`templates/` contains the files synced by `sync-templates` plus two optional workflows:

- `SECURITY.md`
- `dependabot.yml`
- `release-oidc.yml` (tag-triggered npm publish via OIDC Trusted Publishing)
- `ci-advisory-check.yml`
- `npm-trusted-publish.yml`

## Verification

```sh
node --test tests/*.test.mjs
```

## License

Apache-2.0
