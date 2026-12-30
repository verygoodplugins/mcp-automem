import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { snapshot } from '../../tests/helpers/file-scan.js';
import {
  CLAUDE_CODE_PLUGIN_MCP_PERMISSIONS,
  CLAUDE_CODE_REMOTE_PLUGIN_MCP_PERMISSIONS,
  removeManagedHookEntries,
} from './claude-code.js';
import { applyCursorSetup } from './cursor.js';
import { applyCodexSetup } from './codex.js';
import { applyHermesSetup } from './hermes.js';
import { cursorLocalPluginDir, installCursorPlugin } from './cursor-plugin.js';
import { parseUninstallArgs, runUninstall } from './uninstall.js';

describe('uninstall --clean-all preserves foreign Claude Desktop mcpServers', () => {
  // Guards the highest-blast-radius path: --clean-all edits the user's shared
  // claude_desktop_config.json. The code deletes only the `memory`/`automem`
  // keys (never an overwrite), but nothing asserted that a *foreign* server
  // survives. This locks that — a regression to a blanket overwrite fails here.
  let home: string;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-uninstall-claude-desktop-'));
    vi.stubEnv('CODEX_HOME', path.join(home, '.codex'));
    vi.spyOn(os, 'homedir').mockReturnValue(home);
    vi.spyOn(os, 'platform').mockReturnValue('darwin');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  });

  function seedConfig(extra: Record<string, unknown> = {}): string {
    const cfgDir = path.join(home, 'Library', 'Application Support', 'Claude');
    fs.mkdirSync(cfgDir, { recursive: true });
    const cfgPath = path.join(cfgDir, 'claude_desktop_config.json');
    fs.writeFileSync(
      cfgPath,
      JSON.stringify(
        {
          mcpServers: {
            memory: { command: 'npx', args: ['-y', '@verygoodplugins/mcp-automem'] },
            automem: { command: 'npx', args: ['-y', '@verygoodplugins/mcp-automem@latest'] },
            filesystem: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem'] },
          },
          globalShortcut: 'Cmd+Shift+Space',
          ...extra,
        },
        null,
        2
      )
    );
    return cfgPath;
  }

  it('removes only memory/automem, keeps a foreign server + unrelated keys, and backs up', async () => {
    const cfgPath = seedConfig();

    // projectDir:home isolates the platform uninstall (codex strips a cwd-relative
    // AGENTS.md) to the temp dir so the test never touches the real working tree.
    await runUninstall({
      platform: 'codex',
      projectDir: home,
      cleanAll: true,
      yes: true,
      dryRun: false,
      quiet: true,
    });

    const after = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    expect(after.mcpServers).not.toHaveProperty('memory');
    expect(after.mcpServers).not.toHaveProperty('automem');
    expect(after.mcpServers).toHaveProperty('filesystem');
    expect(after.globalShortcut).toBe('Cmd+Shift+Space');

    const cfgDir = path.dirname(cfgPath);
    const backups = fs
      .readdirSync(cfgDir)
      .filter((f) => f.startsWith('claude_desktop_config.json.backup.'));
    expect(backups).toHaveLength(1);
  });

  it('preserves foreign conventional names while removing verified custom entries with secure backup', async () => {
    const foreign = {
      memory: { command: 'foreign-memory', args: ['--read-only'] },
      automem: { command: 'foreign-automem' },
    };
    const owned = {
      command: 'npx',
      args: ['-y', '@verygoodplugins/mcp-automem'],
      env: { AUTOMEM_API_KEY: 'fake-backup-key' },
    };
    const cfgPath = seedConfig({ mcpServers: { ...foreign, customMemory: owned } });
    const original = fs.readFileSync(cfgPath, 'utf8');
    fs.chmodSync(cfgPath, 0o644);

    await runUninstall({
      platform: 'codex',
      projectDir: home,
      cleanAll: true,
      yes: true,
      quiet: true,
    });

    const after = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    expect(after.mcpServers).toEqual(foreign);
    expect(after.globalShortcut).toBe('Cmd+Shift+Space');
    const backups = fs
      .readdirSync(path.dirname(cfgPath))
      .filter((name) => name.includes('.backup.'));
    expect(backups).toHaveLength(1);
    const backupPath = path.join(path.dirname(cfgPath), backups[0]);
    expect(fs.readFileSync(backupPath, 'utf8')).toBe(original);
    expect(fs.statSync(backupPath).mode & 0o777).toBe(0o600);
    expect(fs.statSync(cfgPath).mode & 0o777).toBe(0o600);
  });

  it('dry-run leaves the config byte-for-byte unchanged', async () => {
    const cfgPath = seedConfig();
    const before = fs.readFileSync(cfgPath, 'utf8');

    await runUninstall({
      platform: 'codex',
      projectDir: home,
      cleanAll: true,
      yes: true,
      dryRun: true,
      quiet: true,
    });

    expect(fs.readFileSync(cfgPath, 'utf8')).toBe(before);
    const backups = fs.readdirSync(path.dirname(cfgPath)).filter((f) => f.includes('.backup.'));
    expect(backups).toHaveLength(0);
  });
});

describe('uninstall hermes', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-uninstall-hermes-'));
    fs.mkdirSync(path.join(tmpDir, 'plugins', 'automem'), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function writePreReleaseHermesState(): void {
    fs.writeFileSync(
      path.join(tmpDir, 'config.yaml'),
      [
        'model:',
        '  provider: anthropic',
        'memory:',
        '  provider: automem',
        'mcp_servers:',
        '  memory:',
        '    command: npx',
        '    args:',
        '      - -y',
        '      - "@verygoodplugins/mcp-automem"',
        '  automem:',
        '    command: npx',
        '    args:',
        '      - -y',
        '      - "@verygoodplugins/mcp-automem"',
        '  other:',
        '    command: bash',
        '',
      ].join('\n')
    );
    fs.writeFileSync(
      path.join(tmpDir, '.env'),
      [
        'AUTOMEM_API_URL=https://automem.example.test',
        'AUTOMEM_ENDPOINT=https://legacy.example.test',
        'AUTOMEM_API_KEY=sk-test',
        'AUTOMEM_API_TOKEN=token-test',
        'AUTOMEM_HERMES_PROVIDER_TOOLS=true',
        'KEEP_ME=1',
        '',
      ].join('\n')
    );
    fs.writeFileSync(
      path.join(tmpDir, 'AGENTS.md'),
      [
        '# Hermes',
        '',
        '<!-- BEGIN AUTOMEM HERMES RULES -->',
        'AutoMem managed rules',
        '<!-- END AUTOMEM HERMES RULES -->',
        '',
        'keep this',
        '',
      ].join('\n')
    );
    fs.writeFileSync(path.join(tmpDir, 'plugins', 'automem', 'plugin.yaml'), 'name: automem\n');
  }

  it('removes clean and pre-release Hermes AutoMem surfaces', async () => {
    writePreReleaseHermesState();

    await runUninstall({
      platform: 'hermes',
      projectDir: tmpDir,
      yes: true,
      quiet: true,
    });

    const parsed = parseYaml(fs.readFileSync(path.join(tmpDir, 'config.yaml'), 'utf8')) as {
      memory?: { provider?: string };
      mcp_servers: Record<string, unknown>;
    };
    expect(parsed.memory?.provider).not.toBe('automem');
    expect(parsed.mcp_servers.memory).toBeUndefined();
    expect(parsed.mcp_servers.automem).toBeUndefined();
    expect(parsed.mcp_servers.other).toBeDefined();

    const envText = fs.readFileSync(path.join(tmpDir, '.env'), 'utf8');
    expect(envText).toBe('KEEP_ME=1\n');
    expect(fs.existsSync(path.join(tmpDir, 'plugins', 'automem'))).toBe(false);
    expect(fs.readFileSync(path.join(tmpDir, 'AGENTS.md'), 'utf8')).toContain('keep this');
    expect(fs.readFileSync(path.join(tmpDir, 'AGENTS.md'), 'utf8')).not.toContain(
      'BEGIN AUTOMEM HERMES RULES'
    );
  });

  it('strips the rules from SOUL.md and keeps the persona', async () => {
    const soulPath = path.join(tmpDir, 'SOUL.md');
    fs.writeFileSync(
      soulPath,
      [
        '# Persona',
        '',
        'You are a terse assistant.',
        '',
        '<!-- BEGIN AUTOMEM HERMES RULES -->',
        'AutoMem managed rules',
        '<!-- END AUTOMEM HERMES RULES -->',
        '',
      ].join('\n')
    );

    await runUninstall({ platform: 'hermes', projectDir: tmpDir, yes: true, quiet: true });

    expect(fs.readFileSync(soulPath, 'utf8')).toBe('# Persona\n\nYou are a terse assistant.\n');
  });

  // The installer creates SOUL.md when it is missing. Leaving an empty file behind would
  // stop Hermes from seeding its default persona, which it only does for a missing file.
  it('removes a SOUL.md that held only the AutoMem block', async () => {
    const soulPath = path.join(tmpDir, 'SOUL.md');
    fs.writeFileSync(
      soulPath,
      '<!-- BEGIN AUTOMEM HERMES RULES -->\nAutoMem managed rules\n<!-- END AUTOMEM HERMES RULES -->\n'
    );

    await runUninstall({ platform: 'hermes', projectDir: tmpDir, yes: true, quiet: true });

    expect(fs.existsSync(soulPath)).toBe(false);
    expect(fs.readFileSync(`${soulPath}.bak`, 'utf8')).toContain('AutoMem managed rules');
  });

  it('install then uninstall restores the original SOUL.md', async () => {
    const soulPath = path.join(tmpDir, 'SOUL.md');
    const persona = '    Indented persona\n\n\nKeep this line break.  \n';
    fs.writeFileSync(soulPath, persona);

    await applyHermesSetup({
      targetDir: tmpDir,
      projectName: 'demo',
      endpoint: 'https://example.automem.test',
      quiet: true,
    });
    expect(fs.readFileSync(soulPath, 'utf8')).toContain('BEGIN AUTOMEM HERMES RULES');

    await runUninstall({ platform: 'hermes', projectDir: tmpDir, yes: true, quiet: true });
    expect(fs.readFileSync(soulPath, 'utf8')).toBe(persona);
  });

  it('does not remove a non-AutoMem memory MCP server', async () => {
    fs.writeFileSync(
      path.join(tmpDir, 'config.yaml'),
      [
        'mcp_servers:',
        '  memory:',
        '    command: python',
        '    args:',
        '      - other-memory-server.py',
        '',
      ].join('\n')
    );

    await runUninstall({
      platform: 'hermes',
      projectDir: tmpDir,
      yes: true,
      quiet: true,
    });

    const parsed = parseYaml(fs.readFileSync(path.join(tmpDir, 'config.yaml'), 'utf8')) as {
      mcp_servers: Record<string, unknown>;
    };
    expect(parsed.mcp_servers.memory).toBeDefined();
  });

  it('strips the AutoMem block from a custom --rules file and leaves AGENTS.md alone', async () => {
    const customRules = path.join(tmpDir, 'CUSTOM_RULES.md');
    fs.writeFileSync(
      customRules,
      [
        '# Custom',
        '',
        '<!-- BEGIN AUTOMEM HERMES RULES -->',
        'AutoMem managed rules',
        '<!-- END AUTOMEM HERMES RULES -->',
        '',
        'keep this custom',
        '',
      ].join('\n')
    );
    // A default AGENTS.md with its own block must be untouched when --rules redirects.
    fs.writeFileSync(
      path.join(tmpDir, 'AGENTS.md'),
      [
        '<!-- BEGIN AUTOMEM HERMES RULES -->',
        'should NOT be touched',
        '<!-- END AUTOMEM HERMES RULES -->',
        '',
      ].join('\n')
    );

    await runUninstall({
      platform: 'hermes',
      projectDir: tmpDir,
      rulesPath: customRules,
      yes: true,
      quiet: true,
    });

    const custom = fs.readFileSync(customRules, 'utf8');
    expect(custom).toContain('keep this custom');
    expect(custom).not.toContain('BEGIN AUTOMEM HERMES RULES');
    expect(fs.readFileSync(path.join(tmpDir, 'AGENTS.md'), 'utf8')).toContain(
      'should NOT be touched'
    );
  });

  it('maps --rules <path> to options.rulesPath', () => {
    const options = parseUninstallArgs(['hermes', '--rules', '/custom/AGENTS.md']);
    expect(options).toMatchObject({ platform: 'hermes', rulesPath: '/custom/AGENTS.md' });
  });

  it('returns null when --rules has no path value', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(parseUninstallArgs(['hermes', '--rules'])).toBeNull();
      expect(errSpy).toHaveBeenCalledWith('Error: --rules requires a path value');
    } finally {
      errSpy.mockRestore();
    }
  });

  it('removes the bridge token, also from an exported line, and keeps the backup private', async () => {
    const envPath = path.join(tmpDir, '.env');
    fs.writeFileSync(envPath, 'OTHER=1\nexport AUTOMEM_MCP_TOKEN=fake-bridge-token\n', {
      mode: 0o644,
    });
    // Only the record shows that the installer wrote the line.
    fs.mkdirSync(path.join(tmpDir, 'automem'));
    fs.writeFileSync(
      path.join(tmpDir, 'automem', 'mcp-entry.json'),
      JSON.stringify({
        owner: 'mcp-automem',
        version: 1,
        server: 'automem',
        url: 'https://b.example/mcp',
        env: 'AUTOMEM_MCP_TOKEN',
      })
    );
    await runUninstall({ platform: 'hermes', projectDir: tmpDir, yes: true, quiet: true });
    expect(fs.readFileSync(envPath, 'utf8')).toBe('OTHER=1\n');
    const backup = fs.readdirSync(tmpDir).find((name) => name.startsWith('.env.backup.'));
    expect(backup).toBeDefined();
    if (process.platform !== 'win32') {
      expect(fs.statSync(path.join(tmpDir, backup!)).mode & 0o777).toBe(0o600);
    }
  });

  it('honors dry-run without changing Hermes files', async () => {
    writePreReleaseHermesState();
    const beforeConfig = fs.readFileSync(path.join(tmpDir, 'config.yaml'), 'utf8');
    const beforeEnv = fs.readFileSync(path.join(tmpDir, '.env'), 'utf8');
    const beforeAgents = fs.readFileSync(path.join(tmpDir, 'AGENTS.md'), 'utf8');

    await runUninstall({
      platform: 'hermes',
      projectDir: tmpDir,
      yes: true,
      dryRun: true,
      quiet: true,
    });

    expect(fs.readFileSync(path.join(tmpDir, 'config.yaml'), 'utf8')).toBe(beforeConfig);
    expect(fs.readFileSync(path.join(tmpDir, '.env'), 'utf8')).toBe(beforeEnv);
    expect(fs.readFileSync(path.join(tmpDir, 'AGENTS.md'), 'utf8')).toBe(beforeAgents);
    expect(fs.existsSync(path.join(tmpDir, 'plugins', 'automem'))).toBe(true);
  });
});

describe('removeManagedHookEntries', () => {
  const opts = { homeDir: '/Users/testuser', platform: 'darwin' as const };

  it('removes managed hooks across events, preserves foreign hooks, drops emptied events', () => {
    const hooks = {
      Stop: [
        {
          matcher: '*',
          hooks: [
            { type: 'command', command: 'bash "$HOME/.claude/scripts/queue-cleanup.sh"' },
            {
              type: 'command',
              command:
                'npx -y @verygoodplugins/mcp-automem queue --file "$HOME/.claude/scripts/memory-queue.jsonl" --limit 5',
            },
            { type: 'command', command: 'node "/Users/testuser/.claude/hooks/awtrix-event.js"' },
            {
              type: 'command',
              command:
                'bash -c \'CLAUDE_HOOK_TYPE=session_end bash "$HOME/.claude/hooks/session-memory.sh"\'',
            },
          ],
        },
      ],
      SessionStart: [
        {
          matcher: 'startup|clear',
          hooks: [
            { type: 'command', command: 'bash "$HOME/.claude/hooks/automem-session-start.sh"' },
          ],
        },
      ],
      PreToolUse: [
        {
          matcher: 'AskUserQuestion',
          hooks: [
            { type: 'command', command: 'node "/Users/testuser/.claude/hooks/plan-autonomy.js"' },
          ],
        },
      ],
    };

    const { hooks: cleaned, removedCount } = removeManagedHookEntries(hooks, opts);
    expect(removedCount).toBe(4);
    expect(cleaned.SessionStart).toBeUndefined();
    expect(cleaned.Stop).toHaveLength(1);
    expect(cleaned.Stop[0].hooks).toEqual([
      { type: 'command', command: 'node "/Users/testuser/.claude/hooks/awtrix-event.js"' },
    ]);
    expect(cleaned.PreToolUse).toEqual(hooks.PreToolUse);
  });

  it('returns zero removals for a config with no AutoMem hooks', () => {
    const hooks = {
      Stop: [{ matcher: '*', hooks: [{ type: 'command', command: 'bash /opt/user.sh' }] }],
    };
    const result = removeManagedHookEntries(hooks, opts);
    expect(result.removedCount).toBe(0);
    expect(result.hooks).toEqual(hooks);
  });
});

describe('uninstall claude-code', () => {
  let tmpHome: string;

  beforeEach(() => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-uninstall-cc-'));
    fs.mkdirSync(path.join(tmpHome, '.claude'), { recursive: true });
    vi.spyOn(os, 'homedir').mockReturnValue(tmpHome);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  const settingsPath = () => path.join(tmpHome, '.claude', 'settings.json');

  function writeInstalledSettings(): void {
    fs.writeFileSync(
      settingsPath(),
      JSON.stringify(
        {
          permissions: {
            // Bash(python3:*)/Bash(jq:*) are retired hook-era grants the old
            // template shipped; uninstall removes them along with the MCP
            // permissions. Bash(ls:*) stands in for a user-owned grant.
            allow: [
              'mcp__memory__store_memory',
              'mcp__memory__recall_memory',
              'Bash(python3:*)',
              'Bash(jq:*)',
              'Bash(ls:*)',
            ],
          },
          hooks: {
            Stop: [
              {
                matcher: '*',
                hooks: [
                  { type: 'command', command: 'bash "$HOME/.claude/scripts/queue-cleanup.sh"' },
                  {
                    type: 'command',
                    command:
                      'npx -y @verygoodplugins/mcp-automem queue --file "$HOME/.claude/scripts/memory-queue.jsonl" --limit 5',
                  },
                  { type: 'command', command: `node "${tmpHome}/.claude/hooks/awtrix-event.js"` },
                ],
              },
            ],
            SessionStart: [
              {
                matcher: 'startup|clear',
                hooks: [
                  {
                    type: 'command',
                    command: 'bash "$HOME/.claude/hooks/automem-session-start.sh"',
                  },
                ],
              },
            ],
          },
        },
        null,
        2
      )
    );
  }

  // Every file the installer writes (current hooks) or ever wrote (retired
  // machinery), plus foreign neighbors that must survive.
  const OWNED_FILES = [
    'hooks/automem-session-start.sh',
    'hooks/automem-stop-nudge.sh',
    'hooks/automem-track-store.sh',
    'hooks/session-memory.sh',
    'hooks/capture-build-result.sh',
    'hooks/capture-test-pattern.sh',
    'hooks/capture-deployment.sh',
    'scripts/queue-cleanup.sh',
    'scripts/process-session-memory.py',
    'scripts/python-command.sh',
    'scripts/memory-filters.json',
  ];
  const FOREIGN_FILES = ['hooks/awtrix-event.js', 'scripts/smart-notify.sh'];

  function seedInstalledFiles(): void {
    for (const rel of [...OWNED_FILES, ...FOREIGN_FILES]) {
      const abs = path.join(tmpHome, '.claude', rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, '#!/bin/bash\n');
    }
  }

  it('removes managed hooks and MCP permissions, keeps foreign hooks, creates a backup', async () => {
    writeInstalledSettings();

    await runUninstall({ platform: 'claude-code', yes: true, quiet: true });

    const settings = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
    expect(settings.permissions.allow).toEqual(['Bash(ls:*)']);
    expect(settings.hooks.SessionStart).toBeUndefined();
    expect(settings.hooks.Stop[0].hooks).toEqual([
      { type: 'command', command: `node "${tmpHome}/.claude/hooks/awtrix-event.js"` },
    ]);

    const backups = fs
      .readdirSync(path.join(tmpHome, '.claude'))
      .filter((name) => name.startsWith('settings.json.backup.'));
    expect(backups).toHaveLength(1);
  });

  it('uninstall claude-code removes plugin allow rules and keeps unrelated ones', async () => {
    fs.writeFileSync(
      settingsPath(),
      JSON.stringify(
        {
          permissions: {
            allow: [
              ...CLAUDE_CODE_PLUGIN_MCP_PERMISSIONS,
              ...CLAUDE_CODE_REMOTE_PLUGIN_MCP_PERMISSIONS,
              'mcp__plugin_other_x__tool',
              'mcp__memory__recall_memory',
              'Bash(ls:*)',
            ],
          },
        },
        null,
        2
      )
    );

    await runUninstall({ platform: 'claude-code', yes: true, quiet: true });

    const settings = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
    expect(settings.permissions.allow).toEqual(['mcp__plugin_other_x__tool', 'Bash(ls:*)']);
  });

  it('removes AutoMem-owned hook and script files, keeps foreign files', async () => {
    writeInstalledSettings();
    seedInstalledFiles();

    await runUninstall({ platform: 'claude-code', yes: true, quiet: true });

    for (const rel of OWNED_FILES) {
      expect(fs.existsSync(path.join(tmpHome, '.claude', rel)), `${rel} should be removed`).toBe(
        false
      );
    }
    for (const rel of FOREIGN_FILES) {
      expect(
        fs.existsSync(path.join(tmpHome, '.claude', rel)),
        `${rel} must survive uninstall`
      ).toBe(true);
    }
  });

  it('says the Claude Code plugin and its saved endpoint and key stay, and how to remove them', async () => {
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((message?: unknown) => {
      logs.push(String(message));
    });

    await runUninstall({ platform: 'claude-code', yes: true });
    const printed = logs.join('\n');
    expect(printed).toContain(
      'Note: if you installed the local AutoMem plugin for Claude Code, it and the API URL and key saved for it are left in place.'
    );
    expect(printed).toContain('claude plugin uninstall automem@verygoodplugins-mcp-automem');
    // The installer removes the remote one itself.
    expect(printed).not.toContain('automem-remote@');

    logs.length = 0;
    await runUninstall({ platform: 'claude-code', yes: true, cleanAll: true });
    expect(logs.join('\n')).toContain(
      'claude plugin uninstall automem@verygoodplugins-mcp-automem'
    );

    logs.length = 0;
    await runUninstall({ platform: 'claude-code', yes: true, dryRun: true });
    expect(logs.join('\n')).not.toContain('claude plugin uninstall');
  });

  it('honors dry-run without changing settings.json or removing files', async () => {
    writeInstalledSettings();
    seedInstalledFiles();
    const before = fs.readFileSync(settingsPath(), 'utf8');

    await runUninstall({ platform: 'claude-code', yes: true, dryRun: true, quiet: true });

    expect(fs.readFileSync(settingsPath(), 'utf8')).toBe(before);
    for (const rel of OWNED_FILES) {
      expect(
        fs.existsSync(path.join(tmpHome, '.claude', rel)),
        `${rel} should survive dry-run`
      ).toBe(true);
    }
  });

  it('keeps owned files when the settings update fails (no half-uninstall)', async () => {
    // Unparseable settings.json makes uninstallClaudeCodeSettings fail. File
    // deletion is gated on a clean settings update, so the scripts the broken
    // config still references must survive — otherwise the user is left with a
    // half-uninstalled config pointing at deleted hooks.
    fs.writeFileSync(settingsPath(), '{ not valid json');
    seedInstalledFiles();

    await runUninstall({ platform: 'claude-code', yes: true, quiet: true });

    for (const rel of OWNED_FILES) {
      expect(
        fs.existsSync(path.join(tmpHome, '.claude', rel)),
        `${rel} must survive a failed settings update`
      ).toBe(true);
    }
  });
});

describe('uninstall codex', () => {
  let tmpDir: string;

  const CODEX_BLOCK = [
    '# Project',
    '',
    'Some existing project guidance.',
    '',
    '<!-- BEGIN AUTOMEM CODEX RULES -->',
    'AutoMem rules go here.',
    '<!-- END AUTOMEM CODEX RULES -->',
    '',
  ].join('\n');

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-uninstall-codex-'));
    vi.stubEnv('CODEX_HOME', path.join(tmpDir, '.codex'));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('accepts codex as a platform target', () => {
    expect(parseUninstallArgs(['codex'])?.platform).toBe('codex');
    expect(parseUninstallArgs(['codex', '--dir', '/x', '--yes'])).toMatchObject({
      platform: 'codex',
      projectDir: '/x',
      yes: true,
    });
  });

  it('removes the owned MCP registration and private connection, preserving other servers', async () => {
    const codexHome = path.join(tmpDir, '.codex');
    fs.mkdirSync(codexHome);
    const configPath = path.join(codexHome, 'config.toml');
    fs.writeFileSync(configPath, '# Keep my config\n[mcp_servers.other]\ncommand = "other"\n');
    await applyCodexSetup({
      rulesPath: path.join(tmpDir, 'AGENTS.md'),
      endpoint: 'https://example.test',
      apiKey: 'test-only-key',
      quiet: true,
    });
    const connectionPath = path.join(codexHome, 'automem', 'connection.json');
    await runUninstall({ platform: 'codex', projectDir: tmpDir, yes: true, quiet: true });
    const config = fs.readFileSync(configPath, 'utf8');
    expect(config).toContain('# Keep my config');
    expect(config).toContain('[mcp_servers.other]');
    expect(config).not.toContain('[mcp_servers.memory]');
    expect(fs.existsSync(connectionPath)).toBe(false);
    expect(fs.existsSync(path.dirname(connectionPath))).toBe(false);
  });

  it('names a backup that an earlier run left, but not one without a key', async () => {
    const config = path.join(tmpDir, '.codex', 'config.toml');
    fs.mkdirSync(path.dirname(config));
    fs.writeFileSync(`${config}.bak`, 'env = { AUTOMEM_API_KEY = "fake-old-key" }\n');
    fs.writeFileSync(`${config}.bak.1`, 'model = "any"\n');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await runUninstall({ platform: 'codex', projectDir: tmpDir, yes: true, quiet: true });
    const said = error.mock.calls.join();
    error.mockRestore();
    expect(said).toContain(`${config}.bak. You can delete them when you no longer need them.`);
    expect(said).not.toContain(`${config}.bak.1`);
    expect(said).not.toContain('fake-old-key');
  });

  it('leaves unrelated files in the Codex AutoMem directory on uninstall', async () => {
    await applyCodexSetup({
      rulesPath: path.join(tmpDir, 'AGENTS.md'),
      endpoint: 'https://example.test',
      apiKey: 'test-only-key',
      quiet: true,
    });
    const userFile = path.join(tmpDir, '.codex', 'automem', 'notes.txt');
    fs.writeFileSync(userFile, 'keep');
    await runUninstall({ platform: 'codex', projectDir: tmpDir, yes: true, quiet: true });
    expect(fs.readFileSync(userFile, 'utf8')).toBe('keep');
    expect(fs.existsSync(path.join(path.dirname(userFile), 'connection.json'))).toBe(false);
  });

  it('keeps a foreign memory server, but not our key, and changes nothing in a dry run', async () => {
    const codexHome = path.join(tmpDir, '.codex');
    await applyCodexSetup({
      rulesPath: path.join(tmpDir, 'AGENTS.md'),
      endpoint: 'https://example.test',
      apiKey: 'test-only-key',
      quiet: true,
    });
    const configPath = path.join(codexHome, 'config.toml');
    const connectionPath = path.join(codexHome, 'automem', 'connection.json');
    const original = fs.readFileSync(configPath, 'utf8');
    await runUninstall({
      platform: 'codex',
      projectDir: tmpDir,
      yes: true,
      dryRun: true,
      quiet: true,
    });
    expect(fs.readFileSync(configPath, 'utf8')).toBe(original);
    expect(fs.existsSync(connectionPath)).toBe(true);
    fs.writeFileSync(configPath, '[mcp_servers.memory]\ncommand = "foreign"\n');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await runUninstall({ platform: 'codex', projectDir: tmpDir, yes: true, quiet: true });
    expect(warn.mock.calls.join()).toContain('the MCP server "memory" was left in');
    warn.mockRestore();
    expect(fs.readFileSync(configPath, 'utf8')).toContain('foreign');
    expect(fs.existsSync(connectionPath)).toBe(false);
  });

  it('cleans the folder of --dir too when it is a Codex home that setup made', async () => {
    const project = path.join(tmpDir, 'project');
    const home = path.join(tmpDir, 'work-codex');
    fs.mkdirSync(project);
    const rulesPath = path.join(project, 'AGENTS.md');
    const setup = { rulesPath, endpoint: 'https://example.test', quiet: true };
    await applyCodexSetup({ ...setup, targetDir: home, apiKey: 'fake-work-key' });
    await applyCodexSetup({ ...setup, apiKey: 'fake-home-key' });
    const configs = [home, path.join(tmpDir, '.codex')].map((it) => path.join(it, 'config.toml'));

    const before = configs.map((it) => fs.readFileSync(it, 'utf8'));
    await runUninstall({ platform: 'codex', projectDir: home, dryRun: true, quiet: true });
    expect(configs.map((it) => fs.readFileSync(it, 'utf8'))).toEqual(before);

    await runUninstall({ platform: 'codex', projectDir: home, yes: true, quiet: true });
    for (const config of configs) {
      expect(fs.readFileSync(config, 'utf8')).not.toContain('mcp_servers');
      expect(fs.existsSync(path.join(path.dirname(config), 'automem'))).toBe(false);
    }
    expect(fs.readFileSync(rulesPath, 'utf8')).toContain('BEGIN AUTOMEM CODEX RULES');
  });

  it('looks at both Codex homes before it removes anything, and names the backups of both', async () => {
    const home = path.join(tmpDir, 'work-codex');
    const setup = { rulesPath: path.join(tmpDir, 'AGENTS.md'), quiet: true };
    const rest = { endpoint: 'https://example.test', apiKey: 'fake-key' };
    await applyCodexSetup({ ...setup, ...rest, targetDir: home });
    await applyCodexSetup({ ...setup, ...rest });
    const configs = [home, path.join(tmpDir, '.codex')].map((it) => path.join(it, 'config.toml'));
    const uninstall = () =>
      runUninstall({ platform: 'codex', projectDir: home, yes: true, quiet: true });

    const good = fs.readFileSync(configs[0], 'utf8');
    fs.writeFileSync(configs[0], '[mcp_servers\n');
    const before = snapshot(tmpDir);
    await expect(uninstall()).rejects.toThrow(configs[0]);
    expect(snapshot(tmpDir)).toEqual(before);

    fs.writeFileSync(configs[0], good);
    for (const config of configs)
      fs.writeFileSync(`${config}.bak`, 'env = { AUTOMEM_API_KEY = "fake-old-key" }\n');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await uninstall();
    const said = error.mock.calls.join();
    error.mockRestore();
    for (const config of configs) expect(said).toContain(`${config}.bak`);
  });

  it('says only that the rules are gone while another entry still uses the API key', async () => {
    const rest = { endpoint: 'https://example.test', apiKey: 'fake-key' };
    await applyCodexSetup({ rulesPath: path.join(tmpDir, 'AGENTS.md'), ...rest, quiet: true });
    const config = path.join(tmpDir, '.codex', 'config.toml');
    const connection = path.join(tmpDir, '.codex', 'automem', 'connection.json');
    fs.appendFileSync(
      config,
      `\n[mcp_servers.mine]\ncommand = "my-wrapper"\nenv = { AUTOMEM_CONNECTION_FILE = "${connection}" }\n`
    );
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await runUninstall({ platform: 'codex', projectDir: tmpDir, yes: true });
    const said = log.mock.calls.join('\n');
    log.mockRestore();
    expect(fs.existsSync(connection)).toBe(true);
    expect(said).toContain('Codex AutoMem rules removed');
  });

  it('does not touch a config.toml in a project folder that setup did not make', async () => {
    const config = path.join(tmpDir, 'config.toml');
    const text = '[mcp_servers.memory]\ncommand = "npx"\nargs = ["@verygoodplugins/mcp-automem"]\n';
    fs.writeFileSync(config, text);
    await runUninstall({ platform: 'codex', projectDir: tmpDir, yes: true, quiet: true });
    expect(fs.readFileSync(config, 'utf8')).toBe(text);
  });

  it('strips the AutoMem block from AGENTS.md and leaves a backup', async () => {
    const agents = path.join(tmpDir, 'AGENTS.md');
    fs.writeFileSync(agents, CODEX_BLOCK, 'utf8');

    await runUninstall({ platform: 'codex', projectDir: tmpDir, yes: true, quiet: true });

    const after = fs.readFileSync(agents, 'utf8');
    expect(after).not.toContain('BEGIN AUTOMEM CODEX RULES');
    expect(after).toContain('Some existing project guidance.');
    expect(fs.readdirSync(tmpDir).filter((f) => f.includes('AGENTS.md.backup.'))).toHaveLength(1);
  });

  it('leaves a single trailing newline when content follows the block', async () => {
    const agents = path.join(tmpDir, 'AGENTS.md');
    fs.writeFileSync(
      agents,
      [
        '# Project',
        '',
        '<!-- BEGIN AUTOMEM CODEX RULES -->',
        'AutoMem rules.',
        '<!-- END AUTOMEM CODEX RULES -->',
        '',
        'Trailing project notes.',
        '',
      ].join('\n'),
      'utf8'
    );

    await runUninstall({ platform: 'codex', projectDir: tmpDir, yes: true, quiet: true });

    const after = fs.readFileSync(agents, 'utf8');
    expect(after).not.toContain('BEGIN AUTOMEM CODEX RULES');
    expect(after).toContain('Trailing project notes.');
    expect(after.endsWith('\n')).toBe(true);
    expect(after.endsWith('\n\n')).toBe(false);
  });

  it('reduces a block-only AGENTS.md to an empty file', async () => {
    const agents = path.join(tmpDir, 'AGENTS.md');
    fs.writeFileSync(
      agents,
      '<!-- BEGIN AUTOMEM CODEX RULES -->\nAutoMem rules.\n<!-- END AUTOMEM CODEX RULES -->\n',
      'utf8'
    );

    await runUninstall({ platform: 'codex', projectDir: tmpDir, yes: true, quiet: true });

    const after = fs.readFileSync(agents, 'utf8');
    expect(after).not.toContain('AUTOMEM');
    expect(after).toBe('\n');
  });

  it('is a no-op (no backup) when there is no AutoMem block', async () => {
    const agents = path.join(tmpDir, 'AGENTS.md');
    fs.writeFileSync(agents, '# Project\n\nNo AutoMem here.\n', 'utf8');

    await runUninstall({ platform: 'codex', projectDir: tmpDir, yes: true, quiet: true });

    expect(fs.readdirSync(tmpDir).filter((f) => f.includes('.backup.'))).toEqual([]);
    expect(fs.readFileSync(agents, 'utf8')).toContain('No AutoMem here.');
  });

  it('does not write under --dry-run', async () => {
    const agents = path.join(tmpDir, 'AGENTS.md');
    fs.writeFileSync(agents, CODEX_BLOCK, 'utf8');

    await runUninstall({
      platform: 'codex',
      projectDir: tmpDir,
      yes: true,
      dryRun: true,
      quiet: true,
    });

    expect(fs.readFileSync(agents, 'utf8')).toContain('BEGIN AUTOMEM CODEX RULES');
    expect(fs.readdirSync(tmpDir).filter((f) => f.includes('.backup.'))).toEqual([]);
  });
});

describe('uninstall grok', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-uninstall-grok-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function writeGrokState(): void {
    fs.writeFileSync(
      path.join(tmpDir, 'config.toml'),
      [
        '[cli]',
        'installer = "internal"',
        '',
        '[mcp_servers.memory]',
        'command = "npx"',
        'args = ["-y", "@verygoodplugins/mcp-automem"]',
        'enabled = true',
        '',
        '[mcp_servers.memory.env]',
        'AUTOMEM_API_URL = "https://automem.example.test"',
        'AUTOMEM_PROCESS_TAG = "grok:memory"',
        '',
        '[mcp_servers.other]',
        'command = "bash"',
        '',
      ].join('\n')
    );
    fs.writeFileSync(
      path.join(tmpDir, 'AGENTS.md'),
      [
        '# Grok',
        '',
        '<!-- BEGIN AUTOMEM GROK RULES -->',
        'AutoMem managed rules',
        '<!-- END AUTOMEM GROK RULES -->',
        '',
        'keep this',
        '',
      ].join('\n')
    );
  }

  it('removes AutoMem mcp_servers.memory and strips AGENTS.md markers', async () => {
    writeGrokState();

    await runUninstall({
      platform: 'grok',
      projectDir: tmpDir,
      yes: true,
      quiet: true,
    });

    const { parse: parseToml } = await import('smol-toml');
    const parsed = parseToml(fs.readFileSync(path.join(tmpDir, 'config.toml'), 'utf8')) as {
      mcp_servers: Record<string, unknown>;
      cli: { installer: string };
    };
    expect(parsed.cli.installer).toBe('internal');
    expect(parsed.mcp_servers.memory).toBeUndefined();
    expect(parsed.mcp_servers.other).toBeDefined();

    const agents = fs.readFileSync(path.join(tmpDir, 'AGENTS.md'), 'utf8');
    expect(agents).toContain('keep this');
    expect(agents).not.toContain('BEGIN AUTOMEM GROK RULES');
  });

  it('parses grok as an uninstall platform', () => {
    expect(parseUninstallArgs(['grok', '--yes'])).toMatchObject({
      platform: 'grok',
      yes: true,
    });
  });

  it('honors dry-run without changing Grok files', async () => {
    writeGrokState();
    const beforeConfig = fs.readFileSync(path.join(tmpDir, 'config.toml'), 'utf8');
    const beforeAgents = fs.readFileSync(path.join(tmpDir, 'AGENTS.md'), 'utf8');

    await runUninstall({
      platform: 'grok',
      projectDir: tmpDir,
      yes: true,
      dryRun: true,
      quiet: true,
    });

    expect(fs.readFileSync(path.join(tmpDir, 'config.toml'), 'utf8')).toBe(beforeConfig);
    expect(fs.readFileSync(path.join(tmpDir, 'AGENTS.md'), 'utf8')).toBe(beforeAgents);
  });
});

describe('Cursor uninstall round trip', () => {
  let root: string;
  let home: string;
  let project: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-cursor-uninstall-'));
    home = path.join(root, 'home');
    project = path.join(root, 'project');
    fs.mkdirSync(project, { recursive: true });
    vi.spyOn(os, 'homedir').mockReturnValue(home);
    for (const key of Object.keys(process.env)) {
      if (/^(AUTOMEM_|CLAUDE_PLUGIN_OPTION_)/.test(key)) vi.stubEnv(key, undefined);
    }
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  });
  it('removes installed artifacts and custom-name MCP entries, preserves foreign entries and hooks', async () => {
    await applyCursorSetup({
      projectDir: project,
      endpoint: 'https://example.test',
      apiKey: 'fake-test-key',
      quiet: true,
    });
    const configPath = path.join(home, '.cursor', 'mcp.json');
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    config.mcpServers.custom = config.mcpServers.memory;
    config.mcpServers.memory = { command: 'foreign-memory' };
    config.mcpServers.automem = { command: 'foreign-automem' };
    config.userSetting = true;
    fs.writeFileSync(configPath, JSON.stringify(config));
    const hookPath = path.join(project, '.cursor', 'hooks.json');
    const hooks = JSON.parse(fs.readFileSync(hookPath, 'utf8'));
    hooks.hooks.sessionStart.push({ command: 'user-script' });
    hooks.hooks.stop = [{ command: 'user-stop' }];
    fs.writeFileSync(hookPath, JSON.stringify(hooks));
    await runUninstall({ platform: 'cursor', projectDir: project, yes: true, quiet: true });
    expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).toEqual({
      userSetting: true,
      mcpServers: {
        memory: { command: 'foreign-memory' },
        automem: { command: 'foreign-automem' },
      },
    });
    expect(JSON.parse(fs.readFileSync(hookPath, 'utf8')).hooks).toEqual({
      sessionStart: [{ command: 'user-script' }],
      stop: [{ command: 'user-stop' }],
    });
    expect(fs.existsSync(path.join(project, '.cursor', 'rules', 'automem.mdc'))).toBe(false);
    expect(fs.existsSync(path.join(project, '.cursor', 'hooks', 'automem-session-start.mjs'))).toBe(
      false
    );
    const backup = fs.readdirSync(path.dirname(configPath)).find((name) => name.endsWith('.bak'))!;
    expect(fs.statSync(path.join(path.dirname(configPath), backup)).mode & 0o777).toBe(0o600);
  });
  it.each(['{invalid', '[]', '{"version":1,"hooks":[]}'])(
    'rejects malformed hooks (%s) before removing global config or rules',
    async (malformed) => {
      await applyCursorSetup({ projectDir: project, quiet: true });
      const configPath = path.join(home, '.cursor', 'mcp.json');
      const hooksPath = path.join(project, '.cursor', 'hooks.json');
      const rulePath = path.join(project, '.cursor', 'rules', 'automem.mdc');
      const scriptPath = path.join(project, '.cursor', 'hooks', 'automem-session-start.mjs');
      const configBefore = fs.readFileSync(configPath, 'utf8');
      const ruleBefore = fs.readFileSync(rulePath, 'utf8');
      fs.writeFileSync(hooksPath, malformed);

      await expect(
        runUninstall({ platform: 'cursor', projectDir: project, yes: true, quiet: true })
      ).rejects.toThrow();

      expect(fs.readFileSync(configPath, 'utf8')).toBe(configBefore);
      expect(fs.readFileSync(hooksPath, 'utf8')).toBe(malformed);
      expect(fs.readFileSync(rulePath, 'utf8')).toBe(ruleBefore);
      expect(fs.existsSync(scriptPath)).toBe(true);
      expect(fs.readdirSync(path.dirname(configPath))).toEqual(['mcp.json']);
    }
  );

  it('uninstalls from a hooks.json whose version it does not recognise', async () => {
    // A `version` bump is a forward-compatible Cursor change, not corruption.
    // Gating removal on it stranded every installed user with no way to uninstall.
    await applyCursorSetup({ projectDir: project, quiet: true });
    const configPath = path.join(home, '.cursor', 'mcp.json');
    const hooksPath = path.join(project, '.cursor', 'hooks.json');
    const installed = JSON.parse(fs.readFileSync(hooksPath, 'utf8'));
    fs.writeFileSync(hooksPath, JSON.stringify({ ...installed, version: 2 }, null, 2));

    await runUninstall({ platform: 'cursor', projectDir: project, yes: true, quiet: true });

    expect(fs.existsSync(path.join(project, '.cursor', 'rules', 'automem.mdc'))).toBe(false);
    expect(fs.existsSync(path.join(project, '.cursor', 'hooks', 'automem-session-start.mjs'))).toBe(
      false
    );
    const hooks = JSON.parse(fs.readFileSync(hooksPath, 'utf8'));
    // The unknown version is preserved; only our own entry is taken out.
    expect(hooks.version).toBe(2);
    expect(hooks.hooks.sessionStart ?? []).toEqual([]);
    const servers = JSON.parse(fs.readFileSync(configPath, 'utf8')).mcpServers ?? {};
    expect(Object.keys(servers)).toEqual([]);
  });

  it('keeps a foreign sessionStart hook while removing ours from an unknown version', async () => {
    await applyCursorSetup({ projectDir: project, quiet: true });
    const hooksPath = path.join(project, '.cursor', 'hooks.json');
    const installed = JSON.parse(fs.readFileSync(hooksPath, 'utf8'));
    installed.version = 7;
    installed.hooks.sessionStart.unshift({ command: 'someone-elses-script' });
    fs.writeFileSync(hooksPath, JSON.stringify(installed, null, 2));

    await runUninstall({ platform: 'cursor', projectDir: project, yes: true, quiet: true });

    const hooks = JSON.parse(fs.readFileSync(hooksPath, 'utf8'));
    expect(hooks.version).toBe(7);
    expect(hooks.hooks.sessionStart).toEqual([{ command: 'someone-elses-script' }]);
  });

  it('says before it writes that the server goes for every project of Cursor', async () => {
    await applyCursorSetup({ projectDir: project, quiet: true });
    const configPath = path.join(home, '.cursor', 'mcp.json');
    const connectedAt: boolean[] = [];
    vi.spyOn(console, 'log').mockImplementation((line) => {
      if (String(line).includes('which Cursor shares across every project')) {
        connectedAt.push(fs.readFileSync(configPath, 'utf8').includes('mcp-automem'));
      }
    });
    const run = { platform: 'cursor', projectDir: project, yes: true } as const;
    await runUninstall(run);
    expect(connectedAt).toEqual([true]);
    expect(fs.readFileSync(configPath, 'utf8')).not.toContain('mcp-automem');
    await runUninstall(run);
    expect(connectedAt).toHaveLength(1);
  });

  it('removes the custom rule selected by --rules along with project hooks and global registration', async () => {
    const targetDir = path.join(project, 'custom rules');
    const customRule = path.join(targetDir, 'automem.mdc');
    await applyCursorSetup({ projectDir: project, targetDir, quiet: true });
    const defaultRule = path.join(project, '.cursor', 'rules', 'automem.mdc');
    fs.mkdirSync(path.dirname(defaultRule), { recursive: true });
    fs.writeFileSync(defaultRule, 'unrelated rule');

    await runUninstall({
      platform: 'cursor',
      projectDir: project,
      rulesPath: customRule,
      yes: true,
      quiet: true,
    });

    expect(fs.existsSync(customRule)).toBe(false);
    expect(fs.readFileSync(defaultRule, 'utf8')).toBe('unrelated rule');
    expect(fs.existsSync(path.join(project, '.cursor', 'hooks', 'automem-session-start.mjs'))).toBe(
      false
    );
    const config = JSON.parse(fs.readFileSync(path.join(home, '.cursor', 'mcp.json'), 'utf8'));
    expect(config.mcpServers).toEqual({});
    const hooks = JSON.parse(fs.readFileSync(path.join(project, '.cursor', 'hooks.json'), 'utf8'));
    expect(hooks.hooks.sessionStart ?? []).toEqual([]);
  });

  it('removes the local Cursor plugin directory, including when only the plugin is installed', async () => {
    installCursorPlugin({ homeDir: home, quiet: true });
    const pluginDir = cursorLocalPluginDir(home);
    expect(fs.existsSync(pluginDir)).toBe(true);

    await runUninstall({ platform: 'cursor', projectDir: project, yes: true, quiet: true });

    expect(fs.existsSync(pluginDir)).toBe(false);
  });

  it.each([
    ['hooks.json', (project: string) => path.join(project, '.cursor', 'hooks.json')],
    ['mcp.json', (_project: string) => path.join(os.homedir(), '.cursor', 'mcp.json')],
  ])(
    'still removes the plugin when the file-mode %s is malformed, then reports the error',
    async (_name, target) => {
      installCursorPlugin({ homeDir: home, quiet: true });
      const malformedPath = target(project);
      fs.mkdirSync(path.dirname(malformedPath), { recursive: true });
      fs.writeFileSync(malformedPath, '{invalid');

      await expect(
        runUninstall({ platform: 'cursor', projectDir: project, yes: true, quiet: true })
      ).rejects.toThrow();

      expect(fs.existsSync(cursorLocalPluginDir(home))).toBe(false);
      expect(fs.readFileSync(malformedPath, 'utf8')).toBe('{invalid');
    }
  );

  it('keeps a local plugin directory that is not AutoMem', async () => {
    const pluginDir = cursorLocalPluginDir(home);
    fs.mkdirSync(path.join(pluginDir, '.cursor-plugin'), { recursive: true });
    fs.writeFileSync(
      path.join(pluginDir, '.cursor-plugin', 'plugin.json'),
      JSON.stringify({ name: 'someone-else' })
    );

    await runUninstall({ platform: 'cursor', projectDir: project, yes: true, quiet: true });

    expect(fs.existsSync(path.join(pluginDir, '.cursor-plugin', 'plugin.json'))).toBe(true);
  });

  it('leaves a symlinked plugin directory and its target alone', async () => {
    const target = path.join(root, 'dev-plugin');
    fs.mkdirSync(path.join(target, '.cursor-plugin'), { recursive: true });
    fs.writeFileSync(
      path.join(target, '.cursor-plugin', 'plugin.json'),
      JSON.stringify({ name: 'automem' })
    );
    const pluginDir = cursorLocalPluginDir(home);
    fs.mkdirSync(path.dirname(pluginDir), { recursive: true });
    fs.symlinkSync(target, pluginDir, 'dir');

    await runUninstall({ platform: 'cursor', projectDir: project, yes: true, quiet: true });

    expect(fs.lstatSync(pluginDir).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(path.join(target, '.cursor-plugin', 'plugin.json'))).toBe(true);
  });

  it('previews the plugin directory removal without deleting it', async () => {
    installCursorPlugin({ homeDir: home, quiet: true });

    await runUninstall({ platform: 'cursor', projectDir: project, dryRun: true, quiet: true });

    expect(fs.existsSync(cursorLocalPluginDir(home))).toBe(true);
  });

  it('uninstall preview changes no files and makes no backups', async () => {
    await applyCursorSetup({ projectDir: project, quiet: true });
    const files = [
      path.join(home, '.cursor', 'mcp.json'),
      path.join(project, '.cursor', 'hooks.json'),
      path.join(project, '.cursor', 'rules', 'automem.mdc'),
      path.join(project, '.cursor', 'hooks', 'automem-session-start.mjs'),
    ];
    const before = files.map((file) => fs.readFileSync(file, 'utf8'));
    await runUninstall({ platform: 'cursor', projectDir: project, dryRun: true, quiet: true });
    expect(files.map((file) => fs.readFileSync(file, 'utf8'))).toEqual(before);
    expect(fs.readdirSync(path.join(home, '.cursor'))).toEqual(['mcp.json']);
  });
});
