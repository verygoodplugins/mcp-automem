import { makeTheme, padEndVisible, visibleLength } from './theme.js';

// How every installer ends: what the user still has to do, in order, and the guide of the
// tool. Background belongs in that guide, not here.

export interface FinishStep {
  text: string;
  /** Lines below the step, such as commands to run for it. */
  details?: readonly string[];
}

export interface Finish {
  title: string;
  steps: readonly FinishStep[];
  /** What this run found that the user has to know of. Never general advice. */
  notes?: readonly string[];
  /** Of a server that this run set up, which the user may see nowhere else. */
  addresses?: ReadonlyArray<{ label: string; url: string }>;
  guides?: ReadonlyArray<{ label: string; url: string }>;
  /** One thing the user may also want. Not a step: setup is finished without it. */
  optional?: { text: string; url: string };
}

/** The check that every setup ends with: only a recall tests the key or the sign-in. */
export const FIRST_RECALL_STEP: FinishStep = {
  text: 'Start a new session and ask: "What do you remember about me?"',
};

/** A wrapped command does not paste, so a line that has one stays whole. */
const COMMAND = /(?<![\w.])(npx|claude|codex|hermes|openclaw|uv|env) \S|(^|\s)\/(plugin|mcp)/;

/** Break a line between words. A word that is longer than `width`, such as a link, stays whole. */
function wrap(line: string, width: number): string[] {
  const rows: string[] = [];
  for (const word of line.split(' ')) {
    const row = rows.at(-1);
    if (row !== undefined && visibleLength(row) + 1 + visibleLength(word) <= width) {
      rows[rows.length - 1] = `${row} ${word}`;
    } else rows.push(word);
  }
  return rows;
}

/** It has no border, which would end up in every command or link that is copied from it. */
export function renderFinish(
  { title, steps, notes = [], addresses = [], guides = [], optional }: Finish,
  stream: NodeJS.WriteStream = process.stdout
): string {
  const theme = makeTheme(stream);
  const row = (mark: string, text: string): string[] => {
    const rows =
      !stream.isTTY || COMMAND.test(text) ? [text] : wrap(text, theme.width - mark.length);
    return rows.map((line, index) => (index === 0 ? mark : ' '.repeat(mark.length)) + line);
  };
  const out = ['', `${theme.style.gold(theme.symbol.check)} ${theme.style.bold(title)}`];
  if (steps.length > 0) out.push('');
  steps.forEach(({ text, details = [] }, index) => {
    const mark = `  ${index + 1}. `;
    out.push(...row(mark, text));
    for (const detail of details) out.push(...row(' '.repeat(mark.length), detail));
  });
  if (notes.length > 0) {
    out.push('', '  Note:', ...notes.flatMap((note) => row(`  ${theme.symbol.bullet} `, note)));
  }
  if (addresses.length > 0) {
    out.push('', ...addresses.map(({ label, url }) => `  ${label}: ${theme.link(url)}`));
  }
  if (optional) out.push('', ...row('  ', optional.text), `  ${theme.link(optional.url)}`);
  if (guides.length === 1) {
    out.push('', `  Guide: ${theme.link(guides[0].url)}`);
  } else if (guides.length > 1) {
    const width = Math.max(...guides.map(({ label }) => label.length));
    out.push('', '  Guides:');
    for (const { label, url } of guides) {
      out.push(`    ${padEndVisible(label, width)}  ${theme.link(url)}`);
    }
  }
  return [...out, ''].join('\n');
}
