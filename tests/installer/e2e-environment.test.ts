import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { findWholeEnvironment } from '../helpers/child-environment.js';

// The end-to-end scripts run the real installer, and with it the code that writes a
// host's configuration. A variable such as GROK_HOME would lead it to the developer's own.

const E2E = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../e2e');
const { childEnv } = (await import(path.join(E2E, 'child-env.mjs'))) as {
  childEnv: (set: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
};

afterEach(() => vi.unstubAllEnvs());

it('passes no host folder, setting or credential on to an end-to-end scenario', () => {
  const names = [
    ...['GROK_HOME', 'HERMES_HOME', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'COPILOT_HOME'],
    ...['OPENCLAW_HOME', 'CURSOR_CONFIG_DIR', 'RAILWAY_TOKEN', 'AUTOMEM_API_KEY'],
  ];
  for (const name of names) vi.stubEnv(name, '/fake/developer/value');
  vi.stubEnv('CI', '1');
  const env = childEnv({ HOME: '/fake/home', CI: undefined, AUTOMEM_NO_ANIM: '1' });
  expect(JSON.stringify(env)).not.toContain('/fake/developer/value');
  expect(env).toMatchObject({
    HOME: '/fake/home',
    AUTOMEM_NO_ANIM: '1',
    PATH: process.env.PATH,
  });
  expect(env).not.toHaveProperty('CI');
  expect(() => childEnv({})).toThrow('HOME of its own');
  expect(() => childEnv({ HOME: process.env.HOME })).toThrow('HOME of its own');
});

it('gives no end-to-end script a copy of the whole environment', () => {
  // child-env.mjs is where the few names that go on are read.
  const scripts = fs
    .readdirSync(E2E)
    .filter((name) => name.endsWith('.mjs') && name !== 'child-env.mjs');
  expect(scripts).toContain('harness.mjs');
  for (const name of scripts) {
    const code = fs.readFileSync(path.join(E2E, name), 'utf8');
    expect(findWholeEnvironment(code), name).toEqual([]);
  }
});

const SPAWN = "import { spawn } from 'node:child_process';\n";
const WHOLE = 'line 2: uses `process.env` as a whole';
const INDIRECT = 'line 2: uses what starts a process other than in a direct call';
const CP = "import * as cp from 'node:child_process';\n";
const NONE = 'line 2: starts a process without an `env`';
it.each([
  ['process.env itself', `${SPAWN}spawn('x', [], { env: process.env });`, WHOLE],
  ['a spread', `${SPAWN}spawn('x', [], { env: { ...process.env, A: '1' } });`, WHOLE],
  ['a copy', `${SPAWN}const env = Object.assign({}, process.env); spawn('x', { env });`, WHOLE],
  ['a name for it', `${SPAWN}const { env } = process;`, 'line 2: uses `process` as a whole'],
  ['another spelling', `${SPAWN}process['env'];`, 'line 2: uses `process` as a whole'],
  ['a longer way', `${SPAWN}globalThis.process.env;`, 'line 2: uses `process` as a whole'],
  ['an import of it', "\nimport { env } from 'node:process';", 'line 2: imports `process`'],
  ['a name read from a variable', '\nprocess.env[name];', WHOLE],
  ['no options', `${SPAWN}spawn('x', []);`, NONE],
  ['options without env', `${SPAWN}spawn('x', [], { cwd: '/' });`, NONE],
  ['env that is undefined', `${SPAWN}spawn('x', [], { env: undefined });`, NONE],
  ['options from elsewhere', `${SPAWN}spawn('x', [], options);`, NONE],
  ['another name', "import { spawnSync as go } from 'child_process';\ngo('x');", NONE],
  ['the whole module', "import * as cp from 'node:child_process';\ncp.exec('x');", NONE],
  ['a default import', "import cp from 'node:child_process';\ncp.fork('x');", NONE],
  ['a promise', `${SPAWN}const run = util.promisify(spawn); run('x');`, NONE],
  ['a terminal', "const { spawn } = await import('node-pty');\nspawn('x', [], {});", NONE],
  ['a late one', "let spawn; ({ spawn } = await import('node-pty'));\nspawn('x', []);", NONE],
  ['its call method', `${SPAWN}spawn.call(null, 'x', [], { env });`, INDIRECT],
  ['a call method of the module', `${CP}cp.spawn.apply(null, ['x', [], { env }]);`, INDIRECT],
  ['a bound copy', `${SPAWN}const go = spawn.bind(null, 'x');`, INDIRECT],
  ['a sequence', `${SPAWN}(0, spawn)('x', [], { env });`, INDIRECT],
  ['a name given later', `${SPAWN}let go; go = spawn;`, INDIRECT],
  ['a name for the module, given later', `${CP}let other; other = cp;`, INDIRECT],
  ['an argument', `${SPAWN}start(spawn, 'x');`, INDIRECT],
  ['the module as an argument', `${CP}start(cp, 'x');`, INDIRECT],
  ['an object', `${SPAWN}const tools = { spawn };`, INDIRECT],
  ['a choice', `${SPAWN}const go = fake ?? spawn;`, INDIRECT],
  ['a wrapper called at once', `${SPAWN}promisify(spawn)('x');`, INDIRECT],
  ['an export', "\nexport { spawn } from 'node:child_process';", 'line 2: loads a module'],
  ['createRequire', "\nimport { createRequire } from 'node:module';", 'line 2: loads a module'],
  ['a late createRequire', "\nconst m = await import('module');", 'line 2: loads a module'],
  ['cluster', "\nimport cluster from 'node:cluster';", 'line 2: loads a module'],
  ['a late cluster', "\nconst c = await import('cluster');", 'line 2: loads a module'],
  ['a hidden one', "\n(await import('node:child_process')).exec('x');", 'line 2: loads a module'],
])('finds a script that passes the environment on: %s', (_name, code, problem) => {
  const found = findWholeEnvironment(code);
  expect(found).toHaveLength(1);
  expect(found[0]).toContain(problem);
});

it('accepts a script that says what a process gets', () => {
  const code = `${SPAWN}const env = childEnv({ HOME: root, PATH: process.env.PATH });
spawn(process.execPath, ['x'], { cwd: root, env });
spawn('x', { env: childEnv({ HOME: root }) });
const go = promisify(spawn);
await go('x', { env });
report({ spawn: 1 }, result.spawn);`;
  expect(findWholeEnvironment(code)).toEqual([]);
});
