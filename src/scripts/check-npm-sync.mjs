#!/usr/bin/env node
/**
 * check-npm-sync.mjs
 *
 * Read-only reconciliation between local GitHub repositories and their real npm versions.
 *
 * 特性：
 * - 纯 Node.js ESM，零外部依赖，兼容 Node 22 / Node 24（亦兼容 Node 18+ 原生 fetch）
 * - 绝对只读扫描 --repos-dir（默认 ./repos），绝不修改任何子仓库内容
 * - 并发池控制（默认 8）+ 单请求超时 + 指数退避重试（支持 HTTP 429 Retry-After）
 * - 输出：
 *   1. npm-sync-report.csv (UTF-8 BOM)
 *   2. npm-sync-report.md
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

const DEFAULT_OPTIONS = {
  reposDir: './repos',
  outDir: '.',
  concurrency: 8,
  timeoutMs: 10_000,
  retries: 3,
  registry: 'https://registry.npmjs.org',
};

const CSV_FILENAME = 'npm-sync-report.csv';
const MD_FILENAME = 'npm-sync-report.md';

function printHelp() {
  console.log(`用法: node check-npm-sync.mjs [选项]

选项:
  --repos-dir <path>     待扫描的本地仓库父目录（默认: ./repos）
  --out-dir <path>       对账产物输出目录（默认: 当前工作目录 .）
  --concurrency <n>      npm registry 并发请求数（默认: 8）
  --timeout-ms <ms>      单次请求超时毫秒数（默认: 10000）
  --retries <n>          失败重试次数（默认: 3）
  --registry <url>       npm registry 基地址（默认: https://registry.npmjs.org）
  -h, --help             显示帮助信息

说明:
  本脚本对 --repos-dir 下的所有子仓库严格保持只读，绝不修改任何子仓库文件。
`);
}

function parseArgs(argv) {
  const opts = { ...DEFAULT_OPTIONS };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      printHelp();
      process.exit(0);
    }

    const readValue = (flag) => {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('-')) {
        throw new Error(`参数 ${flag} 缺少取值`);
      }
      i += 1;
      return next;
    };

    switch (arg) {
      case '--repos-dir':
        opts.reposDir = readValue(arg);
        break;
      case '--out-dir':
        opts.outDir = readValue(arg);
        break;
      case '--concurrency': {
        const val = Number.parseInt(readValue(arg), 10);
        if (!Number.isInteger(val) || val < 1 || val > 64) {
          throw new Error('--concurrency 必须为 1 到 64 之间的整数');
        }
        opts.concurrency = val;
        break;
      }
      case '--timeout-ms': {
        const val = Number.parseInt(readValue(arg), 10);
        if (!Number.isInteger(val) || val < 1000) {
          throw new Error('--timeout-ms 必须为 >= 1000 的整数');
        }
        opts.timeoutMs = val;
        break;
      }
      case '--retries': {
        const val = Number.parseInt(readValue(arg), 10);
        if (!Number.isInteger(val) || val < 0 || val > 10) {
          throw new Error('--retries 必须为 0 到 10 之间的整数');
        }
        opts.retries = val;
        break;
      }
      case '--registry':
        opts.registry = readValue(arg).replace(/\/+$/, '');
        break;
      default:
        throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    }
  }

  return opts;
}

function parseSemver(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^v/i, '');
  const match =
    /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/.exec(cleaned);
  if (!match) return null;

  return {
    major: Number.parseInt(match[1], 10),
    minor: Number.parseInt(match[2], 10),
    patch: Number.parseInt(match[3], 10),
    prerelease: match[4]
      ? match[4].split('.').map((part) => (/^\d+$/.test(part) ? Number.parseInt(part, 10) : part))
      : [],
  };
}

function compareSemver(aRaw, bRaw) {
  const a = parseSemver(aRaw);
  const b = parseSemver(bRaw);
  if (!a || !b) {
    return String(aRaw ?? '').localeCompare(String(bRaw ?? ''));
  }

  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;

  const aHasPre = a.prerelease.length > 0;
  const bHasPre = b.prerelease.length > 0;
  if (!aHasPre && !bHasPre) return 0;
  if (!aHasPre && bHasPre) return 1;
  if (aHasPre && !bHasPre) return -1;

  const len = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const ai = a.prerelease[i];
    const bi = b.prerelease[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    if (ai === bi) continue;

    const aIsNum = typeof ai === 'number';
    const bIsNum = typeof bi === 'number';
    if (aIsNum && bIsNum) return ai - bi;
    if (aIsNum && !bIsNum) return -1;
    if (!aIsNum && bIsNum) return 1;
    return String(ai).localeCompare(String(bi));
  }
  return 0;
}

function satisfiesSingleComparator(versionStr, compRaw) {
  const comp = compRaw.trim();
  if (!comp || comp === '*' || comp === 'x' || comp === 'X') return true;

  if (comp.startsWith('^')) {
    const base = parseSemver(comp.slice(1));
    if (!base) return false;
    const upper =
      base.major > 0
        ? `${base.major + 1}.0.0-0`
        : base.minor > 0
          ? `0.${base.minor + 1}.0-0`
          : `0.0.${base.patch + 1}-0`;
    return compareSemver(versionStr, comp.slice(1)) >= 0 && compareSemver(versionStr, upper) < 0;
  }

  if (comp.startsWith('~')) {
    const base = parseSemver(comp.slice(1));
    if (!base) return false;
    const upper = `${base.major}.${base.minor + 1}.0-0`;
    return compareSemver(versionStr, comp.slice(1)) >= 0 && compareSemver(versionStr, upper) < 0;
  }

  const opMatch = /^(>=|<=|>|<|=)\s*(.+)$/.exec(comp);
  if (opMatch) {
    const [, op, ver] = opMatch;
    const normalized = /^\d+\.\d+$/.test(ver) ? `${ver}.0` : /^\d+$/.test(ver) ? `${ver}.0.0` : ver;
    const cmp = compareSemver(versionStr, normalized);
    if (op === '>=') return cmp >= 0;
    if (op === '<=') return cmp <= 0;
    if (op === '>') return cmp > 0;
    if (op === '<') return cmp < 0;
    return cmp === 0;
  }

  const xMatch = /^(\d+)(?:\.(\d+|x|X|\*))?(?:\.(\d+|x|X|\*))?$/.exec(comp);
  if (xMatch) {
    const target = parseSemver(versionStr);
    if (!target) return false;
    const maj = Number.parseInt(xMatch[1], 10);
    if (target.major !== maj) return false;
    if (xMatch[2] && !/^[xX*]$/.test(xMatch[2])) {
      if (target.minor !== Number.parseInt(xMatch[2], 10)) return false;
    }
    if (xMatch[3] && !/^[xX*]$/.test(xMatch[3])) {
      if (target.patch !== Number.parseInt(xMatch[3], 10)) return false;
    }
    return true;
  }

  return compareSemver(versionStr, comp) === 0;
}

function isEnginesDshLagging(enginesDsh) {
  if (typeof enginesDsh !== 'string' || !enginesDsh.trim()) {
    return false;
  }

  const probe = '0.3.0';
  const branches = enginesDsh.split('||').map((s) => s.trim()).filter(Boolean);

  const supports030 = branches.some((branch) => {
    const hyphenMatch = /^(\S+)\s+-\s+(\S+)$/.exec(branch);
    if (hyphenMatch) {
      return (
        satisfiesSingleComparator(probe, `>=${hyphenMatch[1]}`) &&
        satisfiesSingleComparator(probe, `<=${hyphenMatch[2]}`)
      );
    }
    const comparators = branch.split(/\s+/).filter(Boolean);
    return comparators.every((c) => satisfiesSingleComparator(probe, c));
  });

  return !supports030;
}

function encodePackageName(name) {
  if (name.startsWith('@')) {
    return `@${encodeURIComponent(name.slice(1))}`;
  }
  return encodeURIComponent(name);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchNpmPackageMeta(pkgName, { registry, timeoutMs, retries }) {
  const url = `${registry}/${encodePackageName(pkgName)}`;
  let lastError = null;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': 'dsh-readiness-kit/1.0 (Node ESM)',
        },
        signal: controller.signal,
      });

      clearTimeout(timer);

      if (response.status === 404) {
        return { status: 'NOT_FOUND', npmLatest: '', deprecated: '', lastPublishedAt: '', error: '' };
      }

      if (response.status === 429 || response.status >= 500) {
        const retryAfterRaw = response.headers.get('retry-after');
        const retryAfterSec = retryAfterRaw ? Number.parseInt(retryAfterRaw, 10) : Number.NaN;
        const backoffMs = Number.isFinite(retryAfterSec)
          ? Math.min(retryAfterSec * 1000, 15_000)
          : Math.min(500 * 2 ** attempt + Math.floor(Math.random() * 250), 10_000);
        lastError = new Error(`HTTP ${response.status} ${response.statusText}`);
        if (attempt < retries) {
          await sleep(backoffMs);
          continue;
        }
        throw lastError;
      }

      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText}`);
      }

      const data = await response.json();
      const npmLatest = data?.['dist-tags']?.latest ?? '';
      const latestMeta = npmLatest && data?.versions ? data.versions[npmLatest] : null;
      const deprecated =
        typeof latestMeta?.deprecated === 'string' ? latestMeta.deprecated.trim() : '';
      const lastPublishedAt =
        (npmLatest && data?.time?.[npmLatest]) || data?.time?.modified || '';

      return {
        status: npmLatest ? 'OK' : 'NOT_FOUND',
        npmLatest,
        deprecated,
        lastPublishedAt,
        error: '',
      };
    } catch (err) {
      clearTimeout(timer);
      lastError = err;
      if (attempt < retries) {
        const backoffMs = Math.min(500 * 2 ** attempt + Math.floor(Math.random() * 250), 10_000);
        await sleep(backoffMs);
      }
    }
  }

  return {
    status: 'ERROR',
    npmLatest: '',
    deprecated: '',
    lastPublishedAt: '',
    error: lastError instanceof Error ? lastError.message : String(lastError),
  };
}

async function runWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;

  async function next() {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => next());
  await Promise.all(workers);
  return results;
}

async function scanLocalRepos(reposDir) {
  const resolvedRoot = path.resolve(reposDir);
  let entries;
  try {
    entries = await fs.readdir(resolvedRoot, { withFileTypes: true });
  } catch (err) {
    throw new Error(
      `无法读取仓库目录 "${resolvedRoot}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const targets = [];
  const skipped = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;

    const repoPath = path.join(resolvedRoot, entry.name);
    const pkgPath = path.join(repoPath, 'package.json');

    let raw;
    try {
      raw = await fs.readFile(pkgPath, 'utf8');
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
        skipped.push({ repoDir: entry.name, reason: '无 package.json' });
      } else {
        skipped.push({
          repoDir: entry.name,
          reason: `读取 package.json 失败: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      continue;
    }

    let pkg;
    try {
      pkg = JSON.parse(raw);
    } catch (err) {
      skipped.push({
        repoDir: entry.name,
        reason: `package.json 解析失败: ${err instanceof Error ? err.message : String(err)}`,
      });
      continue;
    }

    if (pkg.private === true) {
      skipped.push({ repoDir: entry.name, reason: 'private: true（私有包已跳过）' });
      continue;
    }

    if (typeof pkg.name !== 'string' || !pkg.name.trim()) {
      skipped.push({ repoDir: entry.name, reason: 'package.json 缺少有效 name 字段' });
      continue;
    }

    targets.push({
      repoDir: entry.name,
      name: pkg.name.trim(),
      localVersion: typeof pkg.version === 'string' ? pkg.version.trim() : '',
      enginesDsh:
        pkg.engines && typeof pkg.engines.dsh === 'string' ? pkg.engines.dsh.trim() : '',
    });
  }

  targets.sort((a, b) => a.repoDir.localeCompare(b.repoDir));
  skipped.sort((a, b) => a.repoDir.localeCompare(b.repoDir));

  return { resolvedRoot, targets, skipped };
}

function evaluateRecord(local, remote) {
  let syncStatus = 'FETCH_ERROR';

  if (remote.status === 'NOT_FOUND') {
    syncStatus = 'NOT_PUBLISHED';
  } else if (remote.status === 'OK') {
    const cmp = compareSemver(local.localVersion, remote.npmLatest);
    if (cmp === 0) syncStatus = 'SYNCED';
    else if (cmp > 0) syncStatus = 'LOCAL_AHEAD';
    else syncStatus = 'NPM_AHEAD';
  }

  const isDeprecated = Boolean(remote.deprecated);
  const enginesLag = isEnginesDshLagging(local.enginesDsh);

  const flags = [syncStatus];
  if (isDeprecated) flags.push('DEPRECATED');
  if (enginesLag) flags.push('ENGINES_LAG');

  return {
    repoDir: local.repoDir,
    name: local.name,
    localVersion: local.localVersion,
    npmLatest: remote.npmLatest,
    syncStatus,
    isDeprecated,
    enginesDsh: local.enginesDsh,
    enginesLag,
    flags: flags.join(';'),
    lastPublishedAt: remote.lastPublishedAt,
    deprecatedMessage: remote.deprecated,
    error: remote.error,
  };
}

function escapeCsvCell(value) {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildCsv(records) {
  const headers = [
    '仓库目录',
    'npm包名',
    '本地版本',
    'npm最新版本',
    '同步状态',
    '是否已弃用(DEPRECATED)',
    'engines.dsh',
    'engines滞后(ENGINES_LAG)',
    '综合标签',
    'npm最后发布时间(UTC)',
    'deprecated说明',
    '异常信息',
  ];

  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const r of records) {
    lines.push(
      [
        r.repoDir,
        r.name,
        r.localVersion,
        r.npmLatest,
        r.syncStatus,
        r.isDeprecated ? 'YES' : 'NO',
        r.enginesDsh,
        r.enginesLag ? 'YES' : 'NO',
        r.flags,
        r.lastPublishedAt,
        r.deprecatedMessage,
        r.error,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }

  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

function mdEscape(value) {
  return String(value ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ');
}

function buildMarkdownReport({ generatedAt, resolvedRoot, opts, records, skipped }) {
  const syncedList = records.filter((r) => r.syncStatus === 'SYNCED');
  const localAheadList = records.filter((r) => r.syncStatus === 'LOCAL_AHEAD');
  const npmAheadList = records.filter((r) => r.syncStatus === 'NPM_AHEAD');
  const notPublishedList = records.filter((r) => r.syncStatus === 'NOT_PUBLISHED');
  const errorList = records.filter((r) => r.syncStatus === 'FETCH_ERROR');
  const deprecatedList = records.filter((r) => r.isDeprecated);
  const enginesLagList = records.filter((r) => r.enginesLag);

  const lines = [
    '# GitHub / npm sync report',
    '',
    `- **生成时间 (UTC)**：\`${generatedAt}\``,
    `- **扫描目录（严格只读）**：\`${resolvedRoot}\``,
    `- **Registry**：\`${opts.registry}\`（并发度 \`${opts.concurrency}\`，超时 \`${opts.timeoutMs}ms\`，重试 \`${opts.retries}\` 次）`,
    `- **纳入对账的公开包数**：**${records.length}**（已跳过私有包/非包目录：${skipped.length}）`,
    '',
    '## 一、核心对账汇总',
    '',
    '| 指标 / 标签 | 数量 | 含义说明 |',
    '| --- | ---: | --- |',
    `| \`SYNCED\` | ${syncedList.length} | 本地版本与 npm \`latest\` 一致 |`,
    `| \`LOCAL_AHEAD\` | ${localAheadList.length} | 本地/GitHub 领先 npm，需核查并补发 |`,
    `| \`NPM_AHEAD\` | ${npmAheadList.length} | npm 领先本地，需核查本地分支是否落后 |`,
    `| \`NOT_PUBLISHED\` | ${notPublishedList.length} | npm registry 返回 404，尚未发布 |`,
    `| \`FETCH_ERROR\` | ${errorList.length} | 请求 npm 失败（需重跑或检查网络） |`,
    `| \`DEPRECATED\` | ${deprecatedList.length} | npm \`latest\` 已标记弃用（可能与其他状态叠加） |`,
    `| \`ENGINES_LAG\` | ${enginesLagList.length} | \`engines.dsh\` 仍停留在 \`<0.3.0\` |`,
    '',
  ];

  const appendSectionTable = (title, items, columns) => {
    lines.push(`## ${title}（${items.length}）`, '');
    if (items.length === 0) {
      lines.push('无命中项。', '');
      return;
    }
    lines.push(`| ${columns.map((c) => c.header).join(' | ')} |`);
    lines.push(`| ${columns.map(() => '---').join(' | ')} |`);
    for (const item of items) {
      lines.push(`| ${columns.map((c) => mdEscape(c.get(item))).join(' | ')} |`);
    }
    lines.push('');
  };

  appendSectionTable('二、需补发清单（LOCAL_AHEAD）', localAheadList, [
    { header: '仓库目录', get: (r) => `\`${r.repoDir}\`` },
    { header: 'npm 包名', get: (r) => `\`${r.name}\`` },
    { header: '本地版本', get: (r) => `\`${r.localVersion}\`` },
    { header: 'npm latest', get: (r) => `\`${r.npmLatest}\`` },
    { header: 'npm 最后发布时间', get: (r) => r.lastPublishedAt || '-' },
    { header: '附加标签', get: (r) => r.flags },
  ]);

  appendSectionTable('三、未发 npm 清单（NOT_PUBLISHED）', notPublishedList, [
    { header: '仓库目录', get: (r) => `\`${r.repoDir}\`` },
    { header: 'npm 包名', get: (r) => `\`${r.name}\`` },
    { header: '本地版本', get: (r) => `\`${r.localVersion}\`` },
    { header: 'engines.dsh', get: (r) => (r.enginesDsh ? `\`${r.enginesDsh}\`` : '-') },
    { header: '附加标签', get: (r) => r.flags },
  ]);

  appendSectionTable('四、npm 领先本地异常清单（NPM_AHEAD）', npmAheadList, [
    { header: '仓库目录', get: (r) => `\`${r.repoDir}\`` },
    { header: 'npm 包名', get: (r) => `\`${r.name}\`` },
    { header: '本地版本', get: (r) => `\`${r.localVersion}\`` },
    { header: 'npm latest', get: (r) => `\`${r.npmLatest}\`` },
    { header: 'npm 最后发布时间', get: (r) => r.lastPublishedAt || '-' },
  ]);

  appendSectionTable('五、已弃用包清单（DEPRECATED）', deprecatedList, [
    { header: '仓库目录', get: (r) => `\`${r.repoDir}\`` },
    { header: 'npm 包名', get: (r) => `\`${r.name}\`` },
    { header: 'npm latest', get: (r) => `\`${r.npmLatest}\`` },
    { header: 'deprecated 说明', get: (r) => r.deprecatedMessage },
  ]);

  appendSectionTable('六、engines.dsh 滞后清单（ENGINES_LAG，<0.3.0）', enginesLagList, [
    { header: '仓库目录', get: (r) => `\`${r.repoDir}\`` },
    { header: 'npm 包名', get: (r) => `\`${r.name}\`` },
    { header: '本地版本', get: (r) => `\`${r.localVersion}\`` },
    { header: 'engines.dsh', get: (r) => `\`${r.enginesDsh}\`` },
    { header: '同步状态', get: (r) => r.syncStatus },
  ]);

  if (errorList.length > 0) {
    appendSectionTable('七、请求异常清单（FETCH_ERROR）', errorList, [
      { header: '仓库目录', get: (r) => `\`${r.repoDir}\`` },
      { header: 'npm 包名', get: (r) => `\`${r.name}\`` },
      { header: '异常信息', get: (r) => r.error },
    ]);
  }

  appendSectionTable('八、全量对账明细', records, [
    { header: '仓库目录', get: (r) => `\`${r.repoDir}\`` },
    { header: 'npm 包名', get: (r) => `\`${r.name}\`` },
    { header: '本地版本', get: (r) => `\`${r.localVersion || '-'}\`` },
    { header: 'npm latest', get: (r) => `\`${r.npmLatest || '-'}\`` },
    { header: 'engines.dsh', get: (r) => (r.enginesDsh ? `\`${r.enginesDsh}\`` : '-') },
    { header: '综合标签', get: (r) => `\`${r.flags}\`` },
    { header: 'npm 最后发布时间', get: (r) => r.lastPublishedAt || '-' },
  ]);

  if (skipped.length > 0) {
    appendSectionTable('九、已跳过目录记录（私有包或非标准包）', skipped, [
      { header: '目录名', get: (s) => `\`${s.repoDir}\`` },
      { header: '跳过原因', get: (s) => s.reason },
    ]);
  }

  return `${lines.join('\n')}\n`;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const { resolvedRoot, targets, skipped } = await scanLocalRepos(opts.reposDir);

  const outDirResolved = path.resolve(opts.outDir);
  for (const t of targets) {
    const subRepoPath = path.join(resolvedRoot, t.repoDir);
    if (
      outDirResolved === subRepoPath ||
      outDirResolved.startsWith(`${subRepoPath}${path.sep}`)
    ) {
      throw new Error(
        `安全拒绝：--out-dir (${outDirResolved}) 位于子仓库 ${t.repoDir} 内部，违反只读原则`,
      );
    }
  }

  console.log(
    `[check-npm-sync] 扫描完成：共发现 ${targets.length} 个公开包（跳过 ${skipped.length} 个目录），开始并发请求 ${opts.registry}（并发度=${opts.concurrency}）...`,
  );

  let completed = 0;
  const records = await runWithConcurrency(targets, opts.concurrency, async (local) => {
    const remote = await fetchNpmPackageMeta(local.name, opts);
    completed += 1;
    if (completed % 20 === 0 || completed === targets.length) {
      console.log(`[check-npm-sync] 进度: ${completed}/${targets.length}`);
    }
    return evaluateRecord(local, remote);
  });

  await fs.mkdir(outDirResolved, { recursive: true });
  const generatedAt = new Date().toISOString();

  const csvPath = path.join(outDirResolved, CSV_FILENAME);
  const mdPath = path.join(outDirResolved, MD_FILENAME);

  await Promise.all([
    fs.writeFile(csvPath, buildCsv(records), 'utf8'),
    fs.writeFile(
      mdPath,
      buildMarkdownReport({ generatedAt, resolvedRoot, opts, records, skipped }),
      'utf8',
    ),
  ]);

  const summary = {
    total: records.length,
    SYNCED: records.filter((r) => r.syncStatus === 'SYNCED').length,
    LOCAL_AHEAD: records.filter((r) => r.syncStatus === 'LOCAL_AHEAD').length,
    NPM_AHEAD: records.filter((r) => r.syncStatus === 'NPM_AHEAD').length,
    NOT_PUBLISHED: records.filter((r) => r.syncStatus === 'NOT_PUBLISHED').length,
    FETCH_ERROR: records.filter((r) => r.syncStatus === 'FETCH_ERROR').length,
    DEPRECATED: records.filter((r) => r.isDeprecated).length,
    ENGINES_LAG: records.filter((r) => r.enginesLag).length,
  };

  console.log('[check-npm-sync] 对账完成，汇总：', JSON.stringify(summary));
  console.log(`[check-npm-sync] 已写入 CSV: ${csvPath}`);
  console.log(`[check-npm-sync] 已写入 MD : ${mdPath}`);
}

main().catch((err) => {
  console.error('[check-npm-sync] 执行失败:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
