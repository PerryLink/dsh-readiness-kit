#!/usr/bin/env node
// Roll out SECURITY.md, Dependabot and OIDC release workflow templates.
// Dry-run by default; pass --apply to write. Existing files are skipped unless --force.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TEMPLATES_DIR = path.join(ROOT, 'templates');
const DEFAULT_SETUP_NODE_SHA = '8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce';

const TEMPLATE_FILES = [
  { template: 'SECURITY.md', dest: 'SECURITY.md' },
  { template: 'dependabot.yml', dest: '.github/dependabot.yml' },
  { template: 'release-oidc.yml', dest: '.github/workflows/release-oidc.yml', workflow: true },
];

function usage() {
  return [
    'Usage: sync-templates [options]',
    '',
    'Options:',
    '  --repos-dir <path>       Parent directory containing plugin repositories (default: ./repos)',
    '  --repos <a,b,c>          Explicit repository directory names (default: every DSH plugin under --repos-dir)',
    '  --owner <login>          Fallback GitHub owner when repository.url is missing or not a GitHub URL',
    '  --setup-node-sha <sha>   Pinned actions/setup-node commit SHA (40 lowercase hex chars)',
    '  --force                  Overwrite existing files and release-oidc.yml alongside release.yml/publish.yml',
    '  --apply                  Write files (default is a dry run)',
    '  -h, --help               Show this help',
  ].join('\n');
}

function parseArgs(argv) {
  const opts = {
    reposDir: path.resolve('repos'),
    repos: null,
    owner: null,
    setupNodeSha: DEFAULT_SETUP_NODE_SHA,
    apply: false,
    force: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
      i += 1;
      return argv[i];
    };
    if (arg === '--repos-dir') opts.reposDir = path.resolve(value());
    else if (arg === '--repos') opts.repos = value().split(',').map((s) => s.trim()).filter(Boolean);
    else if (arg === '--owner') opts.owner = value();
    else if (arg === '--setup-node-sha') {
      const sha = value();
      if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('--setup-node-sha must be a 40-character lowercase hex SHA');
      opts.setupNodeSha = sha;
    } else if (arg === '--apply') opts.apply = true;
    else if (arg === '--force') opts.force = true;
    else if (arg === '-h' || arg === '--help') {
      console.log(usage());
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function discoverTargets(opts) {
  if (opts.repos) return opts.repos;
  if (!fs.existsSync(opts.reposDir)) throw new Error(`Repositories directory not found: ${opts.reposDir}`);
  return fs
    .readdirSync(opts.reposDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .filter((name) => {
      const pkg = readJson(path.join(opts.reposDir, name, 'package.json'));
      return Boolean(pkg?.dsh?.bundle?.patch);
    })
    .sort();
}

function parseGithubRepository(pkg) {
  const raw = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
  if (typeof raw !== 'string') return null;
  const match = /github\.com[/:]([^/\s]+)\/([^/\s#?]+?)(?:\.git)?\/?$/.exec(raw.trim());
  if (!match) return null;
  return { owner: match[1], repo: match[2] };
}

function renderTemplate(content, values) {
  return content.replace(/\{\{(OWNER|REPO|PACKAGE_NAME|SETUP_NODE_SHA)\}\}/g, (_m, key) => values[key] ?? '');
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const targets = discoverTargets(opts);
  let written = 0;
  let skipped = 0;
  let missing = 0;

  for (const name of targets) {
    const repoDir = path.join(opts.reposDir, name);
    const pkg = readJson(path.join(repoDir, 'package.json'));
    if (!fs.existsSync(repoDir) || !pkg) {
      console.log(`[MISSING] ${name}${fs.existsSync(repoDir) ? ' (package.json)' : ''}`);
      missing += 1;
      continue;
    }
    const coords = parseGithubRepository(pkg) ?? (opts.owner ? { owner: opts.owner, repo: name } : null);
    if (!coords) {
      console.log(`[SKIP] ${name}: cannot determine GitHub owner (add repository.url or pass --owner)`);
      skipped += 1;
      continue;
    }
    const values = {
      OWNER: coords.owner,
      REPO: coords.repo,
      PACKAGE_NAME: pkg.name || coords.repo,
      SETUP_NODE_SHA: opts.setupNodeSha,
    };
    for (const spec of TEMPLATE_FILES) {
      const templatePath = path.join(TEMPLATES_DIR, spec.template);
      if (!fs.existsSync(templatePath)) throw new Error(`Template missing: ${templatePath}`);
      const destPath = path.join(repoDir, spec.dest);
      const altRelease = ['release.yml', 'publish.yml'].some((f) =>
        fs.existsSync(path.join(repoDir, '.github', 'workflows', f)),
      );
      if (spec.workflow && altRelease && !opts.force) {
        console.log(`[SKIP] ${name}/${spec.dest} (release.yml or publish.yml exists)`);
        skipped += 1;
        continue;
      }
      if (fs.existsSync(destPath) && !opts.force) {
        console.log(`[SKIP] ${name}/${spec.dest} (exists)`);
        skipped += 1;
        continue;
      }
      const content = renderTemplate(fs.readFileSync(templatePath, 'utf8'), values);
      if (opts.apply) {
        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        fs.writeFileSync(destPath, content, 'utf8');
        console.log(`[WRITTEN] ${name}/${spec.dest}`);
      } else {
        console.log(`[WOULD WRITE] ${name}/${spec.dest}`);
      }
      written += 1;
    }
  }

  const mode = opts.apply ? 'APPLY' : 'DRY-RUN';
  console.log(`Summary (${mode}): planned/written=${written}, skipped_existing=${skipped}, missing_repos=${missing}, targets=${targets.length}`);
  process.exitCode = missing > 0 ? 1 : 0;
}

try {
  main();
} catch (error) {
  console.error(`sync-templates failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
