import { describe, expect, it, vi } from 'vitest';
import {
  hyperlink,
  makeTheme,
  padEndVisible,
  repeatVisible,
  stripAnsi,
  visibleLength,
} from './theme.js';
import { bulletList, keyValueRows, statusMark } from './table.js';
import { badge, makeLogger, noteBox, sectionTitle } from './messages.js';
import { renderNotes, renderSuccessCard, renderSuccessOutro } from './brand.js';
import { escapeCliText, formatJson, joinCliList, truncateCliText } from './output.js';
import { animationEnabled, revealHeroLine, revealLines } from './animate.js';
import { startChecklist } from './checklist.js';
import { startSpinner } from './tasks.js';
import { WORDMARK_WIDTH, centerBlock, centerLine } from '../install-ui.js';

const stream = process.stdout;

describe('ui/theme', () => {
  it('emits no ANSI when color is never, and ANSI when always', () => {
    const plain = makeTheme(stream, { color: 'never', symbols: 'ascii' });
    expect(plain.color).toBe(false);
    expect(plain.style.gold('hi')).toBe('hi');
    expect(plain.style.inverseGold('hi')).toBe('[hi]');
    expect(plain.link('https://example.com', 'label\x1b')).toBe('label%1B');
    expect(plain.link('https://example.com', 'label\x1b')).not.toContain('\x1b]8;');

    const colored = makeTheme(stream, { color: 'always', symbols: 'unicode' });
    expect(colored.style.gold('hi')).toContain('\x1b[');
    expect(stripAnsi(colored.style.gold('hi'))).toBe('hi');
    const prevTerm = process.env.TERM;
    process.env.TERM = 'xterm-256color';
    try {
      const linked = makeTheme(stream, { color: 'always', symbols: 'unicode' });
      expect(linked.link('https://example.com', 'label')).toContain('\x1b]8;');
      expect(stripAnsi(linked.link('https://example.com', 'docs'))).toBe('docs');
    } finally {
      if (prevTerm === undefined) delete process.env.TERM;
      else process.env.TERM = prevTerm;
    }
  });

  it('switches symbol sets between unicode and ascii', () => {
    expect(makeTheme(stream, { symbols: 'unicode' }).symbol.check).toBe('✓');
    expect(makeTheme(stream, { symbols: 'ascii' }).symbol.check).toBe('+');
    expect(makeTheme(stream, { symbols: 'ascii' }).symbol.arrow).toBe('->');
  });

  it('auto mode never colors a non-TTY even when FORCE_COLOR is set', () => {
    const prev = process.env.FORCE_COLOR;
    process.env.FORCE_COLOR = '1';
    try {
      const notty = { isTTY: false } as unknown as NodeJS.WriteStream;
      expect(makeTheme(notty, {}).color).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.FORCE_COLOR;
      else process.env.FORCE_COLOR = prev;
    }
  });

  it('measures and pads by visible width, ignoring ANSI', () => {
    const colored = makeTheme(stream, { color: 'always' }).style.gold('abc');
    expect(visibleLength(colored)).toBe(3);
    expect(visibleLength(padEndVisible(colored, 6))).toBe(6);
    expect(repeatVisible('-', 4)).toBe('----');
    expect(repeatVisible('-', -2)).toBe('');
  });

  it('percent-encodes control characters in hyperlink labels', () => {
    const rendered = hyperlink('https://example.com/path', 'label\x1b\x07\n\x7f');

    expect(rendered).toContain('label%1B%07%0A%7F');
    expect(stripAnsi(rendered)).toBe('label%1B%07%0A%7F');
    expect(visibleLength(rendered)).toBe('label%1B%07%0A%7F'.length);
  });

  it('percent-encodes fallback text when hyperlink URLs are invalid', () => {
    expect(hyperlink('not a url', 'label\x1b')).toBe('label%1B');
    expect(hyperlink('file:///tmp/example', 'label\x07')).toBe('label%07');
    expect(hyperlink('<prompted>/health')).toBe('<prompted>/health');
  });

  it('does not emit OSC 8 when TERM=dumb even if the stream is a color TTY', () => {
    const prev = process.env.TERM;
    process.env.TERM = 'dumb';
    try {
      const tty = { isTTY: true } as unknown as NodeJS.WriteStream;
      const theme = makeTheme(tty, { color: 'always' });
      expect(theme.color).toBe(true);
      expect(theme.link('https://example.com', 'docs')).toBe('docs');
      expect(theme.link('https://example.com')).not.toContain('\x1b]8;');
    } finally {
      if (prev === undefined) delete process.env.TERM;
      else process.env.TERM = prev;
    }
  });
});

describe('ui/table', () => {
  const theme = makeTheme(stream, { color: 'never', symbols: 'ascii' });

  it('renders aligned key/value rows with status marks', () => {
    const rendered = keyValueRows(
      [
        { label: 'mode', value: 'existing', status: 'ok' },
        { label: 'endpoint', value: 'https://x', status: 'warn' },
      ],
      theme
    );
    expect(rendered).toContain('mode');
    expect(rendered).toContain('existing');
    expect(rendered).toContain('https://x');
    expect(rendered.split('\n')).toHaveLength(2);
  });

  it('marks status with ascii glyphs in plain mode', () => {
    expect(statusMark(theme, 'ok')).toBe('+');
    expect(statusMark(theme, 'error')).toBe('x');
    expect(statusMark(theme, 'warn')).toBe('!');
    expect(statusMark(theme, 'muted')).toBe('-');
  });

  it('returns empty string for no rows', () => {
    expect(keyValueRows([], theme)).toBe('');
    expect(bulletList(['a', 'b'], theme)).toContain('a');
  });
});

describe('ui/messages', () => {
  const theme = makeTheme(stream, { color: 'never', symbols: 'ascii' });

  it('renders badges and section titles', () => {
    expect(badge('verify', theme, 'dim')).toBe('[verify]');
    expect(badge('automem', theme)).toBe('[automem]'); // inverseGold falls back to brackets
    expect(sectionTitle('Stages', theme)).toContain('Stages');
  });

  it('routes makeLogger diagnostics to stderr, everything else to the out stream', () => {
    let outBuf = '';
    let errBuf = '';
    const fakeOut = {
      write: (s: string) => {
        outBuf += s;
        return true;
      },
      isTTY: false,
    } as unknown as NodeJS.WriteStream;
    const origErrWrite = process.stderr.write.bind(process.stderr);
    (process.stderr as unknown as { write: (s: string) => boolean }).write = (s: string) => {
      errBuf += s;
      return true;
    };
    try {
      const logger = makeLogger(fakeOut);
      logger.info('info-line');
      logger.ok('ok-line');
      logger.error('error-line');
      expect(outBuf).toContain('info-line');
      expect(outBuf).toContain('ok-line');
      expect(outBuf).not.toContain('error-line'); // diagnostics never touch stdout
      expect(errBuf).toContain('error-line');
    } finally {
      (process.stderr as unknown as { write: typeof origErrWrite }).write = origErrWrite;
    }
  });

  it('frames a note box with rules', () => {
    const box = noteBox('Title', ['line one'], stream);
    expect(box).toContain('Title');
    expect(box).toContain('line one');
  });
});

describe('ui/output', () => {
  it('escapes and truncates control-laden text', () => {
    expect(escapeCliText('a\nb\t')).toBe('a\\nb\\t');
    expect(truncateCliText('abcdef', 5)).toBe('ab...');
    expect(joinCliList([], { empty: 'none' })).toBe('none');
    expect(joinCliList(['a', 'b', 'c'], { maxItems: 2 })).toBe('a, b, +1 more');
  });

  it('formats json defensively', () => {
    expect(formatJson({ a: 1 })).toContain('"a": 1');
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(formatJson(circular)).toBe('null');
  });
});

describe('ui/brand', () => {
  it('renders a branded success outro with the title and next steps', () => {
    const outro = renderSuccessOutro('AutoMem is installed', ['endpoint  https://x'], stream);
    expect(outro).toContain('AutoMem is installed');
    expect(outro).toContain('endpoint  https://x');
  });

  it('renderSuccessCard falls back to a clean outro without color/unicode (CI/pipe)', () => {
    const card = renderSuccessCard('AutoMem is installed', ['endpoint  https://x'], stream);
    expect(card).toContain('AutoMem is installed');
    expect(card).toContain('endpoint  https://x');
    // non-TTY fallback must not emit a box border or cursor escapes
    expect(card).not.toContain('╭');
  });

  const terminal = (columns: number) => ({ isTTY: true, columns }) as NodeJS.WriteStream;
  const inTerminal = (run: () => void) => {
    vi.stubEnv('NO_COLOR', '');
    vi.stubEnv('AUTOMEM_ASCII', '');
    vi.stubEnv('TERM', 'xterm-256color');
    vi.stubEnv('WT_SESSION', 'x'); // Windows shows Unicode only in its own terminal.
    try {
      run();
    } finally {
      vi.unstubAllEnvs();
    }
  };

  it.each([40, 80, 200])('keeps every row of the card inside its border at %i columns', (columns) =>
    inTerminal(() => {
      const url = `https://${'long-bridge-name-'.repeat(8)}.example/mcp`;
      const { link } = makeTheme(terminal(columns));
      const lines = [
        `MCP bridge  ${link(url)}`,
        'The sign-in page asks for your AutoMem API token. It is the one that you were given for the server of this bridge, and it goes nowhere else.',
        url,
      ];
      const card = renderSuccessCard('AutoMem is installed', lines, terminal(columns));
      // The mascot above it has a frame of its own.
      const rows = card.slice(card.lastIndexOf('╭')).split('\n');
      const box = rows.filter((row) => row.trim());
      expect(new Set(box.map((row) => stripAnsi(row).trim().length)).size).toBe(1);
      expect(visibleLength(box[0])).toBeLessThanOrEqual(columns);
      expect(box.slice(1, -1).every((row) => /^│.*│$/.test(stripAnsi(row)))).toBe(true);
      // Nothing is lost, and no word is cut unless it is longer than a row.
      const text = box.map((row) => stripAnsi(row).replace(/[│╭╮╰╯─]/g, '')).join(' ');
      expect(text.replace(/\s+/g, ' ')).toContain('It is the one that you were given');
      expect(text.replace(/\s+/g, '')).toContain(url);
    })
  );

  it('prints notes without a border, and leaves commands and links in one piece', () =>
    inTerminal(() => {
      const command = `npx tool install ${'--flag value '.repeat(12)}`.trim();
      const url = `https://example.com/${'a'.repeat(120)}`;
      const prose = 'No .env was written. one two three four five six seven eight nine ten '
        .repeat(4)
        .trim();
      const text = stripAnsi(renderNotes('Good to know', [prose, command, url], terminal(60)));
      expect(text).not.toMatch(/[│╭╯]/);
      expect(text).toContain(command);
      expect(text).toContain(url);
      const wrapped = text.split('\n').filter((row) => /one|six|ten/.test(row));
      expect(wrapped.length).toBeGreaterThan(1);
      expect(wrapped.every((row) => row.length <= 60)).toBe(true);
    }));

  it('prints nothing for no notes', () => {
    expect(renderNotes('Good to know', [], stream)).toBe('');
  });
});

describe('ui/checklist', () => {
  it('degrades pending/running glyphs to ASCII when unicode is off', () => {
    const prev = process.env.AUTOMEM_ASCII;
    process.env.AUTOMEM_ASCII = '1';
    try {
      let out = '';
      const fake = {
        write: (s: string) => {
          out += s;
        },
        isTTY: true,
        columns: 80,
      } as unknown as NodeJS.WriteStream;
      const list = startChecklist([{ key: 'a', label: 'Step A' }], fake);
      list.stop();
      expect(out).toContain('o'); // ascii pending glyph
      expect(out).not.toContain('○'); // never the unicode circle
      expect(out).not.toContain('◐'); // never the unicode spinner
    } finally {
      if (prev === undefined) delete process.env.AUTOMEM_ASCII;
      else process.env.AUTOMEM_ASCII = prev;
    }
  });

  it('prints one clean line per completed step on a non-TTY (no cursor escapes)', () => {
    let out = '';
    const fake = {
      write: (s: string) => {
        out += s;
      },
      isTTY: false,
    } as unknown as NodeJS.WriteStream;
    const list = startChecklist(
      [
        { key: 'a', label: 'Verify endpoint' },
        { key: 'b', label: 'Write .env' },
      ],
      fake
    );
    list.start('a');
    list.done('a', 'Endpoint verified');
    list.start('b');
    list.done('b');
    list.stop();
    expect(out).toContain('Endpoint verified');
    expect(out).toContain('Write .env');
    expect(out).not.toContain('\x1b[?25l'); // no hide-cursor / redraw region on a non-TTY
    expect(out).not.toContain('\x1b[2K'); // no clear-line redraws
  });
});

describe('ui/tasks', () => {
  it('uses ASCII spinner frames when unicode is off', () => {
    const prev = process.env.AUTOMEM_ASCII;
    process.env.AUTOMEM_ASCII = '1';
    try {
      let out = '';
      const fake = {
        write: (s: string) => {
          out += s;
        },
        isTTY: true,
        columns: 80,
      } as unknown as NodeJS.WriteStream;
      const sp = startSpinner('Working', fake);
      sp.stop('Done');
      expect(out).not.toContain('◐'); // never a unicode frame
      expect(/[-\\|/]/.test(out)).toBe(true); // an ascii frame was rendered
    } finally {
      if (prev === undefined) delete process.env.AUTOMEM_ASCII;
      else process.env.AUTOMEM_ASCII = prev;
    }
  });
});

describe('ui/animate', () => {
  it('writes everything at once (with a trailing newline) when disabled', async () => {
    let out = '';
    const fake = {
      write: (s: string) => {
        out += s;
      },
      isTTY: false,
    } as unknown as NodeJS.WriteStream;
    await revealLines('a\nb\nc', { stream: fake });
    expect(out).toBe('a\nb\nc\n');
  });

  it('gates animation on a TTY and a clean env', () => {
    const tty = { isTTY: true } as unknown as NodeJS.WriteStream;
    const notty = { isTTY: false } as unknown as NodeJS.WriteStream;
    expect(animationEnabled(notty, {})).toBe(false);
    expect(animationEnabled(tty, { CI: '1' })).toBe(false);
    expect(animationEnabled(tty, { NO_COLOR: '1' })).toBe(false);
    expect(animationEnabled(tty, { AUTOMEM_NO_ANIM: '1' })).toBe(false);
    expect(animationEnabled(tty, {})).toBe(true);
  });

  it('typed reveal types prose but snaps box/rule lines in whole', async () => {
    let out = '';
    const fake = {
      write: (s: string) => {
        out += s;
      },
      isTTY: true,
    } as unknown as NodeJS.WriteStream;
    await revealLines('Hello there friend\n╭───╮\n│ x │\n╰───╯', {
      stream: fake,
      enabled: true,
      typed: true,
      wordDelayMs: 0,
      lineBeatMs: 0,
      structuralBeatMs: 0,
    });
    // every word is present, in order, and the box is intact line-by-line
    expect(out).toContain('Hello there friend');
    expect(out).toContain('╭───╮');
    expect(out).toContain('│ x │');
    expect(out).toContain('╰───╯');
  });

  it('revealHeroLine prints once on a non-TTY (no cursor hide)', async () => {
    let out = '';
    const fake = {
      write: (s: string) => {
        out += s;
      },
      isTTY: false,
    } as unknown as NodeJS.WriteStream;
    await revealHeroLine('Set up your memory', { stream: fake });
    expect(out).toContain('Set up your memory');
    expect(out).not.toContain('\x1b[?25l');
  });
});

describe('install-ui/centering', () => {
  it('centers a single line under the wordmark width (ANSI-safe)', () => {
    const centered = centerLine('AutoMem');
    expect(centered.endsWith('AutoMem')).toBe(true);
    expect(stripAnsi(centered).length).toBeGreaterThan('AutoMem'.length);
    // colored input centers by visible width, not byte length
    const colored = makeTheme(stream, { color: 'always' }).style.gold('AutoMem');
    expect(stripAnsi(centerLine(colored)).trimStart()).toBe('AutoMem');
  });

  it('shifts a multi-line block by a uniform pad, preserving internal layout', () => {
    const block = '╭──╮\n│xy│\n╰──╯';
    const centered = centerBlock(block, WORDMARK_WIDTH);
    const pads = centered.split('\n').map((line) => line.length - line.trimStart().length);
    expect(new Set(pads).size).toBe(1); // same indent on every row
    expect(pads[0]).toBeGreaterThan(0);
  });
});

describe('color tier fallback', () => {
  const stream = { isTTY: true, columns: 100 } as unknown as NodeJS.WriteStream;

  it('emits truecolor SGR only when COLORTERM signals support', () => {
    const prev = process.env.COLORTERM;
    process.env.COLORTERM = 'truecolor';
    try {
      expect(makeTheme(stream, { color: 'always' }).style.gold('x')).toContain('\x1b[38;2;');
    } finally {
      if (prev === undefined) delete process.env.COLORTERM;
      else process.env.COLORTERM = prev;
    }
  });

  it('falls back to ANSI-16 codes when COLORTERM is unset', () => {
    const prev = process.env.COLORTERM;
    delete process.env.COLORTERM;
    try {
      const gold = makeTheme(stream, { color: 'always' }).style.gold('x');
      // Bright yellow, terminal-theme mapped — never a raw 24-bit sequence the
      // terminal may not understand (and that is illegible on light themes).
      expect(gold).toContain('\x1b[93m');
      expect(gold).not.toContain('38;2');
      expect(makeTheme(stream, { color: 'always' }).style.red('x')).toContain('\x1b[31m');
    } finally {
      if (prev === undefined) delete process.env.COLORTERM;
      else process.env.COLORTERM = prev;
    }
  });
});
