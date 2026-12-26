import path from 'node:path';
import { expect, it } from 'vitest';
import config from '../../vitest.config.js';
import { forgetHostVariables } from './host-variables.js';

const NAMES = [
  ...['AUTOMEM_API_KEY', 'AUTOMEM_MCP_TOKEN', 'CLAUDE_CONFIG_DIR', 'CLAWDBOT_HOME', 'CODEX_HOME'],
  // Where Claude Code keeps its list of plugins, which the installer reads.
  'CLAUDE_CODE_PLUGIN_CACHE_DIR',
  ...['COPILOT_HOME', 'CURSOR_CONFIG_DIR', 'GROK_HOME', 'HERMES_HOME', 'OPENCLAW_HOME'],
];

it('forgets what the shell exports for AutoMem and the hosts, and nothing else', () => {
  const others = { PATH: 'p', HOME: 'h', TMPDIR: 't', MY_CODEX_HOME: 'x' };
  const env: NodeJS.ProcessEnv = { ...others };
  for (const name of NAMES) env[name] = 'fake';
  forgetHostVariables(env);
  expect(env).toEqual(others);
});

it('does so before every test file', () => {
  const here = path.join('tests', 'helpers', 'host-variables.ts');
  expect([config.test?.setupFiles].flat().map((file) => path.normalize(file!))).toContain(here);
  // With the exports in the shell, this is what the setup file is for.
  expect(Object.keys(process.env).filter((name) => NAMES.includes(name))).toEqual([]);
});
