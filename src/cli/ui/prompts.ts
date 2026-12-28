// Gold-themed interactive prompts built on @inquirer/prompts. clack's accent is
// a hardcoded green with no theme hook, so we use inquirer (the Node equivalent
// of Railway's `inquire`) and drive its theme from our shared palette — which
// keeps NO_COLOR / non-TTY behavior consistent with the rest of the UI.
import { checkbox, confirm, input, password, select } from '@inquirer/prompts';
import { makeTheme } from './theme.js';
import { wrapRows } from './wrap.js';

// A dim line or two of plain-language context above a prompt, for questions whose
// jargon (API URL, API key) the prompt message itself can't afford to caption.
// Dim is deliberate here: captions are auxiliary hierarchy, not load-bearing —
// the prompt reads fine without them on a worst-case light theme.
export function promptCaption(text: string): void {
  const t = makeTheme(process.stdout);
  process.stdout.write(`${wrapRows('', text, process.stdout, t.style.dim).join('\n')}\n`);
}

export type PromptOption<T> = {
  value: T;
  label: string;
  hint?: string;
};

function goldTheme(stream: NodeJS.WriteStream = process.stdout) {
  const t = makeTheme(stream);
  // ASCII fallbacks when unicode is off, consistent with the rest of the toolkit.
  const idlePrefix = t.unicode ? '◆' : '?';
  const spinnerFrames = t.unicode ? ['◐', '◓', '◑', '◒'] : ['-', '\\', '|', '/'];
  return {
    prefix: { idle: t.style.gold(idlePrefix), done: t.style.gold(t.symbol.check) },
    spinner: {
      interval: 80,
      frames: spinnerFrames.map((f) => t.style.gold(f)),
    },
    style: {
      answer: (s: string) => t.style.gold(s),
      message: (s: string) => t.style.bold(s),
      highlight: (s: string) => t.style.gold(s),
      help: (s: string) => t.style.dim(s),
      error: (s: string) => t.style.red(s),
      // Normal weight on purpose: the default answer ("y/N") is the one string
      // that says what Enter will do — dim makes it illegible on light themes,
      // and the apply confirm is the only prompt here with real side effects.
      defaultAnswer: (s: string) => s,
      key: (s: string) => t.style.gold(s),
      description: (s: string) => t.style.dim(s),
    },
    icon: {
      cursor: t.style.gold(t.symbol.arrow),
      checked: t.style.gold(t.symbol.check),
      unchecked: t.style.dim(t.symbol.bullet),
    },
  };
}

// inquirer rejects with ExitPromptError on Ctrl-C. Mirror clack's cancel(): print
// a terse line and exit cleanly so a cancel is never an error stack trace. We match
// by error name rather than importing @inquirer/core (a transitive dep, not a
// direct one) so this stays resolvable under strict layouts (pnpm, Yarn PnP).
export async function cancelable<T>(promise: Promise<T>): Promise<T> {
  try {
    return await promise;
  } catch (err) {
    if (err instanceof Error && err.name === 'ExitPromptError') {
      const t = makeTheme(process.stdout);
      // Reassure + resume: a Ctrl-C mid-wizard must say the machine is untouched
      // (nothing is written before the apply confirm) and how to pick back up.
      process.stdout.write(
        `\n${t.style.dim('AutoMem install canceled — no AutoMem files were changed. Run the same command again anytime.')}\n`
      );
      process.exit(0);
    }
    throw err;
  }
}

export function promptSelect<T>(opts: {
  message: string;
  options: PromptOption<T>[];
  initialValue?: T;
}): Promise<T> {
  return select<T>({
    message: opts.message,
    choices: opts.options.map((o) => ({ name: o.label, value: o.value, description: o.hint })),
    default: opts.initialValue,
    theme: goldTheme(),
  });
}

export function promptText(opts: {
  message: string;
  defaultValue?: string;
  validate?: (value: string) => boolean | string;
}): Promise<string> {
  return input({
    message: opts.message,
    default: opts.defaultValue,
    validate: opts.validate,
    theme: goldTheme(),
  });
}

// Masked input for secrets (API keys/tokens) so they never echo in cleartext.
// Empty input is allowed by default — callers treat blank as "no key required".
export function promptPassword(opts: {
  message: string;
  validate?: (value: string) => boolean | string;
}): Promise<string> {
  return password({
    message: opts.message,
    mask: makeTheme(process.stdout).unicode ? '•' : '*',
    validate: opts.validate,
    theme: goldTheme(),
  });
}

export function promptMultiselect<T>(opts: {
  message: string;
  options: PromptOption<T>[];
  initialValues?: T[];
  required?: boolean;
}): Promise<T[]> {
  return checkbox<T>({
    message: opts.message,
    choices: opts.options.map((o) => ({
      name: o.label,
      value: o.value,
      description: o.hint,
      checked: opts.initialValues?.includes(o.value) ?? false,
    })),
    required: opts.required,
    theme: goldTheme(),
  });
}

export function promptConfirm(opts: { message: string; initialValue?: boolean }): Promise<boolean> {
  return confirm({ message: opts.message, default: opts.initialValue, theme: goldTheme() });
}
