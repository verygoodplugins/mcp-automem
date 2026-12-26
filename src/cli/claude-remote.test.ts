import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CLAUDE_CODE_REMOTE_PLUGIN_REF as REMOTE,
  hasClaudeAiConnector,
  installClaudeCodeRemotePlugin,
  settleLocalClaudePlugin,
} from './claude-remote.js';
import type { PluginCommandResult, RemoteConnection } from './connection.js';
import type { InstallError } from './install-error.js';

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
  calls.map(({ args: [group, verb, ...rest] }) => {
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

  it('is false when Claude Code gives no list', () => {
    broken['mcp list'] = { code: 1, stdout: `claude.ai AutoMem: ${mcpUrl}` };
    expect(hasClaudeAiConnector(mcpUrl, runCommand)).toBe(false);
  });
});
