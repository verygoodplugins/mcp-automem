import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Connection } from '../../src/cli/connection.js';
import { applyCopilotSetup } from '../../src/cli/copilot.js';
import { HOST_SMOKE_SPECS } from '../helpers/host-specs.js';
import { hasHostCli, hostCliEnv } from '../helpers/host-smoke.js';

function runCopilot(home: string, args: string[]) {
  return spawnSync('copilot', args, {
    encoding: 'utf8',
    timeout: 15_000,
    // Not this repository, whose own MCP files Copilot would load as well.
    cwd: home,
    env: hostCliEnv(home, { COPILOT_HOME: home }),
  });
}

describe.runIf(hasHostCli('copilot'))('Copilot CLI real MCP configuration boundary', () => {
  const homes: string[] = [];

  afterEach(() => {
    for (const home of homes.splice(0)) {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('registers an AutoMem stdio server through Copilot CLI with all tools enabled', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-copilot-host-'));
    homes.push(home);
    const spec = HOST_SMOKE_SPECS.find((candidate) => candidate.host === 'copilot-cli')!;

    const added = runCopilot(home, [
      'mcp',
      'add',
      '--json',
      '--tools',
      '*',
      'automem',
      '--',
      'node',
      '--version',
    ]);
    expect(added.status, added.stderr).toBe(0);

    const inspected = runCopilot(home, ['mcp', 'get', 'automem', '--json']);
    expect(inspected.status, inspected.stderr).toBe(0);
    expect(JSON.stringify(JSON.parse(inspected.stdout))).toContain('automem');
    expect(JSON.stringify(JSON.parse(inspected.stdout))).toContain('node');
    expect(spec.expectedToolNames).toEqual([
      'automem-associate_memories',
      'automem-check_database_health',
      'automem-delete_memory',
      'automem-recall_memory',
      'automem-store_memory',
      'automem-update_memory',
    ]);
  });
  it.each<[string, Connection, Record<string, unknown>]>([
    [
      'local',
      { transport: 'stdio', apiUrl: 'https://api.example', apiKey: 'fake-rest-key' },
      { command: 'npx' },
    ],
    [
      'OAuth',
      { transport: 'remote', auth: 'oauth', mcpUrl: 'https://b.example/mcp' },
      { type: 'http', url: 'https://b.example/mcp' },
    ],
    [
      'header',
      {
        transport: 'remote',
        auth: 'header',
        mcpUrl: 'https://b.example/mcp',
        token: 'fake-bridge-token',
      },
      { type: 'http', headers: { 'X-API-Key': 'fake-bridge-token' } },
    ],
  ])('reads the %s entry that setup writes', async (_mode, connection, expected) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-copilot-host-'));
    homes.push(home);
    await applyCopilotSetup({ targetDir: home, connection, quiet: true });
    const inspected = runCopilot(home, ['mcp', 'get', 'automem', '--json']);
    expect(inspected.status, inspected.stderr).toBe(0);
    expect(JSON.parse(inspected.stdout).automem).toMatchObject({ ...expected, tools: ['*'] });
    // Newer versions, such as 1.0.129, leave the type of a local server out of the JSON.
    const shown = runCopilot(home, ['mcp', 'get', 'automem']);
    expect(shown.stdout, shown.stderr).toContain(
      `Type: ${connection.transport === 'remote' ? 'http' : 'local'}`
    );
  });
});
