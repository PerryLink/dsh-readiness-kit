#!/usr/bin/env node
/**
 * audit-repos.mjs
 * 零外部依赖、纯 Node.js ESM (Node 22/24, Windows/macOS/Linux 通用) 只读本地全量仓库审计脚本
 *
 * 硬性约束：
 * - 绝对只读：不向任何子仓库写入、修改或执行 git 命令
 * - 仅向 --out-dir 输出：
 *   1) portfolio-audit-report.md
 *   2) portfolio-audit-ledger.csv (UTF-8 BOM)
 */

import fs from 'node:fs';
import path from 'node:path';

// ---------------------------------------------------------------------------
// 配置常量
// ---------------------------------------------------------------------------

const DEFAULT_REPOS_DIR = './repos';
const DEFAULT_OUT_DIR = './readiness-reports';

const MD_REPORT_NAME = 'portfolio-audit-report.md';
const CSV_REPORT_NAME = 'portfolio-audit-ledger.csv';

const ARCHETYPES = [
  'runtime-plugin',
  'domain-checker',
  'skill-only',
  'hybrid-local-model',
  'cli-or-lib',
  'action',
  'catalog-or-portal',
  'unknown',
];

const LIFECYCLES = ['active', 'frozen', 'moved-pointer', 'retired'];

const BUNDLE_ARCHETYPES = new Set([
  'runtime-plugin',
  'domain-checker',
  'skill-only',
  'hybrid-local-model',
]);

const ILLEGAL_PLATFORM_ALIASES = new Set([
  'macos',
  'osx',
  'mac',
  'windows',
  'win',
  'win64',
  'x64',
  'arm64',
]);

const NATIVE_DEP_KEYWORDS = [
  'onnxruntime-node',
  'node-gyp',
  'better-sqlite3',
];

const HYGIENE_EXACT_NAMES = new Set([
  '.tmp',
  '_scratch',
  'SUMMARY.md',
  'RELEASE-HANDOFF.md',
  'release-handoff',
]);

const MAX_DOC_BYTES = 256 * 1024;
const MAX_CODE_FILE_BYTES = 256 * 1024;
const MAX_CODE_FILES_PER_REPO = 60;
const MAX_SCAN_DEPTH = 4;

const IGNORED_SCAN_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  'coverage',
  '.next',
  '.turbo',
  '.cache',
  '__pycache__',
  '.venv',
  'venv',
]);

const CODE_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.tsx', '.jsx']);

// ---------------------------------------------------------------------------
// CLI 参数解析
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  let reposDir = DEFAULT_REPOS_DIR;
  let outDir = DEFAULT_OUT_DIR;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--repos-dir' && i + 1 < argv.length) {
      reposDir = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--repos-dir=')) {
      reposDir = arg.slice('--repos-dir='.length);
    } else if (arg === '--out-dir' && i + 1 < argv.length) {
      outDir = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--out-dir=')) {
      outDir = arg.slice('--out-dir='.length);
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        [
          'Usage: node audit-repos.mjs [--repos-dir <path>] [--out-dir <path>]',
          `  --repos-dir  待审计仓库根目录（默认 ${DEFAULT_REPOS_DIR}）`,
          `  --out-dir    报告输出目录（默认 ${DEFAULT_OUT_DIR}）`,
        ].join('\n'),
      );
      process.exit(0);
    }
  }

  return {
    reposDir: path.resolve(reposDir),
    outDir: path.resolve(outDir),
  };
}

// ---------------------------------------------------------------------------
// 只读文件系统辅助函数
// ---------------------------------------------------------------------------

function safeStat(targetPath) {
  try {
    return fs.statSync(targetPath);
  } catch {
    return null;
  }
}

function safeReadDir(dirPath) {
  try {
    return fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return [];
  }
}

function safeReadText(filePath, maxBytes = MAX_DOC_BYTES) {
  const st = safeStat(filePath);
  if (!st || !st.isFile()) return null;
  if (st.size === 0) return '';
  if (st.size > maxBytes) {
    let fd;
    try {
      fd = fs.openSync(filePath, 'r');
      const buf = Buffer.alloc(maxBytes);
      const bytesRead = fs.readSync(fd, buf, 0, maxBytes, 0);
      return buf.subarray(0, bytesRead).toString('utf8');
    } catch {
      return null;
    } finally {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore
        }
      }
    }
  }
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

function safeReadJson(filePath) {
  const raw = safeReadText(filePath, 1024 * 1024);
  if (raw === null) return { exists: false, ok: false, data: null, error: null };
  try {
    const clean = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
    return { exists: true, ok: true, data: JSON.parse(clean), error: null };
  } catch (err) {
    return {
      exists: true,
      ok: false,
      data: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function findFileCaseInsensitive(dirPath, candidates) {
  const entries = safeReadDir(dirPath);
  const byLower = new Map();
  for (const e of entries) {
    if (e.isFile()) byLower.set(e.name.toLowerCase(), e.name);
  }
  for (const name of candidates) {
    const hit = byLower.get(name.toLowerCase());
    if (hit) return path.join(dirPath, hit);
  }
  return null;
}

function collectCodeFiles(repoPath) {
  const files = [];
  const rootCandidates = ['index.js', 'index.mjs', 'index.ts'];
  for (const name of rootCandidates) {
    const full = path.join(repoPath, name);
    const st = safeStat(full);
    if (st && st.isFile() && st.size <= MAX_CODE_FILE_BYTES) {
      files.push(full);
    }
  }

  const walk = (dirPath, depth) => {
    if (depth > MAX_SCAN_DEPTH || files.length >= MAX_CODE_FILES_PER_REPO) return;
    const entries = safeReadDir(dirPath);
    for (const entry of entries) {
      if (files.length >= MAX_CODE_FILES_PER_REPO) break;
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        if (!IGNORED_SCAN_DIRS.has(entry.name) && !entry.name.startsWith('.')) {
          walk(full, depth + 1);
        }
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (CODE_EXTENSIONS.has(ext)) {
          const st = safeStat(full);
          if (st && st.size <= MAX_CODE_FILE_BYTES) {
            files.push(full);
          }
        }
      }
    }
  };

  for (const sub of ['src', 'lib']) {
    const subPath = path.join(repoPath, sub);
    const st = safeStat(subPath);
    if (st && st.isDirectory()) {
      walk(subPath, 1);
    }
  }

  return [...new Set(files)].slice(0, MAX_CODE_FILES_PER_REPO);
}

function findSkillFiles(repoPath) {
  const result = [];
  const rootSkill = findFileCaseInsensitive(repoPath, ['SKILL.md']);
  if (rootSkill) result.push(rootSkill);

  for (const sub of ['skills', 'skill']) {
    const subDir = path.join(repoPath, sub);
    const st = safeStat(subDir);
    if (!st || !st.isDirectory()) continue;
    const direct = findFileCaseInsensitive(subDir, ['SKILL.md']);
    if (direct) result.push(direct);
    for (const entry of safeReadDir(subDir)) {
      if (!entry.isDirectory()) continue;
      const nested = findFileCaseInsensitive(path.join(subDir, entry.name), ['SKILL.md']);
      if (nested) result.push(nested);
    }
  }
  return [...new Set(result)];
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function collectAllDeps(pkg) {
  if (!pkg || typeof pkg !== 'object') return {};
  return {
    ...(isPlainObject(pkg.dependencies) ? pkg.dependencies : {}),
    ...(isPlainObject(pkg.devDependencies) ? pkg.devDependencies : {}),
    ...(isPlainObject(pkg.optionalDependencies) ? pkg.optionalDependencies : {}),
    ...(isPlainObject(pkg.peerDependencies) ? pkg.peerDependencies : {}),
  };
}

// ---------------------------------------------------------------------------
// 双轴分类：archetype × lifecycle
// ---------------------------------------------------------------------------

function classifyArchetype(dirName, repoPath, pkg, rootEntries) {
  const rootFilesLower = new Set(
    rootEntries.filter((e) => e.isFile()).map((e) => e.name.toLowerCase()),
  );
  const rootDirsLower = new Set(
    rootEntries.filter((e) => e.isDirectory()).map((e) => e.name.toLowerCase()),
  );

  const pkgName = typeof pkg?.name === 'string' ? pkg.name : '';
  const pkgDesc = typeof pkg?.description === 'string' ? pkg.description : '';
  const hasPkg = Boolean(pkg);
  const hasDshBundle = isPlainObject(pkg?.dsh) && isPlainObject(pkg.dsh.bundle);
  const allDeps = collectAllDeps(pkg);
  const allDepNames = Object.keys(allDeps);

  if (rootFilesLower.has('action.yml') || rootFilesLower.has('action.yaml')) {
    return { archetype: 'action', reason: '根目录含 action.yml/action.yaml' };
  }

  const isPhocinae = /phocinae/i.test(dirName) || /phocinae/i.test(pkgName);
  const hasOnnxDep = allDepNames.some((d) => /onnxruntime/i.test(d));
  const hasPythonServer =
    (rootFilesLower.has('server.py') ||
      rootFilesLower.has('app.py') ||
      rootFilesLower.has('requirements.txt') ||
      rootFilesLower.has('pyproject.toml')) &&
    (hasOnnxDep || /onnx|model|inference|local-model|whisper|llama|python/i.test(`${dirName} ${pkgName} ${pkgDesc}`));
  if (isPhocinae || hasOnnxDep || hasPythonServer) {
    const why = isPhocinae
      ? '匹配 dsh-phocinae'
      : hasOnnxDep
        ? '依赖含 onnxruntime'
        : '含 Python 服务端与本地模型特征';
    return { archetype: 'hybrid-local-model', reason: why };
  }

  const checkPattern = /(?:-check|-qc)$/i;
  const isCheckPack = /check-pack/i.test(dirName) || /check-pack/i.test(pkgName);
  if (checkPattern.test(dirName) || checkPattern.test(pkgName) || isCheckPack) {
    return { archetype: 'domain-checker', reason: '名称匹配 -check/-qc 或 check-pack' };
  }

  const isCatalogOrPortal = /(?:catalog|portal)/i.test(dirName) || /(?:catalog|portal)/i.test(pkgName);
  if (isCatalogOrPortal && (!hasPkg || !hasDshBundle || pkg?.private === true)) {
    return {
      archetype: 'catalog-or-portal',
      reason: '含 catalog/portal 且无 dsh.bundle / private:true / 无 package.json',
    };
  }

  const cliLibDescRe = /\b(?:library|cli|spec|standards|scaffold|start|primer|codemod|test-kit)\b/i;
  if (hasPkg && !hasDshBundle && (Boolean(pkg?.bin) || cliLibDescRe.test(`${pkgDesc} ${pkgName}`))) {
    return {
      archetype: 'cli-or-lib',
      reason: pkg?.bin ? '无 dsh.bundle 且含 bin' : '无 dsh.bundle 且描述匹配 CLI/库关键词',
    };
  }

  const skillFiles = findSkillFiles(repoPath);
  const hasSrcDir = rootDirsLower.has('src');
  const scripts = isPlainObject(pkg?.scripts) ? pkg.scripts : {};
  const hasBuildOrFrontendScript = Object.keys(scripts).some((k) =>
    /^(?:build|dev|vite|webpack|tsc|bundle|compile|preview|storybook)$/i.test(k),
  );
  if (skillFiles.length > 0 && (!hasSrcDir || !hasBuildOrFrontendScript)) {
    return {
      archetype: 'skill-only',
      reason: !hasSrcDir ? '含 SKILL.md 且无 src/' : '含 SKILL.md 且无前端/构建脚本',
    };
  }

  if (hasPkg) {
    return { archetype: 'runtime-plugin', reason: '其余带 package.json 的 DSH 插件' };
  }

  return { archetype: 'unknown', reason: '无 package.json 且未匹配已知原型' };
}

function detectDocSignals(text) {
  if (!text) return [];
  const signals = [];
  if (/\bRETIRED\b|已退役/i.test(text)) signals.push('retired');
  if (/\bMOVED\s+to\b|迁移指针|pointer\s*\/\s*backup/i.test(text)) signals.push('moved-pointer');
  if (/\bFROZEN\b|已冻结/i.test(text)) signals.push('frozen');
  if (
    /(?:^|\n)[^\n]*(?:status|lifecycle|状态)\s*[:：]\s*\*{0,2}active\b/i.test(text) ||
    /\bactive\s+(?:plugin|maintenance|development|repo|repository)\b|维护中/i.test(text)
  ) {
    signals.push('active');
  }
  return signals;
}

function classifyLifecycle(repoPath, pkg) {
  const docSpecs = [
    { label: 'README.md', path: findFileCaseInsensitive(repoPath, ['README.md']) },
    { label: 'AGENTS.md', path: findFileCaseInsensitive(repoPath, ['AGENTS.md']) },
    { label: 'ARCHITECTURE.md', path: findFileCaseInsensitive(repoPath, ['ARCHITECTURE.md']) },
  ];

  const signalsBySource = {};
  const foundSignals = new Set();

  for (const spec of docSpecs) {
    if (!spec.path) continue;
    const text = safeReadText(spec.path);
    const sigs = detectDocSignals(text);
    if (sigs.length > 0) {
      signalsBySource[spec.label] = sigs;
      for (const s of sigs) foundSignals.add(s);
    }
  }

  if (pkg) {
    const pkgTextParts = [];
    if (typeof pkg.description === 'string') pkgTextParts.push(pkg.description);
    if (typeof pkg.deprecated === 'string' && pkg.deprecated.trim()) {
      pkgTextParts.push('RETIRED ' + pkg.deprecated);
    } else if (pkg.deprecated === true) {
      pkgTextParts.push('RETIRED');
    }
    if (typeof pkg.dsh?.lifecycle === 'string') pkgTextParts.push(pkg.dsh.lifecycle);
    if (typeof pkg.dsh?.status === 'string') pkgTextParts.push(pkg.dsh.status);
    const pkgSigs = detectDocSignals(pkgTextParts.join('\n'));
    if (pkgSigs.length > 0) {
      signalsBySource['package.json'] = pkgSigs;
      for (const s of pkgSigs) foundSignals.add(s);
    }
  }

  let lifecycle = 'active';
  if (foundSignals.has('retired')) {
    lifecycle = 'retired';
  } else if (foundSignals.has('moved-pointer')) {
    lifecycle = 'moved-pointer';
  } else if (foundSignals.has('frozen')) {
    lifecycle = 'frozen';
  }

  const conflicts = [];
  const readmeSigs = signalsBySource['README.md'] || [];
  const otherSources = ['AGENTS.md', 'ARCHITECTURE.md', 'package.json'];

  const nonActiveStates = ['retired', 'moved-pointer', 'frozen'];
  const readmeHasActive = readmeSigs.includes('active');
  const readmeNonActive = readmeSigs.filter((s) => nonActiveStates.includes(s));

  for (const src of otherSources) {
    const sigs = signalsBySource[src] || [];
    const srcNonActive = sigs.filter((s) => nonActiveStates.includes(s));
    const srcActive = sigs.includes('active');

    if (readmeHasActive && readmeNonActive.length === 0 && srcNonActive.length > 0) {
      conflicts.push(`README.md 标记 active，但 ${src} 标记 ${srcNonActive.join('/')}`);
    } else if (readmeNonActive.length > 0 && srcActive && srcNonActive.length === 0) {
      conflicts.push(`README.md 标记 ${readmeNonActive.join('/')}，但 ${src} 标记 active`);
    }
  }

  for (const [src, sigs] of Object.entries(signalsBySource)) {
    const srcNonActive = sigs.filter((s) => nonActiveStates.includes(s));
    if (sigs.includes('active') && srcNonActive.length > 0) {
      conflicts.push(`${src} 同时含 active 与 ${srcNonActive.join('/')}`);
    }
  }

  return {
    lifecycle,
    signalsBySource,
    conflicts: [...new Set(conflicts)],
  };
}

// ---------------------------------------------------------------------------
// 静态检查项（按 archetype × lifecycle 路由）
// ---------------------------------------------------------------------------

function makeCheck(status, messages = []) {
  return { status, messages };
}

function checkBundle(archetype, lifecycle, pkg) {
  if (lifecycle !== 'active' || !BUNDLE_ARCHETYPES.has(archetype)) {
    return makeCheck('N/A', [`路由跳过 (${archetype} × ${lifecycle})`]);
  }
  if (!pkg) {
    return makeCheck('FAIL', ['缺少有效 package.json，无法验证 dsh.bundle']);
  }
  const issues = [];
  let severity = 'PASS';

  if (pkg.private === true) {
    issues.push('private === true（阻塞市场分发）');
    severity = 'FAIL';
  }
  const patch = pkg?.dsh?.bundle?.patch;
  const hasPatch =
    (typeof patch === 'string' && patch.trim().length > 0) ||
    (Array.isArray(patch) && patch.length > 0);
  if (!hasPatch) {
    issues.push('未声明 dsh.bundle.patch');
    severity = 'FAIL';
  }
  const platforms = pkg?.dsh?.bundle?.platforms;
  if (Array.isArray(platforms)) {
    const illegal = platforms.filter(
      (p) => typeof p === 'string' && ILLEGAL_PLATFORM_ALIASES.has(p.trim().toLowerCase()),
    );
    if (illegal.length > 0) {
      issues.push(`dsh.bundle.platforms 含非法别名: ${illegal.join(', ')}`);
      severity = 'FAIL';
    }
  }

  return makeCheck(severity, issues);
}

function checkEnginesDsh(archetype, lifecycle, pkg) {
  if (lifecycle !== 'active' || !BUNDLE_ARCHETYPES.has(archetype)) {
    return makeCheck('N/A', [`路由跳过 (${archetype} × ${lifecycle})`]);
  }
  if (!pkg) {
    return makeCheck('FAIL', ['缺少有效 package.json，无法检查 engines.dsh']);
  }
  const raw = pkg?.engines?.dsh;
  if (typeof raw !== 'string' || !raw.trim()) {
    return makeCheck('FAIL', ['缺失 engines.dsh']);
  }

  const issues = [];
  let status = 'PASS';

  if (/workspace:\s*\*/i.test(raw)) {
    issues.push(`engines.dsh 含 workspace:* (${raw})`);
    status = 'FAIL';
  }

  const ltMatches = [...raw.matchAll(/<\s*(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/g)].map((m) => m[1]);
  if (ltMatches.length > 1) {
    const uniqueLt = [...new Set(ltMatches)];
    if (uniqueLt.length > 1) {
      issues.push(`engines.dsh 疑似含冗余上界分支: <${uniqueLt.join(' & <')} (${raw})`);
    } else {
      issues.push(`engines.dsh 重复声明上界: <${uniqueLt[0]} (${raw})`);
    }
    if (status === 'PASS') status = 'WARN';
  }

  if (/<\s*0\.3\.0(?:-(?!rc)\w+|\b)/i.test(raw) || /<\s*0\.3\.0-0\b/.test(raw)) {
    if (/<\s*0\.3\.0(?!\d|-rc)/.test(raw) && !/>=\s*0\.3\.0/.test(raw) && !/<\s*0\.[45]\.0/.test(raw)) {
      issues.push(`仍锁在 <0.3.0，未覆盖 0.3.0/0.4.0 正式版与 RC (${raw})`);
      if (status === 'PASS') status = 'WARN';
    }
  }

  const missingZeroPre = [...raw.matchAll(/<\s*(\d+\.\d+\.\d+)(?![0-9A-Za-z.-])/g)].map((m) => m[1]);
  if (missingZeroPre.length > 0) {
    issues.push(`上界漏写 -0 预发布后缀: <${missingZeroPre.join(', <')}（建议 <X.Y.Z-0）`);
    if (status === 'PASS') status = 'WARN';
  }

  return makeCheck(status, issues);
}

function checkMetadata(archetype, lifecycle, pkg) {
  if (lifecycle !== 'active' || archetype === 'catalog-or-portal' || archetype === 'action') {
    return makeCheck('N/A', [`路由跳过 (${archetype} × ${lifecycle})`]);
  }
  if (!pkg) {
    return makeCheck('FAIL', ['缺少有效 package.json，无法检查元数据']);
  }

  const issues = [];
  let status = 'PASS';
  const elevate = (next) => {
    if (next === 'FAIL' || (next === 'WARN' && status === 'PASS')) status = next;
  };

  if (typeof pkg.homepage !== 'string' || !/^https:\/\//i.test(pkg.homepage.trim())) {
    issues.push(`homepage 未显式使用 https:// (${pkg.homepage || '缺失'})`);
    elevate('WARN');
  }

  const hasRepo =
    (typeof pkg.repository === 'string' && pkg.repository.trim().length > 0) ||
    (isPlainObject(pkg.repository) && typeof pkg.repository.url === 'string' && pkg.repository.url.trim().length > 0);
  if (!hasRepo) {
    issues.push('缺失 repository 字段');
    elevate('WARN');
  }

  if (!Array.isArray(pkg.files) || pkg.files.length === 0) {
    issues.push('缺失 files 白名单');
    elevate('WARN');
  }

  const desc = typeof pkg.description === 'string' ? pkg.description : '';
  if (!desc.trim()) {
    issues.push('缺失 description');
    elevate('FAIL');
  } else {
    if (!/[A-Za-z]/.test(desc)) {
      issues.push('description 不含英文字符');
      elevate('WARN');
    } else {
      const len = desc.length;
      const hasHighSurrogate = /[\uD800-\uDBFF]/.test(desc);
      if (len > 300) {
        issues.push(`description UTF-16 长度超 300（当前 ${len}）`);
        elevate('FAIL');
      } else if (len >= 280 && len <= 305 && hasHighSurrogate) {
        issues.push(`description 长度 ${len}（280–305 区间）且含高代理项 Emoji，有截断风险`);
        elevate('WARN');
      }
    }
    const negatedDescRe = /\b(non-?goals?|not\s+for|does\s+not|do\s+not|won't|never\s+use\s+for)\b|不适合|不做|非用于/i;
    if (negatedDescRe.test(desc)) {
      issues.push('CTX-003: description 含否定式 Non-goals 措辞（MiniSearch 无否定解析，会污染索引并稀释 BM25+，请移至 README 正文）');
      elevate('WARN');
    }
  }

  if (isPlainObject(pkg.dependencies)) {
    const deepseekDeps = Object.keys(pkg.dependencies).filter((k) => k.startsWith('@deepseek-ai/'));
    if (deepseekDeps.length > 0) {
      issues.push(`dependencies 误含 @deepseek-ai/*: ${deepseekDeps.join(', ')}`);
      elevate('FAIL');
    }
  }

  return makeCheck(status, issues);
}

function checkHygiene(lifecycle, rootEntries, pkg) {
  const issues = [];
  let status = 'PASS';
  const elevate = (next) => {
    if (next === 'FAIL' || (next === 'WARN' && status === 'PASS')) status = next;
  };

  for (const entry of rootEntries) {
    const name = entry.name;
    const lower = name.toLowerCase();
    if (HYGIENE_EXACT_NAMES.has(name) || HYGIENE_EXACT_NAMES.has(lower)) {
      issues.push(`根目录残留: ${name}`);
      elevate('WARN');
    } else if (lower === '.env') {
      issues.push('根目录残留 .env（敏感文件风险）');
      elevate('FAIL');
    } else if (entry.isFile() && lower.endsWith('.vsix')) {
      issues.push(`根目录残留构建产物: ${name}`);
      elevate('WARN');
    }
  }

  if (pkg) {
    if (isPlainObject(pkg.scripts) && typeof pkg.scripts.postinstall === 'string' && pkg.scripts.postinstall.trim()) {
      issues.push(`含 postinstall 脚本: ${pkg.scripts.postinstall.trim().slice(0, 80)}`);
      elevate('WARN');
    }

    const allDeps = collectAllDeps(pkg);
    const nativeHits = [];
    for (const depName of Object.keys(allDeps)) {
      const lowerDep = depName.toLowerCase();
      if (NATIVE_DEP_KEYWORDS.some((kw) => lowerDep.includes(kw))) {
        nativeHits.push(depName);
      }
    }
    if (nativeHits.length > 0) {
      issues.push(`含原生 C++ 依赖: ${nativeHits.join(', ')}`);
      elevate('WARN');
    }
  }

  return makeCheck(status, issues);
}

function checkSecurityHttp(lifecycle, repoPath) {
  if (lifecycle === 'retired' || lifecycle === 'moved-pointer') {
    return makeCheck('N/A', [`路由跳过 (${lifecycle})`]);
  }

  const issues = [];
  let status = 'PASS';
  const elevate = (next) => {
    if (next === 'FAIL' || (next === 'WARN' && status === 'PASS')) status = next;
  };

  const codeFiles = collectCodeFiles(repoPath);
  for (const filePath of codeFiles) {
    const content = safeReadText(filePath, MAX_CODE_FILE_BYTES);
    if (!content) continue;
    const rel = path.relative(repoPath, filePath).replace(/\\/g, '/');

    if (content.includes('webServer.register(')) {
      if (/auth\s*:\s*['"]anonymous['"]/.test(content)) {
        issues.push(`${rel}: 显式声明 auth:'anonymous'，需人工复核自定义签名/Token鉴权`);
        elevate('WARN');
      } else if (
        !content.includes('requestRejection') &&
        !content.includes('.admit(') &&
        !content.includes('.admit?.(') &&
        !content.includes('isTrustedOrigin') &&
        !content.includes('originRejection')
      ) {
        issues.push(`${rel}: 调用 webServer.register( 未见显式 admit/requestRejection/Origin 校验（若仅面向 0.2.2+ 宿主默认鉴权请确认写接口防护）`);
        elevate('WARN');
      }
    }
    if (/\{\s*[^}]*\b(?:requestRejection|admit)\b[^}]*\}\s*=/.test(content)) {
      issues.push(`${rel}: 存在解构 { requestRejection / admit } 反模式（会丢失 this 绑定）`);
      elevate('FAIL');
    }
    if (content.includes('settings.plugins.tab')) {
      issues.push(`${rel}: 仍引用 v0.3.0 已移除槽位 settings.plugins.tab（需迁至 settings.section）`);
      elevate('WARN');
    }
  }

  const skillFiles = findSkillFiles(repoPath);
  for (const skillPath of skillFiles) {
    const content = safeReadText(skillPath, MAX_DOC_BYTES);
    if (!content) continue;
    const rel = path.relative(repoPath, skillPath).replace(/\\/g, '/');

    if (/curl\b[^\n|]*\|\s*(?:sudo\s+)?(?:ba)?sh\b/i.test(content)) {
      issues.push(`${rel}: 含 curl ... | bash/sh 危险命令`);
      elevate('FAIL');
    }

    const npxLines = [...content.matchAll(/npx\s+(?:-y|--yes)\s+([^\s`'")]+)/gi)];
    const unpinned = [];
    for (const m of npxLines) {
      const target = m[1];
      const isPinned = target.startsWith('@')
        ? /^@[^/\s]+\/[^@\s]+@[^\s]+/.test(target)
        : /^[^@\s]+@[^\s]+/.test(target);
      if (!isPinned) unpinned.push(target);
    }
    if (unpinned.length > 0) {
      issues.push(`${rel}: 含未锁版本 npx -y: ${[...new Set(unpinned)].slice(0, 5).join(', ')}`);
      elevate('WARN');
    }
  }

  return makeCheck(status, issues);
}

function findIconFiles(repoPath, pkg, rootEntries) {
  const candidates = new Set();
  for (const ref of [pkg?.icon, pkg?.dsh?.icon, pkg?.dsh?.bundle?.icon]) {
    if (typeof ref === 'string' && ref.trim() && !/^https?:\/\//i.test(ref)) {
      candidates.add(path.resolve(repoPath, ref.trim()));
    }
  }

  const iconNameRe = /^(?:icon|logo)\.(?:png|svg|jpe?g|webp|ico)$/i;
  for (const e of rootEntries) {
    if (e.isFile() && iconNameRe.test(e.name)) {
      candidates.add(path.join(repoPath, e.name));
    }
  }

  for (const sub of ['assets', 'images', 'img', 'media']) {
    const subDir = path.join(repoPath, sub);
    for (const e of safeReadDir(subDir)) {
      if (e.isFile() && iconNameRe.test(e.name)) {
        candidates.add(path.join(subDir, e.name));
      }
    }
  }

  const found = [];
  for (const full of candidates) {
    const st = safeStat(full);
    if (st && st.isFile()) {
      found.push({ path: path.relative(repoPath, full).replace(/\\/g, '/'), bytes: st.size });
    }
  }
  return found;
}

function isCoveredByPkgFiles(relPosix, pkgFiles) {
  const normalized = relPosix.replace(/^\.\//, '');
  // npm 规范始终打包根目录 README*
  if (!normalized.includes('/') && /^readme/i.test(normalized)) return true;
  if (!Array.isArray(pkgFiles) || pkgFiles.length === 0) return true;

  for (const rawPattern of pkgFiles) {
    if (typeof rawPattern !== 'string') continue;
    const pat = rawPattern.trim().replace(/^\.\//, '').replace(/\/$/, '');
    if (!pat || pat.startsWith('!')) continue;
    if (pat === normalized || normalized.startsWith(`${pat}/`)) return true;
    if (pat.includes('*')) {
      const reStr = '^' + pat
        .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\*\*/g, '.*')
        .replace(/\*/g, '[^/]*') + '$';
      if (new RegExp(reStr, 'i').test(normalized)) return true;
    }
  }
  return false;
}

function checkAssets(archetype, lifecycle, repoPath, pkg, rootEntries) {
  if (lifecycle !== 'active' || !BUNDLE_ARCHETYPES.has(archetype)) {
    return makeCheck('N/A', [`路由跳过 (${archetype} × ${lifecycle})`]);
  }

  const issues = [];
  let status = 'PASS';
  const elevate = (next) => {
    if (next === 'FAIL' || (next === 'WARN' && status === 'PASS')) status = next;
  };

  const rootNamesExact = new Set(rootEntries.map((e) => e.name));
  const rootNamesLower = new Set(rootEntries.map((e) => e.name.toLowerCase()));
  const hasScreenshots =
    rootNamesLower.has('screenshots.json') ||
    rootNamesLower.has('screenshots') ||
    safeStat(path.join(repoPath, 'assets', 'screenshots'))?.isDirectory() ||
    safeStat(path.join(repoPath, 'docs', 'screenshots'))?.isDirectory();

  const icons = findIconFiles(repoPath, pkg, rootEntries);
  for (const icon of icons) {
    if (icon.bytes > 256 * 1024) {
      issues.push(`图标 ${icon.path} 超过 256 KiB 原始上限 (${(icon.bytes / 1024).toFixed(1)} KiB)`);
      elevate('FAIL');
    } else if (icon.bytes > 32 * 1024) {
      issues.push(`图标 ${icon.path} 超过 32 KiB 内联上限 (${(icon.bytes / 1024).toFixed(1)} KiB)`);
      elevate('WARN');
    }
  }
  if (icons.length > 0 && icons.every((ic) => ic.path.toLowerCase().endsWith('.svg'))) {
    issues.push('MKT-001: 仅检测到 SVG 图标（awesome-dsh-plugin 拒绝 SVG，建议补充 ≤16 KiB 的 PNG/WebP 光栅图标）');
    elevate('WARN');
  }

  // HYG-004: 全大写 README.MD 阻断；允许既有连字符 README-zh.md / README-en.md，仅对下划线命名告警
  if (rootNamesExact.has('README.MD')) {
    issues.push('HYG-004: 存在全大写 README.MD（大小写敏感系统与市场索引不兼容）');
    elevate('FAIL');
  }
  const hasUnderscoreZh = rootNamesLower.has('readme_zh.md') || rootNamesLower.has('readme_cn.md');
  const hasHyphenZh = rootNamesLower.has('readme-zh.md') || rootNamesLower.has('readme-en.md');
  const hasDotZh = rootNamesLower.has('readme.zh.md') || rootNamesLower.has('readme.zh-cn.md');
  if (hasUnderscoreZh) {
    issues.push('HYG-004: 中文 README 使用下划线命名（建议统一 README.zh-CN.md / README.zh.md，或连字符 README-zh.md）');
    elevate('WARN');
  }

  // HYG-004 五端安全提醒：检查 README.md 是否包含 DSH Discover / npm 不兼容语法，及相对链接是否被 package.json#files 覆盖
  const readmeText = safeReadText(path.join(repoPath, 'README.md'));
  if (readmeText) {
    const compatHits = [];
    if (/<div\s+align=/i.test(readmeText)) compatHits.push('<div align>');
    if (/<picture[\s>]/i.test(readmeText)) compatHits.push('<picture>');
    if (/^\s*>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/m.test(readmeText)) compatHits.push('GitHub Alerts');
    if (/^```\s*mermaid\b/im.test(readmeText)) compatHits.push('Mermaid');
    if (compatHits.length > 0) {
      issues.push(`HYG-004: README.md 含 DSH Discover/npm 不兼容语法 (${compatHits.join(', ')})，建议改用纯 Markdown`);
      elevate('WARN');
    }

    // MKT-001 (c): 检查 README.md 中指向仓内真实文件的相对链接是否被 package.json#files 覆盖
    if (pkg && Array.isArray(pkg.files) && pkg.files.length > 0) {
      const strippedReadme = readmeText.replace(/```[\s\S]*?```/g, '');
      const relLinks = new Set();
      for (const m of strippedReadme.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
        const rawTarget = m[1].replace(/^<|>$/g, '').split('#')[0].split('?')[0].trim();
        if (
          !rawTarget ||
          /^[a-z][a-z0-9+.-]*:/i.test(rawTarget) ||
          rawTarget.startsWith('/') ||
          rawTarget.startsWith('..')
        ) {
          continue;
        }
        const normalized = rawTarget.replace(/^\.\//, '');
        if (/^(?:license|package\.json|readme(?:\.[a-z-]+|-[a-z-]+)?\.md)$/i.test(normalized)) continue;
        if (safeStat(path.join(repoPath, normalized))?.isFile() && !isCoveredByPkgFiles(normalized, pkg.files)) {
          relLinks.add(normalized);
        }
      }
      if (relLinks.size > 0) {
        issues.push(`MKT-001: README.md 相对链接未被 package.json#files 覆盖 (${[...relLinks].slice(0, 5).join(', ')})`);
        elevate('WARN');
      }
    }
  }

  // MKT-001 (d): 检查 dshWorkshop.evidence 指向的文件是否被 package.json#files 覆盖
  if (pkg && isPlainObject(pkg.dshWorkshop?.evidence) && Array.isArray(pkg.files) && pkg.files.length > 0) {
    const uncoveredEvidence = [];
    for (const val of Object.values(pkg.dshWorkshop.evidence)) {
      if (typeof val !== 'string' || !val.trim() || /^[a-z]+:/i.test(val)) continue;
      const norm = val.trim().replace(/^\.\//, '');
      if (safeStat(path.join(repoPath, norm))?.isFile() && !isCoveredByPkgFiles(norm, pkg.files)) {
        uncoveredEvidence.push(norm);
      }
    }
    if (uncoveredEvidence.length > 0) {
      issues.push(`MKT-001: dshWorkshop.evidence 未被 package.json#files 覆盖 (${uncoveredEvidence.join(', ')})`);
      elevate('WARN');
    }
  }

  // MKT-001 (a) & CTX-003: 校验 locale/*.json 中声明的 meta.detail 目标文件与 meta.description 正向边界
  const negatedLocaleDescRe = /\b(non-?goals?|not\s+for|not\s+a\s+security|does\s+not|do\s+not|won't|never\s+use\s+for)\b|不适合|不做|非用于|非安全内核/i;
  const localeDir = path.join(repoPath, 'locale');
  if (safeStat(localeDir)?.isDirectory()) {
    for (const entry of safeReadDir(localeDir)) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.json')) continue;
      const locRes = safeReadJson(path.join(localeDir, entry.name));
      const locDesc = locRes.ok && isPlainObject(locRes.data?.meta) ? locRes.data.meta.description : undefined;
      if (typeof locDesc === 'string' && negatedLocaleDescRe.test(locDesc)) {
        issues.push(`CTX-003: locale/${entry.name} meta.description 含否定式 Non-goals 措辞（请移至 README 正文）`);
        elevate('WARN');
      }
      const detail = locRes.ok && isPlainObject(locRes.data?.meta) ? locRes.data.meta.detail : undefined;
      if (detail === undefined || detail === null) continue;
      if (
        typeof detail !== 'string' ||
        !detail.trim() ||
        detail.startsWith('/') ||
        detail.includes('..') ||
        detail.includes('\\') ||
        /^[a-z]+:/i.test(detail) ||
        !/\.md$/i.test(detail)
      ) {
        issues.push(`MKT-001: locale/${entry.name} meta.detail 路径非法 (${String(detail)})`);
        elevate('FAIL');
        continue;
      }
      const detailAbs = path.join(repoPath, detail);
      if (!safeStat(detailAbs)?.isFile()) {
        issues.push(`MKT-001: locale/${entry.name} meta.detail 指向不存在文件 (${detail})，Discover 将返回 DetailFailure invalid`);
        elevate('FAIL');
      } else if (pkg && !isCoveredByPkgFiles(detail, pkg.files)) {
        issues.push(`MKT-001: locale/${entry.name} meta.detail (${detail}) 未被 package.json#files 覆盖`);
        elevate('FAIL');
      }
    }
  }

  // MKT-001 (b): 校验 screenshots.json 每条 path 为真实单文件（阻断花括号/通配展开）
  if (rootNamesLower.has('screenshots.json')) {
    const ssRes = safeReadJson(path.join(repoPath, 'screenshots.json'));
    if (!ssRes.ok || !Array.isArray(ssRes.data)) {
      issues.push('MKT-001: screenshots.json 不是有效 JSON 数组');
      elevate('FAIL');
    } else {
      for (const item of ssRes.data) {
        const p = typeof item === 'string' ? item : isPlainObject(item) ? item.path : null;
        if (typeof p !== 'string' || !p.trim()) {
          issues.push('MKT-001: screenshots.json 存在缺少 path 的条目');
          elevate('FAIL');
          continue;
        }
        if (/[{}*]/.test(p)) {
          issues.push(`MKT-001: screenshots.json 含非法通配/花括号路径 (${p})，会导致 404 断图`);
          elevate('FAIL');
          continue;
        }
        if (!safeStat(path.join(repoPath, p))?.isFile()) {
          issues.push(`MKT-001: screenshots.json 指向不存在文件 (${p})`);
          elevate('FAIL');
        }
      }
    }
  }

  const notes = [];
  if (hasScreenshots) notes.push('含截图资产');
  if (hasDotZh) notes.push('含标准点号中文README');
  else if (hasHyphenZh) notes.push('含连字符双语README');
  if (icons.length > 0) notes.push(`图标数=${icons.length}`);

  return {
    status,
    messages: issues,
    meta: {
      hasScreenshots,
      iconCount: icons.length,
      readmeZhStyle: hasDotZh ? 'dot' : hasHyphenZh ? 'hyphen' : hasUnderscoreZh ? 'underscore' : 'none',
      summary: notes.join('; '),
    },
  };
}

// ---------------------------------------------------------------------------
// 单仓审计与聚合
// ---------------------------------------------------------------------------

function auditRepo(reposDir, dirName) {
  const repoPath = path.join(reposDir, dirName);
  const rootEntries = safeReadDir(repoPath);
  const pkgResult = safeReadJson(path.join(repoPath, 'package.json'));
  const pkg = pkgResult.ok ? pkgResult.data : null;

  const { archetype, reason: archetypeReason } = classifyArchetype(dirName, repoPath, pkg, rootEntries);
  const { lifecycle, conflicts: lifecycleConflicts } = classifyLifecycle(repoPath, pkg);

  const checks = {
    CHK_BUNDLE: checkBundle(archetype, lifecycle, pkg),
    CHK_ENGINES_DSH: checkEnginesDsh(archetype, lifecycle, pkg),
    CHK_METADATA: checkMetadata(archetype, lifecycle, pkg),
    CHK_HYGIENE: checkHygiene(lifecycle, rootEntries, pkg),
    CHK_SECURITY_HTTP: checkSecurityHttp(lifecycle, repoPath),
    CHK_ASSETS: checkAssets(archetype, lifecycle, repoPath, pkg, rootEntries),
  };

  if (pkgResult.exists && !pkgResult.ok) {
    checks.CHK_METADATA = makeCheck('FAIL', [`package.json 语法损坏: ${pkgResult.error}`]);
  }

  const allStatuses = Object.values(checks).map((c) => c.status);
  const failCount = allStatuses.filter((s) => s === 'FAIL').length + (lifecycleConflicts.length > 0 ? 1 : 0);
  const warnCount = allStatuses.filter((s) => s === 'WARN').length;

  let overall = 'PASS';
  if (failCount > 0) overall = 'FAIL';
  else if (warnCount > 0) overall = 'WARN';

  const allIssues = [];
  if (lifecycleConflicts.length > 0) {
    allIssues.push(`[LIFECYCLE_CONFLICT] ${lifecycleConflicts.join(' | ')}`);
  }
  for (const [key, res] of Object.entries(checks)) {
    if (res.status === 'FAIL' || res.status === 'WARN') {
      allIssues.push(`[${key}:${res.status}] ${res.messages.join('; ')}`);
    }
  }

  return {
    dirName,
    pkgName: typeof pkg?.name === 'string' ? pkg.name : '',
    version: typeof pkg?.version === 'string' ? pkg.version : '',
    privateFlag: pkg?.private === true ? 'true' : pkg ? 'false' : '',
    enginesDsh: typeof pkg?.engines?.dsh === 'string' ? pkg.engines.dsh : '',
    archetype,
    archetypeReason,
    lifecycle,
    lifecycleConflicts,
    overall,
    failCount,
    warnCount,
    checks,
    allIssues,
  };
}

// ---------------------------------------------------------------------------
// 报告输出（CSV UTF-8 BOM + Markdown）
// ---------------------------------------------------------------------------

function escapeCsvCell(value) {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildCsv(results) {
  const headers = [
    '仓库目录',
    'npm包名',
    '版本',
    'private',
    'archetype',
    'lifecycle',
    '状态自相矛盾',
    '总体评级',
    'FAIL项数',
    'WARN项数',
    'engines.dsh',
    'CHK_BUNDLE',
    'CHK_ENGINES_DSH',
    'CHK_METADATA',
    'CHK_HYGIENE',
    'CHK_SECURITY_HTTP',
    'CHK_ASSETS',
    '分类依据',
    '问题明细',
  ];

  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const r of results) {
    lines.push(
      [
        r.dirName,
        r.pkgName,
        r.version,
        r.privateFlag,
        r.archetype,
        r.lifecycle,
        r.lifecycleConflicts.join(' | '),
        r.overall,
        r.failCount,
        r.warnCount,
        r.enginesDsh,
        r.checks.CHK_BUNDLE.status,
        r.checks.CHK_ENGINES_DSH.status,
        r.checks.CHK_METADATA.status,
        r.checks.CHK_HYGIENE.status,
        r.checks.CHK_SECURITY_HTTP.status,
        r.checks.CHK_ASSETS.status,
        r.archetypeReason,
        r.allIssues.join(' || '),
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

function mdEsc(s) {
  return String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function buildMarkdownReport(reposDir, results, elapsedMs) {
  const total = results.length;
  const passCount = results.filter((r) => r.overall === 'PASS').length;
  const warnOnlyCount = results.filter((r) => r.overall === 'WARN').length;
  const failRepoCount = results.filter((r) => r.overall === 'FAIL').length;
  const conflictRepos = results.filter((r) => r.lifecycleConflicts.length > 0);

  // 矩阵统计
  const matrix = {};
  for (const a of ARCHETYPES) {
    matrix[a] = {};
    for (const l of LIFECYCLES) matrix[a][l] = 0;
  }
  for (const r of results) {
    if (matrix[r.archetype] && matrix[r.archetype][r.lifecycle] !== undefined) {
      matrix[r.archetype][r.lifecycle] += 1;
    }
  }

  // 检查项统计
  const checkKeys = [
    'CHK_BUNDLE',
    'CHK_ENGINES_DSH',
    'CHK_METADATA',
    'CHK_HYGIENE',
    'CHK_SECURITY_HTTP',
    'CHK_ASSETS',
  ];
  const checkStats = {};
  for (const k of checkKeys) {
    checkStats[k] = { PASS: 0, WARN: 0, FAIL: 0, 'N/A': 0 };
  }
  for (const r of results) {
    for (const k of checkKeys) {
      checkStats[k][r.checks[k].status] += 1;
    }
  }

  const lines = [
    '# 本地全量双轴分类与合规体检报告',
    '',
    `- **扫描时间 (UTC)**：\`${new Date().toISOString()}\``,
    `- **扫描目录（绝对只读）**：\`${reposDir}\``,
    `- **扫描耗时**：\`${elapsedMs} ms\``,
    `- **覆盖仓库总数**：**${total}**（\`PASS\`: ${passCount} | \`WARN\`: ${warnOnlyCount} | \`FAIL\`: ${failRepoCount} | 状态自相矛盾: ${conflictRepos.length}）`,
    '',
    '## 一、双轴分类分布矩阵（`archetype × lifecycle`）',
    '',
    '| `archetype` | `active` | `frozen` | `moved-pointer` | `retired` | 合计 |',
    '| :--- | ---: | ---: | ---: | ---: | ---: |',
  ];

  for (const a of ARCHETYPES) {
    const rowSum = LIFECYCLES.reduce((acc, l) => acc + matrix[a][l], 0);
    if (rowSum === 0) continue;
    lines.push(
      `| \`${a}\` | ${matrix[a].active} | ${matrix[a].frozen} | ${matrix[a]['moved-pointer']} | ${matrix[a].retired} | **${rowSum}** |`,
    );
  }

  lines.push(
    '',
    '## 二、六大静态检查项命中统计',
    '',
    '| 检查项 | PASS | WARN | FAIL | N/A（路由跳过） |',
    '| :--- | ---: | ---: | ---: | ---: |',
  );
  for (const k of checkKeys) {
    const st = checkStats[k];
    lines.push(`| \`${k}\` | ${st.PASS} | ${st.WARN} | ${st.FAIL} | ${st['N/A']} |`);
  }

  const httpFails = results.filter((r) => r.checks.CHK_SECURITY_HTTP.status !== 'PASS' && r.checks.CHK_SECURITY_HTTP.status !== 'N/A');
  lines.push('', `## 三、安全红线命中清单（CHK_SECURITY_HTTP：${httpFails.length} 仓）`, '');
  if (httpFails.length === 0) {
    lines.push('无命中项。');
  } else {
    lines.push('| 仓库 | archetype | lifecycle | 级别 | 命中详情 |', '| :--- | :--- | :--- | :---: | :--- |');
    for (const r of httpFails) {
      lines.push(
        `| \`${mdEsc(r.dirName)}\` | \`${r.archetype}\` | \`${r.lifecycle}\` | **${r.checks.CHK_SECURITY_HTTP.status}** | ${mdEsc(r.checks.CHK_SECURITY_HTTP.messages.join('; '))} |`,
      );
    }
  }

  lines.push('', `## 四、跨文档生命周期状态自相矛盾清单（${conflictRepos.length} 仓）`, '');
  if (conflictRepos.length === 0) {
    lines.push('无命中项。');
  } else {
    lines.push('| 仓库 | 推断 lifecycle | 冲突详情 |', '| :--- | :--- | :--- |');
    for (const r of conflictRepos) {
      lines.push(`| \`${mdEsc(r.dirName)}\` | \`${r.lifecycle}\` | ${mdEsc(r.lifecycleConflicts.join('; '))} |`);
    }
  }

  const failRepos = results.filter((r) => r.overall === 'FAIL');
  lines.push('', `## 五、FAIL 级阻断项汇总（${failRepos.length} 仓）`, '');
  if (failRepos.length === 0) {
    lines.push('无 FAIL 级仓库。');
  } else {
    lines.push('| 仓库 | archetype | lifecycle | FAIL 详情 |', '| :--- | :--- | :--- | :--- |');
    for (const r of failRepos) {
      const failDetails = [];
      if (r.lifecycleConflicts.length > 0) {
        failDetails.push(`状态冲突: ${r.lifecycleConflicts.join('; ')}`);
      }
      for (const k of checkKeys) {
        if (r.checks[k].status === 'FAIL') {
          failDetails.push(`${k}: ${r.checks[k].messages.join('; ')}`);
        }
      }
      lines.push(
        `| \`${mdEsc(r.dirName)}\` | \`${r.archetype}\` | \`${r.lifecycle}\` | ${mdEsc(failDetails.join(' | '))} |`,
      );
    }
  }

  const hygieneWarns = results.filter((r) => r.checks.CHK_HYGIENE.status !== 'PASS');
  lines.push('', `## 六、仓库卫生告警清单（CHK_HYGIENE：${hygieneWarns.length} 仓）`, '');
  if (hygieneWarns.length === 0) {
    lines.push('无卫生告警。');
  } else {
    lines.push('| 仓库 | 级别 | 告警明细 |', '| :--- | :---: | :--- |');
    for (const r of hygieneWarns) {
      lines.push(
        `| \`${mdEsc(r.dirName)}\` | ${r.checks.CHK_HYGIENE.status} | ${mdEsc(r.checks.CHK_HYGIENE.messages.join('; '))} |`,
      );
    }
  }

  lines.push(
    '',
    '## 七、说明与后续动作',
    '',
    `- 完整逐仓 19 列明细账本已输出至同目录 \`${CSV_REPORT_NAME}\`（UTF-8 BOM，可直接用 Excel 筛选 \`archetype\` / \`lifecycle\` / \`总体评级\`）。`,
    '- 本次扫描为 100% 只读操作，未修改任何子仓库文件或 Git 状态。',
    '',
  );

  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------
// 主入口
// ---------------------------------------------------------------------------

function main() {
  const startedAt = Date.now();
  const { reposDir, outDir } = parseArgs(process.argv.slice(2));

  const rootStat = safeStat(reposDir);
  if (!rootStat || !rootStat.isDirectory()) {
    console.error(`[audit-repos] 错误：找不到仓库目录 ${reposDir}`);
    process.exit(1);
  }

  // 安全保护：禁止 --out-dir 落在 --repos-dir 内部
  if (outDir === reposDir || outDir.startsWith(`${reposDir}${path.sep}`)) {
    console.error(`[audit-repos] 安全拒绝：--out-dir (${outDir}) 不得位于 --repos-dir 内部`);
    process.exit(1);
  }

  const entries = safeReadDir(reposDir)
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !e.name.startsWith('_'))
    .sort((a, b) => a.name.localeCompare(b.name));

  const results = [];
  for (const entry of entries) {
    try {
      results.push(auditRepo(reposDir, entry.name));
    } catch (err) {
      results.push({
        dirName: entry.name,
        pkgName: '',
        version: '',
        privateFlag: '',
        enginesDsh: '',
        archetype: 'unknown',
        archetypeReason: '扫描异常',
        lifecycle: 'active',
        lifecycleConflicts: [],
        overall: 'FAIL',
        failCount: 1,
        warnCount: 0,
        checks: {
          CHK_BUNDLE: makeCheck('N/A'),
          CHK_ENGINES_DSH: makeCheck('N/A'),
          CHK_METADATA: makeCheck('FAIL', [err instanceof Error ? err.message : String(err)]),
          CHK_HYGIENE: makeCheck('N/A'),
          CHK_SECURITY_HTTP: makeCheck('N/A'),
          CHK_ASSETS: makeCheck('N/A'),
        },
        allIssues: [`[ERROR] ${err instanceof Error ? err.message : String(err)}`],
      });
    }
  }

  const elapsedMs = Date.now() - startedAt;
  fs.mkdirSync(outDir, { recursive: true });

  const mdPath = path.join(outDir, MD_REPORT_NAME);
  const csvPath = path.join(outDir, CSV_REPORT_NAME);

  fs.writeFileSync(mdPath, buildMarkdownReport(reposDir, results, elapsedMs), 'utf8');
  fs.writeFileSync(csvPath, buildCsv(results), 'utf8');

  const summary = {
    total: results.length,
    PASS: results.filter((r) => r.overall === 'PASS').length,
    WARN: results.filter((r) => r.overall === 'WARN').length,
    FAIL: results.filter((r) => r.overall === 'FAIL').length,
    lifecycleConflicts: results.filter((r) => r.lifecycleConflicts.length > 0).length,
    elapsedMs,
  };

  console.log('[audit-repos] 扫描完成:', JSON.stringify(summary));
  console.log(`[audit-repos] Markdown 报告: ${mdPath}`);
  console.log(`[audit-repos] CSV 账本    : ${csvPath}`);
}

main();
