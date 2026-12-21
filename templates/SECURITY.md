# Security Policy

## Supported Versions

Only the latest published `0.x` release of `{{PACKAGE_NAME}}` receives security fixes.

## Reporting a Vulnerability

Please report suspected security vulnerabilities privately using GitHub Security Advisories for the `{{OWNER}}/{{REPO}}` repository rather than opening a public issue.

When reporting, include:

- Affected `{{PACKAGE_NAME}}` version and Node.js version
- Minimal reproduction steps or sample manifest
- Impact assessment (for example, arbitrary file read/write or command execution)

We aim to acknowledge reports within 72 hours and provide a fix or mitigation guidance as soon as a patch is verified.

## Supply-Chain Practices

- GitHub Actions pinned to full 40-character commit SHAs
- Releases published via npm OIDC Trusted Publishing with build provenance (`--provenance`)
