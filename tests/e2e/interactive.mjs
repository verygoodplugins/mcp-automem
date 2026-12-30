// AutoMem installer — INTERACTIVE route harness.
//
// The scenario matrix in harness.mjs drives the headless (--yes / flags) path and
// never exercises the actual prompts. This harness spawns the real installer in a
// PTY (so prompts get a TTY), drives each route by sending keystrokes, and asserts
// the rendered plan — catching prompt-flow / rendering regressions before review.
//
// Every scenario runs `install --dry-run` in a throwaway HOME + cwd, so nothing is
// written and no Docker/agent side effects occur (dry-run short-circuits before
// any write). CI=1 disables the splash + reveal animation for deterministic output;
// the prompts themselves depend on the TTY, not CI, so they still run.
//
// Usage:
//   node tests/e2e/interactive.mjs            # all routes
//   node tests/e2e/interactive.mjs claude     # filter by name substring
//
// Requires a build first (uses dist/index.js) and node-pty (devDependency).

import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { childEnv } from './child-env.mjs';
import { createBridgeMock } from './mock-bridge.mjs';

const DIST = path.resolve(fileURLToPath(new URL('../../dist/index.js', import.meta.url)));
if (!existsSync(DIST)) {
  console.error(`FATAL: ${DIST} missing — run \`npm run build\` first.`);
  process.exit(2);
}

// node-pty's prebuilt macOS/Linux spawn-helper sometimes lands without its
// executable bit after install, which makes pty.fork throw "posix_spawnp failed".
// Restore it here so the harness survives a fresh `npm install`.
function ensureSpawnHelperExecutable() {
  if (process.platform === 'win32') return;
  const helper = path.resolve(
    fileURLToPath(new URL('../../node_modules/node-pty/prebuilds/', import.meta.url)),
    `${process.platform}-${process.arch}`,
    'spawn-helper'
  );
  try {
    if (existsSync(helper) && (statSync(helper).mode & 0o111) === 0) {
      chmodSync(helper, 0o755);
    }
  } catch {
    /* best effort */
  }
}
ensureSpawnHelperExecutable();

let spawn;
try {
  ({ spawn } = await import('node-pty'));
} catch (err) {
  console.error(`FATAL: node-pty not available (${err.message}). Run \`npm install\`.`);
  process.exit(2);
}

const ANSI = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g;
// Also strip OSC 8 hyperlinks (and other OSC) so expectations see clean label text.
const OSC = /\x1B][^\x07\x1B]*(\x07|\x1B\\)/g;
const strip = (s) => s.replace(OSC, '').replace(ANSI, '');
const KEY = { enter: '\r', down: '\x1B[B', up: '\x1B[A', space: ' ' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ENDPOINT = 'http://127.0.0.1:8001';

const BRIDGE_URL = (await createBridgeMock()).mcpUrl;

// The answers to each question, so that a changed order is one change below.
const downs = (count) => Array.from({ length: count }, () => ({ send: KEY.down }));
const pick = (waitFor, index) => [{ waitFor }, ...downs(index), { send: KEY.enter }];
// The menu lists local first, then cloud, then existing.
const target = (index) => pick(/Where should AutoMem keep your memories/, index);
const LOCAL = [
  ...target(0),
  { waitFor: /Local AutoMem server directory/, send: KEY.enter }, // accept default
];
const cloud = (index) => [...target(1), ...pick(/set up your hosted AutoMem/, index)];
const EXISTING = target(2);
const API_URL = [{ waitFor: /AutoMem API URL/, send: ENDPOINT }, { send: KEY.enter }];
// The last question, asked when a chosen tool can use a bridge. Blank keeps the connection local.
const NO_BRIDGE = [{ waitFor: /MCP bridge URL/, send: KEY.enter }];
const BLANK_KEY_PROMPT = [{ waitFor: /AutoMem API key/, send: KEY.enter }]; // blank
// `index` follows AGENT_CLIENTS: codex, claude-code, cursor, openclaw, hermes, grok.
const tool = (index) => [
  { waitFor: /to which AI tools/ },
  ...downs(index),
  { send: KEY.space },
  { send: KEY.enter },
];
const NO_TOOLS = [
  { waitFor: /to which AI tools/, send: KEY.enter }, // submit empty
  { waitFor: /Continue anyway/, send: 'y' }, // zero-agent guard confirm
  { send: KEY.enter },
];

const SCENARIOS = [
  {
    name: 'existing-cursor',
    description: 'existing endpoint, full interactive (cursor plugin, the default)',
    steps: [...EXISTING, ...API_URL, ...BLANK_KEY_PROMPT, ...tool(2), ...NO_BRIDGE],
    expect: [
      /Install review/,
      /Install the Cursor plugin/,
      /plugins\/local\/automem/,
      /cursor\/connection\.json/,
      /Dry run only/,
    ],
    notExpect: [
      /mcp\.json/,
      /AutoMem install canceled/,
      /restart cursor/i,
      /Customize → Automem → Configure/,
    ],
  },
  {
    name: 'existing-cursor-files',
    description: 'existing + Cursor in files mode (mcp.json + project rule and hook)',
    args: ['--cursor-mode', 'files'],
    steps: [...EXISTING, ...API_URL, ...BLANK_KEY_PROMPT, ...tool(2), ...NO_BRIDGE],
    expect: [
      /Install review/,
      /Grok Build desktop app \(formerly Cursor\) integration/,
      /\.cursor\/rules\/automem\.mdc/,
      /Dry run only/,
    ],
    notExpect: [/plugins\/local\/automem/, /AutoMem install canceled/],
  },
  {
    name: 'existing-claude-plugin',
    description: 'existing + Claude Code plugin without the claude CLI (manual step, no write)',
    steps: [...EXISTING, ...API_URL, ...BLANK_KEY_PROMPT, ...tool(1), ...NO_BRIDGE],
    expect: [/Install the Claude Code plugin/, /recommended/, /Dry run only/],
    notExpect: [/settings\.json/],
  },
  {
    name: 'existing-claude-settings',
    description: 'existing + Claude Code in settings mode (writes settings.json)',
    args: ['--claude-code-mode', 'settings'],
    steps: [...EXISTING, ...API_URL, ...BLANK_KEY_PROMPT, ...tool(1), ...NO_BRIDGE],
    expect: [/Install Claude Code integration/, /settings\.json/, /Dry run only/],
    notExpect: [/Install the Claude Code plugin/],
  },
  {
    name: 'cloud-instapods',
    description: 'hosted cloud → InstaPods: provider select → no resolve paste → setup-page plan',
    steps: [...cloud(0), ...NO_TOOLS],
    // InstaPods opens the setup page + pastes during apply, so dry-run shows the
    // provision step and never prompts for a URL/token in resolve.
    expect: [
      /Set up AutoMem on InstaPods/,
      /Install review/,
      /setup\s+hosted cloud/,
      /Dry run only/,
    ],
    notExpect: [/AutoMem API URL/, /AutoMem install canceled/],
  },
  {
    name: 'cloud-other',
    description: 'hosted cloud → Other: provider select → paste URL + key up front',
    steps: [...cloud(2), ...API_URL, ...BLANK_KEY_PROMPT, ...NO_TOOLS],
    // 'other' pastes up front like an existing endpoint — verify, no provision step.
    expect: [/Verify AutoMem endpoint/, /Install review/, /setup\s+hosted cloud/, /Dry run only/],
    notExpect: [
      /Set up AutoMem on InstaPods/,
      /Deploy AutoMem on Railway/,
      /AutoMem install canceled/,
    ],
  },
  {
    name: 'cloud-railway',
    description: 'hosted cloud → Railway (guided): provider select → no paste → provision plan',
    steps: [...cloud(1), ...NO_TOOLS],
    // Railway provisions endpoint+token during apply (via the railway CLI), so
    // dry-run shows the provision step and never prompts for a URL/token.
    expect: [/Deploy AutoMem on Railway/, /Install review/, /setup\s+hosted cloud/, /Dry run only/],
    notExpect: [/AutoMem API URL/, /Deploy AutoMem on InstaPods/, /AutoMem install canceled/],
  },
  {
    name: 'local',
    description: 'local docker: target → dir prompt → no agents (dry-run, no docker)',
    steps: [...LOCAL, ...NO_TOOLS],
    expect: [/Prepare local AutoMem server/, /setup\s+local docker/, /Dry run only/],
    notExpect: [/AutoMem install canceled/],
  },
  {
    name: 'existing-grok',
    description: 'existing endpoint, full interactive (grok, last in the list)',
    steps: [...EXISTING, ...API_URL, ...BLANK_KEY_PROMPT, ...tool(5), ...NO_BRIDGE],
    expect: [
      /Install review/,
      /Grok Build CLI integration/,
      /\.grok\/config\.toml/,
      /\.grok\/AGENTS\.md/,
      // A dry run lists those paths but must say, right under them, that it
      // writes nothing — otherwise the review reads like an applied install.
      /dry run/,
      /nothing is written/,
      /Dry run only/,
      // On a TTY, dropping --dry-run is enough to apply; the headless variant
      // (which also needs --yes) must not leak into the interactive closer.
      /run the same command without --dry-run/,
    ],
    notExpect: [
      /AutoMem install canceled/,
      /each changed file keeps a \.bak copy/,
      /--yes/,
      /AUTOMEM_DRY_RUN/,
    ],
  },
  {
    name: 'existing-bridge',
    description: 'existing endpoint + MCP bridge: OAuth, so the key is dropped and no .env',
    steps: [
      ...EXISTING,
      ...API_URL,
      ...BLANK_KEY_PROMPT,
      ...tool(5),
      { waitFor: /MCP bridge URL/, send: BRIDGE_URL },
      { send: KEY.enter },
    ],
    expect: [/mcp bridge/, /connection: MCP bridge at .*sign in with OAuth/, /Dry run only/],
    notExpect: [/Write AutoMem environment/, /AutoMem install canceled/],
  },
  {
    name: 'existing-none',
    description: 'zero-agent guard: empty multiselect -> explicit confirm -> review says no agents',
    steps: [...EXISTING, ...API_URL, ...BLANK_KEY_PROMPT, ...NO_TOOLS],
    expect: [
      /No AI tools selected/,
      /Install review/,
      /no AI tools/,
      /none selected — nothing will be connected/,
      /Dry run only/,
    ],
    notExpect: [/AutoMem install canceled/],
  },
];

async function run(scenario) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'automem-itest-home-'));
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'automem-itest-cwd-'));
  // Stand-ins that hide a real docker and claude, whose state would change the prompts
  // and the plan.
  const bin = path.join(home, '.e2e-bin');
  mkdirSync(bin);
  for (const name of ['docker', 'claude']) {
    writeFileSync(path.join(bin, name), '#!/bin/sh\nexit 127\n', { mode: 0o755 });
  }
  // Client detection follows host variables such as HERMES_HOME, and every AutoMem setting
  // answers a question or changes a default. Neither is passed on.
  const env = childEnv({
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    HOME: home,
    CI: '1',
    AUTOMEM_NO_ANIM: '1',
    FORCE_COLOR: '1',
  });

  const term = spawn(process.execPath, [DIST, 'install', '--dry-run', ...(scenario.args ?? [])], {
    name: 'xterm-color',
    cols: 100,
    rows: 40,
    cwd,
    env,
  });

  let buf = '';
  term.onData((d) => {
    buf += d;
  });
  let exitCode = null;
  const exited = new Promise((res) =>
    term.onExit(({ exitCode: c }) => {
      exitCode = c;
      res();
    })
  );

  const waitFor = async (re, timeout = 8000) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (re.test(strip(buf))) return;
      await sleep(40);
    }
    throw new Error(`timeout waiting for ${re}`);
  };

  try {
    for (const step of scenario.steps) {
      if (step.waitFor) await waitFor(step.waitFor);
      if (step.send !== undefined) {
        await sleep(90);
        term.write(step.send);
      }
    }
    await Promise.race([exited, sleep(10000)]);
    // A null exitCode means the installer never exited within the race window —
    // treat that as a failure (a hang/regression), not a pass.
    const timedOut = exitCode === null;
    const out = strip(buf);
    const missing = (scenario.expect || []).filter((re) => !re.test(out));
    const unexpected = (scenario.notExpect || []).filter((re) => re.test(out));
    const ok = !timedOut && exitCode === 0 && missing.length === 0 && unexpected.length === 0;
    return {
      name: scenario.name,
      ok,
      exitCode,
      timedOut,
      missing: missing.map((r) => r.source),
      unexpected: unexpected.map((r) => r.source),
      tail: ok ? '' : `${timedOut ? '[did not exit within 10s]\n' : ''}${out.slice(-700)}`,
    };
  } finally {
    try {
      term.kill();
    } catch {
      /* already exited */
    }
    rmSync(home, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }
}

const filter = process.argv[2];
const selected = filter ? SCENARIOS.filter((s) => s.name.includes(filter)) : SCENARIOS;
let passed = 0;
let failed = 0;

for (const scenario of selected) {
  process.stdout.write(`▶ ${scenario.name} … `);
  let result;
  try {
    result = await run(scenario);
  } catch (err) {
    result = {
      name: scenario.name,
      ok: false,
      missing: [String(err.message)],
      unexpected: [],
      tail: '',
    };
  }
  if (result.ok) {
    passed += 1;
    console.log('pass');
  } else {
    failed += 1;
    console.log('FAIL');
    if (result.timedOut) console.log('   timed out: installer did not exit within 10s');
    if (result.missing.length) console.log(`   missing: ${result.missing.join(' | ')}`);
    if (result.unexpected.length) console.log(`   unexpected: ${result.unexpected.join(' | ')}`);
    if (result.exitCode != null && result.exitCode !== 0)
      console.log(`   exit: ${result.exitCode}`);
    if (result.tail)
      console.log(
        `   tail:\n${result.tail
          .split('\n')
          .map((l) => '     ' + l)
          .join('\n')}`
      );
  }
}

console.log(`\nInteractive routes: ${selected.length}  passed: ${passed}  failed: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
