import { makeTheme, type Theme } from './theme.js';
import { centerBlock, centerLine, renderMascot, renderWordmark } from '../install-ui.js';

const TAGLINE = "your agents' memory, everywhere";

// Static (non-animated) brand header for the review/plan surface. Wide terminals
// get the gradient wordmark + idle mascot; narrow ones collapse to a single
// badge line. The animated splash (playInstallerSplash) is separate and only
// fires on an interactive TTY.
export function renderBrandHeader(
  stream: NodeJS.WriteStream = process.stdout,
  options: { compact?: boolean } = {}
): string {
  const theme = makeTheme(stream);
  // The wide header's mascot is Unicode box art — collapse to the one-line badge
  // when unicode is off (ASCII/dumb terminals) as well as the existing cases.
  if (options.compact || theme.width < 60 || !theme.color || !theme.unicode) {
    // No badge: it printed the brand name twice back-to-back ("automem AutoMem").
    return `${theme.style.bold('AutoMem')} ${theme.style.dim(`— ${TAGLINE}.`)}\n`;
  }
  return [
    '',
    renderWordmark(theme.color),
    '',
    centerBlock(renderMascot({ state: 'idle', color: theme.color })),
    '',
    centerLine(`${theme.style.gold('AutoMem')}  ${theme.style.dim(TAGLINE)}`),
    '',
  ].join('\n');
}

export type { Theme };
