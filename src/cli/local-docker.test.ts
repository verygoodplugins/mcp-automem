import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  apiContainerFailure,
  chooseLocalPorts,
  cleanLogLines,
  composeProjectName,
  describeBootPhase,
  discoverExistingLocalServer,
  discoverPreferredLocalServer,
  dockerRunning,
  dockerStatus,
  formatElapsed,
  inspectLocalVersion,
  isPortAvailable,
  launchDocker,
  orderLogLines,
  portEnv,
  probeApiContainer,
  readLocalPorts,
  readServerEnv,
  redactLogSnippet,
  serverSecrets,
  waitForDocker,
  type ApiContainerProbe,
  type CapturedCommand,
  type LocalPorts,
} from './local-docker.js';
import {
  buildInstallPlan,
  detectInstallEnvironment,
  equivalentInstallCommand,
  parseInstallArgs,
  prepareLocalServer,
  verifyAutoMemEndpoint,
} from './install.js';

const ports: LocalPorts = {
  FALKORDB_HOST_PORT: 6379,
  FALKORDB_BROWSER_HOST_PORT: 3000,
  QDRANT_HOST_PORT: 6333,
  QDRANT_GRPC_HOST_PORT: 6334,
  AUTOMEM_API_HOST_PORT: 8001,
};
const temporaryDirs: string[] = [];
function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-docker-test-'));
  temporaryDirs.push(dir);
  return dir;
}
afterEach(() =>
  temporaryDirs.splice(0).forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }))
);

describe('dockerStatus', () => {
  const probe =
    (ok: boolean, stderr = '', stdout = ''): CapturedCommand =>
    () => ({
      ok,
      stdout,
      stderr,
    });

  it('separates a running daemon, a stopped one, and one this user may not use', () => {
    expect(dockerStatus(probe(true))).toBe('running');
    expect(
      dockerStatus(
        probe(false, 'Cannot connect to the Docker daemon. Is the docker daemon running?')
      )
    ).toBe('unavailable');
    expect(
      dockerStatus(
        probe(
          false,
          'ERROR: permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock'
        )
      )
    ).toBe('permission-denied');
  });

  it('works with a runner that reports no stderr', () => {
    expect(dockerStatus(() => ({ ok: false, stdout: '' }))).toBe('unavailable');
  });
});

describe('local Docker preflight', () => {
  it('starts the installed application for each supported platform and polls the daemon', async () => {
    const run = vi.fn(() => ({ ok: true, stdout: '' }));
    expect(launchDocker('darwin', run)).toBe(true);
    expect(run).toHaveBeenCalledWith('open', ['-a', 'Docker'], 10_000);
    expect(launchDocker('win32', run)).toBe(true);
    expect(launchDocker('linux', run)).toBe(true);
    expect(dockerRunning(run)).toBe(true);
    const running = vi
      .fn()
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    const delay = vi.fn(async () => {});
    expect(await waitForDocker({ running, delay, attempts: 4 })).toBe(true);
    expect(delay).toHaveBeenCalledTimes(2);
    expect(await waitForDocker({ running: () => false, delay, attempts: 2 })).toBe(false);
  });

  it('detects a port held by another process on the real host', async () => {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as net.AddressInfo).port;
    try {
      expect(await isPortAvailable(port)).toBe(false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('prompts for each occupied port and rejects invalid, duplicate and occupied answers', async () => {
    const askPort = vi
      .fn()
      .mockResolvedValueOnce('invalid')
      .mockResolvedValueOnce('6379')
      .mockResolvedValueOnce('6334')
      .mockResolvedValueOnce('6335')
      .mockResolvedValueOnce('8002');
    const notices: string[] = [];
    const chosen = await chooseLocalPorts({
      initial: ports,
      interactive: true,
      available: async (port) => ![6333, 8001].includes(port),
      askPort,
      notice: (message) => notices.push(message),
    });
    expect(chosen).toEqual({ ...ports, QDRANT_HOST_PORT: 6335, AUTOMEM_API_HOST_PORT: 8002 });
    expect(notices.join('\n')).toMatch(/1 to 65535/);
    expect(notices.join('\n')).toMatch(/already assigned/);
    expect(askPort).toHaveBeenCalledTimes(5);
  });

  it('refuses to guess replacement ports in headless mode', async () => {
    await expect(
      chooseLocalPorts({
        initial: ports,
        interactive: false,
        available: async (port) => port !== 6333,
        askPort: vi.fn(),
        notice: vi.fn(),
      })
    ).rejects.toThrow(/QDRANT_HOST_PORT/);
  });

  it('reads persisted ports with environment taking precedence and rejects invalid values', () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, '.env'), 'AUTOMEM_API_HOST_PORT=8100\nQDRANT_HOST_PORT=6444\n');
    expect(readLocalPorts(dir, { AUTOMEM_API_HOST_PORT: '8200' })).toEqual({
      ...ports,
      AUTOMEM_API_HOST_PORT: 8200,
      QDRANT_HOST_PORT: 6444,
    });
    expect(() => readLocalPorts(dir, { QDRANT_HOST_PORT: '70000' })).toThrow(/QDRANT_HOST_PORT/);
  });

  it('reports an unreadable server .env instead of silently using default ports', () => {
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, '.env'));
    expect(() => readLocalPorts(dir, {})).toThrow(/EISDIR/);
  });

  it('passes every chosen port to Compose and persists the same API URL for agents', async () => {
    const dir = tempDir();
    const selected = { ...ports, QDRANT_HOST_PORT: 6444, AUTOMEM_API_HOST_PORT: 8100 };
    const commands: { command: string; args: string[]; options?: { env?: NodeJS.ProcessEnv } }[] =
      [];
    const result = await prepareLocalServer({
      localDir: path.join(dir, 'server'),
      dryRun: false,
      ports: selected,
      runCommand: (command, args, options) => commands.push({ command, args, options }),
      capture: () => ({ ok: false, stdout: '' }),
    });
    expect(result.endpoint).toBe('http://127.0.0.1:8100');
    const envFile = fs.readFileSync(path.join(dir, 'server', '.env'), 'utf8');
    expect(envFile).toContain('QDRANT_HOST_PORT=6444');
    expect(envFile).toContain('AUTOMEM_API_HOST_PORT=8100');
    const compose = commands.find((entry) => entry.command === 'docker');
    expect(compose?.options?.env).toMatchObject(portEnv(selected));
    const options = {
      ...parseInstallArgs([], {}),
      target: 'local' as const,
      localDocker: { mode: 'new' as const, ports: selected },
    };
    const plan = buildInstallPlan({ options, environment: detectInstallEnvironment() });
    expect(plan.endpoint).toBe(result.endpoint);
    expect(equivalentInstallCommand({ ...options, apiKeyProvided: false })).toContain(
      'AUTOMEM_API_HOST_PORT=8100'
    );
  });

  it('recognizes an existing Compose API and extracts its effective credentials without printing them', async () => {
    const inspected = {
      Config: {
        Env: ['AUTOMEM_API_TOKEN=secret=value', 'ADMIN_API_TOKEN=admin'],
        Labels: {
          'com.docker.compose.service': 'flask-api',
          'com.docker.compose.project': 'automem',
          'com.docker.compose.project.working_dir': '/tmp/server',
          'com.docker.compose.project.config_files': '/tmp/server/docker-compose.yml',
        },
      },
      NetworkSettings: { Ports: { '8001/tcp': [{ HostIp: '0.0.0.0', HostPort: '8001' }] } },
      Mounts: [{ Type: 'bind', Source: '/tmp/server', Destination: '/app' }],
    };
    const run: CapturedCommand = (_cmd, args) => ({
      ok: true,
      stdout: args[0] === 'ps' ? 'abc\n' : JSON.stringify(inspected),
    });
    const fetchFn = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ status: 'healthy', falkordb: 'connected', qdrant: 'connected' }),
          { status: 200 }
        )
    ) as typeof fetch;
    expect(await discoverExistingLocalServer({ run, fetchFn })).toEqual({
      endpoint: 'http://127.0.0.1:8001',
      apiKey: 'secret=value',
      adminToken: 'admin',
      project: 'automem',
      localDir: '/tmp/server',
      configFile: '/tmp/server/docker-compose.yml',
      sourceMounted: true,
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const wrongBinding: CapturedCommand = (_cmd, args) => ({
      ok: true,
      stdout:
        args[0] === 'ps'
          ? 'abc\n'
          : JSON.stringify({
              ...inspected,
              NetworkSettings: {
                Ports: { '8001/tcp': [{ HostIp: '127.0.0.2', HostPort: '8001' }] },
              },
            }),
    });
    expect(await discoverExistingLocalServer({ run: wrongBinding, fetchFn })).toBeUndefined();
    // Do not probe an unrelated service when Docker's host binding does not match.
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('rediscovers a running API when its host port differs from its container port', async () => {
    const run: CapturedCommand = (_command, args) => {
      if (args[0] === 'ps') {
        // A mapped API exposes container port 8001 and publishes host port 8100.
        // Docker 29's publish filter matches the host port, not the container port.
        const found = args.includes('expose=8001') || args.includes('publish=8100');
        return { ok: true, stdout: found ? 'api-container\n' : '' };
      }
      return {
        ok: true,
        stdout: JSON.stringify({
          Config: {
            Env: ['AUTOMEM_API_TOKEN=test-key'],
            Labels: { 'com.docker.compose.service': 'flask-api' },
          },
          NetworkSettings: { Ports: { '8001/tcp': [{ HostIp: '127.0.0.1', HostPort: '8100' }] } },
        }),
      };
    };
    const fetchFn = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ status: 'healthy', falkordb: 'connected', qdrant: 'connected' })
        )
    ) as typeof fetch;
    expect(await discoverExistingLocalServer({ apiPort: 8100, run, fetchFn })).toMatchObject({
      endpoint: 'http://127.0.0.1:8100',
      apiKey: 'test-key',
    });
    expect(fetchFn).toHaveBeenCalledWith('http://127.0.0.1:8100/health', expect.anything());
  });

  it('checks the standard port first, then a previously configured custom port', async () => {
    const standard = { endpoint: 'http://127.0.0.1:8001' };
    const discover = vi.fn(async ({ apiPort }: { apiPort: number }) =>
      apiPort === 8001 ? standard : undefined
    );
    expect(await discoverPreferredLocalServer(8100, discover)).toEqual(standard);
    expect(discover).toHaveBeenCalledTimes(1);
    discover.mockClear();
    discover.mockImplementation(async ({ apiPort }) =>
      apiPort === 8100 ? { endpoint: 'http://127.0.0.1:8100' } : undefined
    );
    expect((await discoverPreferredLocalServer(8100, discover))?.endpoint).toBe(
      'http://127.0.0.1:8100'
    );
    expect(discover.mock.calls.map(([arg]) => arg.apiPort)).toEqual([8001, 8100]);
  });

  it('does not treat a healthy but authentication-protected server as connected without a key', async () => {
    const fetchFn = async (url: string) =>
      url.endsWith('/health')
        ? {
            ok: true,
            status: 200,
            json: async () => ({ status: 'healthy', falkordb: 'connected' }),
          }
        : { ok: false, status: 401 };
    await expect(
      verifyAutoMemEndpoint({ endpoint: 'http://localhost:8001', verifyRecall: true, fetchFn })
    ).resolves.toMatchObject({ ok: false, message: expect.stringContaining('401') });
  });

  it('does not mistake a generic health endpoint or the MCP bridge for AutoMem', async () => {
    const run: CapturedCommand = (_command, args) => ({
      ok: true,
      stdout:
        args[0] === 'ps'
          ? 'abc'
          : JSON.stringify({
              NetworkSettings: {
                Ports: { '8001/tcp': [{ HostIp: '127.0.0.1', HostPort: '8001' }] },
              },
            }),
    });
    for (const body of [{ status: 'ok' }, { status: 'healthy', transports: [], endpoints: {} }]) {
      const fetchFn = (async () =>
        new Response(JSON.stringify(body), { status: 200 })) as typeof fetch;
      expect(await discoverExistingLocalServer({ run, fetchFn })).toBeUndefined();
    }
  });

  it('reuses a healthy matching non-Compose container without guessing its credentials', async () => {
    const run: CapturedCommand = (_command, args) => ({
      ok: true,
      stdout:
        args[0] === 'ps'
          ? 'abc'
          : JSON.stringify({
              Config: { Env: ['AUTOMEM_API_TOKEN=do-not-use'] },
              NetworkSettings: {
                Ports: { '8001/tcp': [{ HostIp: '127.0.0.1', HostPort: '8100' }] },
              },
            }),
    });
    const fetchFn = (async () =>
      new Response(
        JSON.stringify({ status: 'healthy', falkordb: 'connected', qdrant: 'connected' })
      )) as typeof fetch;
    expect(await discoverExistingLocalServer({ apiPort: 8100, run, fetchFn })).toEqual({
      endpoint: 'http://127.0.0.1:8100',
    });
  });

  it('only offers an update for a clean, official checkout with a changed tracked branch', () => {
    const dir = tempDir();
    const configFile = path.join(dir, 'docker-compose.yml');
    fs.writeFileSync(configFile, 'services: {}\n');
    const server = {
      endpoint: 'http://127.0.0.1:8001',
      localDir: dir,
      configFile,
      project: 'automem',
      sourceMounted: true,
    };
    const head = 'a'.repeat(40),
      remote = 'b'.repeat(40);
    function runner(
      dirty = false,
      remoteSha = remote,
      url = 'https://github.com/verygoodplugins/automem.git'
    ): CapturedCommand {
      return (_command, args) => {
        const tail = args.slice(2).join(' ');
        if (tail === 'remote get-url origin') return { ok: true, stdout: url };
        if (tail === 'rev-parse HEAD') return { ok: true, stdout: head };
        if (tail === 'describe --tags --always') return { ok: true, stdout: 'v0.16.2' };
        if (tail === 'symbolic-ref --quiet --short HEAD') return { ok: true, stdout: 'develop' };
        if (tail === 'rev-parse --abbrev-ref --symbolic-full-name @{upstream}')
          return { ok: true, stdout: 'origin/develop' };
        if (tail.startsWith('ls-remote'))
          return { ok: true, stdout: `${remoteSha}\trefs/heads/develop` };
        if (tail.startsWith('merge-base')) return { ok: false, stdout: '' };
        if (tail === 'status --porcelain') return { ok: true, stdout: dirty ? ' M app.py' : '' };
        return { ok: false, stdout: '' };
      };
    }
    expect(inspectLocalVersion(server, runner())).toMatchObject({
      label: 'v0.16.2',
      status: 'different',
      canUpdate: true,
    });
    expect(inspectLocalVersion({ ...server, sourceMounted: false }, runner())).toMatchObject({
      status: 'unknown',
      canUpdate: false,
    });
    expect(inspectLocalVersion(server, runner(true))).toMatchObject({
      status: 'different',
      canUpdate: false,
    });
    expect(inspectLocalVersion(server, runner(false, head))).toMatchObject({
      status: 'current',
      canUpdate: false,
    });
    expect(
      inspectLocalVersion(server, runner(false, remote, 'https://example.com/other.git'))
    ).toMatchObject({ status: 'unknown', canUpdate: false });
  });
});

// Verbatim `docker logs --timestamps` entries from a real first boot (see the
// task brief). Python logging goes to stdout; warnings and progress to stderr.
const BOOT_STDOUT = [
  '2026-11-25T10:44:59.473820719Z 2026-11-25 10:44:59,473 | INFO | automem.api | Starting Flask API on port 8001',
  '2026-11-25T10:44:59.666000000Z 2026-11-25 10:44:59,666 | INFO | automem.embedding.fastembed | Auto-selected fastembed model for 1024 dimensions: BAAI/bge-large-en-v1.5',
  '2026-11-25T10:44:59.667090803Z 2026-11-25 10:44:59,667 | INFO | automem.embedding.fastembed | Downloading BAAI/bge-large-en-v1.5 embedding model (~1.2GB, first time only)',
  '2026-11-25T10:44:59.667092000Z Model will be cached to: /root/.config/automem/models',
  '2026-11-25T10:44:59.667093886Z This may take 1-2 minutes...',
  '',
].join('\n');
const BOOT_STDERR = [
  '2026-11-25T10:44:59.477777303Z /usr/local/lib/python3.11/site-packages/qdrant_client/qdrant_remote.py:130: UserWarning: Api key is used with an insecure connection.',
  '2026-11-25T10:44:59.477781261Z   warnings.warn("Api key is used with an insecure connection.")',
  '',
].join('\n');
const DOWNLOAD_TAIL = [
  '2026-11-25 10:44:59,473 | INFO | automem.api | Starting Flask API on port 8001',
  '/usr/local/lib/python3.11/site-packages/qdrant_client/qdrant_remote.py:130: UserWarning: Api key is used with an insecure connection.',
  '  warnings.warn("Api key is used with an insecure connection.")',
  '2026-11-25 10:44:59,666 | INFO | automem.embedding.fastembed | Auto-selected fastembed model for 1024 dimensions: BAAI/bge-large-en-v1.5',
  '2026-11-25 10:44:59,667 | INFO | automem.embedding.fastembed | Downloading BAAI/bge-large-en-v1.5 embedding model (~1.2GB, first time only)',
  'Model will be cached to: /root/.config/automem/models',
  'This may take 1-2 minutes...',
];

describe('local server boot probes', () => {
  it('derives the Compose project name the way Compose does', () => {
    expect(composeProjectName('/home/u/.automem/server', {}, {})).toBe('server');
    expect(composeProjectName('/tmp/My AutoMem.Server', {}, {})).toBe('myautomemserver');
    expect(composeProjectName('/tmp/_-Lead', {}, {})).toBe('lead');
    expect(
      composeProjectName(
        '/home/u/.automem/server',
        { COMPOSE_PROJECT_NAME: 'from-env' },
        { COMPOSE_PROJECT_NAME: 'from-file' }
      )
    ).toBe('from-env');
    expect(
      composeProjectName('/home/u/.automem/server', {}, { COMPOSE_PROJECT_NAME: 'from-file' })
    ).toBe('from-file');
  });

  it('names the project after the real directory, as Compose does with that cwd', () => {
    const root = tempDir();
    const real = path.join(root, 'My Server.v2');
    fs.mkdirSync(real);
    const previous = process.cwd();
    try {
      process.chdir(real);
      expect(composeProjectName('.', {}, {})).toBe('myserverv2');
    } finally {
      process.chdir(previous);
    }
    const target = path.join(root, 'downloading');
    fs.mkdirSync(target);
    const link = path.join(root, 'Link Dir.v2');
    fs.symlinkSync(target, link, 'dir');
    expect(composeProjectName(link, {}, {})).toBe('downloading');
  });

  it('reads the server .env and tolerates a missing one', () => {
    const dir = tempDir();
    expect(readServerEnv(path.join(dir, 'absent'))).toEqual({});
    fs.writeFileSync(
      path.join(dir, '.env'),
      'COMPOSE_PROJECT_NAME=custom\nAUTOMEM_API_HOST_PORT=8011\n'
    );
    expect(readServerEnv(dir)).toEqual({
      COMPOSE_PROJECT_NAME: 'custom',
      AUTOMEM_API_HOST_PORT: '8011',
    });
  });

  it('merges both docker log streams in time order and cleans each line', () => {
    expect(orderLogLines(BOOT_STDOUT, BOOT_STDERR)).toEqual(DOWNLOAD_TAIL);

    const progress =
      '2026-11-25T10:45:19.297097548Z \rFetching 5 files:   0%|          | 0/5 [00:00<?, ?it/s]\rFetching 5 files: 100%|██████████| 5/5 [00:19<00:00,  3.87s/it]\n';
    const stdout = [
      '2026-11-25T10:45:20.292249632Z 2026-11-25 10:45:20,291 | INFO | automem.embedding.fastembed | ✓ BAAI/bge-large-en-v1.5 ready (dimension=1024)',
      '2026-11-25T10:45:20.294400000Z 2026-11-25 10:45:20,294 | INFO | werkzeug | \u001b[33mPress CTRL+C to quit\u001b[0m',
      '2026-11-25T10:45:21.000000000Z AUTOMEM_API_TOKEN=abc',
      '2026-11-25T10:45:21.000000001Z Authorization: Bearer abc',
      '',
    ].join('\n');
    const lines = orderLogLines(stdout, progress);
    expect(lines).toEqual([
      'Fetching 5 files:   0%|          | 0/5 [00:00<?, ?it/s]',
      'Fetching 5 files: 100%|██████████| 5/5 [00:19<00:00,  3.87s/it]',
      '2026-11-25 10:45:20,291 | INFO | automem.embedding.fastembed | ✓ BAAI/bge-large-en-v1.5 ready (dimension=1024)',
      '2026-11-25 10:45:20,294 | INFO | werkzeug | Press CTRL+C to quit',
      'AUTOMEM_API_TOKEN=***',
      'Authorization: ***',
    ]);
    expect(lines.join('\n')).not.toContain('abc');
    expect(lines.join('\n')).not.toContain('\u001b');
  });

  it('probes the flask-api container with plain docker calls and never docker compose', () => {
    const calls: { command: string; args: string[]; timeoutMs?: number }[] = [];
    const stub =
      (responses: Partial<Record<string, ReturnType<CapturedCommand>>>): CapturedCommand =>
      (command, args, timeoutMs) => {
        calls.push({ command, args, timeoutMs });
        return responses[args[0]] ?? { ok: false, stdout: '' };
      };
    const logs = {
      ok: true,
      stdout: `${BOOT_STDOUT}2026-11-25T10:45:00.000000000Z AUTOMEM_API_TOKEN=supersecret\n`,
      stderr: BOOT_STDERR,
    };
    const probe = probeApiContainer(
      'server',
      stub({
        ps: { ok: true, stdout: '\n0123abcd\n' },
        inspect: { ok: true, stdout: 'running false 0 0\n' },
        logs,
      })
    );
    expect(probe).toEqual({
      status: 'running',
      restarting: false,
      exitCode: 0,
      restartCount: 0,
      logTail: [...DOWNLOAD_TAIL.slice(-7), 'AUTOMEM_API_TOKEN=***'],
    });
    expect(JSON.stringify(probe)).not.toContain('supersecret');
    expect(calls).toEqual([
      {
        command: 'docker',
        args: [
          'ps',
          '-a',
          '-q',
          '--filter',
          'label=com.docker.compose.project=server',
          '--filter',
          'label=com.docker.compose.service=flask-api',
          '--filter',
          'label=com.docker.compose.oneoff=False',
        ],
        timeoutMs: 3_000,
      },
      {
        command: 'docker',
        args: [
          'inspect',
          '--format',
          '{{.State.Status}} {{.State.Restarting}} {{.State.ExitCode}} {{.RestartCount}}',
          '0123abcd',
        ],
        timeoutMs: 3_000,
      },
      {
        command: 'docker',
        args: ['logs', '--timestamps', '--tail', '8', '0123abcd'],
        timeoutMs: 3_000,
      },
    ]);
    expect(calls.some((call) => call.args[0] === 'compose')).toBe(false);

    expect(probeApiContainer('server', stub({ ps: { ok: true, stdout: '\n' } }))).toBeUndefined();
    // Two matching containers is ambiguous: never report a failure from a guess.
    expect(
      probeApiContainer(
        'server',
        stub({
          ps: { ok: true, stdout: '0123abcd\n\n4567efgh\n' },
          inspect: { ok: true, stdout: 'exited false 0 0\n' },
        })
      )
    ).toBeUndefined();
    expect(
      probeApiContainer(
        'server',
        stub({
          ps: { ok: true, stdout: 'abc\n' },
          inspect: { ok: true, stdout: 'running maybe 0' },
        })
      )
    ).toBeUndefined();
    expect(
      probeApiContainer(
        'server',
        stub({
          ps: { ok: true, stdout: 'abc\n' },
          inspect: { ok: true, stdout: 'exited false 1 3\n' },
          logs: { ok: false, stdout: '', stderr: 'Error: no such container' },
        })
      )
    ).toEqual({ status: 'exited', restarting: false, exitCode: 1, restartCount: 3, logTail: [] });
    const throwing: CapturedCommand = () => {
      throw new Error('spawn docker ENOENT');
    };
    expect(probeApiContainer('server', throwing)).toBeUndefined();
  });

  it('recognises the embedding download phase without echoing log text', () => {
    expect(describeBootPhase(DOWNLOAD_TAIL)).toBe(
      'Downloading the embedding model (~1.2GB, first run only)'
    );
    expect(
      describeBootPhase([
        ...DOWNLOAD_TAIL,
        '2026-11-25 10:45:20,291 | INFO | automem.embedding.fastembed | ✓ BAAI/bge-large-en-v1.5 ready (dimension=1024)',
      ])
    ).toBeUndefined();
    expect(describeBootPhase(['qdrant 404 Not Found', 'something else'])).toBeUndefined();
    expect(describeBootPhase([])).toBeUndefined();
  });

  it('reports a crashed or crash-looping API container and nothing else', () => {
    const probe = (overrides: Partial<ApiContainerProbe>): ApiContainerProbe => ({
      status: 'running',
      restarting: false,
      exitCode: 0,
      restartCount: 0,
      logTail: [],
      ...overrides,
    });
    expect(apiContainerFailure(probe({ status: 'exited', exitCode: 1 }), 0)).toMatch(
      /exited with code 1/
    );
    expect(apiContainerFailure(probe({ status: 'dead' }), 0)).toBeTruthy();
    expect(apiContainerFailure(probe({ restartCount: 3 }), 1)).toMatch(/restart/);
    expect(apiContainerFailure(probe({ restartCount: 2 }), 1)).toBeUndefined();
    expect(
      apiContainerFailure(probe({ status: 'restarting', restarting: true, restartCount: 1 }), 0)
    ).toBeUndefined();
    expect(apiContainerFailure(probe({ status: 'created' }), 0)).toBeUndefined();
    expect(apiContainerFailure(undefined, 0)).toBeUndefined();
  });

  it('masks secrets by shape and keeps their names', () => {
    expect(redactLogSnippet('Bearer abc123')).toBe('Bearer ***');
    expect(redactLogSnippet('Authorization: Basic dXNlcjpwYXNz')).toBe('Authorization: ***');
    expect(redactLogSnippet('Authorization: Bearer abc123')).toBe('Authorization: ***');
    expect(redactLogSnippet('AUTOMEM_API_TOKEN=abc')).toBe('AUTOMEM_API_TOKEN=***');
    expect(redactLogSnippet('password=hunter2')).toBe('password=***');
    expect(redactLogSnippet('GET /recall?token=abc123 HTTP/1.1')).toBe(
      'GET /recall?token=*** HTTP/1.1'
    );
    expect(redactLogSnippet('/x?a=1&api_key=abc123&b=2')).toBe('/x?a=1&api_key=***&b=2');
    expect(redactLogSnippet('AUTOMEM_API_TOKEN: abc')).toBe('AUTOMEM_API_TOKEN: ***');
    expect(redactLogSnippet('X-API-Key: abc123')).toBe('X-API-Key: ***');
    expect(redactLogSnippet('{"api_key": "sk-live-123"}')).toBe('{"api_key": "***"}');
    expect(redactLogSnippet("{'api_key': 'sk-proj-xyz'}")).toBe("{'api_key': '***'}");
    expect(redactLogSnippet('OPENAI_API_KEY="sk-abc def"')).toBe('OPENAI_API_KEY="***"');
    expect(redactLogSnippet('db_passwd=letmein')).toBe('db_passwd=***');
    expect(redactLogSnippet('CLIENT_SECRET=s3cr3t')).toBe('CLIENT_SECRET=***');
    expect(redactLogSnippet('connecting to https://user:pa55@host/path')).toBe(
      'connecting to https://***@host/path'
    );
  });

  it('ends an unquoted value at whitespace, &, a backslash or |, so the next header survives', () => {
    // Backslashes are literal characters, as in a Python http.client debug dump.
    expect(redactLogSnippet(String.raw`X-API-Key: a1b2c3\r\nX-Other-Token: second`)).toBe(
      String.raw`X-API-Key: ***\r\nX-Other-Token: ***`
    );
    expect(
      redactLogSnippet(
        String.raw`send: b'POST / HTTP/1.1\r\nAuthorization: Bearer pa-xxx\r\nX-Api-Key: zzzzzz\r\n'`
      )
    ).toBe(String.raw`send: b'POST / HTTP/1.1\r\nAuthorization: ***\r\nX-Api-Key: ***\r\n'`);
    expect(redactLogSnippet('token=abc|password: hunter2')).toBe('token=***|password: ***');
    // Quotes, commas and semicolons no longer end an unquoted value.
    const secretStr = redactLogSnippet("{'token': SecretStr('abc123')}");
    expect(secretStr).not.toContain('abc123');
    expect(secretStr).toContain("'token': ");
    const listed = redactLogSnippet('password=abc,def;ghi');
    for (const part of ['abc', 'def', 'ghi']) expect(listed).not.toContain(part);
    expect(listed).toContain('password=');
  });

  it('masks escaped JSON and keeps its quoting', () => {
    expect(redactLogSnippet(String.raw`{\"api_key\": \"sk-live-ESCAPED\"}`)).toBe(
      String.raw`{\"api_key\": \"***\"}`
    );
    expect(redactLogSnippet(String.raw`"{\"password\": \"esc-pass\"}"`)).toBe(
      String.raw`"{\"password\": \"***\"}"`
    );
    expect(redactLogSnippet(String.raw`body='{\"OPENAI_API_KEY\":\"sk-proj-abc\"}'`)).toBe(
      String.raw`body='{\"OPENAI_API_KEY\":\"***\"}'`
    );
  });

  it('reads a quoted value past escaped quotes', () => {
    expect(redactLogSnippet(String.raw`"api_key": "ab\"cd"`)).toBe('"api_key": "***"');
    expect(redactLogSnippet(String.raw`'api_key': 'ab\'cd'`)).toBe("'api_key': '***'");
  });

  it('masks a JSON-encoded secret with a quote or backslash through its closing quote', () => {
    const quoted = 'before"after-secret';
    const twice = JSON.stringify(JSON.stringify({ password: quoted }));
    for (const masked of [redactLogSnippet(twice, [quoted]), redactLogSnippet(twice)]) {
      expect(masked).not.toContain('after-secret');
      expect(masked).not.toContain('before');
    }

    const backslashed = 'pa\\ss-tail';
    const twiceBackslashed = JSON.stringify(JSON.stringify({ password: backslashed }));
    for (const masked of [
      redactLogSnippet(twiceBackslashed, [backslashed]),
      redactLogSnippet(twiceBackslashed),
    ]) {
      expect(masked).not.toContain('ss-tail');
    }

    const once = 'ab"cd-tail';
    const onceEncoded = JSON.stringify({ api_key: once });
    for (const masked of [redactLogSnippet(onceEncoded, [once]), redactLogSnippet(onceEncoded)]) {
      expect(masked).not.toContain('cd-tail');
    }
  });

  it('stops an escaped-quoted value at its closing quote, before the next field', () => {
    const masked = redactLogSnippet(
      JSON.stringify(JSON.stringify({ password: 'x"y', user: 'alice' }))
    );
    expect(masked).toContain('alice');
    expect(masked).toContain('user');
  });

  it('masks Authorization after an underscore or an escape letter', () => {
    expect(redactLogSnippet('HTTP_AUTHORIZATION: Basic dXNlcjpwYXNz')).toBe(
      'HTTP_AUTHORIZATION: ***'
    );
    expect(redactLogSnippet(String.raw`\r\nAuthorization: Token abc`)).toBe(
      String.raw`\r\nAuthorization: ***`
    );
  });

  it('leaves ordinary log lines alone', () => {
    for (const line of [
      'Api key is used with an insecure connection.',
      "KeyError: 'model'",
      '2026-11-25 10:44:59,473 | INFO | automem.api | Starting Flask API on port 8001',
      'GET /recall?[REDACTED] HTTP/1.1" 200 -',
      'http://qdrant:6333/collections/memories',
      'OpenAI API key not provided (used for memory type classification)',
    ]) {
      expect(redactLogSnippet(line)).toBe(line);
    }
  });

  it('masks known secret values wherever they appear, without treating them as patterns', () => {
    expect(
      redactLogSnippet('loaded abcdef and abcdefgh, short abc', ['abc', 'abcdef', 'abcdefgh'])
    ).toBe('loaded *** and ***, short abc');
    // A secret full of regex syntax is matched literally.
    expect(redactLogSnippet('value a.*b(c)+ seen; aXXb not', ['a.*b(c)+'])).toBe(
      'value *** seen; aXXb not'
    );
  });

  it('masks in linear time', () => {
    const line = 'a='.repeat(100_000);
    const started = performance.now();
    redactLogSnippet(line);
    redactLogSnippet(`token${' '.repeat(200_000)}`);
    redactLogSnippet(`//${'a:'.repeat(100_000)}`);
    redactLogSnippet(`Authorization: ${'a'.repeat(200_000)}`);
    redactLogSnippet('\\'.repeat(200_000));
    redactLogSnippet('"a\\'.repeat(100_000));
    // The same inputs where a secret value starts.
    redactLogSnippet(`token=${'\\'.repeat(200_000)}`);
    redactLogSnippet(`token: ${'"a\\'.repeat(100_000)}`);
    redactLogSnippet(`Authorization: ${'"a\\'.repeat(100_000)}`);
    // An unterminated escaped-quoted value full of escaped backslashes.
    redactLogSnippet(`password: \\"${'\\\\a'.repeat(100_000)}`);
    redactLogSnippet(`password: \\"${'\\\\\\\\'.repeat(100_000)}`);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('removes OSC, 8-bit CSI, ESC with intermediates and C1 control characters', () => {
    expect(cleanLogLines('\u001b]0;title\u0007text')).toEqual(['text']);
    expect(cleanLogLines('\u001b(Btext')).toEqual(['text']);
    const cleaned = cleanLogLines('a\u009b31mb \u009d0;title\u009cc d\u007fe').join('\n');
    expect(cleaned).toBe('ab c de');
    expect(cleaned).not.toMatch(/[\u007f\u009b\u009d]/);
  });

  it('keeps only the last progress frame of each line in an excerpt, with its Compose prefix', () => {
    const progress = 'flask-api-1  | \rFetching 5 files:   0%|…\rFetching 5 files: 100%|…';
    expect(cleanLogLines(progress, [], { lastFrameOnly: true })).toEqual([
      'flask-api-1  | Fetching 5 files: 100%|…',
    ]);
    // A trailing carriage return, or a line without a prefix, keeps its last real frame.
    expect(
      cleanLogLines('flask-api-1  | ready\r\nplain 0%\rplain 100%\r', [], { lastFrameOnly: true })
    ).toEqual(['flask-api-1  | ready', 'plain 100%']);
    // Phase detection still reads every frame.
    expect(cleanLogLines(progress)).toEqual([
      'flask-api-1  |',
      'Fetching 5 files:   0%|…',
      'Fetching 5 files: 100%|…',
    ]);
  });

  it('cleans log excerpts: control bytes and progress redraws never reach the terminal', () => {
    const lines = cleanLogLines(
      [
        'flask-api-1  | \u001b[33mPress CTRL+C to quit\u001b[0m',
        'flask-api-1  | \rFetching 5 files:   0%\rFetching 5 files: 100%',
        'bell\u0007 and\tTab',
        '   ',
        'flask-api-1  | token=abc123 sekrit-value-1',
        '',
      ].join('\n'),
      ['sekrit-value-1']
    );
    expect(lines).toEqual([
      'flask-api-1  | Press CTRL+C to quit',
      'flask-api-1  |',
      'Fetching 5 files:   0%',
      'Fetching 5 files: 100%',
      'bell and\tTab',
      'flask-api-1  | token=*** ***',
    ]);
    // eslint-disable-next-line no-control-regex
    expect(lines.join('\n')).not.toMatch(/[\u0000-\u0008\u000b-\u001f]/);
  });

  it('collects the server .env secrets worth masking', () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, '.env'),
      [
        'AUTOMEM_API_TOKEN=token-value-123',
        'ADMIN_API_TOKEN=short',
        'OPENAI_API_KEY=sk-openai-456',
        'DB_PASSWORD=hunter22',
        'AUTOMEM_API_HOST_PORT=8001',
        'COMPOSE_PROJECT_NAME=automem-server',
      ].join('\n')
    );
    expect(serverSecrets(dir, {}).sort()).toEqual(
      ['hunter22', 'sk-openai-456', 'token-value-123'].sort()
    );
    expect(serverSecrets(path.join(dir, 'absent'), {})).toEqual([]);
  });

  it('also masks credentials Compose passes through from the installer environment', () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, '.env'), 'AUTOMEM_API_TOKEN=token-value-123\n');
    const env = {
      VOYAGE_API_KEY: 'pa-voyage-key-1',
      OPENAI_API_KEY: 'sk-12345',
      SHORT_TOKEN: 'seven77',
      AUTOMEM_API_TOKEN: 'token-value-123',
      HOME: '/Users/somebody-long',
    };
    expect(serverSecrets(dir, env).sort()).toEqual(
      ['pa-voyage-key-1', 'sk-12345', 'token-value-123'].sort()
    );
  });

  it('formats elapsed time as minutes and zero-padded seconds', () => {
    expect(formatElapsed(125_000)).toBe('2m 05s');
    expect(formatElapsed(5_000)).toBe('0m 05s');
    expect(formatElapsed(0)).toBe('0m 00s');
  });
});
