import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installCursorPlugin } from '../../src/cli/cursor-plugin.js';
import {
  describeUnexpandedSettings,
  fillUnexpandedSettings,
  resolveAutoMemApiKey,
} from '../../src/env.js';
import {
  renderCursorManifest,
  renderCursorRemoteManifest,
} from '../../src/plugin-packages/manifests.js';
import type { CursorPluginShape } from '../../src/plugin-packages/metadata.js';
import {
  enableClaudePlugin,
  hasCursorPluginHost,
  hasCursorPluginLoader,
  loadCursorPlugins,
  runCursorPluginHost,
} from '../helpers/cursor-plugin-loader.js';
import { startFakeAutoMemApi, StdioMcpClient } from '../helpers/host-smoke.js';

/**
 * One plugin entry carries both `url` and `command`. That a filled `url` wins and a blank
 * one falls back to `command` is Cursor's own undocumented rule, so these cases run the
 * installed app's loader and MCP host, under a temporary home, to catch a change to it.
 * So is the rule that a lower-case placeholder skips an exported upper-case variable.
 */
const ROOT = path.resolve(__dirname, '../..');
const HOST_TIMEOUT = 40_000;

let home: string;
let pluginDir: string;

function patchManifest(patch: (manifest: ReturnType<typeof JSON.parse>) => void): void {
  const file = path.join(pluginDir, '.cursor-plugin/plugin.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  patch(manifest);
  fs.writeFileSync(file, JSON.stringify(manifest));
}

/** Enable automem-remote in Claude Code, with the Cursor manifest of one shape. */
function enableRemoteInClaude(shape: CursorPluginShape = 'switching'): string {
  const installPath = enableClaudePlugin(home, path.join(ROOT, 'plugins/automem-remote'));
  fs.writeFileSync(
    path.join(installPath, '.cursor-plugin/plugin.json'),
    JSON.stringify(renderCursorRemoteManifest('1.0.0', { shape }))
  );
  return installPath;
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-cursor-switch-'));
  for (const name of Object.keys(process.env)) {
    if (name.startsWith('AUTOMEM_') || name.startsWith('CLAUDE_PLUGIN_OPTION_')) {
      vi.stubEnv(name, undefined);
    }
  }
  pluginDir = path.join(home, '.cursor/plugins/local/automem');
  fs.cpSync(path.join(ROOT, 'plugins/automem'), pluginDir, { recursive: true });
  // Render the shape explicitly, so these cases stay valid when a fallback constant flips.
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  fs.writeFileSync(
    path.join(pluginDir, '.cursor-plugin/plugin.json'),
    JSON.stringify(renderCursorManifest(version, { shape: 'switching', sendTokenHeader: true }))
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

describe.skipIf(!hasCursorPluginLoader)('installed Cursor loader: the switching entry', () => {
  const load = async (saved: Record<string, string>) =>
    (await loadCursorPlugins(home, { automem: saved })).plugins[0].mcpConfig.mcpServers.memory;

  it('keeps a 0.19.3 user on stdio when only the two old variables are saved', async () => {
    const entry = await load({
      AUTOMEM_API_URL: 'https://api.example',
      AUTOMEM_API_KEY: 'fake-rest-key',
    });
    expect(entry.url).toBe('');
    expect(entry.command).toBe('npx');
    expect(entry.env).toEqual({
      AUTOMEM_API_URL: 'https://api.example',
      AUTOMEM_API_KEY: 'fake-rest-key',
      AUTOMEM_REQUIRE_API_URL: '1',
      AUTOMEM_FORM_API_URL: 'https://api.example',
      AUTOMEM_FORM_API_KEY: 'fake-rest-key',
    });
  });

  it('refuses memory calls and withholds the key when only the key is saved', async () => {
    const { env } = await load({ AUTOMEM_API_KEY: 'fake-rest-key' });
    expect(describeUnexpandedSettings(env).refuseCalls).toBe(true);
    expect(resolveAutoMemApiKey(env)).toBeUndefined();
  });

  it.each<Record<string, string>>([
    {},
    { AUTOMEM_MCP_URL: 'https://saved.example/mcp' },
    { AUTOMEM_MCP_URL: 'https://saved.example/mcp', AUTOMEM_MCP_TOKEN: 'fake-saved-token' },
  ])('ignores exported AUTOMEM_MCP_ variables for the bridge fields (%j)', async (saved) => {
    const expected = [saved.AUTOMEM_MCP_URL ?? '', saved.AUTOMEM_MCP_TOKEN ?? ''];
    for (const [url, token] of [
      ['https://exported.example/mcp', 'fake-exported-token'],
      ['', ''],
    ]) {
      vi.stubEnv('AUTOMEM_MCP_URL', url);
      vi.stubEnv('AUTOMEM_MCP_TOKEN', token);
      const entry = await load(saved);
      expect([entry.url, entry.headers['X-API-Key']]).toEqual(expected);
    }
  });

  // A known limit that plugins/automem/README.md warns about, not a wish.
  it('takes an exported lower-case name for the value in the form', async () => {
    vi.stubEnv('automem_mcp_url', 'https://exported.example/mcp');
    vi.stubEnv('automem_api_url', 'https://b.example');
    const entry = await load({
      AUTOMEM_MCP_URL: 'https://saved.example/mcp',
      AUTOMEM_MCP_TOKEN: 'fake-saved-token',
      AUTOMEM_API_URL: 'https://a.example',
      AUTOMEM_API_KEY: 'fake-key-for-a',
    });
    expect([entry.url, entry.headers['X-API-Key']]).toEqual([
      'https://exported.example/mcp',
      'fake-saved-token',
    ]);
    expect(entry.env).toMatchObject({
      AUTOMEM_API_URL: 'https://a.example',
      AUTOMEM_FORM_API_URL: 'https://b.example',
      AUTOMEM_FORM_API_KEY: 'fake-key-for-a',
    });
  });

  it('passes an exported empty API URL on, which hides the saved one', async () => {
    vi.stubEnv('AUTOMEM_API_URL', '');
    const { env } = await load({
      AUTOMEM_API_URL: 'https://a.example',
      AUTOMEM_API_KEY: 'fake-key-for-a',
    });
    expect(env).toMatchObject({ AUTOMEM_API_URL: '', AUTOMEM_FORM_API_URL: 'https://a.example' });
    const notes = fillUnexpandedSettings({ ...env }, {}, env);
    expect(notes.endpoint).toContain('hides the API URL saved in the plugin form');
  });

  // Cursor fills each field on its own. What the form alone holds goes along, which is how the
  // server can tell that a saved key does not belong to an exported URL.
  it.each([
    [{ AUTOMEM_API_URL: 'https://b.example' }, 'https://b.example', 'fake-key-for-a'],
    [{ AUTOMEM_API_KEY: 'fake-key-for-b' }, 'https://a.example', 'fake-key-for-b'],
  ])('passes an export (%j) beside the saved pair', async (env, ...got) => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const entry = await load({
      AUTOMEM_API_URL: 'https://a.example',
      AUTOMEM_API_KEY: 'fake-key-for-a',
    });
    expect([entry.env.AUTOMEM_API_URL, entry.env.AUTOMEM_API_KEY]).toEqual(got);
    expect(entry.env).toMatchObject({
      AUTOMEM_FORM_API_URL: 'https://a.example',
      AUTOMEM_FORM_API_KEY: 'fake-key-for-a',
    });
  });

  it('takes nothing from an automem-remote that is enabled in Claude Code', async () => {
    vi.stubEnv('AUTOMEM_MCP_URL', 'https://bridge.example/mcp');
    const installPath = enableRemoteInClaude();
    const { plugins, failures } = await loadCursorPlugins(home);
    expect(failures).toEqual([]);
    const remote = plugins.find((p: { installPath: string }) => p.installPath === installPath);
    expect(remote).toMatchObject({ rules: [], skills: [], commands: [] });
    expect(remote.mcpConfig).toBeUndefined();
    expect(remote.hooks).toBeUndefined();
  });

  it('shows what an unknown schema keyword does: the Claude manifest loads instead', async () => {
    patchManifest((m) => {
      m.variables.properties.AUTOMEM_MCP_URL.pattern = '^https';
    });
    const { plugins } = await loadCursorPlugins(home);
    expect(plugins).toHaveLength(1);
    const [plugin] = plugins;
    expect(plugin.variablesSchema?.properties?.AUTOMEM_MCP_URL).toBeUndefined();
    // The Claude manifest's server, not merely a Cursor manifest without its form.
    expect(Object.keys(plugin.mcpConfig.mcpServers.memory.env).sort()).toEqual([
      'CLAUDE_PLUGIN_OPTION_API_KEY',
      'CLAUDE_PLUGIN_OPTION_API_URL',
    ]);
  });
});

describe.skipIf(!hasCursorPluginHost)('installed Cursor MCP host: the switching entry', () => {
  const TOOLS = ['recall_memory', 'delete_memory'].map((name) => ({
    name,
    description: name,
    inputSchema: { type: 'object' },
  }));
  const SERVER_INFO = { name: 'automem-stub', version: '0.0.0' };

  let bridge: http.Server;
  let mcpUrl: string;
  let requests: Array<{ method: string; url: string; headers: http.IncomingHttpHeaders }>;
  let stubPath: string;
  let npxMarker: string;

  beforeEach(async () => {
    requests = [];
    bridge = http.createServer(async (req, res) => {
      requests.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers });
      if (req.url !== '/mcp') return void res.writeHead(404).end();
      if (req.method !== 'POST') return void res.writeHead(405).end();
      let body = '';
      for await (const chunk of req) body += chunk;
      const message = JSON.parse(body);
      if (message.id === undefined) return void res.writeHead(202).end();
      const result =
        message.method === 'initialize'
          ? {
              protocolVersion: message.params.protocolVersion,
              capabilities: { tools: {} },
              serverInfo: SERVER_INFO,
            }
          : message.method === 'tools/list'
            ? { tools: TOOLS }
            : {};
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
    });
    await new Promise<void>((resolve) => bridge.listen(0, '127.0.0.1', resolve));
    mcpUrl = `http://127.0.0.1:${(bridge.address() as AddressInfo).port}/mcp`;

    // A stand-in for npx. Paths are baked in because the host decides what environment a
    // stdio server gets.
    const bin = path.join(home, 'bin');
    fs.mkdirSync(bin);
    npxMarker = path.join(home, 'npx-started');
    const server = path.join(bin, 'stub-server.cjs');
    fs.writeFileSync(
      server,
      `require('node:fs').writeFileSync(${JSON.stringify(npxMarker)}, JSON.stringify(process.env));
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  const result = method === 'initialize'
    ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: ${JSON.stringify(SERVER_INFO)} }
    : method === 'tools/list' ? { tools: ${JSON.stringify(TOOLS)} } : {};
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
});
`
    );
    fs.writeFileSync(path.join(bin, 'npx'), `#!/bin/sh\nexec "${process.execPath}" "${server}"\n`, {
      mode: 0o755,
    });
    // Node's own folder stays out: the real npx lives there.
    stubPath = [bin, '/usr/bin', '/bin'].join(path.delimiter);
  });

  afterEach(async () => {
    bridge.closeAllConnections();
    await new Promise((resolve) => bridge.close(resolve));
  });

  it(
    'url filled: one HTTP server, and the stdio command never starts',
    async () => {
      const { servers } = await runCursorPluginHost({
        home,
        path: stubPath,
        saved: { automem: { AUTOMEM_MCP_URL: mcpUrl } },
      });
      expect(servers).toEqual([
        expect.objectContaining({
          identifier: 'plugin-automem-memory',
          status: 'connected',
          tools: ['recall_memory'],
        }),
      ]);
      expect(fs.existsSync(npxMarker)).toBe(false);
      expect(requests.length).toBeGreaterThan(0);
      expect(requests.every((r) => r.headers.authorization === undefined)).toBe(true);
    },
    HOST_TIMEOUT
  );

  it.each([{}, { AUTOMEM_API_URL: 'http://127.0.0.1:9' }])(
    'url blank (%j): stdio, and nothing reaches the bridge',
    async (saved) => {
      const { servers } = await runCursorPluginHost({
        home,
        path: stubPath,
        saved: { automem: saved },
      });
      expect(servers).toHaveLength(1);
      expect(servers[0].tools).toEqual(['recall_memory']); // enabledTools hides delete_memory here too
      expect(fs.existsSync(npxMarker)).toBe(true);
      expect(requests).toEqual([]);
    },
    HOST_TIMEOUT
  );

  it(
    'sends a filled token as X-API-Key only',
    async () => {
      await runCursorPluginHost({
        home,
        path: stubPath,
        saved: { automem: { AUTOMEM_MCP_URL: mcpUrl, AUTOMEM_MCP_TOKEN: 'fake-bridge-token' } },
      });
      expect(requests.some((r) => r.headers['x-api-key'] === 'fake-bridge-token')).toBe(true);
      expect(requests.every((r) => r.headers.authorization === undefined)).toBe(true);
      expect(requests.every((r) => !r.url.includes('fake-bridge-token'))).toBe(true);
    },
    HOST_TIMEOUT
  );

  it.each([
    ['a saved bridge', true],
    ['an empty form', false],
  ])(
    'exported bridge variables change nothing for %s',
    async (_label, filled) => {
      await runCursorPluginHost({
        home,
        path: stubPath,
        saved: { automem: filled ? { AUTOMEM_MCP_URL: mcpUrl } : {} },
        env: {
          AUTOMEM_MCP_URL: filled ? 'http://127.0.0.1:9/mcp' : mcpUrl,
          AUTOMEM_MCP_TOKEN: 'fake-exported-token',
          AUTOMEM_API_KEY: 'fake-exported-rest-key',
        },
      });
      expect(fs.existsSync(npxMarker)).toBe(!filled);
      expect(requests.length > 0).toBe(filled);
      expect(JSON.stringify(requests)).not.toContain('fake-exported');
    },
    HOST_TIMEOUT
  );

  // Both shapes: a plugin from Claude Code has no form here, so its bridge URL is always blank.
  it.each<CursorPluginShape>(['switching', 'two-plugin'])(
    'a Local install stays the only server with automem-remote enabled in Claude Code (%s)',
    async (shape) => {
      const connection = { endpoint: 'http://127.0.0.1:9' };
      installCursorPlugin({ homeDir: home, quiet: true, connection });
      enableRemoteInClaude(shape);
      const { servers } = await runCursorPluginHost({
        home,
        path: stubPath,
        env: { AUTOMEM_MCP_URL: mcpUrl },
      });
      expect(servers.map((server) => server.identifier)).toEqual(['plugin-automem-memory']);
      expect(fs.existsSync(npxMarker)).toBe(true);
      expect(requests).toEqual([]);
    },
    HOST_TIMEOUT
  );

  /** The AUTOMEM_* settings Cursor gave the server it started. */
  const startedWith = (): Record<string, string> =>
    Object.fromEntries(
      Object.entries(JSON.parse(fs.readFileSync(npxMarker, 'utf8')) as Record<string, string>)
        .filter(([name]) => name.startsWith('AUTOMEM_'))
        .sort()
    );

  it.each([
    ['a saved key does not follow an exported URL', {}, undefined],
    [
      'an exported key wins over a saved one',
      { AUTOMEM_API_KEY: 'fake-key-for-b' },
      'Bearer fake-key-for-b',
    ],
  ])(
    '%s',
    async (_label, exportedKey, expected) => {
      const api = await startFakeAutoMemApi();
      let client: StdioMcpClient | undefined;
      try {
        await runCursorPluginHost({
          home,
          path: stubPath,
          saved: {
            automem: {
              AUTOMEM_API_URL: 'http://127.0.0.1:9',
              AUTOMEM_API_KEY: 'fake-key-for-a',
            },
          },
          env: { AUTOMEM_API_URL: api.url, ...exportedKey },
        });
        // This checkout's server, with exactly the settings the published one would get.
        client = new StdioMcpClient(
          process.execPath,
          ['--import', import.meta.resolve('tsx'), path.join(ROOT, 'src/index.ts')],
          { PATH: process.env.PATH, HOME: home, ...startedWith() },
          home
        );
        await client.initialize();
        await client.request('tools/call', { name: 'recall_memory', arguments: { query: 'x' } });
        const recalls = api.requests.filter((request) => request.path.startsWith('/recall'));
        expect(recalls.map((request) => request.authorization)).toEqual([expected]);
        expect(JSON.stringify(api.requests)).not.toContain('fake-key-for-a');
      } finally {
        await client?.close();
        await api.close();
      }
    },
    HOST_TIMEOUT
  );

  // A known limit that plugins/automem/README.md warns about, not a wish.
  describe.each(['the installer', 'hand'])(
    'with automem enabled in Claude Code and a copy made by %s',
    (madeBy) => {
      const rest = { AUTOMEM_API_URL: 'http://127.0.0.1:9', AUTOMEM_API_KEY: 'fake-saved-key' };

      it.each([
        ['nothing exported', false, {}],
        ['only a bridge URL exported', true, {}],
        [
          'the API pair exported',
          false,
          { AUTOMEM_API_URL: 'http://127.0.0.1:7', AUTOMEM_API_KEY: 'fake-exported-key' },
        ],
      ])(
        'Cursor starts the server of the Claude Code copy (%s)',
        async (_label, exportBridge, pair) => {
          // The folder still holds the switching manifest that beforeEach rendered.
          enableClaudePlugin(home, pluginDir);
          if (madeBy === 'the installer') {
            const connection = { endpoint: rest.AUTOMEM_API_URL, apiKey: rest.AUTOMEM_API_KEY };
            installCursorPlugin({ homeDir: home, quiet: true, connection });
          }
          const { servers } = await runCursorPluginHost({
            home,
            path: stubPath,
            saved: madeBy === 'hand' ? { automem: rest } : {},
            env: { ...pair, ...(exportBridge ? { AUTOMEM_MCP_URL: mcpUrl } : {}) },
          });
          expect(servers.map((server) => server.identifier)).toEqual(['plugin-automem-memory']);
          expect(requests).toEqual([]);
          // No connection file, and no saved value.
          const started = startedWith();
          expect(started).toEqual({
            AUTOMEM_API_URL: '',
            AUTOMEM_API_KEY: '',
            ...pair,
            AUTOMEM_REQUIRE_API_URL: '1',
            AUTOMEM_FORM_API_URL: '',
            AUTOMEM_FORM_API_KEY: '',
          });
          expect(describeUnexpandedSettings(started).refuseCalls).toBe(
            'AUTOMEM_API_URL' in pair ? undefined : true
          );
        },
        HOST_TIMEOUT
      );
    }
  );
});
