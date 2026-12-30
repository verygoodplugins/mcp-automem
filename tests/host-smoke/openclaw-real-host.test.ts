/**
 * The installed OpenClaw, set up by our installer in a temporary home.
 *
 * OpenClaw does not speak stdio MCP with AutoMem: it loads dist/openclaw-plugin-package in its own
 * process. Only OpenClaw shows whether it accepts that package and gives its tools to the agent.
 * The agent turn is a real one with a fake model provider, so nothing leaves this machine.
 * What needs no OpenClaw is tested in src/openclaw-plugin.test.ts.
 */

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HOST_SMOKE_SPECS } from '../helpers/host-specs.js';
import {
  type FakeAutoMemApi,
  fakeMemoryId,
  hasHostCli,
  hostCliEnv,
  localMcpServerCommand,
  startFakeAutoMemApi,
} from '../helpers/host-smoke.js';

const REPO_ROOT = path.resolve(__dirname, '../..');
const PACKAGE = path.join(REPO_ROOT, 'dist/openclaw-plugin-package');
const hasOpenClaw = process.platform !== 'win32' && hasHostCli('openclaw');
const TOOLS = HOST_SMOKE_SPECS.find((spec) => spec.host === 'openclaw')!.expectedToolNames;
const KEY = 'openclaw-smoke-key';

type ModelRequest = {
  messages: Array<{ role: string; content: unknown }>;
  tools: Array<{ function: { name: string } }>;
};

/** A model that calls these tools in its first answer, and then ends the turn. */
async function startFakeModel(calls: Array<[name: string, args: unknown]>) {
  const requests: ModelRequest[] = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (!req.url?.endsWith('/chat/completions')) {
      res.end('{"data":[]}');
      return;
    }
    requests.push(JSON.parse(body));
    const first = requests.length === 1;
    const delta = first
      ? {
          role: 'assistant',
          tool_calls: calls.map(([name, args], index) => ({
            index,
            id: `call_${index}`,
            type: 'function',
            function: { name, arguments: JSON.stringify(args) },
          })),
        }
      : { role: 'assistant', content: 'Fake answer.' };
    const chunk = (part: object, finish_reason: string | null) =>
      `data: ${JSON.stringify({ id: 'fake', object: 'chat.completion.chunk', created: 1, model: 'fake', choices: [{ index: 0, delta: part, finish_reason }] })}\n\n`;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(`${chunk(delta, null)}${chunk({}, first ? 'tool_calls' : 'stop')}data: [DONE]\n\n`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    requests,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

describe.skipIf(!hasOpenClaw)('installed OpenClaw', () => {
  let home: string;
  let api: FakeAutoMemApi;

  beforeEach(async () => {
    expect(fs.existsSync(PACKAGE), 'Run `npm run build` first.').toBe(true);
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-openclaw-smoke-'));
    api = await startFakeAutoMemApi();
  });

  afterEach(async () => {
    await api.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  /** Not spawnSync: the fake servers answer from this process. */
  async function run(command: string, args: string[]) {
    const child = spawn(command, args, {
      cwd: home,
      env: hostCliEnv(home, { DO_NOT_TRACK: '1', OPENCLAW_NO_AUTO_UPDATE: '1' }),
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60_000,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    const [status] = await once(child, 'close');
    return { status, stdout, output: stdout + stderr };
  }

  async function openclaw(...args: string[]): Promise<string> {
    const { status, stdout, output } = await run('openclaw', args);
    expect(status, `openclaw ${args.join(' ')}\n${output}`).toBe(0);
    return stdout;
  }

  function install(...flags: string[]) {
    const { command, args } = localMcpServerCommand(REPO_ROOT);
    const server = ['--endpoint', api.url, '--api-key', KEY];
    const setup = ['openclaw', '--scope', 'shared', '--name', 'acme-api', ...server, ...flags];
    return run(command, [...args, ...setup]);
  }

  const configPath = () => path.join(home, '.openclaw', 'openclaw.json');
  const readConfig = () => JSON.parse(fs.readFileSync(configPath(), 'utf8'));
  const extension = () => path.join(home, '.openclaw', 'extensions', 'automem');

  it('installs nothing without a terminal until the user approves the plugin', async () => {
    const { status, output } = await install();
    expect(status, output).toBe(1);
    expect(output).toContain('needs a terminal or --accept-capabilities');
    expect(output).not.toContain(KEY);
    expect(fs.existsSync(extension())).toBe(false);
  }, 60_000);

  it('gives the agent the AutoMem tools, the policy and a recall, and runs every tool', async () => {
    const installed = await install('--accept-capabilities');
    expect(installed.status, installed.output).toBe(0);
    expect(installed.output).not.toContain(KEY);

    const memory_id = fakeMemoryId(1);
    const stored = { content: 'openclaw host smoke memory', tags: ['openclaw-smoke'] };
    const pair = { memory1_id: memory_id, memory2_id: fakeMemoryId(2) };
    const association = { ...pair, type: 'RELATES_TO', strength: 0.7 };
    const calls: Array<[string, unknown]> = [
      ['automem_check_health', {}],
      ['automem_recall_memory', { query: 'openclaw smoke', limit: 1 }],
      ['automem_store_memory', { ...stored, importance: 0.6 }],
      ['automem_update_memory', { memory_id, tags: [] }],
      ['automem_associate_memories', association],
      ['automem_delete_memory', { memory_id }],
    ];
    expect(calls.map(([name]) => name).sort()).toEqual(TOOLS);
    const model = await startFakeModel(calls);
    try {
      const config = readConfig();
      const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
      const limits = { contextWindow: 196_608, maxTokens: 8192 };
      const models = [
        { id: 'fake', name: 'Fake', reasoning: false, input: ['text'], cost, ...limits },
      ];
      const { baseUrl } = model;
      const fake = { baseUrl, apiKey: 'test-only', api: 'openai-completions', models };
      config.models = { providers: { fake } };
      config.agents ??= {};
      config.agents.defaults = { ...config.agents.defaults, model: { primary: 'fake/fake' } };
      // By default the model finds plugin tools with a search. This sends it their names.
      config.tools.toolSearch = false;
      fs.writeFileSync(configPath(), JSON.stringify(config));

      const before = api.requests.length;
      const prompt = 'Remember what the AutoMem smoke test needs, please.';
      await openclaw('agent', '--local', '--agent', 'main', '--message', prompt, '--json');

      const [first, second] = model.requests;
      const names = first.tools.map((tool) => tool.function.name);
      expect(new Set(names).size).toBe(names.length);
      expect(names.filter((name) => name.startsWith('automem_')).sort()).toEqual(TOOLS);
      // From the plugin's hook, which OpenClaw blocks without access to the conversation.
      const sent = JSON.stringify(first.messages);
      expect(sent).toContain('<automem-policy>');
      expect(sent).toContain('remembered host smoke detail (preference)');
      expect(sent).not.toContain(KEY);
      expect(second.messages.filter(({ role }) => role === 'tool')).toHaveLength(calls.length);

      const requests = api.requests.slice(before);
      const sentTo = (method: string, route: string) =>
        requests.filter((request) => request.method === method && request.path === route);
      expect(sentTo('GET', '/health')).not.toHaveLength(0);
      expect(
        requests
          .filter(({ path: route }) => route.startsWith('/recall'))
          .map(({ path: route }) => new URLSearchParams(route.split('?')[1]))
          .filter((params) => params.get('query') === 'openclaw smoke')
          .map((params) => params.get('limit'))
      ).toEqual(['1']);
      expect(sentTo('POST', '/memory').map(({ body }) => body)).toEqual([
        expect.objectContaining({ ...stored, tags: ['acme-api', 'openclaw-smoke'] }),
      ]);
      expect(sentTo('PATCH', `/memory/${memory_id}`).map(({ body }) => body)).toEqual([
        { tags: [] },
      ]);
      expect(sentTo('POST', '/associate').map(({ body }) => body)).toEqual([
        expect.objectContaining(association),
      ]);
      expect(sentTo('DELETE', `/memory/${memory_id}`)).toHaveLength(1);
      for (const { path: route, authorization } of requests)
        expect(authorization, route).toBe(route === '/health' ? undefined : `Bearer ${KEY}`);
    } finally {
      model.close();
    }
  }, 120_000);

  it('loads the plugin without an error and removes it with its key', async () => {
    const installed = await install('--accept-capabilities');
    expect(installed.status, installed.output).toBe(0);
    const inspect = ['plugins', 'inspect', 'automem', '--runtime', '--json'];
    const { plugin, diagnostics } = JSON.parse(await openclaw(...inspect));
    expect(plugin.status).toBe('loaded');
    expect([...plugin.toolNames].sort()).toEqual(TOOLS);
    expect(diagnostics.filter(({ level }: { level: string }) => level === 'error')).toEqual([]);
    expect(readConfig().plugins.entries.automem.config.apiKey).toBe(KEY);

    // The way that INSTALLATION.md names. OpenClaw has no uninstall in our own CLI.
    await openclaw('plugins', 'uninstall', 'automem', '--force');
    expect(fs.existsSync(extension())).toBe(false);
    expect(fs.readFileSync(configPath(), 'utf8')).not.toContain(KEY);
  }, 60_000);
});
