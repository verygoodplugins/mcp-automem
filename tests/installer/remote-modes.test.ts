import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { CLIENT_LABELS } from '../../src/cli/clients.js';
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

const pty = await import('node-pty').catch(() => undefined);

/** Run it in a terminal without --yes, and answer each question when it is on the screen. */
async function answerInstall(args: string[], answers: Array<[question: string, answer: string]>) {
  // npm can leave out the executable bit of this helper, and no process starts then.
  const prebuilt = `node_modules/node-pty/prebuilds/${process.platform}-${process.arch}`;
  const helper = path.join(REPO_ROOT, prebuilt, 'spawn-helper');
  if (fs.existsSync(helper)) fs.chmodSync(helper, 0o755);

  const PATH = [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter);
  const env = { PATH, HOME: root, NO_COLOR: '1', TERM: 'xterm', CI: '1', AUTOMEM_NO_ANIM: '1' };
  const terminal = pty!.spawn(process.execPath, [...CLI, 'install', '--no-welcome', ...args], {
    cwd: root,
    env,
    cols: 200,
    rows: 50,
  });
  const left = [...answers];
  let output = '';
  let unread = '';
  terminal.onData((data) => {
    output += data;
    unread += data;
    if (left.length === 0 || !unread.includes(left[0][0])) return;
    const [, answer] = left.shift()!;
    unread = '';
    // The prompt draws its question just before it reads the keyboard.
    setTimeout(() => terminal.write(answer), 200);
    setTimeout(() => terminal.write('\r'), 400);
  });
  const code = await new Promise<number>((resolve) => {
    const limit = setTimeout(() => terminal.kill(), 45_000);
    terminal.onExit(({ exitCode }) => {
      clearTimeout(limit);
      resolve(exitCode);
    });
  });
  return { code, output, unanswered: left.map(([question]) => question) };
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
/** `connector` is set in the launcher, because the installer hands on few variables. */
const withFakeClaude = (connector = '') =>
  fs.writeFileSync(
    path.join(bin, 'claude'),
    `#!/bin/sh\nexport FAKE_CLAUDE_CONNECTOR="${connector}"\nexec "${process.execPath}" "${path.join(REPO_ROOT, 'tests/e2e/fake-claude.mjs')}" "$@"\n`,
    { mode: 0o755 }
  );

/** Run a printed command through a shell as a user would, who then answers yes. */
const paste = (command: string, env: NodeJS.ProcessEnv, cwd: string) => {
  const words = [process.execPath, ...CLI].map((word) => `"${word}"`).join(' ');
  fs.writeFileSync(
    path.join(bin, 'npx'),
    `#!/bin/sh\n[ "$1" = @verygoodplugins/mcp-automem@latest ] || exit 1\nshift\nexec ${words} "$@" --yes\n`,
    { mode: 0o755 }
  );
  const PATH = [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter);
  return new Promise<{ code: number; output: string }>((resolve) => {
    execFile(
      '/bin/sh',
      ['-c', command],
      { cwd, env: { PATH, HOME: root, NO_COLOR: '1', TERM: 'dumb', ...env } },
      (error, stdout, stderr) =>
        resolve({ code: error ? Number(error.code) : 0, output: stdout + stderr })
    );
  });
};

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
    // A running Hermes takes up the sign-in when it restarts, so that comes after it.
    const signIn = run.output.indexOf('hermes mcp login automem');
    expect(signIn).toBeGreaterThan(-1);
    expect(run.output.indexOf('Restart Hermes')).toBeGreaterThan(signIn);
    // Only what is left to do, and the guide of each tool.
    expect(run.output).not.toMatch(
      /0\.17|No \.env was|How it all connects|FalkorDB|connectors\?modal|\.bak copy\.|INSTALLATION\.md/
    );
    expect(run.output).toContain('https://automem.ai/docs/platforms/grok/');
    expect(run.output).toContain('https://automem.ai/docs/platforms/hermes/');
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

/** The fake bridge under a public address, which claude.ai could reach. */
const publicBridge = async () => {
  const { origin } = new URL(await startBridge());
  const hook = path.join(bin, 'public-bridge.mjs');
  fs.writeFileSync(
    hook,
    `const real = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = String(input?.url ?? input);
  if (!url.startsWith('https://bridge.example')) return real(input, init);
  const answer = await real(url.replace('https://bridge.example', '${origin}'), init);
  const swap = (text) => text.replaceAll('${origin}', 'https://bridge.example');
  const headers = [...answer.headers].map(([name, value]) => [name, swap(value)]);
  return new Response(swap(await answer.text()), { status: answer.status, headers });
};
`
  );
  const env = { NODE_OPTIONS: `--import=${pathToFileURL(hook).href}` };
  return { mcpUrl: 'https://bridge.example/mcp', env };
};
const CONNECTOR_LINK =
  'https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=AutoMem&connectorUrl=https%3A%2F%2Fbridge.example%2Fmcp';

it.each(['plugin', 'settings'])(
  'offers the Claude apps a connector link after an OAuth install of Claude Code (%s)',
  async (mode) => {
    withFakeClaude();
    const { mcpUrl, env } = await publicBridge();
    const args = ['--mcp-url', mcpUrl, '--clients', 'claude-code', '--claude-code-mode', mode];
    const run = await install(args, { ...env, AUTOMEM_MCP_TOKEN: BRIDGE_TOKEN });
    expect(run).toMatchObject({ code: 0 });
    expect(run.output.split('\n')).toContain(`  ${CONNECTOR_LINK}`);
    // It is no step: the last one stays the check of Claude Code itself.
    expect(run.output.indexOf('What do you remember about me?')).toBeLessThan(
      run.output.indexOf(CONNECTOR_LINK)
    );
    expect(run.output).not.toContain(BRIDGE_TOKEN);
  },
  TIMEOUT
);

it(
  'offers the connector link beside the plugin commands when there is no claude command',
  async () => {
    const { mcpUrl, env } = await publicBridge();
    const run = await install(['--mcp-url', mcpUrl, '--clients', 'claude-code'], env);
    expect(run).toMatchObject({ code: 0 });
    expect(run.output).toContain('/plugin install automem-remote@');
    expect(run.output.split('\n')).toContain(`  ${CONNECTOR_LINK}`);
  },
  TIMEOUT
);

it.each(['plugin', 'settings'])(
  'offers no connector link when the claude.ai account has this bridge already (%s)',
  async (mode) => {
    const { mcpUrl, env } = await publicBridge();
    withFakeClaude(mcpUrl);
    const args = ['--mcp-url', mcpUrl, '--clients', 'claude-code', '--claude-code-mode', mode];
    const run = await install(args, env);
    expect(run).toMatchObject({ code: 0 });
    expect(run.output).toContain('Your claude.ai account has a connector for this MCP bridge too');
    expect(run.output).not.toContain('claude.ai/customize');
  },
  TIMEOUT
);

it(
  'still finds the claude.ai connector when the plugin is there from an earlier run',
  async () => {
    withFakeClaude();
    const { mcpUrl, env } = await publicBridge();
    const args = ['--mcp-url', mcpUrl, '--clients', 'claude-code'];
    expect((await install(args, env)).output).toContain(CONNECTOR_LINK);
    withFakeClaude(mcpUrl);
    const again = await install(args, env);
    expect(again).toMatchObject({ code: 0 });
    expect(again.output).not.toContain('claude.ai/customize');
  },
  TIMEOUT
);

it(
  'offers no connector link while Claude Code still needs a manual step',
  async () => {
    withFakeClaude();
    const { mcpUrl, env } = await publicBridge();
    const mcpServers = { other: { type: 'http', url: mcpUrl } };
    fs.writeFileSync(at('.claude.json'), JSON.stringify({ mcpServers }));
    const run = await install(['--mcp-url', mcpUrl, '--clients', 'claude-code'], env);
    expect(run).toMatchObject({ code: 1 });
    expect(run.output).toContain('Refusing to add a second AutoMem server');
    expect(run.output).not.toContain('claude.ai/customize');
  },
  TIMEOUT
);

it(
  'offers no connector link for another tool or for header mode',
  async () => {
    withFakeClaude();
    const { mcpUrl, env } = await publicBridge();
    const grok = await install(['--mcp-url', mcpUrl, '--clients', 'grok'], env);
    expect(grok).toMatchObject({ code: 0 });
    expect(grok.output).toContain('/mcps');
    const header = await install(
      ['--mcp-url', mcpUrl, '--auth', 'header', '--clients', 'claude-code'],
      { ...env, AUTOMEM_MCP_TOKEN: BRIDGE_TOKEN }
    );
    expect(header).toMatchObject({ code: 0 });
    for (const { output } of [grok, header]) expect(output).not.toContain('claude.ai/customize');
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
    expect(right.output).toContain('This MCP bridge is older than this installer');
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

it.skipIf(!pty).each<[string, string[], boolean]>([
  ['Grok Build', ['--clients', 'grok'], false],
  ['the Hermes provider', ['--clients', 'grok,hermes', '--hermes-mode', 'provider'], true],
  ['OpenClaw', ['--clients', 'grok,openclaw'], true],
])(
  'in a terminal, asks for the API only when a tool needs it: %s',
  async (_name, clients, needsApi) => {
    const mcpUrl = await startBridge();
    const endpoint = await startApi();
    const run = await answerInstall(
      ['--target', 'existing', '--mcp-url', mcpUrl, ...clients],
      [
        ...(needsApi
          ? ([
              ['AutoMem API URL', endpoint],
              ['AutoMem API key', REST_KEY],
            ] as Array<[string, string]>)
          : []),
        ['Apply this AutoMem install plan?', 'y'],
      ]
    );
    expect(run.unanswered, run.output).toEqual([]);
    expect(run.output).not.toContain('An AutoMem endpoint is required');
    expect(run.output).not.toContain(REST_KEY);
    // The connection of each tool is settled first.
    const [beforeApi, ...asked] = run.output.split('AutoMem API URL');
    expect(asked.length > 0).toBe(needsApi);
    expect(beforeApi).toContain('Checking the MCP bridge');

    expect(read('.grok', 'config.toml')).toContain(`url = "${mcpUrl}"`);
    expect(sentToBridge()).not.toContain(REST_KEY);
    if (needsApi) {
      expect(JSON.stringify(api?.requests)).toContain(REST_KEY);
      expect(liveFilesContaining(root, REST_KEY)).not.toEqual([]);
    } else {
      expect(run.code).toBe(0);
      expect(api?.requests).toEqual([]);
    }
    if (clients.includes('provider')) {
      expect(run.code).toBe(0);
      expect(read('.hermes', '.env')).toContain(`AUTOMEM_API_URL=${endpoint}`);
    }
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
    expect(said).toContain('add the local MCP server to ~/.claude.json');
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
      /claude mcp remove memory --scope user.*add the local MCP server to/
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

it.each(['plugin', 'settings'])(
  'names a server of a project for the bridge that it leaves (%s)',
  async (mode) => {
    withFakeClaude();
    const project = at('project');
    fs.mkdirSync(project);
    const claude = ['--clients', 'claude-code', '--claude-code-mode'];
    const mcpUrl = await startBridge();
    const toBridge = ['--mcp-url', mcpUrl, ...claude, mode];
    // As `claude mcp add` files it without a scope, with a token that the user put in.
    const headers = { 'X-API-Key': 'fake-user-token' };
    const mine = { type: 'http', url: mcpUrl, headers };
    const other = { type: 'http', url: 'https://other.example/mcp' };
    const projects = {
      [project]: { mcpServers: { mine, other } },
      [at('gone')]: { mcpServers: { mine } },
    };
    const connect = async () => {
      expect(await install(toBridge)).toMatchObject({ code: 0 });
      const config = fs.existsSync(at('.claude.json')) ? JSON.parse(read('.claude.json')) : {};
      fs.writeFileSync(at('.claude.json'), JSON.stringify({ ...config, projects }));
    };
    const step = `the project ${project} has an AutoMem server of its own, "mine", so every memory tool can appear twice there. In that folder, run claude mcp remove mine --scope local`;
    const steps = (output: string) => output.replace(/[│\s]+/g, ' ').split(step).length - 1;

    const local = ['--endpoint', await startApi(), ...claude];
    for (const [to, cwd] of [
      ['plugin', root],
      ['settings', project],
    ]) {
      await connect();
      const run = await install([...local, to], { AUTOMEM_API_KEY: REST_KEY }, cwd);
      expect(run.code).toBe(1);
      expect(steps(run.output)).toBe(1);
      expect(run.output).not.toMatch(/fake-user-token|"other"|gone/);
    }

    await connect();
    const uninstall = ['uninstall', 'claude-code', '--yes'];
    const before = snapshot(root);
    const preview = await automem([...uninstall, '--dry-run', '--quiet']);
    expect(preview.output).toContain(
      `"mine" would be left in ${at('.claude.json')} for the project`
    );
    const calls = at('.e2e-claude-calls.log');
    expect(snapshot(root)).toEqual({ ...before, [calls]: snapshot(root)[calls] });
    const { code, output } = await automem(uninstall);
    expect(code).toBe(0);
    expect(output).toMatch(
      new RegExp(
        `Warning: .*"mine" was left in .* for the project ${project}\\. .* may (still )?hold a working token`
      )
    );
    expect(output).toContain('An MCP server was left in place');
    expect(output).not.toMatch(/Uninstall complete|configuration removed|fake-user-token|"other"/);
    expect(JSON.parse(read('.claude.json')).projects).toEqual(projects);
    // With the bridge gone there is nothing to compare with.
    expect(await automem([...uninstall, '--quiet'])).toEqual({ code: 0, output: '' });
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
        expect(text).toContain('Claude Code stays as it is: AutoMem would load twice');
        expect(text).not.toMatch(/\/plugin|by hand/);
        expect(read('.claude.json')).toBe(config);
        expect(read('.claude', 'settings.json')).toBe(settings);
      }
    }
  },
  TIMEOUT
);

it(
  'claude-code says when it takes the approval of deletion away, and leaves it beside another server',
  async () => {
    withFakeClaude();
    const claude = ['--clients', 'claude-code', '--claude-code-mode', 'settings'];
    await install(['--mcp-url', await startBridge(), ...claude]);
    const approve = () => {
      const settings = JSON.parse(read('.claude', 'settings.json'));
      settings.permissions.allow.push(DELETE_RULE);
      fs.writeFileSync(at('.claude', 'settings.json'), JSON.stringify(settings));
    };
    const line = (word: string) =>
      `${word} the approval of the tool that deletes memories (${DELETE_RULE}) from ${at('.claude', 'settings.json')}, because`;
    const quiet = ['claude-code', '--quiet'];
    approve();
    expect((await automem([...quiet, '--dry-run'])).output).toContain(line('Would remove'));
    expect(allowRules()).toContain(DELETE_RULE);
    expect((await automem(quiet)).output).toContain(line('Removed'));
    expect(allowRules()).not.toContain(DELETE_RULE);
    // Only when there was one.
    expect((await automem(quiet)).output).not.toContain('the approval of the tool');

    const uninstalled = await automem(['uninstall', 'claude-code', '--yes']);
    expect(uninstalled.code).toBe(0);
    await automem(quiet);
    const memory = { type: 'http', url: 'https://mine.example/mcp' };
    fs.writeFileSync(at('.claude.json'), JSON.stringify({ mcpServers: { memory } }));
    expect((await automem(quiet)).output).not.toContain('the approval of the tool');
    expect(allowRules()).toContain(DELETE_RULE);
  },
  TIMEOUT
);

it.skipIf(process.getuid?.() === 0).each<[string, string[], string[], () => void]>([
  [
    'a damaged settings.json',
    ['.claude', 'settings.json'],
    ['claude-code'],
    () => fs.writeFileSync(at('.claude', 'settings.json'), '{ "env": "fake-key-of-the-user" '),
  ],
  [
    'a read-only settings.json',
    ['.claude', 'settings.json'],
    ['claude-code'],
    () => fs.chmodSync(at('.claude', 'settings.json'), 0o444),
  ],
  [
    'a damaged Claude Desktop config',
    ['claude_desktop_config.json'],
    ['claude-code', '--clean-all'],
    () => {
      const folders =
        process.platform === 'darwin'
          ? ['Library', 'Application Support', 'Claude']
          : ['.config', 'Claude'];
      fs.mkdirSync(at(...folders), { recursive: true });
      const config = '{ "mcpServers": "fake-key-of-the-user" ';
      fs.writeFileSync(at(...folders, 'claude_desktop_config.json'), config);
    },
  ],
])(
  'uninstall does not call itself complete with %s',
  async (_name, file, args, spoil) => {
    const uninstall = ['uninstall', ...args, '--yes'];
    for (const flags of [['--quiet'], []]) {
      await automem(['claude-code']);
      spoil();
      const { code, output } = await automem([...uninstall, ...flags]);
      expect(code).toBe(1);
      expect(output).toMatch(new RegExp(`Failed to update .*${file.join('/')}`));
      expect(output.includes('not everything could be removed')).toBe(flags.length === 0);
      expect(output).not.toMatch(/Uninstall complete|fake-key/);
    }
    // The scripts stay while settings.json may still name them.
    const hook = at('.claude', 'hooks', 'automem-session-start.sh');
    expect(fs.existsSync(hook)).toBe(!args.includes('--clean-all'));
  },
  TIMEOUT
);

it.each([true, false])(
  'plugin mode names a remote server "memory" that stays (claude on PATH: %s)',
  async (found) => {
    if (found) withFakeClaude();
    const args = ['--clients', 'claude-code', '--endpoint', await startApi()];
    const memory = { type: 'http', url: 'https://mine.example/mcp' };
    const config = JSON.stringify({ mcpServers: { memory } });
    fs.writeFileSync(at('.claude.json'), config);
    const { code, output } = await install(args, { AUTOMEM_API_KEY: REST_KEY });
    expect(code).toBe(0);
    expect(output.replace(/[│\s]+/g, ' ')).toMatch(
      /Claude Code: left the remote MCP server "memory" in \S+\.claude\.json/
    );
    expect(output.includes('/plugin install')).toBe(!found);
    expect(read('.claude.json')).toBe(config);
  },
  TIMEOUT
);

it(
  'plans no Claude Code plugin where the run refuses it',
  async () => {
    withFakeClaude();
    const claude = ['--clients', 'claude-code'];
    const mcpUrl = await startBridge();
    const toBridge = ['--mcp-url', mcpUrl, ...claude];
    const toLocal = ['--endpoint', await startApi(), ...claude];
    await install(toBridge);
    // Where Claude Code keeps the address of the plugin's bridge.
    const settings = JSON.parse(read('.claude', 'settings.json'));
    settings.pluginConfigs = {
      'automem-remote@verygoodplugins-mcp-automem': { options: { mcp_url: mcpUrl } },
    };
    fs.writeFileSync(at('.claude', 'settings.json'), JSON.stringify(settings));
    const stdio = { command: 'npx', args: ['-y', '@verygoodplugins/mcp-automem'] };
    const mine = (server: unknown) => JSON.stringify({ mcpServers: { mine: server } });
    const twice = 'Claude Code stays as it is: AutoMem would load twice';
    for (const [config, args, reason] of [
      [mine({ type: 'http', url: mcpUrl }), toLocal, 'already has one, "mine"'],
      [mine(stdio), toLocal, 'already has one, "mine"'],
      [mine(stdio), toBridge, 'already has one, "mine"'],
      ['{"mcpServers": {', toLocal, 'Could not read'],
    ] as const) {
      fs.writeFileSync(at('.claude.json'), config);
      const env = { AUTOMEM_API_KEY: REST_KEY };
      const plan = await install([...args, '--dry-run'], env);
      const text = plan.output.replace(/[│\s]+/g, ' ');
      expect(plan.code).toBe(0);
      expect(text).toContain('Claude Code stays as it is');
      expect(text.includes(twice)).toBe(reason !== 'Could not read');
      expect(text).toContain(reason);
      expect(text).not.toMatch(/Install the Claude Code plugin|replaces|connection: /);
      const run = await install([...args], env);
      expect(run.code).toBe(1);
      expect(run.output.replace(/[│\s]+/g, ' ')).toContain(reason);
      expect(read('.claude.json')).toBe(config);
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
      // The plugin has the same hooks, so beside these they would run twice.
      expect(output).not.toContain('/plugin install');
      expect(output).toContain(`${on ? 1 : 2}. Restart Claude Code`);
    }
  },
  TIMEOUT
);

it.each([
  ['codex'],
  ['grok'],
  ['hermes'],
  ['copilot'],
  ['claude-code'],
  ['cursor'],
  ['openclaw', '--mode', 'mcp', '--workspace', '.'],
])(
  'a preview of the %s command never says that the tool is set up',
  async (...command) => {
    const env = { AUTOMEM_API_URL: 'http://127.0.0.1:9', AUTOMEM_API_KEY: REST_KEY };
    const { code, output } = await automem([...command, '--yes', '--dry-run'], env);
    expect(code).toBe(0);
    expect(output).toMatch(/dry.run|preview/i);
    expect(output).not.toMatch(/ set up\.|Guide: |✓ |written to|What do you remember/);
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

it(
  'prints a command that finishes OpenClaw from any folder',
  async () => {
    const [here, elsewhere] = [at('here'), at('elsewhere')];
    for (const folder of [here, elsewhere]) fs.mkdirSync(folder);
    const endpoint = await startApi();
    const openclaw = (code: number) =>
      fs.writeFileSync(path.join(bin, 'openclaw'), `#!/bin/sh\nexit ${code}\n`, { mode: 0o755 });
    openclaw(1);
    const env = { AUTOMEM_API_KEY: REST_KEY };
    const run = await install(['--endpoint', endpoint, '--clients', 'openclaw'], env, here);
    expect(run.code).toBe(1);
    const said = run.output.replace(/[│\s]+/g, ' ');
    expect(said).toMatch(
      /Failed to install the OpenClaw plugin.*Then run this with AUTOMEM_API_KEY/
    );
    expect(said).not.toContain(REST_KEY);

    openclaw(0);
    const [command] = /npx \S+ openclaw --mode plugin --scope shared --endpoint \S+/.exec(said)!;
    expect(await paste(command, env, elsewhere)).toMatchObject({ code: 0 });
    const { plugins } = JSON.parse(read('.openclaw', 'openclaw.json'));
    expect(plugins.entries.automem.config).toMatchObject({ endpoint, apiKey: REST_KEY });
  },
  TIMEOUT
);

it(
  'keeps what OpenClaw writes to its config while it installs the plugin',
  async () => {
    const config = { gateway: { port: 1 }, agents: { defaults: { skipBootstrap: false } } };
    seed({ '.openclaw/openclaw.json': JSON.stringify(config) });
    // As OpenClaw 2026.4.21 does it: strict JSON, with its own record of the install.
    fs.writeFileSync(
      path.join(bin, 'openclaw'),
      `#!${process.execPath}
if (!process.argv.includes('--force')) process.exit(); // Not the install.
const fs = require('fs');
const file = process.env.HOME + '/.openclaw/openclaw.json';
const config = JSON.parse(fs.readFileSync(file, 'utf8'));
config.plugins = {
  entries: { automem: { enabled: true } },
  installs: { automem: { source: 'path', version: '1.2.3' } },
};
config.meta = { lastTouchedVersion: '2026.4.21' };
fs.writeFileSync(file, JSON.stringify(config));
`,
      { mode: 0o755 }
    );
    const args = ['openclaw', '--scope', 'shared', '--endpoint', 'https://api.example'];
    expect(await automem(args, { AUTOMEM_API_KEY: REST_KEY })).toMatchObject({ code: 0 });
    const after = JSON.parse(read('.openclaw', 'openclaw.json'));
    expect(after).toMatchObject({ ...config, meta: { lastTouchedVersion: '2026.4.21' } });
    expect(after.plugins.installs).toEqual({ automem: { source: 'path', version: '1.2.3' } });
    expect(after.plugins.entries.automem.config).toMatchObject({ apiKey: REST_KEY });
  },
  TIMEOUT
);

it(
  'says at the end of a guided install that OpenClaw could not be asked about recall',
  async () => {
    fs.writeFileSync(
      path.join(bin, 'openclaw'),
      '#!/bin/sh\ncase "$*" in *inspect*) exit 1 ;; esac\n',
      { mode: 0o755 }
    );
    const args = ['--endpoint', await startApi(), '--clients', 'openclaw'];
    const run = await install(args, { AUTOMEM_API_KEY: REST_KEY });
    expect(run.code, run.output).toBe(0);
    expect(run.output.replace(/[│\s]+/g, ' ')).toContain(
      'Could not check whether OpenClaw allows automatic recall.'
    );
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

it.skipIf(process.getuid?.() === 0).each<[string, () => void, RegExp]>([
  [
    'settings.json is read-only',
    () => fs.chmodSync(at('.claude', 'settings.json'), 0o444),
    /approval of the tool that deletes memories .* could not be removed, .* was not connected/,
  ],
  [
    'settings.json is damaged',
    () => fs.writeFileSync(at('.claude', 'settings.json'), '{ "env": "fake-key-of-the-user" '),
    /Cannot parse existing settings\.json/,
  ],
  [
    'claude does not add the server',
    () => {
      const script = path.join(bin, 'claude');
      const lines = fs.readFileSync(script, 'utf8').split('\n');
      lines.splice(1, 0, '[ "$2$4" = "add-json-" ] || [ "$2" != add-json ] || exit 1');
      fs.writeFileSync(script, lines.join('\n'));
    },
    /The earlier one is back in place/,
  ],
  [
    'the server memory is not AutoMem',
    () => {
      const memory = { type: 'http', url: 'https://mine.example/mcp' };
      fs.writeFileSync(at('.claude.json'), JSON.stringify({ mcpServers: { memory } }));
    },
    /Refusing to overwrite the MCP server "memory"/,
  ],
])(
  'keeps the local Claude Code setup and connects no bridge when %s',
  async (_name, spoil, said) => {
    withFakeClaude();
    const settings = ['--clients', 'claude-code', '--claude-code-mode', 'settings'];
    await install(['--endpoint', await startApi(), ...settings], { AUTOMEM_API_KEY: REST_KEY });
    expect(allowRules()).toContain(DELETE_RULE);
    const memory = { command: 'npx', args: ['-y', '@verygoodplugins/mcp-automem'] };
    fs.writeFileSync(at('.claude.json'), JSON.stringify({ mcpServers: { memory } }));
    spoil();
    const servers = JSON.parse(read('.claude.json'));
    const before = snapshot(at('.claude'));

    const run = await install(['--mcp-url', await startBridge(), ...settings]);
    expect(run.code).toBe(1);
    expect(run.output.replace(/[│\s]+/g, ' ')).toMatch(said);
    expect(run.output).not.toContain('fake-key');
    expect(JSON.parse(read('.claude.json'))).toEqual(servers);
    const after = snapshot(at('.claude'));
    // A run that got as far as the change keeps its backup.
    delete after[at('.claude', 'settings.json.bak')];
    expect(after).toEqual(before);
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
  'does not approve deletion while ~/.claude.json cannot be read, and says so',
  async () => {
    withFakeClaude();
    const settings = ['--clients', 'claude-code', '--claude-code-mode', 'settings'];
    const toLocal = ['--endpoint', await startApi(), ...settings];
    const said =
      /Could not read \S+\.claude\.json, so AutoMem cannot tell .*did not add the approval/;
    const asks = /Add MCP server|\/plugin install|add the local MCP server/;
    const broken = '{"mcpServers": {"fake-key-of-the-user"';
    const bridged = async () => install(['--mcp-url', await startBridge(), ...settings]);
    for (const before of [() => {}, bridged]) {
      await before();
      fs.writeFileSync(at('.claude.json'), broken);
      const { code, output } = await automem(['claude-code']);
      expect(code).toBe(0);
      expect(output).toMatch(said);
      expect(output).not.toMatch(asks);
      expect(output).toContain('1. Restart Claude Code');
      expect(output).not.toContain('fake-key');
      expect(allowRules()).toContain('mcp__memory__recall_memory');
      expect(allowRules()).not.toContain(DELETE_RULE);
      fs.rmSync(at('.claude.json'));
    }
    fs.writeFileSync(at('.claude.json'), broken);
    const guided = (await install(toLocal)).output.replace(/[│\s]+/g, ' ');
    expect(guided).toMatch(said);
    expect(guided).not.toMatch(asks);
    expect(allowRules()).not.toContain(DELETE_RULE);

    // A rule that is there stays.
    fs.rmSync(at('.claude'), { recursive: true });
    const permissions = { allow: [DELETE_RULE] };
    seed({ '.claude/settings.json': JSON.stringify({ permissions }) });
    const quiet = await automem(['claude-code', '--quiet']);
    expect(quiet.output).toMatch(said);
    expect(allowRules()).toContain(DELETE_RULE);
    expect(read('.claude.json')).toBe(broken);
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
    const again = (await install(remote, env)).output;
    expect(again).not.toContain('replaces the current local connection');
    // Claude Code asks for a restart after its plugin commands. Cursor and Codex need none.
    expect(again).toContain('Restart Claude Code and Hermes.');
    expect(await count(local, 'MCP bridge connection')).toBe(5);
  },
  TIMEOUT
);

const cursorServers = () =>
  fs.existsSync(at('.cursor', 'mcp.json'))
    ? JSON.parse(read('.cursor', 'mcp.json')).mcpServers
    : {};
const cursorPlugin = () => at('.cursor', 'plugins', 'local', 'automem');

it.each([
  ['files', 'plugin'],
  ['plugin', 'files'],
])(
  'ends with one Cursor server from local %s to a bridge in %s mode, and back',
  async (before, after) => {
    const env = { AUTOMEM_API_KEY: REST_KEY };
    const mode = (name: string) => ['--clients', 'cursor', '--cursor-mode', name];
    const local = ['--endpoint', await startApi(), ...mode(before)];
    const remote = ['--mcp-url', await startBridge(), ...mode(after)];
    /** The mode of each server that Cursor would load. */
    const servers = () => [
      ...(cursorServers().memory ? ['files'] : []),
      ...(fs.existsSync(cursorPlugin()) ? ['plugin'] : []),
    ];
    expect(await install(local, env)).toMatchObject({ code: 0 });
    expect(servers()).toEqual([before]);
    const preview = await install([...remote, '--dry-run'], env);
    expect(preview.output).toContain('Remove the');
    expect(servers()).toEqual([before]);

    const run = await install(remote, env);
    expect(run).toMatchObject({ code: 0 });
    expect(run.output).toContain('Cursor: removed the earlier AutoMem setup');
    expect(run.output).not.toContain('twice');
    expect(servers()).toEqual([after]);
    expect(await install(local, env)).toMatchObject({ code: 0 });
    expect(servers()).toEqual([before]);
  },
  TIMEOUT
);

it.each<[string, string, object, string]>([
  [
    'a changed local server',
    '.cursor/mcp.json',
    { command: 'npx', args: ['-y', '@verygoodplugins/mcp-automem'], note: 'mine' },
    'uninstall cursor',
  ],
  ['a project server', 'project/.cursor/mcp.json', { url: 'BRIDGE' }, 'by hand'],
])(
  'changes nothing of Cursor beside %s, and goes on with the others',
  async (_name, file, entry, advice) => {
    const mcpUrl = await startBridge();
    const text = JSON.stringify({ mcpServers: { mine: entry } }).replace('BRIDGE', mcpUrl);
    fs.mkdirSync(path.dirname(at(file)), { recursive: true });
    fs.mkdirSync(at('project'), { recursive: true });
    fs.writeFileSync(at(file), text);
    const run = await install(['--mcp-url', mcpUrl, '--clients', 'cursor,grok'], {}, at('project'));
    expect(run.code).toBe(1);
    const said = run.output.replace(/[│\s]+/g, ' ');
    expect(said).toContain('Cursor was not changed, because AutoMem would load twice');
    expect(said).toContain(advice);
    expect(said).toContain(`--mcp-url ${mcpUrl} --clients cursor`);
    expect(said).not.toContain(`Sign in from ${CLIENT_LABELS.cursor}`);
    expect(read(file)).toBe(text);
    expect(fs.existsSync(cursorPlugin())).toBe(false);
    expect(read('.grok', 'config.toml')).toContain(mcpUrl);
  },
  TIMEOUT
);

it(
  "says that Cursor loads Claude Code's plugin, unless this run switches it off",
  async () => {
    withFakeClaude();
    // Not the home folder, where ~/.cursor/mcp.json would also be the project's file.
    const project = at('project');
    fs.mkdirSync(project);
    const api = ['--endpoint', await startApi()];
    const env = { AUTOMEM_API_KEY: REST_KEY };
    expect(await install([...api, '--clients', 'claude-code'], env)).toMatchObject({ code: 0 });
    const bridgeFlags = ['--mcp-url', await startBridge(), '--clients'];
    const said = (output: string) => output.replace(/[│\s]+/g, ' ');
    const disable = 'claude plugin disable automem@verygoodplugins-mcp-automem --scope user';

    const preview = await install([...bridgeFlags, 'cursor', '--dry-run']);
    expect(said(preview.output)).toContain(disable);
    const plugin = await install([...bridgeFlags, 'cursor']);
    expect(plugin.code).toBe(1);
    expect(said(plugin.output)).toContain("Cursor loads Claude Code's copy");
    expect(said(plugin.output)).toContain(disable);
    expect(plugin.output).not.toContain(`${CLIENT_LABELS.cursor} set up for the MCP bridge`);
    expect(plugin.output).not.toContain(`Sign in from ${CLIENT_LABELS.cursor}`);

    // Cursor would run a marketplace copy as well, so that goes before the sign-in too.
    const cached = at('.cursor', 'plugins', 'cache', 'marketplace-1', 'automem', 'b'.repeat(40));
    fs.cpSync(path.join(REPO_ROOT, 'plugins/automem'), cached, { recursive: true });
    const three = said((await install([...bridgeFlags, 'cursor'])).output);
    // The plan above the ending names both copies as well.
    const ending = three.slice(three.indexOf('AutoMem is installed'));
    const removal = ending.indexOf('remove AutoMem if it is listed without the Local tag');
    expect(removal).toBeGreaterThan(-1);
    expect(removal).toBeLessThan(ending.indexOf('Then sign in: open Customize'));
    fs.renameSync(at('.cursor', 'plugins', 'cache'), at('cursor-cache'));

    const files = await install([...bridgeFlags, 'cursor', '--cursor-mode', 'files']);
    expect(files.code).toBe(1);
    expect(said(files.output)).toContain("Cursor also loads Claude Code's copy");
    expect(files.output).toContain(`Sign in from ${CLIENT_LABELS.cursor}`);
    expect(files.output).not.toContain(`${CLIENT_LABELS.cursor} set up for the MCP bridge`);

    // Beside a local Cursor plugin that copy works with the connection saved there, if it
    // is new enough to look for it.
    const local = async (source: string) => {
      const manifest = at('claude-copy', '.cursor-plugin', 'plugin.json');
      fs.mkdirSync(path.dirname(manifest), { recursive: true });
      fs.writeFileSync(manifest, source);
      const file = at('.claude', 'plugins', 'installed_plugins.json');
      const installed = JSON.parse(fs.readFileSync(file, 'utf8'));
      const [copy] = installed.plugins['automem@verygoodplugins-mcp-automem'];
      copy.installPath = at('claude-copy');
      fs.writeFileSync(file, JSON.stringify(installed));
      const { code, output } = await install([...api, '--clients', 'cursor'], env);
      return { code, output: said(output) };
    };
    const old = await local('{ "name": "automem" }');
    expect(old.code).toBe(1);
    expect(old.output).toContain('That copy is too old');
    expect(old.output).toContain('are refused or go to http://127.0.0.1:8001');
    expect(old.output).toContain('claude plugin update automem@verygoodplugins-mcp-automem');
    expect(old.output).not.toContain('Cursor plugin installed');
    const packaged = path.join(REPO_ROOT, 'plugins/automem/.cursor-plugin/plugin.json');
    const recent = await local(fs.readFileSync(packaged, 'utf8'));
    expect(recent.code).toBe(0);
    expect(recent.output).toContain('Cursor plugin installed');
    expect(recent.output).not.toContain(disable);
    // In files mode it is a second server, which has no connection.
    const localFiles = await install(
      [...api, '--clients', 'cursor', '--cursor-mode', 'files'],
      env,
      project
    );
    expect(localFiles.code).toBe(1);
    expect(said(localFiles.output)).toContain("Cursor also loads Claude Code's copy");

    // The other way out, as printed after each run: a local plugin, which that copy works
    // with. It is the only server of Cursor's own then.
    for (const flags of [
      [...bridgeFlags, 'cursor'],
      [...bridgeFlags, 'cursor', '--cursor-mode', 'files'],
      [...api, '--clients', 'cursor', '--cursor-mode', 'files'],
    ]) {
      const run = await install(flags, env, project);
      const [, command] = /API key of your AutoMem server and run: (npx .*? YOUR_API_URL)/.exec(
        said(run.output)
      )!;
      const pasted = await paste(command.replace('YOUR_API_URL', api[1]), env, project);
      expect(pasted).toMatchObject({ code: 0 });
      expect(pasted.output).toContain('Cursor plugin installed');
      expect(pasted.output).not.toContain('loads twice');
      expect(JSON.parse(read('.cursor', 'mcp.json')).mcpServers).toEqual({});
      await automem(['uninstall', 'cursor', '--yes', '--quiet'], {}, project);
    }

    // Claude Code comes after Cursor in the list, and its local plugin goes off here.
    const both = await install(
      [...bridgeFlags, 'cursor,claude-code', '--cursor-mode', 'files'],
      {},
      project
    );
    expect(both).toMatchObject({ code: 0 });
    expect(both.output).toContain(
      `${CLIENT_LABELS.cursor} set up for the MCP bridge, sign-in comes next`
    );
  },
  TIMEOUT
);

it(
  'says to remove a marketplace copy, which Cursor runs instead of the installed one',
  async () => {
    const bridgeFlags = ['--mcp-url', await startBridge(), '--clients', 'cursor'];
    const said = (output: string) => output.replace(/[│\s]+/g, ' ');
    const warning = 'remove AutoMem if it is listed without the Local tag';

    const clean = await install(bridgeFlags);
    expect(clean.code).toBe(0);
    expect(said(clean.output)).not.toContain(warning);
    expect(clean.output).not.toContain('marketplace');

    // As Cursor leaves it. The folder stays when the plugin is removed, so it is a hint only.
    const cached = at('.cursor', 'plugins', 'cache', 'marketplace-1', 'automem', 'a'.repeat(40));
    fs.cpSync(path.join(REPO_ROOT, 'plugins/automem'), cached, { recursive: true });
    const before = snapshot(at('.cursor', 'plugins', 'cache'));

    const preview = await install([...bridgeFlags, '--dry-run']);
    expect(preview.code).toBe(0);
    expect(said(preview.output)).toContain(warning);
    const run = await install(bridgeFlags);
    expect(run.code).toBe(0);
    expect(run.output).not.toContain('with follow-ups');
    const text = said(run.output);
    const done = text.slice(text.indexOf('AutoMem is installed'));
    expect(done).toContain(warning);
    expect(done.indexOf(warning)).toBeLessThan(
      done.indexOf(`Sign in from ${CLIENT_LABELS.cursor}`)
    );
    expect(done).toContain('https://automem.ai/docs/platforms/cursor/');
    expect(snapshot(at('.cursor', 'plugins', 'cache'))).toEqual(before);

    // With the AutoMem API it is the same, but there is no bridge URL to enter.
    const api = ['--endpoint', await startApi(), '--clients', 'cursor'];
    const local = await install(api, { AUTOMEM_API_KEY: REST_KEY });
    expect(local.code).toBe(0);
    expect(said(local.output)).toContain('fill in its form before you remove the Local copy');
    expect(local.output).not.toContain('Remote MCP URL');

    // Files mode installs no plugin, and the marketplace one is a second server there.
    const files = await install([...bridgeFlags, '--cursor-mode', 'files']);
    expect(files.code).toBe(0);
    expect(said(files.output)).toContain('remove AutoMem if it is listed there');
  },
  TIMEOUT
);

it(
  'says that a marketplace copy of AutoMem (remote) runs beside what it sets up',
  async () => {
    const bridgeFlags = ['--mcp-url', await startBridge(), '--clients', 'cursor'];
    const said = (output: string) => output.replace(/[│\s]+/g, ' ');
    /** The plan, and what the run ends with. A preview has only the plan. */
    const parts = (output: string) => {
      const text = said(output);
      const end = text.indexOf('AutoMem is installed');
      return end < 0 ? [text] : [text.slice(0, end), text.slice(end)];
    };
    const remote =
      'In Cursor, open Customize. If AutoMem (remote) is listed too, keep only one AutoMem plugin: with two, every memory tool can appear twice. If you keep AutoMem (remote), check its form and its sign-in before you remove the others.';
    const sameId = 'remove AutoMem if it is listed without the Local tag';

    // Nothing is said of it while Cursor has no copy from a marketplace.
    const clean = await install(bridgeFlags);
    expect(clean.code).toBe(0);
    expect(parts(clean.output)).toHaveLength(2);
    expect(clean.output).not.toContain('AutoMem (remote)');
    expect(said(clean.output)).not.toContain('every memory tool');

    // As Cursor leaves the bridge plugin of its catalog. Its server has another id than the
    // installed plugin, so Cursor runs both.
    const cache = at('.cursor', 'plugins', 'cache');
    const cached = path.join(cache, 'marketplace-1', 'automem-remote', 'c'.repeat(40));
    fs.cpSync(path.join(REPO_ROOT, 'plugins/automem-remote'), cached, { recursive: true });
    const before = snapshot(cache);

    const preview = await install([...bridgeFlags, '--dry-run']);
    expect(preview.code).toBe(0);
    expect(parts(preview.output)).toEqual([expect.stringContaining(remote)]);
    const run = await install(bridgeFlags);
    expect(run.code).toBe(0);
    expect(run.output).not.toContain('with follow-ups');
    const [plan, done] = parts(run.output);
    expect(plan).toContain(remote);
    expect(done).toContain(remote);
    expect(done.indexOf(remote)).toBeLessThan(done.indexOf(`Sign in from ${CLIENT_LABELS.cursor}`));
    // That is the advice for a copy with the id of the installed plugin.
    expect(said(run.output)).not.toContain(sameId);

    // The same beside a plugin on the AutoMem API.
    const api = ['--endpoint', await startApi(), '--clients', 'cursor'];
    const local = await install(api, { AUTOMEM_API_KEY: REST_KEY });
    expect(local.code).toBe(0);
    expect(parts(local.output)).toEqual([
      expect.stringContaining(remote),
      expect.stringContaining(remote),
    ]);
    expect(said(local.output)).not.toContain('fill in its form');

    // Files mode installs no plugin, so there is no copy of this run to remove instead.
    const inFiles = 'remove AutoMem (remote) if it is listed there';
    const files = await install([...bridgeFlags, '--cursor-mode', 'files']);
    expect(files.code).toBe(0);
    expect(parts(files.output)).toEqual([
      expect.stringContaining(inFiles),
      expect.stringContaining(inFiles),
    ]);
    expect(said(files.output)).not.toContain('remove AutoMem if it is listed there');
    expect(snapshot(cache)).toEqual(before);

    // With both plugins of the catalog there, each has its own step.
    const other = path.join(cache, 'marketplace-1', 'automem', 'd'.repeat(40));
    fs.cpSync(path.join(REPO_ROOT, 'plugins/automem'), other, { recursive: true });
    const both = parts((await install([...bridgeFlags, '--cursor-mode', 'plugin'])).output);
    expect(both).toHaveLength(2);
    for (const part of both) {
      expect(part).toContain(sameId);
      expect(part).toContain(remote);
      expect(part.indexOf(sameId)).toBeLessThan(part.indexOf(remote));
    }
  },
  TIMEOUT
);

it(
  "the commands that set up Cursor say that it loads Claude Code's plugin too",
  async () => {
    withFakeClaude();
    const project = at('project');
    fs.mkdirSync(project);
    const api = await startApi();
    const env = { AUTOMEM_API_KEY: REST_KEY };
    await install(['--endpoint', api, '--clients', 'claude-code'], env);
    const commands = [
      ['cursor', '--endpoint', api],
      ['migrate', '--from', 'manual', '--to', 'cursor', '--yes'],
    ];
    const warning = /^Warning: Cursor also loads Claude Code's copy of the AutoMem plugin, so /;
    let line = '';
    for (const command of commands) {
      for (const flags of [['--dry-run'], []]) {
        const run = await automem([...command, ...flags, '--quiet'], env, project);
        expect(run.code).toBe(0);
        const lines = run.output.split('\n').filter((it) => it.startsWith('Warning'));
        expect(lines).toHaveLength(1);
        [line] = lines;
        expect(line).toMatch(warning);
        expect(run.output).not.toContain(REST_KEY);
      }
    }

    // Both ways out, as printed.
    const toPlugin = line.split(' and run: ')[1].replace('YOUR_API_URL', api);
    expect(await paste(toPlugin, env, project)).toMatchObject({ code: 0 });
    expect(JSON.parse(read('.cursor', 'mcp.json')).mcpServers).toEqual({});
    await automem(['uninstall', 'cursor', '--yes', '--quiet'], {}, project);

    await paste(/ {2}(claude plugin disable .*?) ,/.exec(line)![1], {}, project);
    const { output } = await automem([...commands[0], '--quiet'], env, project);
    expect(output).not.toContain('Claude Code');
  },
  TIMEOUT
);

it.each(['bridge', 'local'])(
  'says why a tool was not set up, without repeating its file (%s)',
  async (kind) => {
    const secret = 'fake-key-of-the-user';
    const files: Array<[string, string]> = [
      [
        '.codex/config.toml',
        `mcp_servers = { memory = { command = "npx", args = ["@verygoodplugins/mcp-automem"], env = { AUTOMEM_API_KEY = "${secret}" } } }\n`,
      ],
      ['.grok/config.toml', `[mcp_servers.other]\nkey = "${secret}\n`],
      ['.hermes/config.yaml', `mcp_servers:\n  other: { key: "${secret}\n`],
      ['.cursor/mcp.json', `{ "mcpServers": { "other": "${secret}" `],
      ['.claude/settings.json', `{ "env": { "KEY": ${secret} } }`],
    ];
    for (const [file, text] of files) {
      fs.mkdirSync(path.dirname(at(file)), { recursive: true });
      fs.writeFileSync(at(file), text);
    }
    const server =
      kind === 'bridge' ? ['--mcp-url', await startBridge()] : ['--endpoint', await startApi()];
    const run = await install([
      ...[...server, '--clients', 'codex,grok,hermes,cursor,claude-code'],
      ...['--hermes-mode', 'mcp', '--cursor-mode', 'files', '--claude-code-mode', 'settings'],
    ]);
    expect(run.code).toBe(1);
    const said = run.output.replace(/[│\s]+/g, ' ');
    expect(said).toContain('Codex: Could not update mcp_servers.memory in');
    expect(said).toContain('Failed to parse Grok config at');
    expect(said).toContain('Hermes: Failed to parse Hermes config at');
    expect(said).toContain(`${CLIENT_LABELS.cursor}: Cannot read valid JSON from`);
    if (kind === 'local') expect(said).toContain('Claude Code: Cannot parse existing settings');
    expect(said).toContain('Then re-run npx');
    expect(run.output).not.toContain(secret);
    for (const [file, text] of files) expect(read(file)).toBe(text);
  },
  TIMEOUT
);

it(
  'names every backup that may hold a key, whichever way a tool moves',
  async () => {
    const clients = ['--clients', 'grok,hermes,cursor', '--hermes-mode', 'mcp'];
    const local = ['--endpoint', await startApi(), ...clients, '--cursor-mode', 'files'];
    const remote = ['--mcp-url', await startBridge(), ...clients, '--cursor-mode', 'plugin'];
    const env = { AUTOMEM_API_KEY: REST_KEY, AUTOMEM_MCP_TOKEN: BRIDGE_TOKEN };
    const lead = 'Backups that may still hold the old key or token:';
    const run = async (args: string[]) => {
      const { output } = await install(args, env);
      expect(output).not.toContain(REST_KEY);
      expect(output).not.toContain(BRIDGE_TOKEN);
      return output.replace(/[│\s]+/g, ' ');
    };
    expect(await run(local)).not.toContain(lead);
    expect(await run(local)).not.toContain(lead);

    const toBridge = await run(remote);
    for (const file of ['.grok/config.toml.bak', '.hermes/config.yaml.bak', '.cursor/mcp.json.bak'])
      expect(toBridge).toContain(file);
    expect(toBridge.split(lead)).toHaveLength(2);
    expect(toBridge).toContain('.env still holds the AutoMem API URL and API key');

    expect(await run([...remote, '--auth', 'header'])).not.toContain('.hermes/.env.bak');
    const toLocal = await run(local);
    expect(toLocal).toContain(lead);
    expect(toLocal).toContain('.hermes/.env.bak');

    // Another key goes into the same .env.
    env.AUTOMEM_API_KEY = 'fake-second-key';
    expect(await run(local)).toMatch(/hold the old key or token: [^:]*\/\.env\.bak/);
  },
  TIMEOUT
);

const BACKUP_LEAD = 'Backups that may still hold the old key or token:';
const seed = (files: Record<string, string>) => {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(at(file)), { recursive: true });
    fs.writeFileSync(at(file), text);
  }
};

it(
  'names the backup of a bridge entry that signed in with another header',
  async () => {
    const url = await startBridge();
    const json = (server: unknown) => JSON.stringify({ mcpServers: { memory: server } });
    const headers = { Authorization: 'Bearer fake-old-token' };
    seed({
      '.codex/config.toml': `[mcp_servers.memory]\nurl = "${url}"\nbearer_token = "fake-old-token"\n`,
      '.grok/config.toml': `[mcp_servers.memory]\nurl = "${url}"\nheaders = { authorization = "Bearer fake-old-token" }\n`,
      '.hermes/config.yaml': `mcp_servers:\n  automem:\n    url: ${url}\n    headers:\n      x-api-key: fake-old-token\n`,
      '.cursor/mcp.json': json({ url, headers }),
      '.copilot/mcp-config.json': json({ type: 'http', url, headers }).replace('memory', 'automem'),
    });
    const project = at('project');
    fs.mkdirSync(project);
    const args = ['--clients', 'codex,grok,hermes,cursor', '--hermes-mode', 'mcp'];
    const guided = await install(
      ['--mcp-url', url, ...args, '--cursor-mode', 'files'],
      {},
      project
    );
    const said = guided.output.replace(/[│\s]+/g, ' ').split(BACKUP_LEAD)[1];
    for (const file of ['.codex/config.toml', '.grok/config.toml', '.hermes/config.yaml'])
      expect(said).toContain(`${file}.bak`);
    expect(said).toContain('.cursor/mcp.json.bak');
    const copilot = await automem(['copilot', '--mcp-url', url]);
    expect(copilot.output.split(BACKUP_LEAD)[1]).toContain('.copilot/mcp-config.json.bak');
    expect(guided.output + copilot.output).not.toContain('fake-old-token');
    expect(liveFilesContaining(root, 'fake-old-token')).toEqual([]);
  },
  TIMEOUT
);

it.each([
  ['plugin', '.openclaw/openclaw.json'],
  ['skill', '.openclaw/openclaw.json'],
  ['mcp', '.openclaw/workspace/config/mcporter.json'],
])(
  'the openclaw command names the backup that holds the old key (%s)',
  async (mode, file) => {
    fs.writeFileSync(path.join(bin, 'openclaw'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const apiKey = 'fake-old-key';
    const config = { endpoint: 'https://old.example', apiKey };
    seed({
      '.openclaw/workspace/SOUL.md': '',
      '.openclaw/openclaw.json': JSON.stringify({
        agents: { defaults: { skipBootstrap: false } },
        ...(mode === 'mcp' ? {} : { plugins: { entries: { automem: { config } } } }),
      }),
      '.openclaw/workspace/config/mcporter.json': JSON.stringify({
        mcpServers: { automem: { command: 'npx', env: { AUTOMEM_API_KEY: apiKey } } },
      }),
    });
    const run = await automem(
      ['openclaw', '--mode', mode, '--endpoint', 'https://api.example', '--quiet'],
      { AUTOMEM_API_KEY: REST_KEY }
    );
    expect(run.code).toBe(0);
    expect(run.output.split(BACKUP_LEAD)).toHaveLength(2);
    expect(run.output).toContain(`${file}.bak. You can delete them once the new setup works.`);
    expect(run.output).not.toContain('fake-');
  },
  TIMEOUT
);

it.skipIf(process.getuid?.() === 0)(
  'names the backup also when the run fails after it was made',
  async () => {
    const endpoint = await startApi();
    const old = 'fake-old-key';
    seed({
      '.env': `AUTOMEM_API_URL=${endpoint}\nAUTOMEM_API_KEY=${old}\n`,
      '.grok/config.toml': `[mcp_servers.memory]\ncommand = "npx"\nargs = ["-y", "@verygoodplugins/mcp-automem"]\nenv = { AUTOMEM_API_URL = "${endpoint}", AUTOMEM_API_KEY = "${old}" }\n`,
    });
    const env = { AUTOMEM_API_KEY: REST_KEY };
    fs.mkdirSync(at('locked'), { mode: 0o500 });
    const command = await automem(
      ['grok', '--endpoint', endpoint, '--rules', at('locked', 'AGENTS.md'), '--quiet'],
      env
    );
    // Here the copy of `.env` succeeds, and the change of it does not.
    const failing = at('failing.mjs');
    fs.writeFileSync(
      failing,
      `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const write = fs.writeFileSync;
fs.writeFileSync = (file, ...rest) => {
  if (String(file).endsWith('/.env')) throw new Error('EACCES: fake refusal');
  return write(file, ...rest);
};
syncBuiltinESMExports();
`
    );
    const guided = await install(['--endpoint', endpoint, '--clients', 'grok'], {
      ...env,
      NODE_OPTIONS: `--import=${pathToFileURL(failing).href}`,
    });
    for (const [run, backup] of [
      [command, '.grok/config.toml.bak'],
      [guided, '.env.bak'],
    ] as const) {
      expect(run.code).toBe(1);
      expect(run.output).toContain('EACCES');
      const note = run.output.split(BACKUP_LEAD)[1];
      expect(note).toContain(backup);
      expect(note).toContain('once this command has succeeded and the new setup works');
      expect(run.output).not.toContain(old);
    }
  },
  TIMEOUT
);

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
  'finishes a tool in its mode with the printed command',
  async () => {
    const endpoint = await startApi();
    const config = at('.hermes', 'config.yaml');
    fs.mkdirSync(at('.hermes'));
    fs.writeFileSync(config, 'mcp_servers: [\n');
    const flags = ['--endpoint', endpoint, '--clients', 'hermes', '--hermes-mode', 'both'];
    const run = await install(flags, { AUTOMEM_API_KEY: REST_KEY });
    expect(run.code).toBe(1);
    const command = /npx \S+ install --clients hermes[^\n]*/.exec(run.output)?.[0] ?? '';
    expect(command.trimEnd()).toMatch(/--hermes-mode both$/);

    fs.writeFileSync(config, '');
    const again = await paste(command, {}, root);
    expect(again).toMatchObject({ code: 0 });
    expect(fs.readFileSync(config, 'utf8')).toMatch(/provider: automem/);
    expect(fs.readFileSync(config, 'utf8')).toContain(endpoint);
  },
  TIMEOUT
);

it(
  'says why OpenClaw could not be set up, and how to finish it',
  async () => {
    const openclaw = (script: string) =>
      fs.writeFileSync(path.join(bin, 'openclaw'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    openclaw('echo "refused fake-secret-of-openclaw" | tee /dev/stderr; exit 3');
    const endpoint = await startApi();
    const run = await install(['--endpoint', endpoint, '--clients', 'openclaw'], {
      AUTOMEM_API_KEY: REST_KEY,
    });
    expect(run.code).toBe(1);
    expect(run.output).not.toMatch(/fake-secret|fake-rest-key/);
    const text = run.output.replace(/[│\s]+/g, ' ');
    expect(text).toMatch(
      /OpenClaw: Failed to install the OpenClaw plugin \(exit 3\)\. Then run this with .*: npx \S+ openclaw/
    );

    openclaw('exit 0');
    const command = /npx \S+ openclaw [^\n]*/.exec(run.output)?.[0] ?? '';
    expect(await paste(command, {}, root)).toMatchObject({ code: 0 });
    const config = JSON.parse(read('.openclaw', 'openclaw.json'));
    const saved = JSON.stringify(config.plugins.entries.automem);
    expect(saved).toContain(endpoint);
    expect(saved).toContain(REST_KEY);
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
