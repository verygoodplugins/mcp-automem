import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import type { AgentClient } from './clients.js';
import type { PluginCommandRunner, RemoteConnection } from './connection.js';
import { applyCursorSetup } from './cursor.js';
import {
  applyRemoteClient,
  describeConnection,
  doubledConnectorNote,
  remoteClaudePluginSteps,
  signInStepFor,
  type RemoteInstallContext,
} from './remote-install.js';

const mcpUrl = 'https://b.example/mcp';
const signIn: RemoteConnection = { transport: 'remote', auth: 'oauth', mcpUrl };
const header: RemoteConnection = { ...signIn, auth: 'header', token: 'fake-bridge-token' };

let homeDir: string;
let context: RemoteInstallContext;
const read = (...parts: string[]) => fs.readFileSync(path.join(homeDir, ...parts), 'utf8');

beforeEach(() => {
  homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-remote-install-'));
  const cwd = path.join(homeDir, 'project');
  fs.mkdirSync(cwd);
  vi.spyOn(os, 'homedir').mockReturnValue(homeDir);
  vi.spyOn(process, 'cwd').mockReturnValue(cwd);
  for (const name of Object.keys(process.env)) {
    if (name.startsWith('AUTOMEM_')) vi.stubEnv(name, '');
  }
  for (const name of ['GROK_HOME', 'HERMES_HOME', 'CLAUDE_CONFIG_DIR']) vi.stubEnv(name, undefined);
  context = {
    homeDir,
    cwd,
    codexHome: path.join(homeDir, '.codex'),
    hermesMode: 'mcp',
    claudeCodeMode: 'plugin',
    cursorMode: 'plugin',
    runCommand: () => ({ code: 0, stdout: '  http_headers_helper: <redacted>', stderr: '' }),
  };
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(homeDir, { recursive: true, force: true });
});

it.each([
  ['codex', ['.codex', 'config.toml'], {}],
  ['grok', ['.grok', 'config.toml'], {}],
  ['hermes', ['.hermes', 'config.yaml'], {}],
  ['cursor', ['.cursor', 'plugins', 'local', 'automem', '.cursor-plugin', 'plugin.json'], {}],
  ['cursor', ['.cursor', 'mcp.json'], { cursorMode: 'files' }],
] as Array<[AgentClient, string[], Partial<RemoteInstallContext>]>)(
  'connects %s to the bridge in %j',
  async (client, file, overrides) => {
    for (const connection of [header, signIn]) {
      const result = await applyRemoteClient(client, connection, { ...context, ...overrides });
      expect(result.stepsToDo).toEqual([]);
      expect(read(...file)).toContain(mcpUrl);
    }
    expect(read(...file)).not.toContain('fake-bridge-token');
  }
);

it.each([header, signIn])(
  'leaves Cursor with one AutoMem server when it changes between files and plugin: %j',
  async (connection) => {
    const mcpFile = path.join(homeDir, '.cursor', 'mcp.json');
    const inFile = () => Object.keys(JSON.parse(fs.readFileSync(mcpFile, 'utf8')).mcpServers);
    const plugin = () =>
      fs.existsSync(path.join(homeDir, '.cursor', 'plugins', 'local', 'automem'));
    const local = { transport: 'stdio', apiUrl: 'https://api.example' } as const;

    // From local files to the plugin with the bridge.
    await applyCursorSetup({ connection: local, quiet: true, skipPrompts: true });
    expect([inFile(), plugin()]).toEqual([['memory'], false]);
    await applyRemoteClient('cursor', connection, { ...context, removeCursorFiles: true });
    expect([inFile(), plugin()]).toEqual([[], true]);

    // And back, from that plugin to files.
    await applyRemoteClient('cursor', connection, {
      ...context,
      cursorMode: 'files',
      removeCursorPlugin: true,
    });
    expect([inFile(), plugin()]).toEqual([['memory'], false]);
  }
);

it.each([header, signIn])(
  'leaves Hermes with one AutoMem server, also from the older name: %j',
  async (connection) => {
    const config = path.join(homeDir, '.hermes', 'config.yaml');
    fs.mkdirSync(path.dirname(config));
    const old = { command: 'npx', args: ['-y', '@verygoodplugins/mcp-automem'] };
    const other = { command: 'other' };
    fs.writeFileSync(config, stringifyYaml({ mcp_servers: { memory: old, other } }));
    await applyRemoteClient('hermes', connection, context);
    const servers = parseYaml(fs.readFileSync(config, 'utf8')).mcp_servers;
    expect(Object.keys(servers).sort()).toEqual(['automem', 'other']);
    expect(servers.automem.url).toBe(mcpUrl);
  }
);

it('names a server of a project for the bridge that Claude Code leaves', async () => {
  context.claudeCodeMode = 'settings';
  const steps = async (url: string) =>
    (await applyRemoteClient('claude-code', { ...signIn, mcpUrl: url }, context)).stepsToDo.join();
  await steps(mcpUrl);
  const app = path.join(homeDir, 'app');
  fs.mkdirSync(app);
  const projects = { [app]: { mcpServers: { mine: { type: 'http', url: mcpUrl } } } };
  fs.writeFileSync(path.join(homeDir, '.claude.json'), JSON.stringify({ projects }));
  const named = `the project ${app} has an AutoMem server of its own, "mine"`;
  expect(await steps(mcpUrl)).not.toContain(named);
  expect(await steps('https://new.example/mcp')).toContain(named);
});

it('has nothing for OpenClaw', async () => {
  await expect(applyRemoteClient('openclaw', signIn, context)).rejects.toThrow(/OpenClaw/);
});

it('names the bridge, but never the token, in the steps for a missing claude command', () => {
  const steps = remoteClaudePluginSteps(header).join('\n');
  expect(steps).toContain('/plugin install automem-remote@verygoodplugins-mcp-automem');
  expect(steps).toContain(mcpUrl);
  expect(steps).toContain('AUTOMEM_MCP_TOKEN');
  expect(steps).not.toContain('fake-bridge-token');
  expect(remoteClaudePluginSteps(signIn).join('\n')).toContain('/mcp');
  expect(describeConnection(header)).not.toContain('fake-bridge-token');
});

it('lists a sign-in step for OAuth connections only', () => {
  const remote = new Map<AgentClient, RemoteConnection>([
    ['codex', signIn],
    ['grok', header],
  ]);
  const modes = { claudeCodeMode: 'plugin', cursorMode: 'plugin' };
  expect(signInStepFor(['codex', 'grok', 'openclaw'], remote, modes, 'The token.')).toEqual({
    text: 'Sign in from Codex: codex mcp login memory',
    details: ['The token.'],
  });
  expect(signInStepFor(['grok', 'openclaw'], remote, modes, 'The token.')).toBeUndefined();
  remote.set('claude-code', signIn);
  expect(signInStepFor(['codex', 'claude-code'], remote, modes, 'The token.')).toEqual({
    text: 'Sign in from each tool:',
    details: [
      '  Codex        codex mcp login memory',
      '  Claude Code  claude mcp login plugin:automem-remote:memory',
      'The token.',
    ],
  });
});

it('warns when claude.ai connects Claude Code to the same bridge', () => {
  const list =
    (line: string): PluginCommandRunner =>
    () => ({ code: 0, stdout: `${line}\n`, stderr: '' });
  expect(doubledConnectorNote(mcpUrl, list(`claude.ai AutoMem: ${mcpUrl} - ok`))).toMatch(/twice/);
  expect(doubledConnectorNote(mcpUrl, list(`memory: ${mcpUrl} (HTTP) - ok`))).toBeUndefined();
});
