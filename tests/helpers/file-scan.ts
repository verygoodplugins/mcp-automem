import fs from 'node:fs';
import path from 'node:path';

// What an installer run left on disk, for tests of what it writes and where.

/** Every file below `root`, as absolute paths in a stable order. */
function filesBelow(root: string): string[] {
  return fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort();
}

/** The copies the installers keep: `.bak`, `.bak.1`, `.backup.<time>`, `.removed.<time>`. */
const isBackup = (file: string) => /\.(bak|backup|removed)(\.\d+)?$/.test(file);

const holding = (files: string[], text: string) =>
  files.filter((file) => fs.readFileSync(file, 'utf8').includes(text));

/** Files in use that contain `text`. Backups do not count. */
export const liveFilesContaining = (root: string, text: string): string[] =>
  holding(
    filesBelow(root).filter((file) => !isBackup(file)),
    text
  );

export const backupsContaining = (root: string, text: string): string[] =>
  holding(filesBelow(root).filter(isBackup), text);

/** Windows has no POSIX modes to check. */
export const isOwnerOnly = (file: string): boolean =>
  process.platform === 'win32' || (fs.statSync(file).mode & 0o077) === 0;

/** Content and mode of every file, to compare before and after. */
export const snapshot = (root: string): Record<string, string> =>
  Object.fromEntries(
    filesBelow(root).map((file) => [
      file,
      `${(fs.statSync(file).mode & 0o777).toString(8)} ${fs.readFileSync(file, 'utf8')}`,
    ])
  );
