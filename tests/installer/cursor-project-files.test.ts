import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { startFakeBridge, type FakeBridge } from '../helpers/fake-bridge.js';
import { startFakeAutoMemApi, type FakeAutoMemApi } from '../helpers/host-smoke.js';

// Beside a bridge, an unattended install in plugin mode removes the file setup of Cursor
// without asking. Only the project files that the installer wrote may go with it.

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = ['--import', import.meta.resolve('tsx'), path.join(REPO_ROOT, 'src/index.ts')];
const TIMEOUT = 60_000;

let root: string;
let bin: string;
let project: string;
let bridge: FakeBridge;
let api: FakeAutoMemApi;
let toBridge: string[];
let toLocal: string[];

const file = (...parts: string[]) => path.join(project, '.cursor', ...parts);
const rule = () => file('rules', 'automem.mdc');
const script = () => file('hooks', 'automem-session-start.mjs');
const hooks = () => file('hooks.json');
const servers = () =>
  JSON.parse(fs.readFileSync(path.join(root, '.cursor', 'mcp.json'), 'utf8')).mcpServers;
const hasPlugin = () => fs.existsSync(path.join(root, '.cursor', 'plugins', 'local', 'automem'));

function install(connection: string[], mode: 'plugin' | 'files', ...more: string[]) {
  const args = ['install', '--yes', '--no-welcome', '--clients', 'cursor', '--cursor-mode', mode];
  const PATH = [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter);
  return new Promise<{ code: number; said: string }>((resolve) => {
    execFile(
      process.execPath,
      [...CLI, ...args, ...connection, ...more],
      { cwd: project, env: { PATH, HOME: root, NO_COLOR: '1', TERM: 'dumb' } },
      (error, stdout, stderr) =>
        resolve({
          code: error ? Number(error.code) : 0,
          said: (stdout + stderr).replace(/[│\s]+/g, ' '),
        })
    );
  });
}

beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'automem-cursor-files-')));
  bin = path.join(root, 'bin');
  project = path.join(root, 'project');
  for (const folder of [bin, project]) fs.mkdirSync(folder);
  for (const name of ['npm', 'npx', 'claude', 'cursor']) {
    const code = name === 'npm' ? 0 : 127;
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\nexit ${code}\n`, { mode: 0o755 });
  }
  bridge = await startFakeBridge();
  api = await startFakeAutoMemApi();
  toBridge = ['--mcp-url', bridge.mcpUrl];
  toLocal = ['--endpoint', api.url];
});
afterEach(async () => {
  await bridge.close();
  await api.close();
  fs.rmSync(root, { recursive: true, force: true });
});

it(
  'removes the project files that it wrote',
  async () => {
    expect((await install(toLocal, 'files')).code).toBe(0);
    for (const it of [rule(), script(), hooks()]) expect(fs.existsSync(it)).toBe(true);
    const run = await install(toBridge, 'plugin');
    expect(run.code).toBe(0);
    expect([servers(), hasPlugin()]).toEqual([{}, true]);
    for (const it of [rule(), script()]) expect(fs.existsSync(it)).toBe(false);
    expect(fs.readFileSync(hooks(), 'utf8')).not.toContain('automem');
    expect(run.said).not.toContain('in place');
  },
  TIMEOUT
);

it.each([
  ['changed', (text: string) => `${text}\nNever store anything about customers.\n`],
  ['wrote', () => '---\nalwaysApply: true\n---\nMy own notes on memory.\n'],
])(
  'leaves a rule that the user %s, and names it',
  async (_label, edit) => {
    await install(toLocal, 'files');
    const mine = edit(fs.readFileSync(rule(), 'utf8'));
    fs.writeFileSync(rule(), mine);
    const preview = await install(toBridge, 'plugin', '--dry-run');
    expect(preview.said).toContain(`Left in place: ${rule()}`);

    const run = await install(toBridge, 'plugin');
    expect(run.code).toBe(0);
    expect([servers(), hasPlugin()]).toEqual([{}, true]);
    expect(fs.readFileSync(rule(), 'utf8')).toBe(mine);
    expect(fs.readdirSync(path.dirname(rule()))).toEqual(['automem.mdc']);
    expect(fs.existsSync(script())).toBe(false);
    const [, removed] = /Cursor: removed the earlier AutoMem setup from (.*?), so that/.exec(
      run.said
    )!;
    expect(removed).not.toContain(rule());
    expect(run.said).toContain(`Cursor: left ${rule()} in place`);

    // The file that stays stops no later run, and is not said to be gone.
    const again = await install(toBridge, 'plugin');
    expect(again.code).toBe(0);
    expect(again.said).not.toContain('Cursor: removed');
    expect(fs.readFileSync(rule(), 'utf8')).toBe(mine);
  },
  TIMEOUT
);

it(
  'leaves a hook that the user changed at work on the way from a bridge to a local plugin',
  async () => {
    expect((await install(toBridge, 'files')).code).toBe(0);
    const mine = `${fs.readFileSync(script(), 'utf8')}// mine\n`;
    fs.writeFileSync(script(), mine);
    const registered = fs.readFileSync(hooks(), 'utf8');
    const run = await install(toLocal, 'plugin');
    expect(run.code).toBe(0);
    expect([servers(), hasPlugin()]).toEqual([{}, true]);
    expect(fs.existsSync(rule())).toBe(false);
    expect(fs.readFileSync(script(), 'utf8')).toBe(mine);
    expect(fs.readFileSync(hooks(), 'utf8')).toBe(registered);
    expect(run.said).toContain(script());
    expect(run.said).toContain(`the AutoMem entry in ${hooks()}`);
  },
  TIMEOUT
);
