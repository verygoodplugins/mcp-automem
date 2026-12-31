import { installedServerPackage } from '../../src/server-package.js';
/**
 * Grok host boundary: prove the config the installer writes actually produces a
 * working MCP server.
 *
 * Checking the generated TOML alone would miss the failure this integration exists to
 * prevent. Grok can load AutoMem through its Claude/Cursor compat import, which drops
 * the `AUTOMEM_*` env; the server then falls back to http://127.0.0.1:8001 and every
 * session dies with "fetch failed". So this starts a real stdio server using the
 * command and env taken *from the written config*, and drives it against the shared
 * fake AutoMem API.
 *
 * The published `npx` command is asserted rather than executed (running it would hit
 * the network); the local server stands in for the same entry point.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyGrokSetup } from '../../src/cli/grok.js';
import { enableClaudePlugin } from '../helpers/cursor-plugin-loader.js';
import {
  fakeMemoryId,
  localMcpServerCommand,
  startFakeAutoMemApi,
  StdioMcpClient,
} from '../helpers/host-smoke.js';

const REPO_ROOT = path.resolve(__dirname, '../..');

interface GrokServerEntry {
  command: string;
  args: string[];
  enabled: boolean;
  env: Record<string, string>;
}

describe('Grok real host contract', () => {
  let grokHome: string;
  let previousGrokHome: string | undefined;
  let previousApiUrl: string | undefined;
  let previousApiKey: string | undefined;
  let previousEndpoint: string | undefined;

  beforeEach(() => {
    grokHome = fs.mkdtempSync(path.join(os.tmpdir(), 'grok-host-smoke-'));
    previousGrokHome = process.env.GROK_HOME;
    previousApiUrl = process.env.AUTOMEM_API_URL;
    previousApiKey = process.env.AUTOMEM_API_KEY;
    previousEndpoint = process.env.AUTOMEM_ENDPOINT;
    process.env.GROK_HOME = grokHome;
    // A leaked real key must never reach the temp config or the assertions below.
    delete process.env.AUTOMEM_API_URL;
    delete process.env.AUTOMEM_API_KEY;
    delete process.env.AUTOMEM_ENDPOINT;
  });

  afterEach(() => {
    fs.rmSync(grokHome, { recursive: true, force: true });
    const restore = (key: string, value: string | undefined) => {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    };
    restore('GROK_HOME', previousGrokHome);
    restore('AUTOMEM_API_URL', previousApiUrl);
    restore('AUTOMEM_API_KEY', previousApiKey);
    restore('AUTOMEM_ENDPOINT', previousEndpoint);
  });

  it('starts the server from the written config and reaches AutoMem with its env', async () => {
    const fakeApi = await startFakeAutoMemApi();

    try {
      await applyGrokSetup({
        endpoint: fakeApi.url,
        apiKey: 'grok-smoke-key',
        quiet: true,
      });

      const configPath = path.join(grokHome, 'config.toml');
      const config = parseToml(fs.readFileSync(configPath, 'utf8')) as {
        mcp_servers: { memory: GrokServerEntry };
      };
      const entry = config.mcp_servers.memory;

      // The registration Grok will actually read.
      expect(entry.command).toBe('npx');
      expect(entry.args).toEqual(['-y', installedServerPackage]);
      expect(entry.enabled).toBe(true);
      // The env is the whole point: without it the server defaults to localhost:8001.
      expect(entry.env.AUTOMEM_API_URL).toBe(fakeApi.url);
      expect(entry.env.AUTOMEM_API_KEY).toBe('grok-smoke-key');
      expect(entry.env.AUTOMEM_PROCESS_TAG).toBe('grok:memory');

      const localServer = localMcpServerCommand(REPO_ROOT);
      const client = new StdioMcpClient(
        localServer.command,
        localServer.args,
        {
          ...process.env,
          // Exactly what Grok would hand the child process — nothing added.
          ...entry.env,
          AUTOMEM_PARENT_WATCHDOG_MS: '0',
          DOTENV_CONFIG_QUIET: 'true',
        },
        REPO_ROOT
      );

      try {
        await client.initialize();

        const listed = await client.request('tools/list');
        expect(listed.tools.map((tool: { name: string }) => tool.name)).toEqual([
          'store_memory',
          'recall_memory',
          'associate_memories',
          'update_memory',
          'delete_memory',
          'check_database_health',
        ]);

        // AGENTS.md's host-integration contract asks for health, recall, store, update
        // and associate against the fake API — exercising only two would let the rest
        // regress with this test still green.
        const health = await client.request('tools/call', {
          name: 'check_database_health',
          arguments: {},
        });
        expect(health.structuredContent.status).toBe('healthy');

        const recalled = await client.request('tools/call', {
          name: 'recall_memory',
          arguments: { query: 'grok smoke', limit: 1 },
        });
        expect(recalled.structuredContent.count).toBe(1);

        const stored = await client.request('tools/call', {
          name: 'store_memory',
          arguments: { content: 'grok host smoke memory', tags: ['grok-smoke'], importance: 0.6 },
        });
        expect(stored.structuredContent.memory_id).toBe(fakeMemoryId(1));

        const updated = await client.request('tools/call', {
          name: 'update_memory',
          arguments: { memory_id: fakeMemoryId(1), importance: 0.8 },
        });
        expect(updated.structuredContent.memory_id).toBe(fakeMemoryId(1));

        const associated = await client.request('tools/call', {
          name: 'associate_memories',
          arguments: {
            memory1_id: fakeMemoryId(1),
            memory2_id: fakeMemoryId(2),
            type: 'RELATES_TO',
            strength: 0.7,
          },
        });
        expect(associated.structuredContent).toBeDefined();

        // Routes, methods and payloads: the fake API accepts any body, so asserting
        // only the route would let a dropped or renamed field through.
        const find = (method: string, pathMatch: (p: string) => boolean) => {
          const request = fakeApi.requests.find((r) => r.method === method && pathMatch(r.path));
          expect(request, `no ${method} request matching`).toBeDefined();
          return request!;
        };

        expect(find('GET', (p) => p === '/health').path).toBe('/health');

        const recallParams = new URLSearchParams(
          find('GET', (p) => p.startsWith('/recall')).path.split('?')[1] ?? ''
        );
        expect(recallParams.get('query')).toBe('grok smoke');
        expect(recallParams.get('limit')).toBe('1');

        expect(find('POST', (p) => p === '/memory').body).toMatchObject({
          content: 'grok host smoke memory',
          tags: ['grok-smoke'],
          importance: 0.6,
        });
        expect(find('PATCH', (p) => p === `/memory/${fakeMemoryId(1)}`).body).toMatchObject({
          importance: 0.8,
        });
        expect(find('POST', (p) => p === '/associate').body).toMatchObject({
          memory1_id: fakeMemoryId(1),
          memory2_id: fakeMemoryId(2),
          type: 'RELATES_TO',
          strength: 0.7,
        });

        // stdio must stay clean JSON-RPC or Grok cannot parse the stream at all.
        expect(client.invalidStdoutLines).toEqual([]);
        // The config's endpoint and key are what actually got used.
        expect(fakeApi.requests.length).toBeGreaterThan(0);
        expect(
          fakeApi.requests.every(
            (request) =>
              request.authorization ===
              (request.path === '/health' ? undefined : 'Bearer grok-smoke-key')
          )
        ).toBe(true);
      } finally {
        await client.close();
      }
    } finally {
      await fakeApi.close();
    }
  }, 30_000);
});

const probeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'grok-probe-'));
const hasGrok =
  process.platform !== 'win32' &&
  spawnSync('grok', ['--version'], {
    stdio: 'ignore',
    timeout: 10_000,
    env: { PATH: process.env.PATH, HOME: probeHome, GROK_HOME: probeHome },
  }).status === 0;
fs.rmSync(probeHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

// The package shares a folder with the Claude plugin, whose .mcp.json and hooks/hooks.json
// sit at the paths Grok reads by default. That server would fall back to localhost, because
// Grok cannot fill in Claude's configuration form.
describe.skipIf(!hasGrok)('installed Grok Build plugin package', () => {
  let root: string;
  let plugin: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'grok-package-smoke-'));
    const home = path.join(root, 'grok');
    const bin = path.join(root, 'bin');
    plugin = path.join(home, 'plugins/automem');
    fs.cpSync(path.join(REPO_ROOT, 'plugins/automem'), plugin, { recursive: true });
    fs.writeFileSync(path.join(home, 'config.toml'), '[plugins]\nenabled = ["automem"]\n');
    fs.mkdirSync(path.join(root, 'project'));
    fs.mkdirSync(bin);
    // A package that does start a server must never reach the npm registry from here.
    fs.writeFileSync(path.join(bin, 'npx'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    env = {
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      HOME: root,
      GROK_HOME: home,
      TMPDIR: os.tmpdir(),
    };
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  function grok(...args: string[]): string {
    const result = spawnSync('grok', args, {
      cwd: path.join(root, 'project'),
      env,
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(result.status, `grok ${args.join(' ')}\n${result.stdout}${result.stderr}`).toBe(0);
    return result.stdout;
  }

  /** What Grok loads from one plugin. `plugins[].provides` counts files, not servers. */
  function inspect(name = 'automem') {
    type Item = { name?: string; source?: { plugin_name?: string } };
    const found = JSON.parse(grok('inspect', '--json')) as Record<
      'skills' | 'mcpServers' | 'hooks',
      Item[]
    >;
    const ours = (items: Item[]) => items.filter((item) => item.source?.plugin_name === name);
    return {
      skills: ours(found.skills)
        .map((skill) => skill.name)
        .sort(),
      servers: ours(found.mcpServers).map((server) => server.name),
      hooks: ours(found.hooks).length,
    };
  }

  it('loads the skill and commands without a server or hooks', () => {
    expect(inspect()).toEqual({
      skills: ['memory-health', 'memory-management', 'memory-recall', 'memory-store'],
      servers: [],
      hooks: 0,
    });
    expect(grok('plugin', 'validate', plugin)).toContain('Plugin manifest is valid');
  }, 60_000);

  // Without this control, the empty lists above would prove nothing.
  it('control: loads the Claude server and hooks when the Grok manifest is gone', () => {
    fs.rmSync(path.join(plugin, '.grok-plugin'), { recursive: true });
    const loaded = inspect();
    expect(loaded.servers).toEqual(['memory']);
    expect(loaded.hooks).toBeGreaterThan(0);
  }, 60_000);

  // Grok Build also loads plugins that are enabled in Claude Code, whatever its own catalog
  // offers. The Claude manifest of automem-remote would give it a server whose URL is the
  // literal text ${user_config.mcp_url}.
  describe('automem-remote enabled in Claude Code', () => {
    let remote: string;

    beforeEach(() => {
      remote = enableClaudePlugin(root, path.join(REPO_ROOT, 'plugins/automem-remote'));
    });

    it('loads the skill and commands without a server or hooks', () => {
      expect(inspect('automem-remote')).toEqual({
        skills: ['memory-health', 'memory-management', 'memory-recall', 'memory-store'],
        servers: [],
        hooks: 0,
      });
      expect(grok('plugin', 'validate', remote)).toContain('Plugin manifest is valid');
    }, 60_000);

    // Without this control, the empty lists above would prove nothing.
    it('control: loads the Claude server and hooks when the Grok manifest is gone', () => {
      fs.rmSync(path.join(remote, '.grok-plugin'), { recursive: true });
      const loaded = inspect('automem-remote');
      expect(loaded.servers).toEqual(['memory']);
      expect(loaded.hooks).toBeGreaterThan(0);
    }, 60_000);
  });

  it('offers automem only, not automem-remote', () => {
    const marketplace = path.join(root, 'marketplace');
    for (const entry of ['.claude-plugin', '.cursor-plugin', '.grok-plugin', 'plugins']) {
      fs.cpSync(path.join(REPO_ROOT, entry), path.join(marketplace, entry), { recursive: true });
    }
    // The copy in the plugins folder would hide the one the marketplace offers.
    fs.rmSync(plugin, { recursive: true });
    grok('plugin', 'marketplace', 'add', marketplace);
    const offered = JSON.parse(grok('plugin', 'list', '--json', '--available')) as Array<{
      name: string;
      marketplace?: string;
    }>;
    expect(
      offered.filter((entry) => entry.marketplace === 'marketplace').map((entry) => entry.name)
    ).toEqual(['automem']);
  }, 60_000);
});
