#!/usr/bin/env node
// A stateful stand-in for the `claude` CLI, for the installer e2e suites. It
// answers only the `claude plugin …` and `claude mcp …` calls the installer makes
// and prints the output shapes and exit codes Claude Code 2.1.329 to 2.1.332 were
// seen to print. It knows both AutoMem plugins and the user-level MCP servers,
// which it keeps in ~/.claude.json as Claude Code does.
//
// Environment:
//   FAKE_CLAUDE_MODE   happy (default) | old-cli | unmapped | update-fixes
//   FAKE_CLAUDE_LOG    call log (default $HOME/.e2e-claude-calls.log); one line
//                      per call, `claude <argv>`. Argv only, never stdin.
//   FAKE_CLAUDE_STATE  JSON state file (default $HOME/.e2e-claude-state.json).
//                      A saved key or token is recorded only as a fingerprint
//                      (key-fingerprint.mjs).
//   FAKE_CLAUDE_CONNECTOR  the URL of a claude.ai connector of the account. Like Claude
//                      Code, `mcp list` leaves it out while the remote plugin or a
//                      user-level server has the same URL.
//   FAKE_CLAUDE_SEED   earlier-install: when there is no state file yet, start as
//                      if an earlier install had added the marketplace, installed
//                      the plugin (env mapping per mode) and saved an API key.
//
// A project can switch a plugin on or off for itself, and `plugin list` in that folder
// then prints the merged state: `.claude/settings.json` and `.claude/settings.local.json`
// of the current folder win over what `enable` and `disable` saved for the user.
// `install` and `uninstall` also keep plugins/installed_plugins.json.
//
// Failure branches print fixed text: nothing read from stdin or argv is echoed.
//
// Modes:
//   happy         the installed plugin's memory server has the env mapping.
//   old-cli       `configure --values-stdin` is an unknown option (exit 1); stdin
//                 is never read, as an older Claude Code would behave.
//   unmapped      the installed plugin has no env mapping, and `plugin update`
//                 reports it is already at the latest version.
//   update-fixes  no env mapping until `plugin update` installs a newer version.
// The modes are about the local plugin and `configure`; automem-remote always has
// its url and header mapping.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { keyFingerprint } from './key-fingerprint.mjs';

const REF = 'automem@verygoodplugins-mcp-automem';
const MARKETPLACE = 'verygoodplugins-mcp-automem';
const REMOTE_REF = 'automem-remote@verygoodplugins-mcp-automem';
// Per plugin: where its state lives, and its options with the sensitive one last.
const PLUGINS = {
  [REF]: { slot: 'plugin', values: 'values', name: 'AutoMem', url: 'api_url', key: 'api_key' },
  [REMOTE_REF]: {
    slot: 'remotePlugin',
    values: 'remoteValues',
    name: 'AutoMem Remote',
    url: 'mcp_url',
    key: 'mcp_token',
  },
};
const HOME = process.env.HOME || os.homedir();
const MODE = process.env.FAKE_CLAUDE_MODE || 'happy';
const LOG = process.env.FAKE_CLAUDE_LOG || path.join(HOME, '.e2e-claude-calls.log');
const STATE = process.env.FAKE_CLAUDE_STATE || path.join(HOME, '.e2e-claude-state.json');
// Written as Claude Code prints them: placeholders, never values.
const ENV_MAPPING = {
  CLAUDE_PLUGIN_OPTION_API_URL: '${user_config.api_url}',
  CLAUDE_PLUGIN_OPTION_API_KEY: '${user_config.api_key}',
};

const REMOTE_SERVER = {
  type: 'http',
  url: '${user_config.mcp_url}',
  headers: { 'X-API-Key': '${user_config.mcp_token}' },
};

const argv = process.argv.slice(2);
// Settings for this one call, which win over the saved ones.
const settings = argv[0] === '--settings' ? JSON.parse(argv.splice(0, 2)[1]) : {};
if (argv[0] === '--version') {
  process.stdout.write('2.1.329 (Claude Code)\n');
  process.exit(0);
}
fs.appendFileSync(LOG, `claude ${argv.join(' ')}\n`);

const hasEnvMapping = () => MODE === 'happy' || MODE === 'old-cli';

function load() {
  try {
    return JSON.parse(fs.readFileSync(STATE, 'utf8'));
  } catch {
    if (process.env.FAKE_CLAUDE_SEED === 'earlier-install') {
      return {
        marketplace: true,
        plugin: {
          version: '0.19.3',
          env: hasEnvMapping(),
          installedAt: '2026-11-01T00:00:00.000Z',
        },
        values: {
          api_url: 'http://127.0.0.1:8001',
          api_key_fingerprint: keyFingerprint('earlier-install-key'),
        },
        saves: [],
      };
    }
    return { marketplace: false, plugin: null, values: {}, saves: [] };
  }
}
function save(state) {
  fs.writeFileSync(STATE, `${JSON.stringify(state, null, 2)}\n`);
}
function out(text, code = 0) {
  if (text) process.stdout.write(text);
  process.exit(code);
}
function fail(text, code = 1) {
  process.stderr.write(text);
  process.exit(code);
}
const CONFIG_FOLDER = process.env.CLAUDE_CONFIG_DIR || path.join(HOME, '.claude');

/** What the current folder says about a plugin, or undefined. */
function projectSetting(id) {
  let setting;
  for (const name of ['settings.json', 'settings.local.json']) {
    const file = path.resolve('.claude', name);
    if (file === path.resolve(CONFIG_FOLDER, 'settings.json')) continue;
    try {
      setting = JSON.parse(fs.readFileSync(file, 'utf8')).enabledPlugins?.[id] ?? setting;
    } catch {
      // No such file.
    }
  }
  return setting;
}

/** The real one keeps this in the user settings, where the installer looks it up. */
function recordEnabled(state) {
  const file = path.join(CONFIG_FOLDER, 'settings.json');
  let settings = {};
  try {
    if (fs.existsSync(file)) settings = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return; // A scenario that breaks this file on purpose keeps it as it is.
  }
  settings.enabledPlugins = Object.fromEntries(
    Object.entries(PLUGINS)
      .filter(([, { slot }]) => state[slot])
      .map(([id, { slot }]) => [id, !state[slot].disabled])
  );
  fs.mkdirSync(CONFIG_FOLDER, { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
}

function recordInstalled(state) {
  recordEnabled(state);
  const folder = path.join(CONFIG_FOLDER, 'plugins');
  const plugins = {};
  for (const [id, { slot }] of Object.entries(PLUGINS)) {
    if (!state[slot]) continue;
    const { version } = state[slot];
    const name = id.split('@')[0];
    const installPath = path.join(folder, 'cache', MARKETPLACE, name, version);
    plugins[id] = [{ scope: 'user', version, installPath }];
    // Cursor reads this file of the copy, and so does the installer.
    const manifest = path.join('.cursor-plugin', 'plugin.json');
    const packaged = path.join(import.meta.dirname, '../../plugins', name, manifest);
    if (!fs.existsSync(packaged)) continue;
    fs.mkdirSync(path.join(installPath, '.cursor-plugin'), { recursive: true });
    fs.copyFileSync(packaged, path.join(installPath, manifest));
  }
  fs.mkdirSync(folder, { recursive: true });
  const content = JSON.stringify({ version: 2, plugins });
  fs.writeFileSync(path.join(folder, 'installed_plugins.json'), content);
}

const state = load();
const [group, sub, ...rest] = argv;

if (group === 'mcp') {
  const file = path.join(process.env.CLAUDE_CONFIG_DIR || HOME, '.claude.json');
  let config = {};
  if (fs.existsSync(file)) config = JSON.parse(fs.readFileSync(file, 'utf8'));
  const servers = (config.mcpServers ??= {});
  const [name, json] = rest;
  const write = () => fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  const userScope = rest[rest.indexOf('--scope') + 1] === 'user';
  if (sub === 'add-json' && userScope) {
    if (servers[name]) fail(`MCP server ${name} already exists in user config\n`);
    try {
      servers[name] = JSON.parse(json === '-' ? fs.readFileSync(0, 'utf8') : json);
    } catch {
      fail('Invalid configuration\n');
    }
    write();
    out(`Added MCP server ${name} to user config\n`);
  }
  if (sub === 'remove' && userScope) {
    if (!servers[name]) fail(`No user-scoped MCP server found with name: ${name}\n`);
    delete servers[name];
    write();
    out(`Removed MCP server ${name} from user config\n`);
  }
  if (sub === 'list') {
    const lines = Object.entries(servers).map(([key, { url, command }]) =>
      url ? `${key}: ${url} (HTTP) - ✔ Connected` : `${key}: ${command} - ✔ Connected`
    );
    const connector = process.env.FAKE_CLAUDE_CONNECTOR;
    const pluginOn = settings.enabledPlugins?.[REMOTE_REF] ?? !state.remotePlugin?.disabled;
    const hidden =
      (state.remotePlugin && pluginOn && state.remoteValues?.mcp_url === connector) ||
      Object.values(servers).some(({ url }) => url === connector);
    if (connector && !hidden) lines.push(`claude.ai AutoMem: ${connector} - ✔ Connected`);
    out(`Checking MCP server health…\n\n${lines.join('\n')}\n`);
  }
  fail('error: unknown command\n');
}
if (group !== 'plugin') fail('error: unknown command\n');

// The plugin a command names, if any.
const about = PLUGINS[rest[0]];
const plugin = about && state[about.slot];
const values = about && (state[about.values] ??= {});
const fingerprint = about && `${about.key}_fingerprint`;

if (sub === 'marketplace' && rest[0] === 'list') {
  if (!state.marketplace) out('No marketplaces configured\n');
  out(
    `Configured marketplaces:\n\n  ❯ ${MARKETPLACE}\n    Source: GitHub (verygoodplugins/mcp-automem)\n`
  );
}

if (sub === 'marketplace' && rest[0] === 'update') {
  if (rest[1] !== MARKETPLACE || !state.marketplace) fail('Marketplace not found\n');
  out(`✔ Successfully updated marketplace: ${MARKETPLACE}\n`);
}

if (sub === 'marketplace' && rest[0] === 'add') {
  state.marketplace = true;
  save(state);
  out(`Successfully added marketplace: ${MARKETPLACE}\n`);
}

if (sub === 'install') {
  if (!about || !state.marketplace) fail('Plugin not found\n');
  const config = rest.indexOf('--config');
  const url = config >= 0 ? (rest[config + 1] ?? '').replace(`${about.url}=`, '') : '';
  const already = Boolean(plugin);
  if (already) delete plugin.disabled;
  else {
    state[about.slot] = {
      version: '0.19.3',
      ...(rest[0] === REF ? { env: hasEnvMapping() } : {}),
      installedAt: new Date().toISOString(),
    };
  }
  if (url) values[about.url] = url;
  save(state);
  recordInstalled(state);
  out(
    already
      ? `Plugin ${rest[0]} is already installed (scope: user). Configuration updated.\n`
      : `Successfully installed plugin: ${rest[0]} (scope: user)\n`
  );
}

// Both also fail when there is nothing to do, with the same text as for a plugin
// that is not installed.
if (sub === 'enable' || sub === 'disable') {
  // Without a scope Claude Code can change the settings of the current project instead.
  if (rest[rest.indexOf('--scope') + 1] !== 'user') fail('Expected --scope user\n');
  const disable = sub === 'disable';
  if (!plugin || Boolean(plugin.disabled) === disable) {
    fail(`Plugin "${rest[0]}" is already ${sub}d\n`);
  }
  if (disable) plugin.disabled = true;
  else delete plugin.disabled;
  save(state);
  recordEnabled(state);
  out(`Successfully ${sub}d plugin: ${rest[0]} (scope: user)\n`);
}

// Forgets the saved options too.
if (sub === 'uninstall') {
  if (!plugin) fail('Plugin is not installed\n');
  state[about.slot] = null;
  state[about.values] = {};
  save(state);
  recordInstalled(state);
  out(`Successfully uninstalled plugin: ${rest[0]} (scope: user)\n`);
}

if (sub === 'configure' && rest.includes('--values-stdin')) {
  // An older Claude Code rejects the flag before reading anything.
  if (MODE === 'old-cli') fail("error: unknown option '--values-stdin'\n");
  if (!plugin) fail('Plugin is not installed\n');
  let input;
  try {
    input = JSON.parse(fs.readFileSync(0, 'utf8'));
  } catch {
    fail('Expected a JSON object of option values on stdin\n');
  }
  if (!input || typeof input !== 'object' || Array.isArray(input))
    fail('Expected a JSON object of option values on stdin\n');
  let changed = false;
  for (const [name, value] of Object.entries(input)) {
    if (name !== about.url && name !== about.key) fail('Unknown option name\n');
    if (typeof value !== 'string') fail('Option values must be strings\n');
    if (/[\r\n]/.test(value)) fail('Option values must be a single line.\n');
    // An empty or whitespace-only value never clears a saved one.
    if (!value.trim()) continue;
    if (name === about.key) {
      const hash = keyFingerprint(value);
      if (values[fingerprint] !== hash) {
        values[fingerprint] = hash;
        changed = true;
      }
    } else if (values[name] !== value) {
      values[name] = value;
      changed = true;
    }
  }
  if (!changed) out('No configuration changes.\n');
  state.saves.push({
    options: Object.keys(input),
    ...(input[about.key] ? { [fingerprint]: keyFingerprint(input[about.key]) } : {}),
  });
  save(state);
  out('Configuration saved. Restart Claude Code to apply it.\n');
}

if (sub === 'configure' && rest.includes('--json')) {
  if (!plugin) fail('Plugin is not installed\n');
  const configured = [];
  if (values[about.url]) configured.push(about.url);
  if (values[fingerprint]) configured.push(about.key);
  out(
    `${JSON.stringify({
      pluginId: rest[0],
      displayName: about.name,
      schema: {
        [about.url]: { type: 'string', title: `${about.name} URL`, sensitive: false },
        [about.key]: { type: 'string', title: `${about.name} key`, sensitive: true },
      },
      inputs: { [about.url]: values[about.url] ?? '', [about.key]: '' },
      choices: {},
      configured,
      unconfigured: [about.url, about.key].filter((name) => !configured.includes(name)),
    })}\n`
  );
}

if (sub === 'list' && rest.includes('--json')) {
  const listed = Object.entries(PLUGINS).filter(([, { slot }]) => state[slot]);
  out(
    `${JSON.stringify(
      listed.map(([id, { slot }]) => {
        const { version, installedAt, disabled, env } = state[slot];
        return {
          id,
          version,
          scope: 'user',
          enabled: projectSetting(id) ?? !disabled,
          installPath: path.join(
            HOME,
            '.claude/plugins/cache',
            MARKETPLACE,
            id.split('@')[0],
            version
          ),
          installedAt,
          lastUpdated: installedAt,
          mcpServers: {
            memory:
              id === REMOTE_REF
                ? REMOTE_SERVER
                : {
                    command: 'npx',
                    args: ['-y', '@verygoodplugins/mcp-automem@latest'],
                    ...(env ? { env: ENV_MAPPING } : {}),
                  },
          },
          projectEnabled: projectSetting(id) === true,
          hasUserConfig: true,
        };
      })
    )}\n`
  );
}

if (sub === 'update') {
  if (rest[0] !== REF || !state.plugin) fail('Plugin is not installed\n');
  if (MODE === 'update-fixes' && !state.plugin.env) {
    state.plugin = { ...state.plugin, version: '0.20.0', env: true };
    save(state);
    out(
      'Plugin "automem" updated from 0.19.3 to 0.20.0 for scope user. Restart to apply changes.\n'
    );
  }
  out(`automem is already at the latest version (${state.plugin.version}).\n`);
}

fail('error: unknown command\n');
