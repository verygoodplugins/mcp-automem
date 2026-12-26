import { describe, expect, it } from 'vitest';
import {
  asksForRemote,
  bridgeGapNote,
  claudeConnectorLink,
  connectionErrorText,
  connectionReasonText,
  parseConnectionFlags,
  readConnectionOptions,
  resolveBridgeToken,
  signInStep,
} from './connection-input.js';

describe('parseConnectionFlags', () => {
  it('returns the given values, with the bridge URL in its one form', () => {
    expect(parseConnectionFlags({})).toEqual({});
    expect(
      parseConnectionFlags({ transport: 'remote', auth: 'header', mcpUrl: 'https://b.example' })
    ).toEqual({ transport: 'remote', auth: 'header', mcpUrl: 'https://b.example/mcp' });
    expect(parseConnectionFlags({ transport: 'stdio' })).toEqual({ transport: 'stdio' });
  });

  it.each([
    [{ transport: 'ftp' }, /--transport.*stdio, remote/],
    [{ auth: 'basic' }, /--auth.*oauth, header/],
    [{ transport: 'stdio', auth: 'oauth' }, /--auth .*--transport stdio/],
    [{ transport: 'stdio', mcpUrl: 'https://b.example/mcp' }, /--mcp-url .*--transport stdio/],
  ])('refuses %j and names the flag', (raw, message) => {
    expect(() => parseConnectionFlags(raw)).toThrow(message);
  });

  it('refuses a bridge URL that carries a value, without repeating it', () => {
    const parse = () => parseConnectionFlags({ mcpUrl: 'https://b.example/mcp?key=fake-in-url' });
    expect(parse).toThrow(/^--mcp-url: The MCP bridge URL must not contain/);
    expect(parse).not.toThrow(/fake-in-url/);
  });
});

describe('readConnectionOptions', () => {
  const env = { AUTOMEM_MCP_URL: 'https://env.example/mcp' };

  it('takes the address from the variable, which alone asks for nothing', () => {
    const fromEnv = readConnectionOptions({}, env);
    expect(fromEnv).toEqual({ mcpUrl: 'https://env.example/mcp', mcpUrlFromFlag: false });
    expect(asksForRemote(fromEnv)).toBe(false);
    for (const raw of [{ transport: 'remote' }, { auth: 'oauth' }]) {
      const options = readConnectionOptions(raw, env);
      expect(options).toMatchObject({ mcpUrl: 'https://env.example/mcp', mcpUrlFromFlag: false });
      expect(asksForRemote(options)).toBe(true);
    }
  });

  it('prefers the flag, and ignores the variable for a local connection', () => {
    const flag = readConnectionOptions({ mcpUrl: 'https://b.example' }, env);
    expect(flag).toEqual({ mcpUrl: 'https://b.example/mcp', mcpUrlFromFlag: true });
    expect(asksForRemote(flag)).toBe(true);
    const stdio = readConnectionOptions({ transport: 'stdio' }, env);
    expect(stdio).toEqual({ transport: 'stdio' });
    expect(asksForRemote(stdio)).toBe(false);
  });

  it('reports an unusable variable only when a flag needs it', () => {
    const bad = { AUTOMEM_MCP_URL: 'https://b.example/mcp?key=fake-in-url' };
    expect(readConnectionOptions({}, bad)).toEqual({});
    expect(readConnectionOptions({ mcpUrl: 'https://b.example' }, bad).mcpUrlFromFlag).toBe(true);
    const read = () => readConnectionOptions({ auth: 'oauth' }, bad);
    expect(read).toThrow(/^AUTOMEM_MCP_URL: The MCP bridge URL/);
    expect(read).not.toThrow(/fake-in-url/);
  });
});

describe('resolveBridgeToken', () => {
  const restKey = 'fake-rest-key';
  const mcpUrl = 'https://b.example/mcp';

  it('reuses the REST key only after a yes', async () => {
    const ask = (yes: boolean) => ({
      confirmReuseRestKey: async () => yes,
      askToken: async () => 'fake-typed',
    });
    await expect(resolveBridgeToken({ mcpUrl, env: {}, restKey })).rejects.toThrow(
      /AUTOMEM_MCP_TOKEN/
    );
    expect(await resolveBridgeToken({ mcpUrl, env: {}, restKey, prompts: ask(true) })).toBe(
      restKey
    );
    expect(await resolveBridgeToken({ mcpUrl, env: {}, restKey, prompts: ask(false) })).toBe(
      'fake-typed'
    );
  });

  it('takes the variable without asking, and does not offer a REST key that is not there', async () => {
    const prompts = {
      confirmReuseRestKey: async () => expect.unreachable('asked about a key'),
      askToken: async () => ' fake-typed ',
    };
    const env = { AUTOMEM_MCP_TOKEN: ' fake-bridge-token ' };
    expect(await resolveBridgeToken({ mcpUrl, env, restKey })).toBe('fake-bridge-token');
    expect(await resolveBridgeToken({ mcpUrl, env: {}, prompts })).toBe('fake-typed');
  });

  it('refuses a token with a line break without repeating it', async () => {
    const env = { AUTOMEM_MCP_TOKEN: 'fake-first\nfake-second' };
    const error = await resolveBridgeToken({ mcpUrl, env }).catch((e: Error) => e);
    expect(String(error)).toMatch(/AUTOMEM_MCP_TOKEN/);
    expect(String(error)).not.toMatch(/fake-/);
  });

  it('refuses an empty answer', async () => {
    const prompts = { confirmReuseRestKey: async () => false, askToken: async () => '  ' };
    await expect(resolveBridgeToken({ mcpUrl, env: {}, prompts })).rejects.toThrow(
      /AUTOMEM_MCP_TOKEN/
    );
  });

  it.each([undefined, '', 'https://b.example', 'https://b.example/mcp/sse'])(
    'takes the exported token when AUTOMEM_MCP_URL is %j',
    async (named) => {
      const env = { AUTOMEM_MCP_URL: named, AUTOMEM_MCP_TOKEN: 'fake-bridge-token' };
      expect(await resolveBridgeToken({ mcpUrl, env })).toBe('fake-bridge-token');
    }
  );

  it.each(['https://other.example/mcp', 'https://b.example/mcp?key=fake-in-url'])(
    'never gives the token exported for %s to this bridge',
    async (named) => {
      const env = { AUTOMEM_MCP_URL: named, AUTOMEM_MCP_TOKEN: 'fake-bridge-token' };
      const error = await resolveBridgeToken({ mcpUrl, env, restKey }).catch((e: Error) => e);
      expect(String(error)).toMatch(/belongs to another bridge address.*both variables/);
      expect(String(error)).not.toMatch(/fake-|example/);

      const prompts = {
        confirmReuseRestKey: async () => false,
        askToken: async () => 'fake-typed',
      };
      expect(await resolveBridgeToken({ mcpUrl, env, restKey, prompts })).toBe('fake-typed');
    }
  );
});

it('names the fix for each wrong address', () => {
  expect(connectionReasonText('oauth-off', 'Codex')).toMatch(
    /Codex.*MCP_OAUTH_SECRET.*public URL/s
  );
  const stopped = connectionErrorText('oauth-off', 'Codex');
  expect(stopped).toMatch(/MCP_OAUTH_SECRET.*public URL.*--auth header.*AUTOMEM_MCP_TOKEN/);
  expect(stopped).not.toMatch(/local/);
  expect(connectionErrorText('bridge-open')).toBe(connectionReasonText('bridge-open'));
  expect(connectionReasonText('rest-url-given')).toContain('--endpoint');
  expect(connectionReasonText('bridge-open')).toMatch(/upgrade/i);
  expect(connectionReasonText('mcp-url-required')).toMatch(/--mcp-url.*AUTOMEM_MCP_URL/);
  expect(connectionReasonText('host-unsupported', 'OpenClaw')).toMatch(/^OpenClaw .*local/);
});

it('names each sign-in step', () => {
  expect(signInStep('claude-code')).toBe('claude mcp login plugin:automem-remote:memory');
  expect(signInStep('claude-code', { claudeCodeMode: 'settings' })).toBe('claude mcp login memory');
  expect(signInStep('codex')).toBe('codex mcp login memory');
  for (const modes of [undefined, { cursorMode: 'plugin' }]) {
    expect(signInStep('cursor', modes)).toBe(
      'open Customize → Automem → memory and sign in (this Local copy has no form to fill in)'
    );
  }
  expect(signInStep('cursor', { cursorMode: 'files' })).toBe(
    'open Settings → Tools & MCPs and sign in to memory'
  );
  expect(signInStep('grok')).toBe('run /mcps, select memory, press i');
  expect(signInStep('hermes')).toBe('hermes mcp login automem');
  expect(signInStep('copilot')).toBe('/mcp auth automem');
});

it('says what an older bridge cannot do', () => {
  const rest =
    " support replacing a memory in one step, batch store, bulk delete by tag, typed relation properties, or validity dates on update. Upgrading the AutoMem server's bridge adds them.";
  expect(bridgeGapNote('header')).toBe(`This MCP bridge does not yet${rest}`);
  expect(bridgeGapNote('oauth')).toBe(`If this MCP bridge is AutoMem 0.17, it does not yet${rest}`);
});

it('builds a connector link that carries only the name and URL', () => {
  expect(claudeConnectorLink('https://b.example/mcp')).toBe(
    'https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=AutoMem&connectorUrl=https%3A%2F%2Fb.example%2Fmcp'
  );
  expect(claudeConnectorLink('http://localhost:8080/mcp')).toBeUndefined();
});
