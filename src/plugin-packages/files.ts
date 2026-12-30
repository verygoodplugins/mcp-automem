import fs from 'node:fs';
import path from 'node:path';
import {
  applyDesktopMetadata,
  renderClaudeManifest,
  renderClaudeMarketplace,
  renderCodexManifest,
  renderCodexMarketplace,
  renderCursorManifest,
  renderCursorMarketplace,
  renderCursorRemoteManifest,
  renderGrokManifest,
  renderGrokMarketplace,
  renderGrokRemoteManifest,
  renderGrokServers,
  type JsonObject,
} from './manifests.js';

export interface PackageFile {
  /** Relative to the repository root, with forward slashes. */
  path: string;
  content: Buffer;
  mode: 0o644 | 0o755;
  kind: 'manifest' | 'content';
}

function readJson(repoRoot: string, file: string): JsonObject {
  return JSON.parse(fs.readFileSync(path.join(repoRoot, file), 'utf8')) as JsonObject;
}

function readVersion(repoRoot: string): string {
  const { version } = readJson(repoRoot, 'package.json');
  if (typeof version !== 'string' || !version) throw new Error('package.json has no version.');
  return version;
}

/** Release Please prints JSON the same way, so its version bumps never fight this generator. */
function manifest(filePath: string, value: JsonObject): PackageFile {
  return {
    path: filePath,
    content: Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8'),
    mode: 0o644,
    kind: 'manifest',
  };
}

const ICONS = ['icon.svg', 'icon.png'];

/** The listing icons, copied from the root so a plugin folder is complete on its own. */
function icons(repoRoot: string, pluginDir: string): PackageFile[] {
  return ICONS.map((name) => ({
    path: `${pluginDir}/assets/${name}`,
    content: fs.readFileSync(path.join(repoRoot, 'assets', name)),
    mode: 0o644,
    kind: 'content',
  }));
}

const LOCAL_PLUGIN = 'plugins/automem';
const REMOTE_PLUGIN = 'plugins/automem-remote';
const SHARED_FOLDERS = ['assets', 'commands', 'cursor', 'hooks', 'rules', 'scripts', 'skills'];

/** Every file and link below a folder, relative to the repository root. Never follows links. */
function walk(repoRoot: string, dir: string): { path: string; isLink: boolean }[] {
  const absolute = path.join(repoRoot, dir);
  if (!fs.existsSync(absolute)) return [];
  return fs
    .readdirSync(absolute, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((entry) => {
      const child = `${dir}/${entry.name}`;
      return entry.isDirectory()
        ? walk(repoRoot, child)
        : [{ path: child, isLink: entry.isSymbolicLink() }];
    });
}

/**
 * The hand-written content of `automem`, copied into `automem-remote`. These have to be real
 * copies: Claude Code ignores or rejects links and folders shared between plugins. Icons are
 * left out because `icons()` takes them from the root.
 */
function remoteContent(repoRoot: string): PackageFile[] {
  return SHARED_FOLDERS.flatMap((folder) => walk(repoRoot, `${LOCAL_PLUGIN}/${folder}`))
    .filter(({ path: file }) => !file.split('/').some((part) => part.startsWith('.')))
    .filter(({ path: file }) => !ICONS.some((icon) => file === `${LOCAL_PLUGIN}/assets/${icon}`))
    .map(({ path: file, isLink }) => {
      if (isLink) throw new Error(`${file} is a symlink; plugin packages need real files.`);
      if (path.posix.basename(file) === 'connection.json') {
        throw new Error(`${file} can hold an API key and must not be packaged. Delete it.`);
      }
      const source = path.join(repoRoot, file);
      return {
        path: file.replace(LOCAL_PLUGIN, REMOTE_PLUGIN),
        content: fs.readFileSync(source),
        mode: fs.statSync(source).mode & 0o111 ? 0o755 : 0o644,
        kind: 'content',
      };
    });
}

/**
 * Every generated package file, without writing anything. `manifest.json` is the one output
 * that is also an input: only its links and icon are generated.
 */
export function renderPackageFiles(repoRoot: string): PackageFile[] {
  const version = readVersion(repoRoot);
  return [
    manifest(`${LOCAL_PLUGIN}/.claude-plugin/plugin.json`, renderClaudeManifest(version)),
    manifest(`${LOCAL_PLUGIN}/.cursor-plugin/plugin.json`, renderCursorManifest(version)),
    manifest(`${LOCAL_PLUGIN}/.codex-plugin/plugin.json`, renderCodexManifest(version)),
    manifest(`${LOCAL_PLUGIN}/.grok-plugin/plugin.json`, renderGrokManifest(version)),
    // Not a listing, and Release Please never touches it.
    { ...manifest(`${LOCAL_PLUGIN}/grok/mcp.json`, renderGrokServers()), kind: 'content' },
    manifest('.claude-plugin/marketplace.json', renderClaudeMarketplace(version)),
    manifest('.cursor-plugin/marketplace.json', renderCursorMarketplace()),
    manifest('.agents/plugins/marketplace.json', renderCodexMarketplace()),
    manifest('.grok-plugin/marketplace.json', renderGrokMarketplace()),
    manifest('manifest.json', applyDesktopMetadata(readJson(repoRoot, 'manifest.json'))),
    ...icons(repoRoot, LOCAL_PLUGIN),
    manifest(
      `${REMOTE_PLUGIN}/.claude-plugin/plugin.json`,
      renderClaudeManifest(version, 'automem-remote')
    ),
    manifest(`${REMOTE_PLUGIN}/.cursor-plugin/plugin.json`, renderCursorRemoteManifest(version)),
    manifest(`${REMOTE_PLUGIN}/.grok-plugin/plugin.json`, renderGrokRemoteManifest(version)),
    // As in `automem`: not a listing, and Release Please never touches it.
    { ...manifest(`${REMOTE_PLUGIN}/grok/mcp.json`, renderGrokServers()), kind: 'content' },
    ...icons(repoRoot, REMOTE_PLUGIN),
    ...remoteContent(repoRoot),
  ];
}

function isInSync(target: string, file: PackageFile): boolean {
  if (!fs.existsSync(target) || !fs.readFileSync(target).equals(file.content)) return false;
  // Only the executable bits are ours; the rest depends on the umask, and Windows has none.
  return process.platform === 'win32' || (fs.statSync(target).mode & 0o111) === (file.mode & 0o111);
}

/** Delete everything in `automem-remote` the generator did not write, except its README. */
function removeStale(repoRoot: string, files: PackageFile[]): string[] {
  const expected = new Set([...files.map((file) => file.path), `${REMOTE_PLUGIN}/README.md`]);
  const removed: string[] = [];
  for (const { path: file } of walk(repoRoot, REMOTE_PLUGIN)) {
    if (expected.has(file)) continue;
    const target = path.join(repoRoot, file);
    fs.unlinkSync(target);
    removed.push(file);
    const root = path.join(repoRoot, REMOTE_PLUGIN);
    for (
      let dir = path.dirname(target);
      dir !== root && fs.readdirSync(dir).length === 0;
      dir = path.dirname(dir)
    ) {
      fs.rmdirSync(dir);
    }
  }
  return removed;
}

/**
 * Write every package file whose content or executable bit differs. `removed` lists stale
 * files deleted from plugins/automem-remote, which is generated except for its README.
 * Nothing in plugins/automem is ever deleted, because its content is hand-written.
 */
export function syncPackageFiles(repoRoot: string): { written: string[]; removed: string[] } {
  const files = renderPackageFiles(repoRoot);
  const written: string[] = [];
  for (const file of files) {
    const target = path.join(repoRoot, file.path);
    if (isInSync(target, file)) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, file.content);
    if (process.platform !== 'win32') fs.chmodSync(target, file.mode);
    written.push(file.path);
  }
  return { written, removed: removeStale(repoRoot, files) };
}
