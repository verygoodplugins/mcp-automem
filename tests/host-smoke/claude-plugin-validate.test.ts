import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * Runs the installed Claude Code's own validator over both plugins and the catalog. Strict
 * mode reports fields the runtime ignores without a message, such as the `logo` the catalog
 * used to carry. Skipped where Claude Code is absent or too old.
 */
const ROOT = path.resolve(__dirname, '../..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-claude-validate-'));
const env = { PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: home };
const SPAWN_TIMEOUT = 60_000;
const TEST_TIMEOUT = SPAWN_TIMEOUT + 10_000;

const version =
  spawnSync('claude', ['--version'], { encoding: 'utf8', timeout: 10_000, env }).stdout ?? '';
const [major = 0, minor = 0, patch = 0] = (version.match(/\d+/g) ?? []).map(Number);
// Before 2.1.281 the validator calls icon and the listing URLs unknown fields.
const supported = major > 2 || (major === 2 && (minor > 1 || (minor === 1 && patch >= 281)));

const validate = (target: string, ...extra: string[]) =>
  spawnSync('claude', ['plugin', 'validate', '--strict', ...extra, path.join(ROOT, target)], {
    encoding: 'utf8',
    timeout: SPAWN_TIMEOUT,
    env,
  });

afterAll(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

describe.skipIf(!supported)('installed Claude Code plugin validator', () => {
  it.each(['plugins/automem', 'plugins/automem-remote', '.claude-plugin/marketplace.json'])(
    '%s passes --strict',
    (target) => {
      const result = validate(target);
      expect(result.status, result.stdout + result.stderr).toBe(0);
    },
    TEST_TIMEOUT
  );

  it(
    'automem-remote also meets the directory profile',
    () => {
      const result = validate('plugins/automem-remote', '--profile', 'directory');
      expect(result.status, result.stdout + result.stderr).toBe(0);
    },
    TEST_TIMEOUT
  );
});
