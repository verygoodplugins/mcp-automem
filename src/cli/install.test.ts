import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import { parse as parseDotenvForTest } from 'dotenv';
import os from 'os';
import path from 'path';
import {
  AGENT_CLIENTS,
  DEFAULT_AGENT_CLIENTS,
  InstallError,
  LocalDockerPortConflict,
  buildInstallPlan,
  clientsWithBlockingFailures,
  defaultInstallTarget,
  ensureDockerInstalled,
  ensureDockerRunning,
  pinLocalInstallOptions,
  claudeCodePluginOutcome,
  claudePluginConfigureArgs,
  claudePluginInstallArgs,
  claudePluginMarketplaceAddArgs,
  claudePluginOptionsInput,
  defaultPluginCommand,
  detectInstallEnvironment,
  formatEnvValue,
  formatInstallError,
  cloudNotReadyError,
  localHealthTimeoutError,
  localHealthRecoveryHint,
  installClaudeCodePlugin,
  manualFixHint,
  parseInstallArgs,
  prepareLocalServer,
  renderInstallPlan,
  dryRunApplyHint,
  equivalentInstallCommand,
  localRetryHasExplicitApiKey,
  shouldUseNonInteractivePreview,
  updateExistingLocalServer,
  validateInstallPrerequisites,
  verifyAutoMemEndpoint,
  waitForAutoMemEndpoint,
  waitForLocalServer,
  localApiExitedError,
  localSetupError,
  fitToColumns,
  LOCAL_SERVER_WAIT_MS,
  unusedEnvNote,
  writeProjectEnv,
  type ResolvedInstallOptions,
} from './install.js';
import type { ClientConnections } from './client-connections.js';
import { API_KEY_PROMPT_CAPTION } from './cloud/installer-bridge.js';
import {
  readServerEnv,
  waitForDocker,
  type ApiContainerProbe,
  type CapturedCommand,
  type DockerStatus,
} from './local-docker.js';

/** A Docker with no volume of an earlier install; keeps tests off the developer's own. */
const noVolumes: CapturedCommand = () => ({ ok: false, stdout: '' });

describe('guided install helpers', () => {
  it('plans Codex files in CODEX_HOME when it is configured', () => {
    const environment = detectInstallEnvironment({
      homeDir: '/home/tester',
      cwd: '/project',
      env: { CODEX_HOME: '/custom/codex' },
      pathExists: () => false,
      commandExists: () => true,
    });
    const plan = buildInstallPlan({
      options: {
        target: 'existing',
        endpoint: 'https://memory.example',
        clients: ['codex'],
        hermesMode: 'mcp',
        claudeCodeMode: 'plugin',
        cursorMode: 'plugin',
        dryRun: true,
        yes: true,
        noAgentInstall: false,
      },
      environment,
    });
    expect(plan.actions.find((action) => action.client === 'codex')?.paths).toEqual([
      '/project/AGENTS.md',
      '/custom/codex/config.toml',
      '/custom/codex/automem/connection.json',
    ]);
  });
  it('parses env defaults and CLI overrides', () => {
    const parsed = parseInstallArgs(
      [
        '--target',
        'existing',
        '--clients',
        'codex,cursor',
        '--endpoint',
        'https://memory.example',
        '--api-key',
        'sk-test',
        '--local-dir',
        '/tmp/automem-server',
        '--hermes-mode',
        'both',
        '--dry-run',
        '--yes',
        '--no-agent-install',
      ],
      {
        AUTOMEM_INSTALL_TARGET: 'cloud',
        AUTOMEM_CLIENTS: 'hermes',
        AUTOMEM_API_URL: 'https://env.example',
        AUTOMEM_API_KEY: 'env-key',
        AUTOMEM_LOCAL_DIR: '/env/local',
        AUTOMEM_HERMES_MODE: 'provider',
      }
    );

    expect(parsed).toEqual({
      target: 'existing',
      clients: ['codex', 'cursor'],
      endpoint: 'https://memory.example',
      apiKey: 'sk-test',
      localDir: '/tmp/automem-server',
      hermesMode: 'both',
      claudeCodeMode: 'plugin',
      cursorMode: 'plugin',
      dryRun: true,
      yes: true,
      noAgentInstall: true,
      endpointFromFlag: true,
      apiKeyFromFlag: true,
    });
  });

  it('reads AUTOMEM_API_KEY from the environment when no --api-key flag is given (the curl|sh path)', () => {
    // Regression guard for the website install path. public/install.sh deliberately
    // does NOT map AUTOMEM_API_KEY to a --api-key CLI flag — that would leak the token
    // via process args (`ps`) and the stage-4 `npx … $*` echo. The token instead flows
    // through the environment, which parseInstallArgs reads here. install-surface.test.mjs
    // asserts the complementary half (install.sh contains no --api-key). Together they lock
    // the contract: credentials reach the installer via env, never argv.
    expect(parseInstallArgs([], { AUTOMEM_API_KEY: 'env-secret' }).apiKey).toBe('env-secret');
    // Legacy fallback to AUTOMEM_API_TOKEN when AUTOMEM_API_KEY is absent.
    expect(parseInstallArgs([], { AUTOMEM_API_TOKEN: 'tok-secret' }).apiKey).toBe('tok-secret');
    // No key anywhere → undefined (an unauthenticated install, e.g. local self-host).
    expect(parseInstallArgs([], {}).apiKey).toBeUndefined();
    // An explicit --api-key flag still wins over the environment.
    expect(
      parseInstallArgs(['--api-key', 'flag-key'], { AUTOMEM_API_KEY: 'env-secret' }).apiKey
    ).toBe('flag-key');
  });

  it('does not forward an environment key to a different --endpoint', () => {
    // The per-host installers receive this as an *explicit* apiKey, which bypasses their
    // own endpoint-pairing checks — so the pairing has to hold here. An inherited key
    // belongs to the endpoint it was exported alongside.
    const parsed = parseInstallArgs(['--endpoint', 'https://new.example'], {
      AUTOMEM_API_URL: 'https://old.example',
      AUTOMEM_API_KEY: 'env-secret',
    });
    expect(parsed.endpoint).toBe('https://new.example');
    expect(parsed.apiKey).toBeUndefined();

    // Same host spelled with a trailing slash is the same host; the key still applies.
    expect(
      parseInstallArgs(['--endpoint', 'https://old.example/'], {
        AUTOMEM_API_URL: 'https://old.example',
        AUTOMEM_API_KEY: 'env-secret',
      }).apiKey
    ).toBe('env-secret');

    // An explicit --api-key is the operator naming the credential for this run.
    expect(
      parseInstallArgs(['--endpoint', 'https://new.example', '--api-key', 'flag-key'], {
        AUTOMEM_API_URL: 'https://old.example',
        AUTOMEM_API_KEY: 'env-secret',
      }).apiKey
    ).toBe('flag-key');

    // No exported endpoint means the key is not bound to one — the curl|sh path.
    expect(
      parseInstallArgs(['--endpoint', 'https://new.example'], { AUTOMEM_API_KEY: 'env-secret' })
        .apiKey
    ).toBe('env-secret');
  });

  it('rejects unknown install targets and clients', () => {
    expect(() => parseInstallArgs(['--target', 'serverless'])).toThrow(/invalid install target/i);
    expect(() => parseInstallArgs(['--clients', 'codex,nope'])).toThrow(/invalid AutoMem client/i);
    expect(() => parseInstallArgs(['--hermes-mode', 'legacy'])).toThrow(
      /invalid Hermes install mode/i
    );
  });

  it('parses the cloud provider from the flag and the environment', () => {
    expect(parseInstallArgs(['--cloud-provider', 'instapods']).cloudProvider).toBe('instapods');
    expect(parseInstallArgs([], { AUTOMEM_CLOUD_PROVIDER: 'railway' }).cloudProvider).toBe(
      'railway'
    );
    expect(parseInstallArgs(['--cloud-provider', 'other']).cloudProvider).toBe('other');
    expect(() => parseInstallArgs(['--cloud-provider', 'aws'])).toThrow(/invalid cloud provider/i);
  });

  it('parses the connection flags, with a space or an equals sign', () => {
    const expected = {
      transport: 'remote',
      auth: 'header',
      mcpUrl: 'https://b.example/mcp',
      mcpUrlFromFlag: true,
    };
    const flags = [
      ['--transport', 'remote'],
      ['--auth', 'header'],
      ['--mcp-url', 'https://b.example'],
    ];
    expect(parseInstallArgs(flags.flat(), {})).toMatchObject(expected);
    expect(
      parseInstallArgs(
        flags.map((pair) => pair.join('=')),
        {}
      )
    ).toMatchObject(expected);
    expect(() => parseInstallArgs(['--mcp-url'], {})).toThrow('--mcp-url requires a value');
    expect(() => parseInstallArgs(['--transport', 'ftp'], {})).toThrow(/--transport/);
    expect(parseInstallArgs([], { AUTOMEM_MCP_URL: 'https://b.example/mcp' }).mcpUrlFromFlag).toBe(
      false
    );
  });

  it.each([
    ['--token', 'fake-bridge-token'],
    ['--mcp-token', 'fake-bridge-token'],
    ['--token=fake-bridge-token'],
    ['--mcp-token=fake-bridge-token'],
  ])('refuses a bridge token on the command line: %s', (...args) => {
    const parse = () => parseInstallArgs(args, {});
    expect(parse).toThrow(/AUTOMEM_MCP_TOKEN/);
    expect(parse).not.toThrow(/fake-bridge-token/);
  });

  it('plans the InstaPods cloud target as a cost-disclosing provision step', () => {
    const plan = buildInstallPlan({
      options: {
        target: 'cloud',
        cloudProvider: 'instapods',
        clients: [],
        hermesMode: 'mcp',
        claudeCodeMode: 'plugin',
        dryRun: false,
        yes: true,
        noAgentInstall: true,
      },
      environment: detectInstallEnvironment({
        homeDir: '/Users/tester',
        cwd: '/repo/project',
        commandExists: () => true,
        pathExists: () => true,
      }),
    });

    const provision = plan.actions.find((action) => action.kind === 'provision-cloud');
    expect(provision).toBeDefined();
    expect(provision?.detail).toMatch(/instapods/i);
    expect(provision?.detail).toMatch(/\$15\/mo/);
    expect(provision?.detail).toMatch(/paste|setup page/i);
    // Endpoint is unknown until apply provisions it, so there's no verify step yet.
    expect(plan.actions.some((action) => action.kind === 'verify-endpoint')).toBe(false);
  });

  it('plans the Railway cloud target as a guided provision step (no manual paste)', () => {
    const plan = buildInstallPlan({
      options: {
        target: 'cloud',
        cloudProvider: 'railway',
        clients: [],
        hermesMode: 'mcp',
        claudeCodeMode: 'plugin',
        dryRun: false,
        yes: true,
        noAgentInstall: true,
      },
      environment: detectInstallEnvironment({
        homeDir: '/Users/tester',
        cwd: '/repo/project',
        commandExists: () => true,
        pathExists: () => true,
      }),
    });

    const provision = plan.actions.find((action) => action.kind === 'provision-cloud');
    expect(provision).toBeDefined();
    expect(provision?.detail).toMatch(/railway/i);
    // Endpoint is provisioned during apply, so no manual paste and no verify yet.
    expect(plan.actions.some((action) => action.kind === 'manual-step')).toBe(false);
    expect(plan.actions.some((action) => action.kind === 'verify-endpoint')).toBe(false);
  });

  it('treats the cloud "other" provider like an existing endpoint (paste up front, no provision step)', () => {
    const plan = buildInstallPlan({
      options: {
        target: 'cloud',
        cloudProvider: 'other',
        clients: [],
        endpoint: 'https://already-deployed.example',
        apiKey: 'sk-existing',
        hermesMode: 'mcp',
        claudeCodeMode: 'plugin',
        dryRun: false,
        yes: true,
        noAgentInstall: true,
      },
      environment: detectInstallEnvironment({
        homeDir: '/Users/tester',
        cwd: '/repo/project',
        commandExists: () => true,
        pathExists: () => true,
      }),
    });

    // Credentials were pasted up front, so there's no provision step — it verifies
    // and writes .env just like the existing-endpoint flow.
    expect(plan.actions.some((action) => action.kind === 'provision-cloud')).toBe(false);
    expect(plan.actions.some((action) => action.kind === 'verify-endpoint')).toBe(true);
    expect(plan.actions.some((action) => action.kind === 'write-env')).toBe(true);
  });

  it.each([undefined, 'fake-plan-key'])('plans the recall check with key %s', (apiKey) => {
    const plan = buildInstallPlan({
      options: {
        target: 'existing',
        clients: [],
        endpoint: 'https://memory.example',
        apiKey,
        hermesMode: 'mcp',
        claudeCodeMode: 'plugin',
        dryRun: true,
        yes: false,
        noAgentInstall: true,
      },
      environment: detectInstallEnvironment({
        homeDir: '/Users/tester',
        cwd: '/repo/project',
        env: {},
        commandExists: () => true,
        pathExists: () => true,
      }),
    });
    const verify = plan.actions.find((action) => action.kind === 'verify-endpoint');
    expect(verify?.detail).toBe(
      `Check https://memory.example/health and a recall${apiKey ? ' with your API key' : ''}.`
    );
    expect(verify?.command).toContain('https://memory.example/recall?limit=1');
    expect(renderInstallPlan(plan)).toContain(apiKey ? '+ recall with key' : '+ recall');
    expect(JSON.stringify(plan.actions)).not.toContain('fake-plan-key');
  });

  it('treats an explicit cloud endpoint as already provisioned, regardless of provider flag', () => {
    const plan = buildInstallPlan({
      options: {
        target: 'cloud',
        cloudProvider: 'railway',
        clients: [],
        endpoint: 'https://already-deployed.example',
        apiKey: 'sk-existing',
        hermesMode: 'mcp',
        claudeCodeMode: 'plugin',
        dryRun: false,
        yes: true,
        noAgentInstall: true,
      },
      environment: detectInstallEnvironment({
        homeDir: '/Users/tester',
        cwd: '/repo/project',
        commandExists: () => true,
        pathExists: () => true,
      }),
    });

    expect(plan.actions.some((action) => action.kind === 'provision-cloud')).toBe(false);
    expect(plan.actions.some((action) => action.kind === 'verify-endpoint')).toBe(true);
    expect(plan.endpoint).toBe('https://already-deployed.example');
  });

  it('detects supported agents and local prerequisites', () => {
    const homeDir = '/Users/tester';
    const cwd = '/repo/project';
    const existing = new Set([
      path.join(homeDir, '.codex'),
      path.join(homeDir, '.claude'),
      path.join(homeDir, '.cursor'),
      path.join(homeDir, '.hermes'),
    ]);

    const environment = detectInstallEnvironment({
      homeDir,
      cwd,
      platform: 'darwin',
      commandExists: (command) => ['node', 'npm', 'docker'].includes(command),
      pathExists: (filePath) => existing.has(filePath),
    });

    expect(environment.platform).toBe('darwin');
    expect(environment.prerequisites).toMatchObject({
      node: true,
      npm: true,
      docker: true,
    });
    expect(environment.detectedClients.map((client) => client.client)).toEqual([
      'codex',
      'claude-code',
      'cursor',
      'hermes',
    ]);
  });

  it('pre-checks every detected client (Hermes included), not just the defaults', () => {
    const homeDir = '/Users/tester';
    const environment = detectInstallEnvironment({
      homeDir,
      cwd: '/repo/project',
      platform: 'darwin',
      commandExists: () => true,
      pathExists: (filePath) => filePath === path.join(homeDir, '.hermes'),
    });
    const detected = new Set(environment.detectedClients.map((client) => client.client));

    // The multiselect pre-checks AGENT_CLIENTS ∩ detected — Hermes must survive it.
    const preChecked = AGENT_CLIENTS.filter((client) => detected.has(client));
    expect(preChecked).toContain('hermes');
    // The old defaults-only filter would have dropped it (the bug being fixed).
    expect(DEFAULT_AGENT_CLIENTS.filter((client) => detected.has(client))).not.toContain('hermes');
  });

  it('pre-checks Grok when ~/.grok is detected (opt-in, not a blind --yes default)', () => {
    const homeDir = '/Users/tester';
    const environment = detectInstallEnvironment({
      homeDir,
      cwd: '/repo/project',
      platform: 'darwin',
      commandExists: () => true,
      pathExists: (filePath) => filePath === path.join(homeDir, '.grok'),
    });
    const detected = new Set(environment.detectedClients.map((client) => client.client));
    expect(detected.has('grok')).toBe(true);
    expect(AGENT_CLIENTS.filter((client) => detected.has(client))).toContain('grok');
    expect(DEFAULT_AGENT_CLIENTS.filter((client) => detected.has(client))).not.toContain('grok');
  });

  it('quotes .env values only when they would break dotenv parsing', () => {
    // Plain url-safe values pass through unquoted.
    expect(formatEnvValue('https://automem.example')).toBe('https://automem.example');
    expect(formatEnvValue('sk_live_abc123')).toBe('sk_live_abc123');
    // Whitespace, #, and quotes force quoting (with embedded quotes/backslashes escaped).
    expect(formatEnvValue('has space')).toBe('"has space"');
    expect(formatEnvValue('a#b')).toBe('"a#b"');
    expect(formatEnvValue('with"quote')).toBe('"with\\"quote"');
    expect(formatEnvValue('')).toBe('""');
  });

  it('gives a manual-fix command for every agent client', () => {
    for (const client of AGENT_CLIENTS) {
      const hint = manualFixHint(client);
      expect(hint.length).toBeGreaterThan(0);
      // Each hint names a runnable recovery command.
      expect(hint).toMatch(/npx @verygoodplugins\/mcp-automem@latest (install|openclaw) /);
    }
  });

  it('builds an exact dry-run review plan for an existing endpoint', () => {
    const homeDir = '/Users/tester';
    const cwd = '/repo/project';
    const plan = buildInstallPlan({
      options: {
        target: 'existing',
        clients: ['codex', 'claude-code'],
        endpoint: 'https://memory.example',
        hermesMode: 'mcp',
        apiKey: 'sk-test',
        dryRun: true,
        yes: false,
        noAgentInstall: false,
      },
      environment: detectInstallEnvironment({
        homeDir,
        cwd,
        env: {},
        commandExists: () => true,
        pathExists: () => true,
      }),
    });

    expect(plan.target).toBe('existing');
    expect(plan.endpoint).toBe('https://memory.example');
    expect(plan.requiresReview).toBe(true);
    expect(plan.actions.map((action) => action.kind)).toEqual([
      'verify-endpoint',
      'write-env',
      'install-agent',
      'install-agent',
    ]);
    const codexPaths = plan.actions.find((action) => action.client === 'codex')?.paths;
    expect(codexPaths).toEqual([
      path.join(cwd, 'AGENTS.md'),
      path.join(homeDir, '.codex', 'config.toml'),
      path.join(homeDir, '.codex', 'automem', 'connection.json'),
    ]);
    expect(plan.actions.find((action) => action.client === 'claude-code')?.paths).toContain(
      path.join(homeDir, '.claude', 'settings.json')
    );
  });

  it('renders a compact branded review without exposing secrets', () => {
    const plan = buildInstallPlan({
      options: {
        target: 'existing',
        clients: [],
        endpoint: 'https://memory.example',
        hermesMode: 'mcp',
        apiKey: 'sk-test-secret',
        dryRun: false,
        yes: true,
        noAgentInstall: true,
      },
      environment: detectInstallEnvironment({
        homeDir: '/Users/tester',
        cwd: '/repo/project',
        commandExists: () => true,
        pathExists: () => false,
      }),
    });

    const rendered = renderInstallPlan(plan);

    expect(rendered).toContain('Install review');
    expect(rendered).toContain('Stages');
    expect(rendered).toContain('https://memory.example');
    expect(rendered).toContain('[verify]');
    expect(rendered).toContain('[write]');
    expect(rendered).toContain('backup');
    // Security: the key is only ever shown redacted, and the bearer curl command
    // (which embeds even the REDACTED token shape) is never rendered in the plan.
    expect(rendered).toContain('<redacted>');
    expect(rendered).not.toContain('curl -H');
    expect(rendered).not.toContain('sk-test-secret');
  });

  // A dry run renders the same path list as a real run, which reads like the
  // installer is about to edit those files (it even advertised .bak backups).
  // The review must say, at the point the paths are listed, that nothing is
  // written — and how to actually apply.
  it('marks a dry-run review as a preview that writes nothing', () => {
    const plan = buildInstallPlan({
      options: {
        target: 'existing',
        clients: ['grok'],
        endpoint: 'https://memory.example',
        hermesMode: 'mcp',
        dryRun: true,
        yes: false,
        noAgentInstall: false,
      },
      environment: detectInstallEnvironment({
        homeDir: '/Users/tester',
        cwd: '/repo/project',
        commandExists: () => true,
        pathExists: () => false,
      }),
    });

    expect(plan.dryRun).toBe(true);

    const rendered = renderInstallPlan(plan);

    // The paths are still listed (the point of a preview) ...
    expect(rendered).toContain('.grok/config.toml');
    // ... but the note under them must not promise backups of "changed" files,
    // because a dry run changes nothing.
    expect(rendered).toContain('dry run');
    expect(rendered).toContain('nothing is written');
    expect(rendered).not.toContain('each changed file keeps a .bak copy');
    // The plan render must stay flag-agnostic: which flag actually applies the
    // plan depends on TTY state the renderer cannot see (a headless re-run also
    // needs --yes). runGuidedInstall's closing status owns that instruction.
    expect(rendered).not.toContain('--dry-run');
    expect(rendered).not.toContain('--yes');
  });

  // The instruction that actually applies a previewed plan depends on TWO things
  // the renderer cannot see: where dry-run came from (flag vs AUTOMEM_DRY_RUN —
  // there is no flag to drop in the env case), and whether there is a TTY (a
  // headless re-run also needs --yes, or shouldUseNonInteractivePreview bounces
  // it straight back into preview).
  describe('dryRunApplyHint', () => {
    it('tells a TTY user with --dry-run to drop the flag', () => {
      const hint = dryRunApplyHint({ interactive: true, args: ['install', '--dry-run'], env: {} });
      expect(hint).toContain('--dry-run');
      expect(hint).not.toContain('--yes');
      expect(hint).not.toContain('AUTOMEM_DRY_RUN');
    });

    it('adds --yes for a headless run, which would otherwise re-enter preview', () => {
      const hint = dryRunApplyHint({ interactive: false, args: ['install', '--dry-run'], env: {} });
      expect(hint).toContain('--dry-run');
      expect(hint).toContain('--yes');
    });

    it('tells an env-driven dry run to unset AUTOMEM_DRY_RUN, not to drop a flag', () => {
      const hint = dryRunApplyHint({
        interactive: true,
        args: ['install'],
        env: { AUTOMEM_DRY_RUN: '1' },
      });
      expect(hint).toContain('AUTOMEM_DRY_RUN');
      // There is no --dry-run argument to remove in this case.
      expect(hint).not.toContain('--dry-run');
      // dotenv runs without `override`, so "unset it" alone would be wrong when
      // the value lives in ./.env — the hint must cover that source too.
      expect(hint).toContain('.env');
      expect(hint).toContain('AUTOMEM_DRY_RUN=0');
    });

    it('names both sources when the flag and the env var are both set', () => {
      const hint = dryRunApplyHint({
        interactive: false,
        args: ['install', '--dry-run'],
        env: { AUTOMEM_DRY_RUN: '1' },
      });
      expect(hint).toContain('--dry-run');
      expect(hint).toContain('AUTOMEM_DRY_RUN');
      expect(hint).toContain('--yes');
    });
  });

  // prepareLocalServer persists a reused-or-generated token to localDir/.env
  // BEFORE verify runs. A local retry command must never echo a placeholder
  // for that generated token — pasting it would overwrite the real persisted
  // value. Only an explicit user-supplied key is safe to echo.
  describe('localRetryHasExplicitApiKey', () => {
    it('is true when the user explicitly supplied a key', () => {
      expect(localRetryHasExplicitApiKey('sk-explicit')).toBe(true);
    });

    it('is false when no key was explicitly supplied (prepareLocalServer generates one)', () => {
      expect(localRetryHasExplicitApiKey(undefined)).toBe(false);
    });
  });

  it('a local retry command omits --api-key for a generated (non-explicit) key', () => {
    const cmd = equivalentInstallCommand({
      target: 'local',
      clients: ['codex'],
      hermesMode: 'mcp',
      localDir: '/Users/tester/.automem/server',
      apiKeyProvided: localRetryHasExplicitApiKey(undefined),
    });
    expect(cmd).not.toContain('--api-key');
  });

  it('a local retry command still echoes an explicit user-supplied key', () => {
    const cmd = equivalentInstallCommand({
      target: 'local',
      clients: ['codex'],
      hermesMode: 'mcp',
      localDir: '/Users/tester/.automem/server',
      apiKeyProvided: localRetryHasExplicitApiKey('sk-typed-by-user'),
    });
    expect(cmd).toContain('--api-key YOUR_KEY_HERE');
  });

  it('a local retry command omits --api-key when the key was inherited from the environment', () => {
    // pinLocalInstallOptions can keep an env-provided key; the retry command
    // must still omit --api-key so prepareLocalServer reuses localDir/.env
    // instead of writing the placeholder literal.
    const cmd = equivalentInstallCommand({
      target: 'local',
      clients: ['cursor'],
      localDir: '/Users/tester/.automem/server',
      yes: true,
      apiKeyProvided: false,
    });
    expect(cmd).not.toContain('--api-key');
  });

  // Both cancel-style endings (declined confirm, failed verify) hand the user
  // their answers back as a runnable command so six prompts of work never
  // evaporates. The command must reconstruct flags from resolved options and
  // must never echo a real API key.
  describe('equivalentInstallCommand', () => {
    it('reconstructs an existing-endpoint install with clients and modes', () => {
      const cmd = equivalentInstallCommand({
        target: 'existing',
        endpoint: 'https://memory.example',
        clients: ['claude-code', 'grok'],
        claudeCodeMode: 'plugin',
        hermesMode: 'mcp',
        apiKeyProvided: false,
      });
      expect(cmd).toBe(
        'npx @verygoodplugins/mcp-automem@latest install --target existing --endpoint https://memory.example --clients claude-code,grok --claude-code-mode plugin'
      );
    });

    it('names the api key as a placeholder, never a value', () => {
      const cmd = equivalentInstallCommand({
        target: 'existing',
        endpoint: 'https://memory.example',
        clients: [],
        hermesMode: 'mcp',
        apiKeyProvided: true,
      });
      // Shell-safe on purpose: '<your key>' would be parsed as redirections
      // when the printed command is pasted verbatim.
      expect(cmd).toContain('--api-key YOUR_KEY_HERE');
      expect(cmd).not.toMatch(/--api-key\s+(?!YOUR_KEY_HERE)\S/);
    });

    it('repeats a remote request only for tools, and asks for an address it does not know', () => {
      const command = (options: Partial<Parameters<typeof equivalentInstallCommand>[0]>) =>
        equivalentInstallCommand({
          target: 'existing',
          clients: ['codex'],
          transport: 'remote',
          apiKeyProvided: false,
          ...options,
        });
      expect(command({})).toContain('--transport remote --mcp-url YOUR_BRIDGE_URL --clients codex');
      const known = { mcpUrl: 'https://bridge.example/mcp', mcpUrlFromFlag: true };
      expect(command(known)).toContain('--mcp-url https://bridge.example/mcp');
      // Railway names the address of a new server itself.
      const railway = { target: 'cloud', cloudProvider: 'railway' } as const;
      expect(command(railway)).not.toContain('--mcp-url');
      expect(command({ ...known, clients: [] })).toBe(
        'npx @verygoodplugins/mcp-automem@latest install --target existing --no-agent-install'
      );
    });

    it('omits the endpoint for local targets (which reject --endpoint)', () => {
      const cmd = equivalentInstallCommand({
        target: 'local',
        endpoint: 'http://127.0.0.1:8001',
        clients: ['codex'],
        hermesMode: 'mcp',
        localDir: '/Users/tester/.automem/server',
        apiKeyProvided: false,
      });
      expect(cmd).not.toContain('--endpoint');
      expect(cmd).toContain('--local-dir /Users/tester/.automem/server');
    });

    it('preserves an explicitly empty client selection as --no-agent-install', () => {
      // clients [] with noAgentInstall unset means the user CONFIRMED zero
      // tools; omitting both flags would reopen the wizard (or restore the
      // headless default set) on re-run.
      const cmd = equivalentInstallCommand({
        target: 'existing',
        endpoint: 'https://memory.example',
        clients: [],
        hermesMode: 'mcp',
        apiKeyProvided: false,
      });
      expect(cmd).toContain('--no-agent-install');
      expect(cmd).not.toContain('--clients');
    });

    it('carries --yes so a headless retry actually applies instead of previewing', () => {
      const cmd = equivalentInstallCommand({
        target: 'existing',
        endpoint: 'https://memory.example',
        clients: ['grok'],
        hermesMode: 'mcp',
        yes: true,
        apiKeyProvided: false,
      });
      expect(cmd).toContain('--yes');
      const interactive = equivalentInstallCommand({
        target: 'existing',
        endpoint: 'https://memory.example',
        clients: ['grok'],
        hermesMode: 'mcp',
        yes: false,
        apiKeyProvided: false,
      });
      expect(interactive).not.toContain('--yes');
    });

    it('shell-quotes dynamic values so the printed command survives a paste', () => {
      const cmd = equivalentInstallCommand({
        target: 'local',
        clients: [],
        hermesMode: 'mcp',
        localDir: '/Users/me/AutoMem Server',
        apiKeyProvided: false,
      });
      expect(cmd).toContain("--local-dir '/Users/me/AutoMem Server'");

      const urlCmd = equivalentInstallCommand({
        target: 'existing',
        endpoint: 'https://memory.example/api?region=eu&tier=2',
        clients: [],
        hermesMode: 'mcp',
        apiKeyProvided: false,
      });
      // & would background the command and ? globs — the URL must be quoted.
      expect(urlCmd).toContain("--endpoint 'https://memory.example/api?region=eu&tier=2'");

      // Plain values stay unquoted for readability.
      const plain = equivalentInstallCommand({
        target: 'existing',
        endpoint: 'https://memory.example',
        clients: [],
        hermesMode: 'mcp',
        apiKeyProvided: false,
      });
      expect(plain).toContain('--endpoint https://memory.example');
      expect(plain).not.toContain("'");
    });

    it('carries the connection the user asked for, and no token', () => {
      const base = {
        target: 'existing' as const,
        clients: ['codex' as const],
        apiKeyProvided: false,
        mcpUrl: 'https://b.example/mcp',
      };
      const cmd = equivalentInstallCommand({
        ...base,
        transport: 'remote',
        auth: 'header',
        mcpUrlFromFlag: true,
      });
      expect(cmd).toContain('--transport remote --auth header --mcp-url https://b.example/mcp');
      expect(cmd).not.toMatch(/token/i);
      // The address of the environment on its own does not make a run remote.
      expect(equivalentInstallCommand({ ...base, mcpUrlFromFlag: false })).not.toContain('mcp-url');
      expect(equivalentInstallCommand({ ...base, auth: 'oauth', mcpUrlFromFlag: false })).toContain(
        '--auth oauth --mcp-url https://b.example/mcp'
      );
    });

    it('carries hermes mode only when hermes is selected, and cloud provider for cloud', () => {
      const cmd = equivalentInstallCommand({
        target: 'cloud',
        cloudProvider: 'railway',
        clients: ['hermes'],
        hermesMode: 'provider',
        apiKeyProvided: false,
      });
      expect(cmd).toContain('--cloud-provider railway');
      expect(cmd).toContain('--hermes-mode provider');
      expect(cmd).not.toContain('--claude-code-mode');
    });
  });

  it('keeps the backup note on a real (non-dry-run) review', () => {
    const plan = buildInstallPlan({
      options: {
        target: 'existing',
        clients: ['grok'],
        endpoint: 'https://memory.example',
        hermesMode: 'mcp',
        dryRun: false,
        yes: true,
        noAgentInstall: false,
      },
      environment: detectInstallEnvironment({
        homeDir: '/Users/tester',
        cwd: '/repo/project',
        commandExists: () => true,
        pathExists: () => false,
      }),
    });

    expect(plan.dryRun).toBe(false);
    const rendered = renderInstallPlan(plan);
    expect(rendered).toContain('each changed file keeps a .bak copy');
    expect(rendered).not.toContain('nothing is written');
  });

  it('defaults to all known clients when AUTOMEM_CLIENTS is omitted', () => {
    expect(parseInstallArgs([], {}).clients).toEqual([...DEFAULT_AGENT_CLIENTS]);
    expect(parseInstallArgs([], {}).clients).not.toContain('hermes');
    expect(parseInstallArgs([], {}).hermesMode).toBe('mcp');
  });

  it('keeps Hermes available only when explicitly requested', () => {
    expect(AGENT_CLIENTS).toContain('hermes');
    expect(parseInstallArgs(['--clients', 'hermes'], {}).clients).toEqual(['hermes']);
    expect(parseInstallArgs([], { AUTOMEM_CLIENTS: 'hermes' }).clients).toEqual(['hermes']);
  });

  it('keeps Grok available only when explicitly requested', () => {
    expect(AGENT_CLIENTS).toContain('grok');
    expect(parseInstallArgs([], {}).clients).not.toContain('grok');
    expect(parseInstallArgs(['--clients', 'grok'], {}).clients).toEqual(['grok']);
    expect(parseInstallArgs([], { AUTOMEM_CLIENTS: 'grok' }).clients).toEqual(['grok']);
  });

  it('plans Grok write surfaces as ~/.grok/config.toml and AGENTS.md', () => {
    const grokHome = '/tmp/grok-home';
    const plan = buildInstallPlan({
      options: {
        target: 'existing',
        clients: ['grok'],
        endpoint: 'https://memory.example',
        hermesMode: 'mcp',
        claudeCodeMode: 'plugin',
        dryRun: true,
        yes: false,
        noAgentInstall: false,
      },
      environment: detectInstallEnvironment({
        homeDir: '/Users/tester',
        cwd: '/repo/project',
        env: { GROK_HOME: grokHome },
        pathExists: () => false,
        commandExists: () => true,
      }),
    });
    const grokAction = plan.actions.find((action) => action.client === 'grok');
    expect(grokAction?.paths).toEqual([
      path.join(grokHome, 'config.toml'),
      path.join(grokHome, 'AGENTS.md'),
    ]);
  });

  it('defaults Claude Code to the plugin and parses the mode override', () => {
    expect(parseInstallArgs([], {}).claudeCodeMode).toBe('plugin');
    expect(parseInstallArgs(['--claude-code-mode', 'settings'], {}).claudeCodeMode).toBe(
      'settings'
    );
    expect(parseInstallArgs([], { AUTOMEM_CLAUDE_CODE_MODE: 'settings' }).claudeCodeMode).toBe(
      'settings'
    );
    expect(() => parseInstallArgs(['--claude-code-mode', 'nope'])).toThrow(
      /invalid Claude Code mode/i
    );
  });

  it('plans Claude Code as a plugin manual step when claude is not on PATH', () => {
    const homeDir = '/Users/tester';
    const cwd = '/repo/project';
    const plan = buildInstallPlan({
      options: {
        target: 'existing',
        clients: ['claude-code'],
        endpoint: 'https://memory.example',
        hermesMode: 'mcp',
        claudeCodeMode: 'plugin',
        dryRun: true,
        yes: false,
        noAgentInstall: false,
      },
      environment: detectInstallEnvironment({
        homeDir,
        cwd,
        // claude absent → the fallback path (printed /plugin commands). The
        // auto-install path (claude present) is covered separately.
        commandExists: (cmd) => cmd !== 'claude',
        pathExists: () => true,
      }),
    });

    const claudeAction = plan.actions.find((action) => action.client === 'claude-code');
    expect(claudeAction?.kind).toBe('manual-step');
    // Plugin mode writes only the allow rules that pre-approve the plugin's
    // memory tools — no hooks or scripts under ~/.claude.
    expect(claudeAction?.paths).toEqual([path.join(homeDir, '.claude', 'settings.json')]);
    expect(claudeAction?.commands).toEqual([
      '/plugin marketplace add verygoodplugins/mcp-automem',
      '/plugin install automem@verygoodplugins-mcp-automem',
    ]);
    const rendered = renderInstallPlan(plan);
    expect(rendered).toContain('/plugin install automem@verygoodplugins-mcp-automem');
  });

  it('plans Claude Code as a settings-level write when mode is settings', () => {
    const homeDir = '/Users/tester';
    const cwd = '/repo/project';
    const plan = buildInstallPlan({
      options: {
        target: 'existing',
        clients: ['claude-code'],
        endpoint: 'https://memory.example',
        hermesMode: 'mcp',
        claudeCodeMode: 'settings',
        dryRun: true,
        yes: false,
        noAgentInstall: false,
      },
      environment: detectInstallEnvironment({
        homeDir,
        cwd,
        commandExists: () => true,
        pathExists: () => true,
      }),
    });

    const claudeAction = plan.actions.find((action) => action.client === 'claude-code');
    expect(claudeAction?.kind).toBe('install-agent');
    expect(claudeAction?.paths).toContain(path.join(homeDir, '.claude', 'settings.json'));
    expect(claudeAction?.commands).toBeUndefined();
  });

  it('plans every Cursor configuration write in files mode', () => {
    const homeDir = '/Users/tester';
    const cwd = '/repo/project';
    const plan = buildInstallPlan({
      options: {
        target: 'existing',
        clients: ['cursor'],
        endpoint: 'https://memory.example',
        hermesMode: 'mcp',
        claudeCodeMode: 'plugin',
        cursorMode: 'files',
        dryRun: true,
        yes: false,
        noAgentInstall: false,
      },
      environment: detectInstallEnvironment({
        homeDir,
        cwd,
        commandExists: () => true,
        pathExists: () => true,
      }),
    });

    const cursorPaths = plan.actions.find((action) => action.client === 'cursor')?.paths;
    expect(cursorPaths).toEqual([
      path.join(homeDir, '.cursor', 'mcp.json'),
      path.join(cwd, '.cursor', 'rules', 'automem.mdc'),
      path.join(cwd, '.cursor', 'hooks.json'),
      path.join(cwd, '.cursor', 'hooks', 'automem-session-start.mjs'),
    ]);
  });

  it('defaults Cursor to the plugin and parses the mode override', () => {
    expect(parseInstallArgs([], {}).cursorMode).toBe('plugin');
    expect(parseInstallArgs(['--cursor-mode', 'files'], {}).cursorMode).toBe('files');
    expect(parseInstallArgs([], { AUTOMEM_CURSOR_MODE: 'files' }).cursorMode).toBe('files');
    expect(
      parseInstallArgs(['--cursor-mode', 'plugin'], { AUTOMEM_CURSOR_MODE: 'files' }).cursorMode
    ).toBe('plugin');
    expect(() => parseInstallArgs(['--cursor-mode', 'nope'])).toThrow(/invalid Cursor mode/i);
  });

  describe('plan with an MCP bridge', () => {
    const [homeDir, cwd, mcpUrl] = ['/Users/tester', '/repo/project', 'https://b.example/mcp'];
    const planFor = (connections: ClientConnections | 'pending', claude = true) =>
      buildInstallPlan({
        options: {
          target: connections === 'pending' ? 'local' : 'existing',
          clients: ['codex', 'claude-code', 'cursor', 'hermes', 'openclaw'],
          hermesMode: 'mcp',
          claudeCodeMode: 'plugin',
          cursorMode: 'plugin',
          mcpUrl,
          mcpUrlFromFlag: true,
          dryRun: true,
          yes: false,
        } as ResolvedInstallOptions,
        environment: detectInstallEnvironment({
          homeDir,
          cwd,
          env: {},
          commandExists: (command) => claude || command !== 'claude',
          pathExists: () => true,
        }),
        connections,
      });
    const header = {
      transport: 'remote',
      auth: 'header',
      mcpUrl,
      token: 'fake-bridge-token',
    } as const;
    const connections = (needsRest: boolean): ClientConnections => ({
      remote: new Map(
        (['codex', 'claude-code', 'cursor', 'hermes'] as const).map((c) => [c, header])
      ),
      notes: [],
      needsRest,
    });

    it('names each connection and the files of a remote one, but no token', () => {
      const plan = planFor(connections(true));
      const pathsOf = (client: string) =>
        plan.actions.find((action) => action.client === client)?.paths.map((p) => p.slice(1));
      expect(pathsOf('codex')).toContain('Users/tester/.codex/automem');
      expect(pathsOf('codex')).not.toContain('Users/tester/.codex/automem/connection.json');
      expect(pathsOf('hermes')).toContain('Users/tester/.hermes/.env');
      expect(pathsOf('cursor')).toHaveLength(1);
      const text = renderInstallPlan(plan);
      expect(text).toContain(`connection: MCP bridge at ${mcpUrl}, with your token`);
      expect(text).toContain('connection: local MCP server, with the AutoMem API');
      expect(text).toContain('Write AutoMem environment');
      expect(text).not.toContain('fake-bridge-token');
      expect(renderInstallPlan(planFor(connections(true), false))).toContain(
        '/plugin install automem-remote@'
      );
    });

    it('leaves the API and the .env out when no tool uses them', () => {
      const plan = planFor(connections(false));
      expect(plan.actions.map((action) => action.kind)).not.toContain('write-env');
      expect(renderInstallPlan(plan)).not.toMatch(/endpoint +not set|api key/);
    });

    it('says so when the choice waits for the server', () => {
      const text = renderInstallPlan(planFor('pending'));
      expect(text.match(/connection: chosen after the deployment is checked/g)).toHaveLength(4);
    });
  });

  describe('Cursor plugin mode plan', () => {
    const homeDir = '/Users/tester';
    const cwd = '/repo/project';
    const pluginDir = path.join(homeDir, '.cursor', 'plugins', 'local', 'automem');
    const fileInstallPaths = [
      path.join(homeDir, '.cursor', 'mcp.json'),
      path.join(cwd, '.cursor', 'rules', 'automem.mdc'),
    ];
    const environment = () =>
      detectInstallEnvironment({
        homeDir,
        cwd,
        commandExists: () => true,
        pathExists: () => true,
      });
    const options = (overrides: Record<string, unknown> = {}) =>
      ({
        target: 'existing',
        clients: ['cursor'],
        endpoint: 'https://memory.example',
        hermesMode: 'mcp',
        claudeCodeMode: 'plugin',
        cursorMode: 'plugin',
        dryRun: true,
        yes: false,
        noAgentInstall: false,
        ...overrides,
      }) as Parameters<typeof buildInstallPlan>[0]['options'];

    it('copies the local plugin and never plans the file-mode writes', () => {
      const plan = buildInstallPlan({ options: options(), environment: environment() });
      const cursorActions = plan.actions.filter((action) => action.client === 'cursor');

      expect(cursorActions.map((action) => action.kind)).toEqual(['install-agent']);
      expect(cursorActions[0].title).toMatch(/Cursor plugin/);
      expect(cursorActions[0].paths).toEqual([
        pluginDir,
        path.join(pluginDir, 'cursor', 'connection.json'),
      ]);
      const allPaths = plan.actions.flatMap((action) => action.paths);
      expect(allPaths).not.toContain(path.join(homeDir, '.cursor', 'mcp.json'));
      expect(allPaths).not.toContain(path.join(cwd, '.cursor', 'hooks.json'));

      const rendered = renderInstallPlan(plan);
      expect(rendered).toContain('.cursor/plugins/local/automem');
      expect(rendered).not.toContain('Customize → Automem → Configure');
      expect(rendered).not.toMatch(/restart cursor/i);
      expect(rendered).toContain('1 AI tool');
      expect(rendered).not.toContain('2 AI tools');
    });

    it('warns with the uninstall command when a file install is found and not removed', () => {
      const plan = buildInstallPlan({
        options: options({ yes: true, dryRun: false }),
        environment: environment(),
        cursorFileInstall: { paths: fileInstallPaths, remove: false },
      });
      const warning = plan.actions.find(
        (action) => action.client === 'cursor' && action.kind === 'manual-step' && action.commands
      );

      expect(warning?.title).toMatch(/twice/i);
      expect(warning?.commands?.[0]).toBe(
        'npx @verygoodplugins/mcp-automem@latest uninstall cursor'
      );
      // Nothing is removed silently: the found files are not planned as writes.
      expect(plan.actions.flatMap((action) => action.paths)).toEqual([
        path.join(cwd, '.env'),
        pluginDir,
        path.join(pluginDir, 'cursor', 'connection.json'),
      ]);
    });

    it('plans the removal when the user agreed to remove the file install', () => {
      const plan = buildInstallPlan({
        options: options({ dryRun: false }),
        environment: environment(),
        cursorFileInstall: { paths: fileInstallPaths, remove: true },
      });
      const removal = plan.actions.find(
        (action) => action.client === 'cursor' && /Remove/.test(action.title)
      );

      expect(removal?.kind).toBe('install-agent');
      expect(removal?.paths).toEqual(fileInstallPaths);
      expect(plan.actions.some((action) => action.commands?.length)).toBe(false);
    });

    it('tells the user to remove a project-level MCP registration by hand', () => {
      const projectMcp = path.join(cwd, '.cursor', 'mcp.json');
      const plan = buildInstallPlan({
        options: options({ dryRun: false }),
        environment: environment(),
        cursorFileInstall: { paths: [], remove: false, projectRegistrations: [projectMcp] },
      });
      const step = plan.actions.find(
        (action) => action.client === 'cursor' && /project/i.test(action.title)
      );

      expect(step?.kind).toBe('manual-step');
      expect(step?.detail).toContain(projectMcp);
      expect(step?.detail).toMatch(/by hand/);
      // The uninstall command does not touch project MCP files, so it is not offered here.
      expect(plan.actions.some((action) => action.commands?.length)).toBe(false);
      expect(plan.actions.flatMap((action) => action.paths)).toEqual([
        path.join(cwd, '.env'),
        pluginDir,
        path.join(pluginDir, 'cursor', 'connection.json'),
      ]);
    });

    it('in files mode, warns about an installed plugin without removing it', () => {
      const plan = buildInstallPlan({
        options: options({ cursorMode: 'files', yes: true, dryRun: false }),
        environment: environment(),
        cursorLocalPlugin: { path: pluginDir, remove: false },
      });
      const cursorActions = plan.actions.filter((action) => action.client === 'cursor');

      expect(cursorActions[0].title).toBe(
        'Install Grok Build desktop app (formerly Cursor) integration'
      );
      const warning = cursorActions.find((action) => action.kind === 'manual-step');
      expect(warning?.title).toMatch(/twice/i);
      expect(warning?.detail).toContain('Customize');
      expect(plan.actions.flatMap((action) => action.paths)).not.toContain(pluginDir);
    });

    it('in files mode, plans the plugin removal when the user agreed', () => {
      const plan = buildInstallPlan({
        options: options({ cursorMode: 'files', dryRun: false }),
        environment: environment(),
        cursorLocalPlugin: { path: pluginDir, remove: true },
      });
      const removal = plan.actions.find(
        (action) => action.client === 'cursor' && /Remove the Cursor plugin/.test(action.title)
      );

      expect(removal?.kind).toBe('install-agent');
      expect(removal?.paths).toEqual([pluginDir]);
    });

    it('ignores the plugin-presence signal in plugin mode (it is replaced in place)', () => {
      const withSignal = buildInstallPlan({
        options: options(),
        environment: environment(),
        cursorLocalPlugin: { path: pluginDir, remove: false },
      });
      expect(withSignal).toEqual(
        buildInstallPlan({ options: options(), environment: environment() })
      );
    });

    it('leaves files mode unchanged even when a file install is detected', () => {
      const withDetection = buildInstallPlan({
        options: options({ cursorMode: 'files' }),
        environment: environment(),
        cursorFileInstall: { paths: fileInstallPaths, remove: false },
      });
      const without = buildInstallPlan({
        options: options({ cursorMode: 'files' }),
        environment: environment(),
      });
      expect(withDetection).toEqual(without);
    });
  });

  it('adds a Grok Bot plugin manual step after the Grok Build install', () => {
    const plan = buildInstallPlan({
      options: {
        target: 'existing',
        clients: ['grok'],
        endpoint: 'https://memory.example',
        hermesMode: 'mcp',
        claudeCodeMode: 'plugin',
        cursorMode: 'plugin',
        dryRun: true,
        yes: false,
        noAgentInstall: false,
      },
      environment: detectInstallEnvironment({
        homeDir: '/Users/tester',
        cwd: '/repo/project',
        commandExists: () => true,
        pathExists: () => false,
      }),
    });
    const grokActions = plan.actions.filter((action) => action.client === 'grok');

    expect(grokActions.map((action) => action.kind)).toEqual(['install-agent', 'manual-step']);
    expect(grokActions[1].title).toBe('Grok Bot (optional)');
    expect(grokActions[1].detail).toContain('https://automem.ai/docs/platforms/grok/#grok-bot');
    // No screen path and no route: both went stale in a released package before.
    expect(grokActions[1].detail).not.toMatch(/Settings|plugin/i);
    expect(grokActions[1].detail).toContain('desktop and mobile');
    expect(grokActions[1].detail).toContain('Grok Build CLI');
    expect(renderInstallPlan(plan)).toContain('1 AI tool');
  });

  it('carries --cursor-mode in the equivalent command only when Cursor is selected', () => {
    const base = {
      target: 'existing' as const,
      endpoint: 'https://memory.example',
      hermesMode: 'mcp' as const,
      apiKeyProvided: false,
    };
    expect(
      equivalentInstallCommand({ ...base, clients: ['cursor'], cursorMode: 'files' })
    ).toContain('--clients cursor --cursor-mode files');
    expect(
      equivalentInstallCommand({ ...base, clients: ['codex'], cursorMode: 'plugin' })
    ).not.toContain('--cursor-mode');
    expect(
      equivalentInstallCommand({
        ...base,
        clients: ['cursor'],
        cursorMode: 'plugin',
        noAgentInstall: true,
      })
    ).not.toContain('--cursor-mode');
  });

  it('gives a plugin-mode Cursor fix hint that names the mode', () => {
    expect(manualFixHint('cursor', { cursorMode: 'plugin' })).toContain(
      'install --clients cursor --cursor-mode plugin'
    );
    expect(manualFixHint('cursor', { cursorMode: 'files' })).toContain('--cursor-mode files');
  });

  it('renders Hermes plan paths from HERMES_HOME when explicitly selected', () => {
    const homeDir = '/Users/tester';
    const cwd = '/repo/project';
    const hermesHome = '/tmp/hermes-home';
    const plan = buildInstallPlan({
      options: {
        target: 'existing',
        clients: ['hermes'],
        endpoint: 'https://memory.example',
        hermesMode: 'mcp',
        dryRun: true,
        yes: false,
        noAgentInstall: false,
      },
      environment: detectInstallEnvironment({
        homeDir,
        cwd,
        env: { HERMES_HOME: hermesHome },
        commandExists: () => true,
        pathExists: () => false,
      }),
    });

    const hermesAction = plan.actions.find((action) => action.client === 'hermes');
    expect(hermesAction?.paths).toEqual([
      path.join(hermesHome, 'config.yaml'),
      path.join(hermesHome, 'SOUL.md'),
    ]);
  });

  it('renders Hermes provider-mode plan paths when requested', () => {
    const homeDir = '/Users/tester';
    const cwd = '/repo/project';
    const hermesHome = '/tmp/hermes-home';
    const plan = buildInstallPlan({
      options: {
        target: 'existing',
        clients: ['hermes'],
        endpoint: 'https://memory.example',
        hermesMode: 'provider',
        dryRun: true,
        yes: false,
        noAgentInstall: false,
      },
      environment: detectInstallEnvironment({
        homeDir,
        cwd,
        env: { HERMES_HOME: hermesHome },
        commandExists: () => true,
        pathExists: () => false,
      }),
    });

    const hermesAction = plan.actions.find((action) => action.client === 'hermes');
    expect(hermesAction?.detail).toContain('provider');
    expect(hermesAction?.paths).toEqual([
      path.join(hermesHome, 'config.yaml'),
      path.join(hermesHome, 'SOUL.md'),
      path.join(hermesHome, 'plugins', 'automem', '__init__.py'),
      path.join(hermesHome, 'plugins', 'automem', 'plugin.yaml'),
      path.join(hermesHome, '.env'),
    ]);
  });

  it('uses preview-only fallback when there is no TTY and no explicit approval', () => {
    expect(
      shouldUseNonInteractivePreview({
        interactive: false,
        yes: false,
        dryRun: false,
      })
    ).toBe(true);
    expect(shouldUseNonInteractivePreview({ interactive: true, yes: false, dryRun: false })).toBe(
      false
    );
    expect(shouldUseNonInteractivePreview({ interactive: false, yes: true, dryRun: false })).toBe(
      false
    );
    expect(shouldUseNonInteractivePreview({ interactive: false, yes: false, dryRun: true })).toBe(
      false
    );
  });

  it('flags missing local prerequisites before applying the plan', () => {
    const environment = detectInstallEnvironment({
      homeDir: '/Users/tester',
      cwd: '/repo/project',
      commandExists: (command) => command === 'node',
      pathExists: () => false,
    });

    expect(
      validateInstallPrerequisites(
        {
          target: 'local',
          clients: ['codex'],
          hermesMode: 'mcp',
          dryRun: false,
          yes: true,
          noAgentInstall: false,
        },
        environment
      )
    ).toEqual(['npm', 'docker', 'git']);

    expect(
      validateInstallPrerequisites(
        {
          target: 'existing',
          clients: [],
          hermesMode: 'mcp',
          dryRun: false,
          yes: true,
          noAgentInstall: true,
        },
        environment
      )
    ).toEqual([]);

    // Endpoint-only run: noAgentInstall is false but no agents were selected, so
    // there is no npx command to honor — npm must not be required.
    expect(
      validateInstallPrerequisites(
        {
          target: 'existing',
          clients: [],
          hermesMode: 'mcp',
          dryRun: false,
          yes: true,
          noAgentInstall: false,
        },
        environment
      )
    ).toEqual([]);
  });

  it('verifies health and authenticated recall with bearer auth', async () => {
    const requests: Array<{ url: string; authorization?: string }> = [];
    const fetchFn = async (url: string, init?: { headers?: Record<string, string> }) => {
      requests.push({ url, authorization: init?.headers?.Authorization });
      return {
        ok: true,
        status: 200,
        json: async () =>
          url.endsWith('/health') ? { status: 'healthy', falkordb: 'connected' } : { results: [] },
      };
    };

    await expect(
      verifyAutoMemEndpoint({
        endpoint: 'https://memory.example/',
        apiKey: 'sk-test',
        fetchFn,
      })
    ).resolves.toEqual({ ok: true });

    expect(requests).toEqual([
      { url: 'https://memory.example/health', authorization: undefined },
      {
        url: 'https://memory.example/recall?limit=1',
        authorization: 'Bearer sk-test',
      },
    ]);
  });

  it('rejects a 200 whose body is not JSON (captive portal / login wall)', async () => {
    const fetchFn = async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new Error('Unexpected token < in JSON');
      },
    });
    const result = await verifyAutoMemEndpoint({ endpoint: 'https://wall.example', fetchFn });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain('not JSON');
  });

  it('rejects a 200 JSON body without an AutoMem status field', async () => {
    const fetchFn = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ hello: 'world' }),
    });
    const result = await verifyAutoMemEndpoint({ endpoint: 'https://other.example', fetchFn });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain('AutoMem status field');
  });

  it('rejects a non-ok /health response', async () => {
    const fetchFn = async () => ({
      ok: false,
      status: 500,
      json: async () => ({}),
    });
    const result = await verifyAutoMemEndpoint({ endpoint: 'https://down.example', fetchFn });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain('HTTP 500');
  });

  it('rejects an older MCP bridge even though its /health is a 200 with a status', async () => {
    const requests: string[] = [];
    const fetchFn = async (url: string) => {
      requests.push(url);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 'healthy',
          transports: ['streamable-http', 'sse'],
          endpoints: { streamableHttp: '/mcp', sse: '/mcp/sse' },
        }),
      };
    };
    const result = await verifyAutoMemEndpoint({
      endpoint: 'https://mcp.example',
      apiKey: 'sk-test',
      fetchFn,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain('MCP bridge');
      expect(result.message).toContain('AutoMem API base URL');
    }
    // No authenticated recall probe against the bridge.
    expect(requests).toEqual(['https://mcp.example/health']);
  });

  it('asks a keyless server for recall and says when a key is needed', async () => {
    const server = (recallStatus: number) => {
      const paths: string[] = [];
      return {
        paths,
        fetchFn: async (url: string) => {
          paths.push(new URL(url).pathname);
          return url.endsWith('/health')
            ? { ok: true, status: 200, json: async () => ({ status: 'healthy', falkordb: 'ok' }) }
            : {
                ok: recallStatus === 200,
                status: recallStatus,
                json: async () => ({ results: [] }),
              };
        },
      };
    };
    const endpoint = 'https://memory.example';

    // AutoMem 0.16.3 and older can run without a key.
    const open = server(200);
    await expect(
      verifyAutoMemEndpoint({ endpoint, verifyRecall: true, fetchFn: open.fetchFn })
    ).resolves.toEqual({ ok: true });
    expect(open.paths).toEqual(['/health', '/recall']);

    for (const status of [401, 403]) {
      const locked = server(status);
      const result = await waitForAutoMemEndpoint({
        endpoint,
        verifyRecall: true,
        fetchFn: locked.fetchFn,
        attempts: 5,
        intervalMs: 1,
      });
      expect(result).toMatchObject({
        ok: false,
        reason: 'api-key-required',
        message: expect.stringContaining('needs an API key'),
      });
      // Waiting cannot fix it, so there is no second attempt.
      expect(locked.paths).toEqual(['/health', '/recall']);
    }

    // A refused key may be a deploy still starting, so that keeps retrying.
    const refused = server(401);
    const result = await waitForAutoMemEndpoint({
      endpoint,
      apiKey: 'fake',
      fetchFn: refused.fetchFn,
      attempts: 2,
      intervalMs: 1,
    });
    expect(result.ok).toBe(false);
    expect(refused.paths).toHaveLength(4);
    // A single check names it, so reusing a local server can ask for another key.
    await expect(
      verifyAutoMemEndpoint({ endpoint, apiKey: 'fake', fetchFn: refused.fetchFn })
    ).resolves.toMatchObject({ ok: false, reason: 'api-key-rejected' });
  });

  describe('accepts only an answer of AutoMem itself as a working recall', () => {
    const endpoint = 'https://memory.example';
    const PAGE = '<html>private sign-in page</html>';
    /** /health is AutoMem's; /recall answers as given, from `url` after redirects. */
    const verify = (
      apiKey: string | undefined,
      recall: { body: string; status?: number; url?: string }
    ) =>
      verifyAutoMemEndpoint({
        endpoint,
        apiKey,
        verifyRecall: true,
        fetchFn: async (url: string) => {
          if (url.endsWith('/health')) {
            return new Response(JSON.stringify({ status: 'healthy', falkordb: 'ok' }));
          }
          const response = new Response(recall.body, { status: recall.status ?? 200 });
          Object.defineProperty(response, 'url', { value: recall.url ?? url });
          return response;
        },
      });

    it.each([
      ['a sign-in page', PAGE],
      ['a sign-in page on another path', PAGE, `${endpoint}/login?next=private`],
      ['JSON without results', '{"message":"private sign-in page"}'],
      ['results that are not a list', '{"results":"private sign-in page"}'],
      ['a JSON null', 'null'],
    ])('fails on %s', async (_name, body, url?: string) => {
      for (const apiKey of [undefined, 'fake-key']) {
        const result = await verify(apiKey, { body, url });
        expect(result).toEqual({ ok: false, message: expect.any(String) });
        const { message } = result as { message: string };
        expect(message).toContain('did not answer like AutoMem');
        expect(message).not.toContain('private');
        if (apiKey) expect(message).not.toContain('sign-in');
        else expect(message).toContain('may want a sign-in');
      }
    });

    it.each([
      [200, PAGE],
      [200, '{"results":[]}'],
      [401, '{}'],
    ])('names the other origin that answered with HTTP %i %s', async (status, body) => {
      for (const apiKey of [undefined, 'fake-key']) {
        const url = 'https://login.example/start?state=private';
        const result = await verify(apiKey, { status, body, url });
        expect(result).toEqual({ ok: false, message: expect.any(String) });
        const { message } = result as { message: string };
        expect(message).toContain('redirects to https://login.example.');
        expect(message).not.toContain('private');
        if (!apiKey) expect(message).toContain('may want a sign-in');
      }
    });

    it('passes on an empty recall', async () => {
      for (const apiKey of [undefined, 'fake-key']) {
        expect(await verify(apiKey, { body: '{"results":[],"count":0}' })).toEqual({ ok: true });
      }
    });

    it('times out when the recall body never arrives', async () => {
      const result = await verifyAutoMemEndpoint({
        endpoint,
        apiKey: 'fake-key',
        timeoutMs: 20,
        fetchFn: async (url: string) => ({
          ok: true,
          status: 200,
          json: () =>
            url.endsWith('/health')
              ? Promise.resolve({ status: 'healthy', falkordb: 'ok' })
              : new Promise<never>(() => {}),
        }),
      });
      expect(result).toMatchObject({ ok: false, message: expect.stringContaining('timed out') });
    });
  });

  it('stops waiting on a server that has no API token configured', async () => {
    let calls = 0;
    const result = await waitForAutoMemEndpoint({
      endpoint: 'https://memory.example',
      fetchFn: async () => {
        calls += 1;
        return {
          ok: false,
          status: 503,
          json: async () => ({ status: 'error', code: 503, message: 'API token not configured' }),
        };
      },
      attempts: 5,
      intervalMs: 1,
    });
    expect(result).toMatchObject({
      ok: false,
      reason: 'token-not-configured',
      message: expect.stringContaining('Set AUTOMEM_API_TOKEN on the server'),
    });
    expect(calls).toBe(1);
  });

  it('rejects an /mcp URL without probing it', async () => {
    // GET /mcp can stream or hang on the bridge, so a probe would only
    // replace the hint with a timeout.
    let calls = 0;
    const fetchFn = async () => {
      calls += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({ status: 'healthy', falkordb: 'connected' }),
      };
    };
    for (const endpoint of ['https://mcp.example/mcp/', 'https://mcp.example/mcp?api_key=k']) {
      const result = await verifyAutoMemEndpoint({ endpoint, apiKey: 'sk-test', fetchFn });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.message).toContain('MCP bridge');
        expect(result.message).toContain('AutoMem API base URL');
        expect(result.message).not.toContain('api_key');
      }
    }
    expect(calls).toBe(0);
  });

  it('stops at once on a URL or key that cannot be used, without a request or a copy of it', async () => {
    let calls = 0;
    const fetchFn = async () => {
      calls += 1;
      return { ok: true, status: 200, json: async () => ({ status: 'healthy', falkordb: 'ok' }) };
    };
    const wait = (endpoint: string, apiKey: string) =>
      waitForAutoMemEndpoint({ endpoint, apiKey, fetchFn, attempts: 5, intervalMs: 60_000 });

    const url = await wait('https://user:fake-secret@memory.example', 'fake');
    expect(url).toMatchObject({ ok: false, reason: 'invalid-url' });
    const key = await wait('https://memory.example', 'fake-secret\nsplit');
    expect(key).toMatchObject({ ok: false, reason: 'invalid-api-key' });
    expect(JSON.stringify([url, key])).not.toMatch(/fake-secret|split/);
    expect(calls).toBe(0);
  });

  it('probes recall on the same base as /health', async () => {
    const urls: string[] = [];
    await verifyAutoMemEndpoint({
      endpoint: 'https://memory.example/pre//',
      apiKey: 'fake',
      fetchFn: async (url: string) => {
        urls.push(url);
        return { ok: true, status: 200, json: async () => ({ status: 'healthy', falkordb: 'ok' }) };
      },
    });
    expect(urls).toEqual([
      'https://memory.example/pre/health',
      'https://memory.example/pre/recall?limit=1',
    ]);
  });

  it('says where the key of a server this installer set up is', async () => {
    const result = await verifyAutoMemEndpoint({
      endpoint: 'https://memory.example',
      verifyRecall: true,
      fetchFn: async (url: string) =>
        url.endsWith('/health')
          ? { ok: true, status: 200, json: async () => ({ status: 'healthy', falkordb: 'ok' }) }
          : { ok: false, status: 401 },
    });
    // The directory prepareLocalServer writes the token to by default.
    const { localDir } = buildInstallPlan({
      options: { ...parseInstallArgs([], {}), target: 'local' },
      environment: detectInstallEnvironment({ homeDir: '~', commandExists: () => true, env: {} }),
    });
    for (const text of [result.ok ? '' : result.message, API_KEY_PROMPT_CAPTION]) {
      expect(text).toContain('AUTOMEM_API_TOKEN set on the server');
      expect(text).toContain(`${localDir}/.env`);
      expect(text).toContain('test-token only when Docker Compose was started with no token set');
    }
  });

  it('accepts degraded /health by default but rejects it when requireHealthy is set', async () => {
    const fetchFn = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        status: 'degraded',
        falkordb: 'disconnected',
        qdrant: 'disconnected',
      }),
    });
    await expect(
      verifyAutoMemEndpoint({ endpoint: 'http://127.0.0.1:8001', fetchFn })
    ).resolves.toEqual({ ok: true });
    const strict = await verifyAutoMemEndpoint({
      endpoint: 'http://127.0.0.1:8001',
      fetchFn,
      requireHealthy: true,
    });
    expect(strict.ok).toBe(false);
    if (!strict.ok) {
      expect(strict.message).toContain('degraded');
      expect(strict.message).toContain('FalkorDB disconnected');
      expect(strict.message).toContain('Qdrant disconnected');
    }
  });

  it('fails fast with a clean message when the endpoint hangs (abort timeout)', async () => {
    // A fetch that never resolves on its own, but rejects when the abort fires.
    const hangingFetch = (_url: string, init?: { signal?: AbortSignal }) =>
      new Promise<never>((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });

    const result = await verifyAutoMemEndpoint({
      endpoint: 'https://stalled.example',
      fetchFn: hangingFetch,
      timeoutMs: 20,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain('timed out');
  });

  it('times out when /health headers return but the JSON body never arrives', async () => {
    vi.useFakeTimers();
    try {
      const stalledBodyFetch = async () => ({
        ok: true,
        status: 200,
        json: () => new Promise<never>(() => {}),
      });

      const resultPromise = verifyAutoMemEndpoint({
        endpoint: 'https://stalled-body.example',
        fetchFn: stalledBodyFetch,
        timeoutMs: 20,
      });

      await vi.advanceTimersByTimeAsync(20);
      const result = await resultPromise;
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.message).toContain('timed out after 0.02s');
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives the authenticated recall probe a fresh timeout after a slow health body', async () => {
    vi.useFakeTimers();
    try {
      const fetchFn = async (url: string, init?: { signal?: AbortSignal }) => {
        if (url.includes('/health')) {
          return {
            ok: true,
            status: 200,
            json: () =>
              new Promise((resolve) => {
                setTimeout(() => resolve({ status: 'healthy', falkordb: 'connected' }), 30);
              }),
          };
        }
        return new Promise((resolve, reject) => {
          const timer = setTimeout(
            () => resolve({ ok: true, status: 200, json: async () => ({ results: [] }) }),
            30
          );
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      };

      const resultPromise = verifyAutoMemEndpoint({
        endpoint: 'https://slow-then-recall.example',
        apiKey: 'sk-test',
        fetchFn,
        timeoutMs: 40,
      });

      await vi.advanceTimersByTimeAsync(30);
      await vi.advanceTimersByTimeAsync(30);
      await expect(resultPromise).resolves.toEqual({ ok: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not let recall overrun an absolute deadline after a slow health body', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    try {
      const fetchFn = async (url: string, init?: { signal?: AbortSignal }) => {
        if (url.includes('/health')) {
          return {
            ok: true,
            status: 200,
            json: () =>
              new Promise((resolve) => {
                setTimeout(() => resolve({ status: 'healthy', falkordb: 'connected' }), 40);
              }),
          };
        }
        return new Promise((resolve, reject) => {
          const timer = setTimeout(
            () => resolve({ ok: true, status: 200, json: async () => ({}) }),
            40
          );
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      };

      const resultPromise = verifyAutoMemEndpoint({
        endpoint: 'https://deadline-overrun.example',
        apiKey: 'sk-test',
        fetchFn,
        timeoutMs: 100,
        deadlineAt: 50,
      });

      await vi.advanceTimersByTimeAsync(40);
      await vi.advanceTimersByTimeAsync(40);
      const result = await resultPromise;
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.message).toContain('timed out');
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits for a local endpoint to become healthy before continuing', async () => {
    let attempts = 0;
    const fetchFn = async () => {
      attempts += 1;
      return {
        ok: attempts === 3,
        status: attempts === 3 ? 200 : 503,
        json: async () => ({ status: 'healthy', falkordb: 'connected' }),
      };
    };

    await expect(
      waitForAutoMemEndpoint({
        endpoint: 'http://127.0.0.1:8001',
        fetchFn,
        attempts: 3,
        intervalMs: 1,
      })
    ).resolves.toEqual({ ok: true });
    expect(attempts).toBe(3);
  });

  it('waitForAutoMemEndpoint reports each attempt to onAttempt', async () => {
    const seen: Array<[number, number]> = [];
    const fetchFn = async () => ({
      ok: false,
      status: 503,
      json: async () => ({ status: 'unhealthy' }),
    });

    await waitForAutoMemEndpoint({
      endpoint: 'http://127.0.0.1:8001',
      fetchFn,
      attempts: 3,
      intervalMs: 1,
      onAttempt: (attempt, attempts) => seen.push([attempt, attempts]),
    });

    expect(seen).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
  });

  it('passes a custom timeout through every wait probe', async () => {
    vi.useFakeTimers();
    try {
      const hangingFetch = (_url: string, init?: { signal?: AbortSignal }) =>
        new Promise<never>((_, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });

      const resultPromise = waitForAutoMemEndpoint({
        endpoint: 'https://stalled.example',
        fetchFn: hangingFetch,
        attempts: 1,
        timeoutMs: 20,
      });

      await vi.advanceTimersByTimeAsync(20);
      // If waitForAutoMemEndpoint drops timeoutMs, the default 10s timer resolves
      // the promise only after this extra advance and the assertion below fails.
      await vi.advanceTimersByTimeAsync(10_000);

      const result = await resultPromise;
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.message).toContain('timed out after 0.02s');
    } finally {
      vi.useRealTimers();
    }
  });

  it('waitForAutoMemEndpoint deadlineMs stops a hung /health before attempts * default timeout', async () => {
    vi.useFakeTimers();
    try {
      const hangingFetch = (_url: string, init?: { signal?: AbortSignal }) =>
        new Promise<never>((_, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });

      const resultPromise = waitForAutoMemEndpoint({
        endpoint: 'https://stalled.example',
        fetchFn: hangingFetch,
        attempts: 60,
        timeoutMs: 10_000,
        intervalMs: 1_000,
        deadlineMs: 50,
      });

      await vi.advanceTimersByTimeAsync(50);
      const result = await resultPromise;
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.message).toMatch(/after 1 attempts/);
        expect(result.message).not.toMatch(/after 60 attempts/);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('waitForAutoMemEndpoint with stableChecks requires consecutive successes (a flicker resets the streak)', async () => {
    let recallCalls = 0;
    const fetchFn = async (url: string) => {
      if (url.includes('/health')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ status: 'healthy', falkordb: 'connected' }),
        };
      }
      // recall flickers: ok, FAIL(404), ok, ok — mirrors an early-boot blueprint flap.
      recallCalls += 1;
      const ok = recallCalls !== 2;
      return { ok, status: ok ? 200 : 404, json: async () => ({ results: [] }) };
    };

    await expect(
      waitForAutoMemEndpoint({
        endpoint: 'http://127.0.0.1:8001',
        apiKey: 'tok',
        fetchFn,
        attempts: 10,
        intervalMs: 1,
        stableChecks: 2,
      })
    ).resolves.toEqual({ ok: true });
    // 1:ok(streak=1) 2:404(reset) 3:ok(streak=1) 4:ok(streak=2 → ready) = 4 recall probes.
    expect(recallCalls).toBe(4);
  });

  it('waitForAutoMemEndpoint with requireHealthy keeps waiting through degraded /health', async () => {
    let attempts = 0;
    const fetchFn = async () => {
      attempts += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: attempts === 3 ? 'healthy' : 'degraded',
          falkordb: attempts === 3 ? 'connected' : 'disconnected',
          qdrant: attempts === 3 ? 'connected' : 'disconnected',
        }),
      };
    };

    await expect(
      waitForAutoMemEndpoint({
        endpoint: 'http://127.0.0.1:8001',
        fetchFn,
        attempts: 3,
        intervalMs: 1,
        requireHealthy: true,
      })
    ).resolves.toEqual({ ok: true });
    expect(attempts).toBe(3);
  });

  it('turns a docker compose failure into a clean InstallError with a port hint', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-local-prep-'));
    try {
      const runCommand = (command: string) => {
        if (command === 'docker') {
          // Mirror the real execFileSync failure shape (incl. the port clash).
          throw new Error(
            'Command failed: docker compose --env-file .env up -d --build\n' +
              'Bind for 0.0.0.0:3000 failed: port is already allocated'
          );
        }
        // git clone succeeds
      };
      const promise = prepareLocalServer({
        localDir: path.join(dir, 'server'),
        dryRun: false,
        runCommand,
        capture: noVolumes,
      });
      await expect(promise).rejects.toBeInstanceOf(InstallError);
      const err = await promise.catch((e) => e as InstallError);
      // Clean, user-facing message — never the raw "Command failed: …" noise.
      expect(err.message).not.toContain('Command failed');
      expect(err.message).toMatch(/local AutoMem server/i);
      expect(err.hint).toMatch(/port|:3000/i);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['Bind for 127.0.0.1:6333 failed: port is already allocated', 6333],
    ['failed to bind host port for [::]:6379:172.18.0.2:6379/tcp: address already in use', 6379],
    ['Ports are not available: exposing port TCP 0.0.0.0:8001: bind: address already in use', 8001],
  ])(
    'recognizes the conflicting selected host port from the current Compose run',
    async (line, port) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-local-race-'));
      try {
        const localDir = path.join(dir, 'server');
        const runCommand = (command: string, _args: string[], options?: { logFile?: string }) => {
          if (command === 'docker') {
            fs.appendFileSync(options!.logFile!, `${line}\n`);
            throw new Error('docker compose failed');
          }
        };
        const error = await prepareLocalServer({
          localDir,
          dryRun: false,
          runCommand,
          capture: noVolumes,
        }).catch((e) => e);
        expect(error).toBeInstanceOf(LocalDockerPortConflict);
        expect(error.port).toBe(port);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  );

  it('does not mistake a stale port error in the install log for a new failure', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-local-stale-log-'));
    try {
      const localDir = path.join(dir, 'server');
      fs.mkdirSync(localDir);
      fs.writeFileSync(
        path.join(localDir, 'install.log'),
        'Bind for 127.0.0.1:6333 failed: port is already allocated\n'
      );
      const runCommand = (command: string, _args: string[], options?: { logFile?: string }) => {
        if (command === 'docker') {
          fs.appendFileSync(options!.logFile!, 'build failed: missing Dockerfile\n');
          throw new Error('docker compose failed');
        }
      };
      const error = await prepareLocalServer({
        localDir,
        dryRun: false,
        runCommand,
        capture: noVolumes,
      }).catch((e) => e);
      expect(error).toBeInstanceOf(InstallError);
      expect(error).not.toBeInstanceOf(LocalDockerPortConflict);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('redacts server credentials from a Compose error tail', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-local-secret-log-'));
    try {
      const localDir = path.join(dir, 'server');
      fs.mkdirSync(localDir);
      fs.writeFileSync(path.join(localDir, '.env'), 'ADMIN_API_TOKEN=admin-test-secret\n');
      const runCommand = (command: string, _args: string[], options?: { logFile?: string }) => {
        if (command === 'docker') {
          fs.appendFileSync(options!.logFile!, 'failure: api-test-secret admin-test-secret\n');
          throw new Error('docker compose failed');
        }
      };
      const error = await prepareLocalServer({
        localDir,
        apiKey: 'api-test-secret',
        dryRun: false,
        runCommand,
        capture: noVolumes,
      }).catch((e) => e as InstallError);
      expect(error.hint).toContain('<redacted>');
      expect(error.hint).not.toContain('api-test-secret');
      expect(error.hint).not.toContain('admin-test-secret');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('turns a git clone failure into a clean InstallError', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-local-git-'));
    try {
      const runCommand = (command: string) => {
        if (command === 'git') throw new Error('Command failed: git clone …');
      };
      const err = await prepareLocalServer({
        localDir: path.join(dir, 'server'),
        dryRun: false,
        runCommand,
      }).catch((e) => e as InstallError);
      expect(err).toBeInstanceOf(InstallError);
      expect(err.message).not.toContain('Command failed');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('formatInstallError renders a clean themed line with the hint and no stack trace', () => {
    const out = formatInstallError(
      new InstallError(
        "Local AutoMem server didn't start (docker compose).",
        'A port is in use — :3000.'
      ),
      process.stderr
    );
    expect(out).toContain("Local AutoMem server didn't start");
    expect(out).toContain(':3000');
    expect(out).not.toMatch(/\n\s+at\s/); // no "    at file:///…" stack frames
    expect(out).not.toContain('node:internal');
  });

  it('formatInstallError strips raw "Command failed:" noise from a plain Error', () => {
    const out = formatInstallError(new Error('Command failed: docker compose up'), process.stderr);
    expect(out).not.toContain('Command failed');
    expect(out).toContain('AutoMem install failed');
  });

  it('formatInstallError keeps URLs plain on a non-TTY stream', () => {
    const notty = {
      isTTY: false,
      write: () => true,
    } as unknown as NodeJS.WriteStream;
    const out = formatInstallError(
      new InstallError(
        'AutoMem deployed, but https://fresh.example is not responding yet.',
        'Finish with --endpoint https://fresh.example'
      ),
      notty
    );
    expect(out).toContain('https://fresh.example');
    expect(out).not.toContain('\x1b]8;');
  });

  it('formatInstallError strips trailing prose punctuation from linked URLs', () => {
    const prevTerm = process.env.TERM;
    const prevNoColor = process.env.NO_COLOR;
    process.env.TERM = 'xterm-256color';
    delete process.env.NO_COLOR;
    try {
      const tty = { isTTY: true, write: () => true } as unknown as NodeJS.WriteStream;
      const out = formatInstallError(
        new InstallError('Could not reach http://127.0.0.1:8001: still starting.', ''),
        tty
      );
      expect(out).toContain('\x1b]8;;http://127.0.0.1:8001');
      expect(out).not.toContain('\x1b]8;;http://127.0.0.1:8001:');
    } finally {
      if (prevTerm === undefined) delete process.env.TERM;
      else process.env.TERM = prevTerm;
      if (prevNoColor === undefined) delete process.env.NO_COLOR;
      else process.env.NO_COLOR = prevNoColor;
    }
  });

  it('localHealthRecoveryHint explains a fetch-failed wait and lists recovery commands', () => {
    const hint = localHealthRecoveryHint({
      endpoint: 'http://127.0.0.1:8001',
      localDir: '/Users/me/.automem/server',
      waitMessage: 'Could not reach AutoMem endpoint http://127.0.0.1:8001: fetch failed',
      retryCommand:
        'npx @verygoodplugins/mcp-automem@latest install --target local --local-dir ~/.automem/server --clients cursor --yes',
      inspect: {
        composePs: 'flask-api   Restarting (1) 0 seconds ago',
        apiLogs: 'Authorization: Bearer super-secret-token\nValueError: boom',
      },
    });
    expect(hint).toMatch(/Nothing accepted the connection/);
    expect(hint).toContain('What to try:');
    expect(hint).toContain('docker compose ps');
    expect(hint).toContain('docker compose logs flask-api');
    expect(hint).toContain('lsof -iTCP:8001');
    expect(hint).toContain('--target local');
    expect(hint).toContain('Hosted Cloud');
    expect(hint).toContain('flask-api   Restarting');
    expect(hint).toContain('ValueError: boom');
    expect(hint).not.toContain('super-secret-token');
    expect(hint).toContain('Authorization: ***');
  });

  it('localHealthRecoveryHint quotes localDir so a path with spaces pastes as one argument', () => {
    const hint = localHealthRecoveryHint({
      endpoint: 'http://127.0.0.1:8001',
      localDir: '/tmp/AutoMem Server',
      waitMessage: 'Could not reach AutoMem endpoint http://127.0.0.1:8001: fetch failed',
      retryCommand: 'npx @verygoodplugins/mcp-automem@latest install --target local --yes',
      inspect: {},
    });
    expect(hint).toContain("cd '/tmp/AutoMem Server' && docker compose ps");
    expect(hint).not.toContain('cd /tmp/AutoMem Server &&');
  });

  it('localHealthRecoveryHint treats a timed-out probe as a slow boot, not a refused connection', () => {
    const hint = localHealthRecoveryHint({
      endpoint: 'http://127.0.0.1:8001',
      localDir: '/tmp/automem-server',
      waitMessage: 'Could not reach AutoMem endpoint http://127.0.0.1:8001: timed out after 2s',
      retryCommand: 'npx @verygoodplugins/mcp-automem@latest install --target local --yes',
      inspect: {},
    });
    expect(hint).toMatch(/health check timed out/i);
    expect(hint).not.toMatch(/Nothing accepted the connection/);
  });

  it('localHealthTimeoutError is a recovery-styled InstallError, not the raw wait string', () => {
    const err = localHealthTimeoutError({
      endpoint: 'http://127.0.0.1:8001',
      localDir: '/tmp/automem-server',
      waitMessage: 'AutoMem endpoint did not become healthy after 30 attempts: fetch failed',
      retryCommand: 'npx @verygoodplugins/mcp-automem@latest install --target local --yes',
      inspect: {},
    });
    expect(err).toBeInstanceOf(InstallError);
    expect(err.message).toMatch(/never answered at http:\/\/127\.0\.0\.1:8001/);
    expect(err.message).not.toMatch(/30 attempts/);
    const out = formatInstallError(err, process.stderr);
    expect(out).toContain('What to try:');
    expect(out).toContain('docker compose ps');
    expect(out).not.toMatch(/\n\s+at\s/);
  });

  it('localHealthRecoveryHint does not blame /health when recall gave the wrong answer', () => {
    const waitMessage =
      'AutoMem endpoint did not become healthy after 2 attempts: Recall returned HTTP 200 but did not answer like AutoMem: there is no list of results.';
    const hint = localHealthRecoveryHint({
      endpoint: 'http://127.0.0.1:8001',
      localDir: '/tmp/automem-server',
      waitMessage,
      retryCommand: 'npx @verygoodplugins/mcp-automem@latest install --target local --yes',
      inspect: {},
    });
    expect(hint).toContain(`The port answered, but the check failed: ${waitMessage}`);
    expect(hint).not.toContain('/health failed');
  });

  it('cloudNotReadyError shows what the server answered and how to finish', () => {
    const detail = 'Recall returned HTTP 200 but did not answer like AutoMem';
    const endpoint = 'https://fresh.example';
    const retryCommand = 'npx automem install --target existing';
    const error = cloudNotReadyError({ endpoint, retryCommand, message: detail });
    expect(error.message).toBe("AutoMem deployed, but https://fresh.example isn't ready yet.");
    const out = formatInstallError(error, process.stderr);
    expect(out).toContain(`Technical detail: ${detail}`);
    expect(out).toContain(`finish with:\n    ${retryCommand}\n`);
  });

  it('localHealthRecoveryHint tells you to recreate the stack when stores are disconnected', () => {
    const hint = localHealthRecoveryHint({
      endpoint: 'http://127.0.0.1:8001',
      localDir: '/Users/me/.automem/server',
      waitMessage: 'AutoMem is degraded (FalkorDB disconnected, Qdrant disconnected).',
      retryCommand: 'npx @verygoodplugins/mcp-automem@latest install --target local --yes',
      inspect: {
        apiLogs:
          'redis.exceptions.ConnectionError: Error -2 connecting to falkordb:6379. Name or service not known.',
      },
    });
    expect(hint).toMatch(/FalkorDB or Qdrant is not connected/);
    expect(hint).toContain('docker compose down && docker compose up -d --build');
  });

  it('rejects a custom --endpoint with target local so the plan matches what is written', () => {
    const environment = detectInstallEnvironment();
    expect(() =>
      buildInstallPlan({
        options: { ...parseInstallArgs(['--endpoint', 'http://custom:9000'], {}), target: 'local' },
        environment,
      })
    ).toThrow(/not supported with --target local/);
  });

  it('pins the local endpoint to the default in the plan', () => {
    const environment = detectInstallEnvironment();
    const plan = buildInstallPlan({
      options: { ...parseInstallArgs([], {}), target: 'local' },
      environment,
    });
    expect(plan.endpoint).toBe('http://127.0.0.1:8001');
  });

  it('does not treat an inherited AUTOMEM_API_URL as --endpoint for a local install', () => {
    const environment = detectInstallEnvironment();
    const parsed = parseInstallArgs([], { AUTOMEM_API_URL: 'https://env.example' });
    expect(parsed.endpointFromFlag).toBe(false);
    const plan = buildInstallPlan({
      options: { ...parsed, target: 'local' },
      environment,
    });
    expect(plan.endpoint).toBe('http://127.0.0.1:8001');
  });

  it('drops an inherited key paired to a foreign URL when pinning local Docker', () => {
    const pinned = pinLocalInstallOptions({
      ...parseInstallArgs([], {
        AUTOMEM_API_URL: 'https://env.example',
        AUTOMEM_API_KEY: 'env-secret',
      }),
      target: 'local',
    });
    expect(pinned.endpoint).toBe('http://127.0.0.1:8001');
    expect(pinned.apiKey).toBeUndefined();
  });

  it('keeps an inherited key when AUTOMEM_API_URL is already the local bind', () => {
    const pinned = pinLocalInstallOptions({
      ...parseInstallArgs([], {
        AUTOMEM_API_URL: 'http://127.0.0.1:8001',
        AUTOMEM_API_KEY: 'local-secret',
      }),
      target: 'local',
    });
    expect(pinned.apiKey).toBe('local-secret');
  });

  it('keeps an explicit --api-key when pinning away from an inherited URL', () => {
    const pinned = pinLocalInstallOptions({
      ...parseInstallArgs(['--api-key', 'flag-key'], { AUTOMEM_API_URL: 'https://env.example' }),
      target: 'local',
    });
    expect(pinned.apiKey).toBe('flag-key');
  });

  it('reuses the existing local .env token on re-run instead of rotating it', async () => {
    const localDir = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-local-'));
    try {
      fs.writeFileSync(
        path.join(localDir, '.env'),
        'AUTOMEM_API_TOKEN=preexisting-token\nADMIN_API_TOKEN=preexisting-admin\n'
      );
      const result = await prepareLocalServer({ localDir, dryRun: true });
      expect(result.apiKey).toBe('preexisting-token');
    } finally {
      fs.rmSync(localDir, { recursive: true, force: true });
    }
  });

  it('honors an explicit apiKey over the stored local token', async () => {
    const localDir = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-local-'));
    try {
      fs.writeFileSync(path.join(localDir, '.env'), 'AUTOMEM_API_TOKEN=preexisting-token\n');
      const result = await prepareLocalServer({ localDir, apiKey: 'explicit-key', dryRun: true });
      expect(result.apiKey).toBe('explicit-key');
    } finally {
      fs.rmSync(localDir, { recursive: true, force: true });
    }
  });

  // Compose falls back to VECTOR_SIZE=1024, which without an embedding provider
  // selects a 1.3 GB model. A new server gets the 768-dimension one instead.
  describe('the embedding model of a local server', () => {
    const LIGHT = { EMBEDDING_PROVIDER: 'local', VECTOR_SIZE: '768' };
    const USER_SETTINGS = [
      ['VOYAGE_API_KEY', 'voyage-test'],
      ['OPENAI_API_KEY', 'openai-test'],
      ['OLLAMA_BASE_URL', 'http://localhost:11434'],
      ['OLLAMA_MODEL', 'nomic-embed-text'],
      ['EMBEDDING_PROVIDER', 'placeholder'],
      ['VECTOR_SIZE', '1024'],
    ] as const;
    let root: string;
    let localDir: string;
    beforeEach(() => {
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-local-embedding-'));
      localDir = path.join(root, 'server');
    });
    afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

    /** Runs the real preparation with a fake git and Docker. */
    async function prepare(
      options: Partial<Parameters<typeof prepareLocalServer>[0]> & { conflict?: boolean } = {}
    ) {
      const { conflict, ...params } = options;
      let composeEnv: NodeJS.ProcessEnv | undefined;
      const commands: string[] = [];
      const error = await prepareLocalServer({
        localDir,
        dryRun: false,
        env: {},
        capture: noVolumes,
        runCommand: (command, args, run) => {
          commands.push([command, ...args].join(' '));
          if (command !== 'docker') return;
          composeEnv = run?.env;
          if (!conflict) return;
          fs.appendFileSync(
            run!.logFile!,
            'Bind for 127.0.0.1:6333 failed: port is already allocated\n'
          );
          throw new Error('docker compose failed');
        },
        ...params,
      }).then(
        () => undefined,
        (err: unknown) => err
      );
      return { composeEnv, commands, error, file: readServerEnv(localDir) };
    }
    function writeServerEnv(content: string) {
      fs.mkdirSync(path.join(localDir, '.git'), { recursive: true });
      fs.writeFileSync(path.join(localDir, '.env'), content);
    }

    it('is the lighter one for a new server with no embedding settings', async () => {
      const { file, composeEnv } = await prepare();
      expect(file).toMatchObject(LIGHT);
      expect(composeEnv).toMatchObject(LIGHT);
    });

    it.each(USER_SETTINGS)('is left alone when the shell sets %s', async (key, value) => {
      const { file, composeEnv } = await prepare({ env: { [key]: value } });
      for (const name of ['EMBEDDING_PROVIDER', 'VECTOR_SIZE']) {
        expect(file).not.toHaveProperty(name);
        expect(composeEnv?.[name]).toBe(name === key ? value : undefined);
      }
    });

    it.each(USER_SETTINGS)('is left alone when the server .env sets %s', async (key, value) => {
      writeServerEnv(`${key}=${value}\n`);
      const { file, composeEnv } = await prepare();
      expect(file[key]).toBe(value);
      for (const name of ['EMBEDDING_PROVIDER', 'VECTOR_SIZE']) {
        expect(file[name]).toBe(name === key ? value : undefined);
        expect(composeEnv).not.toHaveProperty(name);
      }
    });

    // Compose prefers a blank value in its environment to the one in the .env file.
    it.each(['a new install', 'the retry after a port conflict', 'a re-run'])(
      'is not hidden by blank shell values on %s',
      async (run) => {
        const env = Object.fromEntries(USER_SETTINGS.map(([key]) => [key, ' ']));
        if (run !== 'a new install') await prepare({ env, conflict: run !== 'a re-run' });
        const { file, composeEnv } = await prepare({ env });
        expect(file).toMatchObject(LIGHT);
        for (const key of ['EMBEDDING_PROVIDER', 'VECTOR_SIZE'])
          expect(composeEnv?.[key]).not.toBe(' ');
      }
    );

    // A blank key in the shell switches off the one in the .env file. Dropping it would
    // send memories to a provider that the user turned off.
    it.each(['VOYAGE_API_KEY', 'OPENAI_API_KEY', 'OLLAMA_BASE_URL', 'OLLAMA_MODEL'])(
      'still lets a blank %s in the shell switch off the one in the .env',
      async (key) => {
        writeServerEnv(`AUTOMEM_API_TOKEN=token\n${key}=saved\n`);
        const { file, composeEnv } = await prepare({ env: { [key]: '' } });
        expect(file[key]).toBe('saved');
        expect(composeEnv?.[key]).toBe('');
      }
    );

    it('is not hidden by blank shell values when the running server is updated', () => {
      writeServerEnv('AUTOMEM_API_TOKEN=token\nEMBEDDING_PROVIDER=local\nVECTOR_SIZE=768\n');
      const configFile = path.join(localDir, 'docker-compose.yml');
      fs.writeFileSync(configFile, 'services: {}\n');
      const git: Record<string, string> = {
        'remote get-url origin': 'https://github.com/verygoodplugins/automem.git',
        'rev-parse HEAD': 'a'.repeat(40),
        'symbolic-ref --quiet --short HEAD': 'main',
        'rev-parse --abbrev-ref --symbolic-full-name @{upstream}': 'origin/main',
        'ls-remote --heads origin refs/heads/main': `${'b'.repeat(40)}\trefs/heads/main`,
        'status --porcelain': '',
      };
      let composeEnv: NodeJS.ProcessEnv | undefined;
      updateExistingLocalServer({
        server: {
          mode: 'reuse',
          update: true,
          version: 'v0.16.2',
          endpoint: 'http://127.0.0.1:8001',
          project: 'server',
          sourceMounted: true,
          localDir,
          configFile,
        },
        env: { PATH: '/bin', EMBEDDING_PROVIDER: '', VECTOR_SIZE: ' ', VOYAGE_API_KEY: 'mine' },
        capture: (_command, args) => {
          const stdout = git[args.slice(2).join(' ')];
          return { ok: stdout !== undefined, stdout: stdout ?? '' };
        },
        runCommand: (command, _args, run) => {
          if (command === 'docker') composeEnv = run?.env;
        },
      });
      expect(composeEnv).toMatchObject({ PATH: '/bin', VOYAGE_API_KEY: 'mine' });
      for (const name of ['EMBEDDING_PROVIDER', 'VECTOR_SIZE'])
        expect(composeEnv).not.toHaveProperty(name);
    });

    it('does not change on a re-run over a server from an earlier installer', async () => {
      writeServerEnv('AUTOMEM_API_TOKEN=preexisting-token\nADMIN_API_TOKEN=preexisting-admin\n');
      const { file, composeEnv } = await prepare();
      expect(file.AUTOMEM_API_TOKEN).toBe('preexisting-token');
      for (const name of ['EMBEDDING_PROVIDER', 'VECTOR_SIZE']) {
        expect(file).not.toHaveProperty(name);
        expect(composeEnv).not.toHaveProperty(name);
      }
    });

    it('does not change on a re-run from a shell that has a provider key by then', async () => {
      await prepare();
      const { file } = await prepare({ env: { VOYAGE_API_KEY: 'voyage-test' } });
      expect(file).toMatchObject(LIGHT);
    });

    it('survives the retry after a port conflict', async () => {
      const first = await prepare({ conflict: true });
      expect(first.error).toBeInstanceOf(LocalDockerPortConflict);
      const retry = await prepare({ checkoutPrepared: true });
      expect(retry.error).toBeUndefined();
      expect(retry.file).toMatchObject(LIGHT);
    });

    // The folder can be gone while its Docker volumes, and the vectors in them, are not.
    it.each([
      ['the folder name', {}, 'server_qdrant_data'],
      ['COMPOSE_PROJECT_NAME', { COMPOSE_PROJECT_NAME: 'memories' }, 'memories_qdrant_data'],
    ])('is left alone when an earlier install left data, by %s', async (_by, env, volume) => {
      const capture: CapturedCommand = (command, args) => ({
        ok: [command, ...args].join(' ') === `docker volume inspect ${volume}`,
        stdout: '',
      });
      const { file, composeEnv } = await prepare({ env, capture });
      expect(file.AUTOMEM_API_TOKEN).toBeTruthy();
      for (const name of ['EMBEDDING_PROVIDER', 'VECTOR_SIZE']) {
        expect(file).not.toHaveProperty(name);
        expect(composeEnv).not.toHaveProperty(name);
      }
    });

    it('is not written by a dry run', async () => {
      const { commands } = await prepare({ dryRun: true });
      expect(commands).toEqual([]);
      expect(fs.readdirSync(root)).toEqual([]);
    });
  });
});

describe('defaultPluginCommand', () => {
  it('forwards input on stdin and returns the output', () => {
    const result = defaultPluginCommand(
      process.execPath,
      ['-e', 'process.stdin.pipe(process.stdout)'],
      { input: '{"api_url":"http://x"}\n', timeoutMs: 10_000 }
    );
    expect(result).toEqual({ code: 0, stdout: '{"api_url":"http://x"}\n', stderr: '' });
  });

  it('starts in an empty folder with only the variables a host CLI needs', () => {
    vi.stubEnv('AUTOMEM_API_KEY', 'fake-rest-key');
    vi.stubEnv('OTHER_SECRET', 'fake-other-secret');
    vi.stubEnv('CLAUDE_CONFIG_DIR', 'relative');
    const code =
      'JSON.stringify({ env: process.env, cwd: process.cwd(), files: fs.readdirSync(".") })';
    const options = { env: { CODEX_HOME: '/given' }, timeoutMs: 10_000 };
    const run = (more = {}) =>
      JSON.parse(
        defaultPluginCommand(process.execPath, ['-p', code], { ...options, ...more }).stdout
      );
    const { env, cwd, files } = run();
    const given = run({ cwd: os.homedir() }).cwd;
    vi.unstubAllEnvs();
    expect(env).toMatchObject({ PATH: process.env.PATH, HOME: process.env.HOME });
    expect(env).toMatchObject({
      CODEX_HOME: '/given',
      CLAUDE_CONFIG_DIR: path.resolve('relative'),
    });
    expect(Object.keys(env)).not.toContain('AUTOMEM_API_KEY');
    expect(JSON.stringify(env)).not.toContain('fake-');
    expect(cwd).not.toBe(process.cwd());
    expect(files).toEqual([]);
    expect(given).toBe(fs.realpathSync(os.homedir()));
  });

  it('reports a child that outlives its time limit as exit 1 with no output', () => {
    const result = defaultPluginCommand(
      process.execPath,
      ['-e', 'console.log("started"); setTimeout(() => {}, 10_000)'],
      { timeoutMs: 300 }
    );
    expect(result).toEqual({ code: 1, stdout: '', stderr: '' });
  });

  it('reports a command that does not exist as exit 1, without throwing', () => {
    let result: ReturnType<typeof defaultPluginCommand> | undefined;
    expect(() => {
      result = defaultPluginCommand('automem-no-such-command-xyz', ['plugin', 'list'], {
        timeoutMs: 5_000,
      });
    }).not.toThrow();
    expect(result).toEqual({ code: 1, stdout: '', stderr: '' });
  });

  it('keeps a non-zero exit code and its output', () => {
    const result = defaultPluginCommand(
      process.execPath,
      ['-e', 'process.stderr.write("nope"); process.exit(3)'],
      { timeoutMs: 10_000 }
    );
    expect(result).toEqual({ code: 3, stdout: '', stderr: 'nope' });
  });
});

describe('claude plugin auto-install', () => {
  it('builds marketplace-add args for the AutoMem GitHub source', () => {
    expect(claudePluginMarketplaceAddArgs()).toEqual([
      'plugin',
      'marketplace',
      'add',
      'verygoodplugins/mcp-automem',
    ]);
  });

  it('builds install args with api_url but never puts api_key in argv', () => {
    expect(claudePluginInstallArgs({ endpoint: 'http://127.0.0.1:8001' })).toEqual([
      'plugin',
      'install',
      'automem@verygoodplugins-mcp-automem',
      '--scope',
      'user',
      '--config',
      'api_url=http://127.0.0.1:8001',
    ]);
  });

  it('builds the configure args and a one-line options payload', () => {
    expect(claudePluginConfigureArgs()).toEqual([
      'plugin',
      'configure',
      'automem@verygoodplugins-mcp-automem',
      '--values-stdin',
    ]);
    const withKey = claudePluginOptionsInput({ endpoint: 'https://x.example', apiKey: 'sk-1' });
    expect(withKey.trimEnd().includes('\n')).toBe(false);
    expect(JSON.parse(withKey)).toEqual({ api_url: 'https://x.example', api_key: 'sk-1' });
    expect(JSON.parse(claudePluginOptionsInput({ endpoint: 'https://x.example' }))).toEqual({
      api_url: 'https://x.example',
    });
  });

  // ---- `claude plugin …` fakes that print the real output shapes ----------

  const REF = 'automem@verygoodplugins-mcp-automem';
  const KEY = 'sk-test-secret-123';
  const PLUGIN_ENV = {
    CLAUDE_PLUGIN_OPTION_API_URL: '${user_config.api_url}',
    CLAUDE_PLUGIN_OPTION_API_KEY: '${user_config.api_key}',
  };

  function configureJson(configured: string[], unconfigured: string[]): string {
    return JSON.stringify({
      pluginId: REF,
      displayName: 'AutoMem',
      schema: {
        api_url: { type: 'string', title: 'AutoMem API URL' },
        api_key: { type: 'string', title: 'AutoMem API key', sensitive: true },
      },
      inputs: { api_url: 'http://127.0.0.1:8001', api_key: '' },
      choices: {},
      configured,
      unconfigured,
    });
  }

  function pluginListJson(withEnv: boolean): string {
    return JSON.stringify([
      {
        id: REF,
        version: '0.19.3',
        scope: 'user',
        enabled: true,
        installPath: '/home/u/.claude/plugins/cache/verygoodplugins-mcp-automem/automem/0.19.3',
        installedAt: '2026-11-23T10:00:00.000Z',
        lastUpdated: '2026-11-23T10:00:00.000Z',
        mcpServers: {
          memory: {
            command: 'npx',
            args: ['-y', '@verygoodplugins/mcp-automem@latest'],
            ...(withEnv ? { env: PLUGIN_ENV } : {}),
          },
        },
        projectEnabled: false,
        hasUserConfig: true,
      },
    ]);
  }

  type Reply = { code: number; stdout?: string; stderr?: string };
  type Call = { args: string[]; input?: string; timeoutMs?: number };

  /** Subcommand key: `marketplace list`, `configure --values-stdin`, `configure --json`, … */
  function subcommand(args: string[]): string {
    if (args[1] === 'marketplace') return `marketplace ${args[2]}`;
    if (args[1] === 'configure') return `configure ${args[3]}`;
    if (args[1] === 'list') return 'list';
    return args[1];
  }

  /** A healthy Claude Code: marketplace absent, plugin with the env block, key saved. */
  function happyReplies(): Record<string, Reply | ((call: Call) => Reply)> {
    return {
      'marketplace list': { code: 0, stdout: 'No marketplaces configured\n' },
      'marketplace add': {
        code: 0,
        stdout: 'Successfully added marketplace: verygoodplugins-mcp-automem\n',
      },
      install: { code: 0, stdout: `Successfully installed plugin: ${REF} (scope: user)\n` },
      'configure --values-stdin': {
        code: 0,
        stdout: 'Configuration saved. Restart Claude Code to apply it.\n',
      },
      'configure --json': { code: 0, stdout: configureJson(['api_url', 'api_key'], []) },
      list: { code: 0, stdout: pluginListJson(true) },
      'marketplace update': {
        code: 0,
        stdout: '✔ Successfully updated marketplace: verygoodplugins-mcp-automem\n',
      },
      update: { code: 0, stdout: 'automem is already at the latest version (0.19.3).\n' },
    };
  }

  function recordingRunner(
    replies: Record<string, Reply | ((call: Call) => Reply)> | ((call: Call) => Reply)
  ) {
    const calls: Call[] = [];
    const run = (
      _cmd: string,
      args: string[],
      options?: { input?: string; timeoutMs?: number }
    ) => {
      const call: Call = { args, input: options?.input, timeoutMs: options?.timeoutMs };
      calls.push(call);
      let reply: Reply;
      if (typeof replies === 'function') {
        reply = replies(call);
      } else {
        const entry = replies[subcommand(args)];
        reply = typeof entry === 'function' ? entry(call) : (entry ?? { code: 1 });
      }
      return { code: reply.code, stdout: reply.stdout ?? '', stderr: reply.stderr ?? '' };
    };
    return { run, calls };
  }

  const order = (calls: Call[]) => calls.map((call) => subcommand(call.args));

  it('saves the key on stdin and never in argv', async () => {
    const { run, calls } = recordingRunner(happyReplies());
    const result = await installClaudeCodePlugin({
      endpoint: 'http://127.0.0.1:8001',
      apiKey: KEY,
      dryRun: false,
      runCommand: run,
    });
    expect(result).toEqual({ keyState: 'delivered' });
    for (const call of calls) expect(call.args.join(' ')).not.toContain(KEY);
    const withInput = calls.filter((call) => call.input !== undefined);
    expect(withInput).toHaveLength(1);
    expect(withInput[0].args).toEqual(claudePluginConfigureArgs());
    expect(JSON.parse(withInput[0].input!)).toEqual({
      api_url: 'http://127.0.0.1:8001',
      api_key: KEY,
    });
    expect(order(calls)).toEqual([
      'marketplace list',
      'marketplace add',
      'install',
      'configure --values-stdin',
      'configure --json',
      'list',
    ]);
    expect(calls[2].args).toEqual(claudePluginInstallArgs({ endpoint: 'http://127.0.0.1:8001' }));
  });

  it('sends a key with quotes and a backslash as valid JSON', async () => {
    const tricky = 'k"ey\\with "quotes" and \\ slashes';
    const { run, calls } = recordingRunner(happyReplies());
    await expect(
      installClaudeCodePlugin({
        endpoint: 'http://127.0.0.1:8001',
        apiKey: tricky,
        dryRun: false,
        runCommand: run,
      })
    ).resolves.toEqual({ keyState: 'delivered' });
    const save = calls.find((call) => call.input !== undefined)!;
    expect(JSON.parse(save.input!).api_key).toBe(tricky);
  });

  it('reads back that the key is saved before trusting it', async () => {
    const { run } = recordingRunner({
      ...happyReplies(),
      'configure --json': { code: 0, stdout: configureJson(['api_url'], ['api_key']) },
    });
    await expect(
      installClaudeCodePlugin({
        endpoint: 'http://127.0.0.1:8001',
        apiKey: KEY,
        dryRun: false,
        runCommand: run,
      })
    ).resolves.toEqual({ keyState: 'not-saved' });
  });

  it('reports a Claude Code that rejects --values-stdin', async () => {
    const rejection = "error: unknown option '--values-stdin'";
    const { run } = recordingRunner({
      ...happyReplies(),
      'configure --values-stdin': { code: 1, stderr: `${rejection}\n` },
      'configure --json': { code: 0, stdout: configureJson(['api_url'], ['api_key']) },
    });
    let result: unknown;
    let thrown: unknown;
    try {
      result = await installClaudeCodePlugin({
        endpoint: 'http://127.0.0.1:8001',
        apiKey: KEY,
        dryRun: false,
        runCommand: run,
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeUndefined();
    expect(result).toEqual({ keyState: 'not-saved' });
    expect(JSON.stringify(result)).not.toContain('unknown option');
    const outcome = claudeCodePluginOutcome('not-saved', false, true);
    expect(JSON.stringify(outcome)).not.toContain('unknown option');
  });

  it('fails closed on output it cannot parse', async () => {
    const prose = 'Here is your configuration, friend.\n';
    const { run: unreadableConfig } = recordingRunner({
      ...happyReplies(),
      'configure --json': { code: 0, stdout: prose },
    });
    await expect(
      installClaudeCodePlugin({
        endpoint: 'http://127.0.0.1:8001',
        apiKey: KEY,
        dryRun: false,
        runCommand: unreadableConfig,
      })
    ).resolves.toEqual({ keyState: 'not-saved' });

    const { run: unreadableList } = recordingRunner({
      ...happyReplies(),
      list: { code: 0, stdout: prose },
    });
    await expect(
      installClaudeCodePlugin({
        endpoint: 'http://127.0.0.1:8001',
        apiKey: KEY,
        dryRun: false,
        runCommand: unreadableList,
      })
    ).resolves.toEqual({ keyState: 'plugin-outdated' });
  });

  it('updates an installed plugin that does not pass options, then checks again', async () => {
    let updated = false;
    const { run, calls } = recordingRunner({
      ...happyReplies(),
      list: () => ({ code: 0, stdout: pluginListJson(updated) }),
      update: () => {
        updated = true;
        return {
          code: 0,
          stdout:
            'Plugin "automem" updated from 0.19.3 to 0.20.0 for scope user. Restart to apply changes.\n',
        };
      },
    });
    await expect(
      installClaudeCodePlugin({
        endpoint: 'http://127.0.0.1:8001',
        apiKey: KEY,
        dryRun: false,
        runCommand: run,
      })
    ).resolves.toEqual({ keyState: 'delivered' });
    expect(order(calls)).toEqual([
      'marketplace list',
      'marketplace add',
      'install',
      'configure --values-stdin',
      'configure --json',
      'list',
      'marketplace update',
      'update',
      'list',
    ]);
    expect(calls.find((call) => call.args[2] === 'update')!.args).toEqual([
      'plugin',
      'marketplace',
      'update',
      'verygoodplugins-mcp-automem',
    ]);
    expect(calls.find((call) => call.args[1] === 'update')!.args).toEqual([
      'plugin',
      'update',
      REF,
    ]);
  });

  it('reports a plugin that still does not pass options after the update', async () => {
    const { run, calls } = recordingRunner({
      ...happyReplies(),
      list: { code: 0, stdout: pluginListJson(false) },
    });
    await expect(
      installClaudeCodePlugin({
        endpoint: 'http://127.0.0.1:8001',
        apiKey: KEY,
        dryRun: false,
        runCommand: run,
      })
    ).resolves.toEqual({ keyState: 'plugin-outdated' });
    expect(calls.filter((call) => call.args[1] === 'update')).toHaveLength(1);
    expect(order(calls).slice(-4)).toEqual(['list', 'marketplace update', 'update', 'list']);
  });

  it('pins the save exit code: a failed save is not-saved even if a key was saved earlier', async () => {
    const { run } = recordingRunner({
      ...happyReplies(),
      'configure --values-stdin': { code: 1, stderr: 'Error: something went wrong\n' },
      'configure --json': { code: 0, stdout: configureJson(['api_url', 'api_key'], []) },
    });
    await expect(
      installClaudeCodePlugin({
        endpoint: 'http://127.0.0.1:8001',
        apiKey: KEY,
        dryRun: false,
        runCommand: run,
      })
    ).resolves.toEqual({ keyState: 'not-saved' });
  });

  it('looks only at the automem entry of plugin list --json', async () => {
    const otherPlugin = {
      id: 'other@somewhere',
      version: '1.0.0',
      scope: 'user',
      enabled: true,
      mcpServers: { memory: { command: 'npx', args: ['other'], env: PLUGIN_ENV } },
    };
    const automemWithout = JSON.parse(pluginListJson(false))[0];
    const { run: otherFirst } = recordingRunner({
      ...happyReplies(),
      list: { code: 0, stdout: JSON.stringify([otherPlugin, automemWithout]) },
    });
    await expect(
      installClaudeCodePlugin({
        endpoint: 'http://127.0.0.1:8001',
        apiKey: KEY,
        dryRun: false,
        runCommand: otherFirst,
      })
    ).resolves.toEqual({ keyState: 'plugin-outdated' });

    const urlOnly = JSON.parse(pluginListJson(false))[0];
    urlOnly.mcpServers.memory.env = {
      CLAUDE_PLUGIN_OPTION_API_URL: PLUGIN_ENV.CLAUDE_PLUGIN_OPTION_API_URL,
    };
    const { run: urlMappingOnly } = recordingRunner({
      ...happyReplies(),
      list: { code: 0, stdout: JSON.stringify([urlOnly]) },
    });
    await expect(
      installClaudeCodePlugin({
        endpoint: 'http://127.0.0.1:8001',
        apiKey: KEY,
        dryRun: false,
        runCommand: urlMappingOnly,
      })
    ).resolves.toEqual({ keyState: 'plugin-outdated' });
  });

  it('skips the save for an endpoint that is not http(s) or has a control character', async () => {
    for (const endpoint of ['ftp://example.test', 'http://127.0.0.1:8001\n']) {
      const { run, calls } = recordingRunner(happyReplies());
      await expect(
        installClaudeCodePlugin({ endpoint, apiKey: KEY, dryRun: false, runCommand: run })
      ).resolves.toEqual({ keyState: 'not-saved' });
      expect(calls.some((call) => call.input !== undefined)).toBe(false);
    }
  });

  it('no key, default endpoint', async () => {
    const { run, calls } = recordingRunner({
      ...happyReplies(),
      'configure --json': { code: 0, stdout: configureJson(['api_url'], ['api_key']) },
    });
    await expect(
      installClaudeCodePlugin({
        endpoint: 'http://127.0.0.1:8001/',
        dryRun: false,
        runCommand: run,
      })
    ).resolves.toEqual({ keyState: 'not-needed' });
    const save = calls.find((call) => call.input !== undefined)!;
    expect(JSON.parse(save.input!)).toEqual({ api_url: 'http://127.0.0.1:8001/' });
    expect(calls.some((call) => call.args[1] === 'list' || call.args[1] === 'update')).toBe(false);
  });

  it('no key, non-default endpoint, plugin without the mapping', async () => {
    const { run } = recordingRunner({
      ...happyReplies(),
      'configure --json': { code: 0, stdout: configureJson(['api_url'], ['api_key']) },
      list: { code: 0, stdout: pluginListJson(false) },
    });
    await expect(
      installClaudeCodePlugin({
        endpoint: 'https://memory.example.com',
        dryRun: false,
        runCommand: run,
      })
    ).resolves.toEqual({ keyState: 'plugin-outdated' });
  });

  it('no key now, but one saved earlier', async () => {
    const { run } = recordingRunner(happyReplies());
    await expect(
      installClaudeCodePlugin({
        endpoint: 'http://127.0.0.1:8001',
        dryRun: false,
        runCommand: run,
      })
    ).resolves.toEqual({ keyState: 'stale-key' });
  });

  it('skips the save for a value with a control character', async () => {
    const { run, calls } = recordingRunner(happyReplies());
    await expect(
      installClaudeCodePlugin({
        endpoint: 'http://127.0.0.1:8001',
        apiKey: 'sk-line-one\nline-two',
        dryRun: false,
        runCommand: run,
      })
    ).resolves.toEqual({ keyState: 'not-saved' });
    expect(calls.some((call) => call.input !== undefined)).toBe(false);
  });

  it('output of claude never reaches a message', async () => {
    const leaky = (code: number) => (): Reply => ({
      code,
      stdout: `echo ${KEY} verygoodplugins-mcp-automem`,
      stderr: `stderr ${KEY}`,
    });
    for (const failing of ['none', 'marketplace add', 'install', 'configure --values-stdin']) {
      const { run } = recordingRunner((call) => {
        const key = subcommand(call.args);
        if (key === 'marketplace list') return { code: 0, stdout: `no marketplaces ${KEY}` };
        return leaky(key === failing ? 1 : 0)();
      });
      let result: unknown;
      try {
        result = await installClaudeCodePlugin({
          endpoint: 'http://127.0.0.1:8001',
          apiKey: KEY,
          dryRun: false,
          runCommand: run,
        });
      } catch (error) {
        expect(error).toBeInstanceOf(InstallError);
        const installError = error as InstallError;
        expect(installError.message).not.toContain(KEY);
        expect(installError.hint ?? '').not.toContain(KEY);
        continue;
      }
      expect(JSON.stringify(result)).not.toContain(KEY);
      const outcome = claudeCodePluginOutcome(
        (result as { keyState: Parameters<typeof claudeCodePluginOutcome>[0] }).keyState,
        false,
        true
      );
      expect(JSON.stringify(outcome)).not.toContain(KEY);
    }
  });

  it('dry run runs nothing', async () => {
    const { run, calls } = recordingRunner(happyReplies());
    await expect(
      installClaudeCodePlugin({
        endpoint: 'http://x',
        apiKey: 'sk-1',
        dryRun: true,
        runCommand: run,
      })
    ).resolves.toEqual({ keyState: 'not-needed' });
    expect(calls).toEqual([]);
  });

  it('passes a time limit on every call', async () => {
    let updated = false;
    const { run, calls } = recordingRunner({
      ...happyReplies(),
      list: () => ({ code: 0, stdout: pluginListJson(updated) }),
      update: () => {
        updated = true;
        return { code: 0 };
      },
    });
    await installClaudeCodePlugin({
      endpoint: 'http://127.0.0.1:8001',
      apiKey: KEY,
      dryRun: false,
      runCommand: run,
    });
    expect(calls.length).toBe(9);
    for (const call of calls) {
      expect(call.timeoutMs, subcommand(call.args)).toBeGreaterThan(0);
    }
    const timeoutOf = (key: string) =>
      calls.find((call) => subcommand(call.args) === key)!.timeoutMs;
    expect(timeoutOf('marketplace list')).toBe(30_000);
    expect(timeoutOf('configure --values-stdin')).toBe(30_000);
    expect(timeoutOf('configure --json')).toBe(30_000);
    expect(timeoutOf('list')).toBe(30_000);
    expect(timeoutOf('marketplace add')).toBe(180_000);
    expect(timeoutOf('install')).toBe(180_000);
    expect(timeoutOf('marketplace update')).toBe(180_000);
    expect(timeoutOf('update')).toBe(180_000);
  });

  it('claudeCodePluginOutcome gives each key state its row and follow-up', () => {
    const installed = 'Claude Code plugin installed';
    expect(claudeCodePluginOutcome('delivered', false, true)).toEqual({ ok: true, row: installed });
    expect(claudeCodePluginOutcome('not-needed', false, false)).toEqual({
      ok: true,
      row: installed,
    });

    // stale-key is a note, never a failure: no follow-up, no exit code.
    const staleNote =
      'Claude Code still has an AutoMem API key saved by an earlier install and may keep sending it to this server. AutoMem 0.17.0 and later always needs a key, including local Docker installs. If this server uses a different key, or is 0.16.3 or older and has none, run  claude plugin uninstall automem@verygoodplugins-mcp-automem  and re-run the installer.';
    expect(claudeCodePluginOutcome('stale-key', false, false)).toEqual({
      ok: true,
      row: installed,
      note: staleNote,
    });
    expect(claudeCodePluginOutcome('stale-key', true, false)).toEqual({
      ok: false,
      row: 'Claude Code plugin installed; tool pre-approval needs a manual step',
      note: staleNote,
    });

    const notSaved = claudeCodePluginOutcome('not-saved', false, true);
    expect(notSaved.ok).toBe(false);
    expect(notSaved.row).toBe('Claude Code plugin needs API key configuration');
    expect(notSaved.failure?.nonBlocking).toBeUndefined();
    expect(notSaved.failure?.hint).toBe(
      'Claude Code plugin: the API key could not be saved. Update Claude Code and re-run the installer, or export AUTOMEM_API_URL and AUTOMEM_API_KEY before using Claude Code.'
    );

    const outdated = claudeCodePluginOutcome('plugin-outdated', false, true);
    expect(outdated.ok).toBe(false);
    expect(outdated.row).toBe('Claude Code plugin cannot use the saved settings yet');
    expect(outdated.failure?.nonBlocking).toBeUndefined();
    expect(outdated.failure?.hint).toBe(
      'Claude Code plugin: could not confirm that the installed plugin passes the saved endpoint and API key to the memory server, and updating the plugin did not help. Export AUTOMEM_API_URL and AUTOMEM_API_KEY before using Claude Code, then re-run the installer after updating Claude Code or after the next AutoMem plugin release.'
    );
    // Without a key only the endpoint has to reach the server.
    const outdatedNoKey = claudeCodePluginOutcome('plugin-outdated', false, false);
    expect(outdatedNoKey.ok).toBe(false);
    expect(outdatedNoKey.row).toBe('Claude Code plugin cannot use the saved settings yet');
    expect(outdatedNoKey.failure?.nonBlocking).toBeUndefined();
    expect(outdatedNoKey.failure?.hint).toBe(
      'Claude Code plugin: could not confirm that the installed plugin passes the saved endpoint to the memory server, and updating the plugin did not help. Export AUTOMEM_API_URL before using Claude Code, then re-run the installer after updating Claude Code or after the next AutoMem plugin release.'
    );

    // Pre-approval failed and nothing blocking: the pre-approval row, as before.
    expect(claudeCodePluginOutcome('delivered', true, true)).toEqual({
      ok: false,
      row: 'Claude Code plugin installed; tool pre-approval needs a manual step',
    });
    // A blocking state's row wins over the pre-approval row.
    const blockingWins = claudeCodePluginOutcome('not-saved', true, true);
    expect(blockingWins.ok).toBe(false);
    expect(blockingWins.row).toBe('Claude Code plugin needs API key configuration');
    expect(blockingWins.failure?.hint).toBe(notSaved.failure?.hint);
  });

  it('skips marketplace add when the marketplace is already registered', async () => {
    const { run, calls } = recordingRunner({
      ...happyReplies(),
      'marketplace list': {
        code: 0,
        stdout:
          'Configured marketplaces:\n\n  ❯ verygoodplugins-mcp-automem\n    Source: GitHub (verygoodplugins/mcp-automem)\n',
      },
    });
    await expect(
      installClaudeCodePlugin({
        endpoint: 'http://127.0.0.1:8001',
        apiKey: KEY,
        dryRun: false,
        runCommand: run,
      })
    ).resolves.toEqual({ keyState: 'delivered' });
    expect(calls.some((call) => call.args[2] === 'add')).toBe(false);
    expect(calls.some((call) => call.args[1] === 'install')).toBe(true);
  });

  it('throws (to trigger the manual fallback) when the marketplace add hard-fails', async () => {
    const { run, calls } = recordingRunner({
      ...happyReplies(),
      'marketplace add': { code: 1, stderr: 'network unreachable' },
    });
    await expect(
      installClaudeCodePlugin({ endpoint: 'http://x', dryRun: false, runCommand: run })
    ).rejects.toThrow(InstallError);
    expect(calls.some((call) => call.args[1] === 'install')).toBe(false);
  });

  it('throws (to trigger the manual fallback) when the install hard-fails', async () => {
    const { run, calls } = recordingRunner({
      ...happyReplies(),
      install: { code: 1, stderr: 'network unreachable' },
    });
    await expect(
      installClaudeCodePlugin({ endpoint: 'http://x', dryRun: false, runCommand: run })
    ).rejects.toThrow(InstallError);
    expect(calls.some((call) => call.input !== undefined)).toBe(false);
  });

  it('treats an already-installed non-zero exit as success', async () => {
    const { run } = recordingRunner({
      ...happyReplies(),
      install: { code: 1, stderr: 'Plugin automem is already installed' },
    });
    await expect(
      installClaudeCodePlugin({
        endpoint: 'http://127.0.0.1:8001',
        apiKey: KEY,
        dryRun: false,
        runCommand: run,
      })
    ).resolves.toEqual({ keyState: 'delivered' });
  });

  it('detects the claude binary as a prerequisite', () => {
    const env = detectInstallEnvironment({ commandExists: (c) => c === 'claude' });
    expect(env.prerequisites.claude).toBe(true);
  });

  it('plans a real plugin install (install-agent) when claude is on PATH', () => {
    const env = detectInstallEnvironment({
      homeDir: '/Users/tester',
      commandExists: (c) => c === 'claude',
    });
    const plan = buildInstallPlan({
      options: { ...parseInstallArgs([], {}), target: 'existing', endpoint: 'http://x' },
      environment: env,
    });
    const action = plan.actions.find((a) => a.client === 'claude-code');
    expect(action?.kind).toBe('install-agent');
  });

  it('falls back to a manual step for the plugin when claude is absent', () => {
    const env = detectInstallEnvironment({ commandExists: () => false });
    const plan = buildInstallPlan({
      options: { ...parseInstallArgs([], {}), target: 'existing', endpoint: 'http://x' },
      environment: env,
    });
    const action = plan.actions.find((a) => a.client === 'claude-code');
    expect(action?.kind).toBe('manual-step');
  });

  it('plugin-mode plan lists the settings.json allow-rule write', () => {
    const homeDir = '/Users/tester';
    for (const claudeOnPath of [true, false]) {
      const env = detectInstallEnvironment({
        homeDir,
        cwd: '/repo/project',
        commandExists: (c) => (c === 'claude' ? claudeOnPath : true),
        pathExists: () => true,
      });
      const plan = buildInstallPlan({
        options: {
          ...parseInstallArgs([], {}),
          target: 'existing',
          endpoint: 'http://x',
          clients: ['claude-code'],
          claudeCodeMode: 'plugin',
        },
        environment: env,
      });
      const action = plan.actions.find((a) => a.client === 'claude-code');
      expect(action?.kind).toBe(claudeOnPath ? 'install-agent' : 'manual-step');
      expect(action?.paths).toContain(path.join(homeDir, '.claude', 'settings.json'));
      expect(action?.detail).toMatch(/and pre-approve its memory tools\.?$/);
    }
  });

  it('plan review explains the plugin step even though it now lists a path', () => {
    const homeDir = '/Users/tester';
    const plan = buildInstallPlan({
      options: {
        ...parseInstallArgs([], {}),
        target: 'existing',
        endpoint: 'http://x',
        clients: ['claude-code'],
        claudeCodeMode: 'plugin',
      },
      environment: detectInstallEnvironment({
        homeDir,
        cwd: '/repo/project',
        commandExists: () => true,
        pathExists: () => true,
      }),
    });

    const rendered = renderInstallPlan(plan);
    expect(rendered).toContain('claude plugin install');
    expect(rendered).toContain('pre-approve its memory tools');
    expect(rendered).toContain(path.join(homeDir, '.claude', 'settings.json'));
  });

  it('plan text says the endpoint and key are saved in Claude Code, without the key', () => {
    const secret = 'sk-plan-secret-456';
    const plan = buildInstallPlan({
      options: {
        ...parseInstallArgs([], {}),
        target: 'existing',
        endpoint: 'http://x',
        apiKey: secret,
        clients: ['claude-code'],
        claudeCodeMode: 'plugin',
      },
      environment: detectInstallEnvironment({
        homeDir: '/Users/tester',
        cwd: '/repo/project',
        commandExists: () => true,
        pathExists: () => true,
      }),
    });
    const action = plan.actions.find((a) => a.client === 'claude-code');
    expect(action?.kind).toBe('install-agent');
    expect(action?.detail).toContain('claude plugin install');
    expect(action?.detail).toBe(
      'Add the marketplace, install the plugin via `claude plugin install` (the MCP server, hooks, and skill come bundled), save the endpoint and any API key in Claude Code, and pre-approve its memory tools.'
    );
    expect(action?.detail).toMatch(/pre-approve its memory tools\.$/);
    const rendered = renderInstallPlan(plan);
    expect(rendered).toContain('save the endpoint and any API key');
    expect(rendered).not.toContain(secret);
  });

  it('path-writing agent installs still render without their detail', () => {
    const plan = buildInstallPlan({
      options: {
        ...parseInstallArgs([], {}),
        target: 'existing',
        endpoint: 'http://x',
        clients: ['codex'],
      },
      environment: detectInstallEnvironment({
        homeDir: '/Users/tester',
        cwd: '/repo/project',
        commandExists: () => true,
        pathExists: () => true,
      }),
    });
    const codex = plan.actions.find((a) => a.client === 'codex');

    expect(codex?.paths.length).toBeGreaterThan(0);
    expect(renderInstallPlan(plan)).not.toContain(codex!.detail);
  });

  it('plugin fallback plans no ~/.claude write on a machine without Claude Code', () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-plan-noclaude-'));
    try {
      const planFor = () =>
        buildInstallPlan({
          options: {
            ...parseInstallArgs([], {}),
            target: 'existing',
            endpoint: 'http://x',
            clients: ['claude-code'],
            claudeCodeMode: 'plugin',
          },
          environment: detectInstallEnvironment({
            homeDir: tmpHome,
            cwd: '/repo/project',
            commandExists: (c) => c !== 'claude',
          }),
        }).actions.find((a) => a.client === 'claude-code');

      const without = planFor();
      expect(without?.kind).toBe('manual-step');
      expect(without?.paths).toEqual([]);
      expect(without?.detail).not.toContain('pre-approve');

      fs.mkdirSync(path.join(tmpHome, '.claude'));
      const withDir = planFor();
      expect(withDir?.kind).toBe('manual-step');
      expect(withDir?.paths).toEqual([path.join(tmpHome, '.claude', 'settings.json')]);
      expect(withDir?.detail).toMatch(/and pre-approve its memory tools\.?$/);
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });
});

describe('clientsWithBlockingFailures', () => {
  it('ignores a lone non-blocking pre-approval failure', () => {
    expect(clientsWithBlockingFailures([{ client: 'claude-code', nonBlocking: true }])).toEqual(
      new Set()
    );
  });

  it('counts the client once a blocking failure is added for it', () => {
    expect(
      clientsWithBlockingFailures([
        { client: 'claude-code', nonBlocking: true },
        { client: 'claude-code' },
      ])
    ).toEqual(new Set(['claude-code']));
  });
});

// The stdio server loads the project .env at startup, so a credential left behind
// there is live regardless of what the installer resolved in memory. These assert the
// file contents for exactly that reason.
it('tells what an earlier .env still holds, without its values', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-env-note-'));
  const envPath = path.join(dir, '.env');
  const note = (text: string) => {
    fs.writeFileSync(envPath, text);
    return unusedEnvNote(envPath);
  };
  try {
    expect(unusedEnvNote(envPath)).toBeUndefined();
    expect(note('OTHER=1\nAUTOMEM_API_KEY=\n')).toBeUndefined();
    const both = note('AUTOMEM_ENDPOINT=https://old.example\nAUTOMEM_API_TOKEN=fake-key\n');
    expect(both).toContain(`${envPath} still holds the AutoMem API URL and API key`);
    expect(both).not.toContain('fake-key');
    expect(note('AUTOMEM_API_KEY="fake-key"\n')).toContain('still holds the AutoMem API key of');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('writeProjectEnv credential pairing', () => {
  let tmpDir: string;
  let envPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-project-env-'));
    envPath = path.join(tmpDir, '.env');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('removes a persisted key when the endpoint changes and no new key was resolved', () => {
    fs.writeFileSync(
      envPath,
      'AUTOMEM_API_URL=https://old.example.test\nAUTOMEM_API_KEY=sk-old\nOTHER=keep\n'
    );

    const result = writeProjectEnv({ envPath, endpoint: 'https://new.example.test' });

    const written = fs.readFileSync(envPath, 'utf8');
    expect(written).not.toContain('sk-old');
    expect(written).not.toMatch(/^AUTOMEM_API_KEY=/m);
    expect(written).toContain('AUTOMEM_API_URL=https://new.example.test');
    expect(written).toContain('OTHER=keep');
    expect(result.removedKeys).toEqual(['AUTOMEM_API_KEY']);
    expect(result.previousEndpoint).toBe('https://old.example.test');
  });

  it('removes the deprecated AUTOMEM_API_TOKEN alias too', () => {
    fs.writeFileSync(
      envPath,
      'AUTOMEM_API_URL=https://old.example.test\nAUTOMEM_API_TOKEN=sk-legacy\n'
    );

    writeProjectEnv({ envPath, endpoint: 'https://new.example.test' });

    const written = fs.readFileSync(envPath, 'utf8');
    expect(written).not.toContain('sk-legacy');
    expect(written).not.toMatch(/^AUTOMEM_API_TOKEN=/m);
  });

  it('removes both alias spellings when the file carries both', () => {
    fs.writeFileSync(
      envPath,
      [
        'AUTOMEM_API_URL=https://old.example.test',
        'AUTOMEM_API_KEY=sk-old',
        'AUTOMEM_API_TOKEN=sk-old',
        '',
      ].join('\n')
    );

    const result = writeProjectEnv({ envPath, endpoint: 'https://new.example.test' });

    expect(fs.readFileSync(envPath, 'utf8')).not.toContain('sk-old');
    expect(result.removedKeys).toEqual(['AUTOMEM_API_KEY', 'AUTOMEM_API_TOKEN']);
  });

  // The common re-run. Dropping the key here would break every unflagged re-install.
  it('keeps the persisted key when the endpoint is unchanged', () => {
    fs.writeFileSync(
      envPath,
      'AUTOMEM_API_URL=https://same.example.test\nAUTOMEM_API_KEY=sk-keep\n'
    );

    const result = writeProjectEnv({ envPath, endpoint: 'https://same.example.test' });

    expect(fs.readFileSync(envPath, 'utf8')).toContain('AUTOMEM_API_KEY=sk-keep');
    expect(result.removedKeys).toEqual([]);
  });

  it('treats a trailing slash as the same endpoint', () => {
    fs.writeFileSync(
      envPath,
      'AUTOMEM_API_URL=https://same.example.test/\nAUTOMEM_API_KEY=sk-keep\n'
    );

    writeProjectEnv({ envPath, endpoint: 'https://same.example.test' });

    expect(fs.readFileSync(envPath, 'utf8')).toContain('AUTOMEM_API_KEY=sk-keep');
  });

  it('overwrites rather than removes when a new key was resolved for the new endpoint', () => {
    fs.writeFileSync(envPath, 'AUTOMEM_API_URL=https://old.example.test\nAUTOMEM_API_KEY=sk-old\n');

    const result = writeProjectEnv({
      envPath,
      endpoint: 'https://new.example.test',
      apiKey: 'sk-new',
    });

    const written = fs.readFileSync(envPath, 'utf8');
    expect(written).toContain('AUTOMEM_API_KEY=sk-new');
    expect(written).not.toContain('sk-old');
    expect(result.removedKeys).toEqual([]);
  });

  // A .env naming a key but no URL is not evidence of a mismatch, so it is left alone
  // rather than guessed at.
  it('leaves a key alone when the file has no endpoint to compare against', () => {
    fs.writeFileSync(envPath, 'AUTOMEM_API_KEY=sk-unbound\n');

    const result = writeProjectEnv({ envPath, endpoint: 'https://new.example.test' });

    expect(fs.readFileSync(envPath, 'utf8')).toContain('AUTOMEM_API_KEY=sk-unbound');
    expect(result.removedKeys).toEqual([]);
  });

  // Every one of these is valid dotenv syntax naming the SAME endpoint. A hand-rolled
  // reader that unwrapped only double quotes and ignored comments compared the raw text
  // and removed a still-valid key, leaving the project unauthenticated.
  it.each([
    ['single quotes', "AUTOMEM_API_URL='https://same.example.test'"],
    ['double quotes', 'AUTOMEM_API_URL="https://same.example.test"'],
    ['a trailing comment', 'AUTOMEM_API_URL=https://same.example.test # production'],
    ['an export prefix', 'export AUTOMEM_API_URL=https://same.example.test'],
    ['surrounding whitespace', 'AUTOMEM_API_URL=   https://same.example.test   '],
  ])('keeps the key when the endpoint is written with %s', (_label, line) => {
    fs.writeFileSync(envPath, `${line}\nAUTOMEM_API_KEY=sk-keep\n`);

    const result = writeProjectEnv({ envPath, endpoint: 'https://same.example.test' });

    expect(result.previousEndpoint).toBe('https://same.example.test');
    expect(result.removedKeys).toEqual([]);
    expect(fs.readFileSync(envPath, 'utf8')).toContain('sk-keep');
  });

  // The reader (dotenv) accepts `export KEY=value`; the remover did not. So the key was
  // correctly identified as stale, removal was requested, and the line survived —
  // leaving the old credential live against the new endpoint.
  it('removes an export-prefixed key when the endpoint changes', () => {
    fs.writeFileSync(
      envPath,
      'export AUTOMEM_API_URL=https://old.example.test\nexport AUTOMEM_API_KEY=sk-old\n'
    );

    const result = writeProjectEnv({ envPath, endpoint: 'https://new.example.test' });

    expect(result.removedKeys).toEqual(['AUTOMEM_API_KEY']);
    // Asserted through the parser that actually loads this file, not against raw text.
    const effective = parseDotenvForTest(fs.readFileSync(envPath, 'utf8'));
    expect(effective.AUTOMEM_API_KEY).toBeUndefined();
    expect(effective.AUTOMEM_API_URL).toBe('https://new.example.test');
  });

  it('still removes the key when a quoted endpoint genuinely differs', () => {
    fs.writeFileSync(
      envPath,
      "AUTOMEM_API_URL='https://old.example.test'\nAUTOMEM_API_KEY=sk-old\n"
    );

    const result = writeProjectEnv({ envPath, endpoint: 'https://new.example.test' });

    expect(result.removedKeys).toEqual(['AUTOMEM_API_KEY']);
    expect(fs.readFileSync(envPath, 'utf8')).not.toContain('sk-old');
  });

  // dotenv applies the LAST assignment, and dotenv is what loads this file at server
  // startup. Reading the first one reported a stale endpoint, so a key issued for the
  // effective endpoint looked paired with the earlier line and survived a real change.
  it('uses the last endpoint assignment when .env has duplicates', () => {
    fs.writeFileSync(
      envPath,
      [
        'AUTOMEM_API_URL=https://first.example.test',
        'AUTOMEM_API_URL=https://effective.example.test',
        'AUTOMEM_API_KEY=sk-effective',
        '',
      ].join('\n')
    );

    const result = writeProjectEnv({ envPath, endpoint: 'https://first.example.test' });

    const written = fs.readFileSync(envPath, 'utf8');
    expect(result.previousEndpoint).toBe('https://effective.example.test');
    expect(result.removedKeys).toEqual(['AUTOMEM_API_KEY']);
    expect(written).not.toContain('sk-effective');
  });

  it('compares against the deprecated AUTOMEM_ENDPOINT spelling as well', () => {
    fs.writeFileSync(
      envPath,
      'AUTOMEM_ENDPOINT=https://old.example.test\nAUTOMEM_API_KEY=sk-old\n'
    );

    const result = writeProjectEnv({ envPath, endpoint: 'https://new.example.test' });

    expect(fs.readFileSync(envPath, 'utf8')).not.toContain('sk-old');
    expect(result.removedKeys).toEqual(['AUTOMEM_API_KEY']);
  });
});

describe('local-Docker-first defaults', () => {
  it('defaults to local Docker unless the user names an endpoint or target', () => {
    expect(defaultInstallTarget({})).toBe('local');
    expect(defaultInstallTarget({ endpoint: 'https://memory.example' })).toBe('existing');
    expect(defaultInstallTarget({ target: 'cloud', endpoint: 'https://x' })).toBe('cloud');
    expect(parseInstallArgs([], {}).target).toBeUndefined();
    expect(defaultInstallTarget(parseInstallArgs(['--mcp-url', 'https://b.example'], {}))).toBe(
      'existing'
    );
    expect(defaultInstallTarget(parseInstallArgs(['--auth', 'oauth'], {}))).toBe('existing');
    expect(defaultInstallTarget(parseInstallArgs(['--transport', 'stdio'], {}))).toBe('local');
    expect(
      defaultInstallTarget(parseInstallArgs([], { AUTOMEM_MCP_URL: 'https://b.example' }))
    ).toBe('local');
  });

  it('parses --install-docker and its env twin, off by default', () => {
    expect(parseInstallArgs([], {}).installDocker).toBeUndefined();
    expect(parseInstallArgs(['--install-docker'], {}).installDocker).toBe(true);
    expect(parseInstallArgs([], { AUTOMEM_INSTALL_DOCKER: '1' }).installDocker).toBe(true);
  });

  describe('ensureDockerRunning', () => {
    const linux = (dockerPresent: boolean) =>
      detectInstallEnvironment({
        platform: 'linux',
        pathExists: () => false,
        commandExists: (command) => (command === 'docker' ? dockerPresent : true),
      });
    const statuses = (...sequence: DockerStatus[]) => {
      const queue = [...sequence];
      return vi.fn(() => queue.shift() ?? sequence[sequence.length - 1]);
    };
    const instantWait: typeof waitForDocker = (params) =>
      waitForDocker({ ...params, delay: async () => {} });

    it('returns without launching anything when Docker already answers', async () => {
      const launch = vi.fn(() => true);
      await ensureDockerRunning(linux(true), false, true, false, {
        status: statuses('running'),
        launch,
      });
      expect(launch).not.toHaveBeenCalled();
    });

    it('stops with group instructions right after a fresh Linux install instead of launching Docker', async () => {
      const launch = vi.fn(() => true);
      const wait = vi.fn(instantWait);
      const run = vi.fn(() => true);
      const error = await ensureDockerRunning(linux(false), false, false, true, {
        commandExists: () => true,
        run,
        status: statuses('permission-denied'),
        launch,
        wait,
      }).catch((err) => err);
      expect(run).toHaveBeenCalledOnce();
      expect(error).toBeInstanceOf(InstallError);
      expect(error.message).toContain('your user cannot use it');
      expect(error.hint).toContain('sudo usermod -aG docker "$USER"');
      expect(launch).not.toHaveBeenCalled();
      expect(wait).not.toHaveBeenCalled();
    });

    it('reports a permission problem that only shows up once the daemon is reachable', async () => {
      const launch = vi.fn(() => true);
      const error = await ensureDockerRunning(linux(true), false, true, false, {
        status: statuses('unavailable', 'unavailable', 'permission-denied'),
        launch,
        wait: instantWait,
      }).catch((err) => err);
      expect(launch).toHaveBeenCalledOnce();
      expect(error).toBeInstanceOf(InstallError);
      expect(error.hint).toContain('usermod');
    });

    it('still waits for a daemon that is merely starting, then succeeds', async () => {
      const status = statuses('unavailable', 'unavailable', 'running');
      await ensureDockerRunning(linux(true), false, true, false, {
        status,
        launch: () => true,
        wait: instantWait,
      });
      expect(status).toHaveBeenCalledTimes(3);
    });

    it('keeps the timeout error for a daemon that never comes up', async () => {
      const error = await ensureDockerRunning(linux(true), false, true, false, {
        status: statuses('unavailable'),
        launch: () => true,
        wait: (params) => instantWait({ ...params, attempts: 3 }),
      }).catch((err) => err);
      expect(error.message).toContain('did not start in time');
    });
  });

  describe('ensureDockerInstalled', () => {
    const missing = () =>
      detectInstallEnvironment({
        platform: 'darwin',
        pathExists: () => false,
        commandExists: (command) => command !== 'docker',
      });

    it('does nothing when Docker is present', async () => {
      const run = vi.fn(() => true);
      const environment = detectInstallEnvironment({ commandExists: () => true });
      await ensureDockerInstalled(environment, false, false, false, { run });
      expect(run).not.toHaveBeenCalled();
    });

    it('never installs software without consent, and says how to consent', async () => {
      const run = vi.fn(() => true);
      const error = await ensureDockerInstalled(missing(), false, true, false, {
        commandExists: () => true,
        run,
      }).catch((err) => err);
      expect(error).toBeInstanceOf(InstallError);
      expect(error.hint).toContain('--install-docker');
      expect(error.hint).toContain('brew install --cask docker-desktop');
      expect(run).not.toHaveBeenCalled();
    });

    it('installs with --install-docker and records that Docker is now present', async () => {
      const run = vi.fn(() => true);
      const environment = missing();
      await ensureDockerInstalled(environment, false, false, true, {
        commandExists: () => true,
        run,
      });
      expect(run).toHaveBeenCalledWith('brew', ['install', '--cask', 'docker-desktop']);
      expect(environment.prerequisites.docker).toBe(true);
    });

    it('falls back to the download page when the installer fails or no route exists', async () => {
      const failed = await ensureDockerInstalled(missing(), false, false, true, {
        commandExists: () => true,
        run: () => false,
      }).catch((err) => err);
      expect(failed.message).toContain('did not finish installing');
      const none = await ensureDockerInstalled(missing(), false, false, true, {
        commandExists: () => false,
      }).catch((err) => err);
      expect(none.hint).toContain('docker-desktop');
    });
  });
});

describe('local server wait', () => {
  const ENDPOINT = 'http://127.0.0.1:8001';
  const DOWNLOAD_PHASE = 'Downloading the embedding model (~1.2GB, first run only)';
  const DOWNLOAD_TAIL = [
    '2026-11-25 10:44:59,667 | INFO | automem.embedding.fastembed | Downloading BAAI/bge-large-en-v1.5 embedding model (~1.2GB, first time only)',
    'Model will be cached to: /root/.config/automem/models',
    'This may take 1-2 minutes...',
  ];
  const RETRY =
    'npx @verygoodplugins/mcp-automem@latest install --target local --local-dir ~/.automem/server --yes';
  const FULL_WAIT_MESSAGE =
    'AutoMem endpoint did not become healthy after 151 attempts: Could not reach AutoMem endpoint http://127.0.0.1:8001: fetch failed';
  const refused = async (): Promise<never> => {
    throw new TypeError('fetch failed');
  };
  const containerProbe = (overrides: Partial<ApiContainerProbe> = {}): ApiContainerProbe => ({
    status: 'running',
    restarting: false,
    exitCode: 0,
    restartCount: 0,
    logTail: [],
    ...overrides,
  });

  it('waits five minutes for a local server', () => {
    expect(LOCAL_SERVER_WAIT_MS).toBe(300_000);
  });

  const degraded = {
    status: 'degraded',
    falkordb: 'connected',
    qdrant: 'connected',
    vector_dimensions: { provider: 768, collection: 1024 },
  };

  async function localWaitError(health: object, apiLogs = '') {
    vi.useFakeTimers();
    try {
      const wait = waitForLocalServer({
        endpoint: ENDPOINT,
        requireHealthy: true,
        deadlineMs: 2000,
        fetchFn: async () => Response.json(health),
        onProgress: () => {},
      });
      await vi.advanceTimersByTimeAsync(2000);
      const result = await wait;
      if (result.ok || result.aborted || result.reason)
        throw new Error('Expected a readiness timeout');
      return localHealthTimeoutError({
        healthIssue: result.healthIssue,
        waitedMs: result.waitedMs,
        endpoint: ENDPOINT,
        localDir: '/tmp/automem-server',
        waitMessage: result.message,
        retryCommand: RETRY,
        inspect: { apiLogs },
      });
    } finally {
      vi.useRealTimers();
    }
  }

  it('explains a provider size mismatch even if old logs show a connection failure', async () => {
    const error = await localWaitError(degraded, 'Qdrant connection refused during startup');
    expect(error.message).toContain('AutoMem answered');
    expect(error.hint).toMatch(/embedding model.*768.*1024/i);
    expect(error.hint).toContain('model that created this collection');
    expect(error.hint).toContain('docker compose logs');
    expect(error.hint).toContain(ENDPOINT + '/health');
    expect(error.hint).not.toMatch(/not connected|docker compose down|wrong Docker network/);
  });

  it.each([
    undefined,
    { provider: 'untrusted', collection: 1024 },
    { provider: 1024, collection: 1024, configured: 768, mismatch: true },
  ])('does not guess the cause of sync drift with dimensions %j', async (vector_dimensions) => {
    const error = await localWaitError({
      ...degraded,
      sync_status: 'drift_detected',
      vector_dimensions,
    });
    expect(error.hint).toContain('degraded');
    expect(error.hint).not.toMatch(/untrusted|embedding model|not connected|docker compose down/i);
  });

  it('keeps network recovery when a store is disconnected', async () => {
    const error = await localWaitError({ ...degraded, falkordb: 'disconnected' });
    expect(error.hint).toContain('docker compose down');
    expect(error.hint).not.toContain('768');
  });

  it('acknowledges an earlier response without reusing stale sizes after a timeout', async () => {
    let attempts = 0;
    const result = await waitForAutoMemEndpoint({
      endpoint: ENDPOINT,
      requireHealthy: true,
      attempts: 2,
      intervalMs: 1,
      fetchFn: async () => {
        if (++attempts === 1) return Response.json(degraded);
        throw new DOMException('timed out', 'AbortError');
      },
    });
    if (result.ok) throw new Error('Expected the final probe to fail');
    const error = localHealthTimeoutError({
      endpoint: ENDPOINT,
      localDir: '/tmp/automem-server',
      waitMessage: result.message,
      healthIssue: result.healthIssue,
      waitedMs: LOCAL_SERVER_WAIT_MS,
      retryCommand: RETRY,
      inspect: {},
    });
    expect(error.message).toContain('AutoMem answered');
    expect(error.hint).toContain('last check');
    expect(error.hint).not.toMatch(/768|still be starting|docker compose down/);
  });

  it('keeps waiting until the provider adopts the collection size', async () => {
    const healthy = {
      ...degraded,
      status: 'healthy',
      vector_dimensions: { configured: 768, provider: 1024, collection: 1024, mismatch: true },
    };
    let attempts = 0;
    const result = await waitForAutoMemEndpoint({
      endpoint: ENDPOINT,
      requireHealthy: true,
      attempts: 2,
      intervalMs: 1,
      fetchFn: async () => Response.json(++attempts === 1 ? degraded : healthy),
    });
    expect(result).toEqual({ ok: true });
    expect(attempts).toBe(2);
  });

  it('waitForAutoMemEndpoint stops at once when abortCheck returns a reason', async () => {
    let fetches = 0;
    let checks = 0;
    const result = await waitForAutoMemEndpoint({
      endpoint: ENDPOINT,
      fetchFn: async () => {
        fetches += 1;
        throw new TypeError('fetch failed');
      },
      attempts: 10,
      intervalMs: 1,
      abortCheck: () => {
        checks += 1;
        return checks === 1 ? undefined : 'the flask-api container exited with code 1';
      },
    });
    expect(result).toMatchObject({ ok: false, aborted: true });
    if (!result.ok) expect(result.message).toContain('the flask-api container exited with code 1');
    expect(fetches).toBe(1);
  });

  it('waitForAutoMemEndpoint re-checks the deadline after a slow abortCheck', async () => {
    vi.useFakeTimers();
    try {
      let fetches = 0;
      let attemptsStarted = 0;
      const promise = waitForAutoMemEndpoint({
        endpoint: ENDPOINT,
        fetchFn: async () => {
          fetches += 1;
          throw new TypeError('fetch failed');
        },
        attempts: 10,
        intervalMs: 100,
        deadlineMs: 1_000,
        onAttempt: () => {
          attemptsStarted += 1;
        },
        // The check itself (a docker probe) used up all the remaining time.
        abortCheck: () => {
          vi.setSystemTime(Date.now() + 2_000);
          return undefined;
        },
      });
      await vi.advanceTimersByTimeAsync(5_000);
      const result = await promise;
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.aborted).toBeUndefined();
      // No attempt starts once the time is gone, so no progress line claims one.
      expect(attemptsStarted).toBe(0);
      expect(fetches).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  async function probeCalls(options: {
    probe: (project: string) => ApiContainerProbe | undefined;
    probeIntervalMs?: number;
    deadlineMs?: number;
  }) {
    vi.useFakeTimers();
    try {
      const promise = waitForLocalServer({
        endpoint: ENDPOINT,
        project: 'server',
        requireHealthy: true,
        deadlineMs: options.deadlineMs ?? 20_000,
        fetchFn: refused,
        probe: options.probe,
        probeIntervalMs: options.probeIntervalMs,
        onProgress: () => {},
      });
      await vi.advanceTimersByTimeAsync((options.deadlineMs ?? 20_000) + 5_000);
      return await promise;
    } finally {
      vi.useRealTimers();
    }
  }

  it('probes at most once per probe interval', async () => {
    const atDefault = vi.fn(() => containerProbe({ restartCount: 4 }));
    await probeCalls({ probe: atDefault });
    expect(atDefault.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(atDefault.mock.calls.length).toBeLessThanOrEqual(5);
    const atTen = vi.fn(() => containerProbe({ restartCount: 4 }));
    await probeCalls({ probe: atTen, probeIntervalMs: 10_000 });
    expect(atTen.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(atTen.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it('counts the probe interval from the end of a slow probe', async () => {
    const spans: { start: number; end: number }[] = [];
    await probeCalls({
      deadlineMs: 40_000,
      probe: () => {
        const start = Date.now();
        // A slow docker CLI: this probe takes 6 s.
        vi.setSystemTime(start + 6_000);
        spans.push({ start, end: Date.now() });
        return containerProbe();
      },
    });
    expect(spans.length).toBeGreaterThanOrEqual(2);
    for (let index = 1; index < spans.length; index += 1) {
      expect(spans[index].start - spans[index - 1].end).toBeGreaterThanOrEqual(5_000);
    }
  });

  it('measures restarts from the first defined probe', async () => {
    for (const counts of [
      [5, 6, 7],
      [undefined, 5, 6, 7],
    ]) {
      let call = 0;
      const result = await probeCalls({
        deadlineMs: 60_000,
        probe: () => {
          const restartCount = counts[Math.min(call, counts.length - 1)];
          call += 1;
          return restartCount === undefined ? undefined : containerProbe({ restartCount });
        },
      });
      expect(result).toMatchObject({ ok: false, aborted: true });
      if (!result.ok) expect(result.message).toMatch(/restarted 2 times/);
      // Neither the first nor the second defined probe ended the wait.
      expect(call).toBe(counts.length);
    }
  });

  it('waitForLocalServer outlasts the old 60 s cap and reports elapsed time', async () => {
    vi.useFakeTimers();
    try {
      const progress: string[] = [];
      let settled = false;
      const promise = waitForLocalServer({
        endpoint: ENDPOINT,
        requireHealthy: true,
        fetchFn: refused,
        onProgress: (text) => progress.push(text),
      });
      void promise.then(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(61_000);
      expect(settled).toBe(false);
      expect(progress.some((text) => text.includes('1m 0'))).toBe(true);
      expect(progress[0]).toBe('Waiting for AutoMem to come online… · 0m 00s');
      await vi.advanceTimersByTimeAsync(LOCAL_SERVER_WAIT_MS);
      const result = await promise;
      expect(result.ok).toBe(false);
      expect(result.waitedMs).toBeGreaterThanOrEqual(LOCAL_SERVER_WAIT_MS);
      if (!result.ok) {
        expect(result.aborted).toBeUndefined();
        expect(result.message).toMatch(/fetch failed/);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    [
      'token-not-configured',
      {},
      { status: 503, body: { message: 'API token not configured' } },
      'no API token configured',
    ],
    ['mcp-bridge', {}, { status: 200, body: { status: 'ok', transports: [] } }, '--mcp-url'],
    ['mcp-bridge', { endpoint: `${ENDPOINT}/mcp` }, undefined, '--mcp-url'],
    ['invalid-url', { endpoint: `${ENDPOINT}/?x=1` }, undefined, 'must not contain'],
    ['invalid-api-key', { apiKey: 'fake\nkey' }, undefined, 'line break'],
  ])('waitForLocalServer stops at once and says why: %s', async (reason, given, health, text) => {
    const result = await waitForLocalServer({
      endpoint: ENDPOINT,
      requireHealthy: true,
      fetchFn: async () => {
        if (!health) throw new Error('nothing should be sent');
        return new Response(JSON.stringify(health.body), { status: health.status });
      },
      onProgress: () => {},
      ...given,
    });
    expect(result).toMatchObject({ ok: false, reason, message: expect.stringContaining(text) });
    expect(result.waitedMs).toBeLessThan(2_000);
  });

  it('waitForLocalServer succeeds when health turns good at about 90 s', async () => {
    vi.useFakeTimers();
    try {
      const start = Date.now();
      const fetchFn = async () => {
        if (Date.now() - start < 90_000) throw new TypeError('fetch failed');
        return {
          ok: true,
          status: 200,
          json: async () => ({ status: 'healthy', falkordb: 'connected' }),
        };
      };
      const promise = waitForLocalServer({
        endpoint: ENDPOINT,
        requireHealthy: true,
        fetchFn,
        onProgress: () => {},
      });
      await vi.advanceTimersByTimeAsync(100_000);
      const result = await promise;
      expect(result.ok).toBe(true);
      expect(result.waitedMs).toBeGreaterThanOrEqual(90_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('waitForLocalServer fails fast when the API container has exited', async () => {
    vi.useFakeTimers();
    try {
      let settled = false;
      const promise = waitForLocalServer({
        endpoint: ENDPOINT,
        project: 'server',
        requireHealthy: true,
        fetchFn: refused,
        probe: () => containerProbe({ status: 'exited', exitCode: 1 }),
        onProgress: () => {},
      });
      void promise.then(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(settled).toBe(true);
      const result = await promise;
      expect(result).toMatchObject({ ok: false, aborted: true });
      if (!result.ok) expect(result.message).toMatch(/exited with code 1/);
      expect(result.waitedMs).toBeLessThan(5_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('waitForLocalServer fails fast on a restart loop', async () => {
    vi.useFakeTimers();
    try {
      const counts = [0, 1, 2];
      let call = 0;
      const promise = waitForLocalServer({
        endpoint: ENDPOINT,
        project: 'server',
        requireHealthy: true,
        fetchFn: refused,
        probe: () => {
          const restartCount = counts[Math.min(call, counts.length - 1)];
          call += 1;
          return containerProbe({ restartCount });
        },
        onProgress: () => {},
      });
      await vi.advanceTimersByTimeAsync(60_000);
      const result = await promise;
      expect(result).toMatchObject({ ok: false, aborted: true });
      if (!result.ok) expect(result.message).toMatch(/restarted 2 times/);
      expect(call).toBe(3);
      expect(result.waitedMs).toBeLessThan(30_000);
    } finally {
      vi.useRealTimers();
    }
  });

  async function milestonesOver95s(options: {
    project?: string;
    probe?: (project: string) => ApiContainerProbe | undefined;
  }): Promise<{ milestones: string[]; progress: string[] }> {
    vi.useFakeTimers();
    try {
      const milestones: string[] = [];
      const progress: string[] = [];
      const promise = waitForLocalServer({
        endpoint: ENDPOINT,
        requireHealthy: true,
        deadlineMs: 95_000,
        fetchFn: refused,
        ...options,
        onProgress: (text) => progress.push(text),
        onMilestone: (text) => milestones.push(text),
      });
      await vi.advanceTimersByTimeAsync(100_000);
      await promise;
      return { milestones, progress };
    } finally {
      vi.useRealTimers();
    }
  }

  it('announces a constant phase once plus a line every 30 s', async () => {
    const { milestones, progress } = await milestonesOver95s({
      project: 'server',
      probe: () => containerProbe({ logTail: DOWNLOAD_TAIL }),
    });
    expect(milestones).toHaveLength(4);
    // The phase line has the progress line's shape; "Still waiting" at 0 s reads oddly.
    expect(milestones[0]).toBe(`${DOWNLOAD_PHASE} · 0m 00s`);
    expect(milestones.slice(1)).toEqual([
      `Still waiting for AutoMem · 0m 30s · ${DOWNLOAD_PHASE}`,
      `Still waiting for AutoMem · 1m 00s · ${DOWNLOAD_PHASE}`,
      `Still waiting for AutoMem · 1m 30s · ${DOWNLOAD_PHASE}`,
    ]);
    expect(progress[0]).toBe(`${DOWNLOAD_PHASE} · 0m 00s`);
    // Server log text itself never reaches the progress line.
    expect(progress.join('\n')).not.toContain('This may take');
  });

  it('prints a timed milestone every 30 s when no phase is known', async () => {
    const { milestones } = await milestonesOver95s({
      project: 'server',
      probe: () => containerProbe(),
    });
    expect(milestones).toEqual([
      'Still waiting for AutoMem · 0m 30s',
      'Still waiting for AutoMem · 1m 00s',
      'Still waiting for AutoMem · 1m 30s',
    ]);
  });

  it('prints only the timed line when a new phase appears on a 30 s mark', async () => {
    let firstProbeAt: number | undefined;
    const { milestones } = await milestonesOver95s({
      project: 'server',
      // Probes run at 0, 6, 12, 18, 24 and 30 s; the download shows up at 30 s.
      probe: () => {
        firstProbeAt ??= Date.now();
        return containerProbe({
          logTail: Date.now() - firstProbeAt >= 30_000 ? DOWNLOAD_TAIL : [],
        });
      },
    });
    // The timed line already carries the phase, and the phase counts as announced.
    expect(milestones).toEqual([
      `Still waiting for AutoMem · 0m 30s · ${DOWNLOAD_PHASE}`,
      `Still waiting for AutoMem · 1m 00s · ${DOWNLOAD_PHASE}`,
      `Still waiting for AutoMem · 1m 30s · ${DOWNLOAD_PHASE}`,
    ]);
  });

  it('never probes without a Compose project', async () => {
    const probe = vi.fn(() => containerProbe({ status: 'exited', exitCode: 1 }));
    const { milestones } = await milestonesOver95s({ probe });
    expect(probe).not.toHaveBeenCalled();
    expect(milestones).toHaveLength(3);
  });

  it('treats a throwing probe as unknown instead of rejecting the wait', async () => {
    vi.useFakeTimers();
    try {
      const promise = waitForLocalServer({
        endpoint: ENDPOINT,
        project: 'server',
        requireHealthy: true,
        deadlineMs: 10_000,
        fetchFn: refused,
        probe: () => {
          throw new Error('spawn docker ENOENT');
        },
        onProgress: () => {},
      });
      await vi.advanceTimersByTimeAsync(15_000);
      const result = await promise;
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.aborted).toBeUndefined();
        expect(result.phase).toBeUndefined();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('fitToColumns keeps a spinner line on one row', () => {
    expect(fitToColumns('short line', 40)).toBe('short line');
    const long = `${DOWNLOAD_PHASE} · 2m 05s`;
    // The elapsed time is the sign of life, so a narrow terminal keeps it and
    // shortens the text in front of it.
    const narrow = fitToColumns(long, 52);
    expect(narrow).toHaveLength(48);
    expect(narrow.startsWith('Downloading the embedding model')).toBe(true);
    expect(narrow.endsWith('… · 2m 05s')).toBe(true);
    expect(fitToColumns(long, 40)).toHaveLength(36);
    expect(fitToColumns(long, 40).endsWith('… · 2m 05s')).toBe(true);
    // Too narrow to keep the time, or no time to keep: cut at the end.
    expect(fitToColumns(long, 12)).toBe('Downloa…');
    expect(fitToColumns('x'.repeat(77), 40)).toBe(`${'x'.repeat(35)}…`);
    expect(fitToColumns(long, undefined)).toBe(fitToColumns(long, 80));
    expect(fitToColumns('x'.repeat(76), undefined)).toBe('x'.repeat(76));
    expect(fitToColumns('x'.repeat(77), undefined)).toHaveLength(76);
    // Some pseudo-terminals report 0 columns; treat any unusable width as 80.
    expect(fitToColumns(long, 0)).toBe(fitToColumns(long, 80));
    expect(fitToColumns('x'.repeat(77), 0)).toHaveLength(76);
    expect(fitToColumns('x'.repeat(77), -5)).toHaveLength(76);
    expect(fitToColumns('x'.repeat(77), Number.NaN)).toHaveLength(76);
  });

  it('after a full wait the timeout hint says the server may still be starting', () => {
    const err = localHealthTimeoutError({
      endpoint: ENDPOINT,
      localDir: '/tmp/automem-server',
      waitMessage: FULL_WAIT_MESSAGE,
      retryCommand: RETRY,
      waitedMs: 300_000,
      inspect: { composePs: 'flask-api   Up 5 minutes' },
    });
    expect(err.message).toBe(
      'The local server started, but AutoMem did not answer at http://127.0.0.1:8001 within 5 minutes.'
    );
    expect(err.message).not.toMatch(/151 attempts/);
    const hint = err.hint ?? '';
    // The message carries the waited time; the hint must not say it a second time.
    expect(hint.split('\n')[0]).toBe(
      'It may still be starting: on a first run the server downloads its embedding model before it listens.'
    );
    expect(hint).not.toMatch(/did not answer within/);
    expect(hint).toContain('docker compose logs -f flask-api');
    expect(hint).toContain('curl http://127.0.0.1:8001/health');
    expect(hint).toContain(RETRY);
    expect(hint).toMatch(/reuses the running server/);
    expect(hint).toMatch(/tokens/);
    expect(hint).toContain('Containers right now:');
    expect(hint).not.toContain('Starting Flask API');
    expect(hint).not.toContain('Last seen:');
    expect(hint).not.toMatch(/151 attempts/);
  });

  it('a full-wait hint names the last boot phase when it is known', () => {
    const hint = localHealthRecoveryHint({
      endpoint: ENDPOINT,
      localDir: '/tmp/automem-server',
      waitMessage: FULL_WAIT_MESSAGE,
      retryCommand: RETRY,
      waitedMs: 301_234,
      phase: DOWNLOAD_PHASE,
      inspect: {},
    });
    expect(hint.split('\n').slice(0, 2)).toEqual([
      'It may still be starting: on a first run the server downloads its embedding model before it listens.',
      `Last seen: ${DOWNLOAD_PHASE}.`,
    ]);
  });

  it('a short wait or a degraded server still gets the existing hint', () => {
    const today = localHealthRecoveryHint({
      endpoint: ENDPOINT,
      localDir: '/tmp/automem-server',
      waitMessage: FULL_WAIT_MESSAGE,
      retryCommand: RETRY,
      inspect: {},
    });
    expect(
      localHealthRecoveryHint({
        endpoint: ENDPOINT,
        localDir: '/tmp/automem-server',
        waitMessage: FULL_WAIT_MESSAGE,
        retryCommand: RETRY,
        waitedMs: 30_000,
        phase: DOWNLOAD_PHASE,
        inspect: {},
      })
    ).toBe(today);
    const degraded = 'AutoMem is degraded (FalkorDB disconnected, Qdrant connected).';
    expect(
      localHealthRecoveryHint({
        endpoint: ENDPOINT,
        localDir: '/tmp/automem-server',
        waitMessage: degraded,
        retryCommand: RETRY,
        waitedMs: 300_000,
        inspect: {},
      })
    ).toBe(
      localHealthRecoveryHint({
        endpoint: ENDPOINT,
        localDir: '/tmp/automem-server',
        waitMessage: degraded,
        retryCommand: RETRY,
        inspect: {},
      })
    );
    expect(today).toContain('What to try:');
    expect(
      localHealthTimeoutError({
        endpoint: ENDPOINT,
        localDir: '/tmp/automem-server',
        waitMessage: FULL_WAIT_MESSAGE,
        retryCommand: RETRY,
        waitedMs: 30_000,
        inspect: {},
      }).message
    ).toBe(
      'The local server started, but AutoMem did not answer at http://127.0.0.1:8001 within 30 seconds.'
    );
  });

  it('never overstates how long the wait lasted', () => {
    const waited = (waitedMs: number) =>
      localHealthTimeoutError({
        endpoint: ENDPOINT,
        localDir: '/tmp/automem-server',
        waitMessage: FULL_WAIT_MESSAGE,
        retryCommand: RETRY,
        waitedMs,
        inspect: {},
      }).message;
    expect(waited(150_000)).toMatch(/ within 2 minutes\.$/);
    expect(waited(59_000)).toMatch(/ within 59 seconds\.$/);
    expect(waited(300_000)).toMatch(/ within 5 minutes\.$/);
    expect(waited(301_999)).toMatch(/ within 5 minutes\.$/);
  });

  it('localApiExitedError shows the redacted crash log and a recovery that works', () => {
    const err = localApiExitedError({
      endpoint: `${ENDPOINT}/`,
      localDir: '/tmp/AutoMem Server',
      reason: 'the flask-api container exited with code 1',
      retryCommand: RETRY,
      inspect: { apiLogs: 'Authorization: Bearer abc123\nRuntimeError: boom' },
    });
    expect(err).toBeInstanceOf(InstallError);
    expect(err.message).toBe(
      'The AutoMem API did not start: the flask-api container exited with code 1.'
    );
    const hint = err.hint ?? '';
    expect(hint).not.toContain('abc123');
    // Only flask-api is down: re-running at once would collide with the stack's
    // own ports, so the API is restarted first and the re-run waits for /health.
    expect(hint).toBe(
      [
        "The API container's own log usually names the cause. The database containers are still running.",
        '',
        'Recent flask-api logs:',
        '  Authorization: ***',
        '  RuntimeError: boom',
        '',
        'What to try:',
        '1. Read the full log:',
        "     cd '/tmp/AutoMem Server' && docker compose logs flask-api --tail 80",
        '2. Fix the cause, then start the API again:',
        "     cd '/tmp/AutoMem Server' && docker compose up -d flask-api",
        '3. When this answers, finish the install:',
        '     curl http://127.0.0.1:8001/health',
        `     ${RETRY}`,
        '     The re-run reuses the running server and keeps its tokens.',
      ].join('\n')
    );
    expect(hint).not.toMatch(/stopped/i);
  });

  it('crash and timeout hints mask the server .env secrets and print clean log lines', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-secret-hint-'));
    try {
      fs.writeFileSync(
        path.join(dir, '.env'),
        'AUTOMEM_API_TOKEN=bare-token-value-42\nOPENAI_API_KEY=sk-openai-bare-99\n'
      );
      const apiLogs = [
        'flask-api-1  | connecting with bare-token-value-42 to qdrant',
        'flask-api-1  | upstream said sk-openai-bare-99 is invalid',
        'flask-api-1  | \u001b[33mPress CTRL+C to quit\u001b[0m',
        'flask-api-1  | \rFetching 5 files:   0%\rFetching 5 files: 100%',
        'flask-api-1  | RuntimeError: boom',
      ].join('\n');
      const crash =
        localApiExitedError({
          endpoint: ENDPOINT,
          localDir: dir,
          reason: 'the flask-api container exited with code 1',
          retryCommand: RETRY,
          inspect: { apiLogs },
        }).hint ?? '';
      const timeouts = [300_000, undefined].map((waitedMs) =>
        localHealthRecoveryHint({
          endpoint: ENDPOINT,
          localDir: dir,
          waitMessage: FULL_WAIT_MESSAGE,
          retryCommand: RETRY,
          waitedMs,
          inspect: { apiLogs },
        })
      );
      for (const hint of [crash, ...timeouts]) {
        expect(hint).toContain('RuntimeError: boom');
        expect(hint).toContain('  flask-api-1  | connecting with *** to qdrant');
        expect(hint).not.toContain('bare-token-value-42');
        expect(hint).not.toContain('sk-openai-bare-99');
        expect(hint).toContain('  flask-api-1  | Press CTRL+C to quit');
        // One line per progress bar: its last frame, with the Compose prefix back.
        expect(hint).toContain('  flask-api-1  | Fetching 5 files: 100%');
        expect(hint).not.toContain('Fetching 5 files:   0%');
        expect(hint.split('\n')).not.toContain('  flask-api-1  |');
        expect(hint).not.toContain('\u001b');
        expect(hint).not.toContain('\r');
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('crash and timeout hints mask keys Compose took from the installer environment', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-env-secret-hint-'));
    try {
      // Not in .env: Compose passes VOYAGE_API_KEY through from the environment.
      const env = { VOYAGE_API_KEY: 'pa-env-voyage-77' };
      const apiLogs = 'flask-api-1  | voyage rejected pa-env-voyage-77\nRuntimeError: boom';
      const crash =
        localApiExitedError({
          endpoint: ENDPOINT,
          localDir: dir,
          reason: 'the flask-api container exited with code 1',
          retryCommand: RETRY,
          inspect: { apiLogs },
          env,
        }).hint ?? '';
      const timeouts = [300_000, undefined].map((waitedMs) =>
        localHealthRecoveryHint({
          endpoint: ENDPOINT,
          localDir: dir,
          waitMessage: FULL_WAIT_MESSAGE,
          retryCommand: RETRY,
          waitedMs,
          inspect: { apiLogs },
          env,
        })
      );
      for (const hint of [crash, ...timeouts]) {
        expect(hint).toContain('  flask-api-1  | voyage rejected ***');
        expect(hint).not.toContain('pa-env-voyage-77');
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('recovery commands cd into the real directory, never a symlink to it', () => {
    // A pasted `cd <symlink>` gives a logical $PWD, and Compose would name the
    // project after the symlink and start a second stack.
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'automem-real-dir-')));
    try {
      const target = path.join(root, 'real-server');
      const link = path.join(root, 'linked-server');
      fs.mkdirSync(target);
      fs.symlinkSync(target, link);
      const crash =
        localApiExitedError({
          endpoint: ENDPOINT,
          localDir: link,
          reason: 'the flask-api container exited with code 1',
          retryCommand: RETRY,
          inspect: {},
        }).hint ?? '';
      const focused = localHealthRecoveryHint({
        endpoint: ENDPOINT,
        localDir: link,
        waitMessage: FULL_WAIT_MESSAGE,
        retryCommand: RETRY,
        waitedMs: 300_000,
        inspect: {},
      });
      const classic = localHealthRecoveryHint({
        endpoint: ENDPOINT,
        localDir: link,
        waitMessage: 'AutoMem is degraded (FalkorDB disconnected, Qdrant connected).',
        retryCommand: RETRY,
        inspect: {},
      });
      expect(focused).toMatch(/may still be starting/);
      for (const hint of [crash, focused, classic]) {
        const cds = hint.split('\n').filter((line) => line.includes('&& docker compose'));
        expect(cds.length).toBeGreaterThan(0);
        for (const line of cds) expect(line).toContain(`cd ${target} && docker compose`);
        expect(hint).not.toContain(link);
      }
      // A path that cannot be resolved is printed as given.
      const missing = path.join(root, 'missing-server');
      expect(
        localApiExitedError({
          endpoint: ENDPOINT,
          localDir: missing,
          reason: 'the flask-api container exited with code 1',
          retryCommand: RETRY,
          inspect: {},
        }).hint
      ).toContain(`cd ${missing} && docker compose up -d flask-api`);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  describe('localSetupError', () => {
    const hint = (reason: 'mcp-bridge' | 'token-not-configured' | 'invalid-api-key') =>
      localSetupError({
        reason,
        message: 'text for a remote server',
        endpoint: `${ENDPOINT}/`,
        localDir: '/tmp/AutoMem Server',
        retryCommand: RETRY,
      }).hint;

    it('says how to free the port or choose another when the MCP bridge answers', () => {
      // --yes refuses ports in use, so the stack that holds them goes down first.
      expect(hint('mcp-bridge')).toBe(
        [
          'No project .env or agent files were changed.',
          'What answers at http://127.0.0.1:8001 is the MCP bridge or another MCP server, not the AutoMem API.',
          '',
          'What to do:',
          '1. See what else holds port 8001:',
          '     docker ps    # or: lsof -iTCP:8001 -sTCP:LISTEN',
          '2. Stop that process, or choose another port: set AUTOMEM_API_HOST_PORT to a free port at the start of the command in step 4, in place of any value already there.',
          '3. Stop the local AutoMem containers, so that their ports are free again (stored memories are kept):',
          "     cd '/tmp/AutoMem Server' && docker compose down",
          '4. Re-run the install:',
          `     ${RETRY}`,
        ].join('\n')
      );
    });

    it.each([
      [
        'token-not-configured' as const,
        'What answers at http://127.0.0.1:8001 has no API token, so it refuses every request.',
        "1. Check that AUTOMEM_API_TOKEN has a value in the server's .env, and add one if it does not:",
        [
          // Recreated even when .env is unchanged: a new install already wrote a token.
          '2. Recreate the containers, so that Compose reads that file again (stored memories are kept):',
          "     cd '/tmp/AutoMem Server' && docker compose down && docker compose up -d --build",
        ],
        [
          'If it still says that no token is configured, another AutoMem server may be answering on port 8001:',
          '     docker ps    # or: lsof -iTCP:8001 -sTCP:LISTEN',
        ],
      ],
      [
        'invalid-api-key' as const,
        'AUTOMEM_API_TOKEN of the local server contains a line break or another character that cannot be sent in a header.',
        "1. Set AUTOMEM_API_TOKEN to a new single-line value in the server's .env:",
        [
          '2. Start the API again, so that Compose reads that file again:',
          "     cd '/tmp/AutoMem Server' && docker compose up -d flask-api",
        ],
        [],
      ],
    ])('names the server .env and how to apply it: %s', (reason, problem, step, restart, after) => {
      expect(hint(reason)).toBe(
        [
          'No project .env or agent files were changed.',
          problem,
          '',
          'What to do:',
          step,
          "     '/tmp/AutoMem Server'/.env",
          ...restart,
          '3. When this reports "healthy", finish the install:',
          '     curl http://127.0.0.1:8001/health',
          `     ${RETRY}`,
          '     The re-run reuses the running server and keeps its tokens.',
          ...after,
        ].join('\n')
      );
    });
  });

  it('localApiExitedError omits the log block without logs and names the compose log file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-crash-hint-'));
    try {
      fs.writeFileSync(path.join(dir, 'install.log'), 'compose output\n');
      const hint =
        localApiExitedError({
          endpoint: ENDPOINT,
          localDir: dir,
          reason: 'the flask-api container restarted 2 times',
          retryCommand: RETRY,
          inspect: {},
        }).hint ?? '';
      expect(hint).not.toContain('Recent flask-api logs:');
      expect(hint.split('\n').slice(-2)).toEqual([
        '',
        `Full compose log: ${path.join(dir, 'install.log')}`,
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
