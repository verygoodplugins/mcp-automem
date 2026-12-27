import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isOwnerOnly, liveFilesContaining, snapshot } from '../../tests/helpers/file-scan.js';
import {
  CLAUDE_CODE_REMOTE_PLUGIN_REF as REMOTE,
  claudeProjectSteps,
  findDoubledUserServers,
  hasClaudeAiConnector,
  installClaudeCodeRemotePlugin,
  removeClaudeUserServer,
  setClaudeUserServer,
  settleLocalClaudePlugin,
} from './claude-remote.js';
import type { PluginCommandResult, PluginCommandRunner, RemoteConnection } from './connection.js';
import type { InstallError } from './install-error.js';
import { runUninstall } from './uninstall.js';

const LOCAL = 'automem@verygoodplugins-mcp-automem';
const mcpUrl = 'https://b.example/mcp';
const oauth: RemoteConnection = { transport: 'remote', auth: 'oauth', mcpUrl };
const header: RemoteConnection = {
  transport: 'remote',
  auth: 'header',
  mcpUrl,
  token: 'fake-bridge-token',
};

// A `claude` with plugins, user servers and saved options, whose answers and exit codes are those
// Claude Code 2.1.332 gave to the same commands. `broken` replaces an answer.
type Plugin = { enabled: boolean; options: Record<string, string> };
let plugins: Record<string, Plugin>;
let calls: Array<{ args: string[]; input?: string }>;
let broken: Record<string, Partial<PluginCommandResult>>;
let listed: boolean;
let homeDir: string;

const userConfig = () => path.join(homeDir, '.claude.json');
const readServers = (): Record<string, unknown> =>
  fs.existsSync(userConfig()) ? JSON.parse(fs.readFileSync(userConfig(), 'utf8')).mcpServers : {};
const writeServers = (mcpServers: Record<string, unknown>) =>
  fs.writeFileSync(userConfig(), JSON.stringify({ mcpServers }));

/** Claude Code's own list of what is installed, which the installer reads without `claude`. */
const recordPlugins = () => {
  const folder = path.join(homeDir, '.claude', 'plugins');
  fs.mkdirSync(folder, { recursive: true });
  const content = JSON.stringify({ version: 2, plugins });
  fs.writeFileSync(path.join(folder, 'installed_plugins.json'), content);
};

const verbs = () =>
  calls.map(({ args }) => {
    const [group, verb, ...rest] = args[0] === '--settings' ? args.slice(2) : args;
    if (verb === 'configure') return rest[1] === '--json' ? 'read' : 'save';
    return group === 'mcp' ? `mcp ${verb}` : verb === 'marketplace' ? `${verb} ${rest[0]}` : verb;
  });
const enabled = () => Object.keys(plugins).filter((ref) => plugins[ref].enabled);
const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
const no = (stderr: string) => ({ code: 1, stdout: '', stderr });

function answer(verb: string, args: string[], input?: string): PluginCommandResult {
  const ref = args[2];
  const plugin = plugins[ref];
  switch (verb) {
    case 'marketplace list':
      return ok('  ❯ verygoodplugins-mcp-automem\n');
    case 'marketplace update':
      listed = true;
      return ok();
    case 'install': {
      if (!listed) return no(`Plugin "${ref}" not found in marketplace`);
      const [name, value] = args[6].split('=');
      plugins[ref] = {
        enabled: true,
        options: { ...plugin?.options, [name]: value },
      };
      recordPlugins();
      return ok();
    }
    case 'uninstall':
      delete plugins[ref];
      recordPlugins();
      return ok();
    case 'save':
      Object.assign(plugin.options, JSON.parse(input!));
      return ok();
    case 'read':
      if (!plugin) return no('No installed plugin has the id');
      return ok(
        JSON.stringify({
          inputs: { mcp_url: plugin.options.mcp_url ?? '' },
          configured: Object.keys(plugin.options),
        })
      );
    case 'enable':
    case 'disable': {
      // Without it Claude Code can pick the settings of the current project.
      if (args.slice(3).join(' ') !== '--scope user') throw new Error('no user scope');
      const enable = verb === 'enable';
      if (!plugin || plugin.enabled === enable) return no(`Plugin is already ${verb}d`);
      plugin.enabled = enable;
      return ok();
    }
    case 'list':
      return ok(
        JSON.stringify(
          Object.entries(plugins).map(([id, { enabled }]) => ({
            id,
            enabled,
            mcpServers: {
              memory:
                id === REMOTE
                  ? { type: 'http', url: '${user_config.mcp_url}' }
                  : { command: 'npx' },
            },
          }))
        )
      );
    case 'mcp add-json': {
      const { [ref]: taken, ...others } = readServers();
      if (taken) return no(`MCP server ${ref} already exists in user config`);
      writeServers({ ...others, [ref]: JSON.parse(args[3] === '-' ? input! : args[3]) });
      return ok();
    }
    case 'mcp remove': {
      const { [ref]: found, ...others } = readServers();
      if (!found) return no('No user-scoped MCP server found');
      writeServers(others);
      return ok();
    }
    default:
      return no('unknown command');
  }
}

const runCommand = (_command: string, args: string[], options?: { input?: string }) => {
  calls.push({ args, input: options?.input });
  const verb = verbs().at(-1)!;
  return verb in broken
    ? { code: 0, stdout: '', stderr: '', ...broken[verb] }
    : answer(verb, args, options?.input);
};
const install = (connection: RemoteConnection) =>
  installClaudeCodeRemotePlugin({ connection, homeDir, runCommand, dryRun: false });

beforeEach(() => {
  plugins = { [LOCAL]: { enabled: true, options: { api_key: 'fake-rest-key' } } };
  calls = [];
  broken = {};
  listed = true;
  homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "automem-claude-it's-"));
  vi.stubEnv('CLAUDE_CONFIG_DIR', undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(homeDir, { recursive: true, force: true });
});

describe('installClaudeCodeRemotePlugin', () => {
  it('saves the token on stdin, never in argv, and leaves one plugin on', async () => {
    expect(await install(header)).toMatchObject({ stepsToDo: [] });
    expect(JSON.stringify(calls.map((call) => call.args))).not.toContain('fake-bridge-token');
    const inputs = calls.flatMap((call) => call.input ?? []);
    expect(inputs.map((input) => JSON.parse(input))).toEqual([
      { mcp_url: mcpUrl, mcp_token: 'fake-bridge-token' },
    ]);
    expect(enabled()).toEqual([REMOTE]);
    expect(plugins[LOCAL].options).toEqual({ api_key: 'fake-rest-key' });
  });

  it('saves no token for OAuth, and checks everything before it turns the local plugin off', async () => {
    expect(await install(oauth)).toMatchObject({ stepsToDo: [] });
    expect(plugins[REMOTE].options).toEqual({ mcp_url: mcpUrl });
    const order = verbs();
    expect(order.indexOf('disable')).toBeGreaterThan(order.indexOf('save'));
    expect(order.slice(order.indexOf('save'), order.indexOf('disable'))).toEqual(
      expect.arrayContaining(['read', 'list'])
    );
  });

  it('works without a local plugin and on a second run', async () => {
    plugins = {};
    for (const connection of [header, header, oauth, oauth]) {
      expect(await install(connection)).toMatchObject({ stepsToDo: [] });
      expect(enabled()).toEqual([REMOTE]);
    }
  });

  it.each<[string, RemoteConnection, string, boolean]>([
    ['from header to OAuth', oauth, mcpUrl, true],
    ['to a new bridge', header, 'https://old.example/mcp', true],
    ['nowhere', header, mcpUrl, false],
  ])('drops a saved token when moving %s', async (_label, connection, savedUrl, dropped) => {
    plugins[REMOTE] = {
      enabled: true,
      options: { mcp_url: savedUrl, mcp_token: 'fake-old-token' },
    };
    broken.save = { code: 1 };
    await install(connection);
    expect(verbs().includes('uninstall')).toBe(dropped);
    // Even with the save failing, no old token sits beside a new address.
    expect(plugins[REMOTE].options.mcp_token).toBe(dropped ? undefined : 'fake-old-token');
    if (dropped) {
      const order = verbs();
      expect(order.indexOf('uninstall')).toBeLessThan(order.indexOf('install'));
      expect(order.indexOf('marketplace update')).toBeLessThan(order.indexOf('uninstall'));
    }
  });

  it('drops a token that may belong to another bridge when it cannot read the options', async () => {
    plugins[REMOTE] = {
      enabled: true,
      options: { mcp_url: 'https://old.example/mcp', mcp_token: 'fake-old-token' },
    };
    broken = { read: { stdout: 'prose' }, save: { code: 1 } };
    await install(header);
    expect(plugins[REMOTE]).toEqual({ enabled: false, options: { mcp_url: mcpUrl } });
  });

  it('says that the earlier plugin is gone when its replacement cannot be installed', async () => {
    plugins[REMOTE] = { enabled: true, options: { mcp_url: mcpUrl, mcp_token: 'fake-old-token' } };
    broken.install = { code: 1, stderr: 'network fake-old-token' };
    await expect(install(oauth)).rejects.toMatchObject({
      hint: expect.stringMatching(/^The earlier one is gone/),
    });
    delete plugins[REMOTE];
    await expect(install(oauth)).rejects.toMatchObject({
      hint: 'Update Claude Code and re-run the installer.',
    });
  });

  it('never repeats what claude prints', async () => {
    const leak = { code: 1, stdout: 'fake-bridge-token', stderr: 'fake-bridge-token' };
    const commands = ['marketplace list', 'marketplace add', 'install', 'save', 'read', 'list'];
    for (const verb of [...commands, 'uninstall', 'enable', 'disable']) {
      plugins = { [REMOTE]: { enabled: true, options: { mcp_token: 'fake-old-token' } } };
      broken = { [verb]: leak };
      const told = await install(header).catch((error: InstallError) => [
        error.message,
        error.hint,
        error.stack,
        String(error.cause),
      ]);
      expect(JSON.stringify(told), verb).not.toContain('fake-bridge-token');
    }
  });

  it('stops before the install when a saved token cannot be dropped', async () => {
    plugins[REMOTE] = { enabled: false, options: { mcp_url: mcpUrl, mcp_token: 'fake-old-token' } };
    broken.uninstall = { code: 1 };
    await expect(install(oauth)).rejects.toThrow(/still holds the token/);
    expect(verbs()).not.toContain('install');
    expect(enabled()).toEqual([LOCAL]);
  });

  it('leaves the local plugin alone when an old CLI rejects the install', async () => {
    broken.install = { code: 1, stderr: "error: unknown option '--config'" };
    await expect(install(oauth)).rejects.toThrow(/Couldn't install/);
    expect(enabled()).toEqual([LOCAL]);
    expect(verbs()).not.toContain('disable');
  });

  it('refreshes a marketplace that does not list the plugin yet', async () => {
    listed = false;
    expect(await install(oauth)).toMatchObject({ stepsToDo: [] });
    expect(verbs().filter((verb) => verb === 'install')).toHaveLength(2);
  });

  it.each<[string, () => void]>([
    ['a failed save', () => (broken.save = { code: 1, stderr: 'fake-bridge-token' })],
    ['an unreadable read-back', () => (broken.read = { stdout: 'prose fake-bridge-token' })],
    ['a token that was not kept', () => (broken.save = { code: 0 })],
  ])('turns the remote plugin off again after %s', async (_label, breakIt) => {
    breakIt();
    const { stepsToDo } = await install(header);
    expect(stepsToDo).toEqual([expect.stringContaining('could not confirm')]);
    expect(stepsToDo.join()).not.toContain('fake-bridge-token');
    expect(enabled()).toEqual([LOCAL]);
  });

  it('says what is still in use after a failure, and only that', async () => {
    const inUse = 'was set up before stays in use';
    const gone = 'The earlier one is gone: it was removed first';
    const said = async () => (await install(oauth)).stepsToDo.join();
    const old = () => ({
      enabled: true,
      options: { mcp_url: mcpUrl, mcp_token: 'fake-old-token' },
    });
    broken.save = { code: 1 };
    expect(await said()).toContain(inUse); // The local plugin.

    plugins = { [REMOTE]: old() };
    const replaced = await said();
    expect(replaced).toContain(gone);
    expect(replaced).not.toContain(inUse);

    plugins = {};
    const first = await said();
    expect(first).not.toContain(gone);
    expect(first).not.toContain(inUse);

    plugins = {};
    broken = {};
    set(oauth);
    plugins = { [REMOTE]: old() };
    broken.save = { code: 1 };
    const both = await said();
    expect(both).toContain(gone);
    expect(both).toContain(inUse);
    expect(readServers()).toHaveProperty('memory');
  });

  it('changes nothing when it cannot read the plugin list', async () => {
    broken.list = { stdout: 'prose' };
    await expect(install(header)).rejects.toThrow(/Could not read the list of plugins/);
    expect(verbs()).toEqual(['list']);
  });

  it('goes back to the local plugin when the list cannot be read any more', async () => {
    let lists = 0;
    const failing: typeof runCommand = (command, args, options) => {
      const result = runCommand(command, args, options);
      return verbs().at(-1) === 'list' && ++lists > 2 ? no('error') : result;
    };
    const { stepsToDo } = await installClaudeCodeRemotePlugin({
      connection: oauth,
      homeDir,
      runCommand: failing,
      dryRun: false,
    });
    expect(stepsToDo).toEqual([expect.stringContaining(`claude plugin disable ${LOCAL}`)]);
    expect(verbs()).toContain('disable');
    expect(enabled()).toEqual([LOCAL]);
  });

  it('says that Claude Code still holds the key of the local plugin', async () => {
    expect((await install(oauth)).notes).toEqual([
      expect.stringContaining(`claude plugin uninstall ${LOCAL}`),
    ]);
    plugins[LOCAL].options = {};
    expect((await install(oauth)).notes).toEqual([]);
    expect(plugins[LOCAL].enabled).toBe(false);
  });

  it('keeps a remote plugin that is the only one in use when a later run fails', async () => {
    await install(header);
    broken.save = { code: 1 };
    expect((await install(header)).stepsToDo).toHaveLength(1);
    expect(enabled()).toEqual([REMOTE]);
  });

  it('never leaves both on when the local plugin cannot be turned off', async () => {
    const stuck = plugins[LOCAL];
    Object.defineProperty(stuck, 'enabled', { get: () => true, set: () => {} });
    expect((await install(oauth)).stepsToDo).toEqual([
      expect.stringContaining(`claude plugin disable ${LOCAL}`),
    ]);
    expect(enabled()).toEqual([LOCAL]);
  });

  it('refuses a bad URL or token before any command, and runs none in a dry run', async () => {
    await expect(install({ ...oauth, mcpUrl: `${mcpUrl}?key=fake-secret` })).rejects.toThrow();
    await expect(
      install({ ...header, token: 'fake\ntoken' } as RemoteConnection)
    ).rejects.toThrow();
    await installClaudeCodeRemotePlugin({
      connection: header,
      homeDir,
      runCommand,
      dryRun: true,
    });
    expect(calls).toEqual([]);
  });
});

describe('settleLocalClaudePlugin', () => {
  const settle = (ready: boolean) =>
    settleLocalClaudePlugin({ ready, homeDir, runCommand }).stepsToDo;
  const withRemote = (on: boolean) => {
    plugins[REMOTE] = { enabled: on, options: { mcp_url: mcpUrl } };
    recordPlugins();
  };

  it('only looks when no remote plugin is installed', () => {
    expect(settle(true)).toEqual([]);
    expect(new Set(verbs())).toEqual(new Set(['list']));
  });

  it.each([true, false])('removes a remote plugin (on: %s) once the local one is ready', (on) => {
    withRemote(on);
    const { stepsToDo, notes } = settleLocalClaudePlugin({ ready: true, homeDir, runCommand });
    expect(stepsToDo).toEqual([]);
    expect(notes).toEqual([expect.stringContaining('removed the remote AutoMem plugin')]);
    expect(Object.keys(plugins)).toEqual([LOCAL]);
  });

  it('switches it off and says how to remove it when Claude Code does not', () => {
    withRemote(true);
    broken.uninstall = { code: 1 };
    expect(settle(true)).toEqual([expect.stringContaining(`claude plugin uninstall ${REMOTE}`)]);
    expect(enabled()).toEqual([LOCAL]);
  });

  it('says so when the plugin list cannot be read', () => {
    broken.list = { stdout: 'prose' };
    expect(settle(true)).toEqual([]);
    withRemote(true);
    expect(settle(true)).toEqual([expect.stringContaining(`claude plugin uninstall ${REMOTE}`)]);
    expect(settle(false)).toEqual([]);
  });

  it('keeps a bridge connection in the user settings when the local plugin is not ready', () => {
    set(oauth);
    plugins[LOCAL].enabled = true;
    expect(settle(false)).toEqual([expect.stringContaining('stays in use')]);
    expect(enabled()).toEqual([]);
    expect(readServers()).toHaveProperty('memory');
  });

  it('keeps the remote plugin when the local one is not ready', () => {
    withRemote(true);
    expect(settle(false)).toEqual([expect.stringContaining('remote AutoMem plugin stays in use')]);
    expect(enabled()).toEqual([REMOTE]);
  });
});

describe('hasClaudeAiConnector', () => {
  it.each([
    [`claude.ai AutoMem: ${mcpUrl} - ✔ Connected`, true],
    ['claude.ai AutoMem: https://b.example/mcp/sse (SSE) - ! Needs authentication', true],
    ['claude.ai Other: https://b.example/mcp2 - ✔ Connected', false],
    [`plugin:automem-remote:memory: ${mcpUrl} (HTTP) - ✔ Connected`, false],
    [`memory: ${mcpUrl} (HTTP) - ✔ Connected`, false],
  ])('%s: %s', (line, expected) => {
    broken['mcp list'] = { stdout: `Checking MCP server health…\n\n${line}\n` };
    expect(hasClaudeAiConnector(mcpUrl, runCommand)).toBe(expected);
  });

  it('asks as if the remote plugin were off, which hides the connector', () => {
    hasClaudeAiConnector(mcpUrl, runCommand);
    const { args } = calls.at(-1)!;
    expect(args[0]).toBe('--settings');
    expect(JSON.parse(args[1])).toEqual({ enabledPlugins: { [REMOTE]: false } });
  });

  it('is false when Claude Code gives no list', () => {
    broken['mcp list'] = { code: 1, stdout: `claude.ai AutoMem: ${mcpUrl}` };
    expect(hasClaudeAiConnector(mcpUrl, runCommand)).toBe(false);
  });
});

const set = (connection: RemoteConnection, dryRun = false) =>
  setClaudeUserServer({ connection, homeDir, runCommand, dryRun });
const remove = () => removeClaudeUserServer({ homeDir, runCommand, dryRun: false });
const automemFolder = () => path.join(homeDir, '.claude', 'automem');
const other = { command: 'other' };
/** What settings mode tells a user to add by hand. */
const local = {
  command: 'npx',
  args: ['-y', '@verygoodplugins/mcp-automem'],
  env: { AUTOMEM_API_KEY: 'fake-rest-key' },
};

describe('setClaudeUserServer', () => {
  it('moves between modes with one server, one token file and nothing secret in argv', () => {
    writeServers({ other, memory: local });
    for (const connection of [header, oauth, header] as RemoteConnection[]) {
      expect(set(connection)).toMatchObject({ stepsToDo: [] });
      expect(readServers()).toEqual({
        other,
        memory: {
          type: 'http',
          url: mcpUrl,
          ...(connection.auth === 'header' ? { headersHelper: expect.any(String) } : {}),
        },
      });
      const holding = liveFilesContaining(homeDir, 'fake-bridge-token');
      expect(holding).toHaveLength(connection.auth === 'header' ? 1 : 0);
      expect(holding.every(isOwnerOnly)).toBe(true);
    }
    expect(liveFilesContaining(homeDir, 'fake-rest-key')).toEqual([]);
    const args = JSON.stringify(calls.map((call) => call.args));
    expect(args).not.toMatch(/fake-bridge-token|fake-rest-key/);
    // The plugin has a memory server of its own.
    expect(enabled()).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('writes a helper command that prints the header', () => {
    set(header);
    const { headersHelper } = readServers().memory as { headersHelper: string };
    const { status, stdout } = spawnSync('sh', ['-c', headersHelper], { encoding: 'utf8' });
    expect(status).toBe(0);
    expect(JSON.parse(stdout)).toEqual({ 'X-API-Key': 'fake-bridge-token' });
  });

  it('names both plugins when it cannot see which are on', () => {
    plugins[REMOTE] = { enabled: true, options: {} };
    recordPlugins();
    broken.list = { stdout: 'prose' };
    expect(set(oauth).stepsToDo).toEqual([
      expect.stringContaining(`claude plugin uninstall ${REMOTE}`),
      expect.stringContaining(`claude plugin disable ${LOCAL}`),
    ]);
  });

  it('removes the remote plugin with its token and only switches the local one off', () => {
    plugins[REMOTE] = { enabled: false, options: { mcp_token: 'fake-old-token' } };
    expect(set(oauth).notes).toEqual([
      expect.stringContaining('removed the remote AutoMem plugin'),
      expect.stringContaining(`claude plugin uninstall ${LOCAL}`),
    ]);
    expect(plugins).toEqual({ [LOCAL]: { enabled: false, options: { api_key: 'fake-rest-key' } } });
  });

  it('looks at every name in the user settings', () => {
    set(header);
    const { memory: own } = readServers();
    writeServers({ renamed: own, other });
    const result = set({ ...header, mcpUrl: 'https://moved.example/mcp' } as RemoteConnection);
    expect(result).toMatchObject({ stepsToDo: [], notes: expect.any(Array) });
    expect(result.notes![0]).toContain('"renamed"');
    expect(Object.keys(readServers()).sort()).toEqual(['memory', 'other']);

    for (const double of [
      local,
      { type: 'http', url: `${mcpUrl}/` },
      { type: 'http', url: `${mcpUrl}?api_token=fake-user-token` },
    ]) {
      writeServers({ brain: double });
      const before = snapshot(homeDir);
      calls = [];
      expect(() => set(oauth)).toThrow(/^Refusing to add a second.*"brain"/);
      expect(calls).toEqual([]);
      expect(snapshot(homeDir)).toEqual(before);
    }
  });

  it('says where Claude Code keeps copies, only when an earlier entry held a key', () => {
    const copies = expect.stringContaining(path.join(homeDir, '.claude', 'backups'));
    const signedIn = { type: 'http', url: mcpUrl, headers: { Authorization: 'Bearer fake-old' } };
    for (const [memory, says] of [
      [local, true],
      [signedIn, true],
      [{ type: 'http', url: `${mcpUrl}/` }, false],
      [undefined, false],
    ] as const) {
      writeServers(memory ? { memory } : {});
      expect(set(header, true).notes ?? []).toEqual([]);
      const { notes = [] } = set(header);
      expect(notes.some((note) => copies.asymmetricMatch(note))).toBe(says);
      expect(notes.join()).not.toMatch(/fake-/);
    }
    // The user gave this one another name and a header.
    const own = readServers().memory as object;
    writeServers({ renamed: { ...own, headers: signedIn.headers }, memory: own });
    expect(set(header).notes).toContainEqual(copies);
  });

  it('says so too when the earlier entry is lost', () => {
    writeServers({ memory: local });
    broken['mcp add-json'] = { code: 1 };
    let hint = '';
    try {
      set(oauth);
    } catch (error) {
      hint = (error as InstallError).hint ?? '';
    }
    expect(hint).toContain(path.join(homeDir, '.claude', 'backups'));
  });

  it('asks for an exported token on Windows and stores none', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    expect(set(header).stepsToDo).toEqual([expect.stringContaining('AUTOMEM_MCP_TOKEN')]);
    expect(readServers().memory).toEqual({
      type: 'http',
      url: mcpUrl,
      headers: { 'X-API-Key': '${AUTOMEM_MCP_TOKEN}' },
    });
    expect(liveFilesContaining(homeDir, 'fake-bridge-token')).toEqual([]);
  });

  const record = () => path.join(automemFolder(), 'mcp-entry.json');

  it('replaces and removes an entry that a later installer recorded', () => {
    const later = () => {
      set(header);
      const content = JSON.parse(fs.readFileSync(record(), 'utf8'));
      fs.writeFileSync(record(), JSON.stringify({ ...content, version: 2, added: true }));
    };
    later();
    const moved = 'https://moved.example/mcp';
    expect(set({ ...oauth, mcpUrl: moved } as RemoteConnection)).toMatchObject({ stepsToDo: [] });
    expect(readServers()).toEqual({ memory: { type: 'http', url: moved } });
    later();
    expect(remove()).toMatchObject({ stepsToDo: [] });
    expect(readServers()).toEqual({});
    expect(fs.existsSync(automemFolder())).toBe(false);
  });

  it('says how to get past a damaged record and changes nothing', async () => {
    set(header);
    fs.writeFileSync(record(), '{"owner":');
    const before = snapshot(homeDir);
    calls = [];
    expect(() => set(oauth)).toThrow(
      /is damaged.*"memory".*delete mcp-entry\.json and mcp-headers\.json in/
    );
    expect(calls).toEqual([]);
    expect(snapshot(homeDir)).toEqual(before);

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(os, 'homedir').mockReturnValue(homeDir);
    const projectDir = path.join(homeDir, '.claude');
    await runUninstall({
      platform: 'claude-code',
      projectDir,
      runCommand,
      dryRun: true,
      yes: true,
      quiet: true,
    });
    expect(warn).not.toHaveBeenCalled(); // The entry reads our token file, so it is ours.
    expect(snapshot(homeDir)).toEqual(before);
  });

  it('leaves an entry that is right alone, but renews the token', () => {
    set(header);
    calls = [];
    set({ ...header, token: 'fake-new-token' } as RemoteConnection);
    expect(verbs().filter((verb) => verb.startsWith('mcp'))).toEqual([]);
    expect(liveFilesContaining(homeDir, 'fake-new-token')).toHaveLength(1);
    expect(liveFilesContaining(homeDir, 'fake-bridge-token')).toEqual([]);
  });

  it('refuses a foreign server under the same name and changes nothing', () => {
    writeServers({ memory: { type: 'http', url: 'https://other.example/mcp' } });
    const before = snapshot(homeDir);
    expect(() => set(header)).toThrow(/Refusing to overwrite/);
    expect(snapshot(homeDir)).toEqual(before);
    expect(calls).toEqual([]);
  });

  it('does not repeat a config file it cannot read', () => {
    fs.writeFileSync(userConfig(), '{"key":"fake-rest-key"');
    expect(() => set(oauth)).toThrow(/^Could not read .*\.claude\.json\.$/);
    expect(calls).toEqual([]);
  });

  it('puts the earlier server back when the new one is refused, its key on stdin', () => {
    writeServers({ memory: local });
    const before = snapshot(homeDir);
    let first = true;
    const failingOnce: typeof runCommand = (command, args, options) => {
      if (args[1] === 'add-json' && first) {
        first = false;
        return no('error');
      }
      return runCommand(command, args, options);
    };
    expect(() =>
      setClaudeUserServer({ connection: header, homeDir, runCommand: failingOnce, dryRun: false })
    ).toThrow(/earlier one is back/);
    expect(snapshot(homeDir)).toEqual(before);
    expect(JSON.stringify(calls.map((call) => call.args))).not.toContain('fake-rest-key');
    expect(enabled()).toEqual([LOCAL]);
  });

  it('uses the folder Claude Code is pointed at', () => {
    const moved = path.join(homeDir, 'moved');
    fs.mkdirSync(moved);
    fs.writeFileSync(
      path.join(moved, '.claude.json'),
      JSON.stringify({ mcpServers: { memory: { url: 'https://other.example/mcp' } } })
    );
    vi.stubEnv('CLAUDE_CONFIG_DIR', moved);
    expect(() => set(oauth)).toThrow(/Refusing to overwrite/);
  });

  it('writes and runs nothing in a dry run', () => {
    writeServers({ memory: local });
    const before = snapshot(homeDir);
    expect(set(header, true)).toMatchObject({ stepsToDo: [] });
    expect(snapshot(homeDir)).toEqual(before);
    expect(calls).toEqual([]);
  });
});

// Every entry that reads the token file sends what is in it to its own address. On Windows the
// installer keeps no such file.
describe.skipIf(process.platform === 'win32')('moving a header connection to a new bridge', () => {
  const oldUrl = 'https://old.example/mcp';
  const tokenFile = () => path.join(automemFolder(), 'mcp-headers.json');
  const tokenOf = (url: string) => (url === oldUrl ? 'fake-old-token' : 'fake-bridge-token');
  let earlier: Record<string, unknown>;
  let leaks: string[];

  /** Notes every server that could now read the token of another bridge. */
  const look = (when: string) => {
    if (!fs.existsSync(tokenFile())) return;
    const held = JSON.parse(fs.readFileSync(tokenFile(), 'utf8'))['X-API-Key'];
    for (const [name, entry] of Object.entries(readServers())) {
      const { url, headersHelper } = entry as { url?: string; headersHelper?: string };
      if (headersHelper && held !== tokenOf(url!)) leaks.push(`${name} at ${url}, ${when}`);
    }
  };
  type Answer = (args: string[], run: () => PluginCommandResult) => PluginCommandResult;
  const move = (change: Answer) => {
    const watched: typeof runCommand = (command, args, options) => {
      const step = args.slice(0, 3).join(' ');
      look(`before ${step}`);
      const result = change(args, () => runCommand(command, args, options));
      look(`after ${step}`);
      return result;
    };
    const run = { connection: header, homeDir, runCommand: watched, dryRun: false };
    let error: InstallError | undefined;
    try {
      setClaudeUserServer(run);
    } catch (thrown) {
      error = thrown as InstallError;
    }
    look('at the end');
    expect(leaks).toEqual([]);
    expect(`${error?.message} ${error?.hint}`).not.toContain('fake-');
    return error;
  };
  const isStep = (args: string[], verb: string, name: string) =>
    args[1] === verb && args[2] === name;
  const nothingChanged = () => {
    expect(readServers()).toEqual(earlier);
    expect(liveFilesContaining(homeDir, 'fake-old-token')).toEqual([tokenFile()]);
    expect(liveFilesContaining(homeDir, 'fake-bridge-token')).toEqual([]);
    const { url } = JSON.parse(
      fs.readFileSync(path.join(automemFolder(), 'mcp-entry.json'), 'utf8')
    );
    expect(url).toBe(oldUrl);
  };
  const moved = () => {
    expect(readServers()).toMatchObject({ memory: { url: mcpUrl }, other });
    expect(Object.keys(readServers()).sort()).toEqual(['memory', 'other']);
    expect(liveFilesContaining(homeDir, 'fake-bridge-token')).toEqual([tokenFile()]);
    expect(liveFilesContaining(homeDir, 'fake-old-token')).toEqual([]);
  };

  beforeEach(() => {
    set({ ...header, mcpUrl: oldUrl, token: 'fake-old-token' } as RemoteConnection);
    const { memory } = readServers();
    earlier = { other, memory, renamed: memory };
    writeServers(earlier);
    leaks = [];
  });

  it('takes every earlier server away before it saves the new token', () => {
    expect(move((_args, run) => run())).toBeUndefined();
    moved();
  });

  it.each(['renamed', 'memory'])('changes nothing when "%s" cannot be removed', (name) => {
    for (const code of [1, 0]) {
      const error = move((args, run) =>
        isStep(args, 'remove', name) ? { ...no('error'), code } : run()
      );
      expect(error?.message).toContain(`"${name}"`);
      expect(error?.hint).toContain(`claude mcp remove ${name} --scope user`);
      nothingChanged();
    }
  });

  it('puts all of them back, and their token first, when the new one is refused', () => {
    let refused = false;
    const error = move((args, run) => {
      if (refused || !isStep(args, 'add-json', 'memory')) return run();
      refused = true;
      return no('error');
    });
    expect(error?.message).toMatch(/The earlier ones are back in place/);
    nothingChanged();
  });

  it('names those that cannot be put back', () => {
    const error = move((args, run) => (args[1] === 'add-json' ? no('error') : run()));
    expect(error?.message).toMatch(/"renamed" and "memory" could not be put back/);
    expect(readServers()).toEqual({ other });
  });

  it('puts none back that would read the new token when the old one cannot be restored', () => {
    earlier = { renamed: earlier.renamed, memory: local };
    writeServers(earlier);
    const error = move((args, run) => {
      if (!isStep(args, 'add-json', 'memory') || args[3] === '-') return run();
      vi.spyOn(fs, 'renameSync').mockImplementation(() => {
        throw new Error('disk full');
      });
      return no('error');
    });
    expect(error?.message).toMatch(/"renamed" could not be put back/);
    expect(readServers()).toEqual({ memory: local });
  });

  it('goes by what Claude Code holds, not by an exit code', () => {
    // As when `claude` is stopped at its time limit after it wrote the file.
    const error = move((args, run) => {
      const result = run();
      return args[0] === 'mcp' ? { ...result, code: 1 } : result;
    });
    expect(error).toBeUndefined();
    moved();
  });

  it('refuses before any change when a server of a project reads the token file', () => {
    const projects = { '/work/app': { mcpServers: { mine: earlier.memory } } };
    fs.writeFileSync(userConfig(), JSON.stringify({ mcpServers: earlier, projects }));
    const before = snapshot(homeDir);
    calls = [];
    expect(() => set(header, true)).toThrow(/"mine" of the project \/work\/app/);
    const error = move((_args, run) => run());
    expect(error?.hint).toContain('claude mcp remove mine --scope local');
    expect(calls).toEqual([]);
    expect(snapshot(homeDir)).toEqual(before);
    // It may stay when the token is for its own bridge.
    expect(
      set({ ...header, mcpUrl: oldUrl, token: 'fake-old-token' } as RemoteConnection).stepsToDo
    ).toEqual([]);
  });
});

describe('leaving the remote plugin beside a server of the user', () => {
  const mine = { type: 'http', url: `${mcpUrl}?api_token=fake-user-token` };
  const elsewhere = { type: 'http', url: 'https://b.example/other/mcp' };
  const other: RemoteConnection = { ...oauth, mcpUrl: 'https://new.example/mcp' };
  const said = () => {
    const spies = (['log', 'warn', 'error'] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation(() => {})
    );
    return () => spies.flatMap((spy) => spy.mock.calls.flat()).join('\n');
  };
  const uninstall = (options: object = {}) =>
    runUninstall({ platform: 'claude-code', yes: true, runCommand, ...options });
  const withPlugin = (servers: Record<string, unknown>) => {
    vi.spyOn(os, 'homedir').mockReturnValue(homeDir);
    plugins = { [REMOTE]: { enabled: true, options: { mcp_url: mcpUrl } } };
    recordPlugins();
    writeServers(servers);
    const allow = ['mcp__plugin_automem-remote_memory__recall_memory'];
    const settings = path.join(homeDir, '.claude', 'settings.json');
    fs.writeFileSync(settings, JSON.stringify({ permissions: { allow } }));
  };

  it('stops before any change when a new setup would come beside it', async () => {
    withPlugin({ mine });
    const before = snapshot(homeDir);
    const refusal =
      /^Refusing to add a second AutoMem server: .* already has one, "mine".*may hold a working token/;
    const doubled = () => findDoubledUserServers({ homeDir, name: '', runCommand });
    expect(doubled).toThrow(refusal);
    await expect(install(other)).rejects.toThrow(refusal);
    expect(() => set(other)).toThrow(refusal);
    expect(snapshot(homeDir)).toEqual(before);
    expect(new Set(verbs())).toEqual(new Set(['read']));

    // Without the claude command the address is in the settings of Claude Code.
    broken.read = { code: 127 };
    expect(doubled).not.toThrow();
    const pluginConfigs = { [REMOTE]: { options: { mcp_url: mcpUrl } } };
    fs.writeFileSync(
      path.join(homeDir, '.claude', 'settings.json'),
      JSON.stringify({ pluginConfigs })
    );
    expect(doubled).toThrow(refusal);
  });

  it('leaves it on uninstall, and says so also with --quiet', async () => {
    withPlugin({ mine, elsewhere });
    const before = snapshot(homeDir);
    const text = said();
    await uninstall({ dryRun: true, quiet: true });
    expect(text()).toContain('"mine" would be left in');
    expect(snapshot(homeDir)).toEqual(before);
    await uninstall();
    expect(text()).toContain('the MCP server "mine" was left in');
    expect(text()).toContain('may hold a working token');
    expect(text()).not.toMatch(/elsewhere|fake-|configuration removed|Uninstall complete/);
    expect(readServers()).toEqual({ mine, elsewhere });
    expect(Object.keys(plugins)).toEqual([]);

    withPlugin({ elsewhere });
    const clean = said();
    vi.mocked(console.log).mockClear();
    vi.mocked(console.warn).mockClear();
    await uninstall();
    expect(clean()).toContain('Uninstall complete');
    expect(clean()).not.toContain('elsewhere');
  });

  it('claims nothing when the saved address cannot be read', async () => {
    withPlugin({ mine });
    broken.read = { stdout: 'prose' };
    const text = said();
    await uninstall({ quiet: true });
    expect(text()).toMatch(/could not be read, so AutoMem cannot tell .* Look at "mine" in/);
    await uninstall();
    withPlugin({ mine });
    const { stepsToDo } = settleLocalClaudePlugin({ ready: true, homeDir, runCommand });
    expect(stepsToDo).toEqual([expect.stringContaining('Look at "mine" in')]);
    withPlugin({ mine });
    expect(set(other).stepsToDo).toEqual([expect.stringContaining('Look at "mine" in')]);
    expect(text()).not.toContain('fake-');

    // With no remote server to compare, there is nothing to say.
    withPlugin({});
    expect(settleLocalClaudePlugin({ ready: true, homeDir, runCommand }).stepsToDo).toEqual([]);
  });

  it('says so also when the remote plugin moves to another bridge', async () => {
    withPlugin({ mine });
    const unreadable: PluginCommandRunner = (command, args, options) => {
      const result = runCommand(command, args, options);
      // The plugin can be read once the new address is saved.
      const early = !verbs().includes('save');
      return early && verbs().at(-1) === 'read' ? { ...result, stdout: 'prose' } : result;
    };
    const connection = other;
    const run = { connection, homeDir, runCommand: unreadable, dryRun: false };
    const { stepsToDo } = await installClaudeCodeRemotePlugin(run);
    expect(stepsToDo).toEqual([expect.stringMatching(/^Claude Code: .* Look at "mine" in/)]);
    expect(stepsToDo.join()).not.toContain('fake-');
    expect(readServers()).toEqual({ mine });
  });

  it('names a recorded entry that the user changed once', async () => {
    withPlugin({});
    set(other);
    plugins[REMOTE] = { enabled: true, options: { mcp_url: mcpUrl } };
    recordPlugins();
    writeServers({ memory: mine });
    const text = said();
    await uninstall();
    expect(text().split('"memory" was left in')).toHaveLength(2);
    expect(readServers()).toEqual({ memory: mine });
  });

  it('names an entry of the installer once', async () => {
    withPlugin({});
    set(oauth);
    plugins[REMOTE] = { enabled: true, options: { mcp_url: mcpUrl } };
    recordPlugins();
    writeServers({ ...readServers(), mine });
    const text = said();
    await uninstall();
    expect(text().split('"mine" was left in')).toHaveLength(2);
    expect(readServers()).toEqual({ mine });
  });
});

describe('leaving settings mode', () => {
  it('says where Claude Code keeps copies of a key that went with the server', async () => {
    vi.spyOn(os, 'homedir').mockReturnValue(homeDir);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const copies = path.join(homeDir, '.claude', 'backups');
    /** The entry the installer wrote, to which the user added a header. */
    const keyed = () => {
      set(oauth);
      const headers = { 'x-api-key': 'fake-old-token' };
      writeServers({ memory: { type: 'http', url: mcpUrl, headers } });
    };
    keyed();
    expect((await install(oauth)).notes!.join()).toContain(copies);

    keyed();
    const settled = settleLocalClaudePlugin({ ready: true, homeDir, runCommand });
    expect(settled.notes!.join()).toContain(copies);

    keyed();
    const options = { platform: 'claude-code', yes: true, quiet: true, runCommand } as const;
    expect(await runUninstall({ ...options, dryRun: true })).toBe(true);
    expect(error.mock.calls.join()).not.toContain(copies);
    expect(await runUninstall(options)).toBe(true);
    expect(error.mock.calls.join()).toContain(copies);
    expect(error.mock.calls.join()).not.toContain('fake-old-token');
  });

  it('goes with an install of either plugin', async () => {
    set(header);
    expect(await install(oauth)).toMatchObject({ stepsToDo: [] });
    expect(readServers()).toEqual({});
    expect(fs.existsSync(automemFolder())).toBe(false);

    set(header);
    const config = 'api_url=https://api.example';
    runCommand('claude', ['plugin', 'install', LOCAL, '--scope', 'user', '--config', config]);
    expect(settleLocalClaudePlugin({ ready: true, homeDir, runCommand })).toEqual({
      stepsToDo: [],
      notes: [],
    });
    expect(readServers()).toEqual({});
    expect(enabled()).toEqual([LOCAL]);
  });

  it('goes with a ready local plugin even when the plugin list cannot be read', () => {
    set(header);
    broken.list = { stdout: 'prose' };
    expect(settleLocalClaudePlugin({ ready: true, homeDir, runCommand }).stepsToDo).toEqual([]);
    expect(readServers()).toEqual({});
  });

  it('stops at a server added by hand that the remote plugin would double', async () => {
    writeServers({ memory: local });
    const before = snapshot(homeDir);
    await expect(install(oauth)).rejects.toThrow(/^Refusing to add a second.*"memory"/);
    expect(calls).toEqual([]);
    expect(snapshot(homeDir)).toEqual(before);
  });

  it('keeps the server when the remote plugin could not be confirmed', async () => {
    set(header);
    broken.save = { code: 1 };
    expect((await install(header)).stepsToDo).toHaveLength(1);
    expect(readServers()).toHaveProperty('memory');
    expect(enabled()).toEqual([]);
  });

  it('runs nothing without a record, and keeps a server changed by hand but not the token', () => {
    writeServers({ memory: local });
    expect(remove()).toMatchObject({ stepsToDo: [] });
    writeServers({});
    set(header);
    calls = [];
    writeServers({ memory: { type: 'http', url: 'https://other.example/mcp' } });
    expect(remove()).toEqual({ stepsToDo: [], removed: [], keptEntry: true, others: [] });
    expect(readServers()).toHaveProperty('memory');
    expect(calls).toEqual([]);
    expect(fs.existsSync(automemFolder())).toBe(false);
  });

  it('removes an entry that reads the token file, whatever its URL is now', () => {
    set(header);
    const { memory } = readServers();
    writeServers({ renamed: { ...(memory as object), url: 'https://other.example/mcp' } });
    expect(remove()).toMatchObject({ stepsToDo: [], removed: ['renamed'] });
    expect(readServers()).toEqual({});
  });

  it.each([
    ['with a token', { headers: { 'X-API-Key': 'fake-user-token' } }, true],
    ['with a variable', { headers: { 'X-API-Key': '${MY_TOKEN}' } }, false],
    ['without a header', {}, false],
    ['with a query', { url: `${mcpUrl}?api_token=fake-user-token` }, true],
  ])('leaves another entry for the same bridge and names it: %s', async (_case, extra, holds) => {
    vi.spyOn(os, 'homedir').mockReturnValue(homeDir);
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const settings = path.join(homeDir, '.claude', 'settings.json');
    set(header);
    const mine = { type: 'http', url: mcpUrl, ...extra };
    writeServers({ ...readServers(), mine });
    fs.writeFileSync(
      settings,
      JSON.stringify({ permissions: { allow: ['mcp__memory__recall_memory'] } })
    );
    const before = snapshot(homeDir);
    const uninstall = (options: object) =>
      runUninstall({ platform: 'claude-code', yes: true, runCommand, ...options });
    await uninstall({ dryRun: true, quiet: true });
    expect(warned.mock.calls.flat().join()).toContain('"mine" would be left in');
    expect(snapshot(homeDir)).toEqual(before);
    warned.mockClear();
    const said = vi.spyOn(console, 'log').mockImplementation(() => {});
    await uninstall({});
    expect(readServers()).toEqual({ mine });
    const warnings = warned.mock.calls.flat() as string[];
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('the MCP server "mine" was left in');
    expect(/may (still )?hold a working token/.test(warnings[0])).toBe(holds);
    const text = [...said.mock.calls.flat(), ...warnings].join('\n');
    expect(text).toContain('hooks and permission rules removed');
    expect(text).not.toMatch(/configuration removed|Uninstall complete|fake-/);
    expect(liveFilesContaining(homeDir, 'fake-bridge-token')).toEqual([]);
  });

  it('takes an entry with the token file under a new name, and leaves the one that is there now', () => {
    set(header);
    const { memory } = readServers();
    const changed = { type: 'http', url: 'https://other.example/mcp' };
    writeServers({ renamed: memory, memory: changed });
    expect(remove()).toMatchObject({ removed: ['renamed'], keptEntry: true, others: [] });
    expect(readServers()).toEqual({ memory: changed });
  });

  it('uninstall removes it, or says how and keeps the record when claude is missing', async () => {
    vi.spyOn(os, 'homedir').mockReturnValue(homeDir);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const uninstall = (runner: typeof runCommand, dryRun = false) =>
      runUninstall({ platform: 'claude-code', yes: true, dryRun, runCommand: runner });
    writeServers({ other });
    set(header);

    const before = snapshot(homeDir);
    expect(await uninstall(runCommand, true)).toBe(true);
    expect(snapshot(homeDir)).toEqual(before);
    log.mockClear();

    expect(await uninstall(() => no(''))).toBe(false);
    expect(warn.mock.calls.join('\n')).toContain('claude mcp remove memory --scope user');
    expect(log.mock.calls.join('\n')).not.toMatch(/Removed|complete/);
    expect(fs.existsSync(path.join(automemFolder(), 'mcp-entry.json'))).toBe(true);
    expect(liveFilesContaining(homeDir, 'fake-bridge-token')).toEqual([]);

    expect(await uninstall(runCommand)).toBe(true);
    expect(readServers()).toEqual({ other });
    expect(fs.existsSync(automemFolder())).toBe(false);
  });

  it('uninstall removes the remote plugin, and fails when it cannot', async () => {
    vi.spyOn(os, 'homedir').mockReturnValue(homeDir);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const uninstall = (runner: typeof runCommand, dryRun = false) =>
      runUninstall({
        platform: 'claude-code',
        yes: true,
        quiet: true,
        dryRun,
        runCommand: runner,
      });
    await install(header);
    calls = [];
    expect(await uninstall(runCommand, true)).toBe(true);
    expect(calls).toEqual([]);
    expect(await uninstall(() => no(''))).toBe(false);
    expect(warn.mock.calls.join()).toContain(`claude plugin uninstall ${REMOTE}`);
    expect(await uninstall(runCommand)).toBe(true);
    expect(Object.keys(plugins)).toEqual([LOCAL]);
  });
});

describe('claudeProjectSteps', () => {
  const project = () => path.join(homeDir, 'project');
  const steps = (use?: string, cwd = project()) =>
    claudeProjectSteps({ homeDir, cwd, use, mcpUrl });
  const setProject = (folder: string, name: string, enabledPlugins: Record<string, boolean>) => {
    fs.mkdirSync(path.join(folder, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(folder, '.claude', name), JSON.stringify({ enabledPlugins }));
  };

  it('names a file that overrides the choice of the run', () => {
    expect(steps(LOCAL)).toEqual([]);
    setProject(project(), 'settings.json', { [LOCAL]: true });
    setProject(project(), 'settings.local.json', { [REMOTE]: false, other: true });
    expect(steps(LOCAL)).toEqual([]);
    expect(steps(REMOTE)).toEqual([
      expect.stringMatching(/settings\.json switches automem@\S+ on for this project/),
      expect.stringMatching(/settings\.local\.json switches automem-remote@\S+ off for/),
    ]);
    expect(steps()).toEqual([expect.stringContaining('settings.json switches')]);
  });

  it('does not take the settings of the user for those of a project', () => {
    setProject(homeDir, 'settings.json', { [LOCAL]: false });
    expect(steps(LOCAL, homeDir)).toEqual([]);
    // Also when the home folder is a link, and the run starts in the folder behind it.
    const link = path.join(homeDir, 'link');
    fs.symlinkSync(homeDir, link, 'dir');
    expect(claudeProjectSteps({ homeDir: link, cwd: homeDir, use: LOCAL })).toEqual([]);
    expect(claudeProjectSteps({ homeDir, cwd: link, use: LOCAL })).toEqual([]);
    vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(homeDir, 'moved'));
    expect(steps(LOCAL, homeDir)).toHaveLength(1);
  });

  it('names an AutoMem server that is set up for this project only', () => {
    const folder = path.join(project(), 'packages', 'one');
    fs.mkdirSync(folder, { recursive: true });
    fs.mkdirSync(path.join(project(), '.git'));
    const projects = {
      [fs.realpathSync(project())]: { mcpServers: { brain: local, other } },
      '/elsewhere': { mcpServers: { memory: local } },
    };
    fs.writeFileSync(userConfig(), JSON.stringify({ projects }));
    expect(steps(LOCAL, folder)).toEqual([
      expect.stringContaining('claude mcp remove brain --scope local'),
    ]);
  });
});
