import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

export const COMMANDS = {
  audit: { script: 'audit-repos.mjs', summary: 'Read-only portfolio compliance audit (Markdown + CSV reports)' },
  preflight: { script: 'market-preflight.mjs', summary: 'Format 1 / supply-chain preflight for plugin directories or the flagship list' },
  'npm-sync': { script: 'check-npm-sync.mjs', summary: 'Read-only reconciliation between local package versions and npm' },
  'fix-manifests': { script: 'batch-fix-manifests.mjs', summary: 'Mechanical package.json fixes (dry-run by default; --apply writes)' },
  'sync-templates': { script: 'sync-templates.mjs', summary: 'Roll out SECURITY.md, Dependabot and OIDC release workflow templates (dry-run by default)' },
};

function helpText() {
  const rows = Object.entries(COMMANDS)
    .map(([name, spec]) => `  ${name.padEnd(15)} ${spec.summary}`)
    .join('\n');
  return [
    `dsh-readiness-kit v${PKG.version} — portfolio readiness and release audit toolkit for DeepSeek Harness plugins`,
    '',
    'Usage:',
    '  dsh-readiness-kit <command> [options]',
    '',
    'Commands:',
    rows,
    '',
    'Options:',
    '  -v, --version  Print version',
    '  -h, --help     Show help',
    '',
    'Run "dsh-readiness-kit <command> --help" for command-specific options.',
  ].join('\n');
}

export async function runCli(argv = []) {
  const first = argv[0];
  if (first === '-v' || first === '--version') {
    console.log(`${PKG.name}@${PKG.version}`);
    return 0;
  }
  if (!first || first === '-h' || first === '--help' || first === 'help') {
    console.log(helpText());
    return 0;
  }
  const spec = COMMANDS[first];
  if (!spec) {
    console.error(`Unknown command: ${first}\n\n${helpText()}`);
    return 2;
  }
  const scriptPath = path.join(ROOT, 'src', 'scripts', spec.script);
  const result = spawnSync(process.execPath, [scriptPath, ...argv.slice(1)], { stdio: 'inherit', windowsHide: true });
  if (result.error) {
    console.error(result.error.message);
    return 1;
  }
  return result.status ?? 1;
}
