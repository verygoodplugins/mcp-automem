import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { isOwnerOnly, liveFilesContaining, snapshot } from '../helpers/file-scan.js';
import {
  startFakeBridge,
  type FakeBridge,
  type FakeBridgeOptions,
} from '../helpers/fake-bridge.js';
import { startFakeAutoMemApi, type FakeAutoMemApi } from '../helpers/host-smoke.js';

// The guided installer as a user runs it, for connections to an MCP bridge. Every
// run gets a temporary home and stand-ins for the host CLIs.

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = ['--import', import.meta.resolve('tsx'), path.join(REPO_ROOT, 'src/index.ts')];
const HOST_CLIS = ['npm', 'npx', 'codex', 'claude', 'grok', 'hermes', 'openclaw', 'cursor'];

let root: string;
let bin: string;
let bridge: FakeBridge | undefined;
let api: FakeAutoMemApi | undefined;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-remote-modes-'));
  bin = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-remote-bin-'));
  // First on PATH, because Node's own folder can hold the real ones.
  for (const name of HOST_CLIS) {
    // npm is a prerequisite of every install. The rest count as absent.
    const code = name === 'npm' ? 0 : 127;
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\nexit ${code}\n`, { mode: 0o755 });
  }
});
afterEach(async () => {
  await bridge?.close();
  await api?.close();
  bridge = undefined;
  api = undefined;
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(bin, { recursive: true, force: true });
});

const install = (args: string[], env?: NodeJS.ProcessEnv, cwd?: string) =>
  automem(['install', '--yes', '--no-welcome', ...args], env, cwd);

function automem(args: string[], env: NodeJS.ProcessEnv = {}, cwd = root) {
  const PATH = [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter);
  return new Promise<{ code: number; output: string }>((resolve) => {
    execFile(
      process.execPath,
      [...CLI, ...args],
      { cwd, env: { PATH, HOME: root, NO_COLOR: '1', TERM: 'dumb', ...env } },
      (error, stdout, stderr) =>
        resolve({ code: error ? Number(error.code) : 0, output: stdout + stderr })
    );
  });
}

const REST_KEY = 'fake-rest-key';
const BRIDGE_TOKEN = 'fake-bridge-token';
const TIMEOUT = 60_000;
const at = (...parts: string[]) => path.join(root, ...parts);
const read = (...parts: string[]) => fs.readFileSync(at(...parts), 'utf8');
const startBridge = async (options?: FakeBridgeOptions) =>
  (bridge = await startFakeBridge(options)).mcpUrl;
const startApi = async (health?: Record<string, unknown>) =>
  (api = await startFakeAutoMemApi(health)).url;
/** Everything the bridge was sent: paths, headers and bodies. */
const sentToBridge = () => JSON.stringify(bridge?.requests);
const withFakeClaude = () =>
  fs.writeFileSync(
    path.join(bin, 'claude'),
    `#!/bin/sh\nexec "${process.execPath}" "${path.join(REPO_ROOT, 'tests/e2e/fake-claude.mjs')}" "$@"\n`,
    { mode: 0o755 }
  );

it(
  'keeps an unattended run local, whatever the server or the environment names',
  async () => {
    const mcpUrl = await startBridge();
    const endpoint = await startApi({ mcp_url: 'https://bridge.example/mcp' });
    const run = await install(['--endpoint', endpoint, '--clients', 'grok'], {
      AUTOMEM_API_KEY: REST_KEY,
      AUTOMEM_MCP_URL: mcpUrl,
      AUTOMEM_MCP_TOKEN: BRIDGE_TOKEN,
    });
    expect(run).toMatchObject({ code: 0 });
    expect(read('.grok', 'config.toml')).toContain('command = "npx"');
    expect(run.output).not.toContain('bridge.example');
    expect(bridge?.requests).toEqual([]);
    expect(liveFilesContaining(root, BRIDGE_TOKEN)).toEqual([]);
  },
  TIMEOUT
);

it(
  'connects with OAuth without the REST key, a .env or a request to the API',
  async () => {
    const mcpUrl = await startBridge();
    const endpoint = await startApi();
    const run = await install(
      ['--mcp-url', mcpUrl, '--clients', 'grok,hermes', '--hermes-mode', 'mcp'],
      { AUTOMEM_API_URL: endpoint, AUTOMEM_API_KEY: REST_KEY, AUTOMEM_MCP_TOKEN: BRIDGE_TOKEN }
    );
    expect(run).toMatchObject({ code: 0 });
    const grok = read('.grok', 'config.toml');
    expect(grok).toContain(`url = "${mcpUrl}"`);
    expect(grok).toContain('enabled = true');
    expect(grok).not.toContain('command');
    expect(run.output).toContain('hermes mcp login automem');
    expect(run.output).toContain('If this MCP bridge is AutoMem 0.17');
    expect(run.output).toContain('No .env was written');
    expect(run.output).toContain('The sign-in page asks for your AutoMem API token');
    expect(fs.existsSync(at('.env'))).toBe(false);
    expect(api?.requests).toEqual([]);
    for (const secret of [REST_KEY, BRIDGE_TOKEN]) {
      expect(run.output).not.toContain(secret);
      expect(sentToBridge()).not.toContain(secret);
      expect(liveFilesContaining(root, secret)).toEqual([]);
    }
  },
  TIMEOUT
);

it(
  'stops header mode without AUTOMEM_MCP_TOKEN, and never sends the REST key',
  async () => {
    const mcpUrl = await startBridge();
    const before = snapshot(root);
    const run = await install(
      ['--mcp-url', mcpUrl, '--auth', 'header', '--clients', 'grok', '--api-key', REST_KEY],
      {}
    );
    expect(run.code).toBe(1);
    expect(run.output).toContain('AUTOMEM_MCP_TOKEN');
    expect(run.output).not.toContain(REST_KEY);
    expect(sentToBridge()).not.toContain(REST_KEY);
    expect(snapshot(root)).toEqual(before);
  },
  TIMEOUT
);

it(
  'checks the token with one recall before it writes anything',
  async () => {
    const mcpUrl = await startBridge({ tools: '0.17' });
    const args = ['--mcp-url', mcpUrl, '--auth', 'header', '--clients', 'grok'];
    const before = snapshot(root);
    const wrong = await install(args, { AUTOMEM_MCP_TOKEN: 'fake-wrong-token' });
    expect(wrong.code).toBe(1);
    expect(wrong.output).toContain('No AI tool was changed');
    expect(wrong.output).not.toContain('fake-wrong-token');
    expect(snapshot(root)).toEqual(before);

    const right = await install(args, { AUTOMEM_MCP_TOKEN: BRIDGE_TOKEN });
    expect(right).toMatchObject({ code: 0 });
    expect(right.output).toContain('This MCP bridge does not yet support');
    expect(right.output).not.toContain(BRIDGE_TOKEN);
    const holders = liveFilesContaining(root, BRIDGE_TOKEN);
    expect(holders.length).toBeGreaterThan(0);
    expect(holders.filter((file) => !isOwnerOnly(file))).toEqual([]);
    expect(bridge?.requests.map(({ path: requested }) => requested).join()).not.toContain('token');
  },
  TIMEOUT
);

it.each<[string, FakeBridgeOptions, string[]]>([
  ['an open bridge', { auth: 'open' }, ['--auth', 'header']],
  ['an open bridge without --auth', { auth: 'open' }, []],
])(
  'refuses %s, and sends it no token',
  async (_name, options, flags) => {
    const mcpUrl = await startBridge(options);
    const before = snapshot(root);
    const run = await install(['--mcp-url', mcpUrl, ...flags, '--clients', 'grok'], {
      AUTOMEM_MCP_TOKEN: BRIDGE_TOKEN,
    });
    expect(run.code).toBe(1);
    expect(sentToBridge()).not.toContain(BRIDGE_TOKEN);
    expect(snapshot(root)).toEqual(before);
  },
  TIMEOUT
);

it(
  'gives OpenClaw a local connection beside a remote one, and then needs the API',
  async () => {
    const args = ['--mcp-url', await startBridge(), '--clients', 'grok,openclaw'];
    const before = snapshot(root);
    const run = await install(args);
    expect(run.code).toBe(1);
    expect(run.output).toContain('--endpoint');
    expect(run.output).toContain('AUTOMEM_API_KEY');
    expect(snapshot(root)).toEqual(before);

    // The stand-in openclaw fails, so this ends with a manual step for that tool only.
    const both = await install([...args, '--endpoint', await startApi()], {
      AUTOMEM_API_KEY: REST_KEY,
    });
    expect(both.output).toContain('OpenClaw');
    expect(read('.grok', 'config.toml')).toContain('/mcp"');
    expect(read('.env')).toContain('AUTOMEM_API_URL');
    expect(sentToBridge()).not.toContain(REST_KEY);
  },
  TIMEOUT
);

it(
  'moves Claude Code to the remote plugin and back, with one server each time',
  async () => {
    withFakeClaude();
    const enabledPlugins = () => {
      const state = JSON.parse(read('.e2e-claude-state.json'));
      return ['plugin', 'remotePlugin'].filter((name) => state[name] && !state[name].disabled);
    };
    const mcpUrl = await startBridge();
    const remote = await install(
      ['--mcp-url', mcpUrl, '--auth', 'header', '--clients', 'claude-code'],
      { AUTOMEM_MCP_TOKEN: BRIDGE_TOKEN }
    );
    expect(remote).toMatchObject({ code: 0 });
    expect(remote.output).not.toContain(BRIDGE_TOKEN);
    expect(read('.e2e-claude-calls.log')).not.toContain(BRIDGE_TOKEN);
    expect(enabledPlugins()).toEqual(['remotePlugin']);
    expect(read('.claude', 'settings.json')).toContain('mcp__plugin_automem-remote_memory__');

    const local = await install(
      ['--transport', 'stdio', '--endpoint', await startApi(), '--clients', 'claude-code'],
      { AUTOMEM_API_KEY: REST_KEY }
    );
    expect(local).toMatchObject({ code: 0 });
    expect(enabledPlugins()).toEqual(['plugin']);
  },
  TIMEOUT
);

it(
  'leaves no remote plugin behind in settings mode, and says what is still to add',
  async () => {
    withFakeClaude();
    const remote = ['--mcp-url', await startBridge(), '--auth', 'header'];
    const env = { AUTOMEM_MCP_TOKEN: BRIDGE_TOKEN, AUTOMEM_API_KEY: REST_KEY };
    const claude = ['--clients', 'claude-code'];
    expect(await install([...remote, ...claude], env)).toMatchObject({ code: 0 });
    const flags = ['--endpoint', await startApi(), ...claude, '--claude-code-mode', 'settings'];
    const local = await install(flags, env);
    expect(local).toMatchObject({ code: 0 });
    const said = local.output.replace(/[│\s]+/g, ' ');
    expect(said).toContain('removed the remote AutoMem plugin, and the token saved for it');
    expect(said).toContain('settings mode does not add the local MCP server itself');
    expect(JSON.parse(read('.e2e-claude-state.json')).remotePlugin).toBeNull();
  },
  TIMEOUT
);

it(
  'leaves a server of the user for the same bridge when settings mode goes back to local',
  async () => {
    withFakeClaude();
    const settings = ['--clients', 'claude-code', '--claude-code-mode', 'settings'];
    const url = await startBridge();
    const endpoint = await startApi();
    const servers = () => JSON.parse(read('.claude.json')).mcpServers;
    const said = (run: { output: string }) => run.output.replace(/[│\s]+/g, ' ');
    const env = { AUTOMEM_API_KEY: REST_KEY };
    expect(await install(['--mcp-url', url, ...settings])).toMatchObject({ code: 0 });
    const mine = { type: 'http', url, headers: { 'X-API-Key': BRIDGE_TOKEN } };
    seed({ '.claude.json': JSON.stringify({ mcpServers: { ...servers(), mine } }) });
    const local = await install(['--endpoint', endpoint, ...settings], env);
    expect(local.code).toBe(1);
    expect(servers()).toEqual({ mine });
    expect(said(local)).toContain('Claude Code: the MCP server "mine" was left in');
    expect(said(local)).toContain('may still hold a working token');
    expect(said(local)).not.toContain('settings mode does not add');
    expect(local.output).not.toContain(BRIDGE_TOKEN);

    // The installer's own entry, pointed at another server since.
    seed({ '.claude.json': '{}' });
    await install(['--mcp-url', url, ...settings]);
    const memory = { type: 'http', url: 'https://other.example/mcp' };
    seed({ '.claude.json': JSON.stringify({ mcpServers: { memory } }) });
    const again = await install(['--endpoint', endpoint, ...settings], env);
    expect(again.code).toBe(0);
    expect(servers()).toEqual({ memory });
    expect(said(again)).toContain(
      'is not the entry that the installer recorded, so it was left there'
    );
  },
  TIMEOUT
);

it(
  'says where Claude Code keeps copies of a key that it replaced or removed',
  async () => {
    withFakeClaude();
    const settings = ['--clients', 'claude-code', '--claude-code-mode', 'settings'];
    const copies = `copies of its config file in ${at('.claude', 'backups')}`;
    const env = { AUTOMEM_API_KEY: REST_KEY };
    const url = await startBridge();
    const toBridge = ['--mcp-url', url, ...settings];
    const said = (run: { output: string }) => run.output.replace(/[│\s]+/g, ' ');
    const old = { command: 'npx', args: ['-y', '@verygoodplugins/mcp-automem'], env };
    seed({ '.claude.json': JSON.stringify({ mcpServers: { memory: old } }) });
    expect(said(await install(toBridge))).toContain(copies);
    expect(said(await install(toBridge))).not.toContain(copies);

    // The user signs in to the same bridge with a header, and goes back to a local server.
    const entry = { type: 'http', url, headers: { Authorization: `Bearer ${BRIDGE_TOKEN}` } };
    seed({ '.claude.json': JSON.stringify({ mcpServers: { memory: entry } }) });
    const local = await install(['--endpoint', await startApi(), ...settings], env);
    expect(said(local)).toContain(copies);
    expect(local.output).not.toContain(BRIDGE_TOKEN);
  },
  TIMEOUT
);

it(
  'pre-approves no deletion through a bridge, and keeps that bridge on a plain re-run',
  async () => {
    withFakeClaude();
    const settings = ['--clients', 'claude-code', '--claude-code-mode', 'settings'];
    const rules = () =>
      (JSON.parse(read('.claude', 'settings.json')).permissions.allow as string[])
        .filter((rule) => rule.startsWith('mcp__memory__'))
        .map((rule) => rule.slice('mcp__memory__'.length))
        .sort();
    const six = [
      'associate_memories',
      'check_database_health',
      'delete_memory',
      'recall_memory',
      'store_memory',
      'update_memory',
    ];
    const five = six.filter((tool) => tool !== 'delete_memory');

    await automem(['claude-code', '--quiet']);
    expect(rules()).toEqual(six);
    const env = { AUTOMEM_MCP_TOKEN: BRIDGE_TOKEN };
    const flags = ['--mcp-url', await startBridge(), '--auth', 'header', ...settings];
    expect(await install(flags, env)).toMatchObject({ code: 0 });
    expect(rules()).toEqual(five);

    const before = snapshot(root);
    fs.rmSync(at('.claude', 'hooks', 'automem-session-start.sh'));
    const { code, output } = await automem(['claude-code', '--quiet']);
    expect(code).toBe(0);
    expect(output).toMatch(/^Kept the MCP bridge connection "memory" in .*\n$/);
    expect(snapshot(root)).toEqual(before);

    // `migrate` writes the same files.
    await automem(['migrate', '--to', 'claude-code', '--yes']);
    expect(rules()).toEqual(five);

    // The command in that line, with the server filled in.
    const [, command] = /: npx @\S+ install (.*)\n/.exec(output)!;
    const args = command.replace('YOUR_API_URL', await startApi()).split(' ');
    const restEnv = { AUTOMEM_API_KEY: REST_KEY };
    expect(await install(args, restEnv)).toMatchObject({ code: 0 });
    // The local plugin has a server of its own, and is the only one left.
    const state = JSON.parse(read('.e2e-claude-state.json'));
    expect(state.plugin).toBeTruthy();
    expect(state.plugin.disabled).toBeFalsy();
    expect(state.remotePlugin).toBeFalsy();
    expect(JSON.parse(read('.claude.json')).mcpServers).toEqual({});
    expect(fs.existsSync(at('.claude', 'automem'))).toBe(false);

    // A local setup in settings mode approves all six again.
    expect(await install([...args, ...settings.slice(2)], restEnv)).toMatchObject({ code: 0 });
    expect(rules()).toEqual(six);
  },
  TIMEOUT
);

it(
  'migrate to Claude Code says what the claude-code command says, and is quiet when asked',
  async () => {
    withFakeClaude();
    const migrate = ['migrate', '--from', 'manual', '--to', 'claude-code', '--yes', '--quiet'];
    const settings = at('.claude', 'settings.json');
    seed({ '.claude/settings.json': JSON.stringify({ env: { AUTOMEM_API_KEY: REST_KEY } }) });
    const first = await automem(migrate);
    expect(first.code).toBe(0);
    expect(first.output).toMatch(/^Backups that may still hold the old key or token: .*\n$/);
    expect(first.output).toContain(`${settings}.bak`);
    expect(first.output).not.toContain(REST_KEY);
    expect(await automem(migrate)).toEqual({ code: 0, output: '' });

    await install(['--mcp-url', await startBridge(), '--clients', 'claude-code']);
    const kept = await automem(migrate);
    expect(kept.code).toBe(0);
    expect(kept.output).toMatch(/^Kept the MCP bridge connection of the plugin .*\n$/);
  },
  TIMEOUT
);

it(
  'keeps the remote plugin on a plain re-run, and adds no second server',
  async () => {
    withFakeClaude();
    const claude = ['--clients', 'claude-code'];
    expect(await install(['--mcp-url', await startBridge(), ...claude])).toMatchObject({ code: 0 });
    const state = read('.e2e-claude-state.json');
    const run = await automem(['claude-code']);
    expect(run.code).toBe(0);
    expect(run.output).toContain('Kept the MCP bridge connection of the plugin automem-remote@');
    expect(run.output).not.toMatch(/Add MCP server|\/plugin install/);
    expect(read('.e2e-claude-state.json')).toBe(state);
    expect(read('.claude', 'settings.json')).not.toContain('delete_memory');
    // With --quiet it says only this, and the command in it switches.
    const { output } = await automem(['claude-code', '--quiet']);
    const [, command] = /^Kept .*: npx @\S+ (install .*)\n$/.exec(output)!;
    const args = command
      .replace('YOUR_API_URL', await startApi())
      .split(' ')
      .slice(1);
    const env = { AUTOMEM_API_KEY: REST_KEY };
    expect(await install(args, env)).toMatchObject({ code: 0 });
    expect(JSON.parse(read('.e2e-claude-state.json'))).toMatchObject({
      plugin: { version: expect.any(String) },
      remotePlugin: null,
    });

    // The plugin brings a local server, so settings mode asks for no other one.
    const settings = await install([...args, '--claude-code-mode', 'settings'], env);
    expect(settings).toMatchObject({ code: 0 });
    expect(settings.output).not.toContain('settings mode does not add');
  },
  TIMEOUT
);

it.each(['plugin', 'settings'])(
  'without the claude command, starts with what removes the bridge connection (%s)',
  async (from) => {
    withFakeClaude();
    const noClaude = () =>
      fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nexit 127\n', { mode: 0o755 });
    const claude = ['--clients', 'claude-code'];
    const url = await startBridge();
    const toBridge = ['--mcp-url', url, '--auth', 'header', ...claude];
    const toLocal = ['--endpoint', await startApi(), ...claude];
    const env = { AUTOMEM_MCP_TOKEN: BRIDGE_TOKEN, AUTOMEM_API_KEY: REST_KEY };
    const said = (run: { output: string }) => run.output.replace(/[│\s]+/g, ' ');
    await install([...toBridge, '--claude-code-mode', from], env);
    noClaude();
    const remove =
      from === 'plugin'
        ? '/plugin uninstall automem-remote@verygoodplugins-mcp-automem'
        : 'In a terminal: claude mcp remove memory --scope user';
    const notReplaced = 'goes only with steps that you do by hand';

    const before = snapshot(root);
    const preview = await install([...toLocal, '--dry-run'], env);
    expect(preview).toMatchObject({ code: 0 });
    expect(snapshot(root)).toEqual(before);
    expect(said(preview)).toContain(notReplaced);

    for (const [args, add] of [
      [toLocal, '/plugin install automem@verygoodplugins-mcp-automem'],
      [toBridge, '/plugin install automem-remote@verygoodplugins-mcp-automem'],
    ] as const) {
      const run = await install([...args], env);
      const text = said(run);
      expect(run.code).toBe(1);
      expect(text).toContain('AutoMem is installed — with follow-ups');
      expect(text).not.toContain('replaces the current');
      // In the plan, and again in the steps at the end.
      const lines = text.split(remove);
      expect(lines).toHaveLength(3);
      expect(lines[0]).not.toContain(add);
      expect(lines[2]).toContain(add);
      const holdsToken = 'still holds the bridge token, if one was saved for it';
      expect(text.includes(holdsToken)).toBe(from === 'plugin');
      expect(run.output).not.toContain('fake-');
      // The installer's own copy of the token goes at once.
      expect(liveFilesContaining(root, BRIDGE_TOKEN)).toEqual([]);
    }
  },
  TIMEOUT
);

it(
  'names the remote plugin before it asks for another try without the claude command',
  async () => {
    withFakeClaude();
    const args = ['--mcp-url', await startBridge(), '--clients', 'claude-code'];
    await install(args);
    fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nexit 127\n', { mode: 0o755 });
    const run = await install([...args, '--claude-code-mode', 'settings']);
    expect(run.code).toBe(1);
    expect(run.output.replace(/[│\s]+/g, ' ')).toMatch(
      /Run claude plugin uninstall automem-remote@verygoodplugins-mcp-automem .*Then re-run/
    );
  },
  TIMEOUT
);

it(
  'does not approve deletion in Claude Code before the bridge server is gone',
  async () => {
    withFakeClaude();
    const DELETE = 'mcp__memory__delete_memory';
    const settings = ['--clients', 'claude-code', '--claude-code-mode', 'settings'];
    await install(['--mcp-url', await startBridge(), ...settings]);
    const toLocal = ['--endpoint', await startApi(), ...settings];

    fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    await install(toLocal);
    expect(JSON.parse(read('.claude.json')).mcpServers).toHaveProperty('memory');
    expect(read('.claude', 'settings.json')).not.toContain(DELETE);
    expect(read('.claude', 'settings.json')).toContain('mcp__memory__recall_memory');

    withFakeClaude();
    await install(toLocal);
    expect(JSON.parse(read('.claude.json')).mcpServers).toEqual({});
    expect(read('.claude', 'settings.json')).toContain(DELETE);
  },
  TIMEOUT
);

it(
  'asks for the local server only after what removes the bridge, when claude cannot do that',
  async () => {
    withFakeClaude();
    const settings = ['--clients', 'claude-code', '--claude-code-mode', 'settings'];
    await install(['--mcp-url', await startBridge(), ...settings]);
    fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nexit 127\n', { mode: 0o755 });
    const run = await install(['--endpoint', await startApi(), ...settings]);
    expect(run.code).toBe(1);
    expect(run.output.replace(/[│\s]+/g, ' ')).toMatch(
      /claude mcp remove memory --scope user.*settings mode does not add the local MCP server/
    );
  },
  TIMEOUT
);

it(
  'leaves a remote server of the user in Claude Code, and says so',
  async () => {
    const mcpServers = { memory: { type: 'http', url: 'https://mine.example/mcp' } };
    fs.writeFileSync(at('.claude.json'), JSON.stringify({ mcpServers }));
    const { code, output } = await automem(['claude-code', '--quiet']);
    expect(code).toBe(0);
    expect(output).toContain('Left the remote MCP server "memory" in');
    expect(JSON.parse(read('.claude.json'))).toEqual({ mcpServers });
    expect(fs.existsSync(at('.claude', 'hooks', 'automem-session-start.sh'))).toBe(true);
  },
  TIMEOUT
);

it(
  'does not move from the remote plugin to a local one beside a server for the same bridge',
  async () => {
    withFakeClaude();
    const mcpUrl = await startBridge();
    const claude = ['--clients', 'claude-code'];
    await install(['--mcp-url', mcpUrl, ...claude]);
    const config = JSON.stringify({ mcpServers: { mine: { type: 'http', url: mcpUrl } } });
    fs.writeFileSync(at('.claude.json'), config);
    const files = ['.e2e-claude-state.json', '.claude/settings.json', '.claude.json'];
    const before = files.map((file) => read(file));
    const run = await install(['--endpoint', await startApi(), ...claude], {
      AUTOMEM_API_KEY: REST_KEY,
    });
    expect(run.code).toBe(1);
    expect(run.output.replace(/[│\s]+/g, ' ')).toMatch(
      /already has one, "mine".*Remove that entry/
    );
    expect(files.map((file) => read(file))).toEqual(before);

    const { code, output } = await automem(['uninstall', 'claude-code', '--yes', '--quiet']);
    expect(code).toBe(0);
    expect(output).toMatch(/^Warning: the MCP server "mine" was left in .*\n$/);
  },
  TIMEOUT
);

it(
  'without the claude command, asks first to remove a server that the plugin would double',
  async () => {
    withFakeClaude();
    const claude = ['--clients', 'claude-code'];
    const mcpUrl = await startBridge();
    const toBridge = ['--mcp-url', mcpUrl, ...claude];
    const toLocal = ['--endpoint', await startApi(), ...claude];
    // The record stays, and the entry has a name that the user gave it.
    await install([...toBridge, '--claude-code-mode', 'settings']);
    const recorded = JSON.stringify({ mcpServers: { mine: { type: 'http', url: mcpUrl } } });
    const stdio = { command: 'npx', args: ['-y', '@verygoodplugins/mcp-automem'] };
    const local = JSON.stringify({ mcpServers: { mine: stdio } });
    fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nexit 127\n', { mode: 0o755 });
    const settings = read('.claude', 'settings.json');
    for (const [config, args] of [
      [recorded, toLocal],
      [local, toLocal],
      [local, toBridge],
    ] as const) {
      fs.writeFileSync(at('.claude.json'), config);
      for (const flags of [['--dry-run'], []]) {
        const run = await install([...args, ...flags], { AUTOMEM_API_KEY: REST_KEY });
        const text = run.output.replace(/[│\s]+/g, ' ');
        expect(run.code).toBe(flags.length > 0 ? 0 : 1);
        expect(text).toMatch(/already has one, "mine".*Remove that entry, then re-run/);
        expect(text).toContain('Claude Code stays as it is');
        expect(text).not.toMatch(/\/plugin|by hand/);
        expect(read('.claude.json')).toBe(config);
        expect(read('.claude', 'settings.json')).toBe(settings);
      }
    }
  },
  TIMEOUT
);

it(
  'claude-code does not ask for a server or the plugin while the local plugin is on',
  async () => {
    const REF = 'automem@verygoodplugins-mcp-automem';
    fs.mkdirSync(at('.claude'));
    for (const on of [true, false]) {
      const settings = JSON.stringify({ enabledPlugins: { [REF]: on } });
      fs.writeFileSync(at('.claude', 'settings.json'), settings);
      const { code, output } = await automem(['claude-code']);
      expect(code).toBe(0);
      expect(output.includes('Add MCP server to ~/.claude.json')).toBe(!on);
      expect(output.includes('/plugin install')).toBe(!on);
      expect(output).toContain(`${on ? 1 : 2}. Restart Claude Code`);
    }
  },
  TIMEOUT
);

it.each([
  ['.codex/config.toml', ['uninstall', 'codex']],
  ['.grok/config.toml', ['uninstall', 'grok']],
  ['.hermes/config.yaml', ['uninstall', 'hermes']],
  ['.cursor/mcp.json', ['uninstall', 'cursor']],
  ['.cursor/mcp.json', ['migrate', '--from', 'manual', '--to', 'cursor']],
  ['.claude/settings.json', ['migrate', '--from', 'manual', '--to', 'claude-code']],
])(
  'stops at %s that it cannot read without a stack trace: %j',
  async (file, args) => {
    const text = '{ "a": [ "fake-key-of-the-user" ';
    seed({ [file]: text });
    const { code, output } = await automem([...args, '--yes', '--quiet']);
    expect(code).toBe(1);
    expect(output).toMatch(/^[^\n]+\n$/);
    expect(output).toContain(path.basename(file));
    expect(output).not.toContain('fake-key');
    expect(read(file)).toBe(text);
  },
  TIMEOUT
);

it(
  'uninstalls the remote plugin beside a config file that it cannot read, and says so',
  async () => {
    withFakeClaude();
    await install(['--mcp-url', await startBridge(), '--clients', 'claude-code']);
    fs.writeFileSync(at('.claude.json'), '{ "mcpServers": ');
    const { code, output } = await automem(['uninstall', 'claude-code', '--yes', '--quiet']);
    expect(code).toBe(0);
    expect(output).toMatch(/^Warning: could not read .*\.claude\.json, so AutoMem cannot tell/);
    expect(output).not.toMatch(/\n {4}at /);
  },
  TIMEOUT
);

it.each([
  ['the local plugin', 'local', 'plugin'],
  ['the local settings mode', 'local', 'settings'],
  ['the settings mode for the bridge', 'bridge', 'settings'],
])(
  'takes the rules of the remote plugin away with it, for %s',
  async (_name, to, mode) => {
    const claude = ['--clients', 'claude-code', '--claude-code-mode'];
    const mcpUrl = ['--mcp-url', await startBridge(), ...claude];
    const target = to === 'local' ? ['--endpoint', await startApi(), ...claude] : mcpUrl;
    const ofRemote = () => allowRules().filter((rule) => rule.includes('automem-remote'));
    const uninstallFails = `if [ "$2" = uninstall ]; then exit 1; fi\n`;
    for (const fails of [true, false]) {
      withFakeClaude();
      expect(await install([...mcpUrl, 'plugin'])).toMatchObject({ code: 0 });
      expect(ofRemote()).toHaveLength(5);
      const settings = JSON.parse(read('.claude', 'settings.json'));
      settings.permissions.allow.push('Bash(git status)');
      fs.writeFileSync(at('.claude', 'settings.json'), JSON.stringify(settings));
      const script = fs.readFileSync(path.join(bin, 'claude'), 'utf8');
      if (fails) {
        const failing = script.replace(/^#!.*$/m, (first) => `${first}\n${uninstallFails}`);
        fs.writeFileSync(path.join(bin, 'claude'), failing);
      }
      const run = await install([...target, mode], { AUTOMEM_API_KEY: REST_KEY });
      expect(run.code).toBe(fails ? 1 : 0);
      expect(ofRemote()).toHaveLength(fails ? 5 : 0);
      expect(allowRules()).toContain('Bash(git status)');
    }
  },
  TIMEOUT
);

const DELETE_RULE = 'mcp__memory__delete_memory';
const allowRules = (): string[] =>
  JSON.parse(read('.claude', 'settings.json')).permissions?.allow ?? [];

it.each<[string, (config: { mcpServers: Record<string, { url: string }> }) => void]>([
  ['the user wrote', () => {}],
  ['has a damaged record', () => fs.writeFileSync(at('.claude', 'automem', 'mcp-entry.json'), '{')],
  [
    'the user changed',
    ({ mcpServers }) => {
      mcpServers.memory.url = 'https://mine.example/mcp';
    },
  ],
])(
  'does not approve deletion beside a remote Claude Code server that %s',
  async (kind, change) => {
    withFakeClaude();
    const settings = ['--clients', 'claude-code', '--claude-code-mode', 'settings'];
    if (kind === 'the user wrote') {
      const memory = { type: 'http', url: 'https://mine.example/mcp' };
      fs.writeFileSync(at('.claude.json'), JSON.stringify({ mcpServers: { memory } }));
    } else {
      await install(['--mcp-url', await startBridge(), ...settings]);
      const config = JSON.parse(read('.claude.json'));
      change(config);
      fs.writeFileSync(at('.claude.json'), JSON.stringify(config));
    }
    const { mcpServers } = JSON.parse(read('.claude.json'));
    const named = 'It may be a second AutoMem server.';

    const plain = await automem(['claude-code']);
    expect(plain.code).toBe(0);
    expect(plain.output.split(named)).toHaveLength(2);
    expect(plain.output).toContain('1. Restart Claude Code');
    expect(plain.output).not.toMatch(/Add MCP server|\/plugin install|add AutoMem/);
    expect(allowRules()).toContain('mcp__memory__recall_memory');
    expect(allowRules()).not.toContain(DELETE_RULE);

    const local = ['--endpoint', await startApi(), '--clients', 'claude-code'];
    for (const mode of ['settings', 'plugin']) {
      const run = await install([...local, '--claude-code-mode', mode], {
        AUTOMEM_API_KEY: REST_KEY,
      });
      expect(run.output.replace(/[│\s]+/g, ' ')).toContain('second AutoMem server');
      expect(run.output).not.toContain('settings mode does not add');
      expect(JSON.parse(read('.claude.json')).mcpServers).toEqual(mcpServers);
      expect(allowRules()).not.toContain(DELETE_RULE);
    }

    // An approval that the user has stays.
    const config = JSON.parse(read('.claude', 'settings.json'));
    config.permissions.allow.push(DELETE_RULE);
    fs.writeFileSync(at('.claude', 'settings.json'), JSON.stringify(config));
    await automem(['claude-code', '--quiet']);
    expect(allowRules()).toContain(DELETE_RULE);
  },
  TIMEOUT
);

it(
  'does not approve deletion while a project has a remote server named memory',
  async () => {
    const mcpServers = { memory: { type: 'http', url: 'https://mine.example/mcp' } };
    const projects = { '/work/app': { mcpServers } };
    fs.writeFileSync(at('.claude.json'), JSON.stringify({ projects }));
    const { code, output } = await automem(['claude-code']);
    expect(code).toBe(0);
    expect(output).toContain('because the project /work/app has a remote MCP server');
    expect(allowRules()).not.toContain(DELETE_RULE);
  },
  TIMEOUT
);

it(
  'does not add the Claude Code plugin beside an AutoMem server in the user settings',
  async () => {
    withFakeClaude();
    const memory = { command: 'npx', args: ['-y', '@verygoodplugins/mcp-automem'] };
    fs.writeFileSync(at('.claude.json'), JSON.stringify({ mcpServers: { brain: memory } }));
    fs.mkdirSync(at('.claude'));
    const flags = ['--endpoint', await startApi(), '--clients', 'claude-code'];
    const { code, output } = await install(flags, { AUTOMEM_API_KEY: REST_KEY });
    expect(code).toBe(1);
    expect(output.replace(/[│\s]+/g, ' ')).toMatch(/already has one, "brain".*Remove that entry/);
    expect(output).not.toContain('/plugin install');
    expect(fs.existsSync(at('.claude', 'settings.json'))).toBe(false);
    expect(fs.existsSync(at('.e2e-claude-calls.log'))).toBe(false);
  },
  TIMEOUT
);

it(
  'fails an uninstall that Claude Code did not do, also with --quiet',
  async () => {
    withFakeClaude();
    const flags = ['--mcp-url', await startBridge(), '--auth', 'header'];
    const settings = ['--clients', 'claude-code', '--claude-code-mode', 'settings'];
    await install([...flags, ...settings], { AUTOMEM_MCP_TOKEN: BRIDGE_TOKEN });
    expect(liveFilesContaining(root, BRIDGE_TOKEN)).toHaveLength(1);

    const uninstall = ['uninstall', 'claude-code', '--yes', '--quiet'];
    fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nexit 127\n', { mode: 0o755 });
    const failed = await automem(uninstall);
    expect(failed.code).toBe(1);
    expect(failed.output).toContain('claude mcp remove memory --scope user');
    expect(liveFilesContaining(root, BRIDGE_TOKEN)).toEqual([]);

    withFakeClaude();
    const { code, output } = await automem(uninstall);
    expect({ code, output }).toEqual({ code: 0, output: '' });
    expect(JSON.parse(read('.claude.json')).mcpServers).toEqual({});
    expect(fs.existsSync(at('.claude', 'automem'))).toBe(false);
  },
  TIMEOUT
);

it(
  'sets up the plugins for the user whatever the current project switches on or off',
  async () => {
    withFakeClaude();
    const [LOCAL, REMOTE] = ['automem', 'automem-remote'].map(
      (name) => `${name}@verygoodplugins-mcp-automem`
    );
    const project = at('project');
    const settings = path.join(project, '.claude', 'settings.local.json');
    fs.mkdirSync(path.dirname(settings), { recursive: true });
    const set = (enabledPlugins: Record<string, boolean>) =>
      fs.writeFileSync(settings, JSON.stringify({ enabledPlugins }));
    const enabledPlugins = () => {
      const state = JSON.parse(read('.e2e-claude-state.json'));
      return ['plugin', 'remotePlugin'].filter((name) => state[name] && !state[name].disabled);
    };
    const claude = ['--clients', 'claude-code'];
    const remote = [...claude, '--mcp-url', await startBridge()];
    const local = [...claude, '--endpoint', await startApi()];
    const run = async (args: string[]) => {
      const { code, output } = await install(args, { AUTOMEM_API_KEY: REST_KEY }, project);
      return { code, output: output.replace(/[│\s]+/g, ' ') };
    };

    await run(local);
    for (const on of [false, true]) {
      set({ [LOCAL]: on });
      const { code, output } = await run([...remote, '--transport', 'remote']);
      expect(enabledPlugins()).toEqual(['remotePlugin']);
      expect(code).toBe(on ? 1 : 0);
      expect(output.includes(`switches ${LOCAL} on for this project`)).toBe(on);
    }
    set({ [REMOTE]: false });
    expect(await run([...local, '--transport', 'stdio'])).toMatchObject({ code: 0 });
    expect(enabledPlugins()).toEqual(['plugin']);
    expect(JSON.parse(fs.readFileSync(settings, 'utf8'))).toEqual({
      enabledPlugins: { [REMOTE]: false },
    });
  },
  TIMEOUT
);

it(
  'prints the plugin commands when there is no claude command, without the token',
  async () => {
    const run = await install(
      ['--mcp-url', await startBridge(), '--auth', 'header', '--clients', 'claude-code'],
      { AUTOMEM_MCP_TOKEN: BRIDGE_TOKEN }
    );
    expect(run.output).toContain('/plugin install automem-remote@verygoodplugins-mcp-automem');
    expect(run.output).not.toContain(BRIDGE_TOKEN);
  },
  TIMEOUT
);

it.each([
  ['with the token', { AUTOMEM_MCP_TOKEN: BRIDGE_TOKEN }],
  ['without the token, which it does not need', {}],
])(
  'shows each connection in a dry run %s, and sends no credential',
  async (_name, env) => {
    const mcpUrl = await startBridge();
    const before = snapshot(root);
    const flags = ['--mcp-url', mcpUrl, '--auth', 'header', '--clients', 'grok,cursor'];
    const run = await install([...flags, '--dry-run'], env);
    expect(run).toMatchObject({ code: 0 });
    expect(run.output).toContain(`connection: MCP bridge at ${mcpUrl}, with your token`);
    expect(run.output).not.toContain('Write AutoMem environment');
    expect(sentToBridge()).not.toMatch(/fake-bridge-token|x-api-key|authorization/i);
    expect(snapshot(root)).toEqual(before);
  },
  TIMEOUT
);

it(
  'decides after the server is up when a local bridge does not answer yet',
  async () => {
    const mcpUrl = await startBridge();
    await bridge?.close();
    bridge = undefined;
    const run = await install([
      ...['--target', 'local', '--mcp-url', mcpUrl, '--clients', 'grok,openclaw', '--dry-run'],
    ]);
    expect(run).toMatchObject({ code: 0 });
    expect(run.output).toContain('connection: chosen after the deployment is checked');
    expect(run.output).toContain('connection: local MCP server');
  },
  TIMEOUT
);

it(
  'says in the plan which connection it replaces',
  async () => {
    withFakeClaude();
    const clients = ['--clients', 'codex,claude-code,cursor,grok,hermes'];
    const local = ['--endpoint', await startApi(), ...clients];
    const remote = ['--mcp-url', await startBridge(), ...clients];
    const env = { AUTOMEM_API_KEY: REST_KEY };
    const count = async (args: string[], text: string) =>
      (await install(args, env)).output.split(`; replaces the current ${text}`).length - 1;
    expect((await install(local, env)).output).not.toContain('replaces the current');
    expect(await count([...remote, '--dry-run'], 'local connection')).toBe(5);
    expect(await count(remote, 'local connection')).toBe(5);
    expect(await count(remote, 'local connection')).toBe(0);
    expect(await count(local, 'MCP bridge connection')).toBe(5);
  },
  TIMEOUT
);
const seed = (files: Record<string, string>) => {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(at(file)), { recursive: true });
    fs.writeFileSync(at(file), text);
  }
};

it.each<[string, string[], string]>([
  [
    'a local server and no address',
    ['--target', 'local', '--auth', 'oauth'],
    'Pass it with --mcp-url',
  ],
  [
    'the token of a server that is not deployed yet',
    ['--target', 'cloud', '--cloud-provider', 'railway', '--auth', 'header'],
    'Deploy first',
  ],
  [
    'a deployment that no tool would use',
    ['--target', 'cloud', '--cloud-provider', 'railway', '--mcp-url', 'https://bridge.example'],
    '--target existing',
  ],
  [
    'no tool that can use a bridge',
    ['--target', 'local', '--mcp-url', 'https://bridge.example', '--clients', 'openclaw'],
    'leave out --transport, --auth and --mcp-url',
  ],
  [
    'no tool at all',
    ['--target', 'local', '--mcp-url', 'https://bridge.example', '--no-agent-install'],
    'Leave out --no-agent-install',
  ],
])(
  'stops before it sets up anything with %s, in a preview too',
  async (_name, flags, advice) => {
    const calls = at('calls.log');
    for (const name of ['git', 'docker', 'railway']) {
      const script = `#!/bin/sh\necho "${name} $*" >> "${calls}"\nexit 0\n`;
      fs.writeFileSync(path.join(bin, name), script, { mode: 0o755 });
    }
    const before = snapshot(root);
    const env = { AUTOMEM_MCP_TOKEN: BRIDGE_TOKEN };
    for (const preview of [[], ['--dry-run']]) {
      const run = await install(['--clients', 'grok', ...flags, ...preview], env);
      expect(run.code).toBe(1);
      expect(run.output).toContain(advice);
    }
    // Looking for the tools is allowed.
    const done = fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8') : '';
    expect(done).not.toMatch(/clone|compose|init|up/);
    fs.rmSync(calls, { force: true });
    expect(snapshot(root)).toEqual(before);
  },
  TIMEOUT
);

it(
  'checks a bridge that answers before it starts a local server',
  async () => {
    const mcpUrl = await startBridge({ auth: 'open' });
    const flags = ['--target', 'local', '--mcp-url', mcpUrl, '--clients', 'grok', '--dry-run'];
    const run = await install(flags);
    expect(run.code).toBe(1);
    expect(run.output).toContain('serves memories to anyone');
  },
  TIMEOUT
);

it(
  'connects to an existing cloud server without deploying another one',
  async () => {
    const run = await install([
      ...['--target', 'cloud', '--endpoint', 'https://api.example', '--clients', 'grok'],
      ...['--mcp-url', await startBridge()],
    ]);
    expect(run).toMatchObject({ code: 0 });
    expect(run.output).not.toMatch(/Setting up AutoMem on|Deploy AutoMem/);
  },
  TIMEOUT
);
