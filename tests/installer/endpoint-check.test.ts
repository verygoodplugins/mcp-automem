import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { StdioMcpClient, startFakeAutoMemApi } from '../helpers/host-smoke.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = ['--import', import.meta.resolve('tsx'), path.join(REPO_ROOT, 'src/index.ts')];

type Reply = { status: number; body: unknown };

describe('install --yes against servers that need setup, and a host that fills in nothing', () => {
  let root: string;
  let server: http.Server | undefined;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-endpoint-check-'));
  });
  afterEach(async () => {
    if (server) await new Promise((resolve) => server!.close(resolve));
    server = undefined;
    fs.rmSync(root, { recursive: true, force: true });
  });

  async function install(reply: (pathname: string) => Reply, args: string[] = []) {
    server = http.createServer((req, res) => {
      const { status, body } = reply(new URL(req.url ?? '/', 'http://x').pathname);
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    return runInstaller([
      '--yes',
      '--target',
      'existing',
      '--endpoint',
      `http://127.0.0.1:${port}`,
      ...args,
    ]);
  }

  function runInstaller(args: string[], env: NodeJS.ProcessEnv = {}) {
    return new Promise<{ code: number; output: string }>((resolve) => {
      execFile(
        process.execPath,
        [...CLI, 'install', '--no-agent-install', '--no-welcome', ...args],
        {
          cwd: root,
          env: { PATH: process.env.PATH, HOME: root, NO_COLOR: '1', TERM: 'dumb', ...env },
        },
        (error, stdout, stderr) =>
          resolve({ code: error ? Number(error.code) : 0, output: stdout + stderr })
      );
    });
  }

  const healthy = { status: 200, body: { status: 'healthy', falkordb: 'ok', qdrant: 'ok' } };
  const wroteEnv = () => fs.existsSync(path.join(root, '.env'));

  it('fails without writing anything when the server needs a key', async () => {
    const { code, output } = await install((pathname) =>
      pathname === '/health' ? healthy : { status: 401, body: { message: 'Unauthorized' } }
    );
    expect(code).not.toBe(0);
    expect(output).toContain('Your AutoMem server needs an API key.');
    expect(output).toContain('--api-key YOUR_KEY_HERE');
    expect(wroteEnv()).toBe(false);
  }, 30_000);

  it('fails and names the server setting when no token is configured', async () => {
    const { code, output } = await install(() => ({
      status: 503,
      body: { status: 'error', code: 503, message: 'API token not configured' },
    }));
    expect(code).not.toBe(0);
    expect(output).toContain('Your AutoMem server has no API token configured.');
    expect(output).toContain('AUTOMEM_API_TOKEN');
    expect(wroteEnv()).toBe(false);
  }, 30_000);

  it('fails on a current MCP bridge without sending it the key', async () => {
    const seen: string[] = [];
    const { code, output } = await install(
      (pathname) => {
        seen.push(pathname);
        return pathname === '/health'
          ? { status: 200, body: { status: 'ok' } }
          : { status: 401, body: { error: 'Missing API token (use Authorization: Bearer)' } };
      },
      ['--api-key', 'fake-bridge-key']
    );
    expect(code).not.toBe(0);
    expect(output).toContain('That URL is the MCP bridge, not the AutoMem API.');
    expect(output).toContain('remote MCP connection');
    expect(output).not.toContain('fake-bridge-key');
    expect(seen).not.toContain('/recall');
    expect(wroteEnv()).toBe(false);
  }, 30_000);

  const SECRET = 'fake-url-secret';
  const existing = ['--target', 'existing'];
  it.each<[string, string, string[], 'flag' | 'environment' | '.env']>([
    ['a query', `http://127.0.0.1:9/?api_key=${SECRET}`, ['--yes'], 'flag'],
    ['credentials', `http://user:${SECRET}@127.0.0.1:9`, ['--yes'], 'flag'],
    ['a fragment', `http://127.0.0.1:9/#${SECRET}`, ['--yes'], 'flag'],
    ['a query on a bridge URL', `http://127.0.0.1:9/mcp?api_key=${SECRET}`, ['--yes'], 'flag'],
    ['a query, in a dry run', `http://127.0.0.1:9/?api_key=${SECRET}`, ['--dry-run'], 'flag'],
    ['a query, in a preview', `http://127.0.0.1:9/?api_key=${SECRET}`, [], 'flag'],
    ['a query', `http://127.0.0.1:9/?api_key=${SECRET}`, ['--yes'], 'environment'],
    ['credentials', `http://user:${SECRET}@127.0.0.1:9`, ['--yes'], '.env'],
  ])(
    'refuses an endpoint with %s before it is shown: %s %j from the %s',
    async (_label, url, flags, source) => {
      const envFile = path.join(root, '.env');
      const dotenv = `AUTOMEM_API_URL="${url}"\n`;
      if (source === '.env') fs.writeFileSync(envFile, dotenv);
      const { code, output } = await runInstaller(
        [...existing, ...flags, ...(source === 'flag' ? ['--endpoint', url] : [])],
        source === 'environment' ? { AUTOMEM_API_URL: url } : {}
      );
      expect(code).toBe(1);
      expect(output).toContain('must not contain credentials, a query or a fragment');
      expect(output).not.toContain(SECRET);
      expect(output).not.toContain('127.0.0.1:9');
      expect(output).not.toContain('Verify AutoMem endpoint');
      if (source === '.env') expect(fs.readFileSync(envFile, 'utf8')).toBe(dotenv);
      else expect(wroteEnv()).toBe(false);
    },
    30_000
  );

  it('does not let an inherited URL it will not use stop a local install', async () => {
    const { code, output } = await runInstaller(['--target', 'local', '--dry-run'], {
      AUTOMEM_API_URL: `http://127.0.0.1:9/?api_key=${SECRET}`,
    });
    expect(code).toBe(0);
    expect(output).toContain('Prepare local AutoMem server');
    expect(output).not.toContain(SECRET);
  }, 30_000);

  it('does not print credentials from an older .env that it replaces', async () => {
    fs.writeFileSync(
      path.join(root, '.env'),
      `AUTOMEM_API_URL=http://user:${SECRET}@old.example\nAUTOMEM_API_KEY=fake-old-key\n`
    );
    const { code, output } = await install((pathname) =>
      pathname === '/health' ? healthy : { status: 200, body: { results: [], count: 0 } }
    );
    expect(code).toBe(0);
    expect(output).toContain('issued for http://old.example');
    expect(output).not.toContain(SECRET);
  }, 30_000);

  it('refuses a key with a line break without printing it', async () => {
    const seen: string[] = [];
    const { code, output } = await install(
      (pathname) => {
        seen.push(pathname);
        return healthy;
      },
      ['--api-key', 'fake-first\nfake-second']
    );
    expect(code).toBe(1);
    expect(output).toContain('AUTOMEM_API_KEY contains a line break');
    expect(output).not.toMatch(/fake-first|fake-second/);
    expect(seen).toEqual([]);
    expect(wroteEnv()).toBe(false);
  }, 30_000);

  it('still accepts a keyless AutoMem 0.16.3 or older', async () => {
    const { code } = await install((pathname) =>
      pathname === '/health' ? healthy : { status: 200, body: { results: [], count: 0 } }
    );
    expect(code).toBe(0);
    expect(wroteEnv()).toBe(true);
  }, 30_000);

  it('starts with literal template settings and explains them in the health tool', async () => {
    const client = new StdioMcpClient(
      process.execPath,
      CLI,
      {
        PATH: process.env.PATH,
        HOME: root,
        AUTOMEM_API_URL: '${AUTOMEM_API_URL}',
        AUTOMEM_API_KEY: '${AUTOMEM_API_KEY:-}',
      },
      root
    );
    try {
      await client.initialize();
      const health = (await client.request('tools/call', {
        name: 'check_database_health',
        arguments: {},
      })) as { content: Array<{ text: string }> };
      // An error when nothing listens on the default port, else a warning.
      expect(health.content[0].text).toContain('literal placeholder text');
      expect(health.content[0].text).not.toContain('${');
      // Refused before any request, so another AutoMem on that port is never read.
      const recall = (await client.request('tools/call', {
        name: 'recall_memory',
        arguments: { query: 'x' },
      })) as { content: Array<{ text: string }>; isError?: boolean };
      expect(recall.isError).toBe(true);
      expect(recall.content[0].text).toContain('Nothing was sent');
      expect(client.invalidStdoutLines).toEqual([]);
    } finally {
      await client.close();
    }
  }, 30_000);

  it.each([
    ['uses the project .env in place of literal template settings', '${AUTOMEM_API_URL}', 'fake'],
    ['does not send a .env key to a different server', undefined, undefined],
  ])(
    '%s',
    async (_label, urlFromHost, expectedKey) => {
      const api = await startFakeAutoMemApi();
      const envUrl = urlFromHost ? api.url : 'https://other.example';
      fs.writeFileSync(
        path.join(root, '.env'),
        `AUTOMEM_API_URL=${envUrl}\nAUTOMEM_API_KEY=fake\n`
      );
      const client = new StdioMcpClient(
        process.execPath,
        CLI,
        {
          PATH: process.env.PATH,
          HOME: root,
          AUTOMEM_API_URL: urlFromHost ?? api.url,
          AUTOMEM_API_KEY: '${AUTOMEM_API_KEY:-}',
        },
        root
      );
      try {
        await client.initialize();
        await client.request('tools/call', { name: 'recall_memory', arguments: { query: 'x' } });
        const recall = api.requests.find((request) => request.path.startsWith('/recall'));
        expect(recall).toBeDefined();
        expect(recall?.authorization).toBe(expectedKey && `Bearer ${expectedKey}`);
      } finally {
        await client.close();
        await api.close();
      }
    },
    30_000
  );

  it.each([
    ['AUTOMEM_API_TOKEN', 'AUTOMEM_API_KEY'],
    ['AUTOMEM_API_KEY', 'AUTOMEM_API_TOKEN'],
  ])(
    'does not send a .env %s in place of a template %s to a server the .env does not name',
    async (fromDotenv, template) => {
      const api = await startFakeAutoMemApi();
      fs.writeFileSync(
        path.join(root, '.env'),
        `AUTOMEM_API_URL=https://project.example\n${fromDotenv}=fake-project-key\n`
      );
      const env = {
        PATH: process.env.PATH,
        HOME: root,
        AUTOMEM_API_URL: api.url,
        [template]: `\${${template}}`,
      };
      const client = new StdioMcpClient(process.execPath, CLI, env, root);
      try {
        await client.initialize();
        await client.request('tools/call', { name: 'recall_memory', arguments: { query: 'x' } });
        // The queue command reads the environment on its own.
        const queue = path.join(root, 'queue.jsonl');
        fs.writeFileSync(queue, `${JSON.stringify({ content: 'x' })}\n`);
        await new Promise<void>((resolve) => {
          execFile(process.execPath, [...CLI, 'queue', '--file', queue], { cwd: root, env }, () =>
            resolve()
          );
        });
        const calls = api.requests.filter((request) => request.path !== '/health');
        expect(calls.map((request) => request.path.split('?')[0])).toEqual(['/recall', '/memory']);
        expect(calls.map((request) => request.authorization)).toEqual([undefined, undefined]);
      } finally {
        await client.close();
        await api.close();
      }
    },
    30_000
  );

  it.each(['AUTOMEM_ENDPOINT', 'project .env'])(
    'does not send the host key to a URL taken from %s in place of a template',
    async (source) => {
      const api = await startFakeAutoMemApi();
      const fromDotenv = source === 'project .env';
      if (fromDotenv) fs.writeFileSync(path.join(root, '.env'), `AUTOMEM_API_URL=${api.url}\n`);
      const client = new StdioMcpClient(
        process.execPath,
        CLI,
        {
          PATH: process.env.PATH,
          HOME: root,
          AUTOMEM_API_URL: '${AUTOMEM_API_URL}',
          AUTOMEM_API_KEY: 'fake-host-key',
          ...(fromDotenv ? {} : { AUTOMEM_ENDPOINT: api.url }),
        },
        root
      );
      try {
        await client.initialize();
        await client.request('tools/call', { name: 'recall_memory', arguments: { query: 'x' } });
        expect(api.requests.some((request) => request.path.startsWith('/recall'))).toBe(true);
        expect(api.requests.map((request) => request.authorization)).not.toContain(
          'Bearer fake-host-key'
        );
        expect(client.stderr).toContain(source);
        expect(client.stderr).toContain('is not sent there');
        expect(client.stderr).not.toContain('fake-host-key');
      } finally {
        await client.close();
        await api.close();
      }
    },
    30_000
  );
});
