import { describe, expect, it, vi } from 'vitest';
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
});
