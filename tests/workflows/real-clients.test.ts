import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/** Runs the workflow's own test command. The real clients run only in GitHub Actions. */
const job = parse(readFileSync('.github/workflows/real-clients.yml', 'utf8')).jobs['real-client'];
const command: string = job.steps.find(
  (step: { name?: string }) => step.name === 'Require the real-client tests without skips'
).run;
const clients: Array<{ name: string; command: string; tests: string }> = job.strategy.matrix.client;
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

/** The command with a client that does not start, also where the real one is installed. */
function runWithoutClient(client: string, tests: string) {
  const bin = mkdtempSync(path.join(tmpdir(), 'automem-no-client-'));
  directories.push(bin);
  writeFileSync(path.join(bin, client), '#!/bin/sh\nexit 127\n', { mode: 0o755 });
  const { status, stdout, stderr } = spawnSync('bash', ['-e', '-c', command], {
    encoding: 'utf8',
    env: {
      ...process.env,
      NO_COLOR: '1',
      // Hermes is also looked for in the home folder.
      HOME: bin,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      TEST_FILES: tests,
    },
  });
  return { status, output: stdout + stderr };
}

describe('Real client workflow', () => {
  // Codex is the case where only some of the tests skip. The tests of a client may also refuse to
  // start, so this does not look for a number of skipped tests.
  it.each(clients)(
    'fails for $name when the client does not start',
    ({ command: client, tests }) => {
      const { status, output } = runWithoutClient(client, tests);
      expect(output).toContain('must execute tests without skips');
      expect(status, output).toBe(1);
    },
    60_000
  );

  it('fails when a listed test file is gone', () => {
    const { command: client, tests } = clients[0];
    const { status, output } = runWithoutClient(client, `${tests} tests/host-smoke/gone.test.ts`);
    expect(output).toContain('gone.test.ts');
    expect(status).not.toBe(0);
  });
});
