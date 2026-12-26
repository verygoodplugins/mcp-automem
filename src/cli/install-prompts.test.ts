import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runInstallCommand } from './install.js';

const prompts = vi.hoisted(() => {
  const unexpected = (name: string) =>
    vi.fn(async (options: { message: string }): Promise<unknown> => {
      throw new Error(`unexpected ${name}: ${options.message}`);
    });
  return {
    promptConfirm: unexpected('promptConfirm'),
    promptMultiselect: unexpected('promptMultiselect'),
    promptPassword: unexpected('promptPassword'),
    promptSelect: unexpected('promptSelect'),
    promptText: unexpected('promptText'),
  };
});

vi.mock('./ui/prompts.js', () => ({
  cancelable: (promise: Promise<unknown>) => promise,
  promptCaption: () => {},
  ...prompts,
}));

const KEY = 'fake-typed-key';

/** Every question of the run, in the order in which it was asked. */
const asked = () =>
  Object.values(prompts)
    .flatMap((prompt) =>
      prompt.mock.calls.map(([{ message }], index) => ({
        message,
        order: prompt.mock.invocationCallOrder[index],
      }))
    )
    .sort((a, b) => a.order - b.order)
    .map(({ message }) => message);

describe('interactive install against a server that needs a key', () => {
  let root: string;
  let server: http.Server;
  let output: string;
  const recalls: Array<string | undefined> = [];

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-install-prompts-'));
    recalls.length = 0;
    for (const prompt of Object.values(prompts)) prompt.mockClear();
    server = http.createServer((req, res) => {
      const isHealth = req.url === '/health';
      if (!isHealth) recalls.push(req.headers.authorization);
      const allowed = isHealth || req.headers.authorization === `Bearer ${KEY}`;
      res.writeHead(allowed ? 200 : 401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'healthy', falkordb: 'ok', results: [], count: 0 }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    for (const name of Object.keys(process.env)) {
      if (/^(CLAUDE_PLUGIN_OPTION|AUTOMEM)_/.test(name)) vi.stubEnv(name, undefined);
    }
    vi.stubEnv('HOME', root);
    vi.stubEnv('NO_COLOR', '1');
    vi.stubEnv('AUTOMEM_NO_ANIM', '1');
    vi.spyOn(process, 'cwd').mockReturnValue(root);
    output = '';
    const capture = (chunk: unknown) => {
      output += String(chunk);
      return true;
    };
    vi.spyOn(process.stdout, 'write').mockImplementation(capture);
    vi.spyOn(process.stderr, 'write').mockImplementation(capture);
    vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit ${code}: ${output}`);
    });
    vi.stubGlobal(
      'process',
      Object.create(process, {
        stdin: { value: { isTTY: true, on() {}, off() {}, resume() {}, pause() {} } },
        stdout: { value: Object.create(process.stdout, { isTTY: { value: true } }) },
      })
    );
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('asks for it once, uses it and never prints it', async () => {
    const { port } = server.address() as { port: number };
    prompts.promptConfirm.mockResolvedValueOnce(true);
    prompts.promptPassword.mockResolvedValueOnce(`${KEY}\n`);

    // A hosted target with its URL given: no earlier question asks for the key.
    await runInstallCommand([
      ...['--target', 'cloud', '--cloud-provider', 'instapods'],
      ...['--endpoint', `http://127.0.0.1:${port}`, '--no-agent-install', '--no-welcome'],
    ]);

    expect(prompts.promptConfirm).toHaveBeenCalledTimes(1);
    expect(prompts.promptPassword).toHaveBeenCalledTimes(1);
    expect(recalls).toEqual([undefined, `Bearer ${KEY}`]);
    expect(fs.readFileSync(path.join(root, '.env'), 'utf8')).toContain(`AUTOMEM_API_KEY=${KEY}`);
    expect(output).toContain('AutoMem is installed');
    expect(output).not.toContain(KEY);
  });

  it('asks about a bridge last, and says before the approval why it is not used', async () => {
    const { port } = server.address() as { port: number };
    const url = `http://127.0.0.1:${port}`;
    prompts.promptText.mockResolvedValueOnce(url).mockResolvedValueOnce(`${url}/mcp`);
    prompts.promptPassword.mockResolvedValueOnce(KEY);
    let plan = '';
    prompts.promptConfirm.mockImplementationOnce(async () => {
      plan = output;
      return false;
    });

    await runInstallCommand(['--target', 'existing', '--clients', 'grok', '--no-welcome']);

    expect(asked()).toEqual([
      'AutoMem API URL',
      expect.stringContaining('AutoMem API key'),
      expect.stringContaining('MCP bridge URL'),
      'Apply this AutoMem install plan?',
    ]);
    expect(plan).toContain('Please note');
    expect(plan).toContain('is the address of the AutoMem API');
    const command = output.slice(output.indexOf('ready to re-run'));
    expect(command).toContain('--transport stdio');
    expect(command).not.toContain('--mcp-url');
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it.each([
    ['instapods', []],
    ['railway', [expect.stringContaining("Railway CLI isn't installed")]],
  ])('asks for a missing key before it asks about a bridge (%s)', async (provider, first) => {
    // Without the Railway CLI, the user pastes the address and the key there too.
    fs.writeFileSync(path.join(root, 'railway'), '#!/bin/sh\nexit 127\n', { mode: 0o755 });
    vi.stubEnv('PATH', `${root}${path.delimiter}${process.env.PATH}`);
    const { port } = server.address() as { port: number };
    prompts.promptConfirm.mockResolvedValueOnce(true);
    if (first.length > 0) prompts.promptConfirm.mockResolvedValueOnce(false);
    prompts.promptSelect.mockResolvedValueOnce('paste');
    prompts.promptText.mockResolvedValueOnce(`http://127.0.0.1:${port}`).mockResolvedValueOnce('');
    prompts.promptPassword.mockResolvedValueOnce('').mockResolvedValueOnce(KEY);

    await runInstallCommand([
      ...['--target', 'cloud', '--cloud-provider', provider],
      ...['--clients', 'grok', '--no-welcome'],
    ]);

    expect(asked()).toEqual([
      'Apply this AutoMem install plan?',
      ...first,
      expect.stringContaining('Set up AutoMem on'),
      'AutoMem API URL',
      expect.stringContaining('AutoMem API key (leave blank'),
      'AutoMem API key',
      expect.stringContaining('MCP bridge URL'),
    ]);
    expect(fs.readFileSync(path.join(root, '.grok', 'config.toml'), 'utf8')).toContain(KEY);
    expect(output).not.toContain(KEY);
  });

  it('asks about a bridge after the question about an older Cursor install', async () => {
    const { port } = server.address() as { port: number };
    const url = `http://127.0.0.1:${port}`;
    const file = path.join(root, '.cursor', 'mcp.json');
    const entry = { command: 'npx', args: ['-y', '@verygoodplugins/mcp-automem'] };
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(
      file,
      JSON.stringify({ mcpServers: { memory: { ...entry, env: { AUTOMEM_API_URL: url } } } })
    );
    prompts.promptText.mockResolvedValueOnce(url).mockResolvedValueOnce('');
    prompts.promptPassword.mockResolvedValueOnce(KEY);
    prompts.promptConfirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    await runInstallCommand(['--target', 'existing', '--clients', 'cursor', '--no-welcome']);

    expect(asked()).toEqual([
      'AutoMem API URL',
      expect.stringContaining('AutoMem API key'),
      expect.stringContaining('older file-based Cursor install'),
      expect.stringContaining('MCP bridge URL'),
      'Apply this AutoMem install plan?',
    ]);
  });

  it('names a command that can be pasted when no tool was connected', async () => {
    const { port } = server.address() as { port: number };
    prompts.promptText.mockResolvedValueOnce(`http://127.0.0.1:${port}`);
    prompts.promptPassword.mockResolvedValueOnce(KEY);
    prompts.promptMultiselect.mockResolvedValueOnce([]);
    prompts.promptConfirm.mockResolvedValueOnce(true).mockResolvedValueOnce(true);

    await runInstallCommand(['--target', 'existing', '--no-welcome']);

    expect(output).toMatch(
      /Connect one, here Claude Code: npx \S+ install --clients claude-code\s*\n/
    );
  });
});
