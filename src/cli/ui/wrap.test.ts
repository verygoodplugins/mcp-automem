import { afterEach, describe, expect, it, vi } from 'vitest';
import { API_KEY_PROMPT_CAPTION } from '../cloud/installer-bridge.js';
import { promptCaption } from './prompts.js';
import { stripAnsi } from './theme.js';
import { wrapRows } from './wrap.js';

const pipe = { isTTY: false } as NodeJS.WriteStream;
const terminal = (columns: number) => ({ isTTY: true, columns }) as NodeJS.WriteStream;
const PROSE = 'one two three four five six seven eight nine ten eleven twelve';

describe('ui/wrap', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('breaks between words and indents the rest as far as the mark is wide', () => {
    const rows = wrapRows('\x1b[2m→\x1b[0m ', PROSE, terminal(40));
    expect(rows.map(stripAnsi)).toEqual([
      '→ one two three four five six seven',
      '  eight nine ten eleven twelve',
    ]);
  });

  it('styles each row on its own, and never its indent', () => {
    const rows = wrapRows('  ', PROSE, terminal(40), (row) => `<${row}>`);
    expect(rows).toEqual([
      '  <one two three four five six seven>',
      '  <eight nine ten eleven twelve>',
    ]);
  });

  it('keeps the line breaks of the text, and a command in one piece', () => {
    const command = `npx tool install ${'--flag value '.repeat(6)}`.trim();
    expect(wrapRows('- ', `Run this:\n${command}`, terminal(40))).toEqual([
      '- Run this:',
      `  ${command}`,
    ]);
  });

  it('leaves the text whole where there is no width', () => {
    expect(wrapRows('- ', PROSE, pipe)).toEqual([`- ${PROSE}`]);
  });

  it('wraps the caption above the API key prompt', () => {
    let written = '';
    const stdout = Object.create(process.stdout, {
      isTTY: { value: true },
      columns: { value: 80 },
      write: { value: (chunk: string) => Boolean((written += chunk)) },
    });
    vi.stubGlobal('process', Object.create(process, { stdout: { value: stdout } }));

    promptCaption(API_KEY_PROMPT_CAPTION);

    const rows = stripAnsi(written).trimEnd().split('\n');
    expect(rows.length).toBeGreaterThan(2);
    expect(rows.every((row) => row.length <= 80)).toBe(true);
    expect(rows.join(' ')).toBe(API_KEY_PROMPT_CAPTION);
  });
});
