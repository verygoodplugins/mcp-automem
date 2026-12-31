import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseToml } from 'smol-toml';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import {
  buildClaudeCodeExport,
  buildClaudeDesktopSnippet,
  buildHermesSnippet,
  buildMcpConfigJson,
} from './templates.js';

describe('config snippets — canonical AUTOMEM_API_URL only', () => {
  const endpoint = 'https://memory.example.com';
  const apiKey = 'sk-test-123';

  it('Claude Desktop snippet emits AUTOMEM_API_URL and not the deprecated AUTOMEM_ENDPOINT', () => {
    const raw = buildClaudeDesktopSnippet(endpoint, apiKey);
    const env = JSON.parse(raw).mcpServers.memory.env;

    expect(env).toHaveProperty('AUTOMEM_API_URL', endpoint);
    expect(env).toHaveProperty('AUTOMEM_API_KEY', apiKey);
    expect(env).not.toHaveProperty('AUTOMEM_ENDPOINT');
  });

  it('Claude Code shell export emits AUTOMEM_API_URL only (no deprecated alias line)', () => {
    const out = buildClaudeCodeExport(endpoint, apiKey);

    expect(out).toContain(`export AUTOMEM_API_URL="${endpoint}"`);
    expect(out).toContain(`export AUTOMEM_API_KEY="${apiKey}"`);
    expect(out).not.toContain('AUTOMEM_ENDPOINT');
  });

  it('mcp-automem config --json snippet emits AUTOMEM_API_URL only', () => {
    const env = buildMcpConfigJson(endpoint, apiKey).mcpServers.memory.env;

    expect(env.AUTOMEM_API_URL).toBe(endpoint);
    expect(env.AUTOMEM_API_KEY).toBe(apiKey);
    expect(env).not.toHaveProperty('AUTOMEM_ENDPOINT');
  });

  it('Hermes snippet uses the non-colliding automem server key', () => {
    const out = buildHermesSnippet(endpoint, apiKey);

    expect(out).toContain('  automem:');
    expect(out).not.toContain('  memory:');
    expect(out).toContain('recall_memory');
    expect(out).not.toContain('delete_memory');
    expect(out).toContain('resources: false');
    expect(out).toContain('prompts: false');
    expect(out).toContain('enabled: false');
  });
});

const { version } = JSON.parse(
  fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')
);
const pinned = `automem-server@npm:@verygoodplugins/mcp-automem@${version}`;

describe('unattended launches use the installer release, even inside a checkout', () => {
  const LAUNCH_ARGS = ['-y', pinned];
  const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const readRepoFile = (file: string) => fs.readFileSync(path.join(REPO_ROOT, file), 'utf8');

  const jsonLaunchers = [
    'plugins/automem/.mcp.json',
    'plugins/automem/.cursor-plugin/plugin.json',
    'templates/claude_desktop_config.json',
    'templates/cursor_mcp.json',
    'templates/antigravity/mcp_config.json',
  ];

  it('updates all shipped pins when Release Please bumps the package', () => {
    const extra = JSON.parse(readRepoFile('release-please-config.json')).packages['.'][
      'extra-files'
    ];
    for (const file of jsonLaunchers) {
      expect(extra).toContainEqual({
        type: 'json',
        path: file,
        jsonpath: '$.mcpServers.memory.args[1]',
      });
    }
    for (const file of [
      'get.sh',
      'install.sh',
      'templates/codex/config.toml',
      'templates/grok/config.toml',
    ]) {
      expect(extra).toContainEqual({ type: 'generic', path: file });
      expect(
        readRepoFile(file)
          .split('\n')
          .find((line) => line.includes(pinned))
      ).toContain('# x-release-please-version');
    }
  });

  it('Claude Desktop snippet', () => {
    expect(JSON.parse(buildClaudeDesktopSnippet()).mcpServers.memory.args).toEqual(LAUNCH_ARGS);
  });

  it('Claude Code command', () => {
    expect(buildClaudeCodeExport()).toContain(`claude mcp add memory "npx -y ${pinned}"`);
  });

  it('Hermes snippet', () => {
    const parsed = parseYaml(buildHermesSnippet()) as {
      mcp_servers: { automem: { args: string[] } };
    };
    expect(parsed.mcp_servers.automem.args).toEqual(LAUNCH_ARGS);
  });

  it('config --format=json snippet', () => {
    expect(buildMcpConfigJson('https://memory.example.com', 'k').mcpServers.memory.args).toEqual(
      LAUNCH_ARGS
    );
  });

  it.each(jsonLaunchers)('%s', (file) => {
    const doc = JSON.parse(readRepoFile(file)) as {
      mcpServers: Record<string, { args: string[] }>;
    };
    expect(Object.values(doc.mcpServers).map((server) => server.args)).toEqual([LAUNCH_ARGS]);
  });

  it.each(['templates/codex/config.toml', 'templates/grok/config.toml'])('%s', (file) => {
    const doc = parseToml(readRepoFile(file)) as {
      mcp_servers: Record<string, { args: string[] }>;
    };
    expect(Object.values(doc.mcp_servers).map((server) => server.args)).toEqual([LAUNCH_ARGS]);
  });
});

// CLI subcommands hit the same collision as launch commands, and with a global
// install the unpinned spec silently runs that (possibly older) build instead.
// Explicit install and upgrade commands still use the dist-tag.
describe('CLI subcommand invocations use the @latest dist-tag', () => {
  const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const readRepoFile = (file: string) => fs.readFileSync(path.join(REPO_ROOT, file), 'utf8');
  // `npx [-y] @verygoodplugins/mcp-automem` not followed by `@<tag-or-version>`.
  const UNPINNED = /npx(?: -y)? @verygoodplugins\/mcp-automem(?![@\w-])/;
  // Historical hook commands that claude-code.ts matches in users' existing
  // settings to migrate them; rewriting these would break that migration.
  const LEGACY_MATCHERS = [
    `'npx @verygoodplugins/mcp-automem queue --file "$HOME/.claude/scripts/memory-queue.jsonl"',`,
    `'npx @verygoodplugins/mcp-automem queue --file "$HOME/.claude/scripts/memory-queue.jsonl" --limit 5',`,
  ];

  const unpinnedLines = (file: string) =>
    readRepoFile(file)
      .split('\n')
      .map((line, index) => ({ line: line.trim(), at: `${file}:${index + 1}` }))
      .filter(({ line }) => UNPINNED.test(line) && !LEGACY_MATCHERS.includes(line))
      .map(({ at, line }) => `${at}: ${line}`);

  const sourceFiles = (dir: string): string[] =>
    fs.readdirSync(path.join(REPO_ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
      const rel = path.join(dir, entry.name);
      if (entry.isDirectory()) return sourceFiles(rel);
      return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [rel] : [];
    });

  it.each(['install.sh', 'get.sh'])('%s pins its default and keeps the override', (file) => {
    expect(readRepoFile(file)).toContain('${AUTOMEM_PACKAGE_SPEC:-' + pinned + '}');
  });

  it('no command printed from src/ uses the unpinned spec', () => {
    expect(sourceFiles('src').flatMap(unpinnedLines)).toEqual([]);
  });

  it.each(['install.sh', 'INSTALLATION.md'])('%s has no unpinned npx command', (file) => {
    expect(unpinnedLines(file)).toEqual([]);
  });
});
