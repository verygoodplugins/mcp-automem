import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { startFakeBridge, type FakeBridgeOptions } from '../../tests/helpers/fake-bridge.js';
import { verifyBridgeRecall } from './bridge-verify.js';

const WRONG_TOKEN = 'fake-wrong-token';
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

async function fakeBridge(options?: FakeBridgeOptions) {
  const bridge = await startFakeBridge(options);
  cleanups.push(() => bridge.close());
  return bridge;
}

/** A bridge that answers each MCP method with what `answers` holds, or never. */
async function scriptedBridge(answers: Record<string, unknown>, status = 200): Promise<string> {
  const server = http.createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += String(chunk);
    const message = text ? JSON.parse(text) : {};
    if (status !== 200) {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `refused ${String(req.headers['x-api-key'])}` }));
    } else if (message.id === undefined) res.writeHead(req.method === 'POST' ? 202 : 405).end();
    else if (message.method in answers) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: answers[message.method] }));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanups.push(async () => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
}

const HANDSHAKE = {
  initialize: {
    protocolVersion: '2025-06-18',
    capabilities: { tools: {} },
    serverInfo: { name: 'scripted', version: '1' },
  },
  'tools/list': { tools: [] },
};

/** The result is printed as it is, so no failure may hand the token back in it. */
async function expectUnreachable(params: Parameters<typeof verifyBridgeRecall>[0]) {
  const result = await verifyBridgeRecall(params);
  expect(result).toMatchObject({ ok: false, reason: 'unreachable' });
  expect(JSON.stringify(result)).not.toContain(params.token);
}

describe('verifyBridgeRecall', () => {
  it.each([
    ['full', false],
    ['0.17', true],
  ] as const)('recalls through a %s bridge, gap %s', async (tools, hasGap) => {
    const bridge = await fakeBridge({ auth: 'header-only', tools });
    expect(await verifyBridgeRecall(bridge)).toEqual({ ok: true, hasGap });
    expect(
      bridge.requests.find((r) => (r.body as any)?.method === 'tools/call')?.body
    ).toMatchObject({
      params: { name: 'recall_memory', arguments: { query: 'automem', limit: 1 } },
    });
    for (const { headers, path } of bridge.requests) {
      expect(path).toBe('/mcp');
      expect(headers['x-api-key']).toBe(bridge.token);
      expect(headers.authorization).toBeUndefined();
    }
  });

  it('fails on a wrong token although initialize and tools/list succeed', async () => {
    const { mcpUrl, requests } = await fakeBridge();
    const result = await verifyBridgeRecall({ mcpUrl, token: WRONG_TOKEN });
    expect(result).toMatchObject({ ok: false, reason: 'token-rejected' });
    expect(JSON.stringify(result)).not.toContain(WRONG_TOKEN);
    expect(requests.map((r) => (r.body as any)?.method)).toContain('tools/list');
  });

  it.each([401, 403])('reports a %i at initialize as a rejected token', async (status) => {
    const mcpUrl = await scriptedBridge({}, status);
    const result = await verifyBridgeRecall({ mcpUrl, token: WRONG_TOKEN });
    expect(result).toMatchObject({ ok: false, reason: 'token-rejected' });
    expect(JSON.stringify(result)).not.toContain(WRONG_TOKEN);
  });

  it('does not blame the token when the AutoMem server behind the bridge is down', async () => {
    const mcpUrl = await scriptedBridge({
      ...HANDSHAKE,
      'tools/call': {
        isError: true,
        content: [
          {
            type: 'text',
            text: 'AutoMem service is temporarily unavailable (HTTP 503). Please retry. (request_id: fake)',
          },
        ],
      },
    });
    expect(await verifyBridgeRecall({ mcpUrl, token: 'fake-token' })).toEqual({
      ok: false,
      reason: 'unreachable',
      message: expect.stringContaining('test recall failed'),
    });
  });

  it('never follows a redirect with the token', async () => {
    const other = await fakeBridge();
    const bridge = await fakeBridge({ redirectMcpTo: other.mcpUrl });
    await expectUnreachable(bridge);
    expect(other.requests).toEqual([]);
  });

  it('reports a closed port as unreachable', async () => {
    const bridge = await startFakeBridge();
    await bridge.close();
    await expectUnreachable(bridge);
  });

  it.each([500, 502, 503])('reports a %i that repeats the token as unreachable', async (status) => {
    const mcpUrl = await scriptedBridge({}, status);
    await expectUnreachable({ mcpUrl, token: WRONG_TOKEN });
  });

  it('gives up when the recall never answers', async () => {
    const mcpUrl = await scriptedBridge(HANDSHAKE);
    const started = Date.now();
    await expectUnreachable({ mcpUrl, token: 'fake-token', timeoutMs: 700 });
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('refuses a token that cannot be a header, without sending or repeating it', async () => {
    const bridge = await fakeBridge();
    const result = await verifyBridgeRecall({ mcpUrl: bridge.mcpUrl, token: 'fake\nsecond-line' });
    expect(result).toMatchObject({ ok: false, reason: 'token-rejected' });
    expect(JSON.stringify(result)).not.toContain('second-line');
    expect(bridge.requests).toEqual([]);
  });

  it('refuses to send the token over plain http to another machine', async () => {
    await expect(
      verifyBridgeRecall({ mcpUrl: 'http://b.example/mcp', token: 'fake-token' })
    ).rejects.toThrow(/https/);
  });
});
