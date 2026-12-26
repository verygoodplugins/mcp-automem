import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renderPackageFiles, syncPackageFiles } from '../../src/plugin-packages/files.js';

/**
 * Disk parity for the generated host packages. The renderers cannot validate themselves,
 * so the literal expectations live in plugin-manifests.test.ts and
 * src/plugin-packages/manifests.test.ts; this file only checks that what is committed is
 * what the generator prints, and that the release tooling knows about it.
 */
const ROOT = path.resolve(__dirname, '../..');

function readJson(relativePath: string) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relativePath), 'utf8'));
}

const files = renderPackageFiles(ROOT);
const manifests = files.filter((f) => f.kind === 'manifest');
const release = readJson('release-please-config.json').packages['.']['extra-files'];

describe('generated plugin packages', () => {
  it.each(files.map((f) => [f.path, f] as const))('%s matches the generator', (file, expected) => {
    expect(
      fs.readFileSync(path.join(ROOT, file)).equals(expected.content),
      `${file}: run npm run build`
    ).toBe(true);
    if (process.platform !== 'win32') {
      expect(fs.statSync(path.join(ROOT, file)).mode & 0o111).toBe(expected.mode & 0o111);
    }
  });

  it.each(files.map((f) => f.path))('%s is not hidden by a git ignore rule', (file) => {
    const listed = spawnSync(
      'git',
      ['ls-files', '--cached', '--others', '--exclude-standard', '--', file],
      { cwd: ROOT, encoding: 'utf8' }
    ).stdout.trim();
    expect(listed).toBe(file);
  });

  it('wires every version field and generated JSON file into the release tooling', () => {
    const stringify = readJson('.prettierrc').overrides[0].files;
    for (const file of manifests) {
      const json = JSON.parse(file.content.toString());
      expect(stringify, file.path).toContain(file.path);
      if (json.version) {
        expect(release).toContainEqual({ type: 'json', path: file.path, jsonpath: '$.version' });
      }
      (json.plugins ?? []).forEach((entry: { version?: string }, i: number) => {
        if (entry.version) {
          expect(release).toContainEqual({
            type: 'json',
            path: file.path,
            jsonpath: `$.plugins[${i}].version`,
          });
        }
      });
    }
  });
});

describe('syncPackageFiles', () => {
  let copy: string;

  beforeEach(() => {
    copy = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-packages-'));
    for (const entry of ['package.json', 'assets', 'plugins']) {
      fs.cpSync(path.join(ROOT, entry), path.join(copy, entry), { recursive: true });
    }
    // The copy leaves the root catalogs out, so the first run also proves they can be
    // written from nothing.
    syncPackageFiles(copy);
  });

  afterEach(() => {
    fs.rmSync(copy, { recursive: true, force: true });
  });

  it('writes nothing on a second run', () => {
    expect(syncPackageFiles(copy)).toEqual({ written: [] });
  });

  it('rewrites only the file that drifted', () => {
    const drifted = 'plugins/automem/.claude-plugin/plugin.json';
    fs.writeFileSync(path.join(copy, drifted), '{}\n');
    expect(syncPackageFiles(copy)).toEqual({ written: [drifted] });
    expect(fs.readFileSync(path.join(copy, drifted))).toEqual(
      fs.readFileSync(path.join(ROOT, drifted))
    );
  });
});
