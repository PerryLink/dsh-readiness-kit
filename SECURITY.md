# Security Policy

## Supported Versions

Only the latest published `0.x` release of `dsh-readiness-kit` receives security fixes.

## Reporting a Vulnerability

Please report suspected security vulnerabilities privately using GitHub Security Advisories for the `PerryLink/dsh-readiness-kit` repository rather than opening a public issue.

When reporting, include:

- Affected `dsh-readiness-kit` version and Node.js version
- Minimal reproduction steps or command invocation
- Impact assessment (for example, arbitrary file read/write or command execution)

We aim to acknowledge reports within 72 hours and provide a fix or mitigation guidance as soon as a patch is verified.

## Supply-Chain Practices

- Zero runtime npm dependencies in `dsh-readiness-kit`
- GitHub Actions pinned to full 40-character commit SHAs
- Releases published via npm OIDC Trusted Publishing with build provenance (`--provenance`)
