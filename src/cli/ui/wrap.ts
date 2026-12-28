import { makeTheme, visibleLength } from './theme.js';

/** A wrapped command does not paste, so a line that has one stays whole. */
const COMMAND = /(?<![\w.])(npx|claude|codex|hermes|openclaw|uv|env) \S|(^|\s)\/(plugin|mcp)/;

/** Break a line between words. A word that is longer than `width`, such as a link, stays whole. */
function breakLine(line: string, width: number): string[] {
  const rows: string[] = [];
  for (const word of line.split(' ')) {
    const row = rows.at(-1);
    if (row !== undefined && visibleLength(row) + 1 + visibleLength(word) <= width) {
      rows[rows.length - 1] = `${row} ${word}`;
    } else rows.push(word);
  }
  return rows;
}

/**
 * The rows of a text that starts with `mark`, such as a bullet or an indent. The rows below
 * the first are indented as far as the mark is wide. A pipe has no width, so there the text
 * stays in one piece. A terminal cuts a line that is left too long in the middle of a word:
 * give a command inside prose a line of its own.
 */
export function wrapRows(
  mark: string,
  text: string,
  stream: NodeJS.WriteStream = process.stdout,
  style: (row: string) => string = (row) => row
): string[] {
  const indent = visibleLength(mark);
  const rows = text
    .split('\n')
    .flatMap((line) =>
      !stream.isTTY || COMMAND.test(line)
        ? [line]
        : breakLine(line, makeTheme(stream).width - indent)
    );
  return rows.map((row, index) => (index === 0 ? mark : ' '.repeat(indent)) + style(row));
}
