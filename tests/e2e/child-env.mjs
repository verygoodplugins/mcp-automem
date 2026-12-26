// The environment of every process that an end-to-end script starts.
//
// A host keeps its configuration where a variable such as GROK_HOME, CODEX_HOME or
// CLAUDE_CONFIG_DIR says. A copy of the developer's environment would lead the installer
// to the real one, so nothing is passed on but the names below.
const PASSED = ['PATH', 'TMPDIR', 'TERM', 'CI', 'FORCE_COLOR'];

/** `HOME` is required: a throwaway one. A name set to undefined is left out. */
export function childEnv(set) {
  if (!set.HOME || set.HOME === process.env.HOME) {
    throw new Error('An end-to-end script needs a HOME of its own.');
  }
  const passed = Object.fromEntries(PASSED.map((name) => [name, process.env[name]]));
  return Object.fromEntries(
    Object.entries({ ...passed, ...set }).filter(([, value]) => value !== undefined)
  );
}
