import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  CLAUDE_CODE_PLUGIN_MCP_PERMISSIONS,
  CLAUDE_CODE_REMOTE_PLUGIN_MCP_PERMISSIONS,
} from '../../src/cli/claude-code.js';
import { CLAUDE_CODE_PLUGIN_REF } from '../../src/cli/claude-plugin.js';
import { CLAUDE_CODE_REMOTE_PLUGIN_REF } from '../../src/cli/claude-remote.js';
import { CLIENT_REMOTE_CAPABILITY } from '../../src/cli/clients.js';
import { signInStep } from '../../src/cli/connection-input.js';
import { HOST_SMOKE_SPECS } from '../helpers/host-specs.js';

/**
 * The docs for local and remote connections, held to the code: what each host supports,
 * how `automem-remote` is set up, and where a token or a bridge URL must never appear.
 */

const read = (file: string): string =>
  readFileSync(fileURLToPath(new URL(`../../${file}`, import.meta.url)), 'utf8');

const INSTALLATION = read('INSTALLATION.md');
const DOC_FILES = [
  'README.md',
  'INSTALLATION.md',
  'plugins/automem/README.md',
  'plugins/automem-remote/README.md',
];

/** From a heading line to the next heading of the same or a higher level. '' when absent. */
function chapter(heading: string): string {
  const start = INSTALLATION.indexOf(`\n${heading}\n`);
  if (start === -1) return '';
  const rest = INSTALLATION.slice(start + heading.length + 2);
  const level = heading.indexOf(' ');
  const end = rest.search(new RegExp(`^#{2,${level}} `, 'm'));
  return end === -1 ? rest : rest.slice(0, end);
}

/** Cursor was renamed on 2026-11-30. The old anchors stay, because links to them are out there. */
const DESKTOP_CHAPTER = '## Grok Build desktop app (formerly Cursor)';
const CLI_CHAPTER = '## Grok Build CLI';

const choose = chapter('## Choose your connection');

describe('Claude', () => {
  it('puts OAuth before the header and prefills the connector with a plain /mcp URL', () => {
    const connector = chapter('#### Claude (web, Desktop, iOS, Android)');
    expect(connector.indexOf('**With OAuth')).toBeGreaterThan(-1);
    expect(connector.indexOf('**With OAuth')).toBeLessThan(connector.indexOf('**With a header'));
    // The line break pins that nothing, such as a token, follows /mcp in the link.
    expect(connector).toContain(
      'https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=AutoMem&connectorUrl=https%3A%2F%2F<your-mcp-domain>%2Fmcp\n'
    );
    expect(connector).toContain('claude mcp add --web AutoMem "https://<your-mcp-domain>/mcp"');
  });

  it('says that the connector reaches Claude Code and brings the tools only', () => {
    const text = chapter('#### The Claude connector in Claude Code');
    expect(text).toMatch(/brings the memory tools and nothing else/);
    expect(text).toMatch(/local `automem` plugin:\*\*[^\n]*every memory tool appears twice/);
  });

  // Claude Code leaves auto-update off for marketplaces that are not Anthropic's own.
  it.each([
    ...DOC_FILES,
    'DEPRECATION.md',
    'templates/CLAUDE_CODE_INTEGRATION.md',
    'src/cli/install.ts',
  ])('does not promise that the plugin updates itself in %s', (file) => {
    expect(read(file)).not.toMatch(/\b(and|hooks,|\*\*)\s*auto-updates?\b|\bautomatic updates\b/i);
  });

  it('says how to update the plugin', () => {
    const update = chapter('#### Update the plugin');
    expect(update).toContain(`claude plugin update ${CLAUDE_CODE_PLUGIN_REF}`);
    expect(update).toContain(
      `claude plugin marketplace update ${CLAUDE_CODE_PLUGIN_REF.split('@')[1]}`
    );
  });
});

describe('Choose your connection', () => {
  /** The cells after the host name, in the row that links to `anchor`. */
  const row = (anchor: string): string[] =>
    choose
      .split('\n')
      .find((line) => line.startsWith('| [') && line.includes(`](#${anchor})`))
      ?.split('|')
      .slice(2, 5)
      .map((cell) => cell.trim()) ?? [];
  const yesNo = (value: boolean) => (value ? 'Yes' : 'No');

  const ANCHORS: Record<keyof typeof CLIENT_REMOTE_CAPABILITY, string> = {
    codex: 'openai-codex',
    'claude-code': 'claude-code',
    cursor: 'cursor-ide',
    openclaw: 'openclaw',
    hermes: 'hermes-agent',
    grok: 'grok-build',
    copilot: 'github-copilot-cli-and-vs-code',
  };

  it('comes right before the Remote MCP chapter and names the three modes', () => {
    expect(INSTALLATION).toContain(`${choose}## Remote MCP via HTTP (Sidecar)\n`);
    for (const mode of ['Local', 'Remote, OAuth', 'Remote, header']) {
      expect(choose).toContain(`| **${mode}** |`);
    }
  });

  it.each(Object.entries(ANCHORS))('says what the installer supports for %s', (client, anchor) => {
    const can = CLIENT_REMOTE_CAPABILITY[client as keyof typeof ANCHORS];
    expect(row(anchor)).toEqual(['Yes', yesNo(Boolean(can?.oauth)), yesNo(Boolean(can?.header))]);
  });

  it.each([
    ['chatgpt-web', 'chatgpt-and-grok'],
    ['claude-ai', 'claude-web-desktop-ios-android'],
  ])('says what %s supports', (host, anchor) => {
    const modes = HOST_SMOKE_SPECS.find((spec) => spec.host === host)!.modes;
    expect(row(anchor)).toEqual(
      (['local', 'remote-oauth', 'remote-header'] as const).map((mode) =>
        yesNo(modes.includes(mode))
      )
    );
  });

  it('records verified remote OAuth on Grok Bot and leaves header auth unverified', () => {
    expect(row('grok-bot')).toEqual(['Yes', 'Yes', 'Not verified']);
    const grokBot = chapter('## Grok Bot');
    expect(grokBot).toContain('Remote OAuth on Grok Bot was verified on 2026-12-30');
    expect(grokBot).toContain('https://github.com/verygoodplugins/mcp-automem');
    expect(grokBot).toContain('[invalid_argument] Error');
    expect(grokBot).toContain('does not apply `enabledTools`');
    expect(grokBot).toContain('`delete_memory` is exposed');
    expect(grokBot).toContain('Header auth on Grok Bot remains unverified');
    expect(grokBot).toContain('AutoMem (remote)');
    expect(chapter(DESKTOP_CHAPTER)).toContain('AutoMem (remote)');
    expect(chapter('#### ChatGPT and Grok')).toContain('Grok Bot has been tested with OAuth only');
  });

  // The Grok docs list static bearer tokens and custom headers for Grok Bot connectors.
  // The plugin READMEs are hard-wrapped, so join the lines first.
  it.each(DOC_FILES)('does not say that Grok Bot refuses a header in %s', (file) => {
    expect(read(file).replace(/\s+/g, ' ')).not.toContain('only OAuth or no auth');
  });

  it('says which Grok Build each chapter means, and what was run on Grok Bot', () => {
    const desktop = chapter(DESKTOP_CHAPTER);
    expect(desktop).toContain('Cursor is now the Grok Build desktop app');
    expect(desktop).toContain('`--clients cursor`');
    expect(desktop).toContain('(#grok-build)');
    expect(INSTALLATION).toContain(`<a id="cursor-ide"></a>\n\n${DESKTOP_CHAPTER}\n`);
    expect(INSTALLATION).toContain(`<a id="grok-build"></a>\n\n${CLI_CHAPTER}\n`);
    expect(desktop).toContain('are two plugins with two servers');
    const grokBuild = chapter(CLI_CHAPTER);
    expect(grokBuild).toContain('This chapter is about the `grok` command');
    expect(grokBuild).toContain('(#cursor-ide)');
    const grokBot = chapter('## Grok Bot');
    expect(grokBot).toContain('(#connect-cursor-to-an-mcp-bridge)');
    expect(grokBot).toContain('Two things were not checked');
    expect(grokBot).toContain('A filled token was not part of that run');
  });

  it('keeps local Docker users on Local and says what each kind of access can do', () => {
    expect(choose).toMatch(/Docker on your computer: use Local\. .*no MCP bridge/);
    expect(choose).toMatch(/\*\*Read only\*\* the assistant cannot store/);
    expect(choose).toMatch(/\*\*Read and write\*\* includes `delete_memory`/);
  });

  it('names the connection flags that the installer prints in its help', () => {
    const usage = read('src/index.ts');
    for (const flag of ['--mcp-url <url>', '--transport <stdio|remote>', '--auth <oauth|header>']) {
      expect(usage).toContain(flag);
      expect(chapter('## Quick Start')).toContain(`\`${flag}\``);
    }
  });
});

describe('automem-remote docs', () => {
  const section = chapter('#### Remote plugin: `automem-remote`');
  const { userConfig } = JSON.parse(read('plugins/automem-remote/.claude-plugin/plugin.json')) as {
    userConfig: Record<'mcp_url' | 'mcp_token', { title: string }>;
  };

  it('covers install, the form, sign-in, the recall and removal', () => {
    for (const text of [
      `/plugin install ${CLAUDE_CODE_REMOTE_PLUGIN_REF}`,
      `**${userConfig.mcp_url.title}**: \`https://<your-mcp-domain>/mcp\``,
      `**${userConfig.mcp_token.title}**: leave it empty to sign in with OAuth`,
      signInStep('claude-code'),
      'check that Claude called `recall_memory`',
      `claude plugin disable ${CLAUDE_CODE_PLUGIN_REF}`,
      `claude plugin uninstall ${CLAUDE_CODE_REMOTE_PLUGIN_REF}`,
    ]) {
      expect(section).toContain(text);
    }
  });

  it('lists the allow rules of this plugin, without delete_memory', () => {
    const rules = section.match(/mcp__plugin_\w[\w-]*__\w+/g);
    expect(rules?.sort()).toEqual([...CLAUDE_CODE_REMOTE_PLUGIN_MCP_PERMISSIONS].sort());
    expect(rules).toHaveLength(CLAUDE_CODE_PLUGIN_MCP_PERMISSIONS.length);
  });
});

describe('remote notes of the other hosts', () => {
  it.each([
    ['## OpenAI Codex', signInStep('codex')],
    ['## Hermes Agent', signInStep('hermes')],
    ['## GitHub Copilot CLI and VS Code', signInStep('copilot')],
    [CLI_CHAPTER, '`/mcps`'],
    [DESKTOP_CHAPTER, '**Remote MCP URL (required)**'],
  ])('%s says how to connect to a bridge', (heading, text) => {
    expect(chapter(heading)).toContain('--mcp-url');
    expect(chapter(heading)).toContain(text);
  });

  // These commands refuse the flag, so an example that uses it there would only fail.
  it.each(DOC_FILES)('gives no bridge flag to codex, grok or cursor in %s', (file) => {
    const commands = read(file).replace(/\\\n\s*/g, ' ');
    expect(commands).not.toMatch(
      /mcp-automem(@latest)? (codex|grok|cursor|openclaw)\b[^\n`]*--(mcp-url|transport|auth)\b/
    );
  });
});

describe('tokens and URLs in examples', () => {
  it.each(DOC_FILES)('puts no token in a URL or on a command line in %s', (file) => {
    const text = read(file);
    // `...` is the one warning about the old URL form.
    expect(text).not.toMatch(/[?&](api_token|api_key|apiKey|token|access_token)=[^.\s`]/);
    expect(text).not.toMatch(/https?:\/\/[^\s/@`"]+:[^\s/@`"]+@/);
    expect(text).not.toMatch(/--(mcp-)?token\b/);
    expect(text).not.toMatch(/(--header|-H)\s+["']?(authorization|x-api-key):/i);
    expect(text).not.toMatch(/AUTOMEM_MCP_TOKEN=\S/);
  });

  it.each(DOC_FILES)('puts no bridge URL in a REST field in %s', (file) => {
    expect(read(file)).not.toMatch(
      /(AUTOMEM_(API_URL|ENDPOINT)["']?\s*[:=]|--endpoint)\s*["']?https?:\S*\/mcp\b/
    );
  });

  it('says what uninstall removes from Copilot by itself and with --clean-all', () => {
    const copilot = chapter('## GitHub Copilot CLI and VS Code');
    expect(copilot).toMatch(/A local server is removed also if you renamed it/);
    expect(copilot).toMatch(/A bridge connection that you renamed stays[^\n]*by hand/);
    expect(copilot).toMatch(/`--clean-all` to also remove[^\n]*`memory`/);
  });

  it('says that uninstall codex --dir cleans both Codex homes', () => {
    const codex = chapter('## OpenAI Codex');
    expect(codex).toMatch(/set `CODEX_HOME`\nto that directory when uninstalling/);
    expect(codex).toMatch(
      /`uninstall codex --dir <folder>` cleans that folder as well as the usual/
    );
  });

  it('has a heading or an explicit anchor for every link within INSTALLATION.md', () => {
    const headings = [...INSTALLATION.matchAll(/^#{1,4} (.+)$/gm)].map(([, text]) =>
      text
        .toLowerCase()
        .replace(/[^\p{L}\p{N}_ -]/gu, '')
        .replaceAll(' ', '-')
    );
    const explicit = [...INSTALLATION.matchAll(/^<a id="([^"]+)"><\/a>$/gm)].map(([, id]) => id);
    const anchors = [...headings, ...explicit];
    const links = [
      ...INSTALLATION.matchAll(/\]\(#([^)]+)\)/g),
      ...read('README.md').matchAll(/\]\(INSTALLATION\.md#([^)]+)\)/g),
      ...['plugins/automem/README.md', 'plugins/automem-remote/README.md'].flatMap((file) => [
        ...read(file).matchAll(/\]\(\.\.\/\.\.\/INSTALLATION\.md#([^)]+)\)/g),
      ]),
    ].map(([, anchor]) => anchor);
    expect(links.filter((anchor) => !anchors.includes(anchor))).toEqual([]);
  });
});
