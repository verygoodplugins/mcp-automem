// Runs before every test file (see `setupFiles` in vitest.config.ts). A developer's shell
// may export a real key, or point at the real folder of a host. Without them a test sees
// only what it sets itself, and so do the programs that it starts.

/** The names that AutoMem reads, and those of the hosts that it sets up. */
const OF_AUTOMEM_OR_A_HOST =
  /^(AUTOMEM|CLAUDE|CLAWDBOT|CODEX|COPILOT|CURSOR|GROK|HERMES|OPENCLAW)_/i;

export function forgetHostVariables(env: NodeJS.ProcessEnv): void {
  for (const name of Object.keys(env)) {
    if (OF_AUTOMEM_OR_A_HOST.test(name)) delete env[name];
  }
}

forgetHostVariables(process.env);
