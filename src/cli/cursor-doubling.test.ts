import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemoteConnection } from './connection.js';
import { claudeCopyStep, decideCursorDoubling, marketplaceCopyStep } from './cursor-doubling.js';
import { CURSOR_PLUGIN_NAME, CURSOR_REMOTE_PLUGIN_NAME } from './cursor-plugin.js';

const commands = { installCommand: 'install again', uninstallCommand: 'uninstall cursor' };
const files = { paths: ['/h/.cursor/mcp.json'], remove: false, own: true };
const plugin = { path: '/h/plugin', remove: false };

it('leaves two local servers to the warning that they always had', () => {
  for (const asked of [true, false]) {
    const found = { files: { ...files }, plugin: { ...plugin } };
    expect(decideCursorDoubling({ ...found, ...commands, toBridge: false, asked })).toEqual(found);
  }
});

it('removes its own registration beside a bridge when nobody can be asked', () => {
  const unasked = { ...commands, asked: false };
  expect(decideCursorDoubling({ ...unasked, files, toBridge: true })).toMatchObject({
    files: { remove: true },
    removalNote: expect.stringContaining('/h/.cursor/mcp.json'),
  });
  // The bridge can also be the one that is left behind.
  expect(
    decideCursorDoubling({ ...unasked, plugin: { ...plugin, bridge: true }, toBridge: false })
  ).toMatchObject({ plugin: { remove: true }, removalNote: expect.any(String) });
});

it('takes a changed project file only when the user agreed to it', () => {
  const [mcp] = files.paths;
  const rule = '/p/.cursor/rules/automem.mdc';
  const hooks = '/p/.cursor/hooks.json';
  const found = { files: { ...files, paths: [mcp, rule], changed: [rule, hooks] } };
  const unasked = decideCursorDoubling({ ...commands, ...found, toBridge: true, asked: false });
  expect(unasked.files).toMatchObject({ remove: true, paths: [mcp], keep: [rule, hooks] });
  expect(unasked.removalNote).toContain(`left ${rule} and the AutoMem entry in ${hooks} in place`);

  const agreed = { files: { ...found.files, remove: true } };
  for (const toBridge of [true, false]) {
    const asked = decideCursorDoubling({ ...commands, ...agreed, toBridge, asked: true });
    // The plan lists each one, also one that did not count as a part of the setup.
    expect(asked.files?.paths).toEqual([mcp, rule, hooks]);
    expect(asked.files?.keep).toBeUndefined();
  }
});

it.each([
  ['an entry of the user', { files: { ...files, own: false } }, false, 'did not write'],
  ['a declined removal of files', { files }, true, '/h/.cursor/mcp.json'],
  ['a declined removal of the plugin', { plugin }, true, '/h/plugin'],
  [
    'an entry to remove by hand',
    { files: { paths: [], remove: false, own: true, projectRegistrations: ['/p/mcp.json'] } },
    false,
    '/p/mcp.json',
  ],
])('stops Cursor for %s', (_name, found, asked, text) => {
  const { blocked } = decideCursorDoubling({ ...commands, ...found, asked, toBridge: true });
  expect(blocked?.reason).toContain(text);
  expect(blocked?.commands.at(-1)).toBe('install again');
});

describe("Claude Code's copy of the plugin", () => {
  const REF = 'automem@verygoodplugins-mcp-automem';
  let homeDir: string;
  beforeEach(() => {
    homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-claude-copy-'));
    vi.stubEnv('CLAUDE_CONFIG_DIR', '');
    vi.stubEnv('CLAUDE_CODE_PLUGIN_CACHE_DIR', '');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(homeDir, { recursive: true, force: true });
  });
  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  /** What Claude Code leaves in its folder when the plugin is installed and on. */
  const install = (folder: string, options: { recent?: boolean; scope?: string } = {}) => {
    const { recent = true, scope = 'user' } = options;
    const installPath = path.join(folder, 'copy');
    const manifest = { name: 'automem', ...(recent ? { AUTOMEM_FALLBACK_CONNECTION: '1' } : {}) };
    write(path.join(installPath, '.cursor-plugin', 'plugin.json'), JSON.stringify(manifest));
    write(
      path.join(folder, 'plugins', 'installed_plugins.json'),
      JSON.stringify({ version: 2, plugins: { [REF]: [{ scope, installPath }] } })
    );
    write(path.join(folder, 'settings.json'), JSON.stringify({ enabledPlugins: { [REF]: true } }));
  };
  const step = (cursorMode: 'plugin' | 'files' = 'files') =>
    claudeCopyStep({ homeDir, cursorMode });
  const inHome = (...parts: string[]) => path.join(homeDir, ...parts);

  it('is looked for where Cursor looks, whatever Claude Code is pointed at', () => {
    install(inHome('.claude'));
    expect(step()!.hint).toContain(`  claude plugin disable ${REF} --scope user `);
    vi.stubEnv('CLAUDE_CONFIG_DIR', inHome('.claude'));
    expect(step()!.hint).toContain(`  claude plugin disable`);
    // The printed command must act on the folder that Cursor reads.
    vi.stubEnv('CLAUDE_CONFIG_DIR', inHome('elsewhere'));
    vi.stubEnv('CLAUDE_CODE_PLUGIN_CACHE_DIR', inHome('cache'));
    expect(step()!.hint).toContain(
      `  env -u CLAUDE_CONFIG_DIR -u CLAUDE_CODE_PLUGIN_CACHE_DIR claude plugin disable ${REF}`
    );

    fs.renameSync(inHome('.claude'), inHome('elsewhere'));
    expect(step()).toBeUndefined();
    vi.stubEnv('CLAUDE_CODE_PLUGIN_CACHE_DIR', inHome('elsewhere', 'plugins'));
    expect(step()).toBeUndefined();
  });

  it('is not reported when Cursor loads none', () => {
    const list = inHome('.claude', 'plugins', 'installed_plugins.json');
    install(inHome('.claude'));
    for (const content of ['{"version":2,"plugins":{}}', '{', '[]']) {
      fs.writeFileSync(list, content);
      expect(step()).toBeUndefined();
    }
    fs.rmSync(list);
    expect(step()).toBeUndefined();
    install(inHome('.claude'), { scope: 'project' });
    expect(step()).toBeUndefined();
    install(inHome('.claude'));
    fs.writeFileSync(inHome('.claude', 'settings.json'), '{}');
    expect(step()).toBeUndefined();
  });

  it('beside a local Cursor plugin is reported only when it is too old', () => {
    install(inHome('.claude'));
    expect(step('plugin')).toBeUndefined();
    install(inHome('.claude'), { recent: false });
    const { hint, replaces } = step('plugin')!;
    expect(replaces).toBe(true);
    expect(hint).toContain('are refused or go to http://127.0.0.1:8001');
    expect(hint).toContain(`claude plugin update ${REF} --scope user`);
    expect(hint).toContain(`claude plugin disable ${REF} --scope user`);
    expect(step('files')!.hint).toContain('claude plugin update');
  });
});

describe('AutoMem plugins that Cursor downloaded from a marketplace', () => {
  let homeDir: string;
  beforeEach(() => {
    homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-marketplace-copy-'));
  });
  afterEach(() => {
    fs.rmSync(homeDir, { recursive: true, force: true });
  });
  /** As Cursor leaves it. The folder stays when the plugin is removed. */
  const download = (name: string) => {
    const cache = path.join(homeDir, '.cursor', 'plugins', 'cache', 'marketplace-1');
    const manifest = path.join(cache, name, 'a'.repeat(40), '.cursor-plugin', 'plugin.json');
    fs.mkdirSync(path.dirname(manifest), { recursive: true });
    fs.writeFileSync(manifest, JSON.stringify({ name }));
  };
  const connection: RemoteConnection = {
    transport: 'remote',
    auth: 'oauth',
    mcpUrl: 'https://b.example/mcp',
  };
  /** Files mode, a plugin on the MCP bridge, and a plugin on the AutoMem API. */
  const steps = () => [
    marketplaceCopyStep({ homeDir, cursorMode: 'files' }),
    marketplaceCopyStep({ homeDir, cursorMode: 'plugin', connection }),
    marketplaceCopyStep({ homeDir, cursorMode: 'plugin' }),
  ];
  const sameId = [
    'In Cursor, open Customize and remove AutoMem if it is listed there. With that marketplace copy too, every memory tool appears twice.',
    'In Cursor, open Customize and remove AutoMem if it is listed without the Local tag. Cursor would run that marketplace copy instead of this one.',
    'In Cursor, open Customize. If AutoMem is listed without the Local tag too, Cursor runs that marketplace copy, with the connection in its own form. Keep one of the two. If you keep the marketplace one, fill in its form before you remove the Local copy.',
  ];
  const besidePlugin =
    'In Cursor, open Customize. If AutoMem (remote) is listed too, keep only one AutoMem plugin: with two, every memory tool can appear twice. If you keep AutoMem (remote), check its form and its sign-in before you remove the others.';
  const ownId = [
    'In Cursor, open Customize and remove AutoMem (remote) if it is listed there. With that marketplace copy too, every memory tool can appear twice.',
    besidePlugin,
    besidePlugin,
  ];

  it('are not mentioned when there is none', () => {
    expect(steps()).toEqual([[], [], []]);
  });

  it('take the place of the installed plugin when they have its server id', () => {
    download(CURSOR_PLUGIN_NAME);
    expect(steps()).toEqual(sameId.map((step) => [step]));
  });

  it('run beside whatever is set up when they are the remote plugin', () => {
    download(CURSOR_REMOTE_PLUGIN_NAME);
    expect(steps()).toEqual(ownId.map((step) => [step]));
  });

  it('get a step each when Cursor has both', () => {
    download(CURSOR_REMOTE_PLUGIN_NAME);
    download(CURSOR_PLUGIN_NAME);
    expect(steps()).toEqual(sameId.map((step, mode) => [step, ownId[mode]]));
  });
});
