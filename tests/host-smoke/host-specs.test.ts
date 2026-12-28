import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CLIENT_REMOTE_CAPABILITY } from '../../src/cli/clients.js';
import { HOST_SMOKE_SPECS } from '../helpers/host-specs.js';
import { duplicateCounts } from '../helpers/host-smoke.js';

describe('host smoke specs', () => {
  it('defines reusable host specs for every supported host surface', () => {
    expect(HOST_SMOKE_SPECS.map((spec) => spec.host).sort()).toEqual([
      'chatgpt-web',
      'claude-ai',
      'claude-code',
      'codex',
      'copilot-cli',
      'cursor',
      'cursor-plugin',
      'grok',
      'grok-bot',
      'hermes',
      'openclaw',
      'vscode-copilot',
    ]);
  });

  it('uses unique expected tool names per host', () => {
    for (const spec of HOST_SMOKE_SPECS) {
      expect(duplicateCounts(spec.expectedToolNames)).toEqual({});
      expect(spec.expectedToolNames.length).toBeGreaterThan(0);
    }
  });

  it('modes match the capability table, and only installer hosts have a client', () => {
    for (const spec of HOST_SMOKE_SPECS) {
      expect(spec.client === null, spec.host).toBe(spec.kind !== 'installer');
      if (spec.client === null) continue;
      const capability = CLIENT_REMOTE_CAPABILITY[spec.client];
      expect(spec.modes, spec.host).toEqual([
        'local',
        ...(capability?.oauth ? ['remote-oauth'] : []),
        ...(capability?.header ? ['remote-header'] : []),
      ]);
    }
  });

  it('modes of a package match the manifest its host reads', () => {
    const packages = HOST_SMOKE_SPECS.filter((spec) => spec.kind === 'package');
    expect(packages.map((spec) => spec.host)).toEqual(['grok-bot']);
    for (const spec of packages) {
      const catalog = JSON.parse(fs.readFileSync('.cursor-plugin/marketplace.json', 'utf8')) as {
        plugins: Array<{ name: string }>;
      };
      const modes = new Set<string>();
      let enabledTools: string[] | undefined;
      for (const plugin of catalog.plugins) {
        const { mcpServers } = JSON.parse(
          fs.readFileSync(`plugins/${plugin.name}/.cursor-plugin/plugin.json`, 'utf8')
        );
        if (!mcpServers || Object.keys(mcpServers).length === 0) continue;
        expect(Object.keys(mcpServers), plugin.name).toEqual(['memory']);
        const { command, url, headers, enabledTools: tools } = mcpServers.memory;
        // One transport per entry: a host that sees `command` may ignore `url`.
        expect(Boolean(command && url), plugin.name).toBe(false);
        if (command) modes.add('local');
        if (url) modes.add('remote-oauth');
        if (url && headers?.['X-API-Key']) modes.add('remote-header');
        enabledTools = tools;
      }
      expect(spec.modes, spec.host).toEqual(
        (['local', 'remote-oauth', 'remote-header'] as const).filter((mode) => modes.has(mode))
      );
      expect(spec.expectedToolNames, spec.host).toEqual([...(enabledTools ?? [])].sort());
    }
  });
});
