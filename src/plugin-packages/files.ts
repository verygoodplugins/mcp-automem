import fs from 'node:fs';
import path from 'node:path';
import {
  renderClaudeManifest,
  renderClaudeMarketplace,
  renderCursorManifest,
  renderCursorMarketplace,
  type JsonObject,
} from './manifests.js';

export interface PackageFile {
  /** Relative to the repository root, with forward slashes. */
  path: string;
  content: Buffer;
  mode: 0o644 | 0o755;
  kind: 'manifest' | 'content';
}

function readVersion(repoRoot: string): string {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as {
    version?: string;
  };
  if (!pkg.version) throw new Error('package.json has no version.');
  return pkg.version;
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

/** Every generated package file, without touching the disk outputs themselves. */
export function renderPackageFiles(repoRoot: string): PackageFile[] {
  const version = readVersion(repoRoot);
  return [
    manifest(`${LOCAL_PLUGIN}/.claude-plugin/plugin.json`, renderClaudeManifest(version)),
    manifest(`${LOCAL_PLUGIN}/.cursor-plugin/plugin.json`, renderCursorManifest(version)),
    manifest('.claude-plugin/marketplace.json', renderClaudeMarketplace(version)),
    manifest('.cursor-plugin/marketplace.json', renderCursorMarketplace()),
    ...icons(repoRoot, LOCAL_PLUGIN),
  ];
}

function isInSync(target: string, file: PackageFile): boolean {
  if (!fs.existsSync(target) || !fs.readFileSync(target).equals(file.content)) return false;
  // Only the executable bits are ours; the rest depends on the umask, and Windows has none.
  return process.platform === 'win32' || (fs.statSync(target).mode & 0o111) === (file.mode & 0o111);
}

/**
 * Write every package file whose content or executable bit differs. Nothing in
 * plugins/automem is ever deleted, because its content is hand-written.
 */
export function syncPackageFiles(repoRoot: string): { written: string[] } {
  const written: string[] = [];
  for (const file of renderPackageFiles(repoRoot)) {
    const target = path.join(repoRoot, file.path);
    if (isInSync(target, file)) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, file.content);
    if (process.platform !== 'win32') fs.chmodSync(target, file.mode);
    written.push(file.path);
  }
  return { written };
}
