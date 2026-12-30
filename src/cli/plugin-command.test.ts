import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { detectInstallEnvironment } from './install.js';
import { applyOpenClawSetup } from './openclaw.js';
import { defaultPluginCommand, withHostCommandOptions } from './plugin-command.js';
import { welcomeTargets } from './welcome.js';

/** What the stand-in saw: its folder, what was in it, and the names of its variables. */
interface HostCall {
  args: string;
  cwd: string;
  files: string[];
  names: string[];
}

describe.skipIf(process.platform === 'win32')('how the installer starts the CLI of a host', () => {
  let root: string;
  let calls: string;

  /** A stand-in for `command`, first on PATH. */
  function standIn(command: string, exitCode = 0): void {
    fs.writeFileSync(
      path.join(root, 'bin', command),
      [
        '#!/bin/sh',
        `{ echo "args $*"; echo "cwd $(pwd -P)"; ls -A | sed 's/^/file /'; env | sed -n 's/^\\([A-Za-z_][A-Za-z_0-9]*\\)=.*/name \\1/p'; echo end; } >> '${calls}'`,
        `exit ${exitCode}`,
      ].join('\n'),
      { mode: 0o755 }
    );
  }

  function hostCalls(): HostCall[] {
    if (!fs.existsSync(calls)) return [];
    const blocks = fs.readFileSync(calls, 'utf8').split('end\n').slice(0, -1);
    return blocks.map((block) => {
      const all = (kind: string) =>
        block
          .split('\n')
          .filter((line) => line.startsWith(`${kind} `))
          .map((line) => line.slice(kind.length + 1));
      return { args: all('args')[0], cwd: all('cwd')[0], files: all('file'), names: all('name') };
    });
  }

  const leftFolders = () =>
    fs.readdirSync(path.join(root, 'tmp')).filter((name) => name.startsWith('automem-'));

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'automem-host-command-')));
    calls = path.join(root, 'calls');
    for (const folder of ['bin', 'tmp', 'home']) fs.mkdirSync(path.join(root, folder));
    vi.stubEnv('PATH', `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH}`);
    vi.stubEnv('TMPDIR', path.join(root, 'tmp'));
    vi.stubEnv('HOME', path.join(root, 'home'));
    vi.stubEnv('AUTOMEM_API_KEY', 'fake-rest-key');
    vi.stubEnv('OTHER_SECRET', 'fake-other-secret');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  });

  function expectIsolated(call: HostCall): void {
    expect(path.dirname(call.cwd)).toBe(path.join(root, 'tmp'));
    expect(call.files).toEqual([]);
    expect(call.names).toContain('HOME');
    expect(call.names).not.toContain('AUTOMEM_API_KEY');
    expect(call.names).not.toContain('OTHER_SECRET');
  }

  it('leaves no folder behind once a command has ended, also a failed one', () => {
    standIn('fake-host', 3);
    expect(defaultPluginCommand('fake-host', ['plugin', 'list']).code).toBe(3);
    expectIsolated(hostCalls()[0]);
    expect(leftFolders()).toEqual([]);
    defaultPluginCommand('no-such-host-command', []);
    expect(leftFolders()).toEqual([]);
  });

  it('installs the OpenClaw plugin without the project and its keys', async () => {
    standIn('openclaw');
    // So that the setup does not ask the server whether the user is new.
    fs.mkdirSync(path.join(root, 'home', '.openclaw'));
    fs.writeFileSync(
      path.join(root, 'home', '.openclaw', 'openclaw.json'),
      '{"agents":{"defaults":{"skipBootstrap":false}}}'
    );
    const project = path.join(root, 'project');
    fs.mkdirSync(path.join(project, 'dir', 'plugin'), { recursive: true });
    vi.stubEnv('OPENCLAW_STATE_DIR', '~/state');
    vi.stubEnv('OPENCLAW_CONFIG_PATH', 'openclaw.json');
    vi.stubEnv('OPENCLAW_GATEWAY_TOKEN', 'fake-gateway-token');
    // OpenClaw starts npm for a package.
    vi.stubEnv('npm_config_registry', 'https://registry.example');
    vi.spyOn(process, 'cwd').mockReturnValue(project);
    const install = (pluginSource?: string) =>
      applyOpenClawSetup({ mode: 'plugin', scope: 'shared', quiet: true, pluginSource });
    try {
      for (const source of ['dir/plugin', './dir/plugin', 'file:dir/plugin', '@fake/plugin']) {
        await install(source);
      }
    } finally {
      vi.mocked(process.cwd).mockRestore();
    }
    const all = hostCalls();
    const local = path.join(project, 'dir', 'plugin');
    expect(all.map((call) => call.args)).toEqual(
      // Before it, whether OpenClaw knows the flag that approves a plugin. After it, whether
      // OpenClaw blocks the recall hook.
      [local, local, local, '@fake/plugin'].flatMap((source) => [
        'plugins install --help',
        `plugins install ${source} --force`,
        'plugins inspect automem --runtime --json',
      ])
    );
    for (const call of all) {
      expectIsolated(call);
      expect(call.names).toEqual(
        expect.arrayContaining([
          ...['OPENCLAW_STATE_DIR', 'OPENCLAW_CONFIG_PATH', 'npm_config_registry'],
        ])
      );
      expect(call.names).not.toContain('OPENCLAW_GATEWAY_TOKEN');
    }
    expect(leftFolders()).toEqual([]);
  });

  it('passes on where a host keeps its files, with a relative folder made absolute', () => {
    vi.stubEnv('OPENCLAW_STATE_DIR', '~/state');
    vi.stubEnv('OPENCLAW_HOME', 'relative');
    withHostCommandOptions(({ env }) =>
      expect(env).toMatchObject({
        OPENCLAW_STATE_DIR: '~/state',
        OPENCLAW_HOME: path.resolve('relative'),
      })
    );
  });

  it('looks for Claude Code in the same way', () => {
    standIn('claude');
    expect(detectInstallEnvironment().prerequisites.claude).toBe(true);
    const all = hostCalls();
    expect(all.map((call) => call.args)).toEqual(['--version']);
    all.forEach(expectIsolated);
    standIn('claude', 1);
    expect(detectInstallEnvironment().prerequisites.claude).toBe(false);
    expect(leftFolders()).toEqual([]);
  });

  it('looks for the terminal hosts of the welcome conversation in the same way', () => {
    vi.stubEnv('GROK_HOME', path.join(root, 'grok'));
    const clients = ['codex', 'claude-code', 'grok', 'openclaw'] as const;
    for (const command of ['codex', 'claude', 'grok', 'openclaw']) {
      standIn(command, command === 'codex' ? 1 : 0);
    }
    const targets = welcomeTargets({ clients: [...clients], platform: 'linux' });
    expect(targets.map((target) => target.method)).toEqual([
      'copy',
      'terminal',
      'terminal',
      'terminal',
    ]);
    const all = hostCalls();
    expect(all.map((call) => call.args)).toEqual(clients.map(() => '--version'));
    all.forEach(expectIsolated);
    expect(all[2].names).toContain('GROK_HOME');
    expect(leftFolders()).toEqual([]);
  });

  it('says when OpenClaw is not installed', async () => {
    vi.stubEnv('PATH', path.join(root, 'bin'));
    await expect(
      applyOpenClawSetup({ mode: 'plugin', scope: 'shared', quiet: true })
    ).rejects.toThrow('OpenClaw CLI not found on PATH');
    expect(leftFolders()).toEqual([]);
  });
});
