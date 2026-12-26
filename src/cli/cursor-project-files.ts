import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { CURSOR_SESSION_COMMAND, readCursorHooksDocument } from './cursor-config.js';
import { escapeRegExp, isRecord } from './host-toolkit.js';

// The files of `--cursor-mode files` in the user's project, and how to tell them from a file
// that the user wrote or changed under the same name.

const TEMPLATE_ROOT = fileURLToPath(new URL('../../templates/cursor/', import.meta.url));
const readTemplate = (name: string) => fs.readFileSync(path.join(TEMPLATE_ROOT, name), 'utf8');

/** The project rule and the hook script. `fill` puts the values into a template. */
export function renderCursorProjectFiles(fill: (template: string) => string): {
  rule: string;
  script: string;
} {
  return {
    rule: fill(readTemplate('automem.mdc.template')),
    // Runtime values are serialized as JavaScript strings, never interpolated into code.
    script: readTemplate('session-start.mjs.template').replace('"{{CURSOR_RECALL_CONTEXT}}"', () =>
      JSON.stringify(fill(readTemplate('session-start-context.md')))
    ),
  };
}

/** A release changes these also when it changes nothing else. */
const withoutVersion = (text: string): string =>
  text.replace(/(automem-(?:template|mdc)-version: )[\w.-]+/g, '$1');

/**
 * Whether the text is this template with one value for each variable. A value that is used
 * again must be the same everywhere, so text that a user added does not pass for one.
 */
function isRendered(text: string, template: string): boolean {
  const seen = new Set<string>();
  const pattern = withoutVersion(template)
    .split(/{{([A-Z_]+)}}/)
    .map((part, index) => {
      if (index % 2 === 0) return escapeRegExp(part);
      if (seen.has(part)) return `\\k<${part}>`;
      seen.add(part);
      return `(?<${part}>[^\`\\n]+?)`;
    });
  return new RegExp(`^${pattern.join('')}$`).test(withoutVersion(text));
}

/** Whether something else than the generated file is at this path. */
function isChanged(file: string, template: string): boolean {
  if (!fs.existsSync(file)) return false;
  try {
    return !isRendered(fs.readFileSync(file, 'utf8'), template);
  } catch {
    return true;
  }
}

/**
 * The entries for the hook script in hooks.json: whether there are any, and whether one of
 * them is not what the installer writes, such as one with a timeout.
 */
function readHookEntries(hooksPath: string): { any: boolean; changed: boolean } {
  const names = (value: unknown) => JSON.stringify(value).includes('automem-session-start');
  try {
    const doc = readCursorHooksDocument(hooksPath);
    const { sessionStart = [], ...others } = isRecord(doc.hooks) ? doc.hooks : {};
    const rest = (sessionStart as unknown[]).filter(
      (entry) => !isDeepStrictEqual(entry, { command: CURSOR_SESSION_COMMAND })
    );
    return { any: names(doc), changed: names([others, rest]) };
  } catch {
    return { any: false, changed: false }; // The removal stops at such a file by itself.
  }
}

/**
 * The files under AutoMem's names in this project that are not exactly what this version
 * writes: the user's own, or those of another version. The script and its entry in
 * hooks.json belong together, because one does nothing without the other.
 */
export function findChangedCursorFiles(projectDir: string): string[] {
  const folder = path.join(projectDir, '.cursor');
  const rulePath = path.join(folder, 'rules', 'automem.mdc');
  const scriptPath = path.join(folder, 'hooks', 'automem-session-start.mjs');
  const hooksPath = path.join(folder, 'hooks.json');
  const { rule, script } = renderCursorProjectFiles((template) => template);
  const entries = readHookEntries(hooksPath);
  const hookChanged = entries.changed || isChanged(scriptPath, script);
  return [
    ...(isChanged(rulePath, rule) ? [rulePath] : []),
    ...(hookChanged && fs.existsSync(scriptPath) ? [scriptPath] : []),
    ...(hookChanged && entries.any ? [hooksPath] : []),
  ];
}
