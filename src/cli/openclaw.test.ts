import { installedServerPackage } from '../server-package.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyOpenClawSetup,
  allowAutoMemTools,
  allowPluginWhenAllowlistExists,
  buildDefaultTags,
  buildMcporterConfig,
  buildPluginConfigEntry,
  buildSkillConfigEntry,
  disableBuiltInMemorySlot,
  disableMemoryCoreDreaming,
  disableSessionMemoryHook,
  enablePluginsCommand,
  enableSkipBootstrap,
  hasExplicitSkipBootstrap,
  hasOnboardingArtifacts,
  hydrateStartupProfile,
  isFreshOnboardingTarget,
  parseArgs,
  probeBootstrapBypass,
  redactConfigForOutput,
  replaceOpenClawMemorySystem,
  resolveApiKey,
  cleanOldAgentsBlock,
  OPENCLAW_RULES_END,
  OPENCLAW_RULES_START,
} from './openclaw.js';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { readAutoMemApiKeyFromEnv } from '../env.js';

describe('openclaw cli helpers', () => {
  it('parses the new openclaw flags with plugin defaults', () => {
    expect(parseArgs([])).toMatchObject({
      mode: 'plugin',
      scope: 'workspace',
    });

    expect(
      parseArgs([
        '--mode',
        'mcp',
        '--scope',
        'shared',
        '--plugin-source',
        '../local-plugin',
        '--name',
        'Project X',
        '--replace-memory',
      ])
    ).toMatchObject({
      mode: 'mcp',
      scope: 'shared',
      pluginSource: '../local-plugin',
      projectName: 'Project X',
      replaceMemory: true,
    });
  });

  it('rejects invalid mode values', () => {
    expect(() => parseArgs(['--mode', 'nope'])).toThrow(/invalid --mode/i);
  });

  it('builds default tags from project names', () => {
    expect(buildDefaultTags('@scope/My Cool Project')).toEqual(['my-cool-project']);
    expect(buildDefaultTags('')).toEqual([]);
    expect(buildDefaultTags('api')).toEqual([]);
  });

  it('redacts sensitive output recursively', () => {
    const redacted = redactConfigForOutput({
      apiKey: 'secret-value',
      nested: {
        AUTOMEM_API_TOKEN: 'other-secret',
      },
      safe: 'visible',
    });

    expect(redacted).toEqual({
      apiKey: '<redacted>',
      nested: {
        AUTOMEM_API_TOKEN: '<redacted>',
      },
      safe: 'visible',
    });
  });

  it('builds plugin config entries with sane defaults', () => {
    expect(
      buildPluginConfigEntry({
        endpoint: 'http://localhost:8001',
        apiKey: 'top-secret',
        defaultTags: ['project-x'],
        startupProfile: '- [Preference] Call me Jack.',
      })
    ).toEqual({
      enabled: true,
      config: {
        endpoint: 'http://localhost:8001',
        apiKey: 'top-secret',
        autoRecall: true,
        exposure: 'dm-only',
        defaultTags: ['project-x'],
        startupProfile: '- [Preference] Call me Jack.',
      },
    });
  });

  it('preserves existing plugin recall settings while updating endpoint and tags', () => {
    expect(
      buildPluginConfigEntry({
        existing: {
          config: {
            endpoint: 'http://old-endpoint',
            autoRecall: false,
            autoRecallLimit: 8,
            preferenceRecallLimit: 20,
            contextRecallLimit: 30,
            debugRecallLimit: 20,
            contextRecallWindowDays: 90,
            exposure: 'all',
          },
        },
        endpoint: 'http://localhost:8001',
        defaultTags: ['project-x'],
      })
    ).toEqual({
      enabled: true,
      config: {
        endpoint: 'http://localhost:8001',
        autoRecall: false,
        autoRecallLimit: 8,
        preferenceRecallLimit: 20,
        contextRecallLimit: 30,
        debugRecallLimit: 20,
        contextRecallWindowDays: 90,
        exposure: 'all',
        defaultTags: ['project-x'],
      },
    });
  });

  it('builds skill config entries with runtime env injection', () => {
    expect(
      buildSkillConfigEntry({
        endpoint: 'https://memory.example',
        apiKey: 'top-secret',
        defaultTags: ['project-x'],
      })
    ).toEqual({
      enabled: true,
      apiKey: 'top-secret',
      env: {
        AUTOMEM_API_URL: 'https://memory.example',
        AUTOMEM_DEFAULT_TAGS: 'project-x',
      },
    });
  });

  it('builds mcporter config without embedding secrets', () => {
    const config = buildMcporterConfig({
      existing: {
        imports: ['./shared.json'],
        mcpServers: {
          automem: {
            command: 'npx',
            args: ['@verygoodplugins/mcp-automem'],
            env: {
              AUTOMEM_API_KEY: 'should-not-survive',
            },
          },
          other: {
            command: 'uvx',
            args: ['something-else'],
          },
        },
      },
    });

    expect(config).toEqual({
      imports: ['./shared.json'],
      mcpServers: {
        automem: {
          description: 'AutoMem memory service',
          command: 'npx',
          args: ['-y', installedServerPackage],
        },
        other: {
          command: 'uvx',
          args: ['something-else'],
        },
      },
    });
  });

  it('enables the /plugins chat command', () => {
    const config = {};
    enablePluginsCommand(config as never);
    expect(config).toEqual({
      commands: {
        plugins: true,
      },
    });
  });

  it('can disable OpenClaw built-in memory components for AutoMem-only mode', () => {
    const config = {};
    replaceOpenClawMemorySystem(config as never, { mode: 'plugin', scope: 'shared' });
    expect(config).toEqual({
      plugins: {
        slots: {
          memory: 'none',
        },
        entries: {
          'memory-core': {
            config: {
              dreaming: {
                enabled: false,
              },
            },
          },
        },
      },
      hooks: {
        internal: {
          entries: {
            'session-memory': {
              enabled: false,
            },
          },
        },
      },
    });
  });

  it('updates individual memory-core compatibility helpers without clobbering siblings', () => {
    const config = {
      plugins: {
        slots: {
          contextEngine: 'legacy',
        },
        entries: {
          'memory-core': {
            enabled: true,
            config: {
              dreaming: {
                enabled: true,
                frequency: '0 3 * * *',
              },
            },
          },
        },
      },
      hooks: {
        internal: {
          entries: {
            'command-logger': {
              enabled: true,
            },
          },
        },
      },
    };

    disableBuiltInMemorySlot(config as never);
    disableSessionMemoryHook(config as never);
    disableMemoryCoreDreaming(config as never);

    expect(config).toEqual({
      plugins: {
        slots: {
          contextEngine: 'legacy',
          memory: 'none',
        },
        entries: {
          'memory-core': {
            enabled: true,
            config: {
              dreaming: {
                enabled: false,
                frequency: '0 3 * * *',
              },
            },
          },
        },
      },
      hooks: {
        internal: {
          entries: {
            'command-logger': {
              enabled: true,
            },
            'session-memory': {
              enabled: false,
            },
          },
        },
      },
    });
  });

  it('adds automem to plugins.allow when an allowlist already exists', () => {
    const config = {
      plugins: {
        allow: ['anthropic', 'brave'],
      },
    };

    allowPluginWhenAllowlistExists(config as never, 'automem');

    expect(config).toEqual({
      plugins: {
        allow: ['anthropic', 'brave', 'automem'],
      },
    });
  });

  it('does not create a new plugins.allow gate when one was not already configured', () => {
    const config = {
      plugins: {
        entries: {
          anthropic: { enabled: true },
        },
      },
    };

    allowPluginWhenAllowlistExists(config as never, 'automem');

    expect(config).toEqual({
      plugins: {
        entries: {
          anthropic: { enabled: true },
        },
      },
    });
  });

  it('adds AutoMem tool names to tools.alsoAllow for additive plugin installs', () => {
    const config = {};

    allowAutoMemTools(config as never);

    expect(config).toEqual({
      tools: {
        alsoAllow: [
          'automem_store_memory',
          'automem_recall_memory',
          'automem_update_memory',
          'automem_delete_memory',
          'automem_associate_memories',
          'automem_check_health',
        ],
      },
    });
  });

  it('preserves an existing restrictive tools.allow policy while deduping AutoMem tool names', () => {
    const config = {
      tools: {
        profile: 'coding',
        allow: ['bash', 'automem_recall_memory'],
      },
    };

    allowAutoMemTools(config as never);

    expect(config).toEqual({
      tools: {
        profile: 'coding',
        allow: [
          'bash',
          'automem_recall_memory',
          'automem_store_memory',
          'automem_update_memory',
          'automem_delete_memory',
          'automem_associate_memories',
          'automem_check_health',
        ],
      },
    });
  });

  it('migrates legacy AutoMem-only tools.allow entries into tools.alsoAllow', () => {
    const config = {
      tools: {
        profile: 'coding',
        allow: ['automem_recall_memory', 'automem_store_memory'],
      },
    };

    allowAutoMemTools(config as never);

    expect(config).toEqual({
      tools: {
        profile: 'coding',
        alsoAllow: [
          'automem_store_memory',
          'automem_recall_memory',
          'automem_update_memory',
          'automem_delete_memory',
          'automem_associate_memories',
          'automem_check_health',
        ],
      },
    });
  });

  it('detects fresh onboarding targets from empty workspaces', () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-openclaw-'));
    expect(hasOnboardingArtifacts(workspace)).toBe(false);
    expect(isFreshOnboardingTarget({}, workspace)).toBe(true);
    fs.rmSync(workspace, { recursive: true, force: true });
  });

  it('does not treat a workspace with onboarding files as fresh', () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-openclaw-'));
    fs.writeFileSync(path.join(workspace, 'USER.md'), 'Jack');
    expect(hasOnboardingArtifacts(workspace)).toBe(true);
    expect(isFreshOnboardingTarget({}, workspace)).toBe(false);
    fs.rmSync(workspace, { recursive: true, force: true });
  });

  it('preserves explicit skipBootstrap config', () => {
    const config = {
      agents: {
        defaults: {
          skipBootstrap: false,
        },
      },
    };

    expect(hasExplicitSkipBootstrap(config as never)).toBe(true);
    expect(isFreshOnboardingTarget(config as never, null)).toBe(false);
  });

  it('enables skipBootstrap on config when requested', () => {
    const config = {};
    enableSkipBootstrap(config as never);
    expect(config).toEqual({
      agents: {
        defaults: {
          skipBootstrap: true,
        },
      },
    });
  });

  it('skips bootstrap when AutoMem is healthy and non-empty', async () => {
    const probe = await probeBootstrapBypass({
      checkHealth: async () => ({
        status: 'healthy',
        backend: 'automem',
        statistics: {},
      }),
      recallMemory: async () => ({
        results: [{ id: 'mem-1', memory: { content: 'Known profile' } }],
        count: 1,
      }),
    });

    expect(probe).toMatchObject({
      shouldSkipBootstrap: true,
      healthStatus: 'healthy',
      memoryCount: 1,
    });
  });

  it('leaves bootstrap enabled when AutoMem is healthy but empty', async () => {
    const probe = await probeBootstrapBypass({
      checkHealth: async () => ({
        status: 'healthy',
        backend: 'automem',
        statistics: {},
      }),
      recallMemory: async () => ({
        results: [],
        count: 0,
      }),
    });

    expect(probe).toMatchObject({
      shouldSkipBootstrap: false,
      healthStatus: 'healthy',
      memoryCount: 0,
    });
  });

  it('leaves bootstrap enabled when AutoMem health fails', async () => {
    const probe = await probeBootstrapBypass({
      checkHealth: async () => ({
        status: 'error',
        backend: 'automem',
        statistics: {},
        error: 'down',
      }),
      recallMemory: async () => ({
        results: [{ id: 'mem-1', memory: { content: 'should not be read' } }],
        count: 1,
      }),
    });

    expect(probe).toMatchObject({
      shouldSkipBootstrap: false,
      healthStatus: 'error',
    });
  });

  it('hydrates a startup profile from recalled identity cues', async () => {
    const profile = await hydrateStartupProfile({
      checkHealth: async () => ({
        status: 'healthy',
        backend: 'automem',
        statistics: {},
      }),
      recallMemory: async () => ({
        results: [
          {
            id: 'profile-1',
            memory: {
              content: 'Call me Jack. Timezone Berlin. Keep it sharp and direct.',
              tags: ['profile', 'identity'],
              type: 'Preference',
            },
          },
        ],
        count: 1,
      }),
    });

    expect(profile).toContain('Call me Jack');
  });
});

describe('openclaw credential/endpoint pairing', () => {
  const ENDPOINT = 'https://chosen.example.test';
  const originalEnv = { ...process.env };

  afterEach(() => {
    for (const key of [
      'AUTOMEM_API_URL',
      'AUTOMEM_ENDPOINT',
      'AUTOMEM_API_KEY',
      'AUTOMEM_API_TOKEN',
    ]) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
  });

  it('takes --api-key over the environment', () => {
    process.env.AUTOMEM_API_URL = ENDPOINT;
    process.env.AUTOMEM_API_KEY = 'sk-env';
    expect(resolveApiKey({ apiKey: 'sk-flag' }, ENDPOINT)).toBe('sk-flag');
  });

  it('reuses a shell key exported for the chosen endpoint', () => {
    process.env.AUTOMEM_API_URL = ENDPOINT;
    process.env.AUTOMEM_API_KEY = 'sk-env';
    expect(resolveApiKey({}, ENDPOINT)).toBe('sk-env');
  });

  // OpenClaw reads no previously installed credential, so this is the only half that
  // applies to it — but it is the half that discloses a secret.
  it('does not carry a shell key exported for a different endpoint', () => {
    process.env.AUTOMEM_API_URL = 'https://elsewhere.example.test';
    process.env.AUTOMEM_API_KEY = 'sk-env';
    expect(resolveApiKey({}, ENDPOINT)).toBeUndefined();
  });

  it('keeps an unbound shell key', () => {
    delete process.env.AUTOMEM_API_URL;
    delete process.env.AUTOMEM_ENDPOINT;
    process.env.AUTOMEM_API_KEY = 'sk-env';
    expect(resolveApiKey({}, ENDPOINT)).toBe('sk-env');
  });
});

// The resolver correctly returned undefined for a mismatched endpoint, but these
// builders then put the stored key straight back — and `...existingConfig` copied it
// forward even before the explicit fallback ran.
describe('openclaw stored-key pairing in config builders', () => {
  it('drops a plugin key stored for a different endpoint', () => {
    const entry = buildPluginConfigEntry({
      existing: { config: { endpoint: 'https://host-a.test', apiKey: 'sk-host-a' } },
      endpoint: 'https://host-b.test',
      defaultTags: [],
    });
    const config = entry.config as Record<string, unknown>;
    expect(config.endpoint).toBe('https://host-b.test');
    expect(config.apiKey).toBeUndefined();
    expect(JSON.stringify(entry)).not.toContain('sk-host-a');
  });

  it('keeps a plugin key stored for the same endpoint', () => {
    const entry = buildPluginConfigEntry({
      existing: { config: { endpoint: 'https://same.test/', apiKey: 'sk-same' } },
      endpoint: 'https://same.test',
      defaultTags: [],
    });
    expect((entry.config as Record<string, unknown>).apiKey).toBe('sk-same');
  });

  it('lets an explicit key win over a mismatched stored one', () => {
    const entry = buildPluginConfigEntry({
      existing: { config: { endpoint: 'https://host-a.test', apiKey: 'sk-host-a' } },
      endpoint: 'https://host-b.test',
      apiKey: 'sk-explicit',
      defaultTags: [],
    });
    expect((entry.config as Record<string, unknown>).apiKey).toBe('sk-explicit');
  });

  it('preserves unrelated plugin config while dropping the stale key', () => {
    const entry = buildPluginConfigEntry({
      existing: {
        config: {
          endpoint: 'https://host-a.test',
          apiKey: 'sk-host-a',
          autoRecall: false,
          autoRecallLimit: 7,
          exposure: 'all',
        },
      },
      endpoint: 'https://host-b.test',
      defaultTags: [],
    });
    const config = entry.config as Record<string, unknown>;
    expect(config.apiKey).toBeUndefined();
    expect(config.autoRecall).toBe(false);
    expect(config.autoRecallLimit).toBe(7);
    expect(config.exposure).toBe('all');
  });

  it('drops a skill key stored for a different endpoint', () => {
    const entry = buildSkillConfigEntry({
      existing: { apiKey: 'sk-host-a', env: { AUTOMEM_API_URL: 'https://host-a.test' } },
      endpoint: 'https://host-b.test',
      defaultTags: [],
    });
    expect(entry.apiKey).toBeUndefined();
    expect(JSON.stringify(entry)).not.toContain('sk-host-a');
  });

  // An entry written before the AUTOMEM_ENDPOINT -> AUTOMEM_API_URL rename still names
  // its endpoint. Reading only the canonical name called a matching pair unpaired and
  // deleted the key out of a working authenticated install.
  // Pre-#77 installs wrote the credential INSIDE the env block, next to the legacy
  // endpoint name — the same object literal set both. Guarding only the top-level
  // apiKey let `...existingEnv` carry that copy forward while the endpoint names
  // beside it were rewritten to the new host.
  it('drops an env-block key stored for a different endpoint', () => {
    const entry = buildSkillConfigEntry({
      existing: { env: { AUTOMEM_ENDPOINT: 'https://host-a.test', AUTOMEM_API_KEY: 'sk-host-a' } },
      endpoint: 'https://host-b.test',
      defaultTags: [],
    });
    expect(JSON.stringify(entry)).not.toContain('sk-host-a');
    // Blank, not absent: this env block is layered over the host's own, so an absent
    // name lets a shell-exported key pass through to the repointed server.
    expect((entry.env as Record<string, unknown>).AUTOMEM_API_KEY).toBe('');
    expect((entry.env as Record<string, unknown>).AUTOMEM_API_TOKEN).toBe('');
  });

  // The boundary itself: OpenClaw layers this env over its own for the skill's curl
  // commands and the mcporter subprocess, so a rejected key must be shadowed, not
  // merely removed. Same treatment as the Grok and Hermes entries.
  it('shadows a rejected key so an inherited one cannot reach the repointed server', () => {
    const entry = buildSkillConfigEntry({
      existing: { apiKey: 'sk-host-a', env: { AUTOMEM_API_URL: 'https://host-a.test' } },
      endpoint: 'https://host-b.test',
      defaultTags: [],
    });
    const env = entry.env as Record<string, string>;
    const childEnv = {
      AUTOMEM_API_URL: 'https://host-a.test',
      AUTOMEM_API_KEY: 'sk-inherited',
      ...env,
    };
    expect(childEnv.AUTOMEM_API_URL).toBe('https://host-b.test');
    expect(readAutoMemApiKeyFromEnv(childEnv)).toBeUndefined();
  });

  it('shadows an inherited legacy token too', () => {
    const entry = buildSkillConfigEntry({
      existing: { apiKey: 'sk-host-a', env: { AUTOMEM_API_URL: 'https://host-a.test' } },
      endpoint: 'https://host-b.test',
      defaultTags: [],
    });
    const childEnv = {
      AUTOMEM_API_TOKEN: 'sk-inherited-legacy',
      ...(entry.env as Record<string, string>),
    };
    expect(readAutoMemApiKeyFromEnv(childEnv)).toBeUndefined();
  });

  it('drops an env-block legacy token stored for a different endpoint', () => {
    const entry = buildSkillConfigEntry({
      existing: {
        env: { AUTOMEM_API_URL: 'https://host-a.test', AUTOMEM_API_TOKEN: 'sk-legacy' },
      },
      endpoint: 'https://host-b.test',
      defaultTags: [],
    });
    expect(JSON.stringify(entry)).not.toContain('sk-legacy');
  });

  it('keeps and syncs an env-block key when the endpoint is unchanged', () => {
    const entry = buildSkillConfigEntry({
      existing: { env: { AUTOMEM_API_URL: 'https://same.test', AUTOMEM_API_KEY: 'sk-same' } },
      endpoint: 'https://same.test',
      defaultTags: [],
    });
    expect((entry.env as Record<string, unknown>).AUTOMEM_API_KEY).toBe('sk-same');
    expect(entry.apiKey).toBe('sk-same');
  });

  it('does not introduce an env-block key where none existed', () => {
    const entry = buildSkillConfigEntry({
      existing: { env: { AUTOMEM_API_URL: 'https://same.test' } },
      endpoint: 'https://same.test',
      apiKey: 'sk-new',
      defaultTags: [],
    });
    // A resolved key lives in the top-level field; no env copy is introduced.
    expect((entry.env as Record<string, unknown>).AUTOMEM_API_KEY).toBeUndefined();
    expect(entry.apiKey).toBe('sk-new');
  });

  it('keeps a skill key paired via the deprecated AUTOMEM_ENDPOINT alias', () => {
    const entry = buildSkillConfigEntry({
      existing: { apiKey: 'sk-legacy', env: { AUTOMEM_ENDPOINT: 'https://same.test' } },
      endpoint: 'https://same.test',
      defaultTags: [],
    });
    expect(entry.apiKey).toBe('sk-legacy');
  });

  it('still drops a legacy-aliased key when the endpoint actually changed', () => {
    const entry = buildSkillConfigEntry({
      existing: { apiKey: 'sk-host-a', env: { AUTOMEM_ENDPOINT: 'https://host-a.test' } },
      endpoint: 'https://host-b.test',
      defaultTags: [],
    });
    expect(entry.apiKey).toBeUndefined();
  });

  // The spread carried a pre-rename alias forward untouched, leaving it naming the old
  // host after an endpoint change.
  it('keeps a pre-existing AUTOMEM_ENDPOINT in sync with the new endpoint', () => {
    const entry = buildSkillConfigEntry({
      existing: { env: { AUTOMEM_ENDPOINT: 'https://host-a.test' } },
      endpoint: 'https://host-b.test',
      defaultTags: [],
    });
    const env = entry.env as Record<string, unknown>;
    expect(env.AUTOMEM_API_URL).toBe('https://host-b.test');
    expect(env.AUTOMEM_ENDPOINT).toBe('https://host-b.test');
  });

  it('does not add the deprecated alias to an entry that does not use it', () => {
    const entry = buildSkillConfigEntry({
      existing: { env: { AUTOMEM_API_URL: 'https://host-a.test' } },
      endpoint: 'https://host-b.test',
      defaultTags: [],
    });
    expect(entry.env as Record<string, unknown>).not.toHaveProperty('AUTOMEM_ENDPOINT');
  });

  it('keeps a skill key stored for the same endpoint', () => {
    const entry = buildSkillConfigEntry({
      existing: { apiKey: 'sk-same', env: { AUTOMEM_API_URL: 'https://same.test' } },
      endpoint: 'https://same.test',
      defaultTags: [],
    });
    expect(entry.apiKey).toBe('sk-same');
  });
});

describe('cleanOldAgentsBlock', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openclaw-agents-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const setupOptions = { mode: 'plugin', scope: 'workspace', quiet: true } as const;

  it('removes a well-formed legacy block and keeps the surrounding content', () => {
    const agentsPath = path.join(tmpDir, 'AGENTS.md');
    fs.writeFileSync(
      agentsPath,
      [
        '# Workspace notes',
        '',
        OPENCLAW_RULES_START,
        'stale automem guidance',
        OPENCLAW_RULES_END,
        '',
        '# Keep this',
        '',
      ].join('\n')
    );

    expect(cleanOldAgentsBlock(tmpDir, setupOptions)).toBe(true);

    const content = fs.readFileSync(agentsPath, 'utf8');
    expect(content).toBe('# Workspace notes\n\n# Keep this\n');
  });

  it('reports nothing to do when the file has no AutoMem markers', () => {
    const agentsPath = path.join(tmpDir, 'AGENTS.md');
    fs.writeFileSync(agentsPath, '# Workspace notes\n');

    expect(cleanOldAgentsBlock(tmpDir, setupOptions)).toBe(false);
    expect(fs.readFileSync(agentsPath, 'utf8')).toBe('# Workspace notes\n');
  });

  // Stripping walks from a start to the *next* end, so on two starts and one end it
  // takes the second marker and everything the user wrote between them.
  it('leaves the file alone when it has two start markers and one end', () => {
    const agentsPath = path.join(tmpDir, 'AGENTS.md');
    const handWritten = [
      '# Workspace notes',
      OPENCLAW_RULES_START,
      'stale half-block',
      OPENCLAW_RULES_START,
      'notes the user wrote between the markers',
      OPENCLAW_RULES_END,
      '',
    ].join('\n');
    fs.writeFileSync(agentsPath, handWritten);

    const warnings: string[] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => void warnings.push(args.join(' '));
    try {
      expect(cleanOldAgentsBlock(tmpDir, setupOptions)).toBe(false);
    } finally {
      console.warn = originalWarn;
    }

    expect(fs.readFileSync(agentsPath, 'utf8')).toBe(handWritten);
    expect(warnings.join('\n')).toMatch(/found 2 start markers and 1 end marker/);
  });

  it('leaves the file alone when the end marker precedes the start marker', () => {
    const agentsPath = path.join(tmpDir, 'AGENTS.md');
    const handWritten = [
      '# Workspace notes',
      OPENCLAW_RULES_END,
      'user content',
      OPENCLAW_RULES_START,
      '',
    ].join('\n');
    fs.writeFileSync(agentsPath, handWritten);

    const warnings: string[] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => void warnings.push(args.join(' '));
    try {
      expect(cleanOldAgentsBlock(tmpDir, setupOptions)).toBe(false);
    } finally {
      console.warn = originalWarn;
    }

    expect(fs.readFileSync(agentsPath, 'utf8')).toBe(handWritten);
    expect(warnings.join('\n')).toMatch(/precedes/);
  });

  it('writes nothing in dry-run mode', () => {
    const agentsPath = path.join(tmpDir, 'AGENTS.md');
    const original = [OPENCLAW_RULES_START, 'stale', OPENCLAW_RULES_END, ''].join('\n');
    fs.writeFileSync(agentsPath, original);

    expect(cleanOldAgentsBlock(tmpDir, { ...setupOptions, dryRun: true })).toBe(true);
    expect(fs.readFileSync(agentsPath, 'utf8')).toBe(original);
  });
});

// A shell script stands in for OpenClaw.
describe.skipIf(process.platform === 'win32')('the approval of the plugin in OpenClaw', () => {
  const SETTING = 'plugins.entries.automem.hooks.allowConversationAccess';
  let home: string;
  let notes: string[];
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-openclaw-approve-'));
    fs.mkdirSync(path.join(home, '.openclaw'));
    vi.spyOn(os, 'homedir').mockReturnValue(home);
    vi.stubEnv('PATH', `${home}${path.delimiter}${process.env.PATH}`);
    vi.stubGlobal('fetch', async () => Response.json({ status: 'healthy', results: [] }));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    fs.rmSync(home, { recursive: true, force: true });
  });

  /** The commands that change something in an OpenClaw with these answers. */
  async function changes(
    answers: { help?: string; inspect?: string; failing?: string },
    hooks?: object
  ) {
    const calls = path.join(home, 'calls');
    fs.writeFileSync(
      path.join(home, 'openclaw'),
      `#!/bin/sh
case "$*" in
  ${answers.failing ?? 'nothing'}*) exit 1 ;;
  *--help) echo '${answers.help ?? ''}' ;;
  *inspect*) echo '${answers.inspect ?? ''}' ;;
  *) echo "$*" >> '${calls}' ;;
esac
`,
      { mode: 0o755 }
    );
    const config = { plugins: { entries: { automem: { hooks } } } };
    fs.writeFileSync(path.join(home, '.openclaw', 'openclaw.json'), JSON.stringify(config));
    notes = await applyOpenClawSetup({
      ...{ mode: 'plugin', scope: 'shared', pluginSource: '/plugin', quiet: true },
      endpoint: 'https://api.example',
    });
    return fs.readFileSync(calls, 'utf8').trim().split('\n');
  }

  it('is given with the flag only when OpenClaw knows it', async () => {
    expect(await changes({ help: '--accept-capabilities  Accept' })).toEqual([
      'plugins install /plugin --force --accept-capabilities',
    ]);
    fs.rmSync(path.join(home, 'calls'));
    expect(await changes({ help: '--force  Confirm' })).toEqual([
      'plugins install /plugin --force',
    ]);
  });

  it('includes reading the conversation when OpenClaw blocks the hook for it', async () => {
    const inspect = `{"diagnostics":[{"message":"hook blocked: must set ${SETTING}=true"}]}`;
    expect(await changes({ inspect })).toEqual([
      'plugins install /plugin --force',
      `config set ${SETTING} true`,
    ]);
    expect(notes).toEqual([]);
    // The user has refused it.
    fs.rmSync(path.join(home, 'calls'));
    expect(await changes({ inspect }, { allowConversationAccess: false })).toEqual([
      'plugins install /plugin --force',
    ]);
    expect(notes).toEqual([]);
  });

  it.each([
    ['the check', 'plugins\\ inspect', 'openclaw plugins inspect automem --runtime'],
    ['the setting', 'config\\ set', `openclaw config set ${SETTING} true`],
  ])('tells the user, also when quiet, that %s failed', async (_name, failing, command) => {
    await changes({ inspect: `must set ${SETTING}=true`, failing });
    expect(notes).toEqual([expect.stringContaining(command)]);
  });
});
