// Exercises the real interactive local installer with a fake Docker/Git/Claude
// CLI, isolated HOME and a mock API. It never starts or changes real containers.
// Run after `npm run build`: node tests/e2e/local-guided-install.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawn as spawnChild, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { keyFingerprint } from './key-fingerprint.mjs';
import { childEnv } from './child-env.mjs';
import { createMock } from './mock-automem.mjs';

const dist = fileURLToPath(new URL('../../dist/index.js', import.meta.url));
const helper = fileURLToPath(
  new URL(
    `../../node_modules/node-pty/prebuilds/${process.platform}-${process.arch}/spawn-helper`,
    import.meta.url
  )
);
if (fs.existsSync(helper)) fs.chmodSync(helper, 0o755);
const { spawn } = await import('node-pty');
const strip = (s) =>
  s
    .replace(/\x1B](?:[^\x07\x1B]|\x1B(?!\\))*(?:\x07|\x1B\\)/g, '')
    .replace(/\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, '');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const TOKEN = 'isolated-test-token';
const FAKE_CLAUDE = fileURLToPath(new URL('./fake-claude.mjs', import.meta.url));

function fakeExecutables(home, existing) {
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const write = (name, source) =>
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${source}\n`, { mode: 0o755 });
  write(
    'docker',
    `
case "$1" in
  --version) exit 0 ;;
  info) test -f "$FAKE_DOCKER_READY" ; exit $? ;;
  ps)
    # The installer's container probe:
    # ps -a -q --filter label=…project=<name> --filter label=…service=flask-api --filter label=…oneoff=False
    if { [ "$FAKE_CRASH" = 1 ] || [ "$FAKE_BOOT" = 1 ]; } && [ "$2" = -a ]; then
      if [ "$5" = "label=com.docker.compose.project=$FAKE_PROBE_PROJECT" ] && [ "$9" = label=com.docker.compose.oneoff=False ]; then echo fake-probed-api; fi
      exit 0
    fi
    if { [ "$FAKE_EXISTING" = 1 ] || [ -f "$FAKE_REUSE_READY" ]; } && { [ "$3" = "expose=8001" ] || [ "$3" = "publish=$FAKE_API_PORT" ]; }; then echo fake-api; fi
    exit 0 ;;
  inspect)
    if [ "$3" = '{{.State.Status}} {{.State.Restarting}} {{.State.ExitCode}} {{.RestartCount}}' ]; then
      if [ "$FAKE_CRASH" = 1 ]; then echo 'exited false 1 0'; exit 0; fi
      if [ "$FAKE_BOOT" = 1 ]; then echo 'running false 0 0'; exit 0; fi
    fi
    cat "$FAKE_INSPECT"; exit 0 ;;
  logs)
    if [ "$FAKE_BOOT" = 1 ]; then
      # A first boot mid-download, as docker logs --timestamps prints it: Python
      # logging on stdout, warnings on stderr. Only the probe's exact argv answers.
      [ $# = 5 ] && [ "$2 $3 $4 $5" = '--timestamps --tail 8 fake-probed-api' ] || exit 1
      printf '%s\\n' \\
        '2026-11-25T10:44:59.473820719Z 2026-11-25 10:44:59,473 | INFO | automem.api | Starting Flask API on port 8001' \\
        '2026-11-25T10:44:59.666000000Z 2026-11-25 10:44:59,666 | INFO | automem.embedding.fastembed | Auto-selected fastembed model for 768 dimensions: BAAI/bge-base-en-v1.5' \\
        '2026-11-25T10:44:59.667090803Z 2026-11-25 10:44:59,667 | INFO | automem.embedding.fastembed | Downloading BAAI/bge-base-en-v1.5 embedding model (~210MB, first time only)' \\
        '2026-11-25T10:44:59.667092000Z Model will be cached to: /root/.config/automem/models' \\
        '2026-11-25T10:44:59.667093886Z This may take 1-2 minutes...'
      printf '%s\\n' \\
        '2026-11-25T10:44:59.477777303Z /usr/local/lib/python3.11/site-packages/qdrant_client/qdrant_remote.py:130: UserWarning: Api key is used with an insecure connection.' \\
        '2026-11-25T10:44:59.477781261Z   warnings.warn("Api key is used with an insecure connection.")' >&2
      exit 0
    fi
    [ "$FAKE_CRASH" = 1 ] || exit 1
    printf '%s\\n' '2026-11-25T10:44:59.473820719Z 2026-11-25 10:44:59,473 | INFO | automem.api | Starting Flask API on port 8001' '2026-11-25T10:44:59.500000000Z AUTOMEM_API_TOKEN=supersecret'
    printf '%s\\n' '2026-11-25T10:44:59.480000000Z Traceback (most recent call last):' '2026-11-25T10:44:59.490000000Z RuntimeError: boom' >&2
    exit 0 ;;
  compose)
    echo "docker $*" >> "$FAKE_LOG"
    if [ "$FAKE_CRASH" = 1 ] && [ "$2" = logs ]; then
      printf '%s\\n' 'flask-api-1  | Traceback (most recent call last):' 'flask-api-1  | AUTOMEM_API_TOKEN=supersecret' 'flask-api-1  | config {"api_key": "sk-live-jsonsecret"}' 'flask-api-1  | RuntimeError: boom'
      exit 0
    fi
    printf '%s %s %s %s %s\\n' "$FALKORDB_HOST_PORT" "$FALKORDB_BROWSER_HOST_PORT" "$QDRANT_HOST_PORT" "$QDRANT_GRPC_HOST_PORT" "$AUTOMEM_API_HOST_PORT" > "$FAKE_PORTS"
    printf '%s %s\\n' "$EMBEDDING_PROVIDER" "$VECTOR_SIZE" > "$FAKE_PORTS.embedding"
    if [ "$FAKE_RACE" = 1 ] && [ ! -f "$FAKE_COMPOSE_FAILED" ]; then
      touch "$FAKE_COMPOSE_FAILED"
      if [ "$FAKE_RACE_API" = 1 ]; then conflict="$AUTOMEM_API_HOST_PORT"; else conflict="$QDRANT_HOST_PORT"; fi
      echo "Error response from daemon: Bind for 127.0.0.1:$conflict failed: port is already allocated" >&2
      exit 1
    fi
    touch "$FAKE_COMPOSE_STARTED"; exit 0 ;;
esac
exit 1`
  );
  write('open', 'touch "$FAKE_DOCKER_READY"; echo open >> "$FAKE_LOG"');
  write('systemctl', 'touch "$FAKE_DOCKER_READY"; echo systemctl >> "$FAKE_LOG"');
  write(
    'git',
    `
[ "$1" = --version ] && exit 0
if [ "$1" = clone ]; then mkdir -p "$3/.git"; echo "git clone" >> "$FAKE_LOG"; exit 0; fi
[ "$1" = -C ] && shift 2
case "$1 $2" in
  'remote get-url') echo https://github.com/verygoodplugins/automem.git ;;
  'rev-parse HEAD') echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa ;;
  'rev-parse --abbrev-ref') echo origin/develop ;;
  'describe --tags') echo v0.16.2 ;;
  'symbolic-ref --quiet') echo develop ;;
  'ls-remote --heads')
    if [ "$FAKE_CHANGED" = 1 ]; then echo bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb; else echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa; fi ;;
  'merge-base --is-ancestor') exit 1 ;;
  'status --porcelain') exit 0 ;;
  'pull --ff-only') echo 'git pull --ff-only' >> "$FAKE_LOG" ;;
  *) exit 1 ;;
esac
exit 0`
  );
  // The shared stateful fake (tests/e2e/fake-claude.mjs). It logs argv to
  // FAKE_CLAUDE_LOG and keeps its state in FAKE_CLAUDE_STATE. Both are set here, because
  // the installer passes a host CLI only the variables that the real one needs.
  const root = path.dirname(home);
  write(
    'claude',
    `export FAKE_CLAUDE_LOG="${path.join(root, 'calls.log')}" FAKE_CLAUDE_STATE="${path.join(root, 'claude-state.json')}"
exec "${process.execPath}" "${FAKE_CLAUDE}" "$@"`
  );
  return bin;
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
async function holdPort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server;
}
async function holdSpecificPort(port) {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return server;
}

async function scenario(kind) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-local-e2e-'));
  const home = path.join(root, 'home'),
    cwd = path.join(root, 'project');
  fs.mkdirSync(home);
  fs.mkdirSync(cwd);
  const dir = path.join(home, 'running-server');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'docker-compose.yml'), 'services: {}\n');
  const race = kind === 'race-port' || kind === 'race-reuse' || kind === 'race-api';
  const existing = kind !== 'conflict' && !race;
  // start-bad-settings is the start flow over an unparseable ~/.claude/settings.json.
  const startFlow = kind === 'start' || kind === 'start-bad-settings';
  let apiMock;
  const blockers = [];
  const bin = fakeExecutables(home, existing);
  const log = path.join(root, 'calls.log');
  const claudeState = path.join(root, 'claude-state.json');
  const ready = path.join(root, 'docker-ready');
  const composeStarted = path.join(root, 'compose-started');
  const composeFailed = path.join(root, 'compose-failed');
  const reuseReady = path.join(root, 'reuse-ready');
  const inspect = path.join(root, 'inspect.json');
  const portFile = path.join(root, 'ports');
  if (!startFlow && kind !== 'decline') fs.writeFileSync(ready, '');
  let apiPort;
  let chosenApi;
  let chosenQdrant;
  let initialQdrant;
  const reservedPorts = new Set();
  const uniquePort = async () => {
    let port;
    do port = await freePort();
    while (reservedPorts.has(port));
    reservedPorts.add(port);
    return port;
  };
  if (existing) {
    apiMock = await createMock({ expectToken: TOKEN });
    apiPort = apiMock.port;
    fs.writeFileSync(
      inspect,
      JSON.stringify({
        Config: {
          Env: [`AUTOMEM_API_TOKEN=${TOKEN}`, 'ADMIN_API_TOKEN=admin-test'],
          Labels: {
            'com.docker.compose.service': 'flask-api',
            'com.docker.compose.project': 'automem-original',
            'com.docker.compose.project.working_dir': dir,
            'com.docker.compose.project.config_files': path.join(dir, 'docker-compose.yml'),
          },
        },
        NetworkSettings: {
          Ports: { '8001/tcp': [{ HostIp: '127.0.0.1', HostPort: String(apiPort) }] },
        },
        Mounts: [{ Type: 'bind', Source: dir, Destination: '/app' }],
      })
    );
  } else if (kind === 'conflict') {
    blockers.push(await holdPort(), await holdPort());
    blockers.forEach((server) => reservedPorts.add(server.address().port));
    apiPort = blockers[1].address().port;
    chosenApi = await uniquePort();
    chosenQdrant = await uniquePort();
  } else {
    apiPort = await uniquePort();
    initialQdrant = await uniquePort();
    chosenApi = kind === 'race-api' ? await uniquePort() : apiPort;
    chosenQdrant = await uniquePort();
  }
  const env = childEnv({
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    HOME: home,
    TMPDIR: os.tmpdir(),
    NO_COLOR: '1',
    AUTOMEM_NO_ANIM: '1',
    CI: '1',
    FAKE_LOG: log,
    FAKE_DOCKER_READY: ready,
    FAKE_EXISTING: existing ? '1' : '0',
    FAKE_INSPECT: inspect,
    FAKE_CHANGED: kind === 'update' || kind === 'skip-update' ? '1' : '0',
    FAKE_COMPOSE_STARTED: composeStarted,
    FAKE_COMPOSE_FAILED: composeFailed,
    FAKE_REUSE_READY: reuseReady,
    FAKE_RACE: race ? '1' : '0',
    FAKE_RACE_API: kind === 'race-api' ? '1' : '0',
    FAKE_PORTS: portFile,
    FAKE_API_PORT: String(apiPort),
    AUTOMEM_API_HOST_PORT: String(apiPort),
  });
  if (!existing) {
    env.FALKORDB_HOST_PORT = String(await uniquePort());
    env.FALKORDB_BROWSER_HOST_PORT = String(await uniquePort());
    env.QDRANT_HOST_PORT = String(kind === 'conflict' ? blockers[0].address().port : initialQdrant);
    env.QDRANT_GRPC_HOST_PORT = String(await uniquePort());
  }
  const args = [dist, 'install', '--target', 'local', '--local-dir', path.join(home, 'new-server')];
  const seededSettingsPath = path.join(home, '.claude', 'settings.json');
  if (kind === 'start-bad-settings') {
    fs.mkdirSync(path.dirname(seededSettingsPath), { recursive: true });
    fs.writeFileSync(seededSettingsPath, '{ not json');
  }
  // Once Claude Code counts as installed the installer offers the welcome
  // conversation, which this PTY script does not answer.
  if (startFlow)
    args.push('--clients', 'claude-code', '--claude-code-mode', 'plugin', '--no-welcome');
  else if (kind === 'race-reuse' || kind === 'race-api')
    args.push('--clients', 'codex', '--no-welcome');
  else args.push('--no-agent-install');
  const term = spawn(process.execPath, args, {
    name: 'xterm-color',
    cols: 140,
    rows: 48,
    cwd,
    env,
  });
  let output = '',
    exitCode;
  term.onData((data) => {
    output += data;
    if (process.argv.includes('--watch')) process.stdout.write(data);
  });
  const exited = new Promise((resolve) =>
    term.onExit(({ exitCode: code }) => {
      exitCode = code;
      resolve();
    })
  );
  async function waitFor(pattern, timeout = 15_000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (pattern.test(strip(output))) return;
      if (exitCode !== undefined) throw new Error(`Process exited ${exitCode} before ${pattern}`);
      await sleep(50);
    }
    throw new Error(`Timed out waiting for ${pattern}`);
  }
  async function answer(pattern, value) {
    await waitFor(pattern);
    await sleep(150);
    term.write(value);
  }
  try {
    if (startFlow) await answer(/Would you like me to start Docker/, '\r');
    if (kind === 'decline') {
      await answer(/Would you like me to start Docker/, 'n\r');
      await exited;
      assert.equal(exitCode, 1);
      assert.doesNotMatch(
        fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '',
        /open|systemctl|docker compose/
      );
      assert.equal(fs.existsSync(path.join(cwd, '.env')), false);
      console.log('local guided install (decline) … pass');
      return;
    }
    await answer(/Local AutoMem server directory/, '\r');
    if (kind === 'update') await answer(/An update is available/, 'y\r');
    if (kind === 'skip-update') await answer(/An update is available/, 'n\r');
    if (kind === 'conflict') {
      await answer(/Host port for Qdrant HTTP/, `${chosenQdrant}\r`);
      await answer(/Host port for AutoMem API/, `${chosenApi}\r`);
    }
    await waitFor(/Apply this AutoMem install plan/);
    if (race) {
      // The ports were free at review time; they become occupied while the
      // installer is applying the already-approved plan.
      blockers.push(await holdSpecificPort(kind === 'race-api' ? apiPort : initialQdrant));
      if (kind !== 'race-reuse')
        blockers.push(await holdSpecificPort(Number(env.FALKORDB_HOST_PORT)));
      if (kind === 'race-reuse') {
        apiMock = await createMock({ port: apiPort, expectToken: TOKEN });
        fs.writeFileSync(
          inspect,
          JSON.stringify({
            Config: {
              Env: [`AUTOMEM_API_TOKEN=${TOKEN}`, 'ADMIN_API_TOKEN=admin-test'],
              Labels: {
                'com.docker.compose.service': 'flask-api',
                'com.docker.compose.project': 'automem-original',
                'com.docker.compose.project.working_dir': dir,
                'com.docker.compose.project.config_files': path.join(dir, 'docker-compose.yml'),
              },
            },
            NetworkSettings: {
              Ports: { '8001/tcp': [{ HostIp: '127.0.0.1', HostPort: String(apiPort) }] },
            },
            Mounts: [{ Type: 'bind', Source: dir, Destination: '/app' }],
          })
        );
        fs.writeFileSync(reuseReady, '');
      }
    }
    await sleep(150);
    term.write('y\r');
    let firstToken;
    if (kind === 'race-port' || kind === 'race-api') {
      await waitFor(
        kind === 'race-api' ? /Host port for AutoMem API/ : /Host port for Qdrant HTTP/
      );
      const firstEnv = fs.readFileSync(path.join(home, 'new-server', '.env'), 'utf8');
      firstToken = firstEnv.match(/^AUTOMEM_API_TOKEN=(.+)$/m)?.[1];
      assert.ok(firstToken, 'first attempt persisted a token');
      await sleep(150);
      term.write(`${kind === 'race-api' ? chosenApi : chosenQdrant}\r`);
    }
    if (kind === 'conflict' || kind === 'race-port' || kind === 'race-api') {
      const end = Date.now() + 10_000;
      while (!fs.existsSync(composeStarted) && Date.now() < end) await sleep(50);
      assert.ok(fs.existsSync(composeStarted), 'new Compose stack was started');
      const dotenv = fs.readFileSync(path.join(home, 'new-server', '.env'), 'utf8');
      const token = dotenv.match(/^AUTOMEM_API_TOKEN=(.+)$/m)?.[1];
      assert.ok(token, 'new server token persisted');
      // Also after the retry, which finds the .env of the first attempt.
      assert.match(dotenv, /^EMBEDDING_PROVIDER=local$/m);
      assert.match(dotenv, /^VECTOR_SIZE=768$/m);
      if (firstToken) assert.equal(token, firstToken, 'retry preserves the generated token');
      if (kind === 'race-port')
        assert.match(dotenv, new RegExp(`QDRANT_HOST_PORT=${chosenQdrant}`));
      if (kind === 'race-api')
        assert.match(dotenv, new RegExp(`AUTOMEM_API_HOST_PORT=${chosenApi}`));
      apiMock = await createMock({ port: chosenApi, expectToken: token });
    }
    let timer;
    await Promise.race([
      exited,
      new Promise((resolve) => {
        timer = setTimeout(resolve, 25_000);
      }),
    ]);
    clearTimeout(timer);
    // The installer saves the key in Claude Code and confirms it, so the start
    // flow succeeds. start-bad-settings still has a (non-blocking) pre-approval
    // follow-up, and any follow-up makes the installer exit 1.
    assert.equal(
      exitCode,
      kind === 'start-bad-settings' ? 1 : 0,
      `unexpected installer exit (${exitCode})`
    );
    const out = strip(output);
    const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
    const projectEnv = fs.readFileSync(path.join(cwd, '.env'), 'utf8');
    assert.match(
      projectEnv,
      new RegExp(`AUTOMEM_API_URL=http://127\\.0\\.0\\.1:${existing ? apiPort : chosenApi}`)
    );
    assert.ok(apiMock.requests.some((request) => request.path === '/recall' && request.authed));
    assert.ok(!out.includes(TOKEN), 'secret not displayed');
    assert.ok(!calls.includes(TOKEN), 'secret not in the call log');
    if (startFlow) {
      // The key reached Claude Code on stdin: the fake recorded only its hash.
      const claude = JSON.parse(fs.readFileSync(claudeState, 'utf8'));
      assert.equal(claude.values.api_key_fingerprint, keyFingerprint(TOKEN));
      assert.ok(!JSON.stringify(claude).includes(TOKEN), 'fake state holds no raw key');
      assert.match(calls, /claude plugin configure automem@verygoodplugins-mcp-automem --json/);
      assert.match(calls, /claude plugin list --json/);
      assert.doesNotMatch(out, /needs API key configuration/);
      assert.match(out, /To finish in Claude Code:|with follow-ups:/);
      assert.match(out, /Your server: http:\/\/127\.0\.0\.1:\d+/);
    }
    if (kind === 'start') {
      assert.match(calls, /open|systemctl/);
      assert.match(calls, /claude plugin install/);
      assert.match(out, /Claude Code plugin installed/);
      assert.doesNotMatch(out, /manual step/);
      assert.doesNotMatch(calls, /docker compose|git clone/);
      assert.match(projectEnv, new RegExp(`AUTOMEM_API_KEY=${TOKEN}`));
      // Plugin mode pre-approves the plugin's memory tools, and only those:
      // the plugin bundles its own hooks, so no settings-mode SessionStart.
      const claudeSettingsPath = path.join(home, '.claude', 'settings.json');
      assert.ok(fs.existsSync(claudeSettingsPath), 'plugin mode wrote ~/.claude/settings.json');
      const claudeSettings = JSON.parse(fs.readFileSync(claudeSettingsPath, 'utf8'));
      const allow = claudeSettings.permissions?.allow ?? [];
      assert.ok(allow.includes('mcp__plugin_automem_memory__recall_memory'));
      assert.ok(allow.includes('mcp__plugin_automem_memory__store_memory'));
      assert.equal(claudeSettings.hooks?.SessionStart, undefined);
    } else if (kind === 'start-bad-settings') {
      // An unparseable settings.json is reported, never overwritten, and the
      // plugin install still runs.
      assert.match(calls, /claude plugin install/);
      assert.ok(
        out.includes('could not update ~/.claude/settings.json'),
        'pre-approval cause shown'
      );
      assert.ok(
        out.includes('five allow rules listed in INSTALLATION.md'),
        'pre-approval fix shown'
      );
      // The key was saved, so the only follow-up is the pre-approval: its row
      // shows, and the restart and the check stay the last steps (non-blocking).
      assert.ok(out.includes('AutoMem is installed — with follow-ups:'), 'a follow-up');
      assert.match(
        out,
        /1\. Claude Code: could not update[^]*2\. Restart Claude Code\.\s+3\. Start a new session/
      );
      assert.ok(
        out.includes('Claude Code plugin installed; tool pre-approval needs a manual step'),
        'pre-approval row shown'
      );
      assert.equal(fs.readFileSync(seededSettingsPath, 'utf8'), '{ not json');
      assert.deepEqual(
        fs.readdirSync(path.dirname(seededSettingsPath)).filter((name) => name.includes('.bak')),
        []
      );
    } else if (kind === 'update') {
      assert.match(calls, /git pull --ff-only/);
      assert.match(calls, /docker compose -p automem-original .*up -d --no-deps --build flask-api/);
      assert.doesNotMatch(calls, /docker compose .*down|git clone/);
    } else if (kind === 'skip-update') {
      assert.doesNotMatch(calls, /git pull|docker compose|git clone/);
      assert.match(out, /Using the running AutoMem server/);
    } else if (kind === 'race-reuse') {
      assert.match(out, /Checking for a running AutoMem server/);
      assert.match(out, /Found AutoMem already running/);
      assert.match(out, /Using the running AutoMem server/);
      assert.equal((calls.match(/docker compose/g) ?? []).length, 1);
      const connection = JSON.parse(
        fs.readFileSync(path.join(home, '.codex/automem/connection.json'), 'utf8')
      );
      assert.equal(connection.endpoint, `http://127.0.0.1:${apiPort}`);
      assert.equal(connection.apiKey, TOKEN);
      assert.equal(
        fs.statSync(path.join(home, '.codex/automem/connection.json')).mode & 0o777,
        0o600
      );
    } else if (kind === 'race-port' || kind === 'race-api') {
      const ports = fs.readFileSync(portFile, 'utf8').trim().split(' ');
      assert.equal(
        ports[kind === 'race-api' ? 4 : 2],
        String(kind === 'race-api' ? chosenApi : chosenQdrant)
      );
      assert.equal((calls.match(/docker compose/g) ?? []).length, 2);
      assert.equal((calls.match(/git clone/g) ?? []).length, 1);
      assert.doesNotMatch(calls, /git pull|docker compose .*down/);
      assert.match(out, /became unavailable while Docker was starting/);
      assert.doesNotMatch(out, /Host port for FalkorDB/);
      if (kind === 'race-api') {
        const connection = JSON.parse(
          fs.readFileSync(path.join(home, '.codex/automem/connection.json'), 'utf8')
        );
        assert.equal(connection.endpoint, `http://127.0.0.1:${chosenApi}`);
        assert.equal(connection.apiKey, firstToken);
      }
    } else {
      const ports = fs.readFileSync(portFile, 'utf8').trim().split(' ');
      assert.equal(ports[2], String(chosenQdrant));
      assert.equal(ports[4], String(chosenApi));
      assert.equal(fs.readFileSync(`${portFile}.embedding`, 'utf8'), 'local 768\n');
      assert.match(out, /Qdrant HTTP port .*already in use/);
      assert.match(out, /AutoMem API port .*already in use/);
    }
    console.log(`local guided install (${kind}) … pass`);
  } catch (error) {
    console.error(
      `local guided install (${kind}) … FAIL: ${error.message}\n${strip(output).slice(-5000)}`
    );
    throw error;
  } finally {
    try {
      term.kill();
    } catch {
      /* already exited */
    }
    if (apiMock) await apiMock.close();
    for (const server of blockers) await new Promise((resolve) => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function preview() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-local-preview-'));
  try {
    const home = path.join(root, 'home');
    fs.mkdirSync(home);
    const bin = fakeExecutables(home, false);
    const log = path.join(root, 'calls.log');
    const output = execFileSync(
      process.execPath,
      [
        dist,
        'install',
        '--target',
        'local',
        '--local-dir',
        path.join(home, 'server'),
        '--dry-run',
        '--no-agent-install',
      ],
      {
        cwd: root,
        encoding: 'utf8',
        env: childEnv({
          HOME: home,
          PATH: `${bin}${path.delimiter}${process.env.PATH}`,
          TMPDIR: os.tmpdir(),
          NO_COLOR: '1',
          AUTOMEM_NO_ANIM: '1',
          AUTOMEM_API_HOST_PORT: '18111',
          QDRANT_HOST_PORT: '16444',
          FAKE_LOG: log,
          FAKE_DOCKER_READY: path.join(root, 'not-running'),
        }),
      }
    );
    assert.match(output, /http:\/\/127\.0\.0\.1:18111/);
    assert.match(output, /Qdrant HTTP: 16444/);
    assert.equal(fs.existsSync(log), false);
    assert.equal(fs.existsSync(path.join(root, '.env')), false);
    assert.equal(fs.existsSync(path.join(home, 'server')), false);
    console.log('local guided install (preview) … pass');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function headlessRace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-local-headless-race-'));
  try {
    const home = path.join(root, 'home');
    fs.mkdirSync(home);
    const bin = fakeExecutables(home, false);
    const ready = path.join(root, 'docker-ready');
    const log = path.join(root, 'calls.log');
    fs.writeFileSync(ready, '');
    const selected = new Set();
    while (selected.size < 5) selected.add(await freePort());
    const [falkor, browser, qdrant, grpc, api] = selected;
    const failure = spawnSync(
      process.execPath,
      [
        dist,
        'install',
        '--target',
        'local',
        '--local-dir',
        path.join(home, 'server'),
        '--no-agent-install',
        '--yes',
      ],
      {
        cwd: root,
        encoding: 'utf8',
        env: childEnv({
          HOME: home,
          PATH: `${bin}${path.delimiter}${process.env.PATH}`,
          TMPDIR: os.tmpdir(),
          NO_COLOR: '1',
          AUTOMEM_NO_ANIM: '1',
          CI: '1',
          FAKE_LOG: log,
          FAKE_DOCKER_READY: ready,
          FAKE_EXISTING: '0',
          FAKE_REUSE_READY: path.join(root, 'not-running'),
          FAKE_RACE: '1',
          FAKE_COMPOSE_FAILED: path.join(root, 'failed'),
          FAKE_COMPOSE_STARTED: path.join(root, 'started'),
          FAKE_PORTS: path.join(root, 'ports'),
          FAKE_API_PORT: String(api),
          FALKORDB_HOST_PORT: String(falkor),
          FALKORDB_BROWSER_HOST_PORT: String(browser),
          QDRANT_HOST_PORT: String(qdrant),
          QDRANT_GRPC_HOST_PORT: String(grpc),
          AUTOMEM_API_HOST_PORT: String(api),
        }),
      }
    );
    assert.equal(failure?.status, 1);
    assert.match(failure.stderr, /QDRANT_HOST_PORT.*--yes cannot choose/);
    assert.equal((fs.readFileSync(log, 'utf8').match(/docker compose/g) ?? []).length, 1);
    console.log('local guided install (headless race) … pass');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

// A new install whose API container crashes on boot. The installer probes the
// flask-api container while it waits, so it must stop within seconds (not after
// the five-minute wait) and show the crash log with secrets redacted.
async function headlessCrash() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-local-headless-crash-'));
  try {
    const home = path.join(root, 'home');
    fs.mkdirSync(home);
    const bin = fakeExecutables(home, false);
    const ready = path.join(root, 'docker-ready');
    const log = path.join(root, 'calls.log');
    fs.writeFileSync(ready, '');
    const selected = new Set();
    while (selected.size < 5) selected.add(await freePort());
    const [falkor, browser, qdrant, grpc, api] = selected;
    const started = Date.now();
    const result = spawnSync(
      process.execPath,
      [
        dist,
        'install',
        '--target',
        'local',
        '--local-dir',
        path.join(home, 'server'),
        '--no-agent-install',
        '--yes',
      ],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: 60_000,
        env: childEnv({
          HOME: home,
          PATH: `${bin}${path.delimiter}${process.env.PATH}`,
          TMPDIR: os.tmpdir(),
          NO_COLOR: '1',
          AUTOMEM_NO_ANIM: '1',
          CI: '1',
          FAKE_LOG: log,
          FAKE_DOCKER_READY: ready,
          FAKE_EXISTING: '0',
          FAKE_REUSE_READY: path.join(root, 'not-running'),
          FAKE_CRASH: '1',
          // Compose names the project after the --local-dir basename.
          FAKE_PROBE_PROJECT: 'server',
          FAKE_COMPOSE_STARTED: path.join(root, 'started'),
          FAKE_PORTS: path.join(root, 'ports'),
          FAKE_API_PORT: String(api),
          FALKORDB_HOST_PORT: String(falkor),
          FALKORDB_BROWSER_HOST_PORT: String(browser),
          QDRANT_HOST_PORT: String(qdrant),
          QDRANT_GRPC_HOST_PORT: String(grpc),
          // Nothing listens here, so /health never answers.
          AUTOMEM_API_HOST_PORT: String(api),
        }),
      }
    );
    const elapsed = Date.now() - started;
    const out = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    assert.equal(result.error, undefined, `installer did not finish: ${result.error}`);
    assert.notEqual(result.status, 0, 'a crashed API fails the install');
    assert.ok(elapsed < 30_000, `installer took ${elapsed} ms to notice the crash`);
    assert.match(out, /The AutoMem API did not start/);
    assert.match(out, /exited with code 1/);
    assert.match(out, /RuntimeError: boom/);
    assert.match(out, /docker compose logs flask-api --tail 80/);
    assert.match(out, /docker compose up -d flask-api/);
    assert.doesNotMatch(out, /did not come online/);
    assert.ok(!out.includes('supersecret'), 'container secret not displayed');
    assert.ok(!out.includes('sk-live-jsonsecret'), 'JSON-form secret not displayed');
    assert.ok(out.includes('config {"api_key": "***"}'), 'JSON-form secret masked in place');
    assert.equal(
      (fs.readFileSync(log, 'utf8').match(/docker compose --env-file \.env up/g) ?? []).length,
      1
    );
    console.log('local guided install (headless crash) … pass');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

// A new install on a slow first boot: the API container is up and downloading
// its embedding model, and /health answers only after about 33 s. Headless
// output has no spinner redraws, so the wait prints plain milestone lines: the
// recognised phase at once, then one at 30 s. The phase comes from the real
// probe argv (`docker logs --timestamps --tail 8 <id>`) through the fake docker.
async function headlessSlowBoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-local-headless-boot-'));
  let mock;
  let child;
  let killTimer;
  try {
    const home = path.join(root, 'home');
    fs.mkdirSync(home);
    const bin = fakeExecutables(home, false);
    const ready = path.join(root, 'docker-ready');
    const log = path.join(root, 'calls.log');
    const started = path.join(root, 'started');
    fs.writeFileSync(ready, '');
    const selected = new Set();
    while (selected.size < 5) selected.add(await freePort());
    const [falkor, browser, qdrant, grpc, api] = selected;
    // Async spawn: a spawnSync would block this process, so the mock could never answer.
    child = spawnChild(
      process.execPath,
      [
        dist,
        'install',
        '--target',
        'local',
        '--local-dir',
        path.join(home, 'server'),
        '--no-agent-install',
        '--yes',
      ],
      {
        cwd: root,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: childEnv({
          HOME: home,
          PATH: `${bin}${path.delimiter}${process.env.PATH}`,
          TMPDIR: os.tmpdir(),
          NO_COLOR: '1',
          AUTOMEM_NO_ANIM: '1',
          CI: '1',
          FAKE_LOG: log,
          FAKE_DOCKER_READY: ready,
          FAKE_EXISTING: '0',
          FAKE_REUSE_READY: path.join(root, 'not-running'),
          FAKE_BOOT: '1',
          // Compose names the project after the --local-dir basename.
          FAKE_PROBE_PROJECT: 'server',
          FAKE_COMPOSE_STARTED: started,
          FAKE_PORTS: path.join(root, 'ports'),
          FAKE_API_PORT: String(api),
          FALKORDB_HOST_PORT: String(falkor),
          FALKORDB_BROWSER_HOST_PORT: String(browser),
          QDRANT_HOST_PORT: String(qdrant),
          QDRANT_GRPC_HOST_PORT: String(grpc),
          AUTOMEM_API_HOST_PORT: String(api),
        }),
      }
    );
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (data) => (out += data));
    child.stderr.setEncoding('utf8').on('data', (data) => (out += data));
    let exitCode;
    const exited = new Promise((resolve) =>
      child.on('exit', (code) => {
        exitCode = code;
        resolve();
      })
    );
    killTimer = setTimeout(() => child.kill('SIGKILL'), 90_000);
    // The API port must stay free until Compose has "started" the stack: the
    // --yes preflight refuses a taken port.
    while (!fs.existsSync(started) && exitCode === undefined) await sleep(50);
    assert.ok(fs.existsSync(started), `Compose never started:\n${out.slice(-3000)}`);
    await Promise.race([exited, sleep(33_000)]);
    if (exitCode === undefined) mock = await createMock({ port: api });
    await exited;
    clearTimeout(killTimer);
    try {
      assert.equal(exitCode, 0, 'a slow first boot still installs');
      assert.ok(
        out.includes('Downloading the embedding model (~210MB, first run only) · 0m 0'),
        'the recognised phase is printed when first seen'
      );
      // Attempt timing drifts on a loaded machine, so the 30 s line can read 0m 31s.
      assert.match(
        out,
        /Still waiting for AutoMem · 0m 3[0-4]s · Downloading the embedding model \(~210MB, first run only\)/,
        'a plain milestone line at 30 s'
      );
      assert.ok(out.includes('AutoMem is online (after 0m 3'), 'the wait time is reported');
      // Server log text itself never reaches a normal install's output.
      assert.ok(!out.includes('This may take'), 'raw log text not displayed');
      const calls = fs.readFileSync(log, 'utf8');
      // The same Compose calls as any new install: the one `up`, nothing else.
      assert.equal((calls.match(/docker compose/g) ?? []).length, 1);
      assert.equal((calls.match(/docker compose --env-file \.env up/g) ?? []).length, 1);
    } catch (error) {
      console.error(`local guided install (headless slow boot) … FAIL\n${out.slice(-5000)}`);
      throw error;
    }
    console.log('local guided install (headless slow boot) … pass');
  } finally {
    clearTimeout(killTimer);
    if (child && child.exitCode === null) child.kill('SIGKILL');
    if (mock) await mock.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

preview();
for (const kind of [
  'start',
  'start-bad-settings',
  'decline',
  'update',
  'skip-update',
  'conflict',
  'race-port',
  'race-reuse',
  'race-api',
])
  await scenario(kind);
await headlessRace();
await headlessCrash();
await headlessSlowBoot();
