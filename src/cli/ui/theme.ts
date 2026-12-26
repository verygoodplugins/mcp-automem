// AutoMem CLI theme: color/symbol/width detection + a small style/symbol kit.
// Ported from the AutoVault setup UI and rebranded to the AutoMem gold palette.
// Everything degrades deterministically: no TTY → no color, no unicode; NO_COLOR
// and AUTOMEM_ASCII force the plain path so redirected output and CI stay clean.

export const GOLD = '#ffd23f';
export const GOLD_BRIGHT = '#ffe9a8';
export const AMBER = '#f4a93c';
export const GREEN = '#78c878';
export const WARN = '#e8a866';
export const BAD = '#d97171';
export const BLUE = '#5a9dd6';

export type ColorMode = 'auto' | 'always' | 'never';
export type SymbolMode = 'auto' | 'unicode' | 'ascii';

export type ThemeOptions = {
  color?: ColorMode;
  symbols?: SymbolMode;
  width?: number;
};

export type Theme = {
  color: boolean;
  truecolor: boolean;
  unicode: boolean;
  width: number;
  style: {
    bold(text: string): string;
    dim(text: string): string;
    red(text: string): string;
    green(text: string): string;
    yellow(text: string): string;
    blue(text: string): string;
    magenta(text: string): string;
    gold(text: string): string;
    goldBright(text: string): string;
    inverseGold(text: string): string;
  };
  symbol: {
    check: string;
    cross: string;
    warn: string;
    info: string;
    bullet: string;
    arrow: string;
    line: string;
  };
  /** OSC 8 terminal hyperlink — clickable where supported, plain text elsewhere. */
  link(url: string, label?: string): string;
};

// Two palettes, one shape. Truecolor carries the exact brand values; the ANSI-16
// tier maps every slot to a terminal-theme-relative code so colors stay legible
// on terminals without 24-bit support AND on light backgrounds (the terminal's
// own theme picks a readable yellow, which absolute #ffd23f cannot promise).
const ANSI_TRUECOLOR = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[38;2;217;113;113m',
  green: '\x1b[38;2;120;200;120m',
  yellow: '\x1b[38;2;232;168;102m',
  blue: '\x1b[38;2;90;157;214m',
  magenta: '\x1b[38;2;180;138;214m',
  gold: '\x1b[38;2;255;210;63m',
  goldBright: '\x1b[38;2;255;233;168m',
  goldBg: '\x1b[48;2;255;210;63m',
  black: '\x1b[30m',
};

const ANSI_16 = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  gold: '\x1b[93m',
  goldBright: '\x1b[93m',
  goldBg: '\x1b[103m',
  black: '\x1b[30m',
};

// COLORTERM is the de-facto truecolor signal (set by iTerm2, WezTerm, Windows
// Terminal, kitty, VS Code…). Absent it, emit ANSI-16 — Apple Terminal and
// tmux-without-RGB are the common cases that would otherwise get raw 24-bit
// sequences they don't fully support.
export function supportsTruecolor(env: NodeJS.ProcessEnv = process.env): boolean {
  const colorterm = (env.COLORTERM ?? '').toLowerCase();
  return colorterm.includes('truecolor') || colorterm.includes('24bit');
}

export function streamWidth(stream: NodeJS.WriteStream = process.stdout): number {
  return Math.max(40, Math.min(stream.columns ?? 80, 120));
}

function shouldColor(stream: NodeJS.WriteStream, mode: ColorMode): boolean {
  if (mode === 'always') return true;
  if (mode === 'never') return false;
  if (process.env.NO_COLOR) return false;
  // In auto mode, no TTY → no color (deterministic, clean piped/CI output).
  // Callers that genuinely want color in a pipe pass color: 'always'.
  return stream.isTTY === true;
}

function shouldUseUnicode(stream: NodeJS.WriteStream, mode: SymbolMode): boolean {
  if (mode === 'unicode') return true;
  if (mode === 'ascii') return false;
  if (stream.isTTY !== true) return false;
  if (process.env.AUTOMEM_ASCII === '1') return false;
  if (process.env.TERM === 'dumb') return false;
  return process.platform !== 'win32' || Boolean(process.env.WT_SESSION);
}

function shouldHyperlink(color: boolean): boolean {
  // Color already encodes TTY / NO_COLOR. OSC 8 is a separate capability: a
  // color TTY with TERM=dumb still cannot interpret hyperlinks, so refuse it
  // independently (same dumb-terminal gate unicode already uses).
  if (!color) return false;
  if (process.env.TERM === 'dumb') return false;
  return true;
}

const RESET = '\x1b[0m';

function wrap(enabled: boolean, open: string): (text: string) => string {
  return (text) => (enabled && text.length > 0 ? `${open}${text}${RESET}` : text);
}

export function makeTheme(
  stream: NodeJS.WriteStream = process.stdout,
  options: ThemeOptions = {}
): Theme {
  const color = shouldColor(stream, options.color ?? 'auto');
  const unicode = shouldUseUnicode(stream, options.symbols ?? 'auto');
  const truecolor = supportsTruecolor();
  const ANSI = truecolor ? ANSI_TRUECOLOR : ANSI_16;
  return {
    color,
    truecolor,
    unicode,
    width: options.width ?? streamWidth(stream),
    style: {
      bold: wrap(color, ANSI.bold),
      dim: wrap(color, ANSI.dim),
      red: wrap(color, ANSI.red),
      green: wrap(color, ANSI.green),
      yellow: wrap(color, ANSI.yellow),
      blue: wrap(color, ANSI.blue),
      magenta: wrap(color, ANSI.magenta),
      gold: wrap(color, ANSI.gold),
      goldBright: wrap(color, ANSI.goldBright),
      inverseGold: (text) =>
        color && text.length > 0
          ? `${ANSI.goldBg}${ANSI.black}${text}${ANSI.reset}`
          : `[${text.trim()}]`,
    },
    symbol: {
      check: unicode ? '✓' : '+',
      cross: unicode ? '✗' : 'x',
      warn: unicode ? '▲' : '!',
      info: unicode ? '●' : '*',
      bullet: unicode ? '•' : '-',
      arrow: unicode ? '→' : '->',
      line: unicode ? '─' : '-',
    },
    // Color encodes TTY / NO_COLOR; shouldHyperlink also refuses TERM=dumb so
    // OSC 8 never leaks into pipes, CI, --no-color, or dumb-terminal transcripts.
    link: shouldHyperlink(color) ? hyperlink : plainLinkText,
  };
}

export function stripAnsi(value: string): string {
  return (
    value
      // eslint-disable-next-line no-control-regex -- intentional: OSC hyperlink/escape sequences (see visibleLength + harness contract)
      .replace(/\x1B][^\x07\x1B]*(\x07|\x1B\\)/g, '')
      // eslint-disable-next-line no-control-regex -- intentional: classic ESC/CSI sequences
      .replace(/\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, '')
  );
}

export function visibleLength(value: string): number {
  return stripAnsi(value).length;
}

export function padEndVisible(value: string, target: number): string {
  const length = visibleLength(value);
  if (length >= target) return value;
  return `${value}${' '.repeat(target - length)}`;
}

/** Cut one long word to rows of `width`. A link stays a link in each row. */
function cutWord(word: string, width: number): string[] {
  // eslint-disable-next-line no-control-regex -- intentional: the escape codes of the word
  const parts = word.match(/\x1B][^\x07\x1B]*(?:\x07|\x1B\\)|\x1B\[[0-?]*[ -/]*[@-~]|[^]/g) ?? [];
  const closeLink = '\x1b]8;;\x1b\\';
  const rows: string[] = [];
  let row = '';
  let length = 0;
  let link = '';
  for (const part of parts) {
    if (part.startsWith('\x1b]8;')) link = visibleLink(part) ? part : '';
    if (part.length > 1) {
      row += part;
      continue;
    }
    if (length === width) {
      rows.push(link ? row + closeLink : row);
      row = link;
      length = 0;
    }
    row += part;
    length += 1;
  }
  return [...rows, row];
}

/** Whether this code opens a link. One without an address closes it. */
// eslint-disable-next-line no-control-regex -- intentional: OSC 8 ends with BEL or ST
const visibleLink = (code: string): boolean => /^\x1b]8;[^;]*;[^\x07\x1b]/.test(code);

/**
 * Break a line between words, so that no row is wider than `width`. Later rows get the
 * indent of the first. A longer word is cut, or stays whole with `keepWords`.
 */
export function wrapVisible(
  line: string,
  width: number,
  options: { keepWords?: boolean } = {}
): string[] {
  if (visibleLength(line) <= width) return [line];
  const indent = /^ */.exec(line)![0].slice(0, Math.max(0, width - 1));
  const room = width - indent.length;
  const rows: string[] = [];
  let row = '';
  for (const word of line.trimStart().split(' ')) {
    if (row && visibleLength(row) + 1 + visibleLength(word) <= room) {
      row += ` ${word}`;
      continue;
    }
    if (row) rows.push(row);
    const cut = options.keepWords ? [word] : cutWord(word, room);
    rows.push(...cut.slice(0, -1));
    row = cut.at(-1)!;
  }
  return [...rows, row].map((it) => indent + it);
}

export function repeatVisible(char: string, count: number): string {
  return Array.from({ length: Math.max(0, count) }, () => char).join('');
}

function encodeControlCharacters(value: string): string {
  let encoded = '';
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i];
    const code = char.charCodeAt(0);
    encoded += code <= 0x1f || code === 0x7f ? encodeURIComponent(char) : char;
  }
  return encoded;
}

function plainLinkText(url: string, label?: string): string {
  return encodeControlCharacters(label && label.length > 0 ? label : url);
}

/**
 * Terminal hyperlink (OSC 8).
 * Renders as a clickable link in modern terminals (iTerm2, VS Code, Windows Terminal,
 * recent macOS Terminal, etc.). Gracefully degrades everywhere else: stripAnsi /
 * visibleLength turn it into the plain label text.
 *
 * Safety: only emits OSC for well-formed http/https URLs. Anything else
 * (placeholders like "<prompted>" or non-URLs) is returned as plain text, and
 * label/text control characters are percent-encoded to avoid terminal escape
 * injection. Callers should prefer `theme.link(...)` for capability awareness.
 */
export function hyperlink(url: string, label?: string): string {
  const rawText = label && label.length > 0 ? label : url;
  const safeText = encodeControlCharacters(rawText);

  let safeUrl: string;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return safeText;
    }
    safeUrl = parsed.href;
  } catch {
    return safeText;
  }

  // OSC 8 ; ; <url> ST <text> OSC 8 ; ; ST
  return `\x1b]8;;${safeUrl}\x1b\\${safeText}\x1b]8;;\x1b\\`;
}
