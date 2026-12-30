import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { AGENT_CLIENTS, type AgentClient } from '../../src/cli/install.js';

/**
 * Documentation drift guard.
 *
 * "Which integrations we support" has a single source of truth in code:
 * `AGENT_CLIENTS` in src/cli/install.ts — the agents the guided installer
 * configures. The README historically hand-maintained several separate
 * integration lists that drifted out of sync (e.g. Hermes and OpenClaw were
 * shipped and installer-supported, but missing from the compatibility table).
 *
 * This test fails CI when an installer-supported client is not reflected in
 * the README compatibility table or the INSTALLATION guide, so adding an
 * integration without documenting it can no longer be merged.
 *
 * Scope is deliberately the deterministic, code-derived `AGENT_CLIENTS` set
 * and the structured compatibility table. The looser headline prose — which
 * also markets non-installer platforms like ChatGPT and ElevenLabs — is not
 * gated here; folding every surface into one generated block is the planned
 * source-of-truth follow-up.
 */

const repoFile = (rel: string): string =>
  readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8');

// The display name each installer client is documented under. Typing this as
// Record<AgentClient, string> forces every new AGENT_CLIENTS entry to declare a
// docs name here (compile error otherwise), which in turn makes the assertions
// below require the new integration to be documented before it can ship.
const DISPLAY_NAMES: Record<AgentClient, string> = {
  codex: 'Codex',
  'claude-code': 'Claude Code',
  cursor: 'Grok Build desktop app (formerly Cursor)',
  openclaw: 'OpenClaw',
  hermes: 'Hermes',
  grok: 'Grok Build CLI',
};

/** Extract a markdown section: its heading line through (excluding) the next heading. */
function section(markdown: string, headingContains: string): string {
  const lines = markdown.split('\n');
  const start = lines.findIndex((line) => /^#{2,4}\s/.test(line) && line.includes(headingContains));
  if (start === -1) return '';
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^#{2,4}\s/.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

describe('integration docs coverage', () => {
  const readme = repoFile('README.md');
  const installation = repoFile('INSTALLATION.md');
  const compatibilityTable = section(readme, 'Works Everywhere You Code');

  it('locates the README compatibility table', () => {
    // Guards against a heading rename silently disabling the row checks below.
    expect(
      compatibilityTable,
      'Could not find the README "Works Everywhere You Code" compatibility table'
    ).not.toBe('');
  });

  it.each(AGENT_CLIENTS)(
    'lists installer client "%s" in the README compatibility table',
    (client) => {
      const name = DISPLAY_NAMES[client];
      expect(
        compatibilityTable.includes(name),
        `README compatibility table is missing "${name}" (AGENT_CLIENTS includes '${client}'). ` +
          'Add a row for it in README.md.'
      ).toBe(true);
    }
  );

  it.each(AGENT_CLIENTS)('documents installer client "%s" in INSTALLATION.md', (client) => {
    const name = DISPLAY_NAMES[client];
    expect(
      installation.includes(name),
      `INSTALLATION.md does not mention "${name}" (AGENT_CLIENTS includes '${client}').`
    ).toBe(true);
  });
});

describe('Cursor install modes docs', () => {
  const installation = repoFile('INSTALLATION.md');
  // The whole `## Grok Build desktop app (formerly Cursor)` chapter, including its `###` subsections.
  const cursorStart = installation.indexOf('\n## Grok Build desktop app (formerly Cursor)\n');
  const cursorEnd = installation.indexOf('\n## ', cursorStart + 1);
  const cursorSection = cursorStart === -1 ? '' : installation.slice(cursorStart, cursorEnd);

  it('documents the --cursor-mode flag next to the other installer flags', () => {
    expect(installation).toContain('--cursor-mode <plugin|files>');
  });

  it('documents automatic plugin configuration and the files fallback in the Cursor section', () => {
    expect(cursorSection).toContain('~/.cursor/plugins/local/automem');
    expect(cursorSection).toContain('connection.json');
    expect(cursorSection).not.toMatch(/fully restart Cursor/i);
    expect(cursorSection).toContain('--cursor-mode files');
    expect(cursorSection).toContain('uninstall cursor');
  });

  it('documents that Cursor uninstall removes the local plugin', () => {
    expect(installation).toContain(
      'Cursor uninstall also removes the local plugin at `~/.cursor/plugins/local/automem`'
    );
  });
});

describe('Codex installer docs', () => {
  const installation = repoFile('INSTALLATION.md');
  it('documents automatic registration, private credentials and uninstall', () => {
    expect(installation).toContain('~/.codex/automem/connection.json');
    expect(installation).toContain('uninstall codex');
    expect(installation).toContain('`CODEX_HOME`');
    expect(installation).not.toContain(
      'the guided installer adds its project rules, but does not register the server'
    );
  });
});

describe('Remote MCP sidecar docs', () => {
  const readme = repoFile('README.md');
  const installation = repoFile('INSTALLATION.md');
  // The whole `## Remote MCP via HTTP (Sidecar)` chapter, including its subsections.
  const remoteStart = installation.indexOf('\n## Remote MCP via HTTP (Sidecar)\n');
  const remoteEnd = installation.indexOf('\n## ', remoteStart + 1);
  const remote = remoteStart === -1 ? '' : installation.slice(remoteStart, remoteEnd);
  const oauthClients = section(remote, 'ChatGPT and Grok');

  it('never tells a reader to connect with a token in the URL', () => {
    expect(remote).not.toBe('');
    // The one warning that quotes the old URL ends in `...`, which the first pattern allows.
    expect(remote).not.toMatch(
      /\/mcp(\/sse)?\?(api_token|api_key|apiKey|token|access_token)=[^.\s`]/
    );
    expect(readme).not.toMatch(/\/mcp(\/sse)?\?(api_token|api_key|apiKey|token|access_token)=/);
  });

  it('documents how to turn on OAuth sign-in for the sidecar', () => {
    const oauth = section(remote, 'Sign in with OAuth');
    expect(oauth).toContain('`MCP_OAUTH_SECRET`');
    expect(oauth).toContain('`MCP_PUBLIC_URL=https://<your-mcp-domain>`');
    expect(oauth).toContain('`oauth_enabled`');
    expect(oauth).toContain('v0.17.0');
  });

  it('sends ChatGPT and Grok to OAuth and the plain /mcp endpoint', () => {
    expect(oauthClients).toContain('(#sign-in-with-oauth)');
    expect(oauthClients).toContain('ChatGPT, on the web:');
    expect(oauthClients).toContain('grok.com');
    expect(oauthClients).toContain('Grok Bot');
    expect(oauthClients).toContain('`https://<your-mcp-domain>/mcp`');
    expect(oauthClients).not.toMatch(/^Not yet\./m);
  });

  it('does not say the sidecar is still waiting for OAuth', () => {
    expect(installation).not.toMatch(/wait for OAuth|OAuth support is not released/);
    expect(installation).not.toContain('No tagged release includes it');
    expect(readme).not.toContain("which the sidecar doesn't have yet");
    expect(installation).toContain('See [ChatGPT and Grok](#chatgpt-and-grok).');
  });
});

describe('guided installer examples', () => {
  // Commands that run the guided installer, with backslash continuations joined.
  const guidedInstalls = (markdown: string): string[] =>
    markdown
      .replace(/\\\n\s*/g, ' ')
      .split('\n')
      .filter((line) => /mcp-automem(?:@latest)? (?:install|setup)\b/.test(line));

  // In a terminal the installer asks where AutoMem should run unless --target says so, and
  // --endpoint does not answer that question for it: picking the local option there
  // rejects the URL. An example that passes --endpoint has to name its target.
  it('names a target whenever an example passes --endpoint', () => {
    const commands = ['INSTALLATION.md', 'README.md']
      .flatMap((file) => guidedInstalls(repoFile(file)))
      .filter((command) => command.includes('--endpoint'));

    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands) {
      expect(command).toMatch(/--target (?:existing|cloud)\b/);
    }
  });

  it('points the Grok Build example at an existing service', () => {
    const guide = repoFile('INSTALLATION.md');
    const start = guide.indexOf('\n## Grok Build CLI\n');
    expect(start).toBeGreaterThan(-1);
    const grokBuild = guide.slice(start, guide.indexOf('\n## ', start + 1));

    expect(guidedInstalls(grokBuild)).toEqual([
      expect.stringMatching(/install --target existing --clients grok\s+--endpoint \S+ --api-key/),
    ]);
  });
});
