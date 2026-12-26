import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyCursorSetup } from './cursor.js';
import { findChangedCursorFiles } from './cursor-project-files.js';
import { runUninstall } from './uninstall.js';

describe('project files of Cursor', () => {
  let root: string;
  let project: string;
  const file = (...parts: string[]) => path.join(project, '.cursor', ...parts);
  const rule = () => file('rules', 'automem.mdc');
  const script = () => file('hooks', 'automem-session-start.mjs');
  const hooks = () => file('hooks.json');
  const edit = (target: string, change: (text: string) => string) =>
    fs.writeFileSync(target, change(fs.readFileSync(target, 'utf8')));
  const setup = (projectName?: string) =>
    applyCursorSetup({ projectDir: project, projectName, quiet: true });

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-cursor-project-'));
    project = path.join(root, 'project');
    fs.mkdirSync(project);
    vi.spyOn(os, 'homedir').mockReturnValue(root);
    for (const name of Object.keys(process.env)) {
      if (name.startsWith('AUTOMEM_')) vi.stubEnv(name, undefined);
    }
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it.each([undefined, 'demo', 'a "quoted" $& name'])(
    'knows its own for the project name %s, whatever the server and version are',
    async (name) => {
      const args = ['-y', '@verygoodplugins/mcp-automem'];
      const mcpServers = { 'my memory': { command: 'npx', args } };
      fs.mkdirSync(path.join(root, '.cursor'));
      fs.writeFileSync(path.join(root, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers }));
      expect(findChangedCursorFiles(project)).toEqual([]);
      await setup(name);
      expect(fs.readFileSync(rule(), 'utf8')).toContain('mcp_my_memory_recall_memory');
      expect(findChangedCursorFiles(project)).toEqual([]);
      for (const it of [rule(), script()]) {
        edit(it, (text) => text.replace(/(-version: )[\d.]+/g, '$10.0.1'));
      }
      expect(findChangedCursorFiles(project)).toEqual([]);
    }
  );

  it.each<[string, (text: string) => string]>([
    ['text at the end', (text) => `${text}mine\n`],
    ['text beside the project name', (text) => text.replace('for demo.', 'for demo. Mine.')],
    ['a line less', (text) => text.replace(/^- \*\*.*\n/m, '')],
    ['no marker', () => 'my own rule'],
  ])('knows a rule with %s from its own', async (_label, change) => {
    await setup('demo');
    edit(rule(), change);
    expect(findChangedCursorFiles(project)).toEqual([rule()]);
  });

  it('takes the hook script and its entry together', async () => {
    await setup();
    const registered = fs.readFileSync(hooks(), 'utf8');
    const generated = fs.readFileSync(script(), 'utf8');
    edit(script(), (text) => `${text}// mine\n`);
    expect(findChangedCursorFiles(project)).toEqual([script(), hooks()]);
    fs.writeFileSync(script(), generated);

    const doc = JSON.parse(registered);
    doc.hooks.sessionStart[0].timeout = 5;
    fs.writeFileSync(hooks(), JSON.stringify(doc));
    expect(findChangedCursorFiles(project)).toEqual([script(), hooks()]);

    // An entry of its own for a script that is gone is no more than a leftover.
    fs.writeFileSync(hooks(), registered);
    fs.rmSync(script());
    expect(findChangedCursorFiles(project)).toEqual([]);
  });

  it('uninstall removes a changed rule too, and names the copy that it keeps', async () => {
    await setup();
    edit(rule(), (text) => `${text}mine\n`);
    const said = vi.spyOn(console, 'log').mockImplementation(() => {});
    await runUninstall({ platform: 'cursor', projectDir: project, yes: true });
    const [copy, ...others] = fs.readdirSync(path.dirname(rule()));
    expect(others).toEqual([]);
    expect(copy).toMatch(/^automem\.mdc\.removed\.\d+$/);
    expect(fs.readFileSync(file('rules', copy), 'utf8')).toMatch(/mine\n$/);
    expect(said.mock.calls.join('\n')).toContain(copy);
  });
});
