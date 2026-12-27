#!/usr/bin/env node
/**
 * batch-fix-manifests.mjs
 *
 * 零依赖批量修复 DSH 插件仓库 package.json 的机械合规项：
 * 1. engines.dsh: 将 `<0.4.0` / `<0.5.0`（未带 `-0`）修复为 `<0.4.0-0` / `<0.5.0-0`，避免 includePrerelease:true 放行下一大版本预发布
 * 2. homepage / bugs: auto-fill when repository.url points at github.com/<owner>/<repo>
 * 3. files: 剔除误打包的内部草稿文件（SUMMARY.md / RELEASE-HANDOFF.md / release-handoff / _scratch / .tmp）
 * 4. dsh.dshWorkshop: 若 dsh 对象内误嵌套了过时 dshWorkshop 且顶层已存在 dshWorkshop，自动清除
 * 5. peerDependencies: 去重完全相同的 `||` 分支
 * 6. 报告所有 description 超过 300 UTF-16 code units 的仓库（不自动截断，避免丢失免责声明）
 *
 * 用法：
 *   node scripts/batch-fix-manifests.mjs            # 默认仅预览 (dry-run)
 *   node scripts/batch-fix-manifests.mjs --apply    # 实际写回文件
 *   node scripts/batch-fix-manifests.mjs --root ./repos --owner PerryLink --apply
 */

import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
if (args.includes('-h') || args.includes('--help')) {
  console.log([
    'Usage: node batch-fix-manifests.mjs [--root <repos-dir>] [--owner <github-owner>] [--apply]',
    'Dry-run by default; pass --apply to write package.json changes.',
  ].join('\n'));
  process.exit(0);
}
const APPLY = args.includes('--apply');
const rootIdx = args.indexOf('--root');
const REPOS_ROOT = rootIdx >= 0 && args[rootIdx + 1]
  ? path.resolve(args[rootIdx + 1])
  : path.resolve('repos');
const ownerIdx = args.indexOf('--owner');
const OWNER = ownerIdx >= 0 && args[ownerIdx + 1] ? args[ownerIdx + 1] : 'PerryLink';

// Batch 11 明确冻结/退役/迁移占位仓与外部参考仓，默认跳过写入
const SKIP_DIRS = new Set([
  'dsh-os',
  'dsh-locator',
  'dsh-reach',
  'dsh-minigames',
  'dsh-community-bench',
  'dsh-plugin-template-kun2',
  // Batch 11 moved/retired/frozen placeholders (dsh-claude-move & dsh-data-quality are ACTIVE, not skipped)
  'dsh-adapter-codex',
  'dsh-adapter-opencode',
  'dsh-adapter-hermes',
  'dsh-memory-bridge',
  'dsh-session-import',
  'dsh-skill-pack-security',
  'dsh-plugin-doctor',
  'dsh-plugin-upgrade',
  'dsh-plugin-levels',
  'dsh-plugin-attestation',
  'dsh-plugin-index',
  'dsh-plugin-registry',
  'dsh-plugin-showcase',
  'dsh-plugin-catalog-legacy',
  'dsh-bench-legacy',
]);

const JUNK_FILE_ENTRIES = new Set([
  'SUMMARY.md',
  'RELEASE-HANDOFF.md',
  'release-handoff',
  'release-handoff/',
  '_scratch',
  '_scratch/',
  '.tmp',
  '.tmp/',
]);

function deriveGithubWebUrl(repoField, owner = OWNER) {
  const raw = typeof repoField === 'string' ? repoField : repoField?.url;
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .trim()
    .replace(/^git\+/, '')
    .replace(/\.git$/, '');
  if (!cleaned.startsWith(`https://github.com/${owner}/`)) return null;
  return cleaned;
}

function dedupeOrBranches(rangeStr) {
  if (typeof rangeStr !== 'string' || !rangeStr.includes('||')) return rangeStr;
  const parts = rangeStr.split('||').map((s) => s.trim()).filter(Boolean);
  const seen = new Set();
  const deduped = [];
  for (const p of parts) {
    if (!seen.has(p)) {
      seen.add(p);
      deduped.push(p);
    }
  }
  return deduped.join(' || ');
}

function fixEnginesDsh(val) {
  if (typeof val !== 'string') return val;
  // 把所有 `<0.4.0` / `<0.5.0` 且后面不是 `-` 的改为 `<0.4.0-0` / `<0.5.0-0`
  let next = val.replace(/<(0\.[45]\.0)(?![-\d.])/g, '<$1-0');
  next = dedupeOrBranches(next);
  return next;
}

function processPackageJson(pkgPath, repoName) {
  const raw = fs.readFileSync(pkgPath, 'utf8');
  let pkg;
  try {
    pkg = JSON.parse(raw);
  } catch (err) {
    return { repoName, error: `JSON parse error: ${err.message}` };
  }

  const changes = [];
  const warnings = [];

  // Only process repositories owned by the configured GitHub owner; skip other private packages.
  const ghUrl = deriveGithubWebUrl(pkg.repository);
  if (!ghUrl && pkg.private === true) {
    return { repoName, skipped: true, reason: `private non-${OWNER} package` };
  }

  // 1. engines.dsh
  if (pkg.engines && typeof pkg.engines.dsh === 'string') {
    const fixedDsh = fixEnginesDsh(pkg.engines.dsh);
    if (fixedDsh !== pkg.engines.dsh) {
      changes.push(`engines.dsh: "${pkg.engines.dsh}" -> "${fixedDsh}"`);
      pkg.engines.dsh = fixedDsh;
    }
  }

  // 2. homepage & bugs
  if (ghUrl && !pkg.private) {
    if (!pkg.homepage) {
      pkg.homepage = `${ghUrl}#readme`;
      changes.push(`+ homepage: "${pkg.homepage}"`);
    }
    if (!pkg.bugs) {
      pkg.bugs = { url: `${ghUrl}/issues` };
      changes.push(`+ bugs.url: "${pkg.bugs.url}"`);
    }
  }

  // 3. files junk removal
  if (Array.isArray(pkg.files)) {
    const filtered = pkg.files.filter((entry) => !JUNK_FILE_ENTRIES.has(entry));
    if (filtered.length !== pkg.files.length) {
      const removed = pkg.files.filter((entry) => JUNK_FILE_ENTRIES.has(entry));
      pkg.files = filtered;
      changes.push(`- files junk: ${removed.join(', ')}`);
    }
  }

  // 4. dsh.dshWorkshop 脏嵌套清理
  if (pkg.dsh && typeof pkg.dsh === 'object' && 'dshWorkshop' in pkg.dsh && pkg.dshWorkshop) {
    delete pkg.dsh.dshWorkshop;
    changes.push('- dsh.dshWorkshop (redundant nested copy)');
  }

  // 5. peerDependencies 重复分支去重
  if (pkg.peerDependencies && typeof pkg.peerDependencies === 'object') {
    for (const [k, v] of Object.entries(pkg.peerDependencies)) {
      if (typeof v === 'string') {
        const deduped = dedupeOrBranches(v);
        if (deduped !== v) {
          pkg.peerDependencies[k] = deduped;
          changes.push(`dedupe peerDependencies["${k}"]`);
        }
      }
    }
  }

  // 6. description 长度审计（300 UTF-16 code units 硬截断线）
  if (typeof pkg.description === 'string' && pkg.description.length > 300) {
    warnings.push(`description length=${pkg.description.length} (>300): ${pkg.description}`);
  }

  // 7. dsh.bundle.platforms 检查是否误用 macos
  if (Array.isArray(pkg.dsh?.bundle?.platforms) && pkg.dsh.bundle.platforms.includes('macos')) {
    pkg.dsh.bundle.platforms = pkg.dsh.bundle.platforms.map((p) => (p === 'macos' ? 'darwin' : p));
    changes.push('dsh.bundle.platforms: "macos" -> "darwin"');
  }

  if (changes.length > 0 && APPLY) {
    const indent = raw.includes('\n  "') ? 2 : 2;
    const eol = raw.includes('\r\n') ? '\r\n' : '\n';
    const trailingNewline = raw.endsWith('\n') ? eol : '';
    const out = JSON.stringify(pkg, null, indent).replace(/\n/g, eol) + trailingNewline;
    fs.writeFileSync(pkgPath, out, 'utf8');
  }

  return { repoName, changes, warnings };
}

function main() {
  if (!fs.existsSync(REPOS_ROOT)) {
    console.error(`[ERROR] Repos root not found: ${REPOS_ROOT}`);
    process.exit(1);
  }

  const entries = fs.readdirSync(REPOS_ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  let scanned = 0;
  let modified = 0;
  let skipped = 0;
  const longDescriptions = [];
  const errors = [];

  for (const dir of entries) {
    if (SKIP_DIRS.has(dir)) {
      skipped++;
      continue;
    }
    const pkgPath = path.join(REPOS_ROOT, dir, 'package.json');
    if (!fs.existsSync(pkgPath)) continue;
    scanned++;

    const res = processPackageJson(pkgPath, dir);
    if (res.error) {
      errors.push(res);
      continue;
    }
    if (res.skipped) {
      skipped++;
      continue;
    }
    if (res.changes.length > 0) {
      modified++;
      console.log(`[${APPLY ? 'FIXED' : 'DRY-RUN'}] ${dir}`);
      for (const c of res.changes) console.log(`    ${c}`);
    }
    if (res.warnings.length > 0) {
      for (const w of res.warnings) {
        longDescriptions.push({ dir, warning: w });
      }
    }
  }

  console.log('\n=== SUMMARY ===');
  console.log(`Mode: ${APPLY ? 'APPLY (files updated)' : 'DRY-RUN (no files modified)'}`);
  console.log(`Scanned: ${scanned} | ${APPLY ? 'Modified' : 'Would modify'}: ${modified} | Skipped: ${skipped} | Errors: ${errors.length}`);

  if (longDescriptions.length > 0) {
    console.log(`\n=== DESCRIPTIONS > 300 CHARS (${longDescriptions.length}) ===`);
    for (const item of longDescriptions) {
      console.log(`- ${item.dir}: ${item.warning}`);
    }
  }

  if (errors.length > 0) {
    console.log('\n=== ERRORS ===');
    for (const e of errors) console.log(`- ${e.repoName}: ${e.error}`);
    process.exitCode = 1;
  }
}

main();
