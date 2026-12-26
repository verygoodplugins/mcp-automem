import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readCurrentConnection } from './current-connection.js';
import { installCursorPlugin } from './cursor-plugin.js';
import type { AgentClient } from './clients.js';

const mcpUrl = 'https://bridge.example/mcp';
let home: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-current-'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

function write(file: string, content: unknown) {
  const target = path.join(home, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, typeof content === 'string' ? content : JSON.stringify(content));
}
const roots = (): Record<AgentClient, string> => ({
  codex: path.join(home, '.codex'),
  'claude-code': path.join(home, '.claude'),
  cursor: path.join(home, '.cursor'),
  openclaw: path.join(home, '.openclaw'),
  hermes: path.join(home, '.hermes'),
  grok: path.join(home, '.grok'),
});
const current = (client: AgentClient) =>
  readCurrentConnection(client, { homeDir: home, clientRoots: roots() });
const npx = '"npx"\nargs = ["-y", "@verygoodplugins/mcp-automem"]\n';

it.each<[AgentClient, string, string, string]>([
  ['codex', '.codex/config.toml', `[mcp_servers.memory]\ncommand = ${npx}`, 'toml'],
  ['grok', '.grok/config.toml', `[mcp_servers.memory]\ncommand = ${npx}`, 'toml'],
  [
    'hermes',
    '.hermes/config.yaml',
    'mcp_servers:\n  automem:\n    command: npx\n    args: ["@verygoodplugins/mcp-automem"]\n',
    'yaml',
  ],
])('tells the bridge of %s from its local server', (client, file, local, kind) => {
  expect(current(client)).toEqual({ local: false, bridge: false });
  write(file, local);
  expect(current(client)).toEqual({ local: true, bridge: false });
  write(
    file,
    kind === 'toml'
      ? `[mcp_servers.memory]\nurl = "${mcpUrl}"\n`
      : `mcp_servers:\n  automem:\n    url: ${mcpUrl}\n`
  );
  // Without the record of the installer it is someone else's.
  expect(current(client)).toEqual({ local: false, bridge: false });
  const record = { owner: 'mcp-automem', version: 1, server: 'memory', url: mcpUrl };
  write(path.join(path.dirname(file), 'automem', 'mcp-entry.json'), record);
  expect(current(client)).toEqual({ local: false, bridge: true });
  write(file, '[[[ broken: "');
  expect(current(client)).toEqual({ local: false, bridge: false });
});

it('reads the plugins of Cursor and Claude Code', () => {
  installCursorPlugin({
    homeDir: home,
    quiet: true,
    connection: { transport: 'remote', auth: 'oauth', mcpUrl },
  });
  expect(current('cursor')).toEqual({ local: false, bridge: true });
  installCursorPlugin({
    homeDir: home,
    quiet: true,
    connection: { endpoint: 'https://a.example' },
  });
  expect(current('cursor')).toEqual({ local: true, bridge: false });

  const plugin = (name: string) => `${name}@verygoodplugins-mcp-automem`;
  write('.claude/settings.json', {
    enabledPlugins: { [plugin('automem')]: false, [plugin('automem-remote')]: true },
  });
  expect(current('claude-code')).toEqual({ local: false, bridge: true });
});
