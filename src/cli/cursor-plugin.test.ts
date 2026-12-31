import { installedServerPackage } from '../server-package.js';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isOwnerOnly, liveFilesContaining } from '../../tests/helpers/file-scan.js';
import { applyCursorSetup } from './cursor.js';
import {
  CURSOR_PLUGIN_NAME,
  CURSOR_REMOTE_PLUGIN_NAME,
  bundledCursorPluginRoot,
  cursorLocalPluginDir,
  cursorMarketplaceDownloads,
  cursorPluginConnectionPath,
  detectCursorFileInstall,
  installCursorPlugin,
  readCursorPluginName,
  removeCursorLocalPlugin,
} from './cursor-plugin.js';

describe('Cursor local plugin install', () => {
  let root: string;
  let home: string;
  let project: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-cursor-plugin-'));
    home = path.join(root, 'home');
    project = path.join(root, 'project');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(project, { recursive: true });
    // removeCursorMemoryServers and cursorMcpConfigPath resolve from os.homedir().
    vi.spyOn(os, 'homedir').mockReturnValue(home);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('resolves the bundled plugin that ships the Cursor manifest', () => {
    const manifest = path.join(bundledCursorPluginRoot(), '.cursor-plugin', 'plugin.json');
    expect(JSON.parse(fs.readFileSync(manifest, 'utf8')).name).toBe(CURSOR_PLUGIN_NAME);
  });

  it('copies the plugin into ~/.cursor/plugins/local/automem as a real directory', () => {
    const result = installCursorPlugin({ homeDir: home, quiet: true });
    const dest = path.join(home, '.cursor', 'plugins', 'local', 'automem');

    expect(result.pluginDir).toBe(dest);
    expect(cursorLocalPluginDir(home)).toBe(dest);
    expect(fs.lstatSync(dest).isDirectory()).toBe(true);
    expect(fs.lstatSync(dest).isSymbolicLink()).toBe(false);
    expect(readCursorPluginName(dest)).toBe('automem');
    expect(fs.existsSync(path.join(dest, 'rules', 'automem.mdc'))).toBe(true);
    expect(fs.existsSync(path.join(dest, 'cursor', 'hooks.json'))).toBe(true);
    const bundledVersion = JSON.parse(
      fs.readFileSync(path.join(bundledCursorPluginRoot(), '.cursor-plugin', 'plugin.json'), 'utf8')
    ).version;
    expect(result.version).toBe(bundledVersion);
    expect(result.replaced).toBe(false);
    // Nothing but the plugin itself lands in the loader's scan directory.
    expect(fs.readdirSync(path.dirname(dest))).toEqual(['automem']);
    // Staging/old dirs are cleaned up from the plugins root as well.
    expect(fs.readdirSync(path.join(home, '.cursor', 'plugins'))).toEqual(['local']);
  });

  it('configures the local plugin with a private connection, without changing the bundled manifest', () => {
    const endpoint = 'https://memory.example';
    const apiKey = 'key-with-$-and-"quotes"';
    const bundled = fs.readFileSync(
      path.join(bundledCursorPluginRoot(), '.cursor-plugin', 'plugin.json'),
      'utf8'
    );
    const result = installCursorPlugin({
      homeDir: home,
      quiet: true,
      connection: { endpoint, apiKey },
    });
    const manifest = JSON.parse(
      fs.readFileSync(path.join(result.pluginDir, '.cursor-plugin', 'plugin.json'), 'utf8')
    );
    const server = manifest.mcpServers.memory;
    expect(server.command).toBe('npx');
    expect(server.args).toEqual(['-y', installedServerPackage]);
    // A saved Remote MCP URL must not flip an explicit Local install to remote.
    expect(server).not.toHaveProperty('url');
    expect(server).not.toHaveProperty('headers');
    // The connection file is the only source here, so no form value may come along.
    expect(Object.keys(server.env).filter((name) => name.includes('FORM'))).toEqual([]);
    expect(server.env).toMatchObject({
      AUTOMEM_CONNECTION_FILE: '${CURSOR_PLUGIN_ROOT}/cursor/connection.json',
      AUTOMEM_CURSOR_REVISION: expect.any(String),
      AUTOMEM_API_KEY: '',
      AUTOMEM_API_TOKEN: '',
    });
    expect(manifest.variables).toBeUndefined();
    expect(JSON.stringify(manifest)).not.toContain(apiKey);
    expect(JSON.stringify(manifest)).not.toContain(endpoint);
    const connection = cursorPluginConnectionPath(home);
    expect(JSON.parse(fs.readFileSync(connection, 'utf8'))).toEqual({ endpoint, apiKey });
    if (process.platform !== 'win32') expect(fs.statSync(connection).mode & 0o777).toBe(0o600);
    expect(
      fs.readFileSync(path.join(bundledCursorPluginRoot(), '.cursor-plugin', 'plugin.json'), 'utf8')
    ).toBe(bundled);
    expect(removeCursorLocalPlugin({ homeDir: home, quiet: true })).toBe(true);
    expect(fs.existsSync(connection)).toBe(false);
  });

  describe('through the MCP bridge', () => {
    const local = { endpoint: 'https://api.example', apiKey: 'fake-rest-key' };
    const oauth = { transport: 'remote', auth: 'oauth', mcpUrl: 'https://b.example/mcp' } as const;
    const header = { ...oauth, auth: 'header', token: 'fake-bridge-token' } as const;
    // Spelled out: delete_memory must not come back through a change of the bundle.
    const FIVE_TOOLS = [
      'recall_memory',
      'store_memory',
      'associate_memories',
      'update_memory',
      'check_database_health',
    ];

    it.each([
      ['oauth', oauth],
      ['header', header],
    ] as const)('stages a remote %s plugin', (_name, connection) => {
      const { pluginDir } = installCursorPlugin({ homeDir: home, connection, quiet: true });
      const file = path.join(pluginDir, '.cursor-plugin', 'plugin.json');
      const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
      expect(manifest.mcpServers).toEqual({
        memory: {
          url: connection.mcpUrl,
          enabledTools: FIVE_TOOLS,
          ...(connection.auth === 'header' ? { headers: { 'X-API-Key': connection.token } } : {}),
        },
      });
      expect(manifest.variables).toBeUndefined();
      expect(fs.existsSync(cursorPluginConnectionPath(home))).toBe(false);
      if (connection.auth === 'header') {
        expect(isOwnerOnly(file)).toBe(true);
        expect(liveFilesContaining(home, connection.token)).toEqual([file]);
      }
    });

    it('leaves no credential of an earlier mode behind', () => {
      for (const connection of [local, header, oauth, local]) {
        installCursorPlugin({ homeDir: home, connection, quiet: true });
        for (const secret of [local.apiKey, header.token]) {
          const files = liveFilesContaining(home, secret);
          expect(files).toHaveLength(JSON.stringify(connection).includes(secret) ? 1 : 0);
        }
      }
    });

    it.each([false, true])('refuses an unusable token before any change (dry run %s)', (dryRun) => {
      const connection = { ...header, token: ' ' };
      expect(() => installCursorPlugin({ homeDir: home, connection, dryRun, quiet: true })).toThrow(
        'AUTOMEM_MCP_TOKEN'
      );
      expect(fs.readdirSync(home)).toEqual([]);
    });
  });

  it('replaces the saved connection and does not inherit an old key for a new endpoint', () => {
    installCursorPlugin({
      homeDir: home,
      quiet: true,
      connection: { endpoint: 'https://old.example', apiKey: 'old-key' },
    });
    const manifestPath = path.join(cursorLocalPluginDir(home), '.cursor-plugin', 'plugin.json');
    const before = JSON.parse(fs.readFileSync(manifestPath, 'utf8')).mcpServers.memory.env
      .AUTOMEM_CURSOR_REVISION;
    installCursorPlugin({
      homeDir: home,
      quiet: true,
      connection: { endpoint: 'https://new.example' },
    });
    const after = JSON.parse(fs.readFileSync(manifestPath, 'utf8')).mcpServers.memory.env
      .AUTOMEM_CURSOR_REVISION;
    expect(after).not.toBe(before);
    expect(JSON.parse(fs.readFileSync(cursorPluginConnectionPath(home), 'utf8'))).toEqual({
      endpoint: 'https://new.example',
      apiKey: '',
    });
  });

  it('keeps the old plugin intact if a staged connection cannot be created', () => {
    installCursorPlugin({
      homeDir: home,
      quiet: true,
      connection: { endpoint: 'https://old.example', apiKey: 'old-key' },
    });
    const source = path.join(root, 'bad-bundle');
    fs.cpSync(bundledCursorPluginRoot(), source, { recursive: true });
    fs.writeFileSync(path.join(source, 'cursor', 'connection.json'), 'foreign file');
    expect(() =>
      installCursorPlugin({
        homeDir: home,
        sourceDir: source,
        quiet: true,
        connection: { endpoint: 'https://new.example', apiKey: 'new-key' },
      })
    ).toThrow();
    expect(JSON.parse(fs.readFileSync(cursorPluginConnectionPath(home), 'utf8'))).toEqual({
      endpoint: 'https://old.example',
      apiKey: 'old-key',
    });
  });

  it('replaces an older copy on re-run, dropping files the bundle no longer ships', () => {
    installCursorPlugin({ homeDir: home, quiet: true });
    const dest = cursorLocalPluginDir(home);
    const stale = path.join(dest, 'stale-from-old-release.txt');
    fs.writeFileSync(stale, 'old');

    const result = installCursorPlugin({ homeDir: home, quiet: true });

    expect(result.replaced).toBe(true);
    expect(fs.existsSync(stale)).toBe(false);
    expect(readCursorPluginName(dest)).toBe('automem');
    expect(fs.readdirSync(path.dirname(dest))).toEqual(['automem']);
    expect(fs.readdirSync(path.join(home, '.cursor', 'plugins'))).toEqual(['local']);
  });

  it('sweeps staging leftovers from an interrupted earlier run', () => {
    const pluginsRoot = path.join(home, '.cursor', 'plugins');
    fs.mkdirSync(path.join(pluginsRoot, '.automem-staging-123-1'), { recursive: true });
    fs.mkdirSync(path.join(pluginsRoot, '.automem-old-123-1'), { recursive: true });

    installCursorPlugin({ homeDir: home, quiet: true });

    expect(fs.readdirSync(pluginsRoot)).toEqual(['local']);
  });

  it('refuses to replace a symlinked destination and leaves the link alone', () => {
    const target = path.join(root, 'dev-checkout');
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, 'keep.txt'), 'mine');
    const dest = cursorLocalPluginDir(home);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.symlinkSync(target, dest, 'dir');

    expect(() => installCursorPlugin({ homeDir: home, quiet: true })).toThrow(/symlink/i);
    expect(fs.lstatSync(dest).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(path.join(target, 'keep.txt'), 'utf8')).toBe('mine');
  });

  it('refuses to replace a directory that is not the AutoMem plugin and keeps its files', () => {
    const dest = cursorLocalPluginDir(home);
    fs.mkdirSync(path.join(dest, '.cursor-plugin'), { recursive: true });
    fs.writeFileSync(
      path.join(dest, '.cursor-plugin', 'plugin.json'),
      JSON.stringify({ name: 'someone-else' })
    );
    fs.writeFileSync(path.join(dest, 'keep.txt'), 'mine');

    expect(() => installCursorPlugin({ homeDir: home, quiet: true })).toThrow(/not the AutoMem/);
    expect(() => installCursorPlugin({ homeDir: home, dryRun: true, quiet: true })).toThrow(
      /not the AutoMem/
    );
    expect(fs.readFileSync(path.join(dest, 'keep.txt'), 'utf8')).toBe('mine');
    expect(readCursorPluginName(dest)).toBe('someone-else');
  });

  it('refuses to replace a directory with no plugin manifest', () => {
    const dest = cursorLocalPluginDir(home);
    fs.mkdirSync(dest, { recursive: true });
    fs.writeFileSync(path.join(dest, 'notes.md'), 'mine');

    expect(() => installCursorPlugin({ homeDir: home, quiet: true })).toThrow(/not the AutoMem/);
    expect(fs.readFileSync(path.join(dest, 'notes.md'), 'utf8')).toBe('mine');
  });

  it('writes nothing in dry-run mode, not even the plugins folder', () => {
    const result = installCursorPlugin({ homeDir: home, dryRun: true, quiet: true });
    expect(result.dryRun).toBe(true);
    expect(fs.existsSync(path.join(home, '.cursor'))).toBe(false);
  });

  it('removes only our own plugin directory, and nothing in dry-run mode', () => {
    expect(removeCursorLocalPlugin({ homeDir: home, quiet: true })).toBe(false);
    installCursorPlugin({ homeDir: home, quiet: true });
    const dest = cursorLocalPluginDir(home);

    expect(removeCursorLocalPlugin({ homeDir: home, dryRun: true, quiet: true })).toBe(true);
    expect(fs.existsSync(dest)).toBe(true);
    expect(removeCursorLocalPlugin({ homeDir: home, quiet: true })).toBe(true);
    expect(fs.existsSync(dest)).toBe(false);

    fs.mkdirSync(path.join(dest, '.cursor-plugin'), { recursive: true });
    fs.writeFileSync(
      path.join(dest, '.cursor-plugin', 'plugin.json'),
      JSON.stringify({ name: 'someone-else' })
    );
    expect(removeCursorLocalPlugin({ homeDir: home, quiet: true })).toBe(false);
    expect(fs.existsSync(dest)).toBe(true);
  });

  it('removes what an interrupted install left, also when no plugin is there', () => {
    const plugins = path.join(home, '.cursor', 'plugins');
    for (const name of ['.automem-staging-1-2', '.automem-old-1-2', 'mine']) {
      fs.mkdirSync(path.join(plugins, name, 'cursor'), { recursive: true });
      fs.writeFileSync(path.join(plugins, name, 'cursor', 'connection.json'), 'fake-key');
    }
    removeCursorLocalPlugin({ homeDir: home, dryRun: true, quiet: true });
    expect(fs.readdirSync(plugins)).toHaveLength(3);
    removeCursorLocalPlugin({ homeDir: home, quiet: true });
    expect(fs.readdirSync(plugins)).toEqual(['mine']);
  });

  it('reads no plugin name from a symlink, a missing manifest, or invalid JSON', () => {
    const dir = path.join(root, 'candidate');
    expect(readCursorPluginName(dir)).toBeUndefined();
    fs.mkdirSync(path.join(dir, '.cursor-plugin'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.cursor-plugin', 'plugin.json'), '{not json');
    expect(readCursorPluginName(dir)).toBeUndefined();
    fs.writeFileSync(
      path.join(dir, '.cursor-plugin', 'plugin.json'),
      JSON.stringify({ name: 'automem' })
    );
    expect(readCursorPluginName(dir)).toBe('automem');
    const link = path.join(root, 'link');
    fs.symlinkSync(dir, link, 'dir');
    expect(readCursorPluginName(link)).toBeUndefined();
  });

  it('tells which AutoMem plugins Cursor downloaded from a marketplace', () => {
    const cached = (plugin: string) =>
      path.join(home, '.cursor', 'plugins', 'cache', 'marketplace-1', plugin, 'a'.repeat(40));
    const manifest = (plugin: string) => path.join(cached(plugin), '.cursor-plugin', 'plugin.json');
    const packaged = (plugin: string) => path.join(bundledCursorPluginRoot(), '..', plugin);
    const [local, remote] = [CURSOR_PLUGIN_NAME, CURSOR_REMOTE_PLUGIN_NAME];
    expect(cursorMarketplaceDownloads(home)).toEqual([]);

    // As Cursor leaves the bridge plugin of its catalog, whose folder is not `automem`.
    fs.cpSync(packaged(remote), cached(remote), { recursive: true });
    expect(cursorMarketplaceDownloads(home)).toEqual([remote]);
    fs.cpSync(packaged(local), cached(local), { recursive: true });
    expect(cursorMarketplaceDownloads(home)).toEqual([local, remote]);

    // A folder of that name that holds another plugin, or none, is not counted.
    fs.writeFileSync(manifest(remote), JSON.stringify({ name: 'mine' }));
    expect(cursorMarketplaceDownloads(home)).toEqual([local]);
    fs.rmSync(manifest(local));
    expect(cursorMarketplaceDownloads(home)).toEqual([]);
  });
});

describe('Cursor double-registration detection', () => {
  let root: string;
  let home: string;
  let project: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-cursor-detect-'));
    home = path.join(root, 'home');
    project = path.join(root, 'project');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(project, { recursive: true });
    vi.spyOn(os, 'homedir').mockReturnValue(home);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('finds nothing on a clean machine', () => {
    expect(detectCursorFileInstall({ homeDir: home, projectDir: project })).toEqual({
      paths: [],
      projectRegistrations: [],
      unreadable: [],
      own: true,
      bridge: false,
      changed: [],
    });
  });

  it('detects a file install: the global mcp.json entry and the project rule', async () => {
    await applyCursorSetup({ projectDir: project, quiet: true, skipPrompts: true });

    const found = detectCursorFileInstall({ homeDir: home, projectDir: project });

    expect(found.paths).toEqual([
      path.join(home, '.cursor', 'mcp.json'),
      path.join(project, '.cursor', 'rules', 'automem.mdc'),
    ]);
    expect(found.unreadable).toEqual([]);
  });

  it('detects a remote entry only when the installer recorded it', async () => {
    const connection = {
      transport: 'remote',
      auth: 'oauth',
      mcpUrl: 'https://b.example/mcp',
    } as const;
    await applyCursorSetup({ projectDir: project, quiet: true, connection });
    const mcpPath = path.join(home, '.cursor', 'mcp.json');
    const paths = () => detectCursorFileInstall({ homeDir: home, projectDir: project }).paths;
    expect(paths()).toContain(mcpPath);
    fs.rmSync(path.join(home, '.cursor', 'automem'), { recursive: true });
    expect(paths()).not.toContain(mcpPath);
  });

  it('tells its own entries from one that the user wrote or changed', async () => {
    const detect = (mcpUrl?: string) => {
      const { own, bridge } = detectCursorFileInstall({
        homeDir: home,
        projectDir: project,
        mcpUrl,
      });
      return { own, bridge };
    };
    const mcpPath = path.join(home, '.cursor', 'mcp.json');
    const add = (servers: object) => {
      const doc = JSON.parse(fs.readFileSync(mcpPath, 'utf8'));
      fs.writeFileSync(mcpPath, JSON.stringify({ mcpServers: { ...doc.mcpServers, ...servers } }));
    };
    const mcpUrl = 'https://b.example/mcp';
    await applyCursorSetup({ projectDir: project, quiet: true, skipPrompts: true });
    expect(detect()).toEqual({ own: true, bridge: false });
    add({ notes: { url: mcpUrl } });
    expect(detect(mcpUrl)).toEqual({ own: false, bridge: false });
    add({ notes: { url: 'https://other.example/mcp' } });
    expect(detect(mcpUrl)).toEqual({ own: true, bridge: false });
    add({ mine: { command: 'npx', args: ['@verygoodplugins/mcp-automem'], disabled: true } });
    expect(detect()).toEqual({ own: false, bridge: false });

    fs.rmSync(mcpPath);
    const connection = { transport: 'remote', auth: 'oauth', mcpUrl } as const;
    await applyCursorSetup({ projectDir: project, quiet: true, connection });
    expect(detect()).toEqual({ own: true, bridge: true });
  });

  it('ignores foreign MCP servers and a rule file without the AutoMem marker', () => {
    fs.mkdirSync(path.join(home, '.cursor'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.cursor', 'mcp.json'),
      JSON.stringify({ mcpServers: { other: { command: 'npx', args: ['-y', 'other-mcp'] } } })
    );
    fs.mkdirSync(path.join(project, '.cursor', 'rules'), { recursive: true });
    fs.writeFileSync(path.join(project, '.cursor', 'rules', 'automem.mdc'), '# my own rule\n');

    expect(detectCursorFileInstall({ homeDir: home, projectDir: project }).paths).toEqual([]);
  });

  it('reports a project-level AutoMem MCP registration separately from the file install', () => {
    const projectMcp = path.join(project, '.cursor', 'mcp.json');
    fs.mkdirSync(path.dirname(projectMcp), { recursive: true });
    fs.writeFileSync(
      projectMcp,
      JSON.stringify({
        mcpServers: { mine: { command: 'npx', args: ['-y', '@verygoodplugins/mcp-automem'] } },
      })
    );

    const found = detectCursorFileInstall({ homeDir: home, projectDir: project });

    expect(found.paths).toEqual([]);
    expect(found.projectRegistrations).toEqual([projectMcp]);
  });

  it('does not take the global file for that of a project when the home folder is a link', () => {
    const link = `${home}-link`;
    fs.symlinkSync(home, link, 'dir');
    try {
      const mcpPath = path.join(link, '.cursor', 'mcp.json');
      fs.mkdirSync(path.dirname(mcpPath), { recursive: true });
      const memory = { command: 'npx', args: ['-y', '@verygoodplugins/mcp-automem'] };
      fs.writeFileSync(mcpPath, JSON.stringify({ mcpServers: { memory } }));
      const found = detectCursorFileInstall({ homeDir: link, projectDir: home });
      expect(found.paths).toEqual([mcpPath]);
      expect(found.projectRegistrations).toEqual([]);
    } finally {
      fs.unlinkSync(link);
    }
  });

  it('reports a hand-written entry for the bridge in use, as one to remove by hand', () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-cursor-bridge-'));
    const projectDir = path.join(homeDir, 'project');
    const files = [homeDir, projectDir].map((dir) => path.join(dir, '.cursor', 'mcp.json'));
    for (const file of files) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const mcpServers = { notes: { url: 'https://b.example/mcp/' } };
      fs.writeFileSync(file, JSON.stringify({ mcpServers }));
    }
    const detect = (mcpUrl?: string) => detectCursorFileInstall({ homeDir, projectDir, mcpUrl });
    expect(detect('https://b.example/mcp')).toMatchObject({
      paths: [],
      projectRegistrations: files,
    });
    expect(detect('https://other.example/mcp').projectRegistrations).toEqual([]);
    expect(detect().projectRegistrations).toEqual([]);
    fs.rmSync(homeDir, { recursive: true, force: true });
  });

  it('reports an unparseable project mcp.json as unreadable', () => {
    const projectMcp = path.join(project, '.cursor', 'mcp.json');
    fs.mkdirSync(path.dirname(projectMcp), { recursive: true });
    fs.writeFileSync(projectMcp, '{broken');

    expect(detectCursorFileInstall({ homeDir: home, projectDir: project }).unreadable).toEqual([
      projectMcp,
    ]);
  });

  it('reports an unparseable mcp.json as unreadable instead of throwing', () => {
    fs.mkdirSync(path.join(home, '.cursor'), { recursive: true });
    fs.writeFileSync(path.join(home, '.cursor', 'mcp.json'), '{broken');

    const found = detectCursorFileInstall({ homeDir: home, projectDir: project });

    expect(found.paths).toEqual([]);
    expect(found.unreadable).toEqual([path.join(home, '.cursor', 'mcp.json')]);
  });
});
