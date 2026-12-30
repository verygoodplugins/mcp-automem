import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyOpenClawSetup, runOpenClawSetup } from '../../src/cli/openclaw.js';
import { snapshot } from '../helpers/file-scan.js';
import { runUninstall } from '../../src/cli/uninstall.js';

// Node's own JSON error repeats the text around the mistake, which can be a key.

const MALFORMED = '{"env": {"KEY": fake-rest-key-000}}';
let home: string;
let printed: () => string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-malformed-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  vi.spyOn(os, 'platform').mockReturnValue('darwin');
  for (const name of Object.keys(process.env)) {
    if (/^(AUTOMEM_|OPENCLAW_|CLAWDBOT_)|^(CODEX_HOME|CLAUDE_CONFIG_DIR)$/.test(name)) {
      vi.stubEnv(name, undefined);
    }
  }
  const spies = (['log', 'warn', 'error'] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation(() => {})
  );
  // A preview in plugin mode also asks the server whether it holds memories. A real request to
  // these made-up hosts fails and is tried again for 3.5 seconds, plus the DNS lookups.
  vi.stubGlobal('fetch', async () => Response.json({ status: 'healthy', results: [] }));
  printed = () => spies.flatMap((spy) => spy.mock.calls.flat()).join('\n');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(home, { recursive: true, force: true });
});

it.each<[string, string[], () => Promise<unknown>]>([
  [
    'uninstall claude-code',
    ['.claude', 'settings.json'],
    () => runUninstall({ platform: 'claude-code', yes: true }),
  ],
  [
    'uninstall --clean-all',
    ['Library', 'Application Support', 'Claude', 'claude_desktop_config.json'],
    () => runUninstall({ platform: 'codex', projectDir: home, yes: true, cleanAll: true }),
  ],
])('%s names a malformed file and repeats nothing of it', async (_command, name, run) => {
  const file = path.join(home, ...name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, MALFORMED);
  await run();
  expect(printed()).toContain(file);
  expect(printed()).toContain('It is not valid JSON.');
  expect(printed()).not.toMatch(/fake|-000/);
  expect(fs.readFileSync(file, 'utf8')).toBe(MALFORMED);
});

it('openclaw says only once that an old config file is malformed', async () => {
  const folder = path.join(home, '.openclaw');
  fs.mkdirSync(path.join(folder, 'workspace'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'config.json'), MALFORMED);
  await runOpenClawSetup(['--mode', 'mcp', '--endpoint', 'https://api.example', '--dry-run']);
  expect(printed().split('It is not valid JSON.')).toHaveLength(2);
});

const OPENCLAW = ['.openclaw', 'openclaw.json'];
const MCPORTER = ['.openclaw', 'workspace', 'config', 'mcporter.json'];

it.each([
  ['plugin', OPENCLAW, "{ agents: { name: 'fake-name' } }"],
  ['skill', OPENCLAW, MALFORMED],
  ['mcp', OPENCLAW, '["fake"]'],
  ['mcp', MCPORTER, MALFORMED],
])(
  'openclaw --mode %s leaves everything alone when it cannot read %j',
  async (mode, name, content) => {
    const file = path.join(home, ...name);
    fs.mkdirSync(path.join(home, '.openclaw', 'workspace', 'config'), { recursive: true });
    fs.writeFileSync(file, content);
    const before = snapshot(home);
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    });
    const args = ['--mode', mode, '--endpoint', 'https://api.example', '--api-key', 'fake-key'];
    for (const flags of [['--dry-run'], [], ['--quiet']]) {
      vi.mocked(console.error).mockClear();
      vi.mocked(console.warn).mockClear();
      vi.mocked(console.log).mockClear();
      await expect(runOpenClawSetup([...args, ...flags])).rejects.toThrow('exit');
      expect(exit).toHaveBeenLastCalledWith(1);
      expect(printed()).toContain(`Could not read ${file}, so this setup did not write to it.`);
      expect(printed()).toContain('set AutoMem up by hand');
      expect(printed()).toContain('"https://api.example"');
      expect(printed()).toContain('YOUR_KEY_HERE');
      expect(printed()).not.toMatch(/fake|-000|defaults|SyntaxError/);
      expect(snapshot(home)).toEqual(before);
    }
  }
);

it('openclaw keeps what a file with comments and trailing commas holds', async () => {
  const file = path.join(home, ...OPENCLAW);
  fs.mkdirSync(path.join(home, '.openclaw', 'workspace'), { recursive: true });
  fs.writeFileSync(file, '{\n  // mine\n  "gateway": { "port": 1 /* own */, },\n}\n');
  await applyOpenClawSetup({ mode: 'skill', scope: 'shared', endpoint: 'https://api.example' });
  expect(JSON.parse(fs.readFileSync(file, 'utf8')).gateway).toEqual({ port: 1 });
  // A file with nothing in it has nothing to lose.
  fs.writeFileSync(file, '\n');
  await applyOpenClawSetup({ mode: 'skill', scope: 'shared', endpoint: 'https://api.example' });
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toHaveProperty('skills.entries.automem');
});

// What looks like a trailing comma or a comment inside a text is part of the text.
const TEXT = 'keep, ] and , } // "all" /* of */ it,';
it.each([
  ['plain JSON', JSON.stringify({ note: TEXT, list: [TEXT] })],
  [
    'comments and trailing commas',
    `{ // mine\n"note": ${JSON.stringify(TEXT)}, "list": [${JSON.stringify(TEXT)}, // last\n /* , */ ], }`,
  ],
])('openclaw changes no text in a file with %s', async (_form, content) => {
  const written = [OPENCLAW, MCPORTER].map((name) => path.join(home, ...name));
  fs.mkdirSync(path.dirname(written[1]), { recursive: true });
  for (const file of written) fs.writeFileSync(file, content);
  await applyOpenClawSetup({ mode: 'mcp', scope: 'workspace', endpoint: 'https://api.example' });
  for (const file of written)
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ note: TEXT, list: [TEXT] });
});

it.each(['plugin', 'mcp', 'skill'] as const)(
  'openclaw --mode %s refuses an --endpoint that is no URL before it writes',
  async (mode) => {
    const config = path.join(home, '.openclaw', 'openclaw.json');
    fs.mkdirSync(path.join(home, '.openclaw', 'workspace'), { recursive: true });
    fs.writeFileSync(config, '{"plugins":{}}');
    const files = () => fs.readdirSync(home, { recursive: true }).sort();
    const before = files();
    const endpoint = 'YOUR_API_URL';
    await expect(applyOpenClawSetup({ mode, scope: 'workspace', endpoint })).rejects.toThrow(
      'The AutoMem API URL is not a valid http:// or https:// URL.'
    );
    expect(files()).toEqual(before);
    expect(fs.readFileSync(config, 'utf8')).toBe('{"plugins":{}}');
    expect(printed()).not.toContain(endpoint);
  }
);

describe.each([
  ['https://user:fake-pw@host.example/api/?token=fake-1#fake-2', 'https://host.example/api'],
  ['http://host.example/', 'http://host.example/'],
])('openclaw with the --endpoint %s', (endpoint, shown) => {
  it.each(['plugin', 'mcp', 'skill'] as const)('prints only its address: %s', async (mode) => {
    const file = path.join(home, ...OPENCLAW);
    fs.mkdirSync(path.join(home, '.openclaw', 'workspace'), { recursive: true });
    // The entries of the other modes, which a run switches off and shows too.
    const env = { AUTOMEM_API_URL: endpoint, AUTOMEM_ENDPOINT: endpoint };
    const automem = { config: { endpoint }, env };
    const entries = { automem };
    fs.writeFileSync(file, JSON.stringify({ plugins: { entries }, skills: { entries } }));
    const setup = { mode, scope: 'workspace', endpoint } as const;
    await applyOpenClawSetup({ ...setup, dryRun: true });
    expect(printed()).toContain(`Endpoint: ${shown}\n`);
    expect(printed()).toContain(`"endpoint": "${shown}"`);
    expect(printed()).toContain(`"AUTOMEM_API_URL": "${shown}"`);
    expect(printed()).not.toContain('fake-');

    if (mode !== 'plugin') {
      await applyOpenClawSetup(setup);
      const saved = JSON.parse(fs.readFileSync(file, 'utf8')).skills.entries.automem.env;
      expect(saved.AUTOMEM_API_URL).toBe(endpoint);
      expect(printed()).not.toContain('fake-');
    }

    vi.mocked(console.error).mockClear();
    fs.writeFileSync(file, MALFORMED);
    vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    });
    const args = ['--mode', mode, '--endpoint', endpoint];
    await expect(runOpenClawSetup(args)).rejects.toThrow('exit');
    expect(vi.mocked(console.error).mock.calls.join()).toContain(`": "${shown}"`);
    expect(printed()).not.toContain('fake-');
  });
});

it.each([
  ['https://user:fake-token@host.example/a.tgz?token=fake-1#fake-2', 'https://host.example/a.tgz'],
  ['git+https://fake-token@host.example/a.git#fake-branch', 'git+https://host.example/a.git'],
  ['@scope/package@1.2.3', '@scope/package@1.2.3'],
  ['package@^1.2', "'package@^1.2'"],
  ['/some/folder', '/some/folder'],
  ["/Bob's folder", "'/Bob'\\''s folder'"],
  ['package@https://user:fake-token@host.example/a.tgz', 'YOUR_PLUGIN_SOURCE'],
  ['github:user:fake-token@owner/package', 'YOUR_PLUGIN_SOURCE'],
  ['user:fake-token@host.example/a.tgz', 'YOUR_PLUGIN_SOURCE'],
  ['host.example/a.tgz?token=fake-1', 'YOUR_PLUGIN_SOURCE'],
])('the openclaw preview shows the plugin source %s without a token', async (source, shown) => {
  const args = ['--endpoint', 'https://api.example', '--dry-run', '--plugin-source', source];
  await runOpenClawSetup(['--scope', 'shared', ...args]);
  expect(printed()).toContain(`Would run: openclaw plugins install ${shown} --force\n`);
  expect(printed()).toContain('Would add --accept-capabilities if this OpenClaw knows it');
  expect(printed()).not.toContain('fake-');
});
