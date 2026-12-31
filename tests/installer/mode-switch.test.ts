import { installedServerPackage } from '../../src/server-package.js';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse as parseDotenv } from 'dotenv';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { runClaudeCodeSetup } from '../../src/cli/claude-code.js';
import { applyCodexSetup, runCodexSetup } from '../../src/cli/codex.js';
import type { Connection } from '../../src/cli/connection.js';
import { applyCopilotSetup, runCopilotSetup } from '../../src/cli/copilot.js';
import { applyCursorSetup, runCursorSetup } from '../../src/cli/cursor.js';
import { installCursorPlugin } from '../../src/cli/cursor-plugin.js';
import { applyGrokSetup, runGrokSetup } from '../../src/cli/grok.js';
import { applyHermesSetup, runHermesSetup } from '../../src/cli/hermes.js';
import { runMigration } from '../../src/cli/migrate.js';
import { runUninstall } from '../../src/cli/uninstall.js';
import {
  backupsContaining,
  isOwnerOnly,
  liveFilesContaining,
  snapshot,
} from '../helpers/file-scan.js';

// One contract for every host the installer can connect remotely: it keeps one
// AutoMem entry through every change of mode, leaves nothing of the old mode in
// use, removes all of it on uninstall, and never touches someone else's server.

const URL = 'https://b.example/mcp';
const local = { transport: 'stdio', apiUrl: 'https://api.example', apiKey: 'fake-rest-key' };
const oauth = { transport: 'remote', auth: 'oauth', mcpUrl: URL };
const header = { ...oauth, auth: 'header', token: 'fake-bridge-token' };
const MODES = [
  ['local', local],
  ['header', header],
  ['oauth', oauth],
] as Array<[string, Connection]>;
const [[, LOCAL], [, HEADER], [, OAUTH]] = MODES;

interface HostRow {
  /** Folder that holds automem/. */
  home: string;
  apply(connection: Connection, dryRun?: boolean): Promise<unknown>;
  uninstall(): Promise<unknown>;
  /** The host's own command, and the rules file that it writes. */
  command?(...args: string[]): Promise<void>;
  rules?: string;
  /** Write an unrelated server `other`; with a url, also someone's entry, under our name. */
  seedForeign(url?: string, name?: string): void;
  /** Every MCP server in the host's config. */
  entries(): Record<string, unknown>;
  serverName: string;
}

let root: string;
let project: string;

const quiet = true;
/** Give our entry another name, as a user can. */
function renameEntry(host: HostRow, to: string): void {
  const file = fs
    .readdirSync(host.home)
    .find((it) => /^(config\.(toml|yaml)|mcp(-config)?\.json)$/.test(it));
  const config = path.join(host.home, file as string);
  const text = fs.readFileSync(config, 'utf8');
  write(
    config,
    text
      .replaceAll(`[mcp_servers.${host.serverName}`, `[mcp_servers.${to}`)
      .replace(`"${host.serverName}":`, `"${to}":`)
      .replace(`  ${host.serverName}:`, `  ${to}:`)
  );
  expect(Object.keys(host.entries()).sort()).toEqual([to, 'other'].sort());
}
/** Run the command that a message ends with, through a shell as a user would. */
async function paste(message: string): Promise<void> {
  const command = message.trim().split('\n').at(-1)?.split(' run: ')[1] ?? '';
  const bin = path.join(root, 'bin');
  write(path.join(bin, 'npx'), '#!/bin/sh\nprintf \'%s\\n\' "$@"\n');
  fs.chmodSync(path.join(bin, 'npx'), 0o755);
  const words = execFileSync('/bin/sh', ['-c', command], {
    env: { PATH: bin },
    cwd: project,
    encoding: 'utf8',
  });
  const [name, host, ...args] = words.trimEnd().split('\n');
  expect(name).toBe('@verygoodplugins/mcp-automem@latest');
  const run = {
    codex: runCodexSetup,
    grok: runGrokSetup,
    hermes: runHermesSetup,
    cursor: runCursorSetup,
    copilot: runCopilotSetup,
  }[host];
  const cwd = vi.spyOn(process, 'cwd').mockReturnValue(project);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.stubEnv('AUTOMEM_API_KEY', 'fake-new-key');
  vi.stubEnv('AUTOMEM_API_URL', '');
  await run?.(args.map((it) => (it === 'YOUR_API_URL' ? 'https://api.example' : it)));
  cwd.mockRestore();
}
/** Replace every MCP server in the host's config. */
function writeServers(host: HostRow, servers: Record<string, unknown>): void {
  const [yaml, toml, ...jsons] = ['config.yaml', 'config.toml', 'mcp.json', 'mcp-config.json'].map(
    (it) => path.join(host.home, it)
  );
  const json = jsons.find((file) => fs.existsSync(file));
  if (json) write(json, JSON.stringify({ mcpServers: servers }));
  else if (fs.existsSync(yaml))
    write(yaml, stringifyYaml({ mcp_servers: servers }, { aliasDuplicateObjects: false }));
  else write(toml, stringifyToml({ mcp_servers: servers }));
}
const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};

/** Codex and Grok Build keep their servers in the same kind of file. */
function tomlRow(home: string): Omit<HostRow, 'apply' | 'uninstall' | 'command'> {
  const config = path.join(home, 'config.toml');
  return {
    home,
    serverName: 'memory',
    seedForeign: (url, name = 'memory') =>
      write(
        config,
        `[mcp_servers.other]\ncommand = "other"\n${url ? `\n[mcp_servers.${name}]\nurl = "${url}"\n` : ''}`
      ),
    entries: () =>
      (parseToml(fs.readFileSync(config, 'utf8')) as { mcp_servers: Record<string, unknown> })
        .mcp_servers,
  };
}

function codexRow(): HostRow {
  return {
    ...tomlRow(path.join(root, '.codex')),
    apply: (connection, dryRun) =>
      applyCodexSetup({
        connection,
        dryRun,
        quiet,
        rulesPath: path.join(project, 'AGENTS.md'),
        runCommand: () => ({ code: 0, stdout: '  http_headers_helper: <redacted>', stderr: '' }),
      }),
    uninstall: () => runUninstall({ platform: 'codex', projectDir: project, yes: true, quiet }),
    command: (...args) =>
      runCodexSetup(['--quiet', '--rules', path.join(project, 'AGENTS.md'), ...args]),
    rules: path.join(project, 'AGENTS.md'),
  };
}

function grokRow(): HostRow {
  const home = path.join(root, '.grok');
  return {
    ...tomlRow(home),
    apply: (connection, dryRun) => applyGrokSetup({ connection, dryRun, quiet }),
    uninstall: () => runUninstall({ platform: 'grok', projectDir: home, yes: true, quiet }),
    command: (...args) => runGrokSetup(['--quiet', ...args]),
    rules: path.join(home, 'AGENTS.md'),
  };
}

function hermesRow(): HostRow {
  const home = path.join(root, '.hermes');
  const config = path.join(home, 'config.yaml');
  return {
    home,
    serverName: 'automem',
    apply: (connection, dryRun) => applyHermesSetup({ connection, dryRun, quiet, mode: 'mcp' }),
    uninstall: () => runUninstall({ platform: 'hermes', projectDir: home, yes: true, quiet }),
    command: (...args) => runHermesSetup(['--quiet', ...args]),
    rules: path.join(home, 'SOUL.md'),
    seedForeign: (url, name = 'automem') =>
      write(
        config,
        stringifyYaml({
          mcp_servers: { other: { command: 'other' }, ...(url ? { [name]: { url } } : {}) },
        })
      ),
    entries: () => parseYaml(fs.readFileSync(config, 'utf8')).mcp_servers,
  };
}

/** Files mode. The plugin is a folder of its own, tested in cursor-plugin.test.ts. */
function cursorRow(): HostRow {
  const home = path.join(root, '.cursor');
  const config = path.join(home, 'mcp.json');
  return {
    home,
    serverName: 'memory',
    apply: (connection, dryRun) =>
      applyCursorSetup({ connection, dryRun, quiet, projectDir: project }),
    uninstall: () => runUninstall({ platform: 'cursor', projectDir: project, yes: true, quiet }),
    command: async (...args) => {
      const cwd = vi.spyOn(process, 'cwd').mockReturnValue(project);
      await runCursorSetup(['--quiet', ...args]).finally(() => cwd.mockRestore());
    },
    rules: path.join(project, '.cursor', 'rules', 'automem.mdc'),
    seedForeign: (url, name = 'memory') =>
      write(
        config,
        JSON.stringify({
          mcpServers: { other: { command: 'other' }, ...(url ? { [name]: { url } } : {}) },
        })
      ),
    entries: () => JSON.parse(fs.readFileSync(config, 'utf8')).mcpServers,
  };
}

function copilotRow(): HostRow {
  const home = path.join(root, '.copilot');
  const config = path.join(home, 'mcp-config.json');
  return {
    home,
    serverName: 'automem',
    apply: (connection, dryRun) =>
      applyCopilotSetup({ connection, dryRun, quiet, targetDir: home }),
    uninstall: () => runUninstall({ platform: 'copilot', projectDir: home, yes: true, quiet }),
    command: (...args) => runCopilotSetup(['--quiet', ...args]),
    rules: path.join(home, 'copilot-instructions.md'),
    seedForeign: (url, name = 'automem') =>
      write(
        config,
        JSON.stringify({
          mcpServers: { other: { command: 'other' }, ...(url ? { [name]: { url } } : {}) },
        })
      ),
    entries: () => JSON.parse(fs.readFileSync(config, 'utf8')).mcpServers,
  };
}

const ROWS: Array<[string, () => HostRow]> = [
  ['codex', codexRow],
  ['grok', grokRow],
  ['hermes', hermesRow],
  ['cursor files', cursorRow],
  ['copilot', copilotRow],
];

/**
 * Codex reads the token from our file with a POSIX shell command. On Windows its entry names
 * AUTOMEM_MCP_TOKEN instead, which the user exports, and there is no file of ours.
 */
const codexHasTokenFile = process.platform !== 'win32';
const codexWithTokenFile = codexHasTokenFile ? (['codex'] as const) : [];
const exportToken = { stepsToDo: [expect.stringContaining('Export AUTOMEM_MCP_TOKEN')] };

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-mode-switch-'));
  project = path.join(root, 'project');
  fs.mkdirSync(project);
  vi.spyOn(os, 'homedir').mockReturnValue(root);
  for (const name of Object.keys(process.env)) {
    if (name.startsWith('AUTOMEM_')) vi.stubEnv(name, '');
  }
  for (const name of ['CODEX_HOME', 'GROK_HOME', 'HERMES_HOME', 'COPILOT_HOME'])
    vi.stubEnv(name, undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

describe.each(ROWS)('%s', (name, makeHost) => {
  let host: HostRow;
  beforeEach(() => {
    host = makeHost();
  });

  it('switches modes without duplicates or leftovers', async () => {
    host.seedForeign();
    for (const connection of [LOCAL, HEADER, OAUTH, HEADER, LOCAL]) {
      const userKeepsToken = name === 'codex' && !codexHasTokenFile && connection === HEADER;
      expect(await host.apply(connection)).toEqual(
        userKeepsToken ? exportToken : { stepsToDo: [] }
      );
      expect(Object.keys(host.entries()).sort()).toEqual([host.serverName, 'other'].sort());
      expect(host.entries().other).toEqual({ command: 'other' });
      expect(host.entries()[host.serverName]).toHaveProperty(
        ...(connection.transport === 'remote' ? ['url', URL] : ['command', 'npx'])
      );
      for (const secret of ['fake-rest-key', 'fake-bridge-token']) {
        const live = liveFilesContaining(root, secret);
        if (JSON.stringify(connection).includes(secret) && !userKeepsToken)
          expect(live).not.toEqual([]);
        else expect(live).toEqual([]);
        expect(backupsContaining(root, secret).filter((file) => !isOwnerOnly(file))).toEqual([]);
      }
      expect(
        liveFilesContaining(root, 'fake-bridge-token').filter((file) => !isOwnerOnly(file))
      ).toEqual([]);
      const record = path.join(host.home, 'automem', 'mcp-entry.json');
      expect(fs.existsSync(record)).toBe(connection.transport === 'remote');
    }
  });

  it('follows the bridge to a new address and takes over a hand-written entry for it', async () => {
    host.seedForeign(`${URL}/`);
    await host.apply(OAUTH);
    expect(host.entries()[host.serverName]).toHaveProperty('url', URL);
    const mcpUrl = 'https://moved.example/mcp';
    for (const connection of [HEADER, OAUTH] as Connection[]) {
      await host.apply({ ...connection, mcpUrl } as Connection);
      expect(Object.keys(host.entries()).sort()).toEqual([host.serverName, 'other'].sort());
      expect(host.entries()[host.serverName]).toHaveProperty('url', mcpUrl);
    }
  });

  it.each(MODES)('uninstalls cleanly after %s', async (_mode, connection) => {
    host.seedForeign();
    await host.apply(connection);
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    await host.uninstall();
    const note = said.mock.calls.join('\n');
    said.mockRestore();
    expect(note).not.toContain('fake-');
    expect(Object.keys(host.entries())).toEqual(['other']);
    expect(fs.existsSync(path.join(host.home, 'automem'))).toBe(false);
    for (const secret of ['fake-rest-key', 'fake-bridge-token']) {
      expect(liveFilesContaining(root, secret)).toEqual([]);
      expect(backupsContaining(root, secret).filter((file) => !isOwnerOnly(file))).toEqual([]);
      // Whatever backup still holds one is named.
      for (const backup of backupsContaining(root, secret)) expect(note).toContain(backup);
    }
  });

  it.each(MODES)(
    'refuses a foreign server under our name and writes nothing: %s',
    async (_m, c) => {
      host.seedForeign('https://other.example/mcp');
      const before = snapshot(root);
      await expect((async () => host.apply(c))()).rejects.toThrow(/Refusing to overwrite/);
      expect(snapshot(root)).toEqual(before);
    }
  );

  it('uninstall keeps a foreign server under our name', async () => {
    host.seedForeign('https://other.example/mcp');
    const before = host.entries();
    await host.uninstall();
    expect(host.entries()).toEqual(before);
  });

  it('replaces and removes an entry that a later installer recorded', async () => {
    const recordFile = path.join(host.home, 'automem', 'mcp-entry.json');
    const fromLater = async () => {
      await host.apply(HEADER);
      const record = JSON.parse(fs.readFileSync(recordFile, 'utf8'));
      write(recordFile, JSON.stringify({ ...record, version: 2, added: 'later' }));
    };
    host.seedForeign();
    await fromLater();
    await host.apply(LOCAL);
    expect(host.entries()[host.serverName]).toHaveProperty('command', 'npx');
    await fromLater();
    await host.uninstall();
    expect(Object.keys(host.entries())).toEqual(['other']);
    expect(fs.existsSync(path.join(host.home, 'automem'))).toBe(false);
  });

  it('says how to get past a damaged record, and that advice works', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const folder = path.join(host.home, 'automem');
    // In header mode the entry of these two names our private file, which proves it is ours.
    await host.apply(['codex', 'grok'].includes(name) ? OAUTH : HEADER);
    write(path.join(folder, 'mcp-entry.json'), '{"owner":');
    for (const connection of [LOCAL, OAUTH]) {
      const before = snapshot(root);
      const error = await (async () => host.apply(connection))().catch((e: Error) => e);
      expect(String(error)).toMatch(/is damaged.*remove its entry.*delete mcp-entry\.json/);
      expect(String(error)).toContain(`"${host.serverName}"`);
      expect(String(error)).not.toContain('AutoMem did not write it');
      expect(snapshot(root)).toEqual(before);
    }
    await host.uninstall();
    expect(warn.mock.calls.flat().join()).toMatch(
      /was left in .*damaged.*files for it were removed/
    );

    fs.rmSync(folder, { recursive: true, force: true });
    host.seedForeign();
    for (const connection of [OAUTH, LOCAL]) await host.apply(connection);
    expect(Object.keys(host.entries()).sort()).toEqual([host.serverName, 'other'].sort());
  });

  it.each(MODES)('changes nothing in a dry run: %s', async (_mode, connection) => {
    host.seedForeign();
    for (const installed of [undefined, LOCAL, HEADER]) {
      if (installed) await host.apply(installed);
      const before = snapshot(root);
      await host.apply(connection, true);
      expect(snapshot(root)).toEqual(before);
    }
  });
});

// Whatever became of our entry, uninstall takes the files that only the installer writes.
describe.each(ROWS)('%s uninstall of a changed setup', (name, make) => {
  let host: HostRow;
  let recordFile: string;
  let printed: string[];
  const setRecord = (change: object) =>
    write(
      recordFile,
      JSON.stringify({ ...JSON.parse(fs.readFileSync(recordFile, 'utf8')), ...change })
    );
  const editUrl = (from: string, to: string) => {
    for (const file of fs
      .readdirSync(host.home)
      .filter((it) => /^(config|mcp(-config)?)\./.test(it))) {
      const config = path.join(host.home, file);
      write(config, fs.readFileSync(config, 'utf8').replace(from, to));
    }
  };
  beforeEach(async () => {
    host = make();
    recordFile = path.join(host.home, 'automem', 'mcp-entry.json');
    printed = [];
    const keep = (...args: unknown[]) => void printed.push(args.join(' '));
    for (const method of ['log', 'warn'] as const)
      vi.spyOn(console, method).mockImplementation(keep);
    host.seedForeign();
    await host.apply(HEADER);
    printed = [];
  });

  it.each<[string, () => void]>([
    ['the user put a server of their own there', () => host.seedForeign('https://mine.example')],
    ['the address was edited', () => editUrl(URL, 'https://edited.example/mcp')],
    ['the record is empty', () => write(recordFile, '')],
    ['the record is cut off', () => write(recordFile, '{"owner":')],
    ['the record has a later format', () => setRecord({ version: 9, url: undefined })],
  ])('%s', async (_case, change) => {
    change();
    const before = host.entries()[host.serverName];
    await host.uninstall();
    expect(fs.existsSync(path.join(host.home, 'automem'))).toBe(false);
    expect(host.entries().other).toEqual({ command: 'other' });

    const after = host.entries()[host.serverName];
    const text = printed.join('\n');
    if (after === undefined) {
      // Only an entry that names our private file is ours without a record.
      expect(['codex', 'grok']).toContain(name);
      expect(text).not.toContain('Warning');
    } else {
      expect(after).toEqual(before);
      expect(text).toContain(`Warning: the MCP server "${host.serverName}" was left in`);
      expect(text).not.toMatch(/configuration removed|Uninstall complete/);
    }
    // What may still hold the token is named.
    for (const file of liveFilesContaining(root, 'fake-bridge-token')) {
      expect(text).toContain(file);
    }
    expect(text).not.toContain('fake-');
  });
});

describe.each(ROWS)('%s and another entry for the recorded bridge', (name, make) => {
  let host: HostRow;
  let printed: string[];
  beforeEach(() => {
    host = make();
    printed = [];
    const keep = (...args: unknown[]) => void printed.push(args.join(' '));
    for (const method of ['log', 'warn', 'error'] as const)
      vi.spyOn(console, method).mockImplementation(keep);
    host.seedForeign();
  });
  const addMine = (headers?: Record<string, string>, url = URL) => {
    const field = name === 'codex' ? 'http_headers' : 'headers';
    const mine = { url, ...(headers ? { [field]: headers } : {}) };
    writeServers(host, { ...host.entries(), mine });
    return host.entries().mine;
  };

  it.each([
    ['with a token', { 'X-API-Key': 'fake-user-token' }, true],
    ['with a variable', { Authorization: 'Bearer ${MY_TOKEN}' }, false],
    ['without a header', undefined, false],
  ])('uninstall leaves it and says so: %s', async (_case, headers, holdsToken) => {
    await host.apply(HEADER);
    const mine = addMine(headers);
    printed = [];
    await host.uninstall();
    expect(host.entries()).toEqual({ other: { command: 'other' }, mine });
    expect(liveFilesContaining(root, 'fake-bridge-token')).toEqual([]);
    const warnings = printed.filter((line) => line.startsWith('Warning'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('the MCP server "mine" was left in');
    expect(warnings[0].includes('may still hold a working token')).toBe(holdsToken);
    expect(printed.join()).not.toContain('fake-');
  });

  it.each([
    ['?api_token=fake-user-token', true],
    ['?api_token=${MY_TOKEN}', false],
    ['/sse?a=&b=fake-user-token#fake-part', true],
    ['?', false],
  ])('knows it with %s behind the address, and prints none of that', async (rest, holdsToken) => {
    await host.apply(HEADER);
    const mine = addMine(undefined, `${URL}${rest}`);
    const before = snapshot(root);
    for (const connection of [HEADER, OAUTH, LOCAL]) {
      const error = await (async () => host.apply(connection))().catch((it: Error) => it.message);
      expect(error).toMatch(/^Refusing to add a second AutoMem server: .*"mine"/);
      expect((error as string).includes('may hold a working token')).toBe(holdsToken);
      expect(error).not.toMatch(/fake-|MY_TOKEN|api_token/);
    }
    expect(snapshot(root)).toEqual(before);

    printed = [];
    await host.uninstall();
    expect(host.entries()).toEqual({ other: { command: 'other' }, mine });
    const warnings = printed.filter((line) => line.startsWith('Warning'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('the MCP server "mine" was left in');
    expect(warnings[0].includes('may hold a working token')).toBe(holdsToken);
    expect(printed.join()).not.toMatch(/fake-|MY_TOKEN|api_token/);
  });

  it('uninstall leaves our own entry when it has a query now, and says so once', async () => {
    await host.apply(OAUTH);
    const own = { ...(host.entries()[host.serverName] as object), url: `${URL}?t=fake-user-token` };
    writeServers(host, { other: { command: 'other' }, [host.serverName]: own });
    printed = [];
    await host.uninstall();
    expect(host.entries()[host.serverName]).toEqual(own);
    const warnings = printed.filter((line) => line.startsWith('Warning'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/may (still )?hold (a working|the) token/);
    expect(printed.join()).not.toContain('fake-');
  });

  it('uninstall treats the recorded entry the same under a new name', async () => {
    await host.apply(OAUTH);
    renameEntry(host, 'mine');
    const before = host.entries();
    printed = [];
    await runUninstall({
      platform: name.split(' ')[0] as 'codex',
      projectDir: ['codex', 'cursor files'].includes(name) ? project : host.home,
      yes: true,
    });
    expect(host.entries()).toEqual(before);
    expect(printed.join('\n')).toContain('the MCP server "mine" was left in');
    expect(printed.join('\n')).not.toMatch(
      /configuration removed|Uninstall complete|Removing the AutoMem MCP registration/
    );
    // The second run has no record, so it has nothing to say.
    expect(fs.existsSync(path.join(host.home, 'automem'))).toBe(false);
  });

  it.each([
    ['with a token', { 'X-API-Key': 'fake-user-token' }, true],
    ['with a variable', { Authorization: 'Bearer ${MY_TOKEN}' }, false],
    ['without a header', undefined, false],
  ])('a local setup stops for it, and changes nothing: %s', async (_case, headers, holdsToken) => {
    await host.apply(HEADER);
    addMine(headers);
    const before = snapshot(root);
    for (const dryRun of [true, false]) {
      const error = await (async () => host.apply(LOCAL, dryRun))().catch(
        (it: Error) => it.message
      );
      expect(error).toMatch(/^Refusing to add a second AutoMem server: .*"mine"/);
      expect((error as string).includes('may still hold a working token')).toBe(holdsToken);
      expect(error).not.toContain('fake-');
    }
    expect(snapshot(root)).toEqual(before);
  });
});

describe.each<[string, () => HostRow, object]>([
  ['codex', codexRow, { disabled_tools: ['store_memory'], tool_timeout_sec: 90 }],
  ['grok', grokRow, { disabled_tools: ['store_memory'], tool_timeout_sec: 90 }],
  [
    'hermes',
    hermesRow,
    {
      tools: { include: ['recall_memory'], resources: true, prompts: false },
      sampling: { enabled: true },
      timeout: 90,
    },
  ],
  ['cursor files', cursorRow, { enabledTools: ['recall_memory'], timeout: 90 }],
])('%s settings that the user added to our entry', (name, make, settings) => {
  let host: HostRow;
  beforeEach(() => {
    host = make();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    host.seedForeign();
  });
  const change = (more: object) => {
    const servers = host.entries();
    writeServers(host, {
      ...servers,
      [host.serverName]: { ...(servers[host.serverName] as object), ...more },
    });
  };
  const entry = () => host.entries()[host.serverName];

  it('stay in every mode, and when a command is run again', async () => {
    await host.apply(LOCAL);
    change(settings);
    await host.command?.();
    expect(entry()).toMatchObject({ command: 'npx', ...settings });
    for (const connection of [HEADER, OAUTH, LOCAL]) {
      await host.apply(connection);
      expect(entry()).toMatchObject(settings);
    }
  });

  it('include a header only for the same bridge, and never one that signs in', async () => {
    const field = name === 'codex' ? 'http_headers' : 'headers';
    await host.apply(HEADER);
    const own = (entry() as Record<string, object | undefined>)[field];
    change({ [field]: { ...own, 'X-Team': 'a', 'x-api-key': 'fake-user-token' } });
    await host.apply(HEADER);
    expect((entry() as Record<string, unknown>)[field]).toEqual({ ...own, 'X-Team': 'a' });
    await host.apply(OAUTH);
    expect((entry() as Record<string, unknown>)[field]).toEqual({ 'X-Team': 'a' });
    await host.apply({ ...OAUTH, mcpUrl: 'https://moved.example/mcp' } as Connection);
    expect(entry()).not.toHaveProperty(field);
    expect(liveFilesContaining(root, 'fake-')).toEqual([]);
  });

  it('do not include the switch: a setup turns AutoMem on', async () => {
    await host.apply(LOCAL);
    change(name.startsWith('cursor') ? { disabled: true } : { enabled: false });
    await host.apply(LOCAL);
    expect(entry()).not.toHaveProperty('disabled');
    expect(entry()).not.toHaveProperty('enabled', false);
  });
});

describe.each(ROWS.filter(([name]) => name !== 'copilot'))(
  'the %s command and a local server under another name',
  (name, make) => {
    let host: HostRow;
    beforeEach(async () => {
      host = make();
      vi.spyOn(console, 'error').mockImplementation(() => {});
      host.seedForeign();
      await host.apply(LOCAL);
    });
    /** The URL and key that the host ends with, wherever it keeps them. */
    const saved = (leftAlone?: string) => {
      const own = Object.entries(host.entries()).filter(
        ([it]) => it !== 'other' && it !== leftAlone
      );
      expect(own).toHaveLength(1);
      const { env } = own[0][1] as { env: Record<string, string> };
      if (!env.AUTOMEM_CONNECTION_FILE) return [env.AUTOMEM_API_URL, env.AUTOMEM_API_KEY];
      const file = JSON.parse(fs.readFileSync(env.AUTOMEM_CONNECTION_FILE, 'utf8'));
      return [file.endpoint, file.apiKey];
    };

    /** Two entries of the installer with different values. */
    const twoServers = () => {
      const own = host.entries()[host.serverName] as { env: Record<string, string> };
      const two = { AUTOMEM_API_URL: 'https://two.example', AUTOMEM_API_KEY: 'fake-second-key' };
      const [one, second] = [
        ['https://api.example', 'fake-rest-key'],
        ['https://two.example', 'fake-second-key'],
      ];
      // Codex keeps the connection of its own entry in a file, so there the other one differs.
      if (name === 'codex') {
        const first = { command: 'npx', args: ['-y', '@verygoodplugins/mcp-automem'], env: two };
        return { first, mine: own, values: { first: second, mine: one } };
      }
      const mine = { ...own, env: { ...own.env, ...two } };
      return { first: own, mine, values: { first: one, mine: second } };
    };

    it('keeps its API URL and key', async () => {
      renameEntry(host, 'mine');
      await host.command?.();
      expect(saved()).toEqual(['https://api.example', 'fake-rest-key']);
    });

    it('sends its key to no other server', async () => {
      renameEntry(host, 'mine');
      await host.command?.('--endpoint', 'https://two.example');
      expect(saved()).toEqual(['https://two.example', '']);
      expect(liveFilesContaining(root, 'fake-rest-key')).toEqual([]);
    });

    it.each([
      ['ours', 'off', 'on'],
      ['the other', 'on', 'off'],
      ['both', 'off', 'off'],
    ])('is not stopped by a second one that is off: %s', async (_which, ours, theirs) => {
      if (name === 'cursor files') return; // Cursor has no such key.
      const { first, mine, values } = twoServers();
      const off = { enabled: false };
      const other = { command: 'other' };
      const forms: Array<() => void> = [
        () =>
          writeServers(host, {
            other,
            [host.serverName]: ours === 'off' ? { ...first, ...off } : first,
            mine: theirs === 'off' ? { ...mine, ...off } : mine,
          }),
      ];
      if (name === 'grok') {
        const names = [ours === 'off' && host.serverName, theirs === 'off' && 'mine'].filter(
          Boolean
        );
        forms.push(() => {
          writeServers(host, { other, [host.serverName]: first, mine });
          const config = path.join(host.home, 'config.toml');
          const text = fs.readFileSync(config, 'utf8');
          write(config, `disabled_mcp_servers = ${JSON.stringify(names)}\n${text}`);
        });
      }
      for (const form of forms) {
        form();
        await host.command?.();
        // The one that was in use, or else the one under our name. What is off may stay,
        // because it loads nothing.
        expect(saved(theirs === 'off' ? 'mine' : undefined)).toEqual(
          theirs === 'on' ? values.mine : values.first
        );
      }
    });

    it('stops when two disagree and the run does not say which', async () => {
      const { first, mine } = twoServers();
      writeServers(host, { other: { command: 'other' }, [host.serverName]: first, mine });
      if (name === 'codex') {
        const config = path.join(host.home, 'config.toml');
        write(config, `disabled_mcp_servers = ["mine"]\n${fs.readFileSync(config, 'utf8')}`);
      }
      const before = snapshot(root);
      for (const flags of [['--dry-run'], []]) {
        const error = await host.command?.(...flags).catch((it: Error) => it.message);
        expect(error).toMatch(/have different API URLs or keys/);
        expect(error).not.toMatch(/fake-|two\.example/);
      }
      expect(snapshot(root)).toEqual(before);
      await host.command?.('--endpoint', 'https://two.example');
      expect(saved()).toEqual(['https://two.example', 'fake-second-key']);
      expect(liveFilesContaining(root, 'fake-rest-key')).toEqual([]);
    });
  }
);

it.each(['memory', 'mine'])(
  'hermes in provider mode takes the place of a local server named %s',
  async (name) => {
    const host = hermesRow();
    host.seedForeign();
    await host.apply(LOCAL);
    renameEntry(host, name);
    const before = snapshot(root);
    await host.command?.('--mode', 'provider', '--dry-run');
    expect(snapshot(root)).toEqual(before);
    await host.command?.('--mode', 'provider');
    expect(host.entries()).toEqual({ other: { command: 'other' } });
    const env = fs.readFileSync(path.join(host.home, '.env'), 'utf8');
    expect(env).toContain('AUTOMEM_API_URL=https://api.example');
    expect(env).toContain('AUTOMEM_API_KEY=fake-rest-key');
  }
);

it.each(['provider', 'both'])('hermes --mode %s refuses such an --endpoint too', async (mode) => {
  const host = hermesRow();
  await host.apply(HEADER);
  const before = snapshot(root);
  const run = host.command?.('--mode', mode, '--endpoint', 'YOUR_API_URL');
  await expect(run).rejects.toThrow('The AutoMem API URL is not a valid http:// or https:// URL.');
  expect(snapshot(root)).toEqual(before);
});

it('hermes in provider mode leaves a local server that the user changed', async () => {
  const host = hermesRow();
  host.seedForeign();
  await host.apply(LOCAL);
  const mine = { ...(host.entries().automem as object), args: ['/fake/mcp-automem'] };
  writeServers(host, { mine });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const before = snapshot(root);
  const setProvider = (...flags: string[]) => host.command?.('--mode', 'provider', ...flags);
  // Without an API URL it stops as the other modes do.
  for (const flags of [['--dry-run'], []])
    await expect(setProvider(...flags)).rejects.toThrow(
      /^Refusing to add a second AutoMem server: .* already has one, "mine"/
    );
  const given = ['--endpoint', 'https://two.example'];
  await setProvider(...given, '--dry-run');
  expect(snapshot(root)).toEqual(before);
  expect(warn.mock.calls).toEqual([[expect.stringMatching(/"mine" would be left in .*API key/)]]);

  warn.mockClear();
  await setProvider(...given);
  expect(host.entries()).toEqual({ mine });
  expect(warn.mock.calls).toEqual([[expect.stringMatching(/"mine" was left in .*API key/)]]);
  expect(warn.mock.calls.join()).not.toContain('fake-');

  // The address is saved now, so a run without one goes on too.
  warn.mockClear();
  await setProvider();
  expect(warn).toHaveBeenCalledTimes(1);
});

it('hermes in provider mode says nothing about a server that is switched off', async () => {
  const host = hermesRow();
  host.seedForeign();
  await host.apply(LOCAL);
  const mine = { ...(host.entries().automem as object), args: ['/fake/mcp-automem'] };
  writeServers(host, { mine: { ...mine, enabled: false } });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  await host.command?.('--mode', 'provider');
  expect(warn).not.toHaveBeenCalled();
});

it('hermes in provider mode names the changed server also after a bridge', async () => {
  const host = hermesRow();
  host.seedForeign();
  await host.apply(OAUTH);
  const mine = { command: 'npx', args: ['/fake/mcp-automem'] };
  writeServers(host, { ...host.entries(), mine });
  const before = snapshot(root);
  await expect(host.command?.('--mode', 'provider')).rejects.toThrow(/already has one, "mine"/);
  expect(snapshot(root)).toEqual(before);
});

it.each(['mcp', 'both', 'provider'])(
  'hermes --mode %s says that it replaced another server, and where it is',
  async (mode) => {
    const host = hermesRow();
    const theirs = { command: 'their-server', args: ['--fast'] };
    const memory = { command: 'npx', args: ['-y', '@verygoodplugins/mcp-automem'], env: {} };
    host.seedForeign();
    writeServers(host, { other: { command: 'other' }, automem: theirs, memory });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const before = snapshot(root);
    const run = (...flags: string[]) =>
      host.command?.('--mode', mode, '--endpoint', 'https://api.example', ...flags);
    await run('--dry-run');
    expect(warn.mock.calls.join()).toMatch(/would (remove|replace) it, and keep the old entry/);
    expect(snapshot(root)).toEqual(before);

    warn.mockClear();
    await run();
    expect(warn).toHaveBeenCalledTimes(1);
    const [, verb, backup] =
      /This run (\w+) it\. The old entry is in the backup (.*)\.$/.exec(warn.mock.calls[0][0]) ??
      [];
    expect(verb).toBe(mode === 'provider' ? 'removed' : 'replaced');
    expect(parseYaml(fs.readFileSync(backup, 'utf8')).mcp_servers.automem).toEqual(theirs);
    expect(JSON.stringify(host.entries())).not.toContain('their-server');

    warn.mockClear();
    await run();
    expect(warn).not.toHaveBeenCalled();
  }
);

describe('hermes in mode both with a bridge', () => {
  let host: HostRow;
  let said: () => string;
  beforeEach(async () => {
    host = hermesRow();
    host.seedForeign();
    const calls = (['error', 'warn'] as const).map(
      (it) => vi.spyOn(console, it).mockImplementation(() => {}).mock.calls
    );
    said = () => calls.flat(2).join('\n');
    await applyHermesSetup({
      connection: HEADER,
      mode: 'both',
      endpoint: 'https://api.example',
      apiKey: 'fake-rest-key',
      quiet,
    });
  });
  const provider = () =>
    parseYaml(fs.readFileSync(path.join(host.home, 'config.yaml'), 'utf8')).memory;

  it('keeps the mode when no mode is given, and does not touch the saved API', async () => {
    const before = snapshot(root);
    vi.stubEnv('AUTOMEM_API_URL', 'https://env.example');
    vi.stubEnv('AUTOMEM_API_KEY', 'fake-env-key');
    await host.command?.('--dry-run');
    await host.command?.();
    expect(snapshot(root)).toEqual(before);

    const plugin = path.join(host.home, 'plugins', 'automem', 'plugin.yaml');
    const current = fs.readFileSync(plugin, 'utf8');
    write(plugin, 'old');
    await host.command?.();
    expect(fs.readFileSync(plugin, 'utf8')).toBe(current);

    await paste(said());
    expect(host.entries()[host.serverName]).toHaveProperty('command', 'npx');
    expect(provider()).toEqual({ provider: 'automem' });
  });

  it('needs no API to keep the mode, also when the saved one is gone', async () => {
    write(path.join(host.home, '.env'), '');
    await host.command?.();
    expect(said()).toContain('Kept the MCP bridge connection "automem"');
    expect(provider()).toEqual({ provider: 'automem' });
  });

  it('gives the provider the key that is passed, and changes nothing else', async () => {
    const envFile = path.join(host.home, '.env');
    const saved = () => parseDotenv(fs.readFileSync(envFile, 'utf8'));
    const config = fs.readFileSync(path.join(host.home, 'config.yaml'), 'utf8');
    const before = { files: snapshot(root), env: saved() };
    // The saved key is for the saved URL, so an exported one does not move the new key.
    vi.stubEnv('AUTOMEM_API_URL', 'https://env.example');
    await host.command?.('--api-key', 'fake-new-key', '--dry-run');
    expect(snapshot(root)).toEqual(before.files);

    await host.command?.('--api-key', 'fake-new-key');
    expect(saved()).toEqual({ ...before.env, AUTOMEM_API_KEY: 'fake-new-key' });
    expect(fs.readFileSync(path.join(host.home, 'config.yaml'), 'utf8')).toBe(config);
    expect(liveFilesContaining(root, 'fake-rest-key')).toEqual([]);
    expect(said()).not.toContain('fake-new-key');
  });

  it('stops for a key that has no saved API URL to go with', async () => {
    write(path.join(host.home, '.env'), 'AUTOMEM_MCP_TOKEN=fake-bridge-token\n');
    // The provider does not read this one, and would send the key to its default URL.
    const file = path.join(host.home, 'config.yaml');
    const config = parseYaml(fs.readFileSync(file, 'utf8'));
    config.mcp_servers[host.serverName].env = { AUTOMEM_API_URL: 'https://api.example' };
    write(file, stringifyYaml(config));
    const before = snapshot(root);
    await expect(host.command?.('--api-key', 'fake-new-key')).rejects.toThrow(
      'Set AUTOMEM_API_URL and AUTOMEM_API_KEY'
    );
    expect(snapshot(root)).toEqual(before);
    vi.stubEnv('AUTOMEM_API_URL', 'https://env.example');
    await host.command?.('--api-key', 'fake-new-key');
    expect(parseDotenv(fs.readFileSync(path.join(host.home, '.env'), 'utf8'))).toEqual({
      AUTOMEM_MCP_TOKEN: 'fake-bridge-token',
      AUTOMEM_API_URL: 'https://env.example',
      AUTOMEM_API_KEY: 'fake-new-key',
    });
  });

  it('stops for a key that nothing would use', async () => {
    const refused = async (...args: string[]) => {
      const before = snapshot(root);
      await expect(host.command?.('--api-key', 'fake-new-key', ...args)).rejects.toThrow(
        /^Nothing would use the key from --api-key/
      );
      expect(snapshot(root)).toEqual(before);
    };
    await refused('--mode', 'mcp');
    await host.command?.('--mode', 'mcp');
    await refused();
  });

  it('still changes to the mode that is given', async () => {
    await host.command?.('--mode', 'mcp');
    expect(host.entries()[host.serverName]).toHaveProperty('url', URL);
    expect(provider()).toEqual({ provider: '' });
    expect(liveFilesContaining(root, 'fake-rest-key')).toEqual([]);
  });

  it.each([[], ['--endpoint', 'https://api.example']])(
    'says that --mode provider removes the bridge: %j',
    async (...flags) => {
      const line = 'the MCP bridge connection "automem" from';
      await host.command?.('--mode', 'provider', '--dry-run', ...flags);
      expect(said()).toContain(`Would remove ${line}`);
      expect(host.entries()).toHaveProperty(host.serverName);
      await host.command?.('--mode', 'provider', ...flags);
      expect(said()).toContain(`Removed ${line}`);
      expect(Object.keys(host.entries())).toEqual(['other']);
      expect(provider()).toEqual({ provider: 'automem' });
      const times = said().split(line).length;
      await host.command?.('--mode', 'provider', ...flags);
      expect(said().split(line)).toHaveLength(times);
    }
  );
});

it.each([undefined, 'OTHER_NAME=1\n'])(
  'hermes in mode both keeps no copy of the token it has just written, with .env %j',
  async (before) => {
    const host = hermesRow();
    host.seedForeign();
    const env = path.join(host.home, '.env');
    if (before) write(env, before);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await applyHermesSetup({
      connection: HEADER,
      mode: 'both',
      endpoint: 'https://api.example',
      apiKey: 'fake-rest-key',
      quiet,
    });
    expect(fs.readFileSync(env, 'utf8')).toContain('AUTOMEM_MCP_TOKEN=fake-bridge-token');
    expect(fs.readFileSync(env, 'utf8')).toContain('AUTOMEM_API_KEY=fake-rest-key');
    for (const secret of ['fake-bridge-token', 'fake-rest-key'])
      expect(backupsContaining(root, secret)).toEqual([]);
    const backups = fs.readdirSync(host.home).filter((it) => it.startsWith('.env.'));
    expect(backups.map((it) => fs.readFileSync(path.join(host.home, it), 'utf8'))).toEqual(
      before ? [before] : []
    );
  }
);

it('hermes in provider mode leaves another entry for the bridge, and says so', async () => {
  const host = hermesRow();
  host.seedForeign();
  await host.apply(OAUTH);
  renameEntry(host, 'mine');
  const before = host.entries();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  await host.command?.('--mode', 'provider', '--endpoint', 'https://api.example');
  expect(host.entries()).toEqual(before);
  expect(warn.mock.calls.join()).toContain('the MCP server "mine" was left in');
});

// Two entries for AutoMem give a host every memory tool twice.
describe.each(ROWS.filter(([name]) => name !== 'cursor files'))(
  '%s uninstall with the local server under another name',
  (name, make) => {
    let host: HostRow;
    let printed: string[];
    const uninstall = (isQuiet: boolean, dryRun = false) =>
      runUninstall({
        platform: name as 'codex' | 'grok' | 'hermes' | 'copilot',
        projectDir: name === 'codex' ? project : host.home,
        yes: true,
        dryRun,
        quiet: isQuiet,
      });
    beforeEach(async () => {
      host = make();
      host.seedForeign();
      await host.apply(LOCAL);
      renameEntry(host, 'mine');
      printed = [];
      const keep = (...args: unknown[]) => void printed.push(args.join(' '));
      for (const method of ['log', 'warn', 'error'] as const)
        vi.spyOn(console, method).mockImplementation(keep);
    });

    it('removes it with its key', async () => {
      await uninstall(false);
      expect(host.entries()).toEqual({ other: { command: 'other' } });
      expect(liveFilesContaining(root, 'fake-rest-key')).toEqual([]);
      expect(printed.filter((line) => line.startsWith('Warning'))).toEqual([]);
      expect(printed.join()).toContain('Uninstall complete');
    });

    it.each([true, false])(
      'leaves one that the user changed, and says so: quiet %s',
      async (is) => {
        const mine = { ...(host.entries().mine as object), args: ['-y', '/fake/mcp-automem'] };
        writeServers(host, { other: { command: 'other' }, mine });
        await uninstall(is);
        expect(host.entries()).toEqual({ other: { command: 'other' }, mine });
        const warnings = printed.filter((line) => line.startsWith('Warning'));
        expect(warnings).toEqual([expect.stringMatching(/"mine" was left in .*working API key/)]);
        expect(printed.join('\n')).not.toMatch(
          /configuration removed|Removed \d|Uninstall complete|fake-rest/
        );
      }
    );

    it('changes nothing in a dry run, and names one that would stay', async () => {
      const own = host.entries().mine as object;
      const edited = { ...own, args: ['-y', '/fake/mcp-automem'] };
      writeServers(host, { mine: own, edited });
      const before = snapshot(root);
      await uninstall(true, true);
      expect(snapshot(root)).toEqual(before);
      expect(printed).toEqual([expect.stringContaining('server "edited" would be left in')]);
    });
  }
);

it('copilot uninstall leaves an AutoMem server named memory without --clean-all', async () => {
  const host = copilotRow();
  const memory = { command: 'npx', args: ['-y', '/fake/mcp-automem'], env: {} };
  write(path.join(host.home, 'mcp-config.json'), JSON.stringify({ mcpServers: { memory } }));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  await host.uninstall();
  expect(host.entries()).toEqual({ memory });
  expect(warn.mock.calls).toEqual([[expect.stringContaining('server "memory" was left in')]]);

  warn.mockClear();
  const dir = { projectDir: host.home, yes: true, quiet };
  await runUninstall({ platform: 'copilot', cleanAll: true, ...dir });
  expect(host.entries()).toEqual({});
  expect(warn).not.toHaveBeenCalled();
});

describe.each(ROWS)('%s ends with one server', (_n, make) => {
  let host: HostRow;
  let configFile: string;
  beforeEach(async () => {
    host = make();
    host.seedForeign();
    configFile = path.join(
      host.home,
      fs
        .readdirSync(host.home)
        .find((file) => /^(config\.|mcp(-config)?\.json$)/.test(file)) as string
    );
  });
  const rename = () => renameEntry(host, 'mine');
  // YAML may emit the alias as a bare scalar. A direct pin begins with @ and needs quotes.
  const withUserPin = () => {
    const config = fs.readFileSync(configFile, 'utf8');
    const quoted = JSON.stringify(installedServerPackage);
    return config.replace(
      config.includes(quoted) ? quoted : installedServerPackage,
      '"@verygoodplugins/mcp-automem@0.19.0"'
    );
  };

  it.each([
    ['OAuth', OAUTH],
    ['header', HEADER],
  ])('%s removes a renamed local entry of the installer', async (_mode, connection) => {
    await host.apply(LOCAL);
    rename();
    const before = snapshot(root);
    await host.apply(connection, true);
    expect(snapshot(root)).toEqual(before);
    await host.apply(connection);
    expect(Object.keys(host.entries()).sort()).toEqual([host.serverName, 'other'].sort());
    expect(liveFilesContaining(root, 'fake-rest-key')).toEqual([]);
    expect(backupsContaining(root, 'fake-rest-key').filter((it) => !isOwnerOnly(it))).toEqual([]);
  });

  it.each([URL, `${URL}/`, `${URL}/sse`])(
    'stops for %s under another name, and writes nothing',
    async (url) => {
      host.seedForeign(url, 'mine');
      for (const dryRun of [true, false]) {
        const before = snapshot(root);
        await expect((async () => host.apply(OAUTH, dryRun))()).rejects.toThrow(
          /^Refusing to add a second AutoMem server: .* already has one, "mine"/
        );
        expect(snapshot(root)).toEqual(before);
      }
    }
  );

  it('stops for a local entry that the user changed', async () => {
    await host.apply(LOCAL);
    rename();
    write(configFile, withUserPin());
    const before = snapshot(root);
    await expect((async () => host.apply(HEADER))()).rejects.toThrow(/"mine"/);
    expect(snapshot(root)).toEqual(before);
  });

  it('a server that is switched off is left alone and stops nothing', async () => {
    await host.apply(LOCAL);
    rename();
    // Pinned, so that it is the user's own.
    const pinned = withUserPin();
    if (configFile.endsWith('.json')) return; // Cursor and Copilot have no such key.
    const forms = configFile.endsWith('.toml')
      ? [pinned.replace('enabled = true', 'enabled = false')]
      : ['false', 'off'].map((no) => pinned.replace('  mine:\n', `  mine:\n    enabled: ${no}\n`));
    if (host.home.endsWith('.grok')) forms.push(`disabled_mcp_servers = ["mine"]\n${pinned}`);
    for (const form of forms) {
      expect(form).not.toBe(pinned);
      for (const connection of [HEADER, LOCAL]) {
        fs.rmSync(path.join(host.home, 'automem'), { recursive: true, force: true });
        write(configFile, form);
        const { mine } = host.entries();
        await host.apply(connection);
        expect(Object.keys(host.entries()).sort()).toEqual(
          [host.serverName, 'mine', 'other'].sort()
        );
        expect(host.entries().mine).toEqual(mine);
      }
    }
  });

  it('a key that the host does not read switches nothing off', async () => {
    const mine = { command: 'npx', args: ['-y', '@verygoodplugins/mcp-automem@0.19.0'] };
    const keys = [
      { disabled: true },
      ...(configFile.endsWith('.json') ? [{ enabled: false }] : []),
      // Hermes takes a number as on.
      ...(configFile.endsWith('.yaml') ? [{ enabled: 0 }] : []),
    ];
    for (const key of keys) {
      writeServers(host, { other: { command: 'other' }, mine: { ...mine, ...key } });
      const before = snapshot(root);
      await expect((async () => host.apply(HEADER))()).rejects.toThrow(/^Refusing to add a second/);
      expect(snapshot(root)).toEqual(before);
    }
    if (!host.home.endsWith('.codex')) return;
    // A list of Grok Build, which Codex does not read.
    write(configFile, stringifyToml({ disabled_mcp_servers: ['mine'], mcp_servers: { mine } }));
    const before = snapshot(root);
    for (const connection of [HEADER, LOCAL])
      await expect((async () => host.apply(connection))()).rejects.toThrow(
        /^Refusing to add a second/
      );
    expect(snapshot(root)).toEqual(before);
  });

  it('a local setup leaves one server too', async () => {
    await host.apply(LOCAL);
    rename();
    await host.apply(LOCAL);
    // Cursor updates the one registration it finds, under the name it has.
    const kept = host.home.endsWith('.cursor') ? 'mine' : host.serverName;
    expect(Object.keys(host.entries()).sort()).toEqual([kept, 'other'].sort());

    if (kept === 'mine') return;
    rename();
    write(configFile, withUserPin());
    const before = snapshot(root);
    await expect((async () => host.apply(LOCAL))()).rejects.toThrow(/"mine"/);
    expect(snapshot(root)).toEqual(before);
  });
});

/**
 * Run `work` again and again, each time with a later file operation that fails, until none
 * is left. After every failure it is run once more without one. A full disk fails every
 * operation from there on, so what the installer does to put things back fails too.
 */
async function failEachStep(
  prepare: () => Promise<unknown>,
  work: () => Promise<unknown>,
  diskFull: boolean
) {
  const names = ['writeFileSync', 'openSync', 'copyFileSync', 'renameSync', 'unlinkSync'] as const;
  for (let failing = 1; ; failing += 1) {
    await prepare();
    let step = 0;
    const spies = names.map((method) => {
      const real = fs[method] as (...args: unknown[]) => unknown;
      return vi.spyOn(fs, method).mockImplementation(((...args: unknown[]) => {
        step += 1;
        if (step === failing || (diskFull && step > failing))
          throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
        return real(...args);
      }) as never);
    });
    await work().catch(() => undefined);
    for (const spy of spies) spy.mockRestore();
    if (step < failing) return failing;
    // Backups are named by the millisecond.
    await new Promise((resolve) => setTimeout(resolve, 2));
    await work();
  }
}

describe.each(ROWS)('%s, run again after a failure', (_n, make) => {
  let host: HostRow;
  beforeEach(() => {
    host = make();
    for (const method of ['log', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation(() => {});
    }
  });
  const connected = async () => {
    fs.rmSync(host.home, { recursive: true, force: true });
    host.seedForeign();
    await host.apply(HEADER);
  };

  it.each([false, true])('finishes the uninstall (disk full: %s)', async (diskFull) => {
    const uninstall = async () => {
      await host.uninstall();
      if (vi.isMockFunction(fs.writeFileSync)) return;
      expect(liveFilesContaining(root, 'fake-bridge-token')).toEqual([]);
      expect(Object.keys(host.entries())).toEqual(['other']);
      expect(fs.existsSync(path.join(host.home, 'automem'))).toBe(false);
    };
    expect(await failEachStep(connected, uninstall, diskFull)).toBeGreaterThan(3);
  });

  it.each([
    ['OAuth', false, OAUTH],
    ['OAuth', true, OAUTH],
    ['local', false, LOCAL],
    ['local', true, LOCAL],
  ])('finishes the move to %s (disk full: %s)', async (_mode, diskFull, connection) => {
    const move = async () => {
      await host.apply(connection);
      if (vi.isMockFunction(fs.writeFileSync)) return;
      expect(liveFilesContaining(root, 'fake-bridge-token')).toEqual([]);
      expect(Object.keys(host.entries()).sort()).toEqual([host.serverName, 'other'].sort());
    };
    expect(await failEachStep(connected, move, diskFull)).toBeGreaterThan(3);
  });
});

describe.each(ROWS)('the %s command with an --endpoint that is no URL', (_name, make) => {
  it.each(['YOUR_API_URL', 'ftp://api.example', 'localhost:8001'])(
    'refuses %s and keeps the bridge entry',
    async (value) => {
      const host = make();
      host.seedForeign();
      await host.apply(HEADER);
      const before = snapshot(root);
      for (const more of [['--dry-run'], []]) {
        const run = host.command?.('--endpoint', value, ...more);
        if (!run) return;
        await expect(run).rejects.toThrow(/valid http|HTTP or HTTPS URL/);
        await expect(run).rejects.not.toThrow(value);
      }
      expect(snapshot(root)).toEqual(before);
    }
  );
});

describe.each(ROWS)('the %s command without a server', (_name, make) => {
  let host: HostRow;
  let printed: () => string;
  const command = (...args: string[]) => host.command?.(...args);
  beforeEach(() => {
    host = make();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    printed = () => spy.mock.calls.flat().join('\n');
  });

  it('leaves a remote server that the user wrote, and installs the rules', async () => {
    host.seedForeign('https://mine.example/mcp');
    const before = host.entries();
    await command('--dry-run');
    expect(fs.existsSync(host.rules as string)).toBe(false);
    await command();
    expect(host.entries()).toEqual(before);
    expect(fs.existsSync(host.rules as string)).toBe(true);
    expect(printed()).toContain(`Left the remote MCP server "${host.serverName}" in`);
    // A server in the command is a request to replace it, which is refused.
    await expect(command('--endpoint', 'https://api.example')).rejects.toThrow(
      'Refusing to overwrite'
    );
    expect(host.entries()).toEqual(before);
  });

  it.each([HEADER, OAUTH])('keeps the bridge connection of the installer: %j', async (to) => {
    host.seedForeign();
    await host.apply(LOCAL);
    await host.apply(to);
    const before = snapshot(root);
    fs.rmSync(host.rules as string);
    await command('--dry-run');
    expect(fs.existsSync(host.rules as string)).toBe(false);
    await command();
    expect(snapshot(root)).toEqual(before);
    // Also with a server in the environment, which the user did not name for this run.
    vi.stubEnv('AUTOMEM_API_URL', 'https://env.example');
    await command();
    expect(snapshot(root)).toEqual(before);

    const lines = printed().split('\n');
    expect(new Set(lines).size).toBe(1);
    expect(lines[0]).toContain(`Kept the MCP bridge connection "${host.serverName}" in`);
    expect(lines[0]).toContain(
      'set AUTOMEM_API_KEY to the API key of your AutoMem server and run: '
    );
    expect(lines[0]).not.toContain('fake-');

    // The command that it prints does what it says.
    await paste(printed());
    expect(Object.keys(host.entries()).sort()).toEqual([host.serverName, 'other'].sort());
    expect(host.entries()[host.serverName]).toHaveProperty('command', 'npx');
    expect(liveFilesContaining(root, 'https://api.example')).not.toEqual([]);
    expect(liveFilesContaining(root, 'fake-new-key')).not.toEqual([]);
    expect(liveFilesContaining(root, 'fake-bridge-token')).toEqual([]);
    expect(fs.existsSync(path.join(host.home, 'automem', 'mcp-entry.json'))).toBe(false);
  });

  it('prints a command for the folder in use', async () => {
    host.seedForeign();
    await host.apply(OAUTH);
    const folder = path.join(root, "it's a folder");
    if (host.home.endsWith('.cursor')) {
      // Cursor has one server file. There the option is for the rules.
      await command('--dir', folder);
      fs.rmSync(folder, { recursive: true });
      await paste(printed());
      expect(fs.readdirSync(folder)).toEqual(['automem.mdc']);
      return;
    }
    fs.renameSync(host.home, folder);
    await command('--dir', folder);
    await paste(printed());
    expect(fs.existsSync(host.home)).toBe(false);
    fs.renameSync(folder, host.home);
    expect(host.entries()[host.serverName]).toHaveProperty('command', 'npx');
  });

  it('does not deny an entry that it wrote and the user changed since', async () => {
    host.seedForeign();
    await host.apply(OAUTH);
    writeServers(host, {
      ...host.entries(),
      [host.serverName]: { url: 'https://changed.example/mcp' },
    });
    const before = host.entries();
    await command();
    expect(host.entries()).toEqual(before);
    expect(printed()).toContain('wrote an entry with that name, but it was changed since');
    expect(printed()).not.toContain('did not write');
  });

  it('keeps the bridge connection under a name that the user gave it', async () => {
    host.seedForeign();
    await host.apply(OAUTH);
    renameEntry(host, 'mine');
    const before = host.entries();
    await command();
    expect(host.entries()).toEqual(before);
    expect(printed()).toContain('Kept the MCP bridge connection "mine"');
    expect(printed()).toContain('To use a local server instead, remove that entry, set ');
    // Nothing proves that the entry with this name is the installer's, so setting up a
    // local server stops instead of removing it or adding a second one.
    const files = snapshot(root);
    await expect((async () => host.apply(LOCAL))()).rejects.toThrow(
      /^Refusing to add a second AutoMem server: .* already has one, "mine"/
    );
    expect(snapshot(root)).toEqual(files);
  });

  it('does not guess an address when the user deleted the bridge entry', async () => {
    host.seedForeign();
    await host.apply(OAUTH);
    host.seedForeign();
    const before = snapshot(root);
    await expect(command()).rejects.toThrow('Set AUTOMEM_API_URL and AUTOMEM_API_KEY');
    expect(snapshot(root)).toEqual(before);
    vi.stubEnv('AUTOMEM_API_URL', 'https://env.example');
    await command();
    expect(host.entries()[host.serverName]).toHaveProperty('command', 'npx');
  });

  it('switches to the local server that the command names', async () => {
    host.seedForeign();
    await host.apply(HEADER);
    vi.stubEnv('AUTOMEM_API_KEY', 'fake-rest-key');
    await command('--endpoint', 'https://api.example');
    expect(host.entries()[host.serverName]).toHaveProperty('command', 'npx');
    expect(liveFilesContaining(root, 'fake-bridge-token')).toEqual([]);
    const backups = backupsContaining(root, 'fake-bridge-token');
    if (backups.length === 0) expect(printed()).toBe('');
    else expect(printed()).toMatch(/^Backups that may still hold the old key or token: .*\.$/);
    for (const backup of backups) expect(printed()).toContain(backup);
    expect(printed()).not.toContain('fake-');
  });
});

it('the cursor command adds no server beside the installed plugin', async () => {
  const host = cursorRow();
  installCursorPlugin({ homeDir: root, connection: OAUTH, quiet });
  const before = snapshot(root);
  const refusal = 'Refusing to add a second AutoMem server';
  await expect(host.command?.()).rejects.toThrow(refusal);
  const migration = { from: 'none', to: 'cursor', projectDir: project, quiet } as const;
  await expect(runMigration(migration)).rejects.toThrow(refusal);
  expect(snapshot(root)).toEqual(before);
});

it('cursor stops at a server of the project for the same bridge', async () => {
  const host = cursorRow();
  host.seedForeign();
  const inProject = path.join(project, '.cursor', 'mcp.json');
  const withServer = (url: string) =>
    write(inProject, JSON.stringify({ mcpServers: { mine: { url } } }));
  const refused = async (connection: Connection) => {
    const before = snapshot(root);
    await expect((async () => host.apply(connection))()).rejects.toThrow(
      `Project MCP configuration in ${inProject} overrides or duplicates AutoMem`
    );
    expect(snapshot(root)).toEqual(before);
  };
  // The bridge that this run connects to, in another spelling.
  withServer(`${URL}?name=fake`);
  await refused(OAUTH);
  // The bridge that this run leaves.
  fs.rmSync(inProject);
  await host.apply(OAUTH);
  withServer(URL);
  await refused(LOCAL);
  await refused({ ...OAUTH, mcpUrl: 'https://moved.example/mcp' } as Connection);
});

it('--clean-all names the backup of the Claude Desktop config', async () => {
  const folder =
    process.platform === 'darwin'
      ? ['Library', 'Application Support', 'Claude']
      : process.platform === 'win32'
        ? ['AppData', 'Roaming', 'Claude']
        : ['.config', 'Claude'];
  const config = path.join(root, ...folder, 'claude_desktop_config.json');
  const env = { AUTOMEM_API_URL: 'https://api.example', AUTOMEM_API_KEY: 'fake-rest-key' };
  const args = ['-y', '@verygoodplugins/mcp-automem'];
  write(config, JSON.stringify({ mcpServers: { memory: { command: 'npx', args, env } } }));
  const said = vi.spyOn(console, 'error').mockImplementation(() => {});
  await runUninstall({ platform: 'codex', projectDir: project, yes: true, quiet, cleanAll: true });
  const [backup] = backupsContaining(root, 'fake-rest-key');
  expect(backup).toContain('claude_desktop_config.json.backup.');
  expect(said.mock.calls.join()).toContain(backup);
  said.mockRestore();
});

it.each([
  // By its private file, and by the name that an early Hermes setup used.
  ...codexWithTokenFile.map((name) => [name, codexRow, HEADER, 'mine'] as const),
  ['grok', grokRow, HEADER, 'mine'],
  ['hermes', hermesRow, LOCAL, 'memory'],
] as const)(
  '%s keeps the settings of its entry under another name',
  async (_name, make, connection, name) => {
    const host = make();
    host.seedForeign();
    await host.apply(connection);
    const own = host.entries()[host.serverName] as object;
    writeServers(host, { other: { command: 'other' }, [name]: { ...own, my_timeout: 5 } });
    await host.apply(connection);
    expect(Object.keys(host.entries()).sort()).toEqual([host.serverName, 'other'].sort());
    expect(host.entries()[host.serverName]).toHaveProperty('my_timeout', 5);
  }
);

it('hermes gives AutoMem no setting of another server that had its name', async () => {
  const host = hermesRow();
  host.seedForeign();
  writeServers(host, { automem: { command: 'other', my_timeout: 5 } });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  await host.command?.('--endpoint', 'https://api.example');
  expect(host.entries().automem).toHaveProperty('command', 'npx');
  expect(host.entries().automem).not.toHaveProperty('my_timeout');
});

it('hermes connects to /mcp without what an entry said about another way to connect', async () => {
  const host = hermesRow();
  const tls = { ssl_verify: false, client_cert: '/fake/cert.pem', client_key: '/fake/key.pem' };
  const mine = { url: `${URL}/sse`, transport: 'sse', timeout: 90, ...tls };
  host.seedForeign();
  writeServers(host, { automem: mine });
  await host.apply(HEADER);
  expect(host.entries().automem).toMatchObject({ url: URL, timeout: 90, ...tls });
  expect(host.entries().automem).not.toHaveProperty('transport');
  await host.apply({ ...HEADER, mcpUrl: 'https://moved.example/mcp' } as Connection);
  await host.apply(HEADER);
  for (const key of Object.keys(tls)) expect(host.entries().automem).not.toHaveProperty(key);

  writeServers(host, { automem: mine });
  await host.apply(HEADER);
  await host.apply(LOCAL);
  expect(host.entries().automem).toHaveProperty('timeout', 90);
  for (const key of Object.keys(tls)) expect(host.entries().automem).not.toHaveProperty(key);
});

it('hermes no longer claims the token line after a change to OAuth', async () => {
  const host = hermesRow();
  host.seedForeign();
  await host.apply(HEADER);
  await host.apply(OAUTH);
  // The user adds a line of the same name for another server.
  const env = path.join(host.home, '.env');
  write(env, 'AUTOMEM_MCP_TOKEN=fake-user-token\n');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  await host.uninstall();
  expect(fs.readFileSync(env, 'utf8')).toBe('AUTOMEM_MCP_TOKEN=fake-user-token\n');
});

it('hermes still minds the saved API of its provider when an entry without one is off', async () => {
  const host = hermesRow();
  host.seedForeign();
  await host.apply(LOCAL);
  const own = host.entries().automem as object;
  writeServers(host, { automem: { ...own, env: {}, enabled: false }, mine: own });
  write(path.join(host.home, '.env'), 'AUTOMEM_API_URL=https://two.example\n');
  await expect(host.command?.()).rejects.toThrow(/have different API URLs or keys/);
});

it('the claude-code command names a backup with a key', async () => {
  const settings = path.join(root, '.claude', 'settings.json');
  write(settings, JSON.stringify({ env: { AUTOMEM_API_KEY: 'fake-old-key' } }));
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  await runClaudeCodeSetup(['--quiet']);
  expect(error.mock.calls.join()).toContain(`${settings}.bak`);
  expect(error.mock.calls.join()).not.toContain('fake-old-key');
});

it.each([
  ['codex', codexRow],
  ['grok', grokRow],
  ['hermes', hermesRow],
] as const)(
  '%s prints the same rules file in the command for a local server',
  async (name, make) => {
    const host = make();
    host.seedForeign();
    await host.apply(OAUTH);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const rules = path.join(root, 'RULES.md');
    await host.command?.('--rules', rules);
    expect(error.mock.calls.join()).toContain(`${name} --rules ${rules}`);
  }
);

it.each([
  ...codexWithTokenFile.map((name) => [name, codexRow] as const),
  ['grok', grokRow],
] as const)('%s can replace a renamed entry with its own token file', async (_name, make) => {
  const host = make();
  host.seedForeign();
  await host.apply(HEADER);
  renameEntry(host, 'mine');
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  await host.command?.();
  const said = error.mock.calls.flat().join('\n');
  expect(said).toContain('Kept the MCP bridge connection "mine"');
  expect(said).not.toContain('remove that entry');
  await paste(said);
  expect(Object.keys(host.entries()).sort()).toEqual([host.serverName, 'other'].sort());
});

describe('codex on Windows, where the user exports the bridge token', () => {
  let host: HostRow;
  const runCommand = vi.fn(() => ({ code: 0, stdout: '  http_headers_helper: x', stderr: '' }));
  const byEnvironment = { url: URL, enabled: true, bearer_token_env_var: 'AUTOMEM_MCP_TOKEN' };
  const connectWithToken = () =>
    applyCodexSetup({
      connection: HEADER,
      quiet,
      rulesPath: path.join(project, 'AGENTS.md'),
      runCommand,
    });
  beforeEach(async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    runCommand.mockClear();
    host = codexRow();
    host.seedForeign();
    expect(await connectWithToken()).toEqual(exportToken);
  });

  it('writes the name of the variable, and the token to no file', async () => {
    expect(host.entries()[host.serverName]).toEqual(byEnvironment);
    expect(fs.readdirSync(path.join(host.home, 'automem'))).toEqual(['mcp-entry.json']);
    // A Codex that can read the file changes nothing, so it is not asked.
    expect(runCommand).not.toHaveBeenCalled();
    const before = snapshot(root);
    await connectWithToken();
    expect(snapshot(root)).toEqual(before);
    for (const connection of [OAUTH, HEADER, LOCAL, HEADER]) {
      await host.apply(connection);
      expect(liveFilesContaining(root, 'fake-bridge-token')).toEqual([]);
      const entry = host.entries()[host.serverName] as Record<string, unknown>;
      expect('bearer_token_env_var' in entry).toBe(connection === HEADER);
    }
    await host.uninstall();
    expect(Object.keys(host.entries())).toEqual(['other']);
    expect(fs.existsSync(path.join(host.home, 'automem'))).toBe(false);
    expect(backupsContaining(root, 'fake-bridge-token')).toEqual([]);
  });

  it('cannot prove that a renamed entry is its own, and says to remove it', async () => {
    renameEntry(host, 'mine');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await host.command?.();
    expect(error.mock.calls.join()).toContain('Kept the MCP bridge connection "mine"');
    expect(error.mock.calls.join()).toContain('remove that entry');
    const before = snapshot(root);
    await expect(connectWithToken()).rejects.toThrow('Refusing to add a second AutoMem server');
    expect(snapshot(root)).toEqual(before);
  });
});

it('hermes in provider mode does not say that it removed a server that it left', async () => {
  const host = hermesRow();
  host.seedForeign('https://mine.example/mcp');
  const before = host.entries();
  const calls = (['error', 'warn'] as const).map(
    (it) => vi.spyOn(console, it).mockImplementation(() => {}).mock.calls
  );
  await host.command?.('--mode', 'provider');
  expect(host.entries()).toEqual(before);
  expect(calls.flat(2).join()).toContain('Left the remote MCP server "automem" in');
  expect(calls.flat(2).join()).not.toMatch(/removed/i);
});

it('hermes with a local server still goes back to mode mcp when no mode is given', async () => {
  const host = hermesRow();
  host.seedForeign();
  await host.command?.('--mode', 'both', '--endpoint', 'https://api.example');
  const provider = () =>
    parseYaml(fs.readFileSync(path.join(host.home, 'config.yaml'), 'utf8')).memory;
  expect(provider()).toEqual({ provider: 'automem' });
  await host.command?.();
  expect(provider()).toEqual({ provider: '' });
});

describe('hermes keeps the API URL and key when a run fails', () => {
  let host: HostRow;
  beforeEach(() => {
    host = hermesRow();
    for (const method of ['log', 'warn', 'error'] as const)
      vi.spyOn(console, method).mockImplementation(() => {});
  });
  const setUp = (mode: 'mcp' | 'provider' | 'both', connection?: Connection) =>
    applyHermesSetup({ quiet, mode, connection });
  const api = { AUTOMEM_API_URL: 'https://api.example', AUTOMEM_API_KEY: 'fake-rest-key' };
  const inEnvFile = () =>
    expect(parseDotenv(fs.readFileSync(path.join(host.home, '.env')))).toMatchObject(api);
  const inEntry = () => expect(host.entries().automem).toMatchObject({ env: api });

  it.each<[string, () => Promise<unknown>, () => Promise<unknown>, string[], () => void]>([
    [
      'from the local server to the provider',
      () => setUp('mcp', LOCAL),
      () => setUp('provider'),
      ['other'],
      inEnvFile,
    ],
    [
      'from a local server under another name to the provider',
      async () => {
        await setUp('mcp', LOCAL);
        renameEntry(host, 'mine');
      },
      () => setUp('provider'),
      ['other'],
      inEnvFile,
    ],
    [
      'from a server with the old name to the provider',
      async () => {
        await setUp('mcp', LOCAL);
        renameEntry(host, 'memory');
      },
      () => setUp('provider'),
      ['other'],
      inEnvFile,
    ],
    [
      'from the provider to the local server',
      () => setUp('provider', LOCAL),
      () => setUp('mcp'),
      ['automem', 'other'],
      inEntry,
    ],
    [
      'from a local server under another name to ours',
      async () => {
        await setUp('mcp', LOCAL);
        renameEntry(host, 'mine');
      },
      () => setUp('mcp'),
      ['automem', 'other'],
      inEntry,
    ],
    [
      'from the local server to a bridge and the provider',
      () => setUp('mcp', LOCAL),
      () => setUp('both', HEADER),
      ['automem', 'other'],
      inEnvFile,
    ],
  ])('%s', async (_case, before, work, names, keepsApi) => {
    const prepare = async () => {
      fs.rmSync(host.home, { recursive: true, force: true });
      host.seedForeign();
      await before();
    };
    const run = async () => {
      await work();
      if (vi.isMockFunction(fs.writeFileSync)) return;
      expect(Object.keys(host.entries()).sort()).toEqual(names);
      keepsApi();
    };
    for (const diskFull of [false, true])
      expect(await failEachStep(prepare, run, diskFull)).toBeGreaterThan(3);
  });

  const command = { command: 'npx', args: ['-y', '@verygoodplugins/mcp-automem@latest'] };
  const anchor = stringifyYaml({ x: { automem: { ...command, env: api } } }).replace('x:', 'x: &e');
  it.each([
    ['mcp_servers:\n', ['mcp', 'both'], [LOCAL]],
    ['mcp_servers: [a]\n', ['mcp', 'both'], [LOCAL]],
    ['mcp_servers: hello\n', ['mcp', 'both'], [LOCAL]],
    [`${anchor}mcp_servers: *e\n`, ['mcp', 'both'], [LOCAL]],
    ['mcp_servers:\n', ['mcp', 'both'], [HEADER, OAUTH]],
    ['memory:\n', ['both', 'provider'], [LOCAL]],
    ['memory: [a]\n', ['both'], [LOCAL, HEADER, OAUTH]],
  ] as const)('and changes nothing when it cannot write to %j', async (config, modes, ways) => {
    write(path.join(host.home, 'config.yaml'), config);
    const before = snapshot(root);
    const given = { endpoint: 'https://api.example', apiKey: 'fake-rest-key' };
    for (const mode of modes)
      for (const way of ways) {
        const run = applyHermesSetup({ quiet, mode, connection: way, ...given });
        await expect(run).rejects.toThrow(/^Expected (YAML collection|a valid index)/);
        expect(snapshot(root)).toEqual(before);
      }
  });

  it.each(['mcp', 'both'] as const)('and no copy of the key it has written: %s', async (mode) => {
    host.seedForeign();
    const config = path.join(host.home, 'config.yaml');
    const before = fs.readFileSync(config, 'utf8');
    await setUp(mode, LOCAL);
    inEntry();
    expect(backupsContaining(root, 'fake-rest-key')).toEqual([]);
    const backups = fs.readdirSync(host.home).filter((it) => it.startsWith('config.yaml.'));
    expect(backups).toHaveLength(1);
    expect(fs.readFileSync(path.join(host.home, backups[0]), 'utf8')).toBe(before);
  });
});
