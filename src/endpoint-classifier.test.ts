import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AutoMemClient } from './automem-client.js';
import { verifyAutoMemEndpoint } from './cli/install.js';
import {
  bearerAuthorization,
  classifyAutoMemEndpoint,
  describeInvalidApiUrl,
  toBaseUrl,
  type EndpointFetch,
} from './endpoint-classifier.js';

const ORIGIN = 'https://host.example';
const KEY = 'fake-test-key';
const REST_HEALTH = { status: 'healthy', falkordb: 'connected', qdrant: 'connected' };
const RESOURCE_METADATA = `${ORIGIN}/.well-known/oauth-protected-resource/mcp`;

type Seen = { url: string; headers: Record<string, string>; redirect?: string };
type Route = { status?: number; body?: unknown; headers?: Record<string, string>; html?: boolean };

/** Records every request; unknown paths answer an HTML 404, as Express does. */
function host(routes: Record<string, Route>): { fetchFn: EndpointFetch; seen: Seen[] } {
  const seen: Seen[] = [];
  const fetchFn: EndpointFetch = async (url, init) => {
    seen.push({
      url,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      redirect: init?.redirect,
    });
    const route = routes[new URL(url).pathname] ?? { status: 404, html: true };
    return new Response(route.html ? '<html></html>' : JSON.stringify(route.body ?? {}), {
      status: route.status ?? 200,
      headers: route.headers,
    });
  };
  return { fetchFn, seen };
}

const paths = (seen: Seen[]) => seen.map((request) => new URL(request.url).pathname);

function expectNoCredential(seen: Seen[]) {
  for (const { url, headers } of seen) {
    expect(Object.keys(headers)).not.toContain('authorization');
    expect(Object.keys(headers)).not.toContain('x-api-key');
    expect(JSON.stringify({ url, headers })).not.toContain(KEY);
  }
}

/** Never answers `path` until the caller gives up, as a stalled server does. */
function hangUntilAborted(inner: typeof fetch, path: string): typeof fetch {
  return (url, init) =>
    String(url).endsWith(path)
      ? new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError'))
          );
        })
      : inner(url, init);
}

const HOSTS = {
  bridgeWithOAuth: {
    '/health': { body: { status: 'ok' } },
    '/.well-known/oauth-protected-resource/mcp': { body: { resource: `${ORIGIN}/mcp` } },
  },
  bridgeBehindAnotherPublicUrl: {
    '/health': { body: { status: 'degraded' } },
    '/.well-known/oauth-protected-resource/mcp': {
      body: { resource: 'https://canonical.example/mcp' },
    },
    '/mcp': {
      status: 401,
      body: { error: 'Missing API token (use Authorization: Bearer or X-API-Key)' },
      headers: { 'WWW-Authenticate': `Bearer resource_metadata="${RESOURCE_METADATA}"` },
    },
  },
  bridgeWithoutOAuth: {
    '/health': { body: { status: 'ok' } },
    '/mcp': {
      status: 401,
      body: { error: 'Missing API token (use Authorization: Bearer or X-API-Key)' },
    },
  },
  olderBridge: {
    '/health': { body: { status: 'healthy', transports: ['sse'], endpoints: { sse: '/mcp/sse' } } },
  },
  tokenlessRest: {
    '/health': {
      status: 503,
      body: { status: 'error', code: 503, message: 'API token not configured' },
    },
  },
  unrelatedService: { '/health': { body: { status: 'ok' } } },
  authWall: { '/health': { body: { status: 'ok' } }, '/mcp': { status: 401, body: {} } },
  redirectingService: {
    '/health': { body: { status: 'ok' } },
    '/.well-known/oauth-protected-resource/mcp': {
      status: 302,
      headers: { Location: 'https://elsewhere.example/' },
    },
    '/mcp': { status: 307, headers: { Location: 'https://elsewhere.example/mcp' } },
  },
} satisfies Record<string, Record<string, Route>>;

const INVALID_URLS = [
  `${ORIGIN}?api_key=${KEY}`,
  `${ORIGIN}/#${KEY}`,
  `https://user:${KEY}@host.example`,
  `https://${KEY}@host.example/mcp`,
  // Parsed as the scheme `user:`, not as a user name.
  `user:${KEY}@host.example`,
  `not a url ${KEY}`,
];

describe('describeInvalidApiUrl and bearerAuthorization', () => {
  it('names the problem and never the value', () => {
    for (const url of [...INVALID_URLS, `${ORIGIN}/mcp?api_key=${KEY}`]) {
      expect(describeInvalidApiUrl(url)).toMatch(/^The AutoMem API URL (must not|is not)/);
      expect(describeInvalidApiUrl(url)).not.toContain(KEY);
      expect(toBaseUrl(url)).not.toContain(KEY);
    }
    expect(describeInvalidApiUrl(`${ORIGIN}/mcp?api_key=${KEY}`)).toContain('MCP bridge');
    for (const url of [ORIGIN, `${ORIGIN}/pre//`, 'http://127.0.0.1:8001/', `${ORIGIN}/mcp`]) {
      expect(describeInvalidApiUrl(url)).toBeUndefined();
    }
  });

  it.each(['\n', '\r', '\t', '\0', '\u007f', '\u0085', '\u0100', '\u{1f511}'])(
    'refuses a key containing %j',
    (char) => {
      const attempt = () => bearerAuthorization(`fake${char}key`);
      expect(attempt).toThrow('AUTOMEM_API_KEY contains a line break or another character');
      expect(attempt).not.toThrow(/fake|key$/);
    }
  );

  it('ignores whitespace around a key, as fetch does', () => {
    expect(bearerAuthorization('fake-key\n')).toBe('Bearer fake-key');
    expect(bearerAuthorization('cl\u00e9')).toBe('Bearer cl\u00e9');
  });
});

describe('classifyAutoMemEndpoint', () => {
  it.each([
    ['0.17', { ...REST_HEALTH, original_text_index: 'ready' }],
    ['0.16', { ...REST_HEALTH, status: 'degraded', qdrant: 'disconnected' }],
  ])('recognizes a %s REST API from /health alone', async (_version, body) => {
    const { fetchFn, seen } = host({ '/health': { body } });
    expect(await classifyAutoMemEndpoint(`${ORIGIN}/`, { fetchFn })).toEqual({
      kind: 'rest-api',
      health: body,
    });
    expect(paths(seen)).toEqual(['/health']);
  });

  it('tells a REST API with no token from an ordinary 503', async () => {
    const tokenless = host(HOSTS.tokenlessRest);
    expect(await classifyAutoMemEndpoint(ORIGIN, tokenless)).toEqual({ kind: 'rest-api-no-token' });
    expect(paths(tokenless.seen)).toEqual(['/health']);

    const booting = host({ '/health': { status: 503, body: { message: 'Service Unavailable' } } });
    expect(await classifyAutoMemEndpoint(ORIGIN, booting)).toMatchObject({
      kind: 'unknown',
      reason: 'http-error',
      httpStatus: 503,
    });
    expect(paths(booting.seen)).toEqual(['/health']);
  });

  it.each([
    ['protected-resource metadata', HOSTS.bridgeWithOAuth, true],
    ['the 401 challenge', HOSTS.bridgeBehindAnotherPublicUrl, true],
    ['a 401 without a challenge', HOSTS.bridgeWithoutOAuth, false],
    ['the older /health payload', HOSTS.olderBridge, false],
  ])('recognizes a bridge from %s', async (_signal, routes, oauth) => {
    const { fetchFn, seen } = host(routes);
    expect(await classifyAutoMemEndpoint(ORIGIN, { fetchFn })).toEqual({
      kind: 'mcp-bridge',
      oauth,
      mcpUrl: `${ORIGIN}/mcp`,
    });
    expectNoCredential(seen);
  });

  it('accepts the /mcp URL of a bridge and drops its query', async () => {
    const { fetchFn, seen } = host(HOSTS.bridgeWithOAuth);
    const result = await classifyAutoMemEndpoint(`${ORIGIN}/mcp?api_key=${KEY}`, { fetchFn });
    expect(result).toMatchObject({ kind: 'mcp-bridge', oauth: true });
    expectNoCredential(seen);
  });

  it.each([
    ['an unrelated service', HOSTS.unrelatedService],
    ['an auth wall', HOSTS.authWall],
    ['a service that redirects the probes', HOSTS.redirectingService],
  ])('does not call %s a bridge', async (_label, routes) => {
    const { fetchFn, seen } = host(routes);
    expect(await classifyAutoMemEndpoint(ORIGIN, { fetchFn })).toMatchObject({
      kind: 'unknown',
      reason: 'not-automem',
    });
    expect(seen.slice(1).map((request) => request.redirect)).toEqual(['manual', 'manual']);
    expect(seen.every((request) => new URL(request.url).origin === ORIGIN)).toBe(true);
  });

  it('does not credit a host with a /health that another origin answered', async () => {
    const fetchFn: EndpointFetch = async () => ({
      ok: true,
      status: 200,
      url: 'https://elsewhere.example/health',
      json: async () => REST_HEALTH,
    });
    expect(await classifyAutoMemEndpoint(ORIGIN, { fetchFn })).toMatchObject({
      kind: 'unknown',
      reason: 'redirected',
      redirectOrigin: 'https://elsewhere.example',
    });
  });

  it.each(INVALID_URLS)('refuses %s without a request or a copy of it', async (url) => {
    const { fetchFn, seen } = host({ '/health': { body: REST_HEALTH } });
    const result = await classifyAutoMemEndpoint(url, { fetchFn });
    expect(result.kind).toBe('invalid-url');
    expect(JSON.stringify(result)).not.toContain(KEY);
    expect(seen).toEqual([]);
  });

  it('builds /health on the same base as every other request', async () => {
    const { fetchFn, seen } = host({ '/pre/health': { body: REST_HEALTH } });
    expect(await classifyAutoMemEndpoint(`${ORIGIN}/pre//`, { fetchFn })).toMatchObject({
      kind: 'rest-api',
    });
    expect(seen[0].url).toBe(`${toBaseUrl(`${ORIGIN}/pre//`)}/health`);
  });

  it('reports a host that does not answer', async () => {
    const error = new TypeError('fetch failed');
    expect(
      await classifyAutoMemEndpoint(ORIGIN, {
        fetchFn: async () => {
          throw error;
        },
      })
    ).toEqual({ kind: 'unreachable', error });
  });

  it('gives up on a hanging bridge probe', async () => {
    vi.useFakeTimers();
    try {
      const pending = classifyAutoMemEndpoint(ORIGIN, {
        fetchFn: async (url) =>
          url.endsWith('/health')
            ? { ok: true, status: 200, json: async () => ({ status: 'ok' }) }
            : new Promise<never>(() => {}),
      });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await pending).toMatchObject({ kind: 'unknown', reason: 'not-automem' });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a base URL with a path', () => {
  const API = `${ORIGIN}/api`;
  const WELL_KNOWN = '/.well-known/oauth-protected-resource';
  // What the bridge at the root answers. It serves its metadata for every path
  // below the well-known prefix, and always names its own /mcp.
  const rootBridge = {
    '/mcp': HOSTS.bridgeBehindAnotherPublicUrl['/mcp'],
    [`${WELL_KNOWN}/mcp`]: { body: { resource: `${ORIGIN}/mcp` } },
    [`${WELL_KNOWN}/api/mcp`]: { body: { resource: `${ORIGIN}/mcp` } },
  } satisfies Record<string, Route>;

  it.each<[string, Route, string]>([
    ['is refused', { status: 401, body: {} }, 'http-error'],
    ['is blocked', { status: 403, html: true }, 'http-error'],
    ['shows no databases', { body: { status: 'ok' } }, 'not-automem'],
  ])('is not taken for a bridge at the root when its /health %s', async (_name, health, reason) => {
    const { fetchFn, seen } = host({ ...rootBridge, '/api/health': health });
    expect(await classifyAutoMemEndpoint(`${API}/`, { fetchFn })).toMatchObject({
      kind: 'unknown',
      reason,
    });
    expect(paths(seen)).toEqual(['/api/health', `${WELL_KNOWN}/api/mcp`, '/api/mcp']);
  });

  it.each<[string, Record<string, Route>, boolean]>([
    ['its metadata', { [`${WELL_KNOWN}/api/mcp`]: { body: { resource: `${API}/mcp` } } }, true],
    // A proxy that strips the path: the bridge itself knows only its origin.
    [
      'the 401 on its /mcp',
      { ...rootBridge, '/api/mcp': HOSTS.bridgeBehindAnotherPublicUrl['/mcp'] },
      true,
    ],
    ['a 401 without a challenge', { '/api/mcp': HOSTS.bridgeWithoutOAuth['/mcp'] }, false],
    ['the older /health payload', { '/api/health': HOSTS.olderBridge['/health'] }, false],
  ])('finds the bridge below that path from %s', async (_name, routes, oauth) => {
    for (const url of [API, `${API}//`, `${API}/mcp`, `${API}/mcp/sse/`]) {
      const { fetchFn, seen } = host({ '/api/health': { body: { status: 'ok' } }, ...routes });
      expect(await classifyAutoMemEndpoint(url, { fetchFn })).toEqual({
        kind: 'mcp-bridge',
        oauth,
        mcpUrl: `${API}/mcp`,
      });
      expectNoCredential(seen);
    }
  });

  it('lets keyed calls through to the API next to a bridge', async () => {
    const { fetchFn } = host({
      ...rootBridge,
      '/api/health': { status: 403, html: true },
      '/api/recall': { body: { results: [], count: 0 } },
    });
    vi.stubGlobal('fetch', fetchFn);
    try {
      const client = new AutoMemClient({ endpoint: API, apiKey: KEY });
      await expect(client.recallMemory({ query: 'x' })).resolves.toMatchObject({ count: 0 });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('which hosts get the API key', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Answers /health like HOSTS or like a proxy; every other route is a 404 unless named. */
  const UNVERIFIED = {
    unrelatedService: HOSTS.unrelatedService,
    authWall: HOSTS.authWall,
    redirectingService: HOSTS.redirectingService,
    'a JSON 404': { '/health': { status: 404, body: { message: 'no route' } } },
    'an HTML 404': { '/health': { status: 404, html: true } },
    'a 200 that is not JSON': { '/health': { html: true } },
    'JSON with no status': { '/health': { body: { hello: 'world' } } },
    'a 401': { '/health': { status: 401, body: {} } },
    'a 403': { '/health': { status: 403, html: true } },
  } satisfies Record<string, Record<string, Route>>;
  const newClient = (endpoint = ORIGIN) => new AutoMemClient({ endpoint, apiKey: KEY });
  const failure = async (call: Promise<unknown>): Promise<string> =>
    call.then(
      () => 'no error',
      (error: Error) => error.message
    );

  it.each(Object.entries(UNVERIFIED))('the installer never sends it to %s', async (_n, routes) => {
    const { fetchFn, seen } = host(routes);
    expect((await verifyAutoMemEndpoint({ endpoint: ORIGIN, apiKey: KEY, fetchFn })).ok).toBe(
      false
    );
    expectNoCredential(seen);
  });

  it.each(Object.entries(UNVERIFIED))(
    'the client sends it to %s after one keyless check',
    async (_name, routes) => {
      const { fetchFn, seen } = host({
        ...routes,
        '/recall': { body: { results: [], count: 0 } },
        '/memory': { body: { memory_id: 'm' } },
      });
      vi.stubGlobal('fetch', fetchFn);
      const client = newClient();
      await Promise.all([client.recallMemory({ query: 'a' }), client.recallMemory({ query: 'b' })]);
      await client.storeMemory({ content: 'x' });

      expect(paths(seen).filter((path) => path === '/health')).toHaveLength(1);
      expect(paths(seen)[0]).toBe('/health');
      const calls = seen.filter(({ url }) => /\/(recall|memory)\b/.test(url));
      expect(calls.map(({ headers }) => headers.authorization)).toEqual(
        Array(3).fill(`Bearer ${KEY}`)
      );
      expectNoCredential(seen.filter((request) => !calls.includes(request)));
    }
  );

  it.each(Object.entries(UNVERIFIED))(
    'a failed call to %s says the URL may be wrong, without a second check',
    async (_name, routes) => {
      // No route for /recall (an HTML 404), and a JSON 404 for /memory.
      const { fetchFn, seen } = host({
        ...routes,
        '/memory': { status: 404, body: { message: 'no such route' } },
      });
      vi.stubGlobal('fetch', fetchFn);
      const client = newClient();
      const messages = [
        await failure(client.recallMemory({ query: 'x' })),
        await failure(client.storeMemory({ content: 'x' })),
      ];
      expect(messages[0]).toContain('Invalid JSON response (404)');
      expect(messages[1]).toContain('no such route');
      for (const message of messages) {
        expect(message).toContain('may be the MCP bridge, or not AutoMem at all');
        expect(message).toContain('AutoMem API base URL');
        expect(message).not.toContain('still work');
      }
      expect(paths(seen).filter((path) => path === '/health')).toHaveLength(1);
    }
  );

  it.each(Object.entries(UNVERIFIED))(
    'a call that worked on %s ends the doubt about the URL',
    async (_name, routes) => {
      const all: Record<string, Route> = {
        ...routes,
        '/recall': { status: 404, body: { message: 'no such route' } },
      };
      vi.stubGlobal('fetch', host(all).fetchFn);
      const client = newClient();
      const memory_id = '00000000-0000-4000-8000-000000000001';
      all[`/memory/${memory_id}`] = { status: 404, body: { message: 'Memory not found' } };
      expect(await failure(client.recallMemory({ query: 'x' }))).toContain('not AutoMem at all');
      expect(await failure(client.deleteMemory({ memory_id }))).toContain('not AutoMem at all');

      all['/recall'] = { body: { results: [], count: 0 } };
      await client.recallMemory({ query: 'x' });
      // A later odd /health answer does not bring it back.
      await client.checkHealth({ maxRetries: 0 });
      expect(await failure(client.updateMemory({ memory_id, content: 'x' }))).toBe(
        'Memory not found'
      );
      expect(await failure(client.deleteMemory({ memory_id }))).toBe('Memory not found');
    }
  );

  it.each(Object.entries(UNVERIFIED))('health is not green for %s', async (_name, routes) => {
    vi.stubGlobal('fetch', host(routes).fetchFn);
    const { status, error } = await newClient().checkHealth({ maxRetries: 0 });
    expect(status).toBe('error');
    expect(error).toContain('Other calls may still work');
  });

  it('says what to do when a service without databases is the MCP bridge', async () => {
    vi.stubGlobal('fetch', host(HOSTS.unrelatedService).fetchFn);
    const { error } = await newClient().checkHealth();
    expect(error).toContain('not like the AutoMem API');
    expect(error).toContain('Check the URL');
    expect(error).toContain('MCP bridge');
    expect(error).toContain('AutoMem API base URL');
  });

  it('a keyed /health that shows no databases does not end the doubt', async () => {
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const authorized = new Headers(init?.headers).has('authorization');
      const status = !url.endsWith('/health') ? 404 : authorized ? 200 : 401;
      return new Response(JSON.stringify({ message: 'hello' }), { status });
    });
    const client = newClient();
    expect((await client.checkHealth()).status).toBe('error');
    expect(await failure(client.recallMemory({ query: 'x' }))).toContain('not AutoMem at all');
  });

  it('stops sending it once a health check finds the bridge', async () => {
    const routes: Record<string, Route> = {
      '/health': { status: 404, html: true },
      '/recall': { body: { results: [], count: 0 } },
    };
    const { fetchFn, seen } = host(routes);
    vi.stubGlobal('fetch', fetchFn);
    const client = newClient();
    await client.recallMemory({ query: 'x' });
    Object.assign(routes, HOSTS.bridgeWithOAuth);
    expect((await client.checkHealth()).error).toContain('MCP bridge');
    seen.length = 0;
    expect(await failure(client.recallMemory({ query: 'x' }))).toContain('MCP bridge');
    expectNoCredential(seen);
  });

  describe('when the keyless /health is redirected to another origin', () => {
    const servers: http.Server[] = [];
    afterEach(async () => {
      for (const server of servers.splice(0)) {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
    });

    type Answer = { status?: number; body?: unknown; location?: string };
    type Request = { path: string; authorization?: string };
    const json = (body: unknown, status = 200): Answer => ({ status, body });
    /** A real server, as only a real fetch drops the key when it changes origin. */
    async function serve(answer: (request: Request) => Answer) {
      const seen: Request[] = [];
      const server = http.createServer((req, res) => {
        const request = {
          path: (req.url ?? '/').split('?')[0],
          authorization: req.headers.authorization,
        };
        seen.push(request);
        const { status = 302, body, location } = answer(request);
        res.writeHead(status, {
          'Content-Type': 'application/json',
          ...(location ? { Location: location } : {}),
        });
        res.end(typeof body === 'string' ? body : JSON.stringify(body ?? {}));
      });
      servers.push(server);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
    }
    const client = (endpoint: string) =>
      new AutoMemClient({ endpoint, apiKey: KEY, maxRetries: 0 });
    const unauthorized = json({ message: 'Unauthorized' }, 401);
    const recalled = json({ results: [], count: 0 });
    const redirectNote = (url: string) =>
      `/health at AUTOMEM_API_URL redirects to ${url}. If AutoMem is there, set AUTOMEM_API_URL to that final address`;

    it.each([
      ['a sign-in page', json('<html>sign in</html>')],
      ['a refusal', unauthorized],
    ])('a key that the gateway accepts still works, past %s', async (_name, page) => {
      const login = await serve(() => page);
      const memory_id = '00000000-0000-4000-8000-000000000001';
      const gateway = await serve(({ path, authorization }) => {
        if (authorization !== `Bearer ${KEY}`) return { location: `${login.url}/start?next=x` };
        return path === '/recall' ? recalled : json({ message: 'Memory not found' }, 404);
      });
      const automem = client(gateway.url);
      await expect(automem.recallMemory({ query: 'x' })).resolves.toMatchObject({ count: 0 });
      expect(gateway.seen).toEqual([
        { path: '/health', authorization: undefined },
        { path: '/recall', authorization: `Bearer ${KEY}` },
      ]);
      // The call that worked settled the host, so a later failure stands alone.
      expect(await failure(automem.deleteMemory({ memory_id }))).toBe('Memory not found');

      // The health check stays keyless, and still names the redirect.
      const { status, error } = await automem.checkHealth();
      expect(status).toBe('error');
      expect(error).toContain(`AUTOMEM_API_URL redirects to ${login.url}`);
      expect(gateway.seen.at(-1)).toEqual({ path: '/health', authorization: undefined });
      expect(login.seen.map(({ authorization }) => authorization)).toEqual([undefined, undefined]);
    });

    it('a URL that moved says so, and its new origin never gets the key', async () => {
      const moved = await serve(({ path, authorization }) =>
        path === '/health' ? json(REST_HEALTH) : authorization ? recalled : unauthorized
      );
      const old = await serve(({ path }) => ({ location: `${moved.url}${path}` }));
      const automem = client(old.url);
      for (const message of [
        await failure(automem.recallMemory({ query: 'x' })),
        await failure(automem.storeMemory({ content: 'x' })),
      ]) {
        expect(message).toContain('Unauthorized');
        expect(message).toContain(redirectNote(moved.url));
      }
      // One look, then the calls, which arrive without the key.
      expect(moved.seen.map(({ path }) => path)).toEqual(['/health', '/recall', '/memory']);
      expect(moved.seen.every(({ authorization }) => authorization === undefined)).toBe(true);
    });

    it.each([
      ['a sign-in page with a 200', json('<html>sign in</html>'), 'Invalid JSON response (200)'],
      ['a server error', json({ message: 'boom' }, 500), 'boom'],
      ['a bad request', json({ message: 'bad query' }, 400), 'bad query'],
    ])('a call that ends in %s names the redirect', async (_name, answer, expected) => {
      const other = await serve(() => answer);
      const old = await serve(() => ({ location: `${other.url}/start?next=x` }));
      const message = await failure(client(old.url).recallMemory({ query: 'x' }));
      expect(message).toContain(expected);
      expect(message).toContain(redirectNote(other.url));
      expect(message).not.toMatch(/start|next=|MCP bridge/);
    });

    it('names a redirect that only the look after a failed call finds', async () => {
      const other = await serve(() => json(REST_HEALTH));
      let looks = 0;
      const old = await serve(({ path }) => {
        if (path !== '/health') return json('<html></html>', 404);
        looks += 1;
        return looks === 1 ? json({}, 503) : { location: `${other.url}/health` };
      });
      const message = await failure(client(old.url).recallMemory({ query: 'x' }));
      expect(message).toContain(redirectNote(other.url));
    });
  });

  describe('when the look at /health says nothing', () => {
    type Health = () => Promise<Response>;
    const failing: Record<string, Health> = {
      'cannot be reached': async () => {
        throw new TypeError('fetch failed');
      },
      'answers an HTML 502': async () => new Response('<html>starting</html>', { status: 502 }),
      'answers a JSON 503': async () =>
        new Response(JSON.stringify({ message: 'Service Unavailable' }), { status: 503 }),
    };
    const restHealth: Health = async () => new Response(JSON.stringify(REST_HEALTH));

    /** /health answers as told; the other routes work while `state.up`. */
    function server(health: Health) {
      const state = { health, up: true };
      const seen: Seen[] = [];
      vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        seen.push({ url, headers: Object.fromEntries(new Headers(init?.headers).entries()) });
        if (url.endsWith('/health')) return state.health();
        if (!state.up) throw new TypeError('fetch failed');
        return new Response(JSON.stringify({ results: [], count: 0, memory_id: 'm' }));
      });
      return { state, seen };
    }

    it.each(Object.entries(failing))(
      'a call goes ahead when /health %s, and its success settles the host',
      async (_name, health) => {
        const { seen } = server(health);
        const client = newClient();
        await expect(client.storeMemory({ content: 'x' })).resolves.toMatchObject({
          memory_id: 'm',
        });
        await expect(client.recallMemory({ query: 'x' })).resolves.toMatchObject({ count: 0 });
        expect(paths(seen)).toEqual(['/health', '/memory', '/recall']);
        expectNoCredential(seen.slice(0, 1));
        expect(seen[1].headers.authorization).toBe(`Bearer ${KEY}`);
      }
    );

    it('a call goes ahead after a few seconds when /health hangs', async () => {
      vi.useFakeTimers();
      try {
        const { seen } = server(() => new Promise<never>(() => {}));
        vi.stubGlobal('fetch', hangUntilAborted(globalThis.fetch, '/health'));
        const pending = newClient().recallMemory({ query: 'x' });
        await vi.advanceTimersByTimeAsync(5_000);
        await expect(pending).resolves.toMatchObject({ count: 0 });
        expect(paths(seen)).toEqual(['/recall']);
      } finally {
        vi.useRealTimers();
      }
    });

    it('a failed call remembers nothing, so the next one looks again', async () => {
      const { state, seen } = server(failing['cannot be reached']);
      state.up = false;
      const client = new AutoMemClient({ endpoint: ORIGIN, apiKey: KEY, maxRetries: 0 });
      expect(await failure(client.recallMemory({ query: 'x' }))).toBe('fetch failed');
      expect(paths(seen)).toEqual(['/health', '/recall']);

      Object.assign(state, { up: true, health: restHealth });
      await client.recallMemory({ query: 'x' });
      await client.recallMemory({ query: 'x' });
      expect(paths(seen).slice(2)).toEqual(['/health', '/recall', '/recall']);
    });

    it('a call that finds the bridge once it is up is refused', async () => {
      const { state, seen } = server(failing['answers an HTML 502']);
      state.up = false;
      const client = new AutoMemClient({ endpoint: ORIGIN, apiKey: KEY, maxRetries: 0 });
      await failure(client.recallMemory({ query: 'x' }));
      seen.length = 0;
      state.health = async () => new Response(JSON.stringify(HOSTS.olderBridge['/health'].body));
      expect(await failure(client.recallMemory({ query: 'x' }))).toContain('MCP bridge');
      expectNoCredential(seen);
    });

    it('looks once at a host that is down, not once per retry of the call', async () => {
      vi.useFakeTimers();
      try {
        const { state, seen } = server(failing['cannot be reached']);
        state.up = false;
        const pending = failure(newClient().storeMemory({ content: 'x' }));
        // The backoff of the call alone: 500 + 1000 + 2000 ms.
        await vi.advanceTimersByTimeAsync(3_500);
        expect(await pending).toBe('fetch failed');
        expect(paths(seen)).toEqual(['/health', ...Array(4).fill('/memory')]);
      } finally {
        vi.useRealTimers();
      }
    });

    it.each<[string, Health]>([
      ['cannot be reached', failing['cannot be reached']],
      ['answers an HTML 502', failing['answers an HTML 502']],
    ])('a health check tries again when /health %s', async (_name, health) => {
      vi.useFakeTimers();
      try {
        const { state, seen } = server(health);
        const pending = newClient().checkHealth();
        await vi.advanceTimersByTimeAsync(0);
        expect(paths(seen)).toEqual(['/health']);
        state.health = restHealth;
        await vi.advanceTimersByTimeAsync(500);
        expect(await pending).toMatchObject({
          status: 'healthy',
          statistics: { falkordb: 'connected', qdrant: 'connected' },
        });
        expect(paths(seen)).toEqual(['/health', '/health']);
        expectNoCredential(seen);
      } finally {
        vi.useRealTimers();
      }
    });

    it('a missing route still says that the URL may be wrong', async () => {
      const { fetchFn } = host({ '/health': { status: 502, html: true } });
      vi.stubGlobal('fetch', fetchFn);
      const message = await failure(newClient().recallMemory({ query: 'x' }));
      expect(message).toContain('Invalid JSON response (404)');
      expect(message).toContain('AUTOMEM_API_URL may be wrong');
    });
  });

  const { bridgeWithOAuth, bridgeBehindAnotherPublicUrl, bridgeWithoutOAuth, olderBridge } = HOSTS;
  const bridges = {
    bridgeWithOAuth,
    bridgeBehindAnotherPublicUrl,
    bridgeWithoutOAuth,
    olderBridge,
  };

  it.each(Object.entries({ ...bridges, tokenlessRest: HOSTS.tokenlessRest }))(
    '%s never receives it',
    async (name, routes) => {
      const { fetchFn, seen } = host(routes);
      vi.stubGlobal('fetch', fetchFn);

      const verified = await verifyAutoMemEndpoint({ endpoint: ORIGIN, apiKey: KEY, fetchFn });
      expect(verified.ok).toBe(false);

      const health = await newClient().checkHealth();
      expect(health.status).toBe('error');
      const recall = await newClient()
        .recallMemory({ query: 'x' })
        .catch((error: Error) => error);
      expect(recall).toBeInstanceOf(Error);
      const stored = await newClient()
        .storeMemory({ content: 'private text' })
        .catch((error: Error) => error);
      expect(stored).toBeInstanceOf(Error);

      expect(seen.length).toBeGreaterThan(0);
      expectNoCredential(seen);
      expect(paths(seen)).not.toContain('/recall');
      expect(paths(seen)).not.toContain('/memory');

      const messages = [
        verified.ok ? '' : verified.message,
        health.error,
        (recall as Error).message,
        (stored as Error).message,
      ];
      if (name in bridges) {
        for (const message of messages) {
          expect(message).toContain('MCP bridge');
          expect(message).toContain('AutoMem API base URL');
          expect(message).toContain('remote MCP connection');
        }
      }
      if (name === 'tokenlessRest') {
        for (const message of messages) expect(message).toContain('AUTOMEM_API_TOKEN');
      }
    }
  );

  it.each(['/mcp', '/mcp//', '/mcp/sse//', '/mcp\u00a0'])(
    'a URL ending in %j is refused by keyed calls and the installer without a request',
    async (path) => {
      const { fetchFn, seen } = host({});
      vi.stubGlobal('fetch', fetchFn);
      const endpoint = `${ORIGIN}${path}`;
      const client = new AutoMemClient({ endpoint, apiKey: KEY });
      await expect(client.recallMemory({ query: 'x' })).rejects.toThrow('is the MCP bridge');
      expect((await client.checkHealth()).error).toContain('is the MCP bridge');
      expect(await verifyAutoMemEndpoint({ endpoint, apiKey: KEY, fetchFn })).toMatchObject({
        ok: false,
        reason: 'mcp-bridge',
      });
      expect(seen).toEqual([]);
    }
  );

  it('a healthy REST API gets one keyless /health, then keyed calls, and no bridge probe', async () => {
    const { fetchFn, seen } = host({
      '/health': { body: REST_HEALTH },
      '/recall': { body: { results: [], count: 0 } },
    });
    vi.stubGlobal('fetch', fetchFn);
    const client = new AutoMemClient({ endpoint: ORIGIN, apiKey: KEY });
    await Promise.all([client.recallMemory({ query: 'a' }), client.recallMemory({ query: 'b' })]);
    await client.recallMemory({ query: 'c' });
    expect(paths(seen)).toEqual(['/health', '/recall', '/recall', '/recall']);
    expect(seen.map((request) => request.headers.authorization)).toEqual([
      undefined,
      `Bearer ${KEY}`,
      `Bearer ${KEY}`,
      `Bearer ${KEY}`,
    ]);

    seen.length = 0;
    const checked = new AutoMemClient({ endpoint: ORIGIN, apiKey: KEY });
    expect((await checked.checkHealth()).status).toBe('healthy');
    await checked.recallMemory({ query: 'd' });
    expect(paths(seen)).toEqual(['/health', '/recall']);

    seen.length = 0;
    expect(await verifyAutoMemEndpoint({ endpoint: ORIGIN, apiKey: KEY, fetchFn })).toEqual({
      ok: true,
    });
    expect(paths(seen)).toEqual(['/health', '/recall']);
  });

  it('a keyless client names the bridge when a REST route is missing', async () => {
    const { fetchFn } = host(HOSTS.bridgeWithOAuth);
    vi.stubGlobal('fetch', fetchFn);
    const client = new AutoMemClient({ endpoint: ORIGIN });
    await expect(client.recallMemory({ query: 'x' })).rejects.toThrow(
      /AUTOMEM_API_URL is the MCP bridge/
    );
  });

  describe('when /health itself is refused', () => {
    /** Refuses `blocked` paths; the rest of the API wants the key, as the real one does. */
    function gateway(isRefused: (path: string, authorized: boolean) => boolean, html = false) {
      const seen: Seen[] = [];
      vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        const headers = Object.fromEntries(new Headers(init?.headers).entries());
        seen.push({ url, headers });
        const { pathname } = new URL(url);
        const authorized = headers.authorization === `Bearer ${KEY}`;
        if (isRefused(pathname, authorized)) {
          const body = html ? '<html>blocked</html>' : JSON.stringify({ message: 'blocked' });
          return new Response(body, { status: 403 });
        }
        if (pathname === '/health') return new Response(JSON.stringify(REST_HEALTH));
        return new Response(JSON.stringify({ results: [], count: 0, memory_id: 'm' }));
      });
      return seen;
    }
    const keyed = (apiKey = KEY) => new AutoMemClient({ endpoint: ORIGIN, apiKey });

    it('works behind a gateway that wants the key on every path', async () => {
      const seen = gateway((_path, authorized) => !authorized);
      const client = keyed();
      await expect(client.recallMemory({ query: 'x' })).resolves.toMatchObject({ count: 0 });
      await expect(client.storeMemory({ content: 'x' })).resolves.toMatchObject({ memory_id: 'm' });
      // The host is looked at once, without the key; then only the calls are made.
      expect(paths(seen)).toEqual([
        '/health',
        '/.well-known/oauth-protected-resource/mcp',
        '/mcp',
        '/recall',
        '/memory',
      ]);
      expectNoCredential(seen.slice(0, 3));
      expect(await keyed().checkHealth()).toMatchObject({
        status: 'healthy',
        statistics: { falkordb: 'connected' },
      });
    });

    it.each([false, true])('works when only /health is blocked (HTML body: %s)', async (html) => {
      gateway((path) => path === '/health', html);
      await expect(keyed().recallMemory({ query: 'x' })).resolves.toMatchObject({ count: 0 });
      for (const client of [keyed(), new AutoMemClient({ endpoint: ORIGIN })]) {
        const { status, error } = await client.checkHealth();
        expect(status).toBe('error');
        expect(error).toContain('/health was refused with HTTP 403');
        expect(error).toContain('Other calls may still work');
      }
    });

    it('still points at the key when the gateway rejects it', async () => {
      gateway((_path, authorized) => !authorized);
      await expect(keyed('wrong').recallMemory({ query: 'x' })).rejects.toThrow('AUTOMEM_API_KEY');
      expect((await keyed('wrong').checkHealth()).error).toContain('AUTOMEM_API_KEY');
    });

    it('does not doubt a host that proved to be REST once it had the key', async () => {
      const seen = gateway((_path, authorized) => !authorized);
      const client = keyed();
      expect((await client.checkHealth()).status).toBe('healthy');
      const inner = globalThis.fetch;
      vi.stubGlobal('fetch', async (url: string, init?: RequestInit) =>
        init?.method === 'PATCH'
          ? new Response(JSON.stringify({ message: 'Memory not found' }), { status: 404 })
          : inner(url, init)
      );
      const update = client.updateMemory({
        memory_id: '00000000-0000-4000-8000-000000000001',
        content: 'x',
      });
      expect(await failure(update)).toBe('Memory not found');
      expect(seen.length).toBeGreaterThan(0);
    });

    it('still keeps the key from a bridge', async () => {
      const { fetchFn, seen } = host({
        ...HOSTS.bridgeWithoutOAuth,
        '/health': { status: 403, html: true },
      });
      vi.stubGlobal('fetch', fetchFn);
      await expect(keyed().recallMemory({ query: 'x' })).rejects.toThrow('MCP bridge');
      expect((await keyed().checkHealth()).error).toContain('MCP bridge');
      expectNoCredential(seen);
    });
  });
});
