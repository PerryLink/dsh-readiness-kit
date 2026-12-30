import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'dsh-readiness-kit.mjs');

function run(args) {
  return spawnSync(process.execPath, [BIN, ...args], { cwd: ROOT, encoding: 'utf8' });
}
function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-readiness-kit-'));
}
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

test('--version and --help', () => {
  const version = run(['--version']);
  assert.equal(version.status, 0, version.stderr);
  assert.match(version.stdout, /^dsh-readiness-kit@\d+\.\d+\.\d+/);
  const help = run(['--help']);
  assert.equal(help.status, 0, help.stderr);
  for (const name of ['audit', 'preflight', 'npm-sync', 'fix-manifests', 'sync-templates']) {
    assert.match(help.stdout, new RegExp(name));
  }
});

test('unknown command exits with code 2', () => {
  const result = run(['nope']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Unknown command: nope/);
});

test('every subcommand answers --help', () => {
  for (const command of ['audit', 'preflight', 'npm-sync', 'fix-manifests', 'sync-templates']) {
    const result = run([command, '--help']);
    assert.equal(result.status, 0, `${command} --help`);
    assert.match(result.stdout, /Usage|用法/, `${command} --help output`);
  }
});

test('preflight passes a valid plugin and fails one without a bundle', () => {
  const dir = tempDir();
  try {
    const good = path.join(dir, 'demo-plugin');
    writeJson(path.join(good, 'package.json'), {
      name: 'demo-plugin',
      version: '0.1.0',
      description: 'A deterministic demo plugin for tests.',
      engines: { node: '^24.22.3 || >=26.13.1', dsh: '>=0.3.0-rc.4 <0.4.0-0' },
      keywords: ['dsh', 'dsh-plugin', 'deepseek-harness', 'cli', 'preflight', 'test'],
      repository: { type: 'git', url: 'https://github.com/acme/demo-plugin' },
      homepage: 'https://github.com/acme/demo-plugin#readme',
      bugs: { url: 'https://github.com/acme/demo-plugin/issues' },
      dsh: { bundle: { patch: './cordis.patch.yml' }, labels: ['testing', 'demo'] },
      icon: 'icon.svg',
    });
    fs.writeFileSync(path.join(good, 'cordis.patch.yml'), '- insert: []\n');
    fs.writeFileSync(path.join(good, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>\n');
    writeJson(path.join(good, 'locale', 'zh.json'), {});
    writeJson(path.join(good, 'locale', 'en.json'), {});
    const ok = run(['preflight', good]);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /Summary: 1 packages checked — 0 error\(s\), 0 warning\(s\)/);

    const bad = path.join(dir, 'bad-plugin');
    writeJson(path.join(bad, 'package.json'), { name: 'bad-plugin', version: '0.1.0', description: 'Missing bundle.' });
    const failed = run(['preflight', bad]);
    assert.equal(failed.status, 1);
    assert.match(failed.stdout, /BUNDLE_MISSING/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fix-manifests is dry-run by default and writes only with --apply', () => {
  const dir = tempDir();
  try {
    const reposDir = path.join(dir, 'repos');
    const repo = path.join(reposDir, 'dsh-demo');
    writeJson(path.join(repo, 'package.json'), {
      name: 'dsh-demo',
      version: '0.1.0',
      description: 'Demo package for fix-manifests.',
      repository: { type: 'git', url: 'git+https://github.com/acme/dsh-demo.git' },
      engines: { dsh: '>=0.3.0 <0.4.0' },
      peerDependencies: { '@deepseek-ai/dsh-tools': '>=0.3.0 <0.4.0 || >=0.3.0 <0.4.0' },
      files: ['dist', 'SUMMARY.md'],
    });
    const pkgFile = path.join(repo, 'package.json');
    const before = fs.readFileSync(pkgFile, 'utf8');
    const dry = run(['fix-manifests', '--root', reposDir, '--owner', 'acme']);
    assert.equal(dry.status, 0, dry.stdout + dry.stderr);
    assert.match(dry.stdout, /DRY-RUN/);
    assert.equal(fs.readFileSync(pkgFile, 'utf8'), before);

    const applied = run(['fix-manifests', '--root', reposDir, '--owner', 'acme', '--apply']);
    assert.equal(applied.status, 0, applied.stdout + applied.stderr);
    const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
    assert.equal(pkg.engines.dsh, '>=0.3.0 <0.4.0-0');
    assert.equal(pkg.homepage, 'https://github.com/acme/dsh-demo#readme');
    assert.deepEqual(pkg.bugs, { url: 'https://github.com/acme/dsh-demo/issues' });
    assert.deepEqual(pkg.files, ['dist']);
    assert.equal(pkg.peerDependencies['@deepseek-ai/dsh-tools'], '>=0.3.0 <0.4.0');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('sync-templates supports dry-run, apply, placeholders and skip rules', () => {
  const dir = tempDir();
  try {
    const reposDir = path.join(dir, 'repos');
    const a = path.join(reposDir, 'plugin-a');
    writeJson(path.join(a, 'package.json'), {
      name: 'dsh-plugin-a',
      repository: { url: 'https://github.com/acme/dsh-plugin-a' },
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    });
    const b = path.join(reposDir, 'plugin-b');
    writeJson(path.join(b, 'package.json'), {
      name: 'dsh-plugin-b',
      repository: { url: 'https://github.com/acme/dsh-plugin-b' },
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    });
    fs.writeFileSync(path.join(b, 'SECURITY.md'), 'KEEP\n');
    fs.mkdirSync(path.join(b, '.github', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(b, '.github', 'workflows', 'release.yml'), 'name: release\n');
    writeJson(path.join(reposDir, 'not-a-plugin', 'package.json'), { name: 'not-a-plugin' });

    const dry = run(['sync-templates', '--repos-dir', reposDir]);
    assert.equal(dry.status, 0, dry.stdout + dry.stderr);
    assert.match(dry.stdout, /Summary \(DRY-RUN\): planned\/written=4, skipped_existing=2, missing_repos=0, targets=2/);
    assert.equal(fs.existsSync(path.join(a, 'SECURITY.md')), false);

    const sha = 'a'.repeat(40);
    const applied = run(['sync-templates', '--repos-dir', reposDir, '--apply', '--setup-node-sha', sha]);
    assert.equal(applied.status, 0, applied.stdout + applied.stderr);
    const securityA = fs.readFileSync(path.join(a, 'SECURITY.md'), 'utf8');
    assert.match(securityA, /`acme\/dsh-plugin-a`/);
    assert.match(securityA, /`dsh-plugin-a`/);
    assert.doesNotMatch(securityA, /\{\{/);
    assert.equal(fs.readFileSync(path.join(a, '.github', 'dependabot.yml'), 'utf8'), fs.readFileSync(path.join(ROOT, 'templates', 'dependabot.yml'), 'utf8'));
    assert.match(fs.readFileSync(path.join(a, '.github', 'workflows', 'release-oidc.yml'), 'utf8'), new RegExp('actions/setup-node@' + sha));
    assert.equal(fs.readFileSync(path.join(b, 'SECURITY.md'), 'utf8'), 'KEEP\n');
    assert.ok(fs.existsSync(path.join(b, '.github', 'dependabot.yml')));
    assert.equal(fs.existsSync(path.join(b, '.github', 'workflows', 'release-oidc.yml')), false);
    assert.equal(fs.existsSync(path.join(reposDir, 'not-a-plugin', 'SECURITY.md')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
