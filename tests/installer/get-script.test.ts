import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = path.resolve(__dirname, '../../get.sh');
const INSTALL_SCRIPT = path.resolve(__dirname, '../../install.sh');
let bin: string;

beforeEach(() => {
  bin = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-get-'));
});
afterEach(() => fs.rmSync(bin, { recursive: true, force: true }));

function stub(name: string, body: string) {
  fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

function run(args: string[], pathDirs: string[]) {
  return spawnSync('/bin/sh', [SCRIPT, ...args], {
    encoding: 'utf8',
    env: { PATH: pathDirs.join(':') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

describe('get.sh bootstrap', () => {
  it('is valid POSIX sh', () => {
    expect(spawnSync('/bin/sh', ['-n', SCRIPT]).status).toBe(0);
  });

  it('hands over to the guided installer and forwards arguments', () => {
    stub('npx', 'echo "npx $*"');
    const result = run(['--dry-run'], [bin, path.dirname(process.execPath)]);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(
      'npx -y @verygoodplugins/mcp-automem@latest install --dry-run'
    );
  });

  it('stops with a plain explanation when Node.js is missing', () => {
    const result = run([], [bin]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('needs Node.js');
    expect(result.stderr).toContain('https://nodejs.org');
  });

  it('preserves multiple CLI flags and AUTOMEM_API_KEY in the environment', () => {
    stub('npx', 'printf "args=%s\\nkey=%s\\n" "$*" "${AUTOMEM_API_KEY:-}"');
    const result = spawnSync(
      '/bin/sh',
      [SCRIPT, '--target', 'existing', '--endpoint', 'https://mem.example', '--yes'],
      {
        encoding: 'utf8',
        env: {
          PATH: [bin, path.dirname(process.execPath)].join(':'),
          AUTOMEM_API_KEY: 'env-secret-key',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      'args=-y @verygoodplugins/mcp-automem@latest install --target existing --endpoint https://mem.example --yes'
    );
    expect(result.stdout).toContain('key=env-secret-key');
  });
});

describe('install.sh bootstrap', () => {
  it('is valid bash', () => {
    expect(spawnSync('bash', ['-n', INSTALL_SCRIPT]).status).toBe(0);
  });

  it('preserves user CLI flags and AUTOMEM_API_KEY without overwriting or dropping flags', () => {
    const logFile = path.join(bin, 'runner.log');
    stub(
      'node',
      `if [ "$1" = "-e" ]; then exit 0; fi
printf 'ENV_KEY=%s\\n' "\${AUTOMEM_API_KEY:-}" >> "${logFile}"
for a in "$@"; do printf 'ARG=%s\\n' "$a" >> "${logFile}"; done`
    );
    stub('openclaw', 'exit 0');

    const result = spawnSync(
      'bash',
      [INSTALL_SCRIPT, '--endpoint', 'https://mem.example', '--dry-run', '--quiet'],
      {
        encoding: 'utf8',
        env: {
          PATH: `${bin}:/usr/bin:/bin`,
          AUTOMEM_API_KEY: 'env-secret-key',
          AUTOMEM_NO_OPEN: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    expect(result.status).toBe(0);
    const logged = fs.readFileSync(logFile, 'utf8').trim().split('\n');
    expect(logged).toContain('ENV_KEY=env-secret-key');
    expect(logged).toContain('ARG=--api-key');
    expect(logged).toContain('ARG=env-secret-key');
    expect(logged).toContain('ARG=--endpoint');
    expect(logged).toContain('ARG=https://mem.example');
    expect(logged).toContain('ARG=--dry-run');
    expect(logged).toContain('ARG=--quiet');
    // User --endpoint must not be duplicated with the default localhost endpoint.
    expect(logged.filter((line) => line === 'ARG=--endpoint')).toHaveLength(1);
  });

  it('lets an explicit --api-key flag win over AUTOMEM_API_KEY without duplicating --api-key', () => {
    const logFile = path.join(bin, 'runner-override.log');
    stub(
      'node',
      `if [ "$1" = "-e" ]; then exit 0; fi
for a in "$@"; do printf 'ARG=%s\\n' "$a" >> "${logFile}"; done`
    );
    stub('openclaw', 'exit 0');

    const result = spawnSync(
      'bash',
      [INSTALL_SCRIPT, '--endpoint', 'https://mem.example', '--api-key', 'cli-key', '--dry-run'],
      {
        encoding: 'utf8',
        env: {
          PATH: `${bin}:/usr/bin:/bin`,
          AUTOMEM_API_KEY: 'env-key',
          AUTOMEM_NO_OPEN: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    expect(result.status).toBe(0);
    const logged = fs.readFileSync(logFile, 'utf8').trim().split('\n');
    expect(logged.filter((line) => line === 'ARG=--api-key')).toHaveLength(1);
    expect(logged).toContain('ARG=cli-key');
    expect(logged).not.toContain('ARG=env-key');
  });
});
