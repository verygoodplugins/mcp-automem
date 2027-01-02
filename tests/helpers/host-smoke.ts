import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';

export interface FakeAutoMemApi {
  url: string;
  requests: Array<{
    method: string;
    path: string;
    body: unknown;
    authorization?: string;
  }>;
  close: () => Promise<void>;
}

/** The id the fake API mints for the nth stored memory: UUID-shaped, as the client requires. */
export function fakeMemoryId(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

export async function startFakeAutoMemApi(
  /** Added to the /health answer, such as `mcp_url`. */
  extraHealth: Record<string, unknown> = {}
): Promise<FakeAutoMemApi> {
  const requests: FakeAutoMemApi['requests'] = [];
  let memoryCounter = 0;

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    const method = req.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      await once(req, 'end');
    }

    const rawBody = Buffer.concat(chunks).toString('utf8');
    let body: unknown = undefined;
    if (rawBody.trim()) {
      body = JSON.parse(rawBody);
    }

    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    requests.push({
      method,
      path: `${url.pathname}${url.search}`,
      body,
      authorization: req.headers.authorization,
    });

    const sendJson = (status: number, payload: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    };

    if (method === 'GET' && url.pathname === '/health') {
      sendJson(200, {
        status: 'healthy',
        falkordb: 'ok',
        qdrant: 'ok',
        graph: { nodes: memoryCounter },
        ...extraHealth,
        timestamp: '2026-06-06T00:00:00.000Z',
      });
      return;
    }

    if (method === 'GET' && url.pathname === '/recall') {
      const tags = url.searchParams.getAll('tags');
      const query = url.searchParams.get('query') || '';
      const kind = tags.includes('preference')
        ? 'preference'
        : tags.includes('bugfix')
          ? 'debug'
          : query
            ? 'task-context'
            : 'generic';
      sendJson(200, {
        results: [
          {
            id: `mem-recalled-${kind}-${query || tags.join('-') || 'generic'}`,
            match_type: 'keyword',
            final_score: 0.99,
            score_components: {},
            memory: {
              content: `remembered host smoke detail (${kind})`,
              summary: `host smoke summary (${kind})`,
              tags,
              importance: 0.8,
              timestamp: '2026-06-06T00:00:00.000Z',
            },
          },
        ],
        count: 1,
      });
      return;
    }

    if (method === 'POST' && url.pathname === '/memory') {
      memoryCounter += 1;
      sendJson(200, {
        memory_id: fakeMemoryId(memoryCounter),
        message: 'Memory stored successfully',
      });
      return;
    }

    if (method === 'POST' && url.pathname === '/associate') {
      sendJson(200, { message: 'Association created successfully' });
      return;
    }

    if (method === 'PATCH' && url.pathname.startsWith('/memory/')) {
      sendJson(200, {
        memory_id: decodeURIComponent(url.pathname.slice('/memory/'.length)),
        message: 'Memory updated successfully',
      });
      return;
    }

    if (method === 'DELETE' && url.pathname.startsWith('/memory/')) {
      sendJson(200, {
        memory_id: decodeURIComponent(url.pathname.slice('/memory/'.length)),
        message: 'Memory deleted successfully',
      });
      return;
    }

    sendJson(404, { detail: `Unhandled fake AutoMem route: ${method} ${url.pathname}` });
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Fake AutoMem API did not bind a TCP port');
  }

  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

export interface McpInitializeResult {
  instructions?: string;
  [key: string]: unknown;
}

export class StdioMcpClient {
  private child: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();
  private stdoutBuffer = '';
  private stderrBuffer = '';
  private invalidStdout: string[] = [];

  constructor(command: string, args: string[], env: NodeJS.ProcessEnv, cwd: string) {
    this.child = spawn(command, args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk: string) => this.handleStdout(chunk));
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (chunk: string) => {
      this.stderrBuffer += chunk;
    });
    this.child.on('exit', (code, signal) => {
      const error = new Error(
        `MCP server exited before response (code=${code}, signal=${signal})\n${this.stderrBuffer}`
      );
      for (const pending of this.pending.values()) {
        pending.reject(error);
      }
      this.pending.clear();
    });
  }

  get stderr(): string {
    return this.stderrBuffer;
  }

  get invalidStdoutLines(): string[] {
    return this.invalidStdout;
  }

  private handleStdout(chunk: string): void {
    this.stdoutBuffer += chunk;
    let newline = this.stdoutBuffer.indexOf('\n');
    while (newline !== -1) {
      const line = this.stdoutBuffer.slice(0, newline).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
      if (line) {
        this.handleLine(line);
      }
      newline = this.stdoutBuffer.indexOf('\n');
    }
  }

  private handleLine(line: string): void {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      this.invalidStdout.push(line);
      return;
    }

    if (!message || typeof message !== 'object') return;
    const response = message as { id?: unknown; error?: unknown; result?: unknown };
    if (typeof response.id === 'number' && this.pending.has(response.id)) {
      const pending = this.pending.get(response.id)!;
      this.pending.delete(response.id);
      if (response.error) {
        pending.reject(new Error(JSON.stringify(response.error)));
      } else {
        pending.resolve(response.result);
      }
    }
  }

  request(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const id = this.nextId++;
    const payload = { jsonrpc: '2.0', id, method, params };
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for ${method}\n${this.stderrBuffer}`));
      }, 10_000);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timeout);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timeout);
          reject(error);
        },
      });
    });
  }

  notify(method: string, params: Record<string, unknown> = {}): void {
    const payload = { jsonrpc: '2.0', method, params };
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  async initialize(): Promise<McpInitializeResult> {
    const result = await this.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'automem-host-smoke', version: '0.0.0' },
    });
    this.notify('notifications/initialized');
    return result as McpInitializeResult;
  }

  async close(): Promise<void> {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    this.child.stdin.end();
    const exit = once(this.child, 'exit');
    setTimeout(() => {
      if (!this.child.killed) {
        this.child.kill('SIGTERM');
      }
    }, 1_000).unref();
    await exit;
  }
}

export function localMcpServerCommand(repoRoot: string): { command: string; args: string[] } {
  return {
    command: process.execPath,
    // As a full address: a host starts the server outside this checkout.
    args: ['--import', import.meta.resolve('tsx'), path.join(repoRoot, 'src/index.ts')],
  };
}

export interface HermesRuntime {
  /** The Python that carries the packages of the installed Hermes. */
  python: string;
  /** Python code to run before any Hermes import, so that they come from the installed checkout. */
  prelude: string;
}

/**
 * The Python of the installed Hermes, or null without a `hermes` on PATH.
 * A `hermes` that does not say what it runs on is an error, because a skip would hide it.
 *
 * The launcher names a Python without packages, and the code that starts Hermes in it. The packages
 * are in the environment that Hermes recorded for the home that owns the checkout. Do not look for
 * a `venv` folder in the checkout: an update from an older Hermes leaves an outdated one there.
 */
export function hermesRuntime(): HermesRuntime | null {
  if (spawnSync('which', ['hermes']).status !== 0) return null;

  const [launcherPython, , , bootstrap] = JSON.parse(
    outputInEmptyHome('hermes', ['--print-runtime-command'])
  ) as string[];
  // The code before this import only puts the checkout on the import path.
  const importPath = bootstrap.split('import hermes_bootstrap')[0];
  const query = `${importPath}
import json
from pathlib import Path
from pm import environments
root = Path(environments.__file__).resolve().parents[1]
owner = environments.owning_home_root(root)
venv = environments.committed_venv_under(root, owner) if owner else None
print(json.dumps([str(root), str(venv / "bin" / "python") if venv else None]))
`;
  const [root, venvPython] = JSON.parse(
    outputInEmptyHome(launcherPython, ['-I', '-B', '-c', query])
  ) as [string, string | null];
  return {
    python: venvPython ?? launcherPython,
    prelude: `import sys\nsys.path.insert(0, ${JSON.stringify(root)})\nimport hermes_bootstrap\n`,
  };
}

export function duplicateCounts(names: string[]): Record<string, number> {
  const counts = new Map<string, number>();
  for (const name of names) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return Object.fromEntries([...counts.entries()].filter(([, count]) => count > 1));
}

/** All that a host's own CLI needs. A test never hands it the developer's shell or home. */
export const hostCliEnv = (home: string, more: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH,
  HOME: home,
  TMPDIR: os.tmpdir(),
  ...more,
});

/** Run a program in an empty home that is also its folder. */
function runInEmptyHome(command: string, args: string[], timeout?: number) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-host-cli-'));
  try {
    const options = { cwd: home, env: hostCliEnv(home), encoding: 'utf8', timeout } as const;
    return spawnSync(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

function outputInEmptyHome(command: string, args: string[]): string {
  const { status, stdout, stderr, error } = runInEmptyHome(command, args, 30_000);
  if (status !== 0) {
    throw new Error(`${command} ${args[0]} failed: ${error?.message ?? stderr}`);
  }
  return stdout;
}

/** Whether a host's CLI is installed. */
export const hasHostCli = (command: string): boolean =>
  runInEmptyHome(command, ['--version'], 5_000).status === 0;
