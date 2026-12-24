# Changelog

## [Unreleased]

## [0.1.1] - 2026-12-24

- Compatibility: align with DeepSeek Harness 0.4.0-alpha.1 (`dsh-v0.4.0-alpha.1`); refresh devDependencies/toolchain pins, append-only peer/engines clauses, and the five-language README verification stamps.

## [0.1.0] - 2026-12-21

### Added

- Initial public release of `dsh-readiness-kit`.
- `audit`: read-only portfolio compliance audit (Markdown + CSV reports).
- `preflight`: Format 1 and 2026 supply-chain preflight for plugin directories or the built-in flagship list.
- `npm-sync`: read-only local-vs-npm version reconciliation.
- `fix-manifests`: mechanical `package.json` fixes, dry-run by default.
- `sync-templates`: `SECURITY.md`, Dependabot and OIDC release workflow rollout with placeholder substitution.
- Bundled workflow templates for advisory CI and npm Trusted Publishing.

### Known limitations

- Report bodies and console output are Chinese-first.
- The flagship list and default skip list reflect the PerryLink portfolio; pass explicit paths to use the kit elsewhere.
- One-off internal scripts (batch commit/tag, PR YAML batches, cleanup helpers) are not included in 0.1.0.
