import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { startFakeBridge, type FakeBridgeOptions } from '../../tests/helpers/fake-bridge.js';
import { startFakeAutoMemApi } from '../../tests/helpers/host-smoke.js';
import { checkMcpBridge, readBridgeHint } from './bridge-check.js';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

async function fakeBridge(options?: FakeBridgeOptions) {
  const bridge = await startFakeBridge(options);
  cleanups.push(() => bridge.close());
  return bridge;
}

/** A server for answers that the fake bridge does not give. Returns its origin. */
async function serve(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanups.push(async () => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const INITIALIZED = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'x' } },
});

/** /health says `ok`; POST <prefix>/mcp answers with `onInitialize`. */
const openServer =
  (onInitialize: http.RequestListener, prefix = ''): http.RequestListener =>
  (req, res) => {
    if (req.url === `${prefix}/health`) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"status":"ok"}');
    } else if (req.url === `${prefix}/mcp` && req.method === 'POST') onInitialize(req, res);
    else res.writeHead(404).end('<html></html>');
  };

describe('checkMcpBridge', () => {
  it.each([
    [{ auth: 'oauth' }, 'oauth'],
    [{ auth: 'header-only' }, 'header-only'],
    [{ auth: 'open' }, 'open'],
    [{ auth: 'open', oldHealth: true }, 'open'],
    [{ auth: 'header-only', oldHealth: true }, 'header-only'],
  ] as const)('classifies %j as %s without a credential', async (options, status) => {
    const bridge = await fakeBridge(options);
    expect(await checkMcpBridge(bridge.mcpUrl)).toEqual({ status, mcpUrl: bridge.mcpUrl });
    expect(bridge.requests.some((request) => request.method === 'POST')).toBe(true);
    for (const { headers, path } of bridge.requests) {
      expect(headers.authorization).toBeUndefined();
      expect(headers['x-api-key']).toBeUndefined();
      expect(path).not.toContain('?');
    }
  });

  it('finds a REST API given as a bridge URL, and sends it no initialize', async () => {
    const api = await startFakeAutoMemApi();
    cleanups.push(() => api.close());
    expect((await checkMcpBridge(api.url)).status).toBe('rest-api');
    expect(api.requests.map((request) => request.method)).toEqual(['GET']);
  });

  it('finds a REST API that has no token configured', async () => {
    const origin = await serve((_req, res) => {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end('{"status":"error","code":503,"message":"API token not configured"}');
    });
    expect((await checkMcpBridge(origin)).status).toBe('rest-api');
  });

  it('reports a closed port as unreachable', async () => {
    const bridge = await startFakeBridge();
    await bridge.close();
    expect((await checkMcpBridge(bridge.mcpUrl)).status).toBe('unreachable');
  });

  // A hosted service that is still booting: its platform answers for it.
  it.each([
    ['JSON', 'application/json', '{"status":"error","message":"Application failed to respond"}'],
    ['HTML', 'text/html', '<html>Bad gateway</html>'],
  ])('reports a 502 with a body in %s as unreachable', async (_name, type, body) => {
    const origin = await serve((_req, res) => {
      res.writeHead(502, { 'Content-Type': type }).end(body);
    });
    expect((await checkMcpBridge(origin)).status).toBe('unreachable');
  });

  it.each([
    ['another service', '{"status":"ok"}'],
    ['a web page', '<html></html>'],
  ])('reports %s as not a bridge', async (_name, body) => {
    const origin = await serve((req, res) => {
      res.writeHead(req.url === '/health' ? 200 : 404).end(body);
    });
    expect((await checkMcpBridge(origin)).status).toBe('not-a-bridge');
  });

  it('does not follow a redirect of /mcp to an open bridge elsewhere', async () => {
    const other = await fakeBridge({ auth: 'open' });
    const bridge = await fakeBridge({ auth: 'header-only', redirectMcpTo: other.mcpUrl });
    expect((await checkMcpBridge(bridge.mcpUrl)).status).toBe('not-a-bridge');
    expect(other.requests).toEqual([]);
  });

  it('finds an open bridge that keeps its event stream open after the answer', async () => {
    const origin = await serve(
      openServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(': ping\nid: 1\ndata:\n\nevent: message\r\ndata: ');
        // The answer arrives in pieces.
        res.write(INITIALIZED.slice(0, 20));
        setTimeout(() => res.write(`${INITIALIZED.slice(20)}\r\n\r\n`), 20);
      })
    );
    const started = Date.now();
    expect((await checkMcpBridge(origin)).status).toBe('open');
    expect(Date.now() - started).toBeLessThan(2_500);
  });

  /** Printed over several lines, each of which is a `data:` line of the same event. */
  const SPREAD = JSON.stringify(JSON.parse(INITIALIZED), null, 2).replace(/^/gm, 'data: ');
  const inCrlf = `event: message\r\n${SPREAD.replaceAll('\n', '\r\n')}\r\n\r\n`;
  const middle = inCrlf.indexOf('serverInfo') + 3;
  const lineEnd = inCrlf.indexOf('\r\n', middle) + 1;

  it.each<[string, string[], boolean]>([
    ['with a blank line at the end', [`event: message\n${SPREAD}\n\n`], true],
    ['without one', [`event: message\n${SPREAD}`], true],
    ['on a stream that stays open', [`: ping\n\n${SPREAD}\n\n`], false],
    [
      'with CRLF, cut inside a line and inside a line end',
      [inCrlf.slice(0, middle), inCrlf.slice(middle, lineEnd), inCrlf.slice(lineEnd)],
      false,
    ],
  ])('finds an open bridge whose answer has several data lines: %s', async (_name, parts, ends) => {
    const origin = await serve(
      openServer(async (_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        for (const part of parts) {
          res.write(part);
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        if (ends) res.end();
      })
    );
    expect((await checkMcpBridge(origin, { timeoutMs: 2_000 })).status).toBe('open');
  });

  it('does not join the data of two events', async () => {
    const origin = await serve(
      openServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end(`${SPREAD.split('\n').join('\n\n')}\n\n`);
      })
    );
    expect((await checkMcpBridge(origin)).status).toBe('not-a-bridge');
  });

  it('finds an open bridge whose /health fails', async () => {
    const origin = await serve((req, res) => {
      if (req.method === 'POST') res.end(INITIALIZED);
      else res.writeHead(500).end('{}');
    });
    expect((await checkMcpBridge(origin)).status).toBe('open');
  });

  it('finds an open bridge below a path', async () => {
    const origin = await serve(openServer((_req, res) => res.end(INITIALIZED), '/memory'));
    expect(await checkMcpBridge(`${origin}/memory`)).toEqual({
      status: 'open',
      mcpUrl: `${origin}/memory/mcp`,
    });
  });

  it('gives up on an event stream that never ends', async () => {
    const origin = await serve(
      openServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const timer = setInterval(() => res.write(': ping\n\n'), 50);
        res.on('close', () => clearInterval(timer));
      })
    );
    const started = Date.now();
    expect((await checkMcpBridge(origin, { timeoutMs: 500 })).status).toBe('unreachable');
    expect(Date.now() - started).toBeLessThan(8_000);
  });

  /** A bridge of 0.16 and older: /health alone calls it header-only. */
  const oldBridge = (onInitialize: http.RequestListener) =>
    serve((req, res) => {
      if (req.url === '/health') res.end('{"status":"healthy","transports":["sse"]}');
      else onInitialize(req, res);
    });

  it('waits for a slow open bridge', async () => {
    const origin = await oldBridge((_req, res) => {
      setTimeout(() => res.end(INITIALIZED), 3_500);
    });
    expect((await checkMcpBridge(origin)).status).toBe('open');
  });

  it.each<[string, http.RequestListener]>([
    ['never answers', () => {}],
    ['drops the connection', (req) => req.socket.destroy()],
    [
      'drops it in the middle of the answer',
      (req, res) => {
        res.writeHead(200, { 'Content-Length': '500' }).write(INITIALIZED.slice(0, 20));
        setTimeout(() => req.socket.destroy(), 50);
      },
    ],
    ['has a gateway answer for it', (_req, res) => res.writeHead(504).end()],
    ['is too busy to say', (_req, res) => res.writeHead(429).end()],
  ])('does not call a bridge safe when it %s', async (_name, onInitialize) => {
    const origin = await oldBridge(onInitialize);
    const { status } = await checkMcpBridge(origin, { timeoutMs: 800 });
    expect(status).toBe('unreachable');
  });

  it('stops reading an answer that is far too long', async () => {
    let sent = 0;
    const origin = await serve(
      openServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        const more = () => {
          while (!res.destroyed && res.write('x'.repeat(65_536))) sent += 65_536;
        };
        res.on('drain', more);
        more();
      })
    );
    expect((await checkMcpBridge(origin)).status).toBe('not-a-bridge');
    expect(sent).toBeLessThan(50_000_000);
  });

  it('refuses an unsafe URL before any request', async () => {
    const fetchFn = async () => {
      throw new Error('sent a request');
    };
    await expect(checkMcpBridge('http://b.example/mcp', { fetchFn })).rejects.toThrow(/https/);
  });
});

describe('readBridgeHint', () => {
  it('returns the bridge that a REST API names in its /health', () => {
    expect(readBridgeHint({ status: 'healthy', mcp_url: 'https://b.example/mcp' })).toBe(
      'https://b.example/mcp'
    );
  });

  it.each([
    [{}],
    [{ mcp_url: 'http://b.example/mcp' }],
    [{ mcp_url: 'http://localhost:8080/mcp' }],
    [{ mcp_url: 'https://b.example/mcp?token=fake' }],
    [{ mcp_url: 'nonsense' }],
    [{ mcp_url: ['https://b.example/mcp'] }],
    [{ mcp_url: null }],
  ])('ignores %j', (health) => {
    expect(readBridgeHint(health)).toBeUndefined();
  });
});
