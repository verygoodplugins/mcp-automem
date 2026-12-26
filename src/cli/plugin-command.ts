import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PluginCommandResult, PluginCommandRunner } from './connection.js';

// What a host's own CLI may see of the environment. The installer can run in a shell
// that holds any kind of credential, and none of them is for these commands: a key or
// token goes in on stdin.
const PASSED_VARIABLES = [
  ...['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TZ'],
  ...['LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'COLORTERM', 'NO_COLOR'],
  // The user's choices about what these commands send.
  ...['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'DISABLE_TELEMETRY', 'DO_NOT_TRACK'],
  ...['DISABLE_ERROR_REPORTING', 'DISABLE_AUTOUPDATER', 'CLAUDE_CODE_PLUGIN_GIT_TIMEOUT_MS'],
  // To download a plugin from GitHub, also behind a proxy or with git set up for SSH.
  ...['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY'],
  ...['http_proxy', 'https_proxy', 'no_proxy', 'all_proxy'],
  ...['NODE_EXTRA_CA_CERTS', 'NODE_USE_SYSTEM_CA', 'SSL_CERT_FILE', 'SSL_CERT_DIR'],
  ...['GIT_SSL_CAINFO', 'GIT_SSH', 'GIT_SSH_COMMAND', 'SSH_AUTH_SOCK'],
  // OpenClaw runs npm when a plugin is given as a package.
  ...['npm_config_registry', 'NPM_CONFIG_REGISTRY'],
  // Windows
  ...['SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP'],
  ...['USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'APPDATA', 'LOCALAPPDATA'],
  ...['PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)'],
];
/** Where these commands keep their files. A relative one is relative to the user's folder. */
const PASSED_FOLDERS = [
  ...['CLAUDE_CONFIG_DIR', 'CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CODE_PLUGIN_CACHE_DIR'],
  ...['CLAUDE_CODE_PLUGIN_SEED_DIR', 'CODEX_HOME', 'GROK_HOME'],
  ...['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME'],
];
/** The same, where the command itself reads `~/` as the home folder. */
const PASSED_FOLDERS_WITH_TILDE = [
  ...['OPENCLAW_HOME', 'OPENCLAW_STATE_DIR', 'OPENCLAW_CONFIG_PATH'],
  ...['npm_config_userconfig', 'NPM_CONFIG_USERCONFIG'],
];

function passedEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of PASSED_VARIABLES) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  for (const name of PASSED_FOLDERS) {
    const folder = process.env[name];
    if (folder) env[name] = path.resolve(folder);
  }
  for (const name of PASSED_FOLDERS_WITH_TILDE) {
    const folder = process.env[name]?.trim();
    if (folder) env[name] = /^~(?=$|[\\/])/.test(folder) ? folder : path.resolve(folder);
  }
  return env;
}

/**
 * Start a host's CLI outside the project and without its secrets: in an empty folder, which is
 * gone when `run` returns. Claude Code merges the settings of the folder it runs in into its
 * answers, and can write to them. The home folder is no better: what is in `~/.claude` there
 * counts as the settings of a project.
 */
export function withHostCommandOptions<T>(
  run: (options: { cwd: string; env: NodeJS.ProcessEnv }) => T
): T {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-run-'));
  try {
    return run({ cwd: folder, env: passedEnvironment() });
  } finally {
    try {
      fs.rmSync(folder, { recursive: true, force: true });
    } catch {
      // What the command did counts, not an empty folder that stays behind.
    }
  }
}

// Capturing runner for a host's own CLI (`claude plugin …`, `codex mcp get`): needs
// the exit code + output (not inherited stdio) so callers can read the host's state
// and tolerate "already installed". spawnSync (never execFileSync, whose errors
// carry the output) without a shell. It never throws: a timeout, a spawn error, or
// a child that exits without reading its stdin is exit code 1 with empty output.
export const defaultPluginCommand: PluginCommandRunner = (
  command,
  args,
  options = {}
): PluginCommandResult => {
  const failed = { code: 1, stdout: '', stderr: '' };
  try {
    const result = withHostCommandOptions((host) =>
      spawnSync(command, args, {
        encoding: 'utf8',
        cwd: options.cwd ?? host.cwd,
        env: { ...host.env, ...options.env },
        ...(options.input !== undefined ? { input: options.input } : {}),
        ...(options.timeoutMs !== undefined ? { timeout: options.timeoutMs } : {}),
      })
    );
    if (result.error || typeof result.status !== 'number') return failed;
    return { code: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
  } catch {
    return failed;
  }
};
