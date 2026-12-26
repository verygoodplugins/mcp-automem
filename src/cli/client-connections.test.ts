import { describe, expect, it, vi } from 'vitest';
import type { AgentClient } from './clients.js';
import type { BridgeStatus } from './connection.js';
import {
  assertRemoteRequest,
  chooseBridge,
  clientNeedsRest,
  resolveClientConnections,
  type ClientConnectionParams,
} from './client-connections.js';

const mcpUrl = 'https://b.example/mcp';
const asked = { url: mcpUrl, source: 'asked' as const };

/** An interactive run against a bridge that offers OAuth, unless a test says otherwise. */
function resolve(
  clients: AgentClient[],
  overrides: Omit<Partial<ClientConnectionParams>, 'options'> & {
    options?: Partial<ClientConnectionParams['options']>;
    statuses?: BridgeStatus[];
    /** How long each check of the bridge takes, on the clock of the test. */
    checkMs?: number;
  } = {}
) {
  const { options, statuses = ['oauth'], checkMs = 0, ...rest } = overrides;
  const answers = [...statuses];
  let clock = 1_000;
  const checkBridge = vi.fn(async (url: string, _limits: { deadlineAt?: number }) => {
    clock += checkMs;
    return { status: answers.length > 1 ? answers.shift()! : answers[0], mcpUrl: url };
  });
  const token = vi.fn(async (_mcpUrl: string) => 'fake-bridge-token');
  const wait = vi.fn(async (ms: number) => {
    clock += ms;
  });
  const result = resolveClientConnections({
    options: { target: 'existing', clients, hermesMode: 'mcp', ...options },
    interactive: true,
    bridge: asked,
    token,
    checkBridge,
    wait,
    now: () => clock,
    ...rest,
  });
  return { result, checkBridge, token, wait };
}

it('knows which tools need the REST API', () => {
  expect(clientNeedsRest('codex', 'local', 'mcp')).toBe(true);
  expect(clientNeedsRest('codex', 'remote-oauth', 'both')).toBe(false);
  expect(clientNeedsRest('openclaw', 'local', 'mcp')).toBe(true);
  expect(clientNeedsRest('hermes', 'remote-header', 'mcp')).toBe(false);
  expect(clientNeedsRest('hermes', 'remote-header', 'both')).toBe(true);
  expect(clientNeedsRest('hermes', 'local', 'provider')).toBe(true);
});

describe('chooseBridge', () => {
  const hinted = 'https://hint.example/mcp';
  function choose(
    options: Partial<ClientConnectionParams['options']> = {},
    overrides: { interactive?: boolean; provisioned?: string; hint?: string; yes?: boolean } = {}
  ) {
    const readHint = vi.fn(async () => overrides.hint);
    const confirm = vi.fn(async () => overrides.yes ?? true);
    const askUrl = vi.fn(async () => (overrides.yes === false ? ' ' : `${mcpUrl}/`));
    const result = chooseBridge({
      options: { target: 'existing', clients: ['codex'], hermesMode: 'mcp', ...options },
      interactive: overrides.interactive ?? true,
      provisioned: overrides.provisioned,
      readHint,
      confirm,
      askUrl,
    });
    return { result, readHint, confirm, askUrl };
  }

  it('never asks or reads the hint in an unattended run', async () => {
    const { result, readHint, confirm, askUrl } = choose(
      { mcpUrl, mcpUrlFromFlag: false },
      { interactive: false, hint: hinted }
    );
    expect((await result).bridge).toBeUndefined();
    for (const prompt of [readHint, confirm, askUrl]) expect(prompt).not.toHaveBeenCalled();
  });

  it('confirms a known address before it asks for one', async () => {
    const fromApi = choose({}, { hint: hinted });
    expect((await fromApi.result).bridge).toEqual({ url: hinted, source: 'asked' });
    expect(fromApi.askUrl).not.toHaveBeenCalled();

    const fromEnv = choose({ mcpUrl, mcpUrlFromFlag: false }, { hint: hinted });
    expect((await fromEnv.result).bridge).toEqual(asked);
    expect(fromEnv.readHint).not.toHaveBeenCalled();

    const typed = await choose().result;
    expect(typed.bridge).toEqual(asked);
    expect(typed.options).toMatchObject({ mcpUrl, mcpUrlFromFlag: true });
  });

  it('keeps a refusal, or a blank answer, local', async () => {
    for (const hint of [hinted, undefined]) {
      const { options, bridge } = await choose({}, { hint, yes: false }).result;
      expect(bridge).toBeUndefined();
      expect(options.transport).toBe('stdio');
    }
  });

  it('uses the address of a new deployment without a question, but a flag wins', async () => {
    const { result, confirm } = choose({}, { provisioned: hinted });
    expect((await result).bridge).toEqual({ url: hinted, source: 'railway' });
    expect(confirm).not.toHaveBeenCalled();
    const flagged = choose({ mcpUrl, mcpUrlFromFlag: true }, { provisioned: hinted });
    expect((await flagged.result).bridge).toEqual({ url: mcpUrl, source: 'flag' });
    // The variable may still name the server before this one.
    const inherited = { transport: 'remote' as const, mcpUrl, mcpUrlFromFlag: false };
    const older = choose(inherited, { provisioned: hinted });
    expect((await older.result).bridge).toEqual({ url: hinted, source: 'railway' });
    expect((await choose(inherited).result).bridge).toEqual({ url: mcpUrl, source: 'flag' });
  });

  it.each([
    ['a tool that has no remote setup', { clients: ['openclaw' as const] }],
    ['the Hermes provider', { clients: ['hermes' as const], hermesMode: 'provider' as const }],
    ['a local server', { target: 'local' as const }],
    ['--transport stdio', { transport: 'stdio' as const }],
  ])('does not ask for %s', async (_name, options) => {
    const { result, askUrl } = choose(options);
    expect((await result).bridge).toBeUndefined();
    expect(askUrl).not.toHaveBeenCalled();
  });
});

describe('assertRemoteRequest', () => {
  const flag = { mcpUrl, mcpUrlFromFlag: true };
  const railway = { target: 'cloud', cloudProvider: 'railway' } as const;
  type Request = Parameters<typeof assertRemoteRequest>[0];
  const check = (options: Partial<Request>, interactive = false) =>
    assertRemoteRequest(
      { target: 'existing', clients: ['codex'], hermesMode: 'mcp', ...options },
      interactive
    );

  it.each<[string, Partial<Request>, string]>([
    ['no tool to connect', { ...flag, noAgentInstall: true }, '--no-agent-install'],
    ['only OpenClaw', { ...flag, clients: ['openclaw'] }, 'No selected AI tool'],
    [
      'only the Hermes provider',
      { ...flag, clients: ['hermes'], hermesMode: 'provider' },
      'No selected AI tool',
    ],
    ['a local server and no address', { target: 'local', auth: 'oauth' }, 'address of the MCP'],
    ['the token of a new deployment', { ...railway, auth: 'header' }, '--auth header'],
    ['a new deployment that nothing uses', { ...railway, ...flag }, '--mcp-url names a server'],
  ])('stops an unattended run with %s', (_name, options, message) => {
    expect(() => check(options)).toThrow(message);
  });

  it.each<[string, Partial<Request>, boolean]>([
    ['no remote flag', { clients: ['openclaw'], noAgentInstall: true }, false],
    ['a new deployment that brings its bridge', { ...railway, transport: 'remote' }, false],
    [
      'a new deployment that OpenClaw uses',
      { ...railway, ...flag, clients: ['codex', 'openclaw'] },
      false,
    ],
    ['a cloud server that exists', { ...railway, ...flag, endpoint: 'https://a.example' }, false],
    ['tools that are not chosen yet', { ...railway, ...flag, clients: undefined }, true],
    ['OpenClaw in a wizard', { ...flag, clients: ['openclaw'] }, true],
    ['a wizard that can still ask', { target: 'local', auth: 'oauth' }, true],
  ])('lets %s pass', (_name, options, interactive) => {
    expect(() => check(options, interactive)).not.toThrow();
  });
});

describe('resolveClientConnections', () => {
  it('connects each tool that can, and says why another stays local', async () => {
    const { result, token, checkBridge } = resolve(['codex', 'openclaw']);
    const { remote, notes, needsRest } = await result;
    expect([...remote]).toEqual([['codex', { transport: 'remote', auth: 'oauth', mcpUrl }]]);
    expect(notes).toEqual([expect.stringMatching(/^OpenClaw .*local connection/)]);
    expect(needsRest).toBe(true);
    expect(token).not.toHaveBeenCalled();
    expect(checkBridge).toHaveBeenCalledTimes(1);
  });

  it('asks for the token once, and gives it to no OAuth connection', async () => {
    const { result, token } = resolve(['codex', 'grok', 'cursor'], { options: { auth: 'header' } });
    const { remote, needsRest } = await result;
    expect(token.mock.calls).toEqual([[mcpUrl]]);
    expect([...remote.keys()]).toEqual(['codex', 'grok', 'cursor']);
    expect(remote.get('grok')).toEqual({
      transport: 'remote',
      auth: 'header',
      mcpUrl,
      token: 'fake-bridge-token',
    });
    expect(needsRest).toBe(false);
  });

  it('waits for the bridge of a new Railway deployment', async () => {
    const bridge = { url: mcpUrl, source: 'railway' as const };
    const slow = resolve(['codex'], { bridge, statuses: ['unreachable', 'oauth'] });
    expect((await slow.result).remote.get('codex')).toMatchObject({ auth: 'oauth' });
    expect(slow.wait.mock.calls).toEqual([[5000]]);

    // Railway's own 404 counts as "not a bridge".
    for (const status of ['unreachable', 'not-a-bridge'] as const) {
      const laterCommand = 'npx later --mcp-url https://b.example/mcp';
      const down = resolve(['codex', 'grok'], { bridge, statuses: [status], laterCommand });
      const { remote, notes, needsRest } = await down.result;
      expect(remote.size).toBe(0);
      expect(notes).toEqual([
        expect.stringMatching(
          /did not start in time.*local connection.*then run: npx later .*mcp$/s
        ),
      ]);
      expect(notes[0]).not.toMatch(/address/);
      expect(needsRest).toBe(true);
      expect(down.wait).toHaveBeenCalledTimes(11);

      const options = { auth: 'oauth' as const };
      const stopped = resolve(['codex'], {
        bridge,
        statuses: [status],
        options,
        interactive: false,
      });
      await expect(stopped.result).rejects.toMatchObject({
        message: expect.stringContaining('did not start in time'),
        hint: expect.stringMatching(/No AI tool was changed.*b\.example\/mcp does not answer yet/s),
      });
    }
  });

  it("keeps waiting while Railway's own 404 answers for the bridge", async () => {
    const bridge = { url: mcpUrl, source: 'railway' as const };
    const statuses: BridgeStatus[] = ['not-a-bridge', 'unreachable', 'not-a-bridge', 'oauth'];
    const { result, wait } = resolve(['codex'], { bridge, statuses });
    expect((await result).remote.has('codex')).toBe(true);
    expect(wait).toHaveBeenCalledTimes(3);
  });

  it.each(['header-only', 'open', 'rest-api'] as const)(
    'does not wait once a new deployment has answered as %s',
    async (status) => {
      const bridge = { url: mcpUrl, source: 'railway' as const };
      const { result, wait } = resolve(['codex'], { bridge, statuses: [status] });
      expect((await result).remote.size).toBe(0);
      expect(wait).not.toHaveBeenCalled();
    }
  );

  it('counts the time of slow checks, and hands each one the same deadline', async () => {
    const bridge = { url: mcpUrl, source: 'railway' as const };
    const slow = resolve(['codex'], { bridge, statuses: ['unreachable'], checkMs: 10_000 });
    await slow.result;
    expect(slow.checkBridge.mock.calls).toEqual(
      Array.from({ length: 4 }, () => [mcpUrl, { deadlineAt: 61_000 }])
    );
  });

  it('goes local with one note when an address the user typed is no use', async () => {
    const { result, wait } = resolve(['codex', 'grok'], { statuses: ['rest-api'] });
    const { remote, notes } = await result;
    expect(remote.size).toBe(0);
    expect(notes).toEqual([expect.stringContaining('--endpoint')]);
    expect(wait).not.toHaveBeenCalled();
  });

  it.each(['open', 'unreachable', 'rest-api', 'not-a-bridge'] as const)(
    'fails, without asking for the token, when the flag names a bridge that is %s',
    async (status) => {
      const { result, token, wait } = resolve(['codex'], {
        options: { auth: 'header', mcpUrl, mcpUrlFromFlag: true },
        bridge: { url: mcpUrl, source: 'flag' },
        interactive: false,
        statuses: [status],
      });
      await expect(result).rejects.toThrow('cannot be used');
      expect(token).not.toHaveBeenCalled();
      expect(wait).not.toHaveBeenCalled();
    }
  );

  it('stops when the flag names a bridge without OAuth, and names both ways out', async () => {
    const { result } = resolve(['codex', 'openclaw'], {
      options: { mcpUrl, mcpUrlFromFlag: true },
      bridge: { url: mcpUrl, source: 'flag' },
      interactive: false,
      statuses: ['header-only'],
    });
    await expect(result).rejects.toMatchObject({
      hint: expect.stringMatching(/No AI tool was changed.*MCP_OAUTH_SECRET.*--auth header/s),
    });
  });

  it('fails when a flag asks for a remote connection and no address is known', async () => {
    const { result } = resolve(['codex'], { options: { auth: 'oauth' }, bridge: undefined });
    await expect(result).rejects.toMatchObject({ hint: expect.stringContaining('--mcp-url') });
  });

  it('stops an unattended run whose remote flag ends in a local setup for every tool', async () => {
    const run = {
      options: { transport: 'remote' as const },
      bridge: { url: mcpUrl, source: 'railway' as const },
      statuses: ['header-only' as const],
    };
    await expect(resolve(['codex'], { ...run, interactive: false }).result).rejects.toMatchObject({
      hint: expect.stringContaining('MCP_OAUTH_SECRET'),
    });
    expect((await resolve(['codex'], run).result).notes).toHaveLength(1);
  });

  it('leaves an unattended run local and does not contact the bridge', async () => {
    const railway = { url: mcpUrl, source: 'railway' as const };
    const { result, checkBridge } = resolve(['codex'], { interactive: false, bridge: railway });
    const { remote, notes } = await result;
    expect(remote.size).toBe(0);
    expect(checkBridge).not.toHaveBeenCalled();
    expect(notes).toEqual([expect.stringMatching(/--mcp-url.*https:\/\/b\.example\/mcp/s)]);
  });

  it.each([
    ['--transport stdio', ['codex'], { transport: 'stdio' }, 0],
    ['no tools', [], { mcpUrl, mcpUrlFromFlag: true }, 0],
    ['--no-agent-install', ['codex'], { noAgentInstall: true }, 0],
    ['OpenClaw alone', ['openclaw'], { mcpUrl, mcpUrlFromFlag: true }, 1],
    ['the Hermes provider', ['hermes'], { hermesMode: 'provider', auth: 'oauth' }, 1],
  ] as const)('needs no bridge for %s', async (_name, clients, options, noteCount) => {
    const { result, checkBridge } = resolve([...clients], { options });
    const { remote, notes, needsRest } = await result;
    expect(checkBridge).not.toHaveBeenCalled();
    expect(remote.size).toBe(0);
    expect(needsRest).toBe(true);
    expect(notes).toHaveLength(noteCount);
  });
});
