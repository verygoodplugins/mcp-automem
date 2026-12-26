import { describe, expect, it } from 'vitest';
import { AGENT_CLIENTS, CLIENT_REMOTE_CAPABILITY } from './clients.js';
import {
  checkRemoteConnection,
  connectionMode,
  decideConnectionMode,
  normalizeMcpUrl,
  type BridgeSource,
  type BridgeStatus,
  type ConnectionDecision,
  type ConnectionDecisionInput,
} from './connection.js';

const UNUSABLE_STATUSES = {
  open: 'bridge-open',
  'rest-api': 'rest-url-given',
  'not-a-bridge': 'not-a-bridge',
  unreachable: 'bridge-unreachable',
} as const;

describe('normalizeMcpUrl', () => {
  it.each([
    ['https://b.example', 'https://b.example/mcp'],
    ['https://b.example/', 'https://b.example/mcp'],
    ['https://b.example/mcp', 'https://b.example/mcp'],
    ['https://b.example/mcp/', 'https://b.example/mcp'],
    ['https://b.example/mcp/sse', 'https://b.example/mcp'],
    ['  https://B.example:8443/mcp  ', 'https://b.example:8443/mcp'],
    ['https://b.example/memory', 'https://b.example/memory/mcp'],
    ['https://b.example/memory/mcp/sse/', 'https://b.example/memory/mcp'],
    ['http://localhost:8080', 'http://localhost:8080/mcp'],
    ['http://127.0.0.1:8080/mcp', 'http://127.0.0.1:8080/mcp'],
    ['http://[::1]:8080/mcp/sse', 'http://[::1]:8080/mcp'],
  ])('turns %s into %s', (input, expected) => {
    expect(normalizeMcpUrl(input)).toBe(expected);
    expect(normalizeMcpUrl(expected)).toBe(expected);
  });

  it.each([
    'https://user:fake-secret@b.example/mcp',
    'https://fake-secret@b.example/mcp',
    'https://b.example/mcp?api_key=fake-secret',
    'https://b.example/mcp#fake-secret',
    'http://b.example/mcp',
    'http://localhost.b.example/mcp',
    'http://127.0.0.1.b.example/mcp',
    'ftp://localhost/fake-secret',
    'user:fake-secret@b.example',
    'not a url',
    'not a url fake-secret',
    '',
  ])('refuses a bad bridge URL without echoing it: %s', (input) => {
    let error: unknown;
    try {
      normalizeMcpUrl(input);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).toMatch(/MCP bridge URL/);
    expect(String(error)).not.toContain('fake-secret');
    expect((error as Error).cause).toBeUndefined();
  });
});

describe('connectionMode', () => {
  it('names the mode of each connection', () => {
    const mcpUrl = 'https://b.example/mcp';
    expect(connectionMode({ transport: 'stdio', apiUrl: 'https://api.example' })).toBe('local');
    expect(connectionMode({ transport: 'remote', auth: 'oauth', mcpUrl })).toBe('remote-oauth');
    expect(connectionMode({ transport: 'remote', auth: 'header', mcpUrl, token: 'fake' })).toBe(
      'remote-header'
    );
  });
});

const decide = (overrides: Partial<ConnectionDecisionInput>): ConnectionDecision =>
  decideConnectionMode({
    target: 'existing',
    interactive: true,
    capability: { oauth: true, header: true },
    flags: {},
    ...overrides,
  });
const bridge = (source: BridgeSource, status: BridgeStatus) => ({ source, status });

describe('decideConnectionMode', () => {
  const local = { ok: true, mode: 'local' } as const;
  const oauth = { ok: true, mode: 'remote-oauth' } as const;
  const header = { ok: true, mode: 'remote-header' } as const;

  it.each<[string, Partial<ConnectionDecisionInput>, ConnectionDecision]>([
    [
      '--transport stdio beats a bridge',
      { flags: { transport: 'stdio' }, bridge: bridge('asked', 'oauth') },
      local,
    ],
    ['target local', { target: 'local', bridge: bridge('asked', 'oauth') }, local],
    [
      'target local with a remote flag',
      { target: 'local', flags: { transport: 'remote' }, bridge: bridge('flag', 'oauth') },
      oauth,
    ],
    ['no bridge known', {}, local],
    ['a bridge given in the prompt', { bridge: bridge('asked', 'oauth') }, oauth],
    ['a bridge read from Railway', { target: 'cloud', bridge: bridge('railway', 'oauth') }, oauth],
    [
      'a bridge without OAuth',
      { bridge: bridge('asked', 'header-only') },
      { ...local, note: 'oauth-off' },
    ],
    [
      '--auth oauth, bridge without OAuth',
      { flags: { auth: 'oauth' }, bridge: bridge('flag', 'header-only') },
      { ok: false, error: 'oauth-off' },
    ],
    [
      '--mcp-url alone, bridge without OAuth',
      { flags: { mcpUrl: true }, bridge: bridge('flag', 'header-only') },
      { ok: false, error: 'oauth-off' },
    ],
    [
      'unattended with --transport remote, bridge without OAuth',
      {
        interactive: false,
        flags: { transport: 'remote' },
        bridge: bridge('flag', 'header-only'),
      },
      { ok: false, error: 'oauth-off' },
    ],
    [
      'a Railway bridge without OAuth, even with --auth oauth',
      { target: 'cloud', flags: { auth: 'oauth' }, bridge: bridge('railway', 'header-only') },
      { ...local, note: 'oauth-off' },
    ],
    [
      'a host that cannot sign in, and a bridge without OAuth',
      { capability: null, flags: { auth: 'oauth' }, bridge: bridge('flag', 'header-only') },
      { ...local, note: 'host-unsupported' },
    ],
    [
      '--auth header, bridge without OAuth',
      { flags: { auth: 'header' }, bridge: bridge('flag', 'header-only') },
      header,
    ],
    [
      '--auth header, bridge with OAuth',
      { flags: { auth: 'header' }, bridge: bridge('flag', 'oauth') },
      header,
    ],
    [
      'unattended with --auth header',
      { interactive: false, flags: { auth: 'header' }, bridge: bridge('flag', 'oauth') },
      header,
    ],
    [
      'unattended with --mcp-url',
      { interactive: false, flags: { mcpUrl: true }, bridge: bridge('flag', 'oauth') },
      oauth,
    ],
    [
      'unattended with a Railway bridge and no flag',
      { interactive: false, target: 'cloud', bridge: bridge('railway', 'oauth') },
      { ...local, note: 'remote-available' },
    ],
    [
      'unattended with a bridge the host cannot sign in to',
      { interactive: false, capability: null, bridge: bridge('railway', 'oauth') },
      local,
    ],
    [
      'unattended with a bridge that is no use yet',
      { interactive: false, bridge: bridge('railway', 'unreachable') },
      local,
    ],
    ['unattended without a bridge', { interactive: false }, local],
    [
      'a host with no remote support',
      { capability: null, bridge: bridge('asked', 'oauth') },
      { ...local, note: 'host-unsupported' },
    ],
    [
      'a host that cannot sign in',
      { capability: { oauth: false, header: true }, bridge: bridge('asked', 'oauth') },
      { ...local, note: 'host-unsupported' },
    ],
    [
      'a host that cannot send a header',
      {
        capability: { oauth: true, header: false },
        flags: { auth: 'header' },
        bridge: bridge('flag', 'oauth'),
      },
      { ...local, note: 'host-unsupported' },
    ],
    [
      '--transport remote without a bridge',
      { flags: { transport: 'remote' } },
      { ok: false, error: 'mcp-url-required' },
    ],
    [
      '--auth header without a bridge',
      { interactive: false, flags: { auth: 'header' } },
      { ok: false, error: 'mcp-url-required' },
    ],
  ])('%s', (_name, input, expected) => {
    expect(decide(input)).toEqual(expected);
  });

  describe.each(Object.entries(UNUSABLE_STATUSES))('a bridge URL that is %s', (status, reason) => {
    it('stops the run when it came from a flag', () => {
      expect(
        decide({ flags: { mcpUrl: true }, bridge: bridge('flag', status as BridgeStatus) })
      ).toEqual({ ok: false, error: reason });
    });

    it.each(['asked', 'railway'] as const)('falls back to local when %s', (source) => {
      expect(decide({ bridge: bridge(source, status as BridgeStatus) })).toEqual({
        ...local,
        note: reason,
      });
    });
  });

  it('never picks header mode without --auth header', () => {
    const statuses = ['oauth', 'header-only', ...Object.keys(UNUSABLE_STATUSES)] as BridgeStatus[];
    const picked = new Set<string>();
    for (const interactive of [true, false])
      for (const target of ['local', 'cloud', 'existing'] as const)
        for (const status of statuses)
          for (const source of ['flag', 'railway', 'asked'] as const)
            for (const transport of [undefined, 'remote'] as const)
              for (const auth of [undefined, 'oauth'] as const) {
                const decision = decide({
                  interactive,
                  target,
                  flags: { transport, auth },
                  bridge: bridge(source, status),
                });
                if (decision.ok) picked.add(decision.mode);
              }
    expect([...picked].sort()).toEqual(['local', 'remote-oauth']);
  });
});

it('the capability table names every host the installer can set up', () => {
  expect(Object.keys(CLIENT_REMOTE_CAPABILITY).sort()).toEqual(
    [...AGENT_CLIENTS, 'copilot'].sort()
  );
  expect(CLIENT_REMOTE_CAPABILITY.openclaw).toBeNull();
});

describe('checkRemoteConnection', () => {
  it('returns the URL in its stored form and a trimmed token', () => {
    const oauth = { transport: 'remote', auth: 'oauth' } as const;
    expect(checkRemoteConnection({ ...oauth, mcpUrl: 'https://b.example/mcp/sse' })).toEqual({
      ...oauth,
      mcpUrl: 'https://b.example/mcp',
    });
    const header = {
      transport: 'remote',
      auth: 'header',
      mcpUrl: 'https://b.example/mcp',
    } as const;
    expect(checkRemoteConnection({ ...header, token: ' fake-bridge-token\n' })).toEqual({
      ...header,
      token: 'fake-bridge-token',
    });
  });

  it.each(['', '  ', 'fake-one\nfake-two'])(
    'refuses an unusable token without echoing it',
    (token) => {
      const check = () =>
        checkRemoteConnection({
          transport: 'remote',
          auth: 'header',
          mcpUrl: 'https://b.example/mcp',
          token,
        });
      expect(check).toThrow(/^AUTOMEM_MCP_TOKEN /);
      expect(check).not.toThrow(/fake-/);
    }
  );
});
