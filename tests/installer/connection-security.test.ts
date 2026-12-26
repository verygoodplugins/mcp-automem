import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  startFakeBridge,
  type FakeBridge,
  type FakeBridgeOptions,
} from '../helpers/fake-bridge.js';
import { isOwnerOnly, liveFilesContaining, snapshot } from '../helpers/file-scan.js';

// The rules on secrets and MCP bridges that hold for every host, checked on the CLI
// as a user runs it. The others are tested elsewhere:
// 3, the bridge never gets the REST key: remote-modes.test.ts
// 5, https unless localhost: src/cli/connection.test.ts
// 6, no plugin pre-approves delete_memory: settings-permissions.test.ts

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = ['--import', import.meta.resolve('tsx'), path.join(REPO_ROOT, 'src/index.ts')];
const HOST_CLIS = ['npm', 'npx', 'codex', 'claude', 'grok', 'hermes', 'openclaw', 'cursor'];
const BRIDGE_TOKEN = 'fake-bridge-token';
const TIMEOUT = 60_000;

let root: string;
let bin: string;
let bridge: FakeBridge | undefined;

const argvLog = (name: string) => path.join(bin, `${name}.argv`);
const readArgv = (name: string) =>
  fs.existsSync(argvLog(name)) ? fs.readFileSync(argvLog(name), 'utf8') : '';

/** A stand-in for a host's CLI. It records its arguments, then runs `body`. */
const stub = (name: string, body: string) =>
  fs.writeFileSync(
    path.join(bin, name),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> "${argvLog(name)}"\n${body}\n`,
    { mode: 0o755 }
  );

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-security-'));
  bin = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-security-bin-'));
  // First on PATH, because Node's own folder can hold the real ones.
  for (const name of HOST_CLIS) stub(name, `exit ${name === 'npm' ? 0 : 127}`);
});
afterEach(async () => {
  await bridge?.close();
  bridge = undefined;
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(bin, { recursive: true, force: true });
});

function runCli(args: string[], env: NodeJS.ProcessEnv = {}) {
  const PATH = [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter);
  return new Promise<{ code: number; output: string }>((resolve) => {
    execFile(
      process.execPath,
      [...CLI, ...args],
      { cwd: root, env: { PATH, HOME: root, NO_COLOR: '1', TERM: 'dumb', ...env } },
      (error, stdout, stderr) =>
        resolve({ code: error ? Number(error.code) : 0, output: stdout + stderr })
    );
  });
}

const INSTALL = ['install', '--yes', '--no-welcome'];
const startBridge = async (options?: FakeBridgeOptions) => {
  bridge = await startFakeBridge(options);
  return bridge;
};

it.each([[[...INSTALL, '--clients', 'grok']], [['copilot']], [['hermes']]])(
  'security rule 1: refuses a bridge URL that carries a token, without repeating it: %j',
  async (command) => {
    const { mcpUrl, requests } = await startBridge();
    const before = snapshot(root);
    const run = await runCli([...command, '--mcp-url', `${mcpUrl}?api_token=fake-url-secret`]);
    expect(run.code).toBe(1);
    expect(run.output).toContain('MCP');
    expect(run.output).not.toContain('fake-url-secret');
    expect(requests).toEqual([]);
    expect(snapshot(root)).toEqual(before);
  },
  TIMEOUT
);

it.each([[INSTALL], [['copilot']], [['hermes']]])(
  'security rule 4: refuses a bridge token on the command line: %j',
  async (command) => {
    const before = snapshot(root);
    for (const flag of [['--token', BRIDGE_TOKEN], [`--mcp-token=${BRIDGE_TOKEN}`]]) {
      const run = await runCli([...command, ...flag]);
      expect(run.code).toBe(1);
      expect(run.output).toContain('AUTOMEM_MCP_TOKEN');
      expect(run.output).not.toContain(BRIDGE_TOKEN);
    }
    expect(snapshot(root)).toEqual(before);
  },
  TIMEOUT
);

it.each(['copilot', 'hermes'])(
  '%s does not ignore a bridge flag written as --flag=value',
  async (command) => {
    const { mcpUrl } = await startBridge();
    const before = snapshot(root);
    const refused = await runCli([command, `--mcp-url=${mcpUrl}?api_token=fake-url-secret`]);
    expect(refused.code).toBe(1);
    expect(refused.output).not.toContain('fake-url-secret');
    expect(snapshot(root)).toEqual(before);

    const run = await runCli([command, `--mcp-url=${mcpUrl}`, '--auth=oauth']);
    expect(run).toMatchObject({ code: 0 });
    expect(liveFilesContaining(root, mcpUrl).length).toBeGreaterThan(0);
  },
  TIMEOUT
);

it(
  'security rule 2: sends no API key to an MCP bridge given as the API',
  async () => {
    const { mcpUrl, origin, requests } = await startBridge();
    const before = snapshot(root);
    for (const endpoint of [origin, mcpUrl]) {
      const run = await runCli([...INSTALL, '--endpoint', endpoint, '--clients', 'grok'], {
        AUTOMEM_API_KEY: 'fake-rest-key',
      });
      expect(run.code).toBe(1);
      expect(run.output).not.toContain('fake-rest-key');
    }
    // It did look at the server, so a missing key means it was held back.
    expect(requests.length).toBeGreaterThan(0);
    expect(JSON.stringify(requests)).not.toContain('fake-rest-key');
    expect(snapshot(root)).toEqual(before);
  },
  TIMEOUT
);

it.each([[[...INSTALL, '--clients', 'grok']], [['copilot']], [['hermes']]])(
  'security rule 2: does not send the token exported for another bridge: %j',
  async (command) => {
    const { mcpUrl, requests } = await startBridge();
    const before = snapshot(root);
    const run = await runCli([...command, '--mcp-url', mcpUrl, '--auth', 'header'], {
      AUTOMEM_MCP_URL: 'https://other.example/mcp',
      AUTOMEM_MCP_TOKEN: BRIDGE_TOKEN,
    });
    expect(run.code).toBe(1);
    expect(run.output).toContain('belongs to another bridge address');
    expect(run.output).not.toContain(BRIDGE_TOKEN);
    expect(requests.length).toBeGreaterThan(0);
    expect(JSON.stringify(requests)).not.toContain(BRIDGE_TOKEN);
    expect(snapshot(root)).toEqual(before);
  },
  TIMEOUT
);

it(
  'security rule 4: keeps the token out of every argv and in owner-only files',
  async () => {
    stub('codex', "echo '  http_headers_helper: <redacted>'");
    const fakeClaude = path.join(REPO_ROOT, 'tests/e2e/fake-claude.mjs');
    stub('claude', `exec "${process.execPath}" "${fakeClaude}" "$@"`);
    const { mcpUrl, requests } = await startBridge();
    const run = await runCli(
      [
        ...[...INSTALL, '--mcp-url', mcpUrl, '--auth', 'header', '--hermes-mode', 'mcp'],
        ...['--clients', 'codex,grok,hermes,cursor,claude-code'],
      ],
      { AUTOMEM_MCP_TOKEN: BRIDGE_TOKEN }
    );
    expect(run).toMatchObject({ code: 0 });
    expect(run.output).not.toContain(BRIDGE_TOKEN);
    expect(requests.map((request) => request.path).join()).not.toContain(BRIDGE_TOKEN);

    // The two host CLIs that the installer has to call.
    expect(readArgv('codex')).toContain('mcp get');
    expect(readArgv('claude')).toContain('configure');
    for (const name of HOST_CLIS) expect(readArgv(name), name).not.toContain(BRIDGE_TOKEN);

    const holders = liveFilesContaining(root, BRIDGE_TOKEN);
    for (const home of ['.codex', '.grok', '.hermes', '.cursor']) {
      const own = holders.filter((file) => file.startsWith(path.join(root, home) + path.sep));
      expect(own.length, home).toBeGreaterThan(0);
    }
    expect(holders.filter((file) => !isOwnerOnly(file))).toEqual([]);
  },
  TIMEOUT
);

it(
  'security rule 7: refuses an open bridge for OAuth sign-in too',
  async () => {
    const { mcpUrl, requests } = await startBridge({ auth: 'open' });
    const before = snapshot(root);
    for (const command of [[...INSTALL, '--clients', 'grok'], ['copilot'], ['hermes']]) {
      const run = await runCli([...command, '--mcp-url', mcpUrl, '--auth', 'oauth'], {
        AUTOMEM_MCP_TOKEN: BRIDGE_TOKEN,
      });
      expect(run.code, command[0]).toBe(1);
      expect(run.output).toContain('serves memories to anyone');
    }
    expect(requests.length).toBeGreaterThan(0);
    expect(JSON.stringify(requests)).not.toContain(BRIDGE_TOKEN);
    expect(snapshot(root)).toEqual(before);
  },
  TIMEOUT
);
