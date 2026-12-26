import { describe, expect, it } from 'vitest';
import { renderConnectionMap } from './connection-map.js';
import type { AgentClient } from './clients.js';
import { makeTheme } from './ui/theme.js';

const plain = makeTheme(process.stdout, { color: 'never', symbols: 'ascii' });

describe('renderConnectionMap', () => {
  it('draws tools → AutoMem → storage for a local install', () => {
    const map = renderConnectionMap({
      clients: ['cursor', 'claude-code'],
      endpoint: 'http://127.0.0.1:8001',
      local: true,
      theme: plain,
    });
    expect(map).toContain('Cursor, Claude Code');
    expect(map).toContain('AutoMem  http://127.0.0.1:8001');
    expect(map).toContain('in Docker on this computer');
    expect([...map].every((char) => char.charCodeAt(0) < 128)).toBe(true);
  });

  it('describes a hosted server and an empty tool list', () => {
    const map = renderConnectionMap({
      clients: [],
      endpoint: 'https://memory.example',
      local: false,
      theme: makeTheme(process.stdout, { color: 'never', symbols: 'unicode' }),
    });
    expect(map).toContain('no AI tool yet');
    expect(map).toContain('on your host');
    expect(map).toContain('▼');
  });

  it('draws the tools on an MCP bridge apart from the local ones', () => {
    const bridge = { clients: ['codex' as const], url: 'https://b.example/mcp' };
    const only = renderConnectionMap({ clients: [], local: false, bridge, theme: plain });
    expect(only).toMatch(/Codex\n.*MCP over HTTP\n.*\n {2}MCP bridge {2}https:\/\/b\.example\/mcp/);
    expect(only).not.toContain('no AI tool yet');
    expect(only.match(/AutoMem/g)).toHaveLength(1);
    const mixed = renderConnectionMap({
      clients: ['openclaw'],
      endpoint: 'https://api.example',
      local: false,
      bridge,
      theme: plain,
    });
    expect(mixed.indexOf('Codex')).toBeLessThan(mixed.indexOf('OpenClaw'));
    expect(mixed).toMatch(/OpenClaw\n.*MCP\n.*\n {2}AutoMem {2}https:\/\/api\.example/);
  });

  it('joins a bridge and a server only when they are known to belong together', () => {
    const draw = (clients: AgentClient[], sameServer: boolean) =>
      renderConnectionMap({
        clients,
        endpoint: 'https://api.example',
        local: false,
        bridge: { clients: ['codex'], url: 'https://b.example/mcp', sameServer },
        theme: plain,
      });
    expect(draw(['openclaw'], true)).toContain('the same server as below');
    expect(draw(['openclaw'], false)).not.toContain('the same server as below');
    expect(draw([], true)).toContain('AutoMem  https://api.example');
    expect(draw([], false)).not.toContain('https://api.example');
  });
});
