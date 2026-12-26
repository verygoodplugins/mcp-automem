import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { listClaudePlugins } from '../../src/cli/claude-plugin.js';
import {
  installClaudeCodeRemotePlugin,
  removeClaudeUserServer,
  setClaudeUserServer,
  settleLocalClaudePlugin,
} from '../../src/cli/claude-remote.js';
import type { PluginCommandRunner, RemoteConnection } from '../../src/cli/connection.js';
import { installClaudeCodePlugin } from '../../src/cli/install.js';
import { liveFilesContaining } from '../helpers/file-scan.js';

// The installer's Claude Code setup in every mode, against the stand-in for the
// `claude` CLI that the end-to-end suites use.

const FAKE_CLAUDE = path.resolve('tests/e2e/fake-claude.mjs');
const mcpUrl = 'https://b.example/mcp';
const oauth: RemoteConnection = { transport: 'remote', auth: 'oauth', mcpUrl };
const header: RemoteConnection = {
  transport: 'remote',
  auth: 'header',
  mcpUrl,
  token: 'fake-bridge-token',
};

let homeDir: string;
const runCommand: PluginCommandRunner = (_command, args, options) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [FAKE_CLAUDE, ...args], {
    encoding: 'utf8',
    input: options?.input,
    env: { HOME: homeDir, PATH: process.env.PATH },
  });
  return { code: status ?? 1, stdout, stderr };
};
const enabled = () =>
  listClaudePlugins(runCommand)!
    .filter((plugin) => plugin.enabled)
    .map(({ id }) => id.split('@')[0]);
const servers = () =>
  JSON.parse(fs.readFileSync(path.join(homeDir, '.claude.json'), 'utf8')).mcpServers;

beforeEach(() => {
  homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-fake-claude-'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(homeDir, { recursive: true, force: true });
});

it('goes through every mode with one memory server and no secret in its logs', async () => {
  const run = { homeDir, runCommand, dryRun: false };
  const installLocal = async () => {
    const { keyState } = await installClaudeCodePlugin({
      endpoint: 'https://api.example',
      apiKey: 'fake-rest-key',
      dryRun: false,
      runCommand,
    });
    expect(keyState).toBe('delivered');
    expect(settleLocalClaudePlugin({ ready: true, homeDir, runCommand }).stepsToDo).toEqual([]);
  };

  await installLocal();
  expect(enabled()).toEqual(['automem']);
  for (const connection of [header, oauth, header]) {
    expect(await installClaudeCodeRemotePlugin({ ...run, connection })).toMatchObject({
      stepsToDo: [],
    });
    expect(enabled()).toEqual(['automem-remote']);
  }
  expect(liveFilesContaining(homeDir, 'fake-bridge-token')).toEqual([]);

  expect(setClaudeUserServer({ ...run, connection: header })).toMatchObject({ stepsToDo: [] });
  expect(enabled()).toEqual([]);
  expect(servers().memory.url).toBe(mcpUrl);
  expect(liveFilesContaining(homeDir, 'fake-bridge-token')).toEqual([
    path.join(homeDir, '.claude', 'automem', 'mcp-headers.json'),
  ]);

  await installLocal();
  expect(listClaudePlugins(runCommand)!.map(({ id }) => id.split('@')[0])).toEqual(['automem']);
  expect(enabled()).toEqual(['automem']);
  expect(servers()).toEqual({});
  expect(removeClaudeUserServer(run)).toMatchObject({ stepsToDo: [] });
  for (const secret of ['fake-bridge-token', 'fake-rest-key']) {
    expect(liveFilesContaining(homeDir, secret)).toEqual([]);
  }
});
