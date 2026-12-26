import { afterEach, describe, expect, it } from 'vitest';
import {
  startFakeBridge,
  type FakeBridge,
  type FakeBridgeOptions,
} from '../../tests/helpers/fake-bridge.js';
import { resolveStandaloneConnection } from './standalone-connection.js';

let bridge: FakeBridge | undefined;
afterEach(async () => {
  await bridge?.close();
  bridge = undefined;
});
const startBridge = async (options?: FakeBridgeOptions) =>
  (bridge = await startFakeBridge(options)).mcpUrl;
const sent = () => JSON.stringify(bridge?.requests);

const REST = { AUTOMEM_API_URL: 'https://api.example', AUTOMEM_API_KEY: 'fake-rest-key' };
const TOKEN = { AUTOMEM_MCP_TOKEN: 'fake-bridge-token' };

describe('resolveStandaloneConnection', () => {
  it('stays local without a flag, even when the environment names a bridge', async () => {
    const mcpUrl = await startBridge();
    for (const flags of [{}, { transport: 'stdio' as const }]) {
      expect(
        await resolveStandaloneConnection({
          host: 'copilot',
          flags,
          env: { ...REST, ...TOKEN, AUTOMEM_MCP_URL: mcpUrl },
        })
      ).toEqual({ notes: [] });
    }
    expect(bridge?.requests).toEqual([]);
  });

  it('connects with OAuth and sends the bridge no credential', async () => {
    const mcpUrl = await startBridge();
    const result = await resolveStandaloneConnection({
      host: 'hermes',
      flags: { mcpUrl },
      env: { ...REST, ...TOKEN },
    });
    expect(result.connection).toEqual({ transport: 'remote', auth: 'oauth', mcpUrl });
    expect(result.notes).toEqual([expect.stringContaining('If this MCP bridge is AutoMem 0.17')]);
    expect(sent()).not.toMatch(/fake-(rest-key|bridge-token)/);
  });

  it('takes the address from AUTOMEM_MCP_URL once a flag asks for a remote connection', async () => {
    const mcpUrl = await startBridge();
    const { connection } = await resolveStandaloneConnection({
      host: 'copilot',
      flags: { transport: 'remote' },
      env: { AUTOMEM_MCP_URL: mcpUrl },
    });
    expect(connection).toMatchObject({ auth: 'oauth', mcpUrl });
  });

  it('proves the token of header mode with one recall', async () => {
    const mcpUrl = await startBridge({ tools: '0.17' });
    const flags = { mcpUrl, auth: 'header' as const };
    const result = await resolveStandaloneConnection({
      host: 'copilot',
      flags,
      env: { ...REST, ...TOKEN },
    });
    expect(result.connection).toEqual({
      transport: 'remote',
      auth: 'header',
      mcpUrl,
      token: 'fake-bridge-token',
    });
    expect(result.notes).toEqual([expect.stringContaining('does not yet support')]);

    const wrong = resolveStandaloneConnection({
      host: 'copilot',
      flags,
      env: { AUTOMEM_MCP_TOKEN: 'fake-wrong-token' },
    });
    await expect(wrong).rejects.toThrow('rejected the token');
    await expect(wrong).rejects.not.toThrow('fake-wrong-token');
    expect(sent()).not.toContain('fake-rest-key');
  });

  it('header mode without AUTOMEM_MCP_TOKEN stops, and does not use the REST key', async () => {
    const flags = { mcpUrl: await startBridge(), auth: 'header' as const };
    await expect(
      resolveStandaloneConnection({ host: 'copilot', flags, env: REST })
    ).rejects.toThrow('AUTOMEM_MCP_TOKEN');
    expect(sent()).not.toContain('fake-rest-key');
  });

  it.each(['copilot', 'hermes'] as const)(
    'does not send %s the token exported for another bridge',
    async (host) => {
      const flags = { mcpUrl: await startBridge(), auth: 'header' as const };
      const env = { ...TOKEN, AUTOMEM_MCP_URL: 'https://other.example/mcp' };
      await expect(resolveStandaloneConnection({ host, flags, env })).rejects.toThrow(
        'belongs to another bridge address'
      );
      expect(sent()).not.toContain('fake-bridge-token');
    }
  );

  it('a preview neither needs nor sends the token', async () => {
    const flags = { mcpUrl: await startBridge(), auth: 'header' as const };
    const options = { host: 'copilot', flags, dryRun: true } as const;
    const { connection } = await resolveStandaloneConnection({ ...options, env: {} });
    expect(connection).toMatchObject({ auth: 'header' });
    const withToken = await resolveStandaloneConnection({ ...options, env: TOKEN });
    expect(JSON.stringify(withToken)).not.toContain('fake-bridge-token');
    expect(sent()).not.toContain('fake-bridge-token');
  });

  it('refuses a missing address and an open bridge, and sends no token', async () => {
    const env = TOKEN;
    await expect(
      resolveStandaloneConnection({ host: 'copilot', flags: { auth: 'oauth' }, env })
    ).rejects.toThrow('--mcp-url');
    const mcpUrl = await startBridge({ auth: 'open' });
    for (const auth of ['oauth', 'header'] as const) {
      await expect(
        resolveStandaloneConnection({ host: 'copilot', flags: { mcpUrl, auth }, env })
      ).rejects.toThrow('without a credential');
    }
    expect(sent()).not.toContain('fake-bridge-token');
  });

  it.each([{}, { auth: 'oauth' as const }, { transport: 'remote' as const }])(
    'stops when the bridge has no OAuth, although an API address is known: %j',
    async (extra) => {
      const flags = { mcpUrl: await startBridge({ auth: 'header-only' }), ...extra };
      const stopped = resolveStandaloneConnection({
        host: 'copilot',
        flags,
        env: { ...REST, ...TOKEN },
      });
      await expect(stopped).rejects.toThrow(/MCP_OAUTH_SECRET.*--auth header/);
      expect(sent()).not.toMatch(/fake-(rest-key|bridge-token)/);
    }
  );
});
