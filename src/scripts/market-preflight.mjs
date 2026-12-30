#!/usr/bin/env node
/**
 * DSH Format 1 & Supply-Chain Pre-flight Auditor (Local, Zero-Dependency)
 *
 * Aligns with:
 * - @deepseek-ai/dsh-plugin-market-index (Format 1) & plugin-market-generator
 * - Creator mode `plugin_market` 300-char truncation & MiniSearch 3x/2x/1x weights
 * - 2026 npm supply-chain left-shift checks (install scripts, binding.gyp, remote deps)
 *
 * Usage:
 *   node market-preflight.mjs <repo-dir>
 *   node market-preflight.mjs --all-flagships --repos-dir ./repos
 */

import fs from 'node:fs';
import path from 'node:path';

const FLAGSHIPS_24 = [
  'dsh-auto-review',
  'dsh-industry-research',
  'dsh-research-report',
  'dsh-memento',
  'dsh-permission-rules',
  'dsh-mcp-panel',
  'dsh-fund-research',
  'dsh-doublecheck',
  'dsh-data-quality',
  'dsh-library',
  'dsh-lsp-actions',
  'dsh-github-bot',
  'dsh-checkpoint-rewind',
  'dsh-session-sync',
  'dsh-local-ai',
  'dsh-security-pack',
  'dsh-audit-log',
  'dsh-review-inbox',
  'dsh-review-lenses',
  'dsh-check-pack',
  'dsh-einvoice',
  'dsh-fin-statement',
  'dsh-construction-doc-check',
  'dsh-sanctions',
];

const MAX_INLINE_ICON_BYTES = 32 * 1024;
const MAX_GENERATOR_ICON_BYTES = 256 * 1024;
const MAX_TOOL_DESC_CHARS = 300;
const BLOCKED_INSTALL_SCRIPTS = ['preinstall', 'install', 'postinstall'];

function readJsonWithBomCheck(filePath) {
  try {
    const raw = fs.readFileSync(filePath);
    const hasBom = raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf;
    const text = (hasBom ? raw.subarray(3) : raw).toString('utf8');
    return { data: JSON.parse(text), hasBom };
  } catch {
    return { data: null, hasBom: false };
  }
}

export function auditPluginDir(dir) {
  const findings = [];
  const add = (severity, code, message) => findings.push({ severity, code, message });

  const pkgPath = path.join(dir, 'package.json');
  const { data: pkg, hasBom } = readJsonWithBomCheck(pkgPath);
  if (!pkg) {
    add('error', 'PKG_MISSING', 'Missing or invalid package.json');
    return { dir, name: path.basename(dir), findings };
  }
  if (hasBom) {
    add('error', 'PKG_UTF8_BOM', 'package.json starts with UTF-8 BOM (crashes dsh-app-boot bare JSON.parse)');
  }

  const name = pkg.name || path.basename(dir);

  // 1. Format 1 bundle & compatibility gates
  if (pkg.private === true) {
    add('warn', 'PKG_PRIVATE', 'Root package.json has private: true (skipped by market generator unless workspace sub-package)');
  }
  const bundlePatch = pkg.dsh?.bundle?.patch;
  if (!bundlePatch) {
    add('error', 'BUNDLE_MISSING', 'Missing dsh.bundle.patch (excluded by plugin-market-generator)');
  } else {
    const patches = Array.isArray(bundlePatch) ? bundlePatch : [bundlePatch];
    for (const rel of patches) {
      if (!fs.existsSync(path.join(dir, rel))) {
        add('error', 'BUNDLE_PATCH_NOT_FOUND', `Declared dsh.bundle.patch does not exist: ${rel}`);
      }
    }
  }

  if (!pkg.engines?.dsh) {
    add('warn', 'ENGINES_DSH_MISSING', 'Missing engines.dsh (recommended explicit >=0.4.0-rc.1 <0.5.0-0)');
  }
  if (!pkg.engines?.node) {
    add('warn', 'ENGINES_NODE_MISSING', 'Missing engines.node (recommended ^24.22.3 || >=26.13.1 for DSH 0.4.1-alpha.1)');
  } else if (/\^22\./.test(String(pkg.engines.node))) {
    add('warn', 'ENGINES_NODE_LEGACY', `engines.node "${pkg.engines.node}" still advertises Node 22 (DSH 0.4.1-alpha.1 requires ^24.22.3 || >=26.13.1)`);
  }

  // 2. AEO description & 300-char Creator-mode truncation check
  const desc = typeof pkg.description === 'string' ? pkg.description.trim() : '';
  if (!desc) {
    add('error', 'DESC_MISSING', 'Missing package.json description');
  } else {
    if (desc.length > MAX_TOOL_DESC_CHARS) {
      add('warn', 'DESC_TRUNCATED', `description is ${desc.length} chars (>300 chars truncated by plugin_market tool)`);
    }
    if (/[\u4e00-\u9fff]/.test(desc) && !/[A-Za-z]{4,}/.test(desc)) {
      add('warn', 'DESC_NON_ENGLISH', 'package.json description appears Chinese-only (generator uses it as English fallback)');
    }
  }

  // 3. Keywords hygiene (2x MiniSearch weight)
  if (!Array.isArray(pkg.keywords) || pkg.keywords.length === 0) {
    add('warn', 'KEYWORDS_EMPTY', 'Missing keywords array (2x weight in Discover MiniSearch)');
  } else {
    const bad = pkg.keywords.filter((k) => typeof k !== 'string' || !k.trim());
    if (bad.length > 0) {
      add('error', 'KEYWORDS_INVALID', 'keywords contains non-string or blank entries (generator drops entire field on non-string)');
    }
    const lowerSet = new Set(pkg.keywords.filter((k) => typeof k === 'string').map((k) => k.trim().toLowerCase()));
    if (lowerSet.size < pkg.keywords.length) {
      add('warn', 'KEYWORDS_DUPLICATE', 'keywords contains case-insensitive duplicates');
    }
    if (pkg.keywords.length < 5) {
      add('warn', 'KEYWORDS_SPARSE', `Only ${pkg.keywords.length} keywords (recommend 6-10 high-intent terms)`);
    }
  }

  // 4. Icon check (<= 32 KiB inline ideal, <= 256 KiB generator hard max)
  const iconField = typeof pkg.icon === 'string' ? pkg.icon : null;
  if (iconField) {
    const iconAbs = path.join(dir, iconField);
    if (!fs.existsSync(iconAbs)) {
      add('error', 'ICON_NOT_FOUND', `Declared icon not found: ${iconField}`);
    } else {
      const size = fs.statSync(iconAbs).size;
      if (size > MAX_GENERATOR_ICON_BYTES) {
        add('error', 'ICON_TOO_LARGE', `Icon ${iconField} is ${size} bytes (>256 KiB generator limit)`);
      } else if (size > MAX_INLINE_ICON_BYTES) {
        add('warn', 'ICON_NOT_INLINEABLE', `Icon ${iconField} is ${size} bytes (>32 KiB Format 1 inline limit)`);
      }
    }
  } else if (fs.existsSync(path.join(dir, 'icon.svg')) || fs.existsSync(path.join(dir, 'icon.png'))) {
    add('warn', 'ICON_UNDECLARED', 'icon.svg/icon.png exists on disk but package.json omits top-level "icon" field');
  }

  // 5. 2026 supply-chain & multi-channel gates (install scripts, prepare, binding.gyp, remote deps, repository backlink)
  const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
  for (const hook of BLOCKED_INSTALL_SCRIPTS) {
    if (typeof scripts[hook] === 'string' && scripts[hook].trim()) {
      add('error', 'INSTALL_SCRIPT_FORBIDDEN', `package.json defines "${hook}" script (blocked by dshmarket & npm v12 defaults)`);
    }
  }
  if (typeof scripts.prepare === 'string' && scripts.prepare.trim()) {
    add('warn', 'LIFECYCLE_PREPARE', 'package.json defines "prepare" script (verify dshfind requiresBuildAllowance: false impact)');
  }
  if (fs.existsSync(path.join(dir, 'binding.gyp'))) {
    add('error', 'BINDING_GYP_DETECTED', 'binding.gyp detected (implicit native build risk; requires explicit waiver)');
  }
  const deps = { ...(pkg.dependencies || {}), ...(pkg.optionalDependencies || {}) };
  for (const [depName, depSpec] of Object.entries(deps)) {
    if (typeof depSpec === 'string' && /^(git\+|github:|https?:\/\/)/i.test(depSpec.trim())) {
      add('error', 'REMOTE_DEP_FORBIDDEN', `Dependency "${depName}" uses remote/git spec "${depSpec}" (violates npm v12 --allow-git=none)`);
    }
  }
  const repoUrl = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
  if (!repoUrl || !String(repoUrl).trim()) {
    add('warn', 'REPOSITORY_MISSING', 'Missing package.json repository URL (required by awesome-dsh-plugin & dshfind backlink)');
  }
  if (Array.isArray(pkg.dsh?.labels) && pkg.dsh.labels.length === 0) {
    add('warn', 'LABELS_EMPTY', 'dsh.labels is an empty array (add 2-4 concise tags for Discover MiniSearch)');
  }

  // 6. Bilingual locale check
  const hasZh = fs.existsSync(path.join(dir, 'locale', 'zh.json'));
  const hasEn = fs.existsSync(path.join(dir, 'locale', 'en.json'));
  if (hasZh && !hasEn) {
    add('warn', 'LOCALE_EN_MISSING', 'locale/zh.json exists without locale/en.json (generator requires en fallback)');
  }

  return { dir, name, version: pkg.version || '0.0.0', findings };
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    console.log([
      'Usage:',
      '  node market-preflight.mjs <repo-dir...>',
      '  node market-preflight.mjs --all-flagships --repos-dir <path>',
    ].join('\n'));
    process.exit(0);
  }
  let targets = [];
  if (args.includes('--all-flagships')) {
    const idx = args.indexOf('--repos-dir');
    const reposDir = idx >= 0 && args[idx + 1] ? args[idx + 1] : path.resolve('repos');
    targets = FLAGSHIPS_24.map((r) => path.join(reposDir, r));
  } else if (args.length > 0) {
    targets = args.map((p) => path.resolve(p));
  } else {
    targets = [process.cwd()];
  }

  let totalErrors = 0;
  let totalWarns = 0;
  const results = targets.map(auditPluginDir);

  for (const r of results) {
    const errs = r.findings.filter((f) => f.severity === 'error');
    const warns = r.findings.filter((f) => f.severity === 'warn');
    totalErrors += errs.length;
    totalWarns += warns.length;
    const badge = errs.length > 0 ? 'FAIL' : warns.length > 0 ? 'WARN' : 'PASS';
    console.log(`[${badge}] ${r.name}@${r.version} (${errs.length} error, ${warns.length} warn)`);
    for (const f of r.findings) {
      console.log(`  - ${f.severity.toUpperCase()} [${f.code}] ${f.message}`);
    }
  }

  console.log(`\nSummary: ${results.length} packages checked — ${totalErrors} error(s), ${totalWarns} warning(s).`);
  process.exit(totalErrors > 0 ? 1 : 0);
}

main();
