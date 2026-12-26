import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { AGENT_CLIENTS, type AgentClient } from './clients.js';
import { refuseConnectionFlags } from './connection-input.js';
import {
  CLAUDE_CODE_REMOTE_PLUGIN_REF,
  claudeBridgeRemovalCommands,
  claudeProjectSteps,
  removeClaudeUserServer,
} from './claude-remote.js';
import {
  buildInstallPlan,
  detectInstallEnvironment,
  equivalentInstallCommand,
  manualFixHint,
} from './install.js';
import { localServerAdvice } from './kept-remote.js';
import { AUTOMEM_NPX_COMMAND } from './templates.js';

// A printed command ends its line, so that a user can paste all of it. Each one goes through
// a real shell here, with an `npx` that only repeats what it was given: `sh -n` accepts
// `--mcp-url <bridge URL> --clients grok`, which reads a file and writes another.

let root: string;
beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-printed-'));
  fs.mkdirSync(path.join(root, 'bin'));
  for (const name of ['npx', 'claude', 'git', 'docker']) {
    const file = path.join(root, 'bin', name);
    fs.writeFileSync(file, `#!/bin/sh\nprintf '%s\\n' "$@"\n`, { mode: 0o755 });
  }
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

/** The words that the last command in `text` hands to npx. */
function pasted(text: string): string[] {
  const [name, ...words] = pastedInto('npx', text);
  expect(`npx ${name}`).toBe(AUTOMEM_NPX_COMMAND);
  return words;
}

/** The words that the last `command` in `text` gets. */
function pastedInto(command: string, text: string): string[] {
  const start = text.lastIndexOf(`${command} `);
  expect(start, text).toBeGreaterThanOrEqual(0);
  const cwd = fs.mkdtempSync(path.join(root, 'cwd-'));
  const result = spawnSync('/bin/sh', ['-c', text.slice(start)], {
    cwd,
    env: { PATH: `${path.join(root, 'bin')}:/usr/bin:/bin` },
    encoding: 'utf8',
  });
  expect(result.stderr, text).toBe('');
  expect(result.status, text).toBe(0);
  expect(fs.readdirSync(cwd), text).toEqual([]);
  return result.stdout.trimEnd().split('\n');
}

const message = (run: () => void): string => {
  try {
    run();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('It did not refuse the flag.');
};

type Options = Parameters<typeof equivalentInstallCommand>[0];
it.each<[string, Partial<Options>, string[]]>([
  [
    'a bridge without an address',
    { transport: 'remote', auth: 'oauth' },
    ['--transport', 'remote', '--auth', 'oauth', '--mcp-url', 'YOUR_BRIDGE_URL'],
  ],
  [
    'a known bridge',
    { mcpUrl: 'https://bridge.example/mcp', mcpUrlFromFlag: true },
    ['--mcp-url', 'https://bridge.example/mcp'],
  ],
  [
    'a server with a key',
    { endpoint: 'https://api.example/a?b=1&c=2', apiKeyProvided: true },
    ['--endpoint', 'https://api.example/a?b=1&c=2', '--api-key', 'YOUR_KEY_HERE'],
  ],
  [
    'a folder with a space',
    { target: 'local', localDir: "/tmp/Bob's server" },
    ['--local-dir', "/tmp/Bob's server"],
  ],
  ['no tool', { clients: [] }, ['--no-agent-install']],
])('a re-run command can be pasted: %s', (_name, options, words) => {
  const command = equivalentInstallCommand({
    target: 'existing',
    clients: ['grok'],
    apiKeyProvided: false,
    ...options,
  });
  const target = ['install', '--target', options.target ?? 'existing'];
  const clients = options.clients ? [] : ['--clients', 'grok'];
  expect(pasted(command)).toEqual([...target, ...words, ...clients]);
});

it('the command for a tool that does not take a bridge flag can be pasted', () => {
  for (const host of AGENT_CLIENTS) {
    const words = pasted(message(() => refuseConnectionFlags(['--mcp-url', 'x'], host)));
    expect(words).toEqual(
      host === 'openclaw'
        ? ['openclaw', '--endpoint', 'YOUR_API_URL']
        : ['install', '--clients', host, '--mcp-url', 'YOUR_BRIDGE_URL']
    );
  }
});

it('the command for a local server in place of a bridge can be pasted', () => {
  const words = pasted(localServerAdvice('install --clients grok --transport stdio'));
  expect(words.slice(-2)).toEqual(['--endpoint', 'YOUR_API_URL']);
});

it('the command to finish a tool by hand names its mode and can be pasted', () => {
  const modes = { cursorMode: 'files', claudeCodeMode: 'settings', hermesMode: 'both' } as const;
  const endpoint = 'https://api.example/a?b=1&c=2';
  const hint = (client: AgentClient) => manualFixHint(client, { ...modes, endpoint });
  const words = (client: AgentClient) => pasted(hint(client));
  expect(words('grok')).toEqual(['install', '--clients', 'grok']);
  expect(words('codex')).toEqual(['install', '--clients', 'codex']);
  expect(words('cursor').slice(2)).toEqual(['cursor', '--cursor-mode', 'files']);
  expect(words('claude-code').slice(2)).toEqual(['claude-code', '--claude-code-mode', 'settings']);
  expect(words('hermes').slice(2)).toEqual(['hermes', '--hermes-mode', 'both']);
  // Not the guided installer, so nothing but the command says where the server is.
  const openclaw = ['openclaw', '--mode', 'plugin', '--scope', 'shared', '--endpoint', endpoint];
  expect(words('openclaw')).toEqual(openclaw);
  expect(hint('openclaw')).toContain('AUTOMEM_API_KEY');
});

it.each(['my memory', "Bob's; rm -rf $HOME `id` > out", 'mine'])(
  'a command that removes the Claude Code server %j can be pasted',
  (name) => {
    const homeDir = fs.mkdtempSync(path.join(root, 'home-'));
    const mcpUrl = 'https://b.example/mcp';
    const headers = path.join(homeDir, '.claude', 'automem', 'mcp-headers.json');
    fs.mkdirSync(path.dirname(headers), { recursive: true });
    fs.writeFileSync(headers, '{}');
    // An entry of the installer, by the file that it reads, under a name of the user.
    const own = { type: 'http', url: mcpUrl, headersHelper: `cat '${headers}'` };
    const mcpServers = { [name]: own };
    const projects = { [homeDir]: { mcpServers } };
    fs.writeFileSync(path.join(homeDir, '.claude.json'), JSON.stringify({ mcpServers, projects }));

    const fails = () => ({ code: 1, stdout: '', stderr: '' });
    const byHand = claudeBridgeRemovalCommands(homeDir);
    const project = claudeProjectSteps({
      homeDir,
      cwd: homeDir,
      use: CLAUDE_CODE_REMOTE_PLUGIN_REF,
      mcpUrl,
    });
    const failed = removeClaudeUserServer({ homeDir, runCommand: fails, dryRun: false }).stepsToDo;
    for (const [steps, scope] of [
      [byHand, 'user'],
      [project, 'local'],
      [failed, 'user'],
    ] as const) {
      expect(steps).toHaveLength(1);
      expect(pastedInto('claude mcp', `${steps[0]}`)).toEqual([
        'mcp',
        'remove',
        name,
        '--scope',
        scope,
      ]);
    }
  }
);

it('the command in the plan for a local server can be pasted', () => {
  const localDir = "/tmp/Bob's server";
  const plan = buildInstallPlan({
    options: {
      ...{ target: 'local', localDir, clients: [], noAgentInstall: true, dryRun: true, yes: true },
      ...{ hermesMode: 'mcp', claudeCodeMode: 'plugin', cursorMode: 'plugin' },
    },
    environment: detectInstallEnvironment({ homeDir: root, cwd: root, commandExists: () => true }),
  });
  const { command } = plan.actions.find(({ kind }) => kind === 'prepare-local')!;
  const words = pastedInto('git', command!);
  expect(words.slice(0, 4)).toEqual(['clone', expect.any(String), localDir, 'compose']);
});
