import { installedServerPackage } from '../server-package.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { parse as parseToml } from 'smol-toml';
import { applyCodexSetup, CODEX_RULES_END, CODEX_RULES_START } from './codex.js';
import { removeCodexMemory, resolveCodexPaths } from './codex-config.js';
import { snapshot } from '../../tests/helpers/file-scan.js';
import type { PluginCommandRunner } from './connection.js';

describe('codex setup', () => {
  let tmpDir: string;
  let rulesPath: string;
  let codexHome: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-setup-'));
    rulesPath = path.join(tmpDir, 'AGENTS.md');
    codexHome = path.join(tmpDir, 'codex');
    vi.stubEnv('CODEX_HOME', codexHome);
    vi.stubEnv('AUTOMEM_API_URL', '');
    vi.stubEnv('AUTOMEM_ENDPOINT', '');
    vi.stubEnv('AUTOMEM_API_KEY', '');
    vi.stubEnv('AUTOMEM_API_TOKEN', '');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('registers Codex with a private connection file and preserves other config', async () => {
    fs.mkdirSync(codexHome, { recursive: true });
    const configPath = path.join(codexHome, 'config.toml');
    const original =
      '# Keep this comment\nmodel = "example"\n\n[mcp_servers.other]\ncommand = "other"\n';
    fs.writeFileSync(configPath, original);
    await applyCodexSetup({
      rulesPath,
      endpoint: 'https://memory.example',
      apiKey: 'codex-test-secret',
      quiet: true,
    });
    const content = fs.readFileSync(configPath, 'utf8');
    const config = parseToml(content) as {
      mcp_servers: { other: { command: string }; memory: unknown };
    };
    const connectionPath = path.join(codexHome, 'automem', 'connection.json');
    expect(content).toContain(original.trim());
    expect(content).not.toContain('codex-test-secret');
    expect(config.mcp_servers.other.command).toBe('other');
    expect(config.mcp_servers.memory).toMatchObject({
      command: 'npx',
      args: ['-y', installedServerPackage],
      cwd: path.dirname(connectionPath),
      env: { AUTOMEM_CONNECTION_FILE: connectionPath, AUTOMEM_API_KEY: '', AUTOMEM_API_TOKEN: '' },
    });
    expect(JSON.parse(fs.readFileSync(connectionPath, 'utf8'))).toMatchObject({
      endpoint: 'https://memory.example',
      apiKey: 'codex-test-secret',
    });
    if (process.platform !== 'win32') expect(fs.statSync(connectionPath).mode & 0o777).toBe(0o600);
    const first = fs.readFileSync(configPath, 'utf8');
    await applyCodexSetup({ rulesPath, endpoint: 'https://memory.example', quiet: true });
    expect(fs.readFileSync(configPath, 'utf8')).toBe(first);
    expect(JSON.parse(fs.readFileSync(connectionPath, 'utf8')).apiKey).toBe('codex-test-secret');
  });

  it('does not carry a stored key to a different endpoint', async () => {
    await applyCodexSetup({
      rulesPath,
      endpoint: 'https://old.example',
      apiKey: 'old-key',
      quiet: true,
    });
    await applyCodexSetup({ rulesPath, endpoint: 'https://new.example', quiet: true });
    const connection = JSON.parse(
      fs.readFileSync(path.join(codexHome, 'automem', 'connection.json'), 'utf8')
    );
    expect(connection.endpoint).toBe('https://new.example');
    expect(connection.apiKey).toBe('');
  });

  it('keeps quoted paths and unusual API keys out of the Codex TOML', async () => {
    const customHome = path.join(tmpDir, 'Codex "quoted" home');
    vi.stubEnv('CODEX_HOME', customHome);
    const key = 'test-"quoted"-${literal}';
    await applyCodexSetup({
      rulesPath,
      endpoint: 'https://memory.example',
      apiKey: key,
      quiet: true,
    });
    const content = fs.readFileSync(path.join(customHome, 'config.toml'), 'utf8');
    const config = parseToml(content) as {
      mcp_servers: { memory: { env: { AUTOMEM_CONNECTION_FILE: string } } };
    };
    expect(config.mcp_servers.memory.env.AUTOMEM_CONNECTION_FILE).toBe(
      path.join(customHome, 'automem', 'connection.json')
    );
    expect(content).not.toContain(key);
    expect(
      JSON.parse(fs.readFileSync(config.mcp_servers.memory.env.AUTOMEM_CONNECTION_FILE, 'utf8'))
        .apiKey
    ).toBe(key);
  });

  it('does not pass a shell key bound to a different endpoint', async () => {
    vi.stubEnv('AUTOMEM_API_URL', 'https://old.example');
    vi.stubEnv('AUTOMEM_API_KEY', 'unrelated-shell-secret');
    await applyCodexSetup({ rulesPath, endpoint: 'https://new.example', quiet: true });
    const connection = JSON.parse(
      fs.readFileSync(path.join(codexHome, 'automem', 'connection.json'), 'utf8')
    );
    expect(connection).toMatchObject({ endpoint: 'https://new.example', apiKey: '' });
  });

  it('recreates a deleted connection file with newly supplied details', async () => {
    await applyCodexSetup({
      rulesPath,
      endpoint: 'https://old.example',
      apiKey: 'old-key',
      quiet: true,
    });
    const file = path.join(codexHome, 'automem', 'connection.json');
    fs.unlinkSync(file);
    await applyCodexSetup({
      rulesPath,
      endpoint: 'https://new.example',
      apiKey: 'new-key',
      quiet: true,
    });
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({
      endpoint: 'https://new.example',
      apiKey: 'new-key',
    });
  });

  it('migrates an existing AutoMem entry and protects its backup', async () => {
    fs.mkdirSync(codexHome, { recursive: true });
    const configPath = path.join(codexHome, 'config.toml');
    fs.writeFileSync(
      configPath,
      '[mcp_servers.memory]\ncommand = "npx"\nargs = ["-y", "@verygoodplugins/mcp-automem"]\n[mcp_servers.memory.env]\nAUTOMEM_API_URL = "https://memory.example"\nAUTOMEM_API_KEY = "old-secret"\n',
      { mode: 0o644 }
    );
    await applyCodexSetup({ rulesPath, endpoint: 'https://memory.example', quiet: true });
    expect(fs.readFileSync(configPath, 'utf8')).not.toContain('old-secret');
    expect(
      JSON.parse(fs.readFileSync(path.join(codexHome, 'automem', 'connection.json'), 'utf8')).apiKey
    ).toBe('old-secret');
    const backup = `${configPath}.bak`;
    expect(fs.readFileSync(backup, 'utf8')).toContain('old-secret');
    if (process.platform !== 'win32') expect(fs.statSync(backup).mode & 0o777).toBe(0o600);
  });

  it('refuses a foreign memory server without writing rules or credentials', async () => {
    fs.mkdirSync(codexHome, { recursive: true });
    const configPath = path.join(codexHome, 'config.toml');
    const original = '[mcp_servers.memory]\ncommand = "other-memory"\n';
    fs.writeFileSync(configPath, original);
    await expect(
      applyCodexSetup({
        rulesPath,
        endpoint: 'https://memory.example',
        apiKey: 'new-secret',
        quiet: true,
      })
    ).rejects.toThrow(/not AutoMem/);
    expect(fs.readFileSync(configPath, 'utf8')).toBe(original);
    expect(fs.existsSync(rulesPath)).toBe(false);
    expect(fs.existsSync(path.join(codexHome, 'automem', 'connection.json'))).toBe(false);
  });

  it('refuses to follow a connection-file symlink', async () => {
    if (process.platform === 'win32') return;
    const dir = path.join(codexHome, 'automem');
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(tmpDir, 'user-file');
    fs.writeFileSync(target, 'untouched');
    fs.symlinkSync(target, path.join(dir, 'connection.json'));
    await expect(
      applyCodexSetup({
        rulesPath,
        endpoint: 'https://memory.example',
        apiKey: 'new-secret',
        quiet: true,
      })
    ).rejects.toThrow(/symlink/i);
    expect(fs.readFileSync(target, 'utf8')).toBe('untouched');
  });

  it('refuses to overwrite an unowned connection file', async () => {
    const dir = path.join(codexHome, 'automem');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'connection.json');
    fs.writeFileSync(file, '{"owner":"someone-else"}');
    await expect(applyCodexSetup({ rulesPath, quiet: true })).rejects.toThrow(
      /not an AutoMem-managed/
    );
    expect(fs.readFileSync(file, 'utf8')).toBe('{"owner":"someone-else"}');
    expect(fs.existsSync(path.join(codexHome, 'config.toml'))).toBe(false);
  });

  it('refuses a TOML layout it cannot update without reformatting unrelated settings', async () => {
    fs.mkdirSync(codexHome, { recursive: true });
    const configPath = path.join(codexHome, 'config.toml');
    const original =
      '# preserve this\nmcp_servers = { memory = { command = "npx", args = ["@verygoodplugins/mcp-automem"] } }\n';
    fs.writeFileSync(configPath, original);
    await expect(applyCodexSetup({ rulesPath, quiet: true })).rejects.toThrow(
      /without changing unrelated formatting/
    );
    expect(fs.readFileSync(configPath, 'utf8')).toBe(original);
    expect(fs.existsSync(rulesPath)).toBe(false);
    expect(fs.existsSync(path.join(codexHome, 'automem', 'connection.json'))).toBe(false);
  });

  it('writes a marked rules block into a new AGENTS.md', async () => {
    await applyCodexSetup({ rulesPath, projectName: 'demo', quiet: true });

    const content = fs.readFileSync(rulesPath, 'utf8');
    expect(content).toContain(CODEX_RULES_START);
    expect(content).toContain(CODEX_RULES_END);
    expect(content).toContain('demo');
  });

  it('appends below existing content instead of replacing the file', async () => {
    fs.writeFileSync(rulesPath, '# My project notes\n\nKeep this.\n');

    await applyCodexSetup({ rulesPath, projectName: 'demo', quiet: true });

    const content = fs.readFileSync(rulesPath, 'utf8');
    expect(content).toContain('# My project notes');
    expect(content).toContain('Keep this.');
    expect(content.indexOf(CODEX_RULES_START)).toBeGreaterThan(content.indexOf('Keep this.'));
  });

  // The pre-extraction shape appended a bare `\n` on every merge, so each re-run grew
  // the file by one newline and no two installs produced the same bytes.
  it('re-running is byte-stable', async () => {
    await applyCodexSetup({ rulesPath, projectName: 'demo', quiet: true });
    const first = fs.readFileSync(rulesPath, 'utf8');

    await applyCodexSetup({ rulesPath, projectName: 'demo', quiet: true });
    const second = fs.readFileSync(rulesPath, 'utf8');

    expect(second).toBe(first);
    expect(second.endsWith(`${CODEX_RULES_END}\n`)).toBe(true);
  });

  it('refreshes old storage guidance without removing surrounding instructions', async () => {
    fs.writeFileSync(
      rulesPath,
      `Before\n${CODEX_RULES_START}\nstore -> verify -> associate\n${CODEX_RULES_END}\nAfter\n`
    );
    await applyCodexSetup({ rulesPath, projectName: 'demo', quiet: true });
    const updated = fs.readFileSync(rulesPath, 'utf8');
    expect(updated).toContain('Link decisions to the services, owners and dependencies');
    expect(updated).not.toContain('store -> verify -> associate');
    expect(updated).toMatch(/^Before\n[\s\S]*\nAfter\n$/);
  });

  it('re-running keeps content below the block in place, byte for byte', async () => {
    await applyCodexSetup({ rulesPath, projectName: 'demo', quiet: true });
    fs.writeFileSync(rulesPath, `${fs.readFileSync(rulesPath, 'utf8')}\n# Trailing notes\n`);
    const before = fs.readFileSync(rulesPath, 'utf8');

    await applyCodexSetup({ rulesPath, projectName: 'demo', quiet: true });

    expect(fs.readFileSync(rulesPath, 'utf8')).toBe(before);
  });

  // Both markers are present, so an indexOf check treats this as well-formed and
  // replaces from the first start through the end — deleting the second marker and the
  // user's notes between them.
  it('refuses when the rules file has two start markers and one end', async () => {
    const handWritten = [
      '# My notes',
      CODEX_RULES_START,
      'stale half-block',
      CODEX_RULES_START,
      'notes the user wrote between the markers',
      CODEX_RULES_END,
      '',
    ].join('\n');
    fs.writeFileSync(rulesPath, handWritten);

    await expect(applyCodexSetup({ rulesPath, projectName: 'demo', quiet: true })).rejects.toThrow(
      /found 2 start markers and 1 end marker/
    );

    expect(fs.readFileSync(rulesPath, 'utf8')).toBe(handWritten);
  });

  // Appending past a half-written block leaves one start and two ends, so the *next*
  // run replaces everything between the original start and the appended end.
  it('refuses a one-sided start marker instead of appending', async () => {
    const handWritten = ['# My notes', CODEX_RULES_START, 'half a block, no end', ''].join('\n');
    fs.writeFileSync(rulesPath, handWritten);

    await expect(applyCodexSetup({ rulesPath, projectName: 'demo', quiet: true })).rejects.toThrow(
      /without a matching/
    );

    expect(fs.readFileSync(rulesPath, 'utf8')).toBe(handWritten);
  });

  it('refuses a stray end marker too', async () => {
    const handWritten = ['# My notes', CODEX_RULES_END, ''].join('\n');
    fs.writeFileSync(rulesPath, handWritten);

    await expect(applyCodexSetup({ rulesPath, projectName: 'demo', quiet: true })).rejects.toThrow(
      /without a matching/
    );

    expect(fs.readFileSync(rulesPath, 'utf8')).toBe(handWritten);
  });

  it('refuses when the end marker precedes the start marker', async () => {
    const handWritten = ['# My notes', CODEX_RULES_END, 'user content', CODEX_RULES_START, ''].join(
      '\n'
    );
    fs.writeFileSync(rulesPath, handWritten);

    await expect(applyCodexSetup({ rulesPath, projectName: 'demo', quiet: true })).rejects.toThrow(
      /precedes/
    );

    expect(fs.readFileSync(rulesPath, 'utf8')).toBe(handWritten);
  });

  it('dry-run writes nothing', async () => {
    await applyCodexSetup({ rulesPath, projectName: 'demo', dryRun: true, quiet: true });
    expect(fs.existsSync(rulesPath)).toBe(false);
    expect(fs.existsSync(codexHome)).toBe(false);
  });

  it('dry-run still refuses a malformed rules file', async () => {
    const handWritten = [CODEX_RULES_START, 'a', CODEX_RULES_START, 'b', CODEX_RULES_END, ''].join(
      '\n'
    );
    fs.writeFileSync(rulesPath, handWritten);

    await expect(
      applyCodexSetup({ rulesPath, projectName: 'demo', dryRun: true, quiet: true })
    ).rejects.toThrow(/found 2 start markers and 1 end marker/);
  });
});

describe('codex setup through the MCP bridge', () => {
  const header = {
    transport: 'remote',
    auth: 'header',
    mcpUrl: 'https://b.example/mcp',
    token: "fake-bridge-token-with-'quote'",
  } as const;
  const supported = { code: 0, stdout: '  http_headers_helper: <redacted>\n', stderr: '' };
  let root: string;
  let home: string;
  let configPath: string;
  let headersPath: string;

  const read = (file: string) => fs.readFileSync(file, 'utf8');
  const memory = () =>
    (parseToml(read(configPath)) as { mcp_servers: { memory: Record<string, unknown> } })
      .mcp_servers.memory;
  const setup = (
    connection: Parameters<typeof applyCodexSetup>[0]['connection'],
    runCommand: PluginCommandRunner = () => supported
  ) =>
    applyCodexSetup({
      targetDir: home,
      rulesPath: path.join(root, 'AGENTS.md'),
      quiet: true,
      connection,
      runCommand,
    });

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-remote-'));
    home = path.join(root, "it's a codex home");
    configPath = path.join(home, 'config.toml');
    headersPath = path.join(home, 'automem', 'mcp-headers.json');
    for (const name of Object.keys(process.env)) {
      if (name.startsWith('AUTOMEM_')) vi.stubEnv(name, '');
    }
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it.skipIf(process.platform === 'win32')(
    'header mode keeps the token out of config.toml and the helper prints only headers',
    async () => {
      let asked = '';
      const runCommand = vi.fn<PluginCommandRunner>((_command, _args, options) => {
        asked = String(options?.env?.CODEX_HOME);
        expect(read(path.join(asked, 'config.toml'))).toContain('http_headers_helper');
        // Asked before anything of the user's is written.
        expect(fs.existsSync(configPath)).toBe(false);
        return supported;
      });
      expect(await setup(header, runCommand)).toEqual({ stepsToDo: [] });
      expect(runCommand.mock.calls).toEqual([
        ['codex', ['mcp', 'get', 'memory'], expect.anything()],
      ]);
      expect(asked).not.toBe(home);
      expect(fs.existsSync(asked)).toBe(false);
      expect(read(configPath)).not.toContain(header.token);
      const { http_headers_helper: helper, ...rest } = memory();
      expect(rest).toEqual({ url: header.mcpUrl, enabled: true });
      const printed = execFileSync('sh', ['-c', String(helper)], { encoding: 'utf8' });
      expect(JSON.parse(printed)).toEqual({ 'X-API-Key': header.token });
      expect(fs.statSync(headersPath).mode & 0o777).toBe(0o600);
    }
  );

  it.each([
    { code: 0, stdout: 'memory\n  url: x', stderr: '' },
    // What a Codex that knows the field prints when it did not take ours.
    {
      code: 0,
      stdout: '  http_headers_helper: -\n  http_headers_helper_env_vars: X\n',
      stderr: '',
    },
    { code: 1, stdout: '', stderr: '' },
  ])('falls back honestly when Codex answers %j', async (answer) => {
    const result = await setup(header, () => answer);
    expect(result.stepsToDo).toEqual([expect.stringContaining('AUTOMEM_MCP_TOKEN')]);
    expect(JSON.stringify(result)).not.toContain(header.token);
    expect(memory()).toEqual({
      url: header.mcpUrl,
      enabled: true,
      bearer_token_env_var: 'AUTOMEM_MCP_TOKEN',
    });
    expect(fs.readdirSync(path.dirname(headersPath))).toEqual(['mcp-entry.json']);
    // The same run again changes nothing and adds no backup.
    const before = snapshot(root);
    await setup(header, () => answer);
    expect(snapshot(root)).toEqual(before);
    // Still ours, so a later run can switch it.
    await setup({ transport: 'remote', auth: 'oauth', mcpUrl: header.mcpUrl });
    expect(memory()).toEqual({ url: header.mcpUrl, enabled: true });
  });

  it('OAuth reads no REST setting and asks Codex nothing', async () => {
    vi.stubEnv('AUTOMEM_API_URL', 'not a url');
    vi.stubEnv('AUTOMEM_API_KEY', 'fake-rest-key');
    const runCommand = vi.fn<PluginCommandRunner>(() => supported);
    const oauth = { transport: 'remote', auth: 'oauth', mcpUrl: 'https://b.example' } as const;
    expect(await setup(oauth, runCommand)).toEqual({ stepsToDo: [] });
    expect(runCommand).not.toHaveBeenCalled();
    expect(memory()).toEqual({ url: 'https://b.example/mcp', enabled: true });
  });

  it('keeps a connection file that another server still uses', async () => {
    await setup({ transport: 'stdio', apiUrl: 'https://api.example', apiKey: 'fake-rest-key' });
    const connectionPath = path.join(home, 'automem', 'connection.json');
    fs.appendFileSync(
      configPath,
      `\n[mcp_servers.work]\ncommand = "npx"\nenv = { AUTOMEM_CONNECTION_FILE = ${JSON.stringify(connectionPath)} }\n`
    );
    removeCodexMemory({ paths: resolveCodexPaths({ dir: home }), quiet: true });
    expect(read(configPath)).not.toContain('mcp_servers.memory');
    expect(fs.existsSync(connectionPath)).toBe(true);
  });

  it('refuses to write the rules over the header file', async () => {
    await expect(
      applyCodexSetup({ targetDir: home, rulesPath: headersPath, quiet: true, connection: header })
    ).rejects.toThrow('Refusing to write Codex rules');
    expect(fs.existsSync(home)).toBe(false);
  });
});
