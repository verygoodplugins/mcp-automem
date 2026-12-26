import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CLAUDE_CODE_REMOTE_PLUGIN_REF,
  installClaudeCodeRemotePlugin,
} from '../../src/cli/claude-remote.js';
import type { PluginCommandRunner, RemoteConnection } from '../../src/cli/connection.js';
import { startFakeBridge, type FakeBridge } from '../helpers/fake-bridge.js';
import { hostCliEnv } from '../helpers/host-smoke.js';

/**
 * The installed Claude Code with the `automem-remote` plugin of this checkout: the
 * installer saves the connection, and `claude mcp list` opens it against a fake bridge.
 * No login and no model call. Skipped where Claude Code is absent, or too old for the
 * `--values-stdin` that the installer saves the token with.
 */
const ROOT = path.resolve(__dirname, '../..');
const SERVER = 'plugin:automem-remote:memory';
const REST_KEY = 'fake-rest-key-of-the-shell';
const SPAWN_TIMEOUT = 30_000;
const TEST_TIMEOUT = 120_000;

/** A home of its own, with what Claude Code writes next to it and outside any checkout. */
function makeSandbox() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'automem-claude-remote-')));
  const [home, config, tmp, cwd, bin] = ['home', 'config', 'tmp', 'cwd', 'bin'].map((name) => {
    const folder = path.join(root, name);
    fs.mkdirSync(folder);
    return folder;
  });
  // macOS only: an empty home has no keychain, and then no token can be saved. With the
  // answer "no such item" (44) Claude Code uses a file in its own folder, as on Linux.
  fs.writeFileSync(path.join(bin, 'security'), '#!/bin/sh\nexit 44\n', { mode: 0o755 });
  const env = hostCliEnv(home, {
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    TMPDIR: tmp,
    CLAUDE_CONFIG_DIR: config,
    AUTOMEM_API_KEY: REST_KEY,
    DISABLE_AUTOUPDATER: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  });
  return { root, home, config, cwd, env };
}

const probe = makeSandbox();
const help = spawnSync('claude', ['plugin', 'configure', '--help'], {
  encoding: 'utf8',
  timeout: SPAWN_TIMEOUT,
  cwd: probe.cwd,
  env: probe.env,
});
const supported = help.status === 0 && help.stdout.includes('--values-stdin');
// Not in afterAll, which does not run when every test is skipped.
fs.rmSync(probe.root, { recursive: true, force: true });

describe.skipIf(!supported)('installed Claude Code with the remote plugin', () => {
  let sandbox: ReturnType<typeof makeSandbox>;
  let bridge: FakeBridge;
  /** The arguments and the output of every call, which must never hold the token. */
  let visible: string[];

  beforeEach(async () => {
    sandbox = makeSandbox();
    visible = [];
    // Where the installer itself looks for the settings of Claude Code.
    vi.stubEnv('CLAUDE_CONFIG_DIR', sandbox.config);
    bridge = await startFakeBridge({ signIn: true });
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await bridge.close();
    fs.rmSync(sandbox.root, { recursive: true, force: true });
  });

  /** For the installer. It waits in this process, so the bridge cannot answer meanwhile. */
  const runCommand: PluginCommandRunner = (command, args, options) => {
    const { cwd, env } = sandbox;
    const result = spawnSync(command, args, {
      encoding: 'utf8',
      timeout: options?.timeoutMs,
      input: options?.input ?? '',
      cwd,
      env,
    });
    visible.push(args.join(' '), result.stdout, result.stderr);
    return { code: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
  };

  async function claudeMcp(...args: string[]): Promise<string> {
    const { cwd, env } = sandbox;
    const run = promisify(execFile)('claude', ['mcp', ...args], {
      timeout: SPAWN_TIMEOUT,
      cwd,
      env,
    });
    run.child.stdin?.end();
    const { stdout, stderr } = await run;
    visible.push(args.join(' '), stdout, stderr);
    return stdout;
  }

  /** Sets the plugin up as the installer does, with this checkout as the marketplace. */
  async function install(connection: RemoteConnection) {
    const added = runCommand('claude', ['plugin', 'marketplace', 'add', ROOT], {
      timeoutMs: SPAWN_TIMEOUT,
    });
    expect(added.code, added.stderr).toBe(0);
    const { home: homeDir } = sandbox;
    const result = await installClaudeCodeRemotePlugin({
      connection,
      homeDir,
      runCommand,
      dryRun: false,
    });
    expect(result.stepsToDo).toEqual([]);
    expect(visible.join('\n')).toContain(`configure ${CLAUDE_CODE_REMOTE_PLUGIN_REF}`);
  }

  /** The line of the server. The exit code is 0 also when it cannot be reached. */
  const statusLine = (list: string) => list.split('\n').find((line) => line.startsWith(SERVER));

  it(
    'connects with the saved URL and token, and asks for the tools',
    async () => {
      const { mcpUrl, token } = bridge;
      await install({ transport: 'remote', auth: 'header', mcpUrl, token });

      expect(statusLine(await claudeMcp('list'))).toMatch(/Connected$/);

      const sent = (method: string) =>
        bridge.requests.filter(({ body }) => (body as { method?: string })?.method === method);
      // The fake bridge lets any token this far, so the header itself has to be right.
      for (const method of ['initialize', 'tools/list']) {
        expect(sent(method), method).not.toEqual([]);
        for (const { path: url, headers } of sent(method)) {
          expect(url).toBe('/mcp');
          expect(headers['x-api-key']).toBe(token);
          expect(headers.authorization).toBeUndefined();
        }
      }
      expect(JSON.stringify(bridge.requests)).not.toContain(REST_KEY);

      expect(await claudeMcp('get', SERVER)).toContain(mcpUrl);
      expect(visible.join('\n')).not.toContain(token);
    },
    TEST_TIMEOUT
  );

  it(
    'asks for a sign-in without a token, and sends no secret',
    async () => {
      await install({ transport: 'remote', auth: 'oauth', mcpUrl: bridge.mcpUrl });

      expect(statusLine(await claudeMcp('list'))).toMatch(/Needs authentication$/);

      expect(bridge.requests.map(({ path: url }) => url)).toContain('/mcp');
      for (const { headers } of bridge.requests) {
        // Claude Code 2.1.332 sends the header of the plugin with no value. The bridge
        // reads that as no token.
        expect(headers['x-api-key'] ?? '').toBe('');
        expect(headers.authorization).toBeUndefined();
      }
      expect(JSON.stringify(bridge.requests)).not.toContain(REST_KEY);
    },
    TEST_TIMEOUT
  );
});
