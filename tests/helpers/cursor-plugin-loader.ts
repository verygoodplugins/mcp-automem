import fs from 'node:fs';
import { createRequire } from 'node:module';

/**
 * Cursor's own plugin loader, the parser Grok Bot also bundles. It is a private module
 * that changes between Cursor releases, so every version-dependent detail lives here.
 */
const LOADER_PATH =
  '/Applications/Cursor.app/Contents/Resources/app/molten/dist/engine/plugins-loader.cjs';

export const hasCursorPluginLoader = fs.existsSync(LOADER_PATH);

/**
 * Load the plugins under `<home>/.cursor/plugins/local`. Variables expand from process.env,
 * which every known loader reads before any value saved in the Configure form.
 */
export async function loadCursorPlugins(home: string) {
  const { loadPlugins } = createRequire(import.meta.url)(LOADER_PATH);
  return loadPlugins({
    roots: [],
    home,
    backend: null,
    userLocal: true,
    // Cursor 3.36 calls both of these unconditionally and needs Maps back: saved
    // Configure values by plugin directory name, and installs to skip. Older loaders
    // take only the options above and have no use for these.
    localVariables: () => new Map(),
    skipInstalls: () => new Map(),
  });
}
