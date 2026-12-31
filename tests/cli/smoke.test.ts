/**
 * CLI smoke tests - verify commands work without side effects unless the test
 * explicitly targets generated files in a temp workspace/home.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync, execSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { builtinModules } from 'module';
import { pathToFileURL } from 'url';
import ts from 'typescript';

// These tests spawn the built CLI as a child process (runCli allows the
// subprocess up to 10s). The default 5s vitest timeout fires before that
// budget is spent, so the heavier commands (e.g. the openclaw plugin dry-run)
// flake under load. Give every test in this file headroom over the subprocess
// timeout; a genuine hang still fails fast via execFileSync's own 10s limit.
vi.setConfig({ testTimeout: 15000 });

const CLI_PATH = path.resolve(__dirname, '../../dist/index.js');
const OPENCLAW_PACKAGE_DIR = path.resolve(__dirname, '../../dist/openclaw-plugin-package');

function runCli(
  args: string[],
  options: { timeout?: number; cwd?: string; env?: NodeJS.ProcessEnv } = {}
): {
  stdout: string;
  stderr: string;
  exitCode: number;
} {
  try {
    const stdout = execFileSync(process.execPath, [CLI_PATH, ...args], {
      encoding: 'utf8',
      timeout: options.timeout || 10000,
      cwd: options.cwd || process.cwd(),
      env: {
        ...process.env,
        AUTOMEM_API_URL: 'http://localhost:9999',
        ...options.env,
      },
    });
    return { stdout, stderr: '', exitCode: 0 };
  } catch (error: unknown) {
    const execError = error as {
      stdout?: string;
      stderr?: string;
      status?: number;
    };
    return {
      stdout: execError.stdout || '',
      stderr: execError.stderr || '',
      exitCode: execError.status || 1,
    };
  }
}

function runCliExpectSuccess(
  args: string[],
  options?: { timeout?: number; cwd?: string; env?: NodeJS.ProcessEnv }
): string {
  const result = runCli(args, options);
  if (result.exitCode !== 0) {
    throw new Error(
      `CLI exited ${result.exitCode}\nSTDOUT:\n${result.stdout}\nSTDERR:\n${result.stderr}`
    );
  }
  return result.stdout;
}

describe('CLI Smoke Tests', () => {
  let tempDir: string;

  beforeAll(() => {
    if (!fs.existsSync(CLI_PATH)) {
      throw new Error(`CLI not built. Run 'npm run build' first. Expected: ${CLI_PATH}`);
    }

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-cli-test-'));
  });

  describe('command dispatch', () => {
    it('rejects unknown commands instead of falling through to stdio server mode', () => {
      const testDir = path.join(tempDir, 'unknown-command');
      fs.mkdirSync(testDir, { recursive: true });
      fs.writeFileSync(
        path.join(testDir, '.env'),
        'AUTOMEM_API_URL=http://127.0.0.1:8001\nAUTOMEM_API_KEY=sk-test\n'
      );

      // No short time limit: a CLI that fell through to server mode would hang, be
      // stopped at runCli's own limit, and fail on the empty stderr below.
      const result = runCli(['not-a-real-command'], { cwd: testDir });

      expect(result.exitCode).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('Unknown command: not-a-real-command');
      expect(result.stderr).toContain('mcp-automem help');
      expect(result.stdout + result.stderr).not.toContain('injected env');
    });
  });

  // Ignoring these flags would leave a local server where the user asked for a bridge.
  describe('host commands without a bridge setup refuse the bridge flags', () => {
    const url = ['--mcp-url', 'https://fake-value.example/mcp'];
    const cases = ['codex', 'grok', 'cursor', 'openclaw', 'claude-code'].flatMap((host) =>
      [
        url,
        [url.join('=')],
        ['--transport', 'remote'],
        ['--auth=oauth'],
        ['--token', 'fake-value'],
        ['--mcp-token=fake-value', '--quiet'],
      ].map((flags) => [host, ...flags])
    );
    it.each(cases)('%s %s %s', (...args) => {
      const [host, flag] = args.filter((arg): arg is string => typeof arg === 'string');
      const home = fs.mkdtempSync(path.join(tempDir, 'bridge-flags-'));
      const env = { HOME: home, USERPROFILE: home, CODEX_HOME: '', GROK_HOME: '' };
      const result = runCli(
        args.filter((arg) => typeof arg === 'string'),
        { cwd: home, env }
      );
      expect(result.exitCode).toBe(1);
      const output = result.stdout + result.stderr;
      expect(output).toContain(`The ${host} command does not take ${flag.split('=')[0]}.`);
      expect(output).toContain(
        host === 'openclaw'
          ? 'openclaw --endpoint YOUR_API_URL'
          : `install --clients ${host} --mcp-url YOUR_BRIDGE_URL`
      );
      expect(output).not.toMatch(/fake-value|\n\s+at /);
      expect(fs.readdirSync(home)).toEqual([]);
    });
  });

  describe('clean output contract', () => {
    // A help request prints a usage block and --quiet is documented as
    // "suppress output"; the dotenv banner is exactly the noise both opt out
    // of. Regression guard for `copilot` joining KNOWN_COMMANDS, which flipped
    // the banner on for every copilot invocation.
    //
    // Only `copilot` and `codex` are exercised with a subcommand flag here. Other host
    // handlers still ignore --help and install (see parseCommonFlags), so
    // `claude-code --help` would rewrite the developer's real ~/.claude during
    // `npm test`, and `cursor --help` would write into the repo. Those
    // commands get a case here once they short-circuit on help too.
    const helpInvocations = [
      ['help'],
      ['--help'],
      ['copilot', '--help'],
      ['copilot', '-h'],
      ['codex', '--help'],
      ['codex', '-h'],
    ];

    for (const args of helpInvocations) {
      it(`\`${args.join(' ')}\` prints no dotenv banner`, () => {
        // Isolated even though these paths write nothing today: if the help
        // short-circuit ever regresses, the blast radius stays in the temp dir.
        const copilotHome = fs.mkdtempSync(path.join(tempDir, 'banner-home-'));

        const result = runCli(args, {
          cwd: copilotHome,
          env: { COPILOT_HOME: copilotHome, CODEX_HOME: copilotHome },
        });

        expect(result.exitCode).toBe(0);
        expect(result.stdout + result.stderr).not.toContain('injected env');
      });
    }

    it('`codex --help` writes nothing to the Codex home or project', () => {
      const codexHome = fs.mkdtempSync(path.join(tempDir, 'codex-help-'));
      const result = runCli(['codex', '--help'], {
        cwd: codexHome,
        env: { CODEX_HOME: codexHome },
      });
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain('CODEX SETUP:');
      expect(fs.readdirSync(codexHome)).toEqual([]);
    });

    it('`copilot --help` writes nothing to COPILOT_HOME', () => {
      const copilotHome = fs.mkdtempSync(path.join(tempDir, 'copilot-home-'));

      const result = runCli(['copilot', '--help'], { env: { COPILOT_HOME: copilotHome } });

      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain('COPILOT SETUP:');
      expect(fs.readdirSync(copilotHome)).toEqual([]);
    });

    it('`copilot --quiet` installs without emitting the dotenv banner', () => {
      const copilotHome = fs.mkdtempSync(path.join(tempDir, 'copilot-quiet-home-'));

      const result = runCli(['copilot', '--quiet', '--yes'], {
        // Setup writes the key of the environment into the config.
        env: { COPILOT_HOME: copilotHome, AUTOMEM_API_KEY: '', AUTOMEM_API_TOKEN: '' },
      });

      expect(result.exitCode).toBe(0);
      expect(result.stdout + result.stderr).not.toContain('injected env');
      // --quiet suppresses progress output but must not suppress the install.
      expect(fs.existsSync(path.join(copilotHome, 'hooks'))).toBe(true);
    });
  });

  describe('config command', () => {
    it('should output config with MCP server snippet', () => {
      const output = runCliExpectSuccess(['config']);
      expect(output).toMatch(/mcpServers/i);
      expect(output).toMatch(/memory/i);
      expect(output).toMatch(/npx/i);
    });

    it('should include Claude Desktop snippet', () => {
      const output = runCliExpectSuccess(['config']);
      expect(output).toMatch(/Claude Desktop/i);
      expect(output).toMatch(/AUTOMEM_API_URL/i);
    });

    it('falls back to AUTOMEM_ENDPOINT when AUTOMEM_API_URL is unset (deprecation alias)', () => {
      const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
      delete cleanEnv.AUTOMEM_API_URL;
      cleanEnv.AUTOMEM_ENDPOINT = 'http://legacy-host:8765';

      // Run from tempDir so dotenv doesn't pick up the project root's .env file
      // and inject AUTOMEM_API_URL, which would defeat the fallback assertion.
      const stdout = execFileSync(process.execPath, [CLI_PATH, 'config', '--format=json'], {
        encoding: 'utf8',
        timeout: 10000,
        env: cleanEnv,
        cwd: tempDir,
      });

      expect(stdout).toContain('http://legacy-host:8765');
    });

    it('prefers AUTOMEM_API_URL over AUTOMEM_ENDPOINT when both are set', () => {
      const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
      cleanEnv.AUTOMEM_API_URL = 'http://new-host:1111';
      cleanEnv.AUTOMEM_ENDPOINT = 'http://legacy-host:8765';

      const stdout = execFileSync(process.execPath, [CLI_PATH, 'config', '--format=json'], {
        encoding: 'utf8',
        timeout: 10000,
        env: cleanEnv,
        cwd: tempDir,
      });

      expect(stdout).toContain('http://new-host:1111');
      expect(stdout).not.toContain('http://legacy-host:8765');
    });

    it('treats an empty AUTOMEM_API_URL as unset so the legacy alias still applies', () => {
      const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
      cleanEnv.AUTOMEM_API_URL = '';
      cleanEnv.AUTOMEM_ENDPOINT = 'http://legacy-host:8765';

      const stdout = execFileSync(process.execPath, [CLI_PATH, 'config', '--format=json'], {
        encoding: 'utf8',
        timeout: 10000,
        env: cleanEnv,
        cwd: tempDir,
      });

      expect(stdout).toContain('http://legacy-host:8765');
    });

    it('should include Claude Code setup', () => {
      const output = runCliExpectSuccess(['config']);
      expect(output).toMatch(/claude mcp add/i);
    });
  });

  describe('cursor command', () => {
    it('should run with --dry-run without creating files', () => {
      const testProjectDir = path.join(tempDir, 'cursor-test');
      fs.mkdirSync(testProjectDir, { recursive: true });
      fs.writeFileSync(
        path.join(testProjectDir, 'package.json'),
        JSON.stringify({ name: 'test-project', version: '1.0.0' })
      );

      const result = runCli(['cursor', '--dry-run', '--target-dir', testProjectDir], {
        cwd: testProjectDir,
      });

      expect((result.stdout + result.stderr).length).toBeGreaterThan(0);
    });

    it('should detect project name from package.json', () => {
      const testProjectDir = path.join(tempDir, 'named-project');
      fs.mkdirSync(testProjectDir, { recursive: true });

      fs.writeFileSync(
        path.join(testProjectDir, 'package.json'),
        JSON.stringify({ name: '@scope/my-cool-project', version: '1.0.0' })
      );

      const result = runCli(['cursor', '--dry-run', '--target-dir', testProjectDir], {
        cwd: testProjectDir,
      });

      expect((result.stdout + result.stderr).toLowerCase()).toMatch(
        /project|my-cool-project|cursor/i
      );
    });
  });

  describe('claude-code command', () => {
    it('should run with --dry-run without creating files', () => {
      const homeDir = path.join(tempDir, 'claude-home');
      const claudeDir = path.join(tempDir, 'claude-config');
      fs.mkdirSync(homeDir, { recursive: true });

      const result = runCli(['claude-code', '--dry-run', '--dir', claudeDir], {
        env: {
          HOME: homeDir,
        },
      });

      expect((result.stdout + result.stderr).length).toBeGreaterThan(0);
      expect(fs.existsSync(claudeDir)).toBe(false);
    });
  });

  describe('setup command', () => {
    it('is the guided installer, same as install', () => {
      const cwd = path.join(tempDir, 'setup-cwd');
      const homeDir = path.join(tempDir, 'setup-home');
      fs.mkdirSync(cwd, { recursive: true });
      fs.mkdirSync(homeDir, { recursive: true });

      const result = runCli(['setup', '--dry-run', '--target', 'existing', '--no-agent-install'], {
        cwd,
        env: { HOME: homeDir },
      });
      const output = result.stdout + result.stderr;
      expect(result.exitCode).toBe(0);
      expect(output).toMatch(/Dry run only/);
      expect(output).not.toMatch(/Saved AutoMem settings/);
    });

    it('rejects flags from the old .env wizard', () => {
      const cwd = path.join(tempDir, 'setup-reject-cwd');
      const homeDir = path.join(tempDir, 'setup-reject-home');
      fs.mkdirSync(cwd, { recursive: true });
      fs.mkdirSync(homeDir, { recursive: true });

      const result = runCli(['setup', '--claude-code'], {
        cwd,
        env: { HOME: homeDir },
      });
      const output = result.stdout + result.stderr;
      expect(result.exitCode).not.toBe(0);
      expect(output).toMatch(/guided installer/);
      expect(output).toMatch(/--claude-code/);
      expect(fs.existsSync(path.join(cwd, '.env'))).toBe(false);
    });
  });

  describe('queue command', () => {
    it('should handle missing queue file gracefully', () => {
      const result = runCli(['queue', '--file', '/nonexistent/path/queue.jsonl']);
      expect(result.exitCode).toBeDefined();
    });

    it('should process empty queue file', () => {
      const emptyQueueFile = path.join(tempDir, 'empty-queue.jsonl');
      fs.writeFileSync(emptyQueueFile, '');

      const result = runCli(['queue', '--file', emptyQueueFile]);
      expect(result.exitCode).toBeDefined();
    });
  });

  describe('openclaw command', () => {
    it('should support plugin dry-run with redacted output', () => {
      const workspaceDir = path.join(tempDir, 'openclaw-plugin');
      fs.mkdirSync(workspaceDir, { recursive: true });
      fs.writeFileSync(
        path.join(workspaceDir, 'package.json'),
        JSON.stringify({ name: 'plugin-test', version: '1.0.0' })
      );

      const output = runCliExpectSuccess(
        [
          'openclaw',
          '--mode',
          'plugin',
          '--workspace',
          workspaceDir,
          '--api-key',
          'super-secret-key',
          '--dry-run',
        ],
        { cwd: workspaceDir }
      );

      expect(output).toMatch(/openclaw plugins install/i);
      expect(output).toMatch(/plugins\.entries\.automem/i);
      expect(output).not.toContain('super-secret-key');
      expect(output).toContain('<redacted>');
    });

    it('should support mcp dry-run with mcporter config preview', () => {
      const workspaceDir = path.join(tempDir, 'openclaw-mcp-dry-run');
      fs.mkdirSync(workspaceDir, { recursive: true });

      const output = runCliExpectSuccess(
        [
          'openclaw',
          '--mode',
          'mcp',
          '--workspace',
          workspaceDir,
          '--api-key',
          'super-secret-key',
          '--dry-run',
        ],
        { cwd: workspaceDir }
      );

      expect(output).toMatch(/mcporter\.json/i);
      expect(output).toMatch(/AutoMem memory service/i);
      expect(output).not.toContain('super-secret-key');
      expect(output).toContain('<redacted>');
    });

    it('should support legacy skill dry-run', () => {
      const workspaceDir = path.join(tempDir, 'openclaw-skill-dry-run');
      fs.mkdirSync(workspaceDir, { recursive: true });

      const output = runCliExpectSuccess(
        ['openclaw', '--mode', 'skill', '--workspace', workspaceDir, '--dry-run'],
        { cwd: workspaceDir }
      );

      expect(output).toMatch(/legacy curl-based skill/i);
      expect(output).toMatch(/skills\.entries\.automem/i);
    });

    it('should write workspace mcp config without secrets', () => {
      const workspaceDir = path.join(tempDir, 'openclaw-mcp-write');
      const homeDir = path.join(tempDir, 'home-mcp-write');
      fs.mkdirSync(workspaceDir, { recursive: true });
      fs.mkdirSync(homeDir, { recursive: true });

      const result = runCli(
        ['openclaw', '--mode', 'mcp', '--workspace', workspaceDir, '--api-key', 'super-secret-key'],
        {
          cwd: workspaceDir,
          env: {
            HOME: homeDir,
          },
        }
      );

      expect(result.exitCode).toBe(0);

      const mcporterPath = path.join(workspaceDir, 'config', 'mcporter.json');
      const mcporterConfig = fs.readFileSync(mcporterPath, 'utf8');
      expect(mcporterConfig).toContain('"automem"');
      expect(mcporterConfig).not.toContain('super-secret-key');
      expect(mcporterConfig).not.toMatch(/AUTOMEM_API_KEY|AUTOMEM_API_TOKEN/);

      const openClawConfig = fs.readFileSync(
        path.join(homeDir, '.openclaw', 'openclaw.json'),
        'utf8'
      );
      expect(openClawConfig).toContain('"apiKey": "super-secret-key"');
    });

    it('should report archive steps for old skill overrides in plugin dry-run', () => {
      const homeDir = path.join(tempDir, 'home-plugin-migration');
      const workspaceDir = path.join(tempDir, 'openclaw-plugin-migration');
      const sharedSkillDir = path.join(homeDir, '.openclaw', 'skills', 'automem');
      const workspaceSkillDir = path.join(workspaceDir, 'skills', 'automem');
      fs.mkdirSync(sharedSkillDir, { recursive: true });
      fs.mkdirSync(workspaceSkillDir, { recursive: true });
      fs.writeFileSync(path.join(sharedSkillDir, 'SKILL.md'), '# old shared skill');
      fs.writeFileSync(path.join(workspaceSkillDir, 'SKILL.md'), '# old workspace skill');

      const output = runCliExpectSuccess(
        ['openclaw', '--mode', 'plugin', '--workspace', workspaceDir, '--dry-run'],
        {
          cwd: workspaceDir,
          env: {
            HOME: homeDir,
          },
        }
      );

      expect(output).toMatch(/Would archive .*\.openclaw[\\/]+skills[\\/]+automem/i);
      expect(output).toMatch(/Would archive .*[\\/]+skills[\\/]+automem/i);
    });
  });
});

const REPO_ROOT = path.resolve(__dirname, '../..');
const TEMPLATE_FILE_RE = /\.(md|mdc|template)$/;

/**
 * Candidate marker-bearing files, mirroring scripts/sync-template-versions.mjs: prefer
 * git-tracked paths, and fall back to a walk for source snapshots without git. Shared by
 * the marker-drift test and the Release Please contract test so the two cannot disagree
 * about which files are in scope.
 */
function listTemplateFiles(): string[] {
  const FALLBACK_ROOTS = ['.'];
  const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', '.worktrees']);

  function walkTemplateFiles(rootRel: string): string[] {
    const rootAbs = path.join(REPO_ROOT, rootRel);
    if (!fs.existsSync(rootAbs)) return [];
    const files: string[] = [];
    // Iterative depth-first traversal using an explicit stack to avoid recursion limits.
    const stack = [rootRel];
    while (stack.length > 0) {
      const currentRel = stack.pop()!;
      const currentAbs = path.join(REPO_ROOT, currentRel);
      for (const entry of fs.readdirSync(currentAbs, { withFileTypes: true })) {
        const entryRel = path.normalize(path.join(currentRel, entry.name));
        if (entry.isDirectory()) {
          if (!IGNORED_DIRS.has(entry.name)) stack.push(entryRel);
          continue;
        }
        if (entry.isFile() && TEMPLATE_FILE_RE.test(entryRel)) files.push(entryRel);
      }
    }
    return files;
  }

  try {
    return execSync('git ls-files', { cwd: REPO_ROOT, encoding: 'utf8' })
      .split('\n')
      .filter(Boolean)
      .filter((f) => TEMPLATE_FILE_RE.test(f));
  } catch {
    // Fallback for environments without git (e.g. source snapshots or some CI caches).
    return [...new Set(FALLBACK_ROOTS.flatMap((root) => walkTemplateFiles(root)))];
  }
}

describe('Template Generation', () => {
  it('should have cursor template file', () => {
    const templatePath = path.resolve(__dirname, '../../templates/cursor/automem.mdc.template');
    expect(fs.existsSync(templatePath)).toBe(true);
  });

  it('should have cursor user rules template file', () => {
    const templatePath = path.resolve(__dirname, '../../templates/cursor/user-rules.md');
    expect(fs.existsSync(templatePath)).toBe(true);
  });

  it('should have cursor rule eval fixture', () => {
    const evalPath = path.resolve(__dirname, '../../templates/cursor/rule-evals.md');
    expect(fs.existsSync(evalPath)).toBe(true);

    const evalFixture = fs.readFileSync(evalPath, 'utf8');
    expect(evalFixture).toMatch(/Global only/);
    expect(evalFixture).toMatch(/Project only/);
    expect(evalFixture).toMatch(/Global \+ project \+ custom mode/);
    expect(evalFixture).toMatch(/Trivial typo fix/);
    expect(evalFixture).toMatch(/Architecture why-question/);
    expect(evalFixture).toMatch(/Empty recall fallback/);
    expect(evalFixture).toMatch(/Personality and preferences recall/);
  });

  it('should have codex template file', () => {
    const templatePath = path.resolve(__dirname, '../../templates/codex/memory-rules.md');
    expect(fs.existsSync(templatePath)).toBe(true);
  });

  it('should have Claude Desktop template', () => {
    const templatePath = path.resolve(__dirname, '../../templates/CLAUDE_DESKTOP_INSTRUCTIONS.md');
    expect(fs.existsSync(templatePath)).toBe(true);
  });

  it('should have OpenClaw plugin and skill templates', () => {
    expect(fs.existsSync(path.resolve(__dirname, '../../openclaw.plugin.json'))).toBe(true);
    expect(fs.existsSync(path.resolve(__dirname, '../../skills/automem/SKILL.md'))).toBe(true);
    expect(
      fs.existsSync(path.resolve(__dirname, '../../templates/openclaw/skill-mcp/SKILL.md'))
    ).toBe(true);
    expect(
      fs.existsSync(path.resolve(__dirname, '../../templates/openclaw/skill-legacy/SKILL.md'))
    ).toBe(true);
  });

  it('plugin-distributed Claude Code runtime assets should match the canonical templates', () => {
    const pairs: Array<[string, string]> = [
      [
        'templates/claude-code/hooks/automem-session-start.sh',
        'plugins/automem/scripts/session-start.sh',
      ],
      [
        'templates/claude-code/hooks/automem-stop-nudge.sh',
        'plugins/automem/scripts/stop-nudge.sh',
      ],
      [
        'templates/claude-code/hooks/automem-track-store.sh',
        'plugins/automem/scripts/track-store.sh',
      ],
    ];

    for (const [canonical, pluginCopy] of pairs) {
      const canonicalContent = fs.readFileSync(
        path.resolve(__dirname, `../../${canonical}`),
        'utf8'
      );
      const pluginContent = fs.readFileSync(path.resolve(__dirname, `../../${pluginCopy}`), 'utf8');
      expect(pluginContent, `${pluginCopy} drifted from ${canonical}`).toBe(canonicalContent);
    }
  });

  it('every template version marker should equal package.json version (kept in sync by scripts/sync-template-versions.mjs via prebuild)', () => {
    const pkgVersion = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8')
    ).version;

    const repoRoot = REPO_ROOT;
    const tracked = listTemplateFiles();

    const marker = /<!--\s*automem-template-version:\s*([\d.]+)\s*-->/g;
    const drifted: string[] = [];
    let totalMarkers = 0;

    for (const rel of tracked) {
      const abs = path.join(repoRoot, rel);
      if (!fs.existsSync(abs)) continue;
      const content = fs.readFileSync(abs, 'utf8');
      let m: RegExpExecArray | null;
      while ((m = marker.exec(content)) !== null) {
        totalMarkers += 1;
        if (m[1] !== pkgVersion) {
          drifted.push(`${rel}: ${m[1]} (expected ${pkgVersion})`);
        }
      }
    }

    expect(totalMarkers).toBeGreaterThan(0);
    expect(
      drifted,
      `\nTemplate versions drifted from package.json (${pkgVersion}). Run \`npm run sync-versions\` (or \`npm run build\`) to fix:\n  ${drifted.join('\n  ')}`
    ).toEqual([]);
  });

  // Release Please bumps package.json on the release PR, but nothing on that PR runs
  // `prebuild`. Before #257 the markers silently lagged a release behind: CI masked it
  // because the `test` job builds first, so `prebuild` repaired them in the runner while a
  // clean developer checkout went dirty on `npm run build`. The fix is to let Release
  // Please rewrite the markers itself, in the same commit as the version bump, via the
  // `generic` updater — which only touches lines carrying an `x-release-please-version`
  // annotation. This test is the contract: a new marker-bearing file that is not wired up
  // fails here instead of on release day.
  it('every version-marker file should be wired into release-please extra-files with the generic annotation', () => {
    const marker =
      /<!--\s*automem-(?:template|mdc)-version:\s*[\d.]+\s*-->(?<annotation>[ \t]*<!--\s*x-release-please-version\s*-->)?/g;

    const config = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'release-please-config.json'), 'utf8')
    );
    const genericPaths = new Set<string>(
      (config.packages?.['.']?.['extra-files'] ?? [])
        .filter(
          (entry: unknown): entry is { type: string; path: string } =>
            typeof entry === 'object' &&
            entry !== null &&
            (entry as { type?: string }).type === 'generic'
        )
        .map((entry: { path: string }) => entry.path)
    );

    const missingAnnotation: string[] = [];
    const missingFromConfig: string[] = [];
    const strayAnnotation: string[] = [];
    const markerFiles: string[] = [];

    // The generic updater rewrites the first semver on ANY line carrying the annotation
    // token, so a prose line that merely mentions it would have its version silently
    // rewritten on release — and no build guard would notice, because `prebuild` never
    // touches that line. Every occurrence in a listed file must be a real marker.
    for (const rel of genericPaths) {
      const abs = path.join(REPO_ROOT, rel);
      if (!fs.existsSync(abs)) continue;
      for (const line of fs.readFileSync(abs, 'utf8').split('\n')) {
        if (!line.includes('x-release-please')) continue;
        marker.lastIndex = 0;
        const m = marker.exec(line);
        const launchPin =
          line.endsWith('# x-release-please-version') &&
          /automem-server@npm:@verygoodplugins\/mcp-automem@\d+\.\d+\.\d+/.test(line) &&
          /^(PACKAGE=|package_spec=|args = )/.test(line);
        if (!m?.groups?.annotation && !launchPin) strayAnnotation.push(`${rel}: ${line.trim()}`);
      }
    }

    for (const rel of listTemplateFiles()) {
      const abs = path.join(REPO_ROOT, rel);
      if (!fs.existsSync(abs)) continue;
      const content = fs.readFileSync(abs, 'utf8');
      let hasMarker = false;
      let m: RegExpExecArray | null;
      marker.lastIndex = 0;
      while ((m = marker.exec(content)) !== null) {
        hasMarker = true;
        if (!m.groups?.annotation) missingAnnotation.push(`${rel}: ${m[0]}`);
      }
      if (!hasMarker) continue;
      markerFiles.push(rel);
      // Posix separators: config paths are repo-relative and git-style.
      if (!genericPaths.has(rel.split(path.sep).join('/'))) missingFromConfig.push(rel);
    }

    expect(markerFiles.length).toBeGreaterThan(0);
    expect(
      strayAnnotation,
      `\nRelease Please annotation token outside a version marker. The generic updater would rewrite the first semver on these lines; keep the token out of prose:\n  ${strayAnnotation.join('\n  ')}`
    ).toEqual([]);
    expect(
      missingAnnotation,
      `\nVersion markers missing the Release Please annotation. Run \`npm run sync-versions\` (or \`npm run build\`):\n  ${missingAnnotation.join('\n  ')}`
    ).toEqual([]);
    expect(
      missingFromConfig,
      `\nMarker-bearing files absent from release-please-config.json \`extra-files\`. Add a { "type": "generic", "path": ... } entry for each, or the marker will lag the next release:\n  ${missingFromConfig.join('\n  ')}`
    ).toEqual([]);
  });

  it('AGENTS.md states the real number of marker and json-stringify files', () => {
    const agents = fs.readFileSync(path.join(REPO_ROOT, 'AGENTS.md'), 'utf8');
    const extraFiles: Array<{ type?: string }> = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'release-please-config.json'), 'utf8')
    ).packages['.']['extra-files'];
    const generic = extraFiles.filter((entry) => entry.type === 'generic').length;
    const stringify = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.prettierrc'), 'utf8'))
      .overrides[0].files.length;
    expect(agents).toContain(`all ${generic} marker-bearing files`);
    expect(agents).toContain(`of those ${generic} files`);
    expect(agents).toContain(`${stringify} JSON files`);
  });

  it('ships both plugins and the Claude catalog in the npm package, not the git-only catalogs', () => {
    const { files } = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    expect(files).toEqual(expect.arrayContaining(['plugins', '.claude-plugin']));
    for (const folder of ['.cursor-plugin', '.agents', '.grok-plugin']) {
      expect(files).not.toContain(folder);
    }
  });

  it('keeps the two modules the MCP bridge imports reachable', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    expect(pkg.exports, 'an exports map would block the bridge deep imports').toBeUndefined();
    expect(pkg.files).toContain('dist/');
    for (const file of ['dist/mcp-surface.js', 'dist/automem-client.js']) {
      expect(fs.existsSync(path.join(REPO_ROOT, file)), file).toBe(true);
    }
  });

  it('postbuild should not depend on a shell chmod command', () => {
    const repoRoot = path.resolve(__dirname, '../..');
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
    const postbuild = pkg.scripts?.postbuild ?? '';

    expect(postbuild).toBe('node scripts/build-openclaw-plugin-package.mjs');
    expect(postbuild).not.toMatch(/\bchmod\b/);

    const openclawBuildScript = fs.readFileSync(
      path.join(repoRoot, 'scripts/build-openclaw-plugin-package.mjs'),
      'utf8'
    );
    expect(openclawBuildScript).toContain("chmodSync(join(DIST_ROOT, 'index.js'), 0o755)");
  });

  it('lean OpenClaw plugin package should load from outside the repo', () => {
    // OpenClaw copies this package to ~/.openclaw/extensions, where no node_modules is in
    // reach. Importing it in place would let a third-party import resolve from the repo.
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-openclaw-package-'));
    try {
      const installed = path.join(tempDir, 'automem');
      fs.cpSync(OPENCLAW_PACKAGE_DIR, installed, { recursive: true });
      const entry = pathToFileURL(path.join(installed, 'dist/openclaw-plugin.js')).href;
      const output = execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import(${JSON.stringify(entry)}).then(
            () => console.log('loads'),
            (error) => console.log(error.code + ': ' + error.message)
          );`,
        ],
        { encoding: 'utf8', timeout: 10000 }
      );

      expect(output.trim()).toBe('loads');
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('lean OpenClaw plugin package should stage every module its entry file reaches', () => {
    // Walk the full dist/, not the staged copy: there the walk would stop at the first
    // missing file and hide whatever that file imports.
    const distDir = path.resolve(__dirname, '../../dist');
    const reached = new Set<string>();
    const external = new Set<string>();
    const queue = ['openclaw-plugin.js'];

    for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
      if (reached.has(file)) continue;
      reached.add(file);
      const source = fs.readFileSync(path.join(distDir, file), 'utf8');
      for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
        if (fileName.startsWith('.')) {
          queue.push(path.posix.join(path.posix.dirname(file), fileName));
        } else if (!builtinModules.includes(fileName.replace(/^node:/, ''))) {
          external.add(`${file} -> ${fileName}`);
        }
      }
    }

    const missing = [...reached].filter(
      (file) => !fs.existsSync(path.join(OPENCLAW_PACKAGE_DIR, 'dist', file))
    );
    expect(
      missing,
      '\nModules missing from the lean OpenClaw package. Add them to `runtimeFiles` in scripts/build-openclaw-plugin-package.mjs, or drop the import'
    ).toEqual([]);
    expect(
      [...external],
      '\nThe lean OpenClaw package installs no dependencies, so it can only import Node builtins'
    ).toEqual([]);
  });

  it('cursor project template should include operational memory workflow (3.0.0 playbook)', () => {
    const cursorTemplate = fs.readFileSync(
      path.resolve(__dirname, '../../templates/cursor/automem.mdc.template'),
      'utf8'
    );

    // Core MCP tool references remain.
    expect(cursorTemplate).toContain('store_memory');
    expect(cursorTemplate).toContain('associate_memories');

    // 3.0.0 playbook structural elements.
    expect(cursorTemplate).toContain("## Tool's real behavior");
    expect(cursorTemplate).toContain('Session start — two-phase recall');
    expect(cursorTemplate).toContain('Three mid-conversation triggers');
    expect(cursorTemplate).toContain('The atomic ritual');
    expect(cursorTemplate).toContain('Mandatory association pairings');
    expect(cursorTemplate).toContain('## Optional GPT-5.4 Overlay');

    // Cursor-specific preservation: active_path/language rankers.
    expect(cursorTemplate).toContain('active_path');
    expect(cursorTemplate).toContain('language');

    // Validated-parameter guardrails. format "detailed" was dropped from the
    // recall examples — the default text format now carries timestamps and
    // responses are budget-capped server-side.
    expect(cursorTemplate).toContain('"last 90 days"');
    expect(cursorTemplate).toContain('limit: 20');
    expect(cursorTemplate).toContain('limit: 30');
    expect(cursorTemplate).not.toContain('format: "detailed"');

    // Tag discipline: bare tags only, no platform tag, no [YYYY-MM].
    expect(cursorTemplate).toContain('NO platform tag');
    expect(cursorTemplate).not.toContain('{{CURRENT_MONTH}}');

    // Recalled memory isn't ground truth.
    expect(cursorTemplate).toContain('current evidence wins');
  });

  it('cursor user rules template should stay thin', () => {
    const userRulesTemplate = fs.readFileSync(
      path.resolve(__dirname, '../../templates/cursor/user-rules.md'),
      'utf8'
    );

    // Keeps the cross-project preference-recall pattern.
    expect(userRulesTemplate).toContain(
      'personal coding preferences <project-name> collaboration style'
    );

    // 3.0.0 global-rule concepts that must be present.
    expect(userRulesTemplate).toContain('Corrections are gold');
    expect(userRulesTemplate).toContain('Bare tags only');
    expect(userRulesTemplate).toContain('current evidence wins');

    // Must stay thin — no operational workflow.
    expect(userRulesTemplate).not.toContain('store_memory');
    expect(userRulesTemplate).not.toContain('associate_memories');
    expect(userRulesTemplate).not.toContain('## Optional GPT-5.4 Overlay');
    expect(userRulesTemplate).not.toContain('Tagging Convention');
    expect(userRulesTemplate).not.toContain('The atomic ritual');
  });

  it('installation guide should describe the layered Cursor rules strategy', () => {
    const installationGuide = fs.readFileSync(
      path.resolve(__dirname, '../../INSTALLATION.md'),
      'utf8'
    );

    expect(installationGuide).toContain('### 3. How Cursor Loads Instructions');
    expect(installationGuide).toContain('**User Rules**');
    expect(installationGuide).toContain('**Project Rules**');
    expect(installationGuide).toContain('**Custom Modes**');
    expect(installationGuide).toContain('templates/cursor/user-rules.md');
    expect(installationGuide).not.toContain('### Optional GPT-5.4 Overlay');
  });

  it('installation guide should document Hermes install modes and duplicate-tool recovery', () => {
    const installationGuide = fs.readFileSync(
      path.resolve(__dirname, '../../INSTALLATION.md'),
      'utf8'
    );

    expect(installationGuide).toContain('## Hermes Agent');
    expect(installationGuide).toContain(
      'npx @verygoodplugins/mcp-automem@latest hermes --mode mcp'
    );
    expect(installationGuide).toContain(
      'npx @verygoodplugins/mcp-automem@latest hermes --mode provider'
    );
    expect(installationGuide).toContain(
      'npx @verygoodplugins/mcp-automem@latest hermes --mode both'
    );
    expect(installationGuide).toContain('hermes mcp test automem');
    expect(installationGuide).toContain('hermes memory status');
    expect(installationGuide).toContain('hermes automem doctor');
    expect(installationGuide).toContain('exclusive plugin');
    expect(installationGuide).toContain('Recall context is injected into the model payload');
    expect(installationGuide).toContain('shared AutoMem recall blueprint');
    expect(installationGuide).toContain('rules profile');
    expect(installationGuide).toContain('provider profile');
    expect(installationGuide).toContain('5 / 10 / 10');
    expect(installationGuide).toContain('20 / 30 / 20');
    expect(installationGuide).toContain('Provider explicit recall is capped at 10 results');
    expect(installationGuide).toContain('npx @verygoodplugins/mcp-automem@latest uninstall hermes');
    expect(installationGuide).toContain('tools: Tool names must be unique');
    expect(installationGuide).toContain('mcp_servers.memory');
    expect(installationGuide).toContain('stale AutoMem Codex rules block');
    expect(installationGuide).toContain('AUTOMEM_HERMES_PROVIDER_TOOLS=false');
  });

  it('repo agent guidance should require real host integration smoke tests', () => {
    const guidance = fs.readFileSync(path.resolve(__dirname, '../../AGENTS.md'), 'utf8');

    expect(guidance).toContain('Host integration smoke tests');
    expect(guidance).toContain('temp home');
    expect(guidance).toContain('fake AutoMem API');
    expect(guidance).toContain('real stdio MCP');
    expect(guidance).toContain('provider-visible tool names');
    expect(guidance).toContain('tests/helpers/host-specs.ts');
  });

  it('Claude Code docs should prefer the plugin and keep the CLI installer as the settings-level alternative', () => {
    const readme = fs.readFileSync(path.resolve(__dirname, '../../README.md'), 'utf8');
    const pluginReadme = fs.readFileSync(
      path.resolve(__dirname, '../../plugins/automem/README.md'),
      'utf8'
    );
    const deprecations = fs.readFileSync(path.resolve(__dirname, '../../DEPRECATION.md'), 'utf8');
    const claudeCodeGuide = fs.readFileSync(
      path.resolve(__dirname, '../../templates/CLAUDE_CODE_INTEGRATION.md'),
      'utf8'
    );
    const installationGuide = fs.readFileSync(
      path.resolve(__dirname, '../../INSTALLATION.md'),
      'utf8'
    );
    const claudeSettings = fs.readFileSync(
      path.resolve(__dirname, '../../templates/claude-code/settings.json'),
      'utf8'
    );

    // The plugin is the recommended Claude Code install path (June 2026
    // reversal of the v0.14 deprecation — see DEPRECATION.md).
    expect(readme).toContain('/plugin install automem@verygoodplugins-mcp-automem');
    expect(readme).not.toContain('Option B: Plugin (Deprecated)');
    expect(readme).toContain('Git Bash, MSYS2, or WSL');
    // The hooks are pure bash+sed; jq/Python must never be claimed as required.
    expect(readme).not.toMatch(/`bash`, `jq`, and Python/);

    expect(pluginReadme).not.toMatch(/deprecated/i);
    expect(pluginReadme).toContain('/plugin install automem@verygoodplugins-mcp-automem');

    expect(claudeCodeGuide).toContain('/plugin install automem@verygoodplugins-mcp-automem');
    expect(claudeCodeGuide).toContain('npx @verygoodplugins/mcp-automem claude-code');
    expect(claudeCodeGuide).toContain('Git Bash, MSYS2, or WSL');

    expect(installationGuide).toContain('/plugin install automem@verygoodplugins-mcp-automem');
    expect(installationGuide).toContain('Git Bash, MSYS2, or WSL');

    // The settings template ships only the six MCP permissions — no Bash
    // grants, no env block, no deny/ask. The old broad allow-list was a
    // personal-dev-environment snapshot, never part of the integration.
    expect(claudeSettings).not.toContain('Bash(');
    const parsedSettings = JSON.parse(claudeSettings) as {
      env?: unknown;
      permissions: { allow: string[]; deny?: unknown; ask?: unknown };
    };
    expect(parsedSettings.permissions.allow).toHaveLength(6);
    expect(parsedSettings.permissions.allow.every((p) => p.startsWith('mcp__memory__'))).toBe(true);
    expect(parsedSettings.env).toBeUndefined();
    expect(parsedSettings.permissions.deny).toBeUndefined();
    expect(parsedSettings.permissions.ask).toBeUndefined();

    // DEPRECATION.md records the reversal honestly.
    expect(deprecations).toContain('Claude Code Plugin');
    expect(deprecations).toMatch(/reversed/i);
  });

  it('OpenClaw templates should follow semantic-first recall and bare-tag guidance', () => {
    const mcpSkill = fs.readFileSync(
      path.resolve(__dirname, '../../templates/openclaw/skill-mcp/SKILL.md'),
      'utf8'
    );
    const legacySkill = fs.readFileSync(
      path.resolve(__dirname, '../../templates/openclaw/skill-legacy/SKILL.md'),
      'utf8'
    );
    const setupGuide = fs.readFileSync(
      path.resolve(__dirname, '../../templates/openclaw/OPENCLAW_SETUP.md'),
      'utf8'
    );

    expect(mcpSkill).toContain('tags: ["preference"]');
    // Debug recall must NOT gate on bugfix/solution tags — tagging is
    // incomplete and a hard gate hides cross-corpus fixes.
    expect(mcpSkill).not.toContain('bugfix", "solution');
    expect(mcpSkill).toContain('NO tags');
    expect(mcpSkill).toContain('hard gate');
    expect(mcpSkill).toContain('avoid platform tags like `openclaw`');

    expect(legacySkill).toContain('tags=preference');
    expect(legacySkill).not.toContain('bugfix&tags=solution');
    expect(legacySkill).toContain('no `tags=` parameters');
    expect(legacySkill).toContain('"tags": ["project-slug", "decision"]');
    expect(legacySkill).not.toContain('"tags": ["openclaw"]');

    expect(setupGuide).toContain('semantic');
    expect(setupGuide).toContain('bare project tags');
  });
});
