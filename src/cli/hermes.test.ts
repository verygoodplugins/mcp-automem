import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { parse as parseDotenv } from 'dotenv';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { startFakeBridge, type FakeBridge } from '../../tests/helpers/fake-bridge.js';
import { snapshot } from '../../tests/helpers/file-scan.js';
import { applyHermesSetup, HERMES_USAGE, runHermesSetup } from './hermes.js';
import { PREVIEW_TOKEN } from './standalone-connection.js';
import { runUninstall } from './uninstall.js';

vi.mock('child_process', async () => {
  const actual = await vi.importActual<typeof import('child_process')>('child_process');
  return {
    ...actual,
    execSync: vi.fn(() => {
      throw new Error('mocked: hermes binary not available');
    }),
  };
});

describe('hermes setup handler', () => {
  let tmpDir: string;
  let originalHermesHome: string | undefined;
  let originalApiUrl: string | undefined;
  let originalApiKey: string | undefined;
  let originalEndpoint: string | undefined;
  let originalApiToken: string | undefined;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-handler-'));
    originalHermesHome = process.env.HERMES_HOME;
    originalApiUrl = process.env.AUTOMEM_API_URL;
    originalApiKey = process.env.AUTOMEM_API_KEY;
    originalEndpoint = process.env.AUTOMEM_ENDPOINT;
    originalApiToken = process.env.AUTOMEM_API_TOKEN;
    delete process.env.HERMES_HOME;
    delete process.env.AUTOMEM_API_URL;
    delete process.env.AUTOMEM_API_KEY;
    // Clear the legacy alias too — a developer shell exporting it would
    // otherwise win over recovered credentials and make these tests flaky.
    delete process.env.AUTOMEM_ENDPOINT;
    delete process.env.AUTOMEM_API_TOKEN;
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    const restore = (key: string, value: string | undefined) => {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    };
    restore('HERMES_HOME', originalHermesHome);
    restore('AUTOMEM_API_URL', originalApiUrl);
    restore('AUTOMEM_API_KEY', originalApiKey);
    restore('AUTOMEM_ENDPOINT', originalEndpoint);
    restore('AUTOMEM_API_TOKEN', originalApiToken);
    vi.clearAllMocks();
  });

  it('fresh install writes config.yaml and SOUL.md', async () => {
    await applyHermesSetup({
      targetDir: tmpDir,
      projectName: 'test-project',
      endpoint: 'http://127.0.0.1:8001',
      apiKey: 'sk-test',
      quiet: true,
    });

    const configPath = path.join(tmpDir, 'config.yaml');
    const soulPath = path.join(tmpDir, 'SOUL.md');

    expect(fs.existsSync(configPath)).toBe(true);
    expect(fs.existsSync(soulPath)).toBe(true);

    const parsed = parseYaml(fs.readFileSync(configPath, 'utf8')) as {
      mcp_servers: Record<
        string,
        {
          command: string;
          env: Record<string, string>;
          tools: { include: string[]; resources: boolean; prompts: boolean };
          sampling: { enabled: boolean };
        }
      >;
    };
    expect(parsed.mcp_servers.automem.command).toBe('npx');
    expect(parsed.mcp_servers.automem.env.AUTOMEM_API_URL).toBe('http://127.0.0.1:8001');
    expect(parsed.mcp_servers.automem.env.AUTOMEM_API_KEY).toBe('sk-test');
    expect(parsed.mcp_servers.automem.tools.include).toEqual([
      'recall_memory',
      'store_memory',
      'associate_memories',
      'update_memory',
      'check_database_health',
    ]);
    expect(parsed.mcp_servers.automem.tools.resources).toBe(false);
    expect(parsed.mcp_servers.automem.tools.prompts).toBe(false);
    expect(parsed.mcp_servers.automem.sampling.enabled).toBe(false);
    expect(parsed.mcp_servers.memory).toBeUndefined();

    const agents = fs.readFileSync(soulPath, 'utf8');
    expect(agents).toContain('<!-- BEGIN AUTOMEM HERMES RULES -->');
    expect(agents).toContain('<!-- END AUTOMEM HERMES RULES -->');
    expect(agents).toContain('MCP-only mode');
    expect(agents).toContain('mcp__automem__recall_memory');
    expect(agents).not.toMatch(/`automem_recall_memory`/);
    expect(agents).not.toContain('mcp__memory__recall_memory');
    expect(agents).toContain('test-project');
    // Hermes never loads <HERMES_HOME>/AGENTS.md, so the installer must not create it.
    expect(fs.existsSync(path.join(tmpDir, 'AGENTS.md'))).toBe(false);
  });

  it('re-running is idempotent (no second-run diff)', async () => {
    const opts = {
      targetDir: tmpDir,
      projectName: 'test-project',
      endpoint: 'http://127.0.0.1:8001',
      apiKey: 'sk-test',
      quiet: true,
    };

    await applyHermesSetup(opts);
    const configPath = path.join(tmpDir, 'config.yaml');
    const soulPath = path.join(tmpDir, 'SOUL.md');
    const configAfterFirst = fs.readFileSync(configPath, 'utf8');
    const soulAfterFirst = fs.readFileSync(soulPath, 'utf8');

    await applyHermesSetup(opts);
    expect(fs.readFileSync(configPath, 'utf8')).toBe(configAfterFirst);
    expect(fs.readFileSync(soulPath, 'utf8')).toBe(soulAfterFirst);
  });

  it('--dry-run writes nothing', async () => {
    await applyHermesSetup({
      targetDir: tmpDir,
      projectName: 'test-project',
      endpoint: 'http://127.0.0.1:8001',
      apiKey: 'sk-test',
      dryRun: true,
      quiet: true,
    });

    expect(fs.existsSync(path.join(tmpDir, 'config.yaml'))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, 'SOUL.md'))).toBe(false);
  });

  it('HERMES_HOME env var resolves the install location', async () => {
    process.env.HERMES_HOME = tmpDir;
    await applyHermesSetup({
      projectName: 'test-project',
      endpoint: 'http://127.0.0.1:8001',
      quiet: true,
    });

    expect(fs.existsSync(path.join(tmpDir, 'config.yaml'))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, 'SOUL.md'))).toBe(true);
  });

  it('direct YAML path is exercised when Hermes CLI is unavailable', async () => {
    // The child_process mock at the top of this file makes every execSync throw,
    // which simulates a missing Hermes binary. A successful write to config.yaml
    // here means the YAML fallback was exercised.
    await applyHermesSetup({
      targetDir: tmpDir,
      projectName: 'test-project',
      endpoint: 'http://127.0.0.1:8001',
      quiet: true,
    });

    const parsed = parseYaml(fs.readFileSync(path.join(tmpDir, 'config.yaml'), 'utf8')) as {
      mcp_servers: Record<string, unknown>;
    };
    expect(parsed.mcp_servers.automem).toBeDefined();
    expect(parsed.mcp_servers.memory).toBeUndefined();
  });

  it('honors $AUTOMEM_API_URL and $AUTOMEM_API_KEY when no flags are passed', async () => {
    process.env.AUTOMEM_API_URL = 'https://example.automem.test';
    process.env.AUTOMEM_API_KEY = 'sk-from-env';

    await applyHermesSetup({
      targetDir: tmpDir,
      projectName: 'test-project',
      quiet: true,
    });

    const parsed = parseYaml(fs.readFileSync(path.join(tmpDir, 'config.yaml'), 'utf8')) as {
      mcp_servers: Record<string, { env: Record<string, string> }>;
    };
    expect(parsed.mcp_servers.automem.env.AUTOMEM_API_URL).toBe('https://example.automem.test');
    expect(parsed.mcp_servers.automem.env.AUTOMEM_API_KEY).toBe('sk-from-env');
  });

  it('preserves installed credentials on a re-run with no flags or env', async () => {
    // First install with an explicit remote endpoint + key.
    await applyHermesSetup({
      targetDir: tmpDir,
      projectName: 'test-project',
      endpoint: 'https://remote.automem.test',
      apiKey: 'sk-remote',
      quiet: true,
    });

    // Re-run with zero flags. beforeEach already cleared AUTOMEM_API_URL/KEY,
    // so without preservation the endpoint would collapse to the local default
    // and the key would be dropped.
    await applyHermesSetup({
      targetDir: tmpDir,
      projectName: 'test-project',
      quiet: true,
    });

    const parsed = parseYaml(fs.readFileSync(path.join(tmpDir, 'config.yaml'), 'utf8')) as {
      mcp_servers: Record<string, { env: Record<string, string> }>;
    };
    expect(parsed.mcp_servers.automem.env.AUTOMEM_API_URL).toBe('https://remote.automem.test');
    expect(parsed.mcp_servers.automem.env.AUTOMEM_API_KEY).toBe('sk-remote');
  });

  it('explicit flags override previously installed credentials', async () => {
    await applyHermesSetup({
      targetDir: tmpDir,
      projectName: 'test-project',
      endpoint: 'https://old.automem.test',
      apiKey: 'sk-old',
      quiet: true,
    });

    await applyHermesSetup({
      targetDir: tmpDir,
      projectName: 'test-project',
      endpoint: 'https://new.automem.test',
      apiKey: 'sk-new',
      quiet: true,
    });

    const parsed = parseYaml(fs.readFileSync(path.join(tmpDir, 'config.yaml'), 'utf8')) as {
      mcp_servers: Record<string, { env: Record<string, string> }>;
    };
    expect(parsed.mcp_servers.automem.env.AUTOMEM_API_URL).toBe('https://new.automem.test');
    expect(parsed.mcp_servers.automem.env.AUTOMEM_API_KEY).toBe('sk-new');
  });

  it('mcp re-run after a provider install recovers credentials from .env', async () => {
    // Provider mode writes credentials only to ~/.hermes/.env (no mcp_servers
    // entry), so the recovery path here exercises the .env reader.
    await applyHermesSetup({
      mode: 'provider',
      targetDir: tmpDir,
      projectName: 'test-project',
      endpoint: 'https://remote.automem.test',
      apiKey: 'sk-remote',
      quiet: true,
    });

    await applyHermesSetup({
      mode: 'mcp',
      targetDir: tmpDir,
      projectName: 'test-project',
      quiet: true,
    });

    const parsed = parseYaml(fs.readFileSync(path.join(tmpDir, 'config.yaml'), 'utf8')) as {
      mcp_servers: Record<string, { env: Record<string, string> }>;
    };
    expect(parsed.mcp_servers.automem.env.AUTOMEM_API_URL).toBe('https://remote.automem.test');
    expect(parsed.mcp_servers.automem.env.AUTOMEM_API_KEY).toBe('sk-remote');
  });

  it('provider mode installs the Hermes memory provider without MCP tools', async () => {
    await applyHermesSetup({
      mode: 'provider',
      targetDir: tmpDir,
      projectName: 'test-project',
      endpoint: 'https://example.automem.test',
      apiKey: 'sk-provider',
      quiet: true,
    });

    const parsed = parseYaml(fs.readFileSync(path.join(tmpDir, 'config.yaml'), 'utf8')) as {
      memory: { provider: string };
      mcp_servers?: Record<string, unknown>;
    };
    expect(parsed.memory.provider).toBe('automem');
    expect(parsed.mcp_servers?.automem).toBeUndefined();

    const pluginRoot = path.join(tmpDir, 'plugins', 'automem');
    expect(fs.readFileSync(path.join(pluginRoot, '__init__.py'), 'utf8')).toContain(
      'class AutoMemMemoryProvider'
    );
    expect(fs.readFileSync(path.join(pluginRoot, 'plugin.yaml'), 'utf8')).toContain(
      'name: automem'
    );
    expect(fs.readFileSync(path.join(pluginRoot, 'plugin.yaml'), 'utf8')).toContain(
      'kind: exclusive'
    );
    expect(fs.readFileSync(path.join(pluginRoot, 'cli.py'), 'utf8')).toContain('def register_cli');
    expect(fs.readFileSync(path.join(pluginRoot, 'cli.py'), 'utf8')).toContain('doctor');
    expect(fs.readFileSync(path.join(pluginRoot, 'automem_policy.py'), 'utf8')).toContain(
      'PREFERENCE_RECALL_LIMIT = 5'
    );
    expect(fs.readFileSync(path.join(tmpDir, '.env'), 'utf8')).toContain(
      'AUTOMEM_API_URL=https://example.automem.test'
    );
    expect(fs.readFileSync(path.join(tmpDir, '.env'), 'utf8')).toContain(
      'AUTOMEM_API_KEY=sk-provider'
    );
    expect(fs.readFileSync(path.join(tmpDir, '.env'), 'utf8')).not.toContain(
      'AUTOMEM_HERMES_PROVIDER_TOOLS=false'
    );

    const agents = fs.readFileSync(path.join(tmpDir, 'SOUL.md'), 'utf8');
    expect(agents).toContain('Provider-only mode');
    expect(agents).toContain('automem_recall_memory');
    expect(agents).not.toContain('mcp__automem__recall_memory');
  });

  it('mcp mode removes AutoMem provider state from a prior provider install', async () => {
    await applyHermesSetup({
      mode: 'provider',
      targetDir: tmpDir,
      projectName: 'test-project',
      endpoint: 'https://example.automem.test',
      apiKey: 'sk-provider',
      quiet: true,
    });

    await applyHermesSetup({
      mode: 'mcp',
      targetDir: tmpDir,
      projectName: 'test-project',
      endpoint: 'https://example.automem.test',
      apiKey: 'sk-mcp',
      quiet: true,
    });

    const parsed = parseYaml(fs.readFileSync(path.join(tmpDir, 'config.yaml'), 'utf8')) as {
      memory?: { provider?: string };
      mcp_servers: Record<string, unknown>;
    };
    expect(parsed.memory?.provider).not.toBe('automem');
    expect(parsed.mcp_servers.automem).toBeDefined();
    expect(parsed.mcp_servers.memory).toBeUndefined();
    expect(fs.readFileSync(path.join(tmpDir, '.env'), 'utf8')).not.toContain(
      'AUTOMEM_HERMES_PROVIDER_TOOLS=true'
    );
  });

  it('provider mode removes AutoMem MCP state from a prior MCP install', async () => {
    await applyHermesSetup({
      mode: 'mcp',
      targetDir: tmpDir,
      projectName: 'test-project',
      endpoint: 'https://example.automem.test',
      apiKey: 'sk-mcp',
      quiet: true,
    });

    await applyHermesSetup({
      mode: 'provider',
      targetDir: tmpDir,
      projectName: 'test-project',
      endpoint: 'https://example.automem.test',
      apiKey: 'sk-provider',
      quiet: true,
    });

    const parsed = parseYaml(fs.readFileSync(path.join(tmpDir, 'config.yaml'), 'utf8')) as {
      memory: { provider: string };
      mcp_servers?: Record<string, unknown>;
    };
    expect(parsed.memory.provider).toBe('automem');
    expect(parsed.mcp_servers?.automem).toBeUndefined();
    expect(parsed.mcp_servers?.memory).toBeUndefined();
  });

  it('both mode installs the provider and MCP entry', async () => {
    await applyHermesSetup({
      mode: 'both',
      targetDir: tmpDir,
      projectName: 'test-project',
      endpoint: 'http://127.0.0.1:8001',
      quiet: true,
    });

    const parsed = parseYaml(fs.readFileSync(path.join(tmpDir, 'config.yaml'), 'utf8')) as {
      memory: { provider: string };
      mcp_servers: Record<string, unknown>;
    };
    expect(parsed.memory.provider).toBe('automem');
    expect(parsed.mcp_servers.automem).toBeDefined();
    expect(fs.readFileSync(path.join(tmpDir, '.env'), 'utf8')).toContain(
      'AUTOMEM_HERMES_PROVIDER_TOOLS=false'
    );
    expect(
      fs.readFileSync(path.join(tmpDir, 'plugins', 'automem', '__init__.py'), 'utf8')
    ).toContain('AUTOMEM_HERMES_PROVIDER_TOOLS');

    const agents = fs.readFileSync(path.join(tmpDir, 'SOUL.md'), 'utf8');
    expect(agents).toContain('Both mode');
    expect(agents).toContain('mcp__automem__recall_memory');
    expect(agents).toContain('provider explicit tools are disabled');
    expect(agents).not.toMatch(/`automem_recall_memory`/);
  });

  it('appends the rules to an existing SOUL.md and keeps the persona intact', async () => {
    const soulPath = path.join(tmpDir, 'SOUL.md');
    const persona = '# Persona\n\nYou are a terse assistant.\n';
    fs.writeFileSync(soulPath, persona);

    const opts = {
      targetDir: tmpDir,
      projectName: 'test-project',
      endpoint: 'https://example.automem.test',
      quiet: true,
    };
    await applyHermesSetup(opts);
    const afterFirst = fs.readFileSync(soulPath, 'utf8');
    expect(afterFirst.startsWith(persona)).toBe(true);
    expect(afterFirst.match(/BEGIN AUTOMEM HERMES RULES/g)).toHaveLength(1);

    // A mode switch replaces the block in place: one block, persona untouched.
    await applyHermesSetup({ ...opts, mode: 'provider' });
    const afterSwitch = fs.readFileSync(soulPath, 'utf8');
    expect(afterSwitch.startsWith(persona)).toBe(true);
    expect(afterSwitch.match(/BEGIN AUTOMEM HERMES RULES/g)).toHaveLength(1);
    expect(afterSwitch).toContain('Provider-only mode');
    expect(afterSwitch).not.toContain('MCP-only mode');

    await applyHermesSetup({ ...opts, mode: 'provider' });
    expect(fs.readFileSync(soulPath, 'utf8')).toBe(afterSwitch);
  });

  const codexRules =
    '<!-- BEGIN AUTOMEM CODEX RULES -->\nactive\n<!-- END AUTOMEM CODEX RULES -->\n';

  it.skipIf(process.platform === 'win32')('ignores a loop at the legacy path', async () => {
    fs.symlinkSync('AGENTS.md', path.join(tmpDir, 'AGENTS.md'));
    await applyHermesSetup({ targetDir: tmpDir, quiet: true, endpoint: 'https://api.example' });
    expect(fs.readFileSync(path.join(tmpDir, 'SOUL.md'), 'utf8')).toContain(
      'BEGIN AUTOMEM HERMES RULES'
    );
  });

  it('migrates Codex rules through a hard link to the legacy file', async () => {
    const rulesPath = path.join(tmpDir, 'other.md');
    fs.writeFileSync(rulesPath, codexRules);
    fs.linkSync(rulesPath, path.join(tmpDir, 'AGENTS.md'));
    await applyHermesSetup({
      targetDir: tmpDir,
      rulesPath,
      quiet: true,
      endpoint: 'https://api.example',
    });
    expect(fs.readFileSync(rulesPath, 'utf8')).not.toContain('AUTOMEM CODEX RULES');
  });

  it('preserves a paragraph break across a removed block', async () => {
    const soul = path.join(tmpDir, 'SOUL.md');
    fs.writeFileSync(
      soul,
      'First.\n\n<!-- BEGIN AUTOMEM HERMES RULES -->\nold\n<!-- END AUTOMEM HERMES RULES -->\nSecond.\n'
    );
    await runUninstall({ platform: 'hermes', projectDir: tmpDir, yes: true, quiet: true });
    expect(fs.readFileSync(soul, 'utf8')).toBe('First.\n\nSecond.\n');
  });

  it.skipIf(process.platform === 'win32')(
    'keeps new rules when SOUL.md points to AGENTS.md',
    async () => {
      const soul = path.join(tmpDir, 'SOUL.md');
      fs.writeFileSync(path.join(tmpDir, 'AGENTS.md'), codexRules);
      fs.symlinkSync('AGENTS.md', soul);
      await applyHermesSetup({ targetDir: tmpDir, quiet: true, endpoint: 'https://api.example' });
      expect(fs.readFileSync(soul, 'utf8')).toContain('BEGIN AUTOMEM HERMES RULES');
      await runUninstall({ platform: 'hermes', projectDir: tmpDir, yes: true, quiet: true });
      expect(fs.readFileSync(soul, 'utf8')).toBe(codexRules);
    }
  );

  it('does not strip the new rules through a second name for the same file', async () => {
    const soul = path.join(tmpDir, 'SOUL.md');
    fs.writeFileSync(soul, '# Persona\n');
    fs.linkSync(soul, path.join(tmpDir, 'AGENTS.md'));
    await applyHermesSetup({ targetDir: tmpDir, quiet: true, endpoint: 'https://api.example' });
    expect(fs.readFileSync(soul, 'utf8')).toContain('BEGIN AUTOMEM HERMES RULES');
  });

  it.each(['SOUL.md', 'custom.md'])(
    'keeps Codex rules outside the legacy path in %s',
    async (file) => {
      const target = path.join(tmpDir, file);
      fs.writeFileSync(target, codexRules);
      await applyHermesSetup({
        targetDir: tmpDir,
        rulesPath: file === 'custom.md' ? target : undefined,
        quiet: true,
        endpoint: 'https://api.example',
      });
      expect(fs.readFileSync(target, 'utf8')).toContain(codexRules);
    }
  );

  it('leaves mixed legacy rules untouched if one marker is unpaired', async () => {
    const legacy = path.join(tmpDir, 'AGENTS.md');
    const original =
      '<!-- BEGIN AUTOMEM CODEX RULES -->\n<!-- BEGIN AUTOMEM HERMES RULES -->\nold\n<!-- END AUTOMEM HERMES RULES -->\n';
    fs.writeFileSync(legacy, original);
    await applyHermesSetup({ targetDir: tmpDir, quiet: true, endpoint: 'https://api.example' });
    expect(fs.readFileSync(legacy, 'utf8')).toBe(original);
  });

  it('migrates legacy rules out of <HERMES_HOME>/AGENTS.md', async () => {
    const legacyPath = path.join(tmpDir, 'AGENTS.md');
    fs.writeFileSync(
      legacyPath,
      [
        '# Existing Hermes Notes',
        '',
        '<!-- BEGIN AUTOMEM HERMES RULES -->',
        'Old rules Hermes never loaded.',
        '<!-- END AUTOMEM HERMES RULES -->',
        '',
        '<!-- BEGIN AUTOMEM CODEX RULES -->',
        'Stale Codex guidance says use mcp__memory__recall_memory.',
        '<!-- END AUTOMEM CODEX RULES -->',
        '',
        'Keep this unrelated note.',
        '',
      ].join('\n')
    );

    await applyHermesSetup({
      mode: 'provider',
      targetDir: tmpDir,
      projectName: 'test-project',
      endpoint: 'https://example.automem.test',
      quiet: true,
    });

    expect(fs.readFileSync(legacyPath, 'utf8')).toBe(
      '# Existing Hermes Notes\n\nKeep this unrelated note.\n'
    );
    const soul = fs.readFileSync(path.join(tmpDir, 'SOUL.md'), 'utf8');
    expect(soul).toContain('<!-- BEGIN AUTOMEM HERMES RULES -->');
    expect(soul).toContain('Provider-only mode');
    expect(soul).not.toContain('Old rules Hermes never loaded.');
  });

  it('removes a stale AutoMem Codex block from the legacy AGENTS.md on its own', async () => {
    const legacyPath = path.join(tmpDir, 'AGENTS.md');
    fs.writeFileSync(
      legacyPath,
      [
        '# Existing Hermes Notes',
        '',
        '<!-- BEGIN AUTOMEM CODEX RULES -->',
        'Stale Codex guidance says use mcp__memory__recall_memory.',
        '<!-- END AUTOMEM CODEX RULES -->',
        '',
      ].join('\n')
    );

    await applyHermesSetup({
      targetDir: tmpDir,
      projectName: 'test-project',
      endpoint: 'https://example.automem.test',
      quiet: true,
    });

    expect(fs.readFileSync(legacyPath, 'utf8')).toBe('# Existing Hermes Notes\n');
  });

  it('deletes a legacy AGENTS.md that held only the AutoMem block', async () => {
    const legacyPath = path.join(tmpDir, 'AGENTS.md');
    fs.writeFileSync(
      legacyPath,
      '<!-- BEGIN AUTOMEM HERMES RULES -->\nold\n<!-- END AUTOMEM HERMES RULES -->\n'
    );

    await applyHermesSetup({
      targetDir: tmpDir,
      projectName: 'test-project',
      endpoint: 'https://example.automem.test',
      quiet: true,
    });

    expect(fs.existsSync(legacyPath)).toBe(false);
    // The removed file is recoverable from its backup.
    expect(fs.readFileSync(`${legacyPath}.bak`, 'utf8')).toContain('old');
    expect(fs.readFileSync(path.join(tmpDir, 'SOUL.md'), 'utf8')).toContain(
      'BEGIN AUTOMEM HERMES RULES'
    );
  });

  it('leaves a legacy AGENTS.md with stray markers untouched', async () => {
    const legacyPath = path.join(tmpDir, 'AGENTS.md');
    const handWritten = '# Notes\n<!-- BEGIN AUTOMEM HERMES RULES -->\nhalf a block\n';
    fs.writeFileSync(legacyPath, handWritten);

    await applyHermesSetup({
      targetDir: tmpDir,
      projectName: 'test-project',
      endpoint: 'https://example.automem.test',
      quiet: true,
    });

    expect(fs.readFileSync(legacyPath, 'utf8')).toBe(handWritten);
    expect(fs.readFileSync(path.join(tmpDir, 'SOUL.md'), 'utf8')).toContain(
      'BEGIN AUTOMEM HERMES RULES'
    );
  });

  it('--rules pointing at the legacy AGENTS.md still writes there', async () => {
    const legacyPath = path.join(tmpDir, 'AGENTS.md');
    await applyHermesSetup({
      targetDir: tmpDir,
      rulesPath: legacyPath,
      projectName: 'test-project',
      endpoint: 'https://example.automem.test',
      quiet: true,
    });

    expect(fs.readFileSync(legacyPath, 'utf8')).toContain('BEGIN AUTOMEM HERMES RULES');
    expect(fs.existsSync(path.join(tmpDir, 'SOUL.md'))).toBe(false);
  });

  // Hermes carried the same defect the Grok PR filed three times: an inherited key was
  // written for whatever endpoint this run chose, with no check that the key was issued
  // for it. No finding named Hermes — it was found by sweeping the callers.
  describe('credential/endpoint pairing', () => {
    const readEntryEnv = (): Record<string, string> => {
      const parsed = parseYaml(fs.readFileSync(path.join(tmpDir, 'config.yaml'), 'utf8')) as {
        mcp_servers: { automem: { env: Record<string, string> } };
      };
      return parsed.mcp_servers.automem.env;
    };

    it('does not carry a shell key exported for a different endpoint', async () => {
      process.env.AUTOMEM_API_URL = 'https://shell.example.test';
      process.env.AUTOMEM_API_KEY = 'sk-shell';

      await applyHermesSetup({
        targetDir: tmpDir,
        endpoint: 'https://chosen.example.test',
        quiet: true,
        projectName: 'demo',
      });

      // Blank rather than absent — see buildAutoMemServerEntry.
      expect(readEntryEnv().AUTOMEM_API_KEY).toBe('');
    });

    it('reuses a shell key exported for the chosen endpoint', async () => {
      process.env.AUTOMEM_API_URL = 'https://chosen.example.test';
      process.env.AUTOMEM_API_KEY = 'sk-shell';

      await applyHermesSetup({ targetDir: tmpDir, quiet: true, projectName: 'demo' });

      expect(readEntryEnv().AUTOMEM_API_KEY).toBe('sk-shell');
    });

    it('does not carry the installed key to a different endpoint on re-run', async () => {
      await applyHermesSetup({
        targetDir: tmpDir,
        endpoint: 'https://first.example.test',
        apiKey: 'sk-first',
        quiet: true,
        projectName: 'demo',
      });

      await applyHermesSetup({
        targetDir: tmpDir,
        endpoint: 'https://second.example.test',
        quiet: true,
        projectName: 'demo',
      });

      const env = readEntryEnv();
      expect(env.AUTOMEM_API_URL).toBe('https://second.example.test');
      // Blank rather than absent — see buildAutoMemServerEntry.
      expect(env.AUTOMEM_API_KEY).toBe('');
      expect(env.AUTOMEM_API_TOKEN).toBe('');
    });

    it('preserves the installed key on a flagless re-run at the same endpoint', async () => {
      await applyHermesSetup({
        targetDir: tmpDir,
        endpoint: 'https://same.example.test',
        apiKey: 'sk-keep',
        quiet: true,
        projectName: 'demo',
      });

      await applyHermesSetup({ targetDir: tmpDir, quiet: true, projectName: 'demo' });

      const env = readEntryEnv();
      expect(env.AUTOMEM_API_URL).toBe('https://same.example.test');
      expect(env.AUTOMEM_API_KEY).toBe('sk-keep');
    });

    // mergeHermesEnvFile drops undefined updates so unrelated settings survive a
    // partial write — which meant an unresolved key left the previous one in place
    // while AUTOMEM_API_URL moved to the new host.
    it('removes the provider .env key when the endpoint changes', async () => {
      const envPath = path.join(tmpDir, '.env');
      await applyHermesSetup({
        targetDir: tmpDir,
        mode: 'provider',
        endpoint: 'https://host-a.example.test',
        apiKey: 'sk-host-a',
        quiet: true,
        projectName: 'demo',
      });
      expect(fs.readFileSync(envPath, 'utf8')).toContain('sk-host-a');

      await applyHermesSetup({
        targetDir: tmpDir,
        mode: 'provider',
        endpoint: 'https://host-b.example.test',
        quiet: true,
        projectName: 'demo',
      });

      const written = fs.readFileSync(envPath, 'utf8');
      expect(written).toContain('AUTOMEM_API_URL=https://host-b.example.test');
      expect(written).not.toContain('sk-host-a');
      expect(written).not.toMatch(/^AUTOMEM_API_KEY=/m);
      expect(written).not.toMatch(/^AUTOMEM_API_TOKEN=/m);
    });

    it('keeps the old .env in a private backup, and makes none when nothing changes', async () => {
      const envPath = path.join(tmpDir, '.env');
      const old = 'AUTOMEM_API_URL=https://a.example\nAUTOMEM_API_KEY=fake-old-key\nKEEP=1\n';
      fs.writeFileSync(envPath, old, { mode: 0o644 });
      const run = () =>
        applyHermesSetup({
          targetDir: tmpDir,
          mode: 'provider',
          endpoint: 'https://b.example',
          quiet: true,
          projectName: 'demo',
        });
      const backups = () => fs.readdirSync(tmpDir).filter((name) => name.startsWith('.env.'));
      await run();
      expect(backups()).toEqual(['.env.bak']);
      const backup = path.join(tmpDir, '.env.bak');
      expect(fs.readFileSync(backup, 'utf8')).toBe(old);
      if (process.platform !== 'win32') expect(fs.statSync(backup).mode & 0o777).toBe(0o600);
      const written = fs.readFileSync(envPath, 'utf8');
      fs.chmodSync(envPath, 0o644);
      await run();
      if (process.platform !== 'win32') expect(fs.statSync(envPath).mode & 0o777).toBe(0o600);
      expect(fs.readFileSync(envPath, 'utf8')).toBe(written);
      expect(backups()).toEqual(['.env.bak']);
    });

    it('keeps the provider .env key on a flagless re-run at the same endpoint', async () => {
      const envPath = path.join(tmpDir, '.env');
      await applyHermesSetup({
        targetDir: tmpDir,
        mode: 'provider',
        endpoint: 'https://same.example.test',
        apiKey: 'sk-keep',
        quiet: true,
        projectName: 'demo',
      });

      await applyHermesSetup({
        targetDir: tmpDir,
        mode: 'provider',
        quiet: true,
        projectName: 'demo',
      });

      const written = fs.readFileSync(envPath, 'utf8');
      expect(written).toContain('AUTOMEM_API_KEY=sk-keep');
      expect(written).toContain('AUTOMEM_API_URL=https://same.example.test');
    });

    it('removes an export-prefixed provider key when the endpoint changes', async () => {
      const envPath = path.join(tmpDir, '.env');
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.writeFileSync(
        envPath,
        'export AUTOMEM_API_URL=https://host-a.example.test\nexport AUTOMEM_API_KEY=sk-old\nKEEP=1\n'
      );

      await applyHermesSetup({
        targetDir: tmpDir,
        mode: 'provider',
        endpoint: 'https://host-b.example.test',
        quiet: true,
        projectName: 'demo',
      });

      const written = fs.readFileSync(envPath, 'utf8');
      expect(written).not.toContain('sk-old');
      expect(written).toContain('KEEP=1');
    });

    it('removes a legacy provider token when the endpoint changes', async () => {
      const envPath = path.join(tmpDir, '.env');
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.writeFileSync(
        envPath,
        'AUTOMEM_API_URL=https://host-a.example.test\nAUTOMEM_API_TOKEN=sk-legacy\nUNRELATED=keep\n'
      );

      await applyHermesSetup({
        targetDir: tmpDir,
        mode: 'provider',
        endpoint: 'https://host-b.example.test',
        quiet: true,
        projectName: 'demo',
      });

      const written = fs.readFileSync(envPath, 'utf8');
      expect(written).not.toContain('sk-legacy');
      expect(written).toContain('UNRELATED=keep');
    });

    // Switching to mcp mode uninstalls the provider but used to leave its dotenv
    // credentials behind. Hermes loads that file before MCP discovery, so the key for
    // the previous endpoint was inherited by a server pointed at the new one.
    it('clears provider dotenv credentials when switching to mcp mode', async () => {
      const envPath = path.join(tmpDir, '.env');
      await applyHermesSetup({
        targetDir: tmpDir,
        mode: 'provider',
        endpoint: 'https://host-a.example.test',
        apiKey: 'sk-host-a',
        quiet: true,
        projectName: 'demo',
      });
      expect(fs.readFileSync(envPath, 'utf8')).toContain('sk-host-a');

      await applyHermesSetup({
        targetDir: tmpDir,
        mode: 'mcp',
        endpoint: 'https://host-b.example.test',
        quiet: true,
        projectName: 'demo',
      });

      const written = fs.readFileSync(envPath, 'utf8');
      expect(written).not.toContain('sk-host-a');
      expect(written).not.toContain('https://host-a.example.test');
    });

    it('recovers a credential stored under the deprecated AUTOMEM_API_TOKEN alias', async () => {
      const configPath = path.join(tmpDir, 'config.yaml');
      fs.mkdirSync(tmpDir, { recursive: true });
      fs.writeFileSync(
        configPath,
        [
          'mcp_servers:',
          '  automem:',
          '    command: npx',
          '    args:',
          '      - -y',
          '      - "@verygoodplugins/mcp-automem"',
          '    env:',
          '      AUTOMEM_API_URL: https://legacy.example.test',
          '      AUTOMEM_API_TOKEN: sk-legacy',
          '',
        ].join('\n')
      );

      await applyHermesSetup({ targetDir: tmpDir, quiet: true, projectName: 'demo' });

      const env = readEntryEnv();
      expect(env.AUTOMEM_API_URL).toBe('https://legacy.example.test');
      expect(env.AUTOMEM_API_KEY).toBe('sk-legacy');
    });
  });

  // Two starts and one end: both markers are present and correctly ordered, so an
  // indexOf-based check calls the file well-formed and replaces from the first start
  // through the end — silently deleting the second marker and the user's notes.
  it('refuses when the rules file has two start markers and one end', async () => {
    const soulPath = path.join(tmpDir, 'SOUL.md');
    const handWritten = [
      '# Existing Hermes Rules',
      '<!-- BEGIN AUTOMEM HERMES RULES -->',
      'stale half-block',
      '<!-- BEGIN AUTOMEM HERMES RULES -->',
      'notes the user wrote between the markers',
      '<!-- END AUTOMEM HERMES RULES -->',
      '',
    ].join('\n');
    fs.writeFileSync(soulPath, handWritten);

    await expect(
      applyHermesSetup({
        targetDir: tmpDir,
        projectName: 'test-project',
        endpoint: 'https://example.automem.test',
        quiet: true,
      })
    ).rejects.toThrow(/found 2 start markers and 1 end marker/);

    expect(fs.readFileSync(soulPath, 'utf8')).toBe(handWritten);
  });

  // A rejected run must not leave Hermes half-reconfigured. Validation runs before the
  // MCP entry, the memory provider, the .env, and the provider files are touched, so a
  // failed mode switch really does leave the install as it was.
  it('writes nothing at all when the rules file is rejected', async () => {
    await applyHermesSetup({
      mode: 'both',
      targetDir: tmpDir,
      projectName: 'test-project',
      endpoint: 'https://live.example.test',
      apiKey: 'sk-live',
      quiet: true,
    });

    const configPath = path.join(tmpDir, 'config.yaml');
    const envPath = path.join(tmpDir, '.env');
    const providerPath = path.join(tmpDir, 'plugins', 'automem', '__init__.py');
    const soulPath = path.join(tmpDir, 'SOUL.md');
    const configBefore = fs.readFileSync(configPath, 'utf8');
    const envBefore = fs.readFileSync(envPath, 'utf8');
    const providerBefore = fs.readFileSync(providerPath, 'utf8');

    // Now break the rules file and re-run as a different mode against another host.
    const handWritten = [
      '# Notes',
      '<!-- BEGIN AUTOMEM HERMES RULES -->',
      'stale half-block',
      '<!-- BEGIN AUTOMEM HERMES RULES -->',
      'notes the user wrote between the markers',
      '<!-- END AUTOMEM HERMES RULES -->',
      '',
    ].join('\n');
    fs.writeFileSync(soulPath, handWritten);

    await expect(
      applyHermesSetup({
        mode: 'mcp',
        targetDir: tmpDir,
        projectName: 'test-project',
        endpoint: 'https://other.example.test',
        apiKey: 'sk-other',
        quiet: true,
      })
    ).rejects.toThrow(/found 2 start markers and 1 end marker/);

    expect(fs.readFileSync(configPath, 'utf8')).toBe(configBefore);
    expect(fs.readFileSync(envPath, 'utf8')).toBe(envBefore);
    expect(fs.readFileSync(providerPath, 'utf8')).toBe(providerBefore);
    expect(fs.readFileSync(soulPath, 'utf8')).toBe(handWritten);
    expect(configBefore).toContain('https://live.example.test');
    expect(configBefore).not.toContain('https://other.example.test');
  });

  it('refuses a one-sided Hermes marker instead of appending', async () => {
    const soulPath = path.join(tmpDir, 'SOUL.md');
    const handWritten = ['# Notes', '<!-- BEGIN AUTOMEM HERMES RULES -->', 'half a block', ''].join(
      '\n'
    );
    fs.writeFileSync(soulPath, handWritten);

    await expect(
      applyHermesSetup({
        targetDir: tmpDir,
        projectName: 'test-project',
        endpoint: 'https://example.automem.test',
        quiet: true,
      })
    ).rejects.toThrow(/without a matching/);

    expect(fs.readFileSync(soulPath, 'utf8')).toBe(handWritten);
  });

  // Dropping the legacy Codex block is a migration, not this run's responsibility. A
  // stray Codex marker must not block the Hermes install — the Codex block is simply
  // left alone, markers and all, for the user to sort out.
  it('leaves a legacy Codex block with a stray marker alone', async () => {
    const legacyPath = path.join(tmpDir, 'AGENTS.md');
    const handWritten = [
      '# Existing Hermes Rules',
      '',
      '<!-- BEGIN AUTOMEM CODEX RULES -->',
      'stale codex guidance',
      '<!-- BEGIN AUTOMEM CODEX RULES -->',
      'notes the user wrote between the markers',
      '<!-- END AUTOMEM CODEX RULES -->',
      '',
      'Keep this unrelated Hermes rule.',
      '',
    ].join('\n');
    fs.writeFileSync(legacyPath, handWritten);

    await applyHermesSetup({
      mode: 'provider',
      targetDir: tmpDir,
      projectName: 'test-project',
      endpoint: 'https://example.automem.test',
      quiet: true,
    });

    expect(fs.readFileSync(path.join(tmpDir, 'SOUL.md'), 'utf8')).toContain(
      '<!-- BEGIN AUTOMEM HERMES RULES -->'
    );
    // Nothing between the stray Codex markers was taken along with the migration.
    expect(fs.readFileSync(legacyPath, 'utf8')).toBe(handWritten);
  });
});

describe('hermes setup through the MCP bridge', () => {
  const oauth = { transport: 'remote', auth: 'oauth', mcpUrl: 'https://b.example/mcp' } as const;
  const header = { ...oauth, auth: 'header', token: 'fake-bridge-token' } as const;
  const local = {
    transport: 'stdio',
    apiUrl: 'https://api.example',
    apiKey: 'fake-rest-key',
  } as const;
  let home: string;
  let configPath: string;
  let envPath: string;
  const read = (file: string) => fs.readFileSync(file, 'utf8');
  const automem = () => parseYaml(read(configPath)).mcp_servers.automem;
  const setup = (options: Parameters<typeof applyHermesSetup>[0]) =>
    applyHermesSetup({ targetDir: home, quiet: true, ...options });

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-remote-'));
    configPath = path.join(home, 'config.yaml');
    envPath = path.join(home, '.env');
    for (const name of Object.keys(process.env)) {
      if (name.startsWith('AUTOMEM_')) vi.stubEnv(name, '');
    }
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('header mode references the token and stores it in .env', async () => {
    fs.writeFileSync(envPath, '# mine\nOTHER=1\n', { mode: 0o644 });
    expect(await setup({ mode: 'mcp', connection: header })).toEqual({ stepsToDo: [] });
    const entry = automem();
    expect(entry.url).toBe(header.mcpUrl);
    expect(entry.headers).toEqual({ 'X-API-Key': '${AUTOMEM_MCP_TOKEN}' });
    expect(entry.tools.include).toContain('recall_memory');
    expect(entry.tools.include).not.toContain('delete_memory');
    expect(entry.sampling).toEqual({ enabled: false });
    expect(read(envPath)).toContain('# mine');
    expect(parseDotenv(read(envPath))).toEqual({ OTHER: '1', AUTOMEM_MCP_TOKEN: header.token });
    if (process.platform !== 'win32') expect(fs.statSync(envPath).mode & 0o777).toBe(0o600);
  });

  it('OAuth in mcp mode writes the sign-in entry, no .env and the sign-in step', async () => {
    vi.stubEnv('AUTOMEM_API_KEY', 'fake-rest-key');
    const printed = vi.spyOn(console, 'log').mockImplementation(() => {});
    await setup({ mode: 'mcp', connection: oauth, quiet: false });
    expect(automem()).toMatchObject({ url: oauth.mcpUrl, auth: 'oauth' });
    expect(automem()).not.toHaveProperty('headers');
    expect(fs.existsSync(envPath)).toBe(false);
    const output = printed.mock.calls.join('\n');
    expect(output).toContain('hermes mcp login automem');
    expect(output).not.toMatch(/AUTOMEM_API_KEY|fake-/);
  });

  it('both mode keeps the REST key for the provider and out of config.yaml', async () => {
    await setup({ mode: 'mcp', connection: local });
    await setup({ mode: 'both', connection: oauth });
    expect(automem()).toMatchObject({ url: oauth.mcpUrl, auth: 'oauth' });
    expect(parseYaml(read(configPath)).memory.provider).toBe('automem');
    expect(read(configPath)).not.toContain('fake-rest-key');
    expect(parseDotenv(read(envPath))).toMatchObject({
      AUTOMEM_API_URL: local.apiUrl,
      AUTOMEM_API_KEY: local.apiKey,
    });
    expect(read(envPath)).not.toContain('AUTOMEM_MCP_TOKEN');
  });

  it('provider mode drops the bridge entry, its token and its record', async () => {
    await setup({ mode: 'both', connection: header, endpoint: local.apiUrl });
    await setup({ mode: 'provider', connection: local });
    expect(parseYaml(read(configPath)).mcp_servers.automem).toBeUndefined();
    expect(parseDotenv(read(envPath))).not.toHaveProperty('AUTOMEM_MCP_TOKEN');
    expect(fs.existsSync(path.join(home, 'automem'))).toBe(false);
  });

  it('puts the old token back when config.yaml cannot be written', async () => {
    await setup({ mode: 'mcp', connection: header });
    const before = [read(envPath), read(configPath)];
    const writeFile = fs.writeFileSync;
    vi.spyOn(fs, 'writeFileSync').mockImplementation((file, ...rest) => {
      if (file === configPath) throw new Error('disk full');
      return writeFile(file, ...rest);
    });
    const moved = { ...header, mcpUrl: 'https://next.example/mcp', token: 'fake-new-token' };
    await expect(setup({ mode: 'mcp', connection: moved })).rejects.toThrow('disk full');
    vi.restoreAllMocks();
    expect([read(envPath), read(configPath)]).toEqual(before);
    // The record still names the old address, so the entry is still ours.
    await setup({ mode: 'mcp', connection: moved });
    expect(automem().url).toBe(moved.mcpUrl);
  });

  describe('AUTOMEM_MCP_TOKEN in .env, which every server of the config can use', () => {
    const line = 'export AUTOMEM_MCP_TOKEN=fake-work-token\n';
    const work = {
      url: 'https://work.example/mcp',
      headers: { 'X-API-Key': '${AUTOMEM_MCP_TOKEN}' },
    };
    const seedWork = () => fs.writeFileSync(configPath, stringifyYaml({ mcp_servers: { work } }));
    const uninstall = () =>
      runUninstall({ platform: 'hermes', projectDir: home, yes: true, quiet: true });
    const token = () => parseDotenv(read(envPath)).AUTOMEM_MCP_TOKEN;

    it.each([
      ['a line with another value', () => fs.writeFileSync(envPath, line), 'Refusing to change'],
      ['another server that uses the name', seedWork, 'the MCP server "work"'],
    ])('stops for %s, and writes nothing', async (_case, seed, message) => {
      seed();
      const before = snapshot(home);
      const error = await setup({ mode: 'mcp', connection: header }).catch((e: Error) => e);
      expect(String(error)).toContain(message);
      expect(String(error)).toContain('Error: Refusing to ');
      expect(String(error)).not.toContain('fake-');
      expect(snapshot(home)).toEqual(before);
    });

    it('a preview, which does not read the token, does not guess', async () => {
      fs.writeFileSync(envPath, line);
      const before = snapshot(home);
      await setup({ connection: { ...header, token: PREVIEW_TOKEN }, dryRun: true });
      expect(snapshot(home)).toEqual(before);
    });

    it('never removes a line that the user wrote', async () => {
      seedWork();
      fs.writeFileSync(envPath, line);
      await setup({ mode: 'mcp', connection: oauth });
      await setup({ mode: 'mcp', connection: local });
      await uninstall();
      expect(read(envPath)).toBe(line);
    });

    it('says at uninstall that a line of the user stays', async () => {
      fs.writeFileSync(envPath, `AUTOMEM_MCP_TOKEN=${header.token}\n`);
      await setup({ mode: 'mcp', connection: header });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      await uninstall();
      expect(token()).toBe(header.token);
      expect(warn.mock.calls.join()).toContain('The installer did not write that line');
      expect(warn.mock.calls.join()).not.toContain(header.token);
      warn.mockRestore();
    });

    it('uses a line that already holds the token, and leaves it there', async () => {
      const own = `AUTOMEM_MCP_TOKEN=${header.token}\n`;
      fs.writeFileSync(envPath, own);
      await setup({ mode: 'mcp', connection: header });
      await setup({ mode: 'mcp', connection: oauth });
      expect(read(envPath)).toBe(own);
    });

    it('replaces and removes the line it wrote', async () => {
      await setup({ mode: 'mcp', connection: header });
      await setup({ mode: 'mcp', connection: { ...header, token: 'fake-second-token' } });
      expect(token()).toBe('fake-second-token');
      await setup({ mode: 'mcp', connection: oauth });
      expect(token()).toBeUndefined();
      await setup({ mode: 'mcp', connection: header });
      await uninstall();
      expect(token()).toBeUndefined();
    });

    // python-dotenv, which Hermes reads the file with, expands it in every kind of quotes.
    it('refuses a token that Hermes would change', async () => {
      const connection = { ...header, token: 'fake-${HOME}-token' };
      const error = await setup({ mode: 'mcp', connection }).catch((e: Error) => e);
      expect(String(error)).toContain('Refusing to save the token');
      expect(String(error)).not.toContain('fake-');
      expect(fs.readdirSync(home)).toEqual([]);
    });
  });

  it('refuses a foreign automem entry before it changes anything', async () => {
    fs.writeFileSync(
      configPath,
      'mcp_servers:\n  automem:\n    url: https://other.example/mcp\nmemory:\n  provider: automem\n'
    );
    fs.writeFileSync(envPath, 'AUTOMEM_API_KEY=fake-old-key\n');
    const before = [read(envPath), read(configPath)];
    await expect(setup({ mode: 'mcp', connection: header })).rejects.toThrow(
      'Refusing to overwrite mcp_servers.automem'
    );
    expect([read(envPath), read(configPath)]).toEqual(before);
    expect(fs.readdirSync(home).sort()).toEqual(['.env', 'config.yaml']);
  });

  it.skipIf(process.platform === 'win32')(
    'keeps every backup of a keyed config private',
    async () => {
      await setup({ mode: 'both', connection: local });
      fs.chmodSync(configPath, 0o644);
      await setup({ mode: 'mcp', connection: header });
      const backups = fs.readdirSync(home).filter((name) => name.startsWith('config.yaml.bak'));
      expect(backups.some((name) => read(path.join(home, name)).includes('fake-rest-key'))).toBe(
        true
      );
      for (const name of backups) {
        expect(fs.statSync(path.join(home, name)).mode & 0o777, name).toBe(0o600);
      }
    }
  );
});

describe('hermes command with the bridge flags', () => {
  let home: string;
  let bridge: FakeBridge;
  const config = () => fs.readFileSync(path.join(home, 'config.yaml'), 'utf8');
  const run = (...args: string[]) => runHermesSetup(['--dir', home, '--quiet', ...args]);

  beforeEach(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-flags-'));
    bridge = await startFakeBridge();
    for (const name of Object.keys(process.env)) {
      if (name.startsWith('AUTOMEM_')) vi.stubEnv(name, '');
    }
    vi.stubEnv('AUTOMEM_API_KEY', 'fake-rest-key');
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await bridge.close();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('registers the bridge with OAuth, and goes back to the local server that is named', async () => {
    await run('--mcp-url', bridge.mcpUrl);
    expect(parseYaml(config()).mcp_servers.automem).toMatchObject({
      url: bridge.mcpUrl,
      auth: 'oauth',
    });
    expect(config()).not.toContain('fake-rest-key');
    await run('--endpoint', 'https://api.example');
    expect(parseYaml(config()).mcp_servers.automem).toHaveProperty('command', 'npx');
    expect(config()).not.toContain(bridge.mcpUrl);
  });

  it('a mode that needs the API stops when no address is known, and else keeps the bridge', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    await run('--mcp-url', bridge.mcpUrl);
    const before = snapshot(home);
    for (const args of [
      ['--mode', 'both'],
      ['--mode', 'provider'],
      ['--transport', 'stdio'],
    ]) {
      await expect(run(...args)).rejects.toThrow('Set AUTOMEM_API_URL and AUTOMEM_API_KEY');
      expect(snapshot(home)).toEqual(before);
    }
    vi.stubEnv('AUTOMEM_API_URL', 'https://api.example');
    await run('--mode', 'both');
    expect(parseYaml(config())).toMatchObject({
      mcp_servers: { automem: { url: bridge.mcpUrl } },
      memory: { provider: 'automem' },
    });
    // Provider mode has no MCP server, so choosing it ends the bridge connection.
    await run('--mode', 'provider');
    expect(parseYaml(config()).mcp_servers?.automem).toBeUndefined();
    expect(fs.existsSync(path.join(home, 'automem'))).toBe(false);
    said.mockRestore();
  });

  it("provider mode keeps a remote automem server of the user's own", async () => {
    const own = { url: 'https://mine.example/mcp', headers: { Authorization: 'fake-own' } };
    fs.writeFileSync(
      path.join(home, 'config.yaml'),
      stringifyYaml({ mcp_servers: { automem: own } })
    );
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    await run('--mode', 'provider', '--endpoint', 'https://api.example');
    expect(parseYaml(config())).toMatchObject({
      mcp_servers: { automem: own },
      memory: { provider: 'automem' },
    });
    // Back to the default mode: that server is not known to be AutoMem, so the provider stays.
    await run();
    expect(parseYaml(config()).memory.provider).toBe('automem');
    expect(
      said.mock.calls.flat().filter((it) => /Left the remote MCP server/.test(it))
    ).toHaveLength(2);
    expect(said.mock.calls.join()).not.toContain('fake-own');
    said.mockRestore();
  });

  it('header mode reads the token from the environment and keeps it in .env', async () => {
    vi.stubEnv('AUTOMEM_MCP_TOKEN', 'fake-bridge-token');
    await run('--mcp-url', bridge.mcpUrl, '--auth', 'header');
    expect(config()).toContain('${AUTOMEM_MCP_TOKEN}');
    expect(config()).not.toContain('fake-bridge-token');
    expect(fs.readFileSync(path.join(home, '.env'), 'utf8')).toContain('fake-bridge-token');
    expect(JSON.stringify(bridge.requests)).not.toContain('fake-rest-key');
  });

  it('both mode gives the provider the REST key and the entry the bridge', async () => {
    const endpoint = 'https://api.example';
    await run('--mcp-url', bridge.mcpUrl, '--mode', 'both', '--endpoint', endpoint);
    expect(parseYaml(config()).mcp_servers.automem.url).toBe(bridge.mcpUrl);
    expect(parseDotenv(fs.readFileSync(path.join(home, '.env'), 'utf8'))).toMatchObject({
      AUTOMEM_API_URL: endpoint,
      AUTOMEM_API_KEY: 'fake-rest-key',
    });
  });

  it.each(['--help', '-h'])('%s prints the usage and does nothing else', async (flag) => {
    const printed = vi.spyOn(console, 'log').mockImplementation(() => {});
    await run('--mcp-url', bridge.mcpUrl, flag);
    expect(printed.mock.calls).toEqual([[HERMES_USAGE]]);
    printed.mockRestore();
    expect(HERMES_USAGE).toContain('--mode <mode>');
    expect(bridge.requests).toEqual([]);
    expect(fs.readdirSync(home)).toEqual([]);
  });

  it('refuses the flags in provider mode, and a bad URL, before it does anything', async () => {
    for (const flags of [
      ['--transport', 'remote'],
      ['--auth', 'header'],
      ['--mcp-url', bridge.mcpUrl],
    ]) {
      await expect(run('--mode', 'provider', ...flags)).rejects.toThrow(
        'Provider mode uses the REST API'
      );
    }
    const refused = run('--mcp-url', `${bridge.mcpUrl}?token=fake-url-secret`);
    await expect(refused).rejects.toThrow('--mcp-url');
    await expect(refused).rejects.not.toThrow('fake-url-secret');
    expect(bridge.requests).toEqual([]);
    expect(fs.readdirSync(home)).toEqual([]);
  });
});
