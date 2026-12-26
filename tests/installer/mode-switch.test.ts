import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { applyCodexSetup, runCodexSetup } from '../../src/cli/codex.js';
import type { Connection } from '../../src/cli/connection.js';
import { applyCopilotSetup, runCopilotSetup } from '../../src/cli/copilot.js';
import { applyCursorSetup, runCursorSetup } from '../../src/cli/cursor.js';
import { applyGrokSetup, runGrokSetup } from '../../src/cli/grok.js';
import { applyHermesSetup, runHermesSetup } from '../../src/cli/hermes.js';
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
    rules: path.join(home, 'AGENTS.md'),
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
      expect(await host.apply(connection)).toEqual({ stepsToDo: [] });
      expect(Object.keys(host.entries()).sort()).toEqual([host.serverName, 'other'].sort());
      expect(host.entries().other).toEqual({ command: 'other' });
      expect(host.entries()[host.serverName]).toHaveProperty(
        ...(connection.transport === 'remote' ? ['url', URL] : ['command', 'npx'])
      );
      for (const secret of ['fake-rest-key', 'fake-bridge-token']) {
        const live = liveFilesContaining(root, secret);
        if (JSON.stringify(connection).includes(secret)) expect(live).not.toEqual([]);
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

it.each([
  // By its private file, and by the name that an early Hermes setup used.
  ['codex', codexRow, HEADER, 'mine'],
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
