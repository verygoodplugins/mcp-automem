import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

/**
 * Cursor's own plugin loader, the parser Grok Bot also bundles, and the MCP host that runs
 * what it loads. Both are private modules that change between Cursor releases, so every
 * version-dependent detail lives here and in tests/fixtures/cursor-plugin-host.cjs.
 */
const ENGINE_DIR = '/Applications/Cursor.app/Contents/Resources/app/molten/dist/engine';
const LOADER_PATH = path.join(ENGINE_DIR, 'plugins-loader.cjs');
const HOST_FIXTURE = fileURLToPath(new URL('../fixtures/cursor-plugin-host.cjs', import.meta.url));

export const hasCursorPluginLoader = fs.existsSync(LOADER_PATH);
export const hasCursorPluginHost =
  hasCursorPluginLoader && fs.existsSync(path.join(ENGINE_DIR, 'plugin-mcp-host.cjs'));

/** What the Configure form holds, keyed by plugin DIRECTORY name. */
type SavedVariables = Record<string, Record<string, string>>;

/**
 * Load the plugins under `<home>/.cursor/plugins/local`. Variables expand from process.env
 * first, then from `saved`.
 */
export async function loadCursorPlugins(home: string, saved?: SavedVariables) {
  const { loadPlugins } = createRequire(import.meta.url)(LOADER_PATH);
  return loadPlugins({
    roots: [],
    home,
    backend: null,
    userLocal: true,
    // Cursor 3.36 calls both of these unconditionally and needs Maps back: saved
    // Configure values by plugin directory name, and installs to skip. Older loaders
    // take only the options above and have no use for these.
    localVariables: () => new Map(Object.entries(saved ?? {})),
    skipInstalls: () => new Map(),
  });
}

/** Install and enable a plugin in Claude Code under `home`. Cursor loads those as well. */
export function enableClaudePlugin(home: string, source: string): string {
  const id = `${path.basename(source)}@verygoodplugins-mcp-automem`;
  const plugins = path.join(home, '.claude/plugins');
  const installPath = path.join(plugins, 'cache/verygoodplugins-mcp-automem', id, '1.0.0');
  fs.cpSync(source, installPath, { recursive: true });
  const install = { scope: 'user', installPath, version: '1.0.0' };
  fs.writeFileSync(
    path.join(plugins, 'installed_plugins.json'),
    JSON.stringify({ version: 2, plugins: { [id]: [install] } })
  );
  fs.writeFileSync(
    path.join(home, '.claude/settings.json'),
    JSON.stringify({ enabledPlugins: { [id]: true } })
  );
  return installPath;
}

/**
 * Run Cursor's loader and MCP host in a child process whose environment is only PATH, HOME,
 * TMPDIR and `env`. `path` must put a stub `npx` first and leave the real one out.
 */
export async function runCursorPluginHost(options: {
  home: string;
  path: string;
  saved?: SavedVariables;
  env?: Record<string, string>;
}): Promise<{
  servers: Array<{ identifier: string; status: string; error?: string; tools: string[] }>;
}> {
  const { home, saved = {}, env = {} } = options;
  // A second guard behind PATH: a real npx could not download the published package.
  fs.writeFileSync(path.join(home, '.npmrc'), 'offline=true\nregistry=http://127.0.0.1:9/\n');
  // Not spawnSync: the caller's HTTP stub shares this event loop and must keep answering.
  const running = promisify(execFile)(process.execPath, [HOST_FIXTURE, ENGINE_DIR, home], {
    cwd: home,
    encoding: 'utf8',
    timeout: 30_000,
    env: { PATH: options.path, HOME: home, TMPDIR: home, ...env },
  });
  running.child.stdin?.end(JSON.stringify(saved));
  const { stdout } = await running;
  return JSON.parse(stdout);
}
