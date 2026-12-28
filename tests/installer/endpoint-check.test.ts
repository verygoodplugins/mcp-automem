import { execFile } from 'node:child_process';
import { randomInt } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isPortAvailable } from '../../src/cli/local-docker.js';
import { startFakeBridge, type FakeBridge } from '../helpers/fake-bridge.js';
import { StdioMcpClient, startFakeAutoMemApi } from '../helpers/host-smoke.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = ['--import', import.meta.resolve('tsx'), path.join(REPO_ROOT, 'src/index.ts')];

type Reply = { status: number; body: unknown; headers?: Record<string, string> };

describe('install --yes against servers that need setup, and a host that fills in nothing', () => {
  let root: string;
  let server: http.Server | undefined;
  let mcpBridge: FakeBridge | undefined;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-endpoint-check-'));
  });
  afterEach(async () => {
    if (server) await new Promise((resolve) => server!.close(resolve));
    server = undefined;
    await mcpBridge?.close();
    mcpBridge = undefined;
    fs.rmSync(root, { recursive: true, force: true });
  });

  async function install(reply: (pathname: string) => Reply, args: string[] = []) {
    server = http.createServer((req, res) => {
      const { status, body, headers } = reply(new URL(req.url ?? '/', 'http://x').pathname);
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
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
    const tools = args.includes('--clients') ? [] : ['--no-agent-install'];
    return new Promise<{ code: number; output: string }>((resolve) => {
      execFile(
        process.execPath,
        [...CLI, 'install', ...tools, '--no-welcome', ...args],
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

  // Fake docker and git; PATH leaves out every folder that could hold the real docker.
  // `withBridge` leaves the folder to the installer and connects a tool to that bridge.
  async function localInstall(
    reply: (pathname: string) => Reply,
    storedToken?: string,
    withBridge?: { mcpUrl: string; start?: () => Promise<unknown> }
  ) {
    const bin = path.join(root, 'bin');
    const started = path.join(root, 'compose-started');
    const localDir = path.join(root, ...(withBridge ? ['.automem', 'server'] : ['server']));
    const flags = withBridge
      ? ['--clients', 'grok', '--mcp-url', withBridge.mcpUrl]
      : ['--local-dir', localDir];
    fs.mkdirSync(bin);
    const script = (name: string, body: string) =>
      fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\nexit 0\n`, { mode: 0o755 });
    script('docker', `[ "$1" = compose ] && : > "${started}"`);
    script('git', '[ "$1" = clone ] && mkdir -p "$3/.git"');
    script('npm', '');
    if (storedToken) {
      fs.mkdirSync(path.join(localDir, '.git'), { recursive: true });
      fs.writeFileSync(path.join(localDir, '.env'), `AUTOMEM_API_TOKEN=${storedToken}\n`);
    }

    // Another process can take a port before the installer checks it, so choose
    // below the ranges that systems hand out, and try again if it still happens.
    for (let attempt = 1; ; attempt += 1) {
      const ports: number[] = [];
      while (ports.length < 5) {
        const port = randomInt(20_000, 32_000);
        if (!ports.includes(port) && (await isPortAvailable(port))) ports.push(port);
      }
      const api = http.createServer((req, res) => {
        const { status, body } = reply(new URL(req.url ?? '/', 'http://x').pathname);
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
      });
      // The API port has to be free until Compose starts the server.
      const poll = setInterval(async () => {
        if (!fs.existsSync(started)) return;
        clearInterval(poll);
        await withBridge?.start?.();
        server = api.listen(ports[4], '127.0.0.1');
      }, 50);
      try {
        const { code, output } = await runInstaller(['--yes', '--target', 'local', ...flags], {
          PATH: `${bin}${path.delimiter}/usr/bin${path.delimiter}/bin`,
          FALKORDB_HOST_PORT: String(ports[0]),
          FALKORDB_BROWSER_HOST_PORT: String(ports[1]),
          QDRANT_HOST_PORT: String(ports[2]),
          QDRANT_GRPC_HOST_PORT: String(ports[3]),
          AUTOMEM_API_HOST_PORT: String(ports[4]),
        });
        if (attempt < 3 && /port \d+ is unavailable/.test(output)) continue;
        const envFile = path.join(localDir, '.env');
        expect(fs.existsSync(envFile), `installer exit ${code}:\n${output}`).toBe(true);
        const token = /^AUTOMEM_API_TOKEN="?([^"\n]+)/m.exec(fs.readFileSync(envFile, 'utf8'))?.[1];
        expect(token).toBeTruthy();
        expect(output).not.toContain(token);
        return { code, output, dir: fs.realpathSync(localDir) };
      } finally {
        clearInterval(poll);
      }
    }
  }

  const noToken: Reply = {
    status: 503,
    body: { status: 'error', message: 'API token not configured' },
  };
  const bridge = (pathname: string): Reply =>
    pathname === '/health'
      ? { status: 200, body: { status: 'ok' } }
      : { status: 401, body: { error: 'Missing API token (use Authorization: Bearer)' } };

  it
    .skipIf(process.platform === 'win32')
    .each<[string, (pathname: string) => Reply, string | undefined, string, string]>([
      [
        'has no token',
        () => noToken,
        undefined,
        'Your AutoMem server has no API token configured.',
        'docker compose down && docker compose up -d --build',
      ],
      [
        'is the MCP bridge',
        bridge,
        undefined,
        'That URL is the MCP bridge, not the AutoMem API.',
        'docker compose down',
      ],
      [
        'has a stored token that cannot be sent',
        () => noToken,
        'fake-t\u20acken-value',
        'That AutoMem API key cannot be used.',
        'docker compose up -d flask-api',
      ],
    ])(
    'a local install gives local next steps when what answers %s',
    async (_label, reply, storedToken, headline, command) => {
      const { code, output, dir } = await localInstall(reply, storedToken);
      expect(code).toBe(1);
      expect(output).toContain(headline);
      expect(output).toContain('No project .env or agent files were changed.');
      expect(output).toContain(`cd ${dir} && ${command}`);
      expect(output).toContain('--target local');
      expect(output).not.toMatch(
        /did not answer|did not come online|still be starting|server is running|base URL|on the server, restart it/
      );
      expect(wroteEnv()).toBe(false);
    },
    60_000
  );

  it.skipIf(process.platform === 'win32')(
    'the final check of a local install gives the local next steps for a specific reason',
    async () => {
      let recalled = false;
      const { code, output, dir } = await localInstall((pathname) => {
        if (recalled) return noToken;
        if (pathname === '/health') return healthy;
        recalled = true;
        return { status: 200, body: { results: [], count: 0 } };
      });
      expect(code).toBe(1);
      expect(output).toContain('AutoMem is online');
      expect(output).toContain('Your AutoMem server has no API token configured.');
      expect(output).toContain('No project .env or agent files were changed.');
      expect(output).toContain(`cd ${dir} && docker compose down && docker compose up -d --build`);
      expect(output).not.toMatch(/still be starting|on the server, restart it/);
      expect(wroteEnv()).toBe(false);
    },
    60_000
  );

  // A fake docker that reports one running AutoMem container, answered by `reply`.
  async function runningLocalInstall(
    reply: (pathname: string) => Reply,
    token: string,
    flags: string[] = []
  ) {
    server = http.createServer((req, res) => {
      const { status, body } = reply(new URL(req.url ?? '/', 'http://x').pathname);
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    const bin = path.join(root, 'bin');
    const inspected = path.join(root, 'inspect.json');
    fs.mkdirSync(bin);
    fs.writeFileSync(
      inspected,
      JSON.stringify({
        Config: {
          Env: [`AUTOMEM_API_TOKEN=${token}`],
          Labels: {
            'com.docker.compose.service': 'flask-api',
            'com.docker.compose.project.working_dir': path.join(root, 'running'),
          },
        },
        NetworkSettings: {
          Ports: { '8001/tcp': [{ HostIp: '127.0.0.1', HostPort: String(port) }] },
        },
      })
    );
    fs.writeFileSync(
      path.join(bin, 'docker'),
      `#!/bin/sh\n[ "$1" = ps ] && echo abc\n[ "$1" = inspect ] && cat "${inspected}"\nexit 0\n`,
      { mode: 0o755 }
    );
    fs.writeFileSync(path.join(bin, 'npm'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    return runInstaller(['--yes', '--target', 'local', ...flags], {
      PATH: `${bin}${path.delimiter}/usr/bin${path.delimiter}/bin`,
      AUTOMEM_API_HOST_PORT: String(port),
    });
  }

  it.skipIf(process.platform === 'win32')(
    'names the token of a running local server, not AUTOMEM_API_KEY, when it cannot be sent',
    async () => {
      const { code, output } = await runningLocalInstall(() => healthy, 'fake-t\u20acken-value');
      expect(code).toBe(1);
      expect(output).toContain('Could not verify the running AutoMem server.');
      expect(output).toContain('The API token of the running server contains');
      expect(output).toContain('running/.env');
      expect(output).not.toMatch(/AUTOMEM_API_KEY|Check the server and API key|fake-t|cken-value/);
      expect(wroteEnv()).toBe(false);
    },
    30_000
  );

  it
    .skipIf(process.platform === 'win32')
    .each(['comes up with a new server', 'was there before', 'is beside a running server'])(
    'says where the token for the sign-in page is, for a bridge on this computer that %s',
    async (bridgeState) => {
      const works = (pathname: string): Reply =>
        pathname === '/health' ? healthy : { status: 200, body: { results: [], count: 0 } };
      mcpBridge = await startFakeBridge();
      const { mcpUrl } = mcpBridge;
      let run: { code: number; output: string };
      let folder = '~/.automem/server';
      if (bridgeState === 'is beside a running server') {
        folder = '~/running';
        const flags = ['--clients', 'grok', '--mcp-url', mcpUrl];
        run = await runningLocalInstall(works, 'fake-running-token', flags);
      } else if (bridgeState === 'was there before') {
        run = await localInstall(works, undefined, { mcpUrl });
      } else {
        await mcpBridge.close();
        mcpBridge = undefined;
        const start = async () =>
          (mcpBridge = await startFakeBridge({ port: Number(new URL(mcpUrl).port) }));
        run = await localInstall(works, undefined, { mcpUrl, start });
      }
      expect(run).toMatchObject({ code: 0 });
      const text = run.output.replace(/[│\s]+/g, ' ');
      expect(text).toContain('Your server: http://127.0.0.1:');
      expect(text).toContain(
        bridgeState === 'comes up with a new server'
          ? `API token. It is AUTOMEM_API_TOKEN in ${folder}/.env.`
          : `If this bridge belongs to your local server, it is AUTOMEM_API_TOKEN in ${folder}/.env. Otherwise`
      );
    },
    60_000
  );

  it.skipIf(process.platform === 'win32')(
    'the final check does not give Compose steps for a local server that was already running',
    async () => {
      let recalled = false;
      const { code, output } = await runningLocalInstall((pathname) => {
        if (recalled) return noToken;
        if (pathname === '/health') return healthy;
        recalled = true;
        return { status: 200, body: { results: [], count: 0 } };
      }, 'fake-running-token');
      expect(code).toBe(1);
      expect(output).toContain('Using the running AutoMem server');
      expect(output).toContain('Your AutoMem server has no API token configured.');
      expect(output).toContain('on the server, restart it');
      expect(output).not.toMatch(/docker compose|fake-running-token/);
      expect(wroteEnv()).toBe(false);
    },
    30_000
  );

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

  it('fails without writing anything when recall is sent to a sign-in page', async () => {
    const marker = 'zz-page-text';
    const login = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<html>${marker}</html>`);
    });
    await new Promise<void>((resolve) => login.listen(0, '127.0.0.1', resolve));
    const loginUrl = `http://127.0.0.1:${(login.address() as { port: number }).port}`;
    try {
      const { code, output } = await install((pathname) =>
        pathname === '/health'
          ? healthy
          : { status: 302, body: {}, headers: { Location: `${loginUrl}/start?state=${marker}` } }
      );
      expect(code).not.toBe(0);
      expect(output).toContain(`redirects to ${loginUrl}`);
      expect(output).toContain('may want a sign-in');
      expect(output).not.toContain(marker);
      expect(wroteEnv()).toBe(false);
    } finally {
      await new Promise((resolve) => login.close(resolve));
    }
    // The check retries for a while, as the server may still be starting.
  }, 60_000);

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

  // The settings of a host whose plugin form requires an API URL.
  const formClient = (settings: Record<string, string>, cwd = root) =>
    new StdioMcpClient(
      process.execPath,
      CLI,
      { PATH: process.env.PATH, HOME: root, AUTOMEM_REQUIRE_API_URL: '1', ...settings },
      cwd
    );
  type ToolResult = { content: Array<{ text: string }>; isError?: boolean };

  it.each([
    ['a key but no API URL', 'fake-form-key', undefined, '.'],
    ['nothing, and .env has only a key', '', 'AUTOMEM_API_KEY=fake-project-key\n', '.'],
    // Cursor's desktop app starts plugin servers in the home folder, not in the open project.
    [
      'nothing, and .env is not in the folder the server starts in',
      '',
      'AUTOMEM_API_URL=http://127.0.0.1:9\nAUTOMEM_API_KEY=fake-project-key\n',
      'elsewhere',
    ],
  ])(
    'sends nothing when the plugin form has %s',
    async (_label, formKey, dotenv, folder) => {
      if (dotenv) fs.writeFileSync(path.join(root, '.env'), dotenv);
      const cwd = path.join(root, folder);
      fs.mkdirSync(cwd, { recursive: true });
      // Any request would go to the built-in default, so that is refused before it is sent.
      const client = formClient({ AUTOMEM_API_URL: '', AUTOMEM_API_KEY: formKey }, cwd);
      try {
        await client.initialize();
        const recall = (await client.request('tools/call', {
          name: 'recall_memory',
          arguments: { query: 'x' },
        })) as ToolResult;
        expect(recall.isError).toBe(true);
        expect(recall.content[0].text).toContain('Nothing was sent');
        expect(recall.content[0].text).toContain('AutoMem (remote)');
        expect(recall.content[0].text + client.stderr).not.toMatch(/fake-(form|project)-key/);
      } finally {
        await client.close();
      }
    },
    30_000
  );

  it.each(['AUTOMEM_API_KEY', 'AUTOMEM_API_TOKEN'])(
    'sends the project .env %s with the project .env URL when the plugin form is blank',
    async (name) => {
      const api = await startFakeAutoMemApi();
      fs.writeFileSync(
        path.join(root, '.env'),
        `AUTOMEM_API_URL=${api.url}\n${name}=fake-project-key\n`
      );
      const client = formClient({ AUTOMEM_API_URL: '', AUTOMEM_API_KEY: '' });
      try {
        await client.initialize();
        const recall = (await client.request('tools/call', {
          name: 'recall_memory',
          arguments: { query: 'x' },
        })) as ToolResult;
        expect(recall.isError).toBeFalsy();
        const recalls = api.requests.filter((request) => request.path.startsWith('/recall'));
        expect(recalls.map((request) => request.authorization)).toEqual([
          'Bearer fake-project-key',
        ]);
      } finally {
        await client.close();
        await api.close();
      }
    },
    30_000
  );

  it.each([
    ['keeps a key saved in the form from an exported URL', 'fake-form-key', undefined],
    ['sends an exported key to an exported URL', 'fake-exported-key', 'Bearer fake-exported-key'],
  ])(
    '%s',
    async (_label, keyFromHost, expected) => {
      const sent: Array<string | undefined> = [];
      server = http.createServer((req, res) => {
        sent.push(req.headers.authorization);
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'Unauthorized' }));
      });
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
      const client = formClient({
        AUTOMEM_API_URL: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
        AUTOMEM_API_KEY: keyFromHost,
        AUTOMEM_FORM_API_URL: 'https://saved.example',
        AUTOMEM_FORM_API_KEY: 'fake-form-key',
      });
      try {
        await client.initialize();
        const recall = (await client.request('tools/call', {
          name: 'recall_memory',
          arguments: { query: 'x' },
        })) as ToolResult;
        expect(recall.isError).toBe(true);
        expect(sent.length).toBeGreaterThan(0);
        // The client also asks a server that refuses it who it is, without a key.
        expect([...new Set(sent)].filter(Boolean)).toEqual(expected ? [expected] : []);
        const said = recall.content[0].text;
        if (expected) expect(said).not.toContain('plugin form');
        else expect(said).toContain('The key saved in the plugin form was not sent');
        expect(said + client.stderr).not.toMatch(/fake-|saved\.example/);
      } finally {
        await client.close();
      }
    },
    30_000
  );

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
