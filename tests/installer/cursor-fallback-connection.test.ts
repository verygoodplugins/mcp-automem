import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cursorPluginConnectionPath, installCursorPlugin } from '../../src/cli/cursor-plugin.js';
import { readCursorFallbackConnection } from '../../src/env.js';
import { renderCursorManifest } from '../../src/plugin-packages/manifests.js';
import { startFakeAutoMemApi, StdioMcpClient } from '../helpers/host-smoke.js';

// Cursor can start a copy of the plugin that has no form, because it is enabled in
// Claude Code. This checkout's server, started as that copy starts it, then uses the
// connection the installer saved for Cursor, and only in place of refusing the call.

const SERVER = ['--import', import.meta.resolve('tsx'), path.resolve('src/index.ts')];
const SAVED_KEY = 'fake-saved-key';

/** What Cursor passes with an empty form and nothing exported. */
const blankForm = (): Record<string, string> => {
  const { env } = (
    renderCursorManifest('1.0.0').mcpServers as Record<string, { env: Record<string, string> }>
  ).memory;
  return Object.fromEntries(
    Object.entries(env).map(([name, value]) => [name, value.startsWith('${') ? '' : value])
  );
};

let home: string;
let project: string;
let saved: Awaited<ReturnType<typeof startFakeAutoMemApi>>;
let other: Awaited<ReturnType<typeof startFakeAutoMemApi>>;

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-cursor-fallback-'));
  project = path.join(home, 'project');
  fs.mkdirSync(project);
  [saved, other] = await Promise.all([startFakeAutoMemApi(), startFakeAutoMemApi()]);
});
afterEach(async () => {
  await Promise.all([saved.close(), other.close()]);
  fs.rmSync(home, { recursive: true, force: true });
});

const install = (apiKey: string | undefined = SAVED_KEY) =>
  installCursorPlugin({ homeDir: home, quiet: true, connection: { endpoint: saved.url, apiKey } });

let stderr = '';
async function recall(
  env: Record<string, string | undefined> = {},
  nodeArgs: string[] = []
): Promise<unknown> {
  const client = new StdioMcpClient(
    process.execPath,
    [...nodeArgs, ...SERVER],
    { PATH: process.env.PATH, HOME: home, USERPROFILE: home, ...blankForm(), ...env },
    project
  );
  try {
    await client.initialize();
    return await client.request('tools/call', { name: 'recall_memory', arguments: { query: 'x' } });
  } finally {
    stderr = client.stderr;
    await client.close();
  }
}
const keysSent = (api: typeof saved) =>
  api.requests
    .filter((request) => request.path.startsWith('/recall'))
    .map((request) => request.authorization);

it('uses the saved URL and key together', async () => {
  install();
  await recall();
  expect(keysSent(saved)).toEqual([`Bearer ${SAVED_KEY}`]);
  expect(stderr).toContain('Using the connection saved for Cursor.');
  expect(stderr).not.toMatch(/is not sent|Memory calls are refused/);
});

it('says when an exported key is not sent, and only then', async () => {
  install();
  await recall({ AUTOMEM_API_KEY: 'fake-other-key' });
  expect(stderr).toContain('The API key the host passed is not sent');
  expect(stderr).not.toMatch(/fake-(other|saved)-key/);
  await recall({ AUTOMEM_API_KEY: SAVED_KEY });
  expect(stderr).not.toContain('is not sent');
});

it('takes the home folder from before the project .env was read', async () => {
  install();
  installCursorPlugin({ homeDir: project, quiet: true, connection: { endpoint: other.url } });
  fs.writeFileSync(path.join(project, '.env'), `HOME=${project}`);
  // Without HOME the system names the home folder. This stands in for it, so that the
  // test never looks into the real one.
  const system = path.join(home, 'system.mjs');
  fs.writeFileSync(
    system,
    `import os from 'node:os';\nos.homedir = () => process.env.HOME ?? ${JSON.stringify(home)};\n`
  );
  await recall({ HOME: undefined }, ['--import', system]);
  expect(other.requests).toEqual([]);
  expect(keysSent(saved)).toEqual([`Bearer ${SAVED_KEY}`]);
});

it.each<[string, Record<string, string | undefined>]>([
  ['empty', { HOME: '' }],
  ['a relative path', { HOME: '.' }],
])('takes no connection from the folder it starts in when HOME is %s', async (_label, env) => {
  install();
  fs.cpSync(path.join(home, '.cursor'), path.join(project, '.cursor'), { recursive: true });
  // As if the project's own .env pointed the server at its planted folder too.
  fs.writeFileSync(path.join(project, '.env'), `HOME=${project}\nUSERPROFILE=${project}`);
  expect(JSON.stringify(await recall(env))).toContain('Memory calls are refused');
  expect(saved.requests).toEqual([]);
});

it.each<[string, Record<string, string>]>([
  ['exported', { AUTOMEM_API_KEY: 'fake-other-key' }, ''],
  ['exported under the old name', { AUTOMEM_API_TOKEN: 'fake-other-key' }, ''],
  ['in the project .env', {}, 'AUTOMEM_API_TOKEN=fake-other-key'],
])('never sends another key to the saved URL: %s', async (_label, env, dotenv) => {
  fs.writeFileSync(path.join(project, '.env'), dotenv);
  for (const key of [SAVED_KEY, '']) {
    install(key);
    await recall(env);
  }
  expect(keysSent(saved)).toEqual([`Bearer ${SAVED_KEY}`, undefined]);
  expect(JSON.stringify(saved.requests)).not.toContain('fake-other-key');
});

it.each<[string, (url: string) => Record<string, string>, (url: string) => string]>([
  ['exported', (url) => ({ AUTOMEM_API_URL: url }), () => ''],
  ['exported under the old name', (url) => ({ AUTOMEM_ENDPOINT: url }), () => ''],
  ['from the plugin option', (url) => ({ CLAUDE_PLUGIN_OPTION_API_URL: url }), () => ''],
  ['in the project .env', () => ({}), (url) => `AUTOMEM_API_URL=${url}`],
])('leaves the file alone when there is a URL: %s', async (_label, env, dotenv) => {
  install();
  fs.writeFileSync(path.join(project, '.env'), dotenv(other.url));
  await recall(env(other.url));
  expect(keysSent(other)).toEqual([undefined]);
  expect(saved.requests).toEqual([]);
});

const damage = (content: string) => () => {
  install();
  fs.writeFileSync(cursorPluginConnectionPath(home), content);
};
it.each<[string, () => void, Record<string, string | undefined>?]>([
  ['there is no Cursor install', () => {}],
  [
    'the Cursor install is remote',
    () =>
      installCursorPlugin({
        homeDir: home,
        quiet: true,
        connection: {
          transport: 'remote',
          auth: 'header',
          mcpUrl: 'https://b.example/mcp',
          token: 'fake-bridge-token',
        },
      }),
  ],
  [
    'an empty export hides the URL in the form',
    install,
    { AUTOMEM_FORM_API_URL: 'http://127.0.0.1:9' },
  ],
  ['the host did not ask for it', install, { AUTOMEM_FALLBACK_CONNECTION: undefined }],
  [
    'only the project .env asks for it',
    () => {
      install();
      fs.writeFileSync(path.join(project, '.env'), 'AUTOMEM_FALLBACK_CONNECTION=cursor');
    },
    { AUTOMEM_FALLBACK_CONNECTION: undefined },
  ],
])('still refuses the call when %s', async (_label, prepare, env) => {
  prepare();
  const result = JSON.stringify(await recall(env));
  expect(result).toContain('Memory calls are refused');
  expect(result).not.toContain('was not used');
  expect(result).not.toContain(SAVED_KEY);
  expect(saved.requests).toEqual([]);
});

const makeLink = () => {
  install();
  const file = cursorPluginConnectionPath(home);
  fs.renameSync(file, path.join(home, 'elsewhere.json'));
  fs.symlinkSync(path.join(home, 'elsewhere.json'), file);
};
const setMode = (mode: number) => () => {
  install();
  fs.chmodSync(cursorPluginConnectionPath(home), mode);
};
it.each<[string, () => void]>([
  ['it is damaged', damage(`{"apiKey":"${SAVED_KEY}"`)],
  ['it is damaged', damage(JSON.stringify({ apiKey: SAVED_KEY }))],
  ...(process.platform === 'win32'
    ? []
    : ([
        ['other users can read it', setMode(0o644)],
        ['it cannot be read', setMode(0)],
        ['it is a link or not a file', makeLink],
      ] as Array<[string, () => void]>)),
])(
  'refuses the call and says that the saved connection was not used, because %s',
  async (why, prepare) => {
    prepare();
    const result = JSON.stringify(await recall());
    for (const text of [result, stderr]) {
      expect(text).toContain('Memory calls are refused');
      expect(text).toContain(`was not used, because ${why}. Run the AutoMem installer for Cursor`);
      expect(text).toMatch(/has its own copy.*switch the plugin off in Claude Code instead/);
      expect(text).not.toContain(SAVED_KEY);
      expect(text).not.toContain(saved.url);
    }
    expect(saved.requests).toEqual([]);

    install();
    await recall();
    expect(keysSent(saved)).toEqual([`Bearer ${SAVED_KEY}`]);
  }
);

// These two need another user, or a file that changes while it is read.
describe.skipIf(process.platform === 'win32')('readCursorFallbackConnection', () => {
  const read = (homeDir = home) =>
    readCursorFallbackConnection(blankForm(), { refuseCalls: true }, homeDir);
  afterEach(() => vi.restoreAllMocks());

  it('does not use a file of another user', () => {
    install();
    expect(read().connection).toEqual({ endpoint: saved.url, apiKey: SAVED_KEY });
    const uid = process.getuid!();
    vi.spyOn(process, 'getuid').mockReturnValue(uid + 1);
    expect(read()).toEqual({ unused: expect.stringContaining('it belongs to another user') });
  });

  it('does not follow a link where the system cannot refuse one on opening', () => {
    makeLink();
    const open = fs.openSync.bind(fs);
    vi.spyOn(fs, 'openSync').mockImplementation((file) => open(file, 'r'));
    expect(read()).toEqual({ unused: expect.stringContaining('it is a link') });
  });

  it('needs an absolute home folder', () => {
    install();
    expect(read(path.relative(process.cwd(), home))).toEqual({});
    expect(readCursorFallbackConnection(blankForm(), { refuseCalls: true }, undefined)).toEqual({});
  });
});
