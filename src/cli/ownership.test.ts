import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  readOwnedEntry,
  hasOwnedFiles,
  removeOwnedFiles,
  unusableRecordAdvice,
  writeOwnedEntry,
  writePrivateFile,
  writeRemoteEntry,
} from './ownership.js';

const posix = process.platform !== 'win32';
const ENTRY = { server: 'memory', url: 'https://b.example/mcp' };

let root: string;
let home: string;
let folder: string;
let record: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-ownership-'));
  home = path.join(root, 'home');
  folder = path.join(home, 'automem');
  record = path.join(folder, 'mcp-entry.json');
  fs.mkdirSync(home);
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

const mode = (file: string) => fs.statSync(file).mode & 0o777;

describe('writePrivateFile', () => {
  it('leaves one owner-only file and no copy of the old one', () => {
    const file = path.join(folder, 'mcp-token');
    fs.mkdirSync(folder, { mode: 0o755 });
    fs.writeFileSync(file, 'fake-old-token', { mode: 0o644 });
    writePrivateFile(file, 'fake-new-token');
    expect(fs.readdirSync(folder)).toEqual(['mcp-token']);
    expect(fs.readFileSync(file, 'utf8')).toBe('fake-new-token');
    if (posix) expect([mode(folder), mode(file)]).toEqual([0o700, 0o600]);
  });

  it('tightens a file whose content is already right', () => {
    const file = path.join(folder, 'mcp-token');
    fs.mkdirSync(folder);
    fs.writeFileSync(file, 'fake-token', { mode: 0o644 });
    writePrivateFile(file, 'fake-token');
    if (posix) expect(mode(file)).toBe(0o600);
  });

  it('keeps the old file and no temporary one when the write fails', () => {
    const file = path.join(folder, 'mcp-token');
    writePrivateFile(file, 'fake-old-token');
    vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw new Error('disk full');
    });
    expect(() => writePrivateFile(file, 'fake-new-token')).toThrow('disk full');
    expect(fs.readdirSync(folder)).toEqual(['mcp-token']);
    expect(fs.readFileSync(file, 'utf8')).toBe('fake-old-token');
  });

  it.skipIf(!posix).each([{}, { dryRun: true }])('refuses symlinks with %j', (options) => {
    const target = path.join(root, 'target');
    fs.writeFileSync(target, 'theirs');
    fs.mkdirSync(folder);
    fs.symlinkSync(target, path.join(folder, 'mcp-token'));
    expect(() => writePrivateFile(path.join(folder, 'mcp-token'), 'x', options)).toThrow(/symlink/);
    // A link to nothing is still a link.
    fs.symlinkSync(path.join(root, 'absent'), path.join(folder, 'dangling'));
    expect(() => writePrivateFile(path.join(folder, 'dangling'), 'x', options)).toThrow(/symlink/);
    fs.symlinkSync(root, path.join(home, 'linked'));
    expect(() => writePrivateFile(path.join(home, 'linked', 'token'), 'x', options)).toThrow(
      /symlink/
    );
    expect(fs.readFileSync(target, 'utf8')).toBe('theirs');
    expect(fs.readdirSync(root).sort()).toEqual(['home', 'target']);
  });

  it('refuses to replace a folder', () => {
    fs.mkdirSync(path.join(folder, 'mcp-token'), { recursive: true });
    expect(() => writePrivateFile(path.join(folder, 'mcp-token'), 'x')).toThrow(/not a file/);
  });
});

describe('the ownership record', () => {
  it('round-trips, and holds nothing but the name and URL', () => {
    expect(readOwnedEntry(home)).toBeUndefined();
    const withToken = { ...ENTRY, token: 'fake-bridge-token' };
    writeOwnedEntry(home, withToken);
    expect(readOwnedEntry(home)).toEqual({ owner: 'mcp-automem', version: 1, ...ENTRY });
    expect(fs.readFileSync(record, 'utf8')).not.toContain('fake-bridge-token');
    if (posix) expect(mode(record)).toBe(0o600);

    writeOwnedEntry(home, { server: 'automem', url: 'https://c.example/mcp' });
    expect(readOwnedEntry(home)).toMatchObject({ server: 'automem', url: 'https://c.example/mcp' });
  });

  it.each([
    'https://user:fake-secret@b.example/mcp',
    'https://b.example/mcp?token=fake-secret',
    'https://b.example',
  ])('refuses a URL that is not a normalized bridge URL: %s', (url) => {
    let message = '';
    try {
      writeOwnedEntry(home, { server: 'memory', url });
    } catch (error) {
      message = String(error);
    }
    expect(message).toMatch(/MCP bridge URL/);
    expect(message).not.toContain('fake-secret');
    expect(fs.readdirSync(home)).toEqual([]);
  });

  it('reads, replaces and removes the record of a later installer', () => {
    fs.mkdirSync(folder);
    const later = { owner: 'mcp-automem', version: 7, ...ENTRY, added: true };
    fs.writeFileSync(record, JSON.stringify(later));
    expect(readOwnedEntry(home)).toEqual({ owner: 'mcp-automem', version: 7, ...ENTRY });
    expect(unusableRecordAdvice(home, 'memory')).toBeUndefined();
    writeOwnedEntry(home, ENTRY);
    expect(readOwnedEntry(home)?.version).toBe(1);
    fs.writeFileSync(record, JSON.stringify(later));
    removeOwnedFiles(home, []);
    expect(fs.existsSync(folder)).toBe(false);
  });

  const own = { owner: 'mcp-automem', version: 1, ...ENTRY };
  it.each<[string, unknown, RegExp]>([
    ['another owner', { ...own, owner: 'someone' }, /AutoMem did not write it/],
    ['a list', [], /AutoMem did not write it/],
    ['no server', { ...own, server: undefined }, /is damaged/],
    ['a URL that is no string', { ...own, url: 1 }, /is damaged/],
    ['a version that is no number', { ...own, version: '2' }, /is damaged/],
    ['invalid JSON', undefined, /is damaged/],
    ['a later format without a URL', { ...own, version: 2, url: undefined }, /a later version/],
  ])(
    'is of no use with %s, and is neither read, replaced nor removed',
    (_name, content, reason) => {
      const text = content === undefined ? '{"owner":' : JSON.stringify(content);
      fs.mkdirSync(folder);
      fs.writeFileSync(record, text);
      expect(readOwnedEntry(home)).toBeUndefined();
      for (const dryRun of [true, false]) {
        expect(() => writeOwnedEntry(home, ENTRY, { dryRun })).toThrow(reason);
      }
      const advice = unusableRecordAdvice(home, 'memory');
      if (reason.source.includes('did not write')) expect(advice).toBeUndefined();
      else expect(advice).toMatch(/"memory".*delete mcp-entry\.json in/);
      removeOwnedFiles(home, []);
      expect(fs.readFileSync(record, 'utf8')).toBe(text);
      expect(hasOwnedFiles(home)).toBe(advice !== undefined);
      // Only on request, and never one that someone else wrote.
      removeOwnedFiles(home, [], { unreadableRecord: true });
      expect(fs.existsSync(record)).toBe(advice === undefined);
    }
  );
});

describe('removeOwnedFiles', () => {
  it('removes the record, the private files and the empty folder', () => {
    writeOwnedEntry(home, ENTRY);
    writePrivateFile(path.join(folder, 'mcp-token'), 'fake-token');
    removeOwnedFiles(home, ['mcp-token', 'mcp-headers.json'], { dryRun: true });
    expect(fs.readdirSync(folder).sort()).toEqual(['mcp-entry.json', 'mcp-token']);
    removeOwnedFiles(home, ['mcp-token', 'mcp-headers.json']);
    expect(fs.readdirSync(home)).toEqual([]);
    removeOwnedFiles(home, ['mcp-token']);
  });

  it("keeps a user's own file in the folder", () => {
    writeOwnedEntry(home, ENTRY);
    fs.writeFileSync(path.join(folder, 'notes.txt'), 'mine');
    removeOwnedFiles(home, ['mcp-token']);
    expect(fs.readdirSync(folder)).toEqual(['notes.txt']);
  });

  it('accepts names only, so it cannot delete outside the folder', () => {
    writeOwnedEntry(home, ENTRY);
    const config = path.join(home, 'config.toml');
    fs.writeFileSync(config, 'theirs');
    for (const name of ['../config.toml', config, '..', '.', '']) {
      expect(() => removeOwnedFiles(home, [name])).toThrow(/file name/);
    }
    expect(fs.existsSync(config)).toBe(true);
    expect(readOwnedEntry(home)).toBeDefined();
  });

  it.skipIf(!posix)('never deletes through a symlink', () => {
    const elsewhere = path.join(root, 'elsewhere');
    writeOwnedEntry(elsewhere, ENTRY);
    fs.symlinkSync(path.join(elsewhere, 'automem'), folder);
    expect(readOwnedEntry(home)).toBeUndefined();
    removeOwnedFiles(home, []);
    expect(readOwnedEntry(elsewhere)).toBeDefined();
    expect(fs.lstatSync(folder).isSymbolicLink()).toBe(true);
  });
});

it('a dry run writes nothing', () => {
  writePrivateFile(path.join(folder, 'mcp-token'), 'fake-token', { dryRun: true });
  writeOwnedEntry(home, ENTRY, { dryRun: true });
  removeOwnedFiles(home, ['mcp-token'], { dryRun: true });
  expect(fs.readdirSync(home)).toEqual([]);
});

describe('writeRemoteEntry', () => {
  const NEXT = { server: 'memory', url: 'https://next.example/mcp' };
  const token = () => path.join(folder, 'mcp-token');
  const read = (file: string) => fs.readFileSync(file, 'utf8');

  it('checks the config, writes the private files and the record, then the config', () => {
    const steps: unknown[] = [];
    writeRemoteEntry(home, ENTRY, {
      privateFiles: { 'mcp-token': 'fake-token' },
      writeConfig: (step) =>
        steps.push([step.dryRun, fs.existsSync(token()), fs.existsSync(record)]),
    });
    expect(steps).toEqual([
      [true, false, false],
      [false, true, true],
    ]);
    expect(readOwnedEntry(home)).toMatchObject(ENTRY);
  });

  it('writes nothing when the config refuses, or in a dry run', () => {
    const files = { privateFiles: { 'mcp-token': 'fake-token' } };
    const refuse = () => {
      throw new Error('Refusing to overwrite');
    };
    expect(() => writeRemoteEntry(home, ENTRY, { ...files, writeConfig: refuse })).toThrow(
      'Refusing to overwrite'
    );
    const writeConfig = vi.fn();
    writeRemoteEntry(home, ENTRY, { ...files, writeConfig, dryRun: true });
    expect(writeConfig.mock.calls).toEqual([[{ dryRun: true, quiet: undefined }]]);
    expect(fs.readdirSync(home)).toEqual([]);
  });

  it('puts the old token and record back when the config write fails', () => {
    const failing = (step: { dryRun: boolean }) => {
      if (!step.dryRun) throw new Error('disk full');
    };
    const files = { privateFiles: { 'mcp-token': 'fake-new-token' }, stalePrivateFiles: ['stale'] };
    expect(() => writeRemoteEntry(home, NEXT, { ...files, writeConfig: failing })).toThrow(
      'disk full'
    );
    expect(fs.readdirSync(home)).toEqual([]);

    writeRemoteEntry(home, ENTRY, {
      privateFiles: { 'mcp-token': 'fake-old-token', stale: 'x' },
      writeConfig: () => {},
    });
    expect(() => writeRemoteEntry(home, NEXT, { ...files, writeConfig: failing })).toThrow(
      'disk full'
    );
    expect(read(token())).toBe('fake-old-token');
    expect(readOwnedEntry(home)).toMatchObject(ENTRY);
    expect(fs.existsSync(path.join(folder, 'stale'))).toBe(true);
    if (posix) expect(mode(token())).toBe(0o600);
  });

  it('removes the private files of the mode it leaves and keeps the record', () => {
    writeRemoteEntry(home, ENTRY, {
      privateFiles: { 'mcp-token': 'fake-token' },
      writeConfig: () => {},
    });
    writeRemoteEntry(home, ENTRY, { stalePrivateFiles: ['mcp-token'], writeConfig: () => {} });
    expect(fs.readdirSync(folder)).toEqual(['mcp-entry.json']);
  });
});
