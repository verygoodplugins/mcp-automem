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
