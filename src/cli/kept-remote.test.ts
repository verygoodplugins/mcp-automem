import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { hostFolderFlag, sameHostCommand, warnAboutOtherBridgeEntries } from './kept-remote.js';

const url = 'https://b.example/mcp';
let said: () => string;

beforeEach(() => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  said = () => warn.mock.calls.join('\n');
});
afterEach(() => vi.restoreAllMocks());

const warnAbout = (entry: object, options: { dryRun?: boolean; isOwn?: () => boolean } = {}) =>
  warnAboutOtherBridgeEntries(
    { memory: { url }, mine: { url, ...entry } },
    { configPath: '/fake/config', owned: { server: 'memory', url }, ...options }
  );

it.each<[string, object, boolean]>([
  ['a bearer token', { bearer_token: 'fake-token' }, true],
  ['a key in env', { env: { AUTOMEM_API_KEY: 'fake-key' } }, true],
  ['a header', { http_headers: { Cookie: 'fake-cookie' } }, true],
  ['an empty token', { bearer_token: '' }, false],
  ['the name of a variable', { bearer_token_env_var: 'MY_TOKEN' }, false],
])('says whether another entry for the bridge holds a token: %s', (_name, entry, holds) => {
  expect(warnAbout(entry)).toBe(true);
  expect(said()).toContain('the MCP server "mine" was left in /fake/config');
  expect(said().includes('may still hold a working token')).toBe(holds);
  expect(said()).not.toContain('fake-');
});

it('says what a dry run would leave, and nothing about an entry of the installer', () => {
  expect(warnAbout({}, { isOwn: () => true })).toBe(false);
  expect(said()).toBe('');
  expect(warnAbout({}, { dryRun: true })).toBe(true);
  expect(said()).toContain('"mine" would be left in');
});

it('prints a command that works from any folder', () => {
  expect(sameHostCommand('grok', { dir: 'a b', rules: 'rules.md', name: "it's" })).toBe(
    `grok --dir '${path.resolve('a b')}' --rules ${path.resolve('rules.md')} --name 'it'\\''s'`
  );
});

it('names the folder in that command unless the command finds it by itself', () => {
  const home = path.join(os.homedir(), '.grok');
  expect(hostFolderFlag(home, '.grok')).toBeUndefined();
  expect(hostFolderFlag(home, '.grok', home)).toBe(home);
  // From a variable such as GROK_HOME, which the user may not have set the next time.
  expect(hostFolderFlag('/fake/grok', '.grok')).toBe('/fake/grok');
});
