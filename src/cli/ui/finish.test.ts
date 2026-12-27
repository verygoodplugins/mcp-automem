import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderFinish } from './finish.js';
import { stripAnsi } from './theme.js';

const pipe = { isTTY: false } as NodeJS.WriteStream;
const terminal = (columns: number) => ({ isTTY: true, columns }) as NodeJS.WriteStream;

describe('ui/finish', () => {
  beforeEach(() => {
    vi.stubEnv('NO_COLOR', '');
    vi.stubEnv('AUTOMEM_ASCII', '');
    vi.stubEnv('TERM', 'xterm-256color');
    vi.stubEnv('WT_SESSION', 'x'); // Windows shows Unicode only in its own terminal.
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('is a title, numbered steps and one guide', () => {
    const text = renderFinish(
      {
        title: 'AutoMem is installed. To finish in Cursor:',
        steps: [{ text: 'Sign in', details: ['with your token'] }, { text: 'Ask it something' }],
        guides: [{ label: 'Cursor', url: 'https://guide.example/cursor/' }],
      },
      terminal(100)
    );
    expect(stripAnsi(text)).toBe(
      [
        '',
        '✓ AutoMem is installed. To finish in Cursor:',
        '',
        '  1. Sign in',
        '     with your token',
        '  2. Ask it something',
        '',
        '  Guide: https://guide.example/cursor/',
        '',
      ].join('\n')
    );
  });

  it('names the tool of each guide when there are several', () => {
    const guides = [
      { label: 'Cursor', url: 'https://guide.example/cursor/' },
      { label: 'Claude Code', url: 'https://guide.example/claude-code/' },
    ];
    const text = renderFinish({ title: 'Done', steps: [], guides }, pipe);
    expect(text).toContain('  Guides:\n');
    expect(text).toContain('    Cursor       https://guide.example/cursor/\n');
    expect(text).toContain('    Claude Code  https://guide.example/claude-code/\n');
  });

  it('names a server that this run created', () => {
    const addresses = [
      { label: 'Your server', url: 'https://new.example' },
      { label: 'MCP bridge', url: 'https://bridge.example/mcp' },
    ];
    const text = renderFinish({ title: 'Done', steps: [], addresses }, pipe);
    expect(text).toContain(
      '\n\n  Your server: https://new.example\n  MCP bridge: https://bridge.example/mcp\n'
    );
  });

  it('puts an optional link after the steps, without a number and in one piece', () => {
    const url = `https://claude.example/?q=${'x'.repeat(120)}`;
    const text = renderFinish(
      {
        title: 'Done',
        steps: [{ text: 'Sign in' }],
        optional: { text: 'To use it elsewhere too, open:', url },
        guides: [{ label: 'Cursor', url: 'https://guide.example/cursor/' }],
      },
      terminal(80)
    );
    expect(stripAnsi(text)).toContain(
      `  1. Sign in\n\n  To use it elsewhere too, open:\n  ${url}\n\n  Guide: `
    );
  });

  it('leaves out what is not there', () => {
    expect(renderFinish({ title: 'Done', steps: [] }, pipe).trim()).toMatch(/^\S+ Done$/);
  });

  it('wraps prose under its step, and leaves commands and links in one piece', () => {
    const command = `Codex: re-run  npx tool install ${'--flag value '.repeat(12)}`.trim();
    const url = `https://example.com/${'a'.repeat(120)}`;
    const prose = 'one two three four five six seven eight nine ten '.repeat(4).trim();
    const steps = [{ text: prose, details: [prose, command] }, { text: command }, { text: url }];
    const text = stripAnsi(renderFinish({ title: 'Done', steps, notes: [prose] }, terminal(60)));
    expect(text).not.toMatch(/[│╭╯]/);
    expect(text.split(command)).toHaveLength(3);
    expect(text).toContain(url);
    const wrapped = text.split('\n').filter((row) => /\b(one|six|ten)\b/.test(row));
    expect(wrapped.length).toBeGreaterThan(9);
    expect(wrapped.every((row) => row.length <= 60)).toBe(true);
    expect(wrapped.slice(1, 5).every((row) => row.startsWith('     '))).toBe(true);
    // A pipe has no width.
    expect(renderFinish({ title: 'Done', steps }, pipe)).toContain(prose);
  });
});
