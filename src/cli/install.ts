import fs from 'fs';
import { parse as parseDotenv } from 'dotenv';
import os from 'os';
import path from 'path';
import { execFileSync, spawnSync } from 'child_process';
import {
  AGENT_CLIENTS,
  CLIENT_GUIDES,
  CLIENT_LABELS,
  DEFAULT_AGENT_CLIENTS,
  type AgentClient,
} from './clients.js';
import {
  applyClaudeCodePluginPermissions,
  applyClaudeCodeSetup,
  dropRemotePluginRules,
  findKeptClaudeServer,
} from './claude-code.js';
import { applyCodexSetup } from './codex.js';
import {
  CLAUDE_CODE_PLUGIN_REF,
  CLAUDE_QUICK,
  CLAUDE_SLOW,
  claudeFolder,
  ensureClaudeMarketplace,
  isAlreadyPresent,
  listClaudePlugins,
  readClaudePluginOptions,
  updateClaudeMarketplace,
} from './claude-plugin.js';
import {
  CLAUDE_CODE_REMOTE_PLUGIN_REF,
  claudeBridgeRemovalCommands,
  claudeProjectSteps,
  claudeUserConfigPath,
  findDoubledUserServers,
  findProjectBridgeServers,
  hasRemotePlugin,
  localServerNote,
  removeClaudeBridge,
  removeClaudeUserServer,
  settleLocalClaudePlugin,
  uncheckedServersNote,
} from './claude-remote.js';
import { readCurrentConnection } from './current-connection.js';
import {
  type CursorBlock,
  claudeCopyStep,
  marketplaceCopyStep,
  type CursorDoubling,
  decideCursorDoubling,
  nameCursorFiles,
} from './cursor-doubling.js';
import { InstallError, printableCause } from './install-error.js';
import {
  assertRemoteRequest,
  bridgeCandidates,
  chooseBridge,
  deploysToCloud,
  resolveClientConnections,
} from './client-connections.js';
import type { ClientConnections } from './client-connections.js';
import { isLoopbackBridge, normalizeMcpUrl } from './connection.js';
import type { PluginCommandRunner, RemoteConnection } from './connection.js';
import {
  asksForRemote,
  BRIDGE_GAP_NOTE,
  claudeConnectorLink,
  expandConnectionArgs,
  readConnectionOptions,
  resolveBridgeToken,
  type ConnectionOptions,
} from './connection-input.js';
import { checkMcpBridge, readBridgeHint } from './bridge-check.js';
import { verifyBridgeRecall } from './bridge-verify.js';
import {
  applyRemoteClient,
  approveRemoteClaudeTools,
  describeConnection,
  doubledConnectorNote,
  remoteClaudePluginSteps,
  signInStepFor,
  signInTokenNote,
} from './remote-install.js';
import { defaultPluginCommand, withHostCommandOptions } from './plugin-command.js';
import { resolveCodexPaths } from './codex-config.js';
import { applyCursorSetup } from './cursor.js';
import {
  CURSOR_PLUGIN_NAME,
  cursorPluginConnectionPath,
  cursorLocalPluginDir,
  detectCursorFileInstall,
  installCursorPlugin,
  readCursorPluginConnection,
  readCursorPluginName,
  removeCursorLocalPlugin,
} from './cursor-plugin.js';
import { removeCursorFileInstall } from './uninstall.js';
import { applyHermesSetup, type HermesInstallMode } from './hermes.js';
import { applyGrokSetup } from './grok.js';
import { applyOpenClawSetup } from './openclaw.js';
import { resolveGrokPaths } from './grok-config.js';
import { AUTOMEM_NPX_COMMAND } from './templates.js';
import {
  DEFAULT_AUTOMEM_API_URL,
  MCP_SIDECAR_FIX,
  hasMcpSidecarPath,
  normalizeAutoMemEndpoint,
  sameAutoMemEndpoint,
} from '../env.js';
import {
  bearerAuthorization,
  classifyAutoMemEndpoint,
  describeInvalidApiKey,
  describeInvalidApiUrl,
  runTimedProbe,
  toBaseUrl,
  type EndpointFetch,
} from '../endpoint-classifier.js';
import {
  AUTOMEM_API_KEY_NAMES,
  AUTOMEM_ENDPOINT_NAMES,
  watchBackups,
  mergeEnvContent,
  isRecord,
  removeEnvContentKeys,
  sameEndpoint,
  writeFileWithBackup,
} from './host-toolkit.js';
import {
  API_KEY_LOCATION,
  API_KEY_PROMPT,
  API_KEY_PROMPT_CAPTION,
  provisionViaInstaPodsLink,
  provisionViaRailway,
  validateApiKeyAnswer,
  validateEndpointAnswer,
} from './cloud/installer-bridge.js';
import { promptWelcomeTarget, startWelcome, welcomeTargets } from './welcome.js';
import {
  LOCAL_PORTS,
  apiContainerFailure,
  chooseLocalPorts,
  cleanLogLines,
  composeProjectName,
  describeBootPhase,
  discoverPreferredLocalServer,
  dockerStatus,
  formatElapsed,
  inspectLocalVersion,
  isPortAvailable,
  launchDocker,
  newServerEmbeddingEnv,
  portEnv,
  probeApiContainer,
  readLocalPorts,
  readServerEnv,
  serverSecrets,
  waitForDocker,
  withoutBlankEmbeddingSettings,
  type ApiContainerProbe,
  type CapturedCommand,
  type DockerStatus,
  type LocalDockerPlan,
  type LocalPorts,
} from './local-docker.js';
// Re-exported so existing importers (and install.test.ts) keep a stable path.
export { formatEnvValue } from './host-toolkit.js';
export type { PluginCommandResult, PluginCommandRunner } from './connection.js';
export { defaultPluginCommand } from './plugin-command.js';
export { InstallError } from './install-error.js';
export { clientNeedsRest, resolveClientConnections } from './client-connections.js';
export {
  CLAUDE_CODE_MARKETPLACE_NAME,
  CLAUDE_CODE_MARKETPLACE_SOURCE,
  CLAUDE_CODE_PLUGIN_REF,
  claudePluginMarketplaceAddArgs,
} from './claude-plugin.js';
import { playInstallerSplash, shouldUseInstallerAnimation } from './install-ui.js';
import { makeTheme } from './ui/theme.js';
import { keyValueRows, type TableRow } from './ui/table.js';
import { sectionTitle } from './ui/messages.js';
import { renderBrandHeader } from './ui/brand.js';
import { FIRST_RECALL_STEP, renderFinish, type FinishStep } from './ui/finish.js';
import { startSpinner } from './ui/tasks.js';
import {
  DOCKER_DOWNLOAD_URL,
  describeDockerInstall,
  dockerPermissionHint,
  planDockerInstall,
  runDockerInstall,
  type DockerInstallRunner,
} from './docker-install.js';
import { startChecklist, type ChecklistStep } from './ui/checklist.js';
import { revealHeroLine, revealLines } from './ui/animate.js';
import {
  cancelable,
  promptConfirm,
  promptMultiselect,
  promptSelect,
  promptPassword,
  promptText,
  promptCaption,
} from './ui/prompts.js';
import { wrapRows } from './ui/wrap.js';

// Claude Code is plugin-first: the marketplace plugin bundles the MCP server +
// hooks and is the recommended path. The settings-level write (applyClaudeCodeSetup)
// stays available as the scriptable alternative. The CLI can't run the in-TUI
// /plugin slash commands, but when the `claude` binary is on PATH it CAN drive the
// supported `claude plugin …` subcommands, so plugin mode installs the plugin,
// saves its endpoint and API key, and checks they reach the memory server. It only
// falls back to printing these commands when `claude` is absent (or the install
// fails).
export const CLAUDE_CODE_PLUGIN_COMMANDS = [
  '/plugin marketplace add verygoodplugins/mcp-automem',
  '/plugin install automem@verygoodplugins-mcp-automem',
] as const;
// Printed with the /plugin commands above when the installer could not drive
// `claude plugin …` itself.
export const CLAUDE_CODE_PLUGIN_API_KEY_HINT =
  'Claude Code plugin: run  /plugin configure automem@verygoodplugins-mcp-automem  and set api_key, or export AUTOMEM_API_KEY before using Claude Code.';

// The closing summary prints only each failure's hint, so this one must carry
// the cause as well as the fix.
export const CLAUDE_CODE_PLUGIN_PERMISSIONS_HINT =
  'Claude Code: could not update ~/.claude/settings.json, so AutoMem tools will ask for permission. Fix that file and re-run the installer, or add the five allow rules listed in INSTALLATION.md by hand.';

// `--config api_url=…` matches the plugin.json userConfig key. The API key never
// goes in argv, where process inspectors can see it: it is saved afterwards
// through `claude plugin configure --values-stdin` (see installClaudeCodePlugin).
export function claudePluginInstallArgs(params: { endpoint: string }): string[] {
  return [
    'plugin',
    'install',
    CLAUDE_CODE_PLUGIN_REF,
    '--scope',
    'user',
    '--config',
    `api_url=${params.endpoint}`,
  ];
}

/** Saves the plugin options read as one JSON object on stdin. */
export function claudePluginConfigureArgs(): string[] {
  return ['plugin', 'configure', CLAUDE_CODE_PLUGIN_REF, '--values-stdin'];
}

/**
 * The stdin payload for claudePluginConfigureArgs: one JSON line. Without a key
 * only api_url is sent; Claude Code keeps options that are left out.
 */
export function claudePluginOptionsInput(params: { endpoint: string; apiKey?: string }): string {
  const values: Record<string, string> = { api_url: params.endpoint };
  if (params.apiKey) values.api_key = params.apiKey;
  return `${JSON.stringify(values)}\n`;
}

export type ClaudeCodePluginKeyState =
  /** Key saved, and the installed plugin passes it to the memory server. */
  | 'delivered'
  /** No key for this endpoint, none saved, nothing else to pass. */
  | 'not-needed'
  /** No key for this endpoint, but Claude Code still holds one from an earlier install. */
  | 'stale-key'
  /** Claude Code did not save the key. */
  | 'not-saved'
  /** The installed plugin does not pass its options to the memory server. */
  | 'plugin-outdated';
export type ClaudeCodePluginInstallResult = { keyState: ClaudeCodePluginKeyState };

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

// `claude plugin list --json` prints the installed copy's mcpServers as written.
// A copy whose memory server has the CLAUDE_PLUGIN_OPTION_API_KEY env mapping
// passes the saved options to it; an older copy does not.
function passesOptions(runCommand: PluginCommandRunner): boolean {
  const plugin = listClaudePlugins(runCommand)?.find(({ id }) => id === CLAUDE_CODE_PLUGIN_REF);
  const env = plugin?.memory?.env;
  return isRecord(env) && Object.prototype.hasOwnProperty.call(env, 'CLAUDE_PLUGIN_OPTION_API_KEY');
}

// Drive `claude plugin …` to add the marketplace, install the plugin, save its
// endpoint and API key, and confirm through Claude Code that they will reach the
// memory server. Idempotent (skips the add when the marketplace is already
// registered; tolerates an already-installed plugin). Throws only when the
// marketplace add or the install fails, so the caller can fall back to printing
// the /plugin slash commands; everything after that is reported as a key state.
//
// The key travels on stdin only. Output of every `claude plugin` call is treated
// as secret: it is parsed, never copied into a message.
export async function installClaudeCodePlugin(params: {
  endpoint: string;
  apiKey?: string;
  dryRun: boolean;
  runCommand: PluginCommandRunner;
}): Promise<ClaudeCodePluginInstallResult> {
  if (params.dryRun) return { keyState: 'not-needed' };
  const { runCommand, endpoint } = params;
  const apiKey = params.apiKey || undefined;

  ensureClaudeMarketplace(runCommand);

  const installed = runCommand('claude', claudePluginInstallArgs({ endpoint }), CLAUDE_SLOW);
  if (installed.code !== 0 && !isAlreadyPresent(installed)) {
    throw new InstallError(
      "Couldn't install the Claude Code plugin via `claude plugin install`.",
      'Run the two /plugin commands inside Claude Code instead (shown below).'
    );
  }

  // Save the endpoint (and the key, when there is one) on stdin. A value
  // Claude Code would reject, or a URL that is not http(s), skips the save.
  const valuesOk =
    isHttpUrl(endpoint) &&
    !hasControlCharacter(endpoint) &&
    (apiKey === undefined || !hasControlCharacter(apiKey));
  let saved = false;
  if (valuesOk) {
    const save = runCommand('claude', claudePluginConfigureArgs(), {
      ...CLAUDE_QUICK,
      input: claudePluginOptionsInput({ endpoint, apiKey }),
    });
    saved = save.code === 0;
  }

  // Read back whether Claude Code holds a key, whatever the save reported.
  const keySaved =
    readClaudePluginOptions(CLAUDE_CODE_PLUGIN_REF, runCommand)?.configured.includes('api_key') ??
    false;
  if (apiKey && (!saved || !keySaved)) return { keyState: 'not-saved' };

  // The installed copy must pass the options to the memory server whenever
  // there is a key or the endpoint differs from the server's own default.
  const optionsNeeded = Boolean(apiKey) || !sameAutoMemEndpoint(endpoint, DEFAULT_AUTOMEM_API_URL);
  if (optionsNeeded) {
    if (!passesOptions(runCommand)) {
      // Refresh the marketplace first so `plugin update` can see a newer
      // version; its result does not matter, the second list decides.
      updateClaudeMarketplace(runCommand);
      runCommand('claude', ['plugin', 'update', CLAUDE_CODE_PLUGIN_REF], CLAUDE_SLOW);
      if (!passesOptions(runCommand)) return { keyState: 'plugin-outdated' };
    }
  }

  if (!apiKey) return { keyState: keySaved ? 'stale-key' : 'not-needed' };
  return { keyState: 'delivered' };
}

const CLAUDE_CODE_PLUGIN_INSTALLED_ROW = 'Claude Code plugin installed';
const CLAUDE_CODE_PLUGIN_PRE_APPROVAL_ROW =
  'Claude Code plugin installed; tool pre-approval needs a manual step';
// A note, not a follow-up: the setup works, so it never counts as a manual step
// or changes the exit code.
export const CLAUDE_CODE_PLUGIN_STALE_KEY_NOTE =
  'Claude Code still has an AutoMem API key saved by an earlier install and may keep sending it to this server. AutoMem 0.17.0 and later always needs a key, including local Docker installs. If this server uses a different key, or is 0.16.3 or older and has none, run  claude plugin uninstall automem@verygoodplugins-mcp-automem  and re-run the installer.';
export const CLAUDE_CODE_PLUGIN_KEY_NOT_SAVED_HINT =
  'Claude Code plugin: the API key could not be saved. Update Claude Code and re-run the installer, or export AUTOMEM_API_URL and AUTOMEM_API_KEY before using Claude Code.';
// plugin-outdated: also reached when `plugin list --json` could not be read, so
// the texts say what could not be confirmed rather than what is wrong.
export const CLAUDE_CODE_PLUGIN_OUTDATED_HINT =
  'Claude Code plugin: could not confirm that the installed plugin passes the saved endpoint and API key to the memory server, and updating the plugin did not help. Export AUTOMEM_API_URL and AUTOMEM_API_KEY before using Claude Code, then re-run the installer after updating Claude Code or after the next AutoMem plugin release.';
export const CLAUDE_CODE_PLUGIN_OUTDATED_NO_KEY_HINT =
  'Claude Code plugin: could not confirm that the installed plugin passes the saved endpoint to the memory server, and updating the plugin did not help. Export AUTOMEM_API_URL before using Claude Code, then re-run the installer after updating Claude Code or after the next AutoMem plugin release.';

/** Row text and optional follow-up for one install result. Pure; the apply loop only renders it. */
export function claudeCodePluginOutcome(
  keyState: ClaudeCodePluginKeyState,
  preApprovalFailed: boolean,
  /** Whether this install has an API key (picks the plugin-outdated hint). */
  hasKey: boolean
): {
  ok: boolean;
  row: string;
  failure?: { message: string; hint: string; nonBlocking?: true };
  /** A plain line for the closing summary; never a follow-up. */
  note?: string;
} {
  // A blocking follow-up's row wins over the pre-approval row.
  if (keyState === 'not-saved') {
    return {
      ok: false,
      row: 'Claude Code plugin needs API key configuration',
      failure: {
        message: 'Claude Code did not save the AutoMem API key.',
        hint: CLAUDE_CODE_PLUGIN_KEY_NOT_SAVED_HINT,
      },
    };
  }
  if (keyState === 'plugin-outdated') {
    return {
      ok: false,
      row: 'Claude Code plugin cannot use the saved settings yet',
      failure: {
        message:
          'Could not confirm that the installed Claude Code plugin passes its saved settings to the memory server.',
        hint: hasKey ? CLAUDE_CODE_PLUGIN_OUTDATED_HINT : CLAUDE_CODE_PLUGIN_OUTDATED_NO_KEY_HINT,
      },
    };
  }
  const row = preApprovalFailed
    ? CLAUDE_CODE_PLUGIN_PRE_APPROVAL_ROW
    : CLAUDE_CODE_PLUGIN_INSTALLED_ROW;
  if (keyState === 'stale-key') {
    return { ok: !preApprovalFailed, row, note: CLAUDE_CODE_PLUGIN_STALE_KEY_NOTE };
  }
  return { ok: !preApprovalFailed, row };
}

// How the guided installer wires Claude Code. Defaults to the recommended plugin.
export type ClaudeCodeMode = 'plugin' | 'settings';

// How the guided installer wires Cursor. Defaults to the local plugin; `files`
// keeps the mcp.json + project rule + hook install (also `mcp-automem cursor`).
export type CursorMode = 'plugin' | 'files';

/** A file-mode Cursor install found next to a plugin-mode run, and whether to remove it. */
export type CursorFileInstallPlan = {
  /** File-mode artifacts; removable with the user's consent. */
  paths: string[];
  remove: boolean;
  /** Project .cursor/mcp.json files registering AutoMem; only ever removed by hand. */
  projectRegistrations?: string[];
  /** Whether the installer provably wrote what `paths` hold. */
  own?: boolean;
  /** Whether one of the servers is an MCP bridge that the installer connected. */
  bridge?: boolean;
  /** Project files that are not exactly what the installer writes. */
  changed?: string[];
  /** Those of them that stay, because nobody was asked. */
  keep?: string[];
};

/** An installed AutoMem Cursor plugin found next to a files-mode run. */
export type CursorLocalPluginPlan = {
  path: string;
  remove: boolean;
  /** Whether it is connected to an MCP bridge. */
  bridge?: boolean;
};

export const CURSOR_UNINSTALL_COMMAND = `${AUTOMEM_NPX_COMMAND} uninstall cursor`;
const GROK_BOT_STEP = `Grok Bot (desktop and mobile) is set up separately. The \`grok\` command configured here is the Grok Build CLI. Steps for Grok Bot: ${CLIENT_GUIDES.grok}#grok-bot`;

// Re-exported so existing importers (and the CLI surface) keep one entry point,
// while the definitions themselves stay dependency-free in ./clients.js.
export { AGENT_CLIENTS, DEFAULT_AGENT_CLIENTS };
export type { AgentClient };
export type InstallTarget = 'local' | 'cloud' | 'existing';
// Hosted-cloud sub-target: InstaPods (open the setup page → paste the emailed
// URL+key), Railway (guided via the railway CLI), or 'other' (paste credentials
// you already have). InstaPods/Railway fall back to a manual paste if needed.
export const CLOUD_PROVIDERS = ['instapods', 'railway', 'other'] as const;
export type CloudProviderId = (typeof CLOUD_PROVIDERS)[number];
export type InstallActionKind =
  | 'prepare-local'
  | 'provision-cloud'
  | 'verify-endpoint'
  | 'write-env'
  | 'install-agent'
  | 'manual-step';

export type ParsedInstallOptions = ConnectionOptions & {
  target?: InstallTarget;
  cloudProvider?: CloudProviderId;
  clients: AgentClient[];
  endpoint?: string;
  apiKey?: string;
  localDir?: string;
  hermesMode: HermesInstallMode;
  claudeCodeMode: ClaudeCodeMode;
  cursorMode: CursorMode;
  dryRun: boolean;
  yes: boolean;
  noAgentInstall: boolean;
  /** Skip the optional, user-visible first conversation. */
  noWelcome?: boolean;
  /** Consent to install Docker when it is missing (interactive runs ask instead). */
  installDocker?: boolean;
  /** True only when `--endpoint` was on the argv — not when the URL came from env. */
  endpointFromFlag: boolean;
  /** True only when `--api-key` was on the argv — not when the key came from env. */
  apiKeyFromFlag: boolean;
};

export type ResolvedInstallOptions = ParsedInstallOptions & {
  target: InstallTarget;
  localDocker?: LocalDockerPlan;
};

export type DetectedClient = {
  client: AgentClient;
  root: string;
  exists: boolean;
};

export type InstallEnvironment = {
  cwd: string;
  homeDir: string;
  platform: NodeJS.Platform;
  clientRoots: Record<AgentClient, string>;
  prerequisites: {
    node: boolean;
    npm: boolean;
    docker: boolean;
    git: boolean;
    claude: boolean;
  };
  detectedClients: DetectedClient[];
};

export type InstallAction = {
  kind: InstallActionKind;
  title: string;
  detail: string;
  client?: AgentClient;
  paths: string[];
  command?: string;
  // Copy-paste commands for a manual step (e.g. the Claude Code plugin install).
  commands?: string[];
  secret?: boolean;
  // Render `detail` in the plan review even though the action lists paths
  // (the plugin install's paths don't explain what `claude plugin install` does).
  showDetail?: true;
  /** How the tool reaches AutoMem. Set when the run has more than local connections. */
  connection?: string;
};

export type InstallPlan = {
  target: InstallTarget;
  endpoint?: string;
  apiKeyProvided: boolean;
  localDir: string;
  localPorts?: LocalPorts;
  requiresReview: boolean;
  // A preview renders the same stages and the same file paths as a real run, so
  // the renderer needs to know which one this is to label them honestly.
  dryRun: boolean;
  // Deliberate --no-agent-install runs must not get the accidental-zero-agent
  // warning in the review.
  noAgentInstall: boolean;
  /** False when every tool uses the MCP bridge: no API URL, no key and no .env. */
  needsRest: boolean;
  mcpUrl?: string;
  /** Why a tool does not get the connection that was asked for. */
  notes: string[];
  actions: InstallAction[];
};

type DetectOptions = {
  homeDir?: string;
  cwd?: string;
  platform?: NodeJS.Platform;
  commandExists?: (command: string) => boolean;
  pathExists?: (filePath: string) => boolean;
  env?: NodeJS.ProcessEnv;
};

type VerifyEndpointOptions = {
  endpoint: string;
  apiKey?: string;
  fetchFn?: EndpointFetch;
  /** Per-request network timeout (ms). Default 10000. */
  timeoutMs?: number;
  /**
   * Local Docker install waits until AutoMem is actually healthy. `/health` can
   * return 200 with `status: "degraded"` while FalkorDB/Qdrant are disconnected —
   * that is not ready enough to wire agents. Existing/cloud verify still accepts
   * any AutoMem status string (the original identity check).
   */
  requireHealthy?: boolean;
  /** Probe recall even without a key, to find out whether the server needs one. */
  verifyRecall?: boolean;
  /**
   * Absolute `Date.now()` cutoff for the whole verify (health + optional recall).
   * Each probe aborts when this instant is reached so a slow health body cannot
   * hand recall a fresh full `timeoutMs` and overrun `waitForAutoMemEndpoint`'s
   * `deadlineMs`.
   */
  deadlineAt?: number;
};

/** Failures that waiting cannot fix, so a caller can stop and say what to do. */
export type EndpointSetupProblem =
  'mcp-bridge' | 'token-not-configured' | 'api-key-required' | 'invalid-url' | 'invalid-api-key';

/** `api-key-rejected` may also be a fresh deploy still starting, so waits retry it. */
export type VerifyFailureReason = EndpointSetupProblem | 'api-key-rejected';

// A health issue may clear on the next probe. Keep it separate from terminal setup errors.
type HealthIssue =
  | 'disconnected'
  | 'degraded'
  | 'unhealthy'
  | 'answered-earlier'
  | { provider: number; collection: number };

function validDimension(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function classifyHealthIssue(health: Record<string, unknown>): HealthIssue {
  const { status, falkordb, qdrant, vector_dimensions } = health;
  if (falkordb === 'disconnected' || qdrant === 'disconnected') return 'disconnected';
  if (status !== 'degraded') return 'unhealthy';
  if (falkordb === 'connected' && qdrant === 'connected' && isRecord(vector_dimensions)) {
    // mismatch compares configuration to storage, even after the provider has adapted.
    const { provider, collection } = vector_dimensions;
    if (validDimension(provider) && validDimension(collection) && provider !== collection) {
      return { provider, collection };
    }
  }
  return 'degraded';
}

export type VerifyEndpointResult =
  | { ok: true }
  | { ok: false; message: string; reason?: VerifyFailureReason; healthIssue?: HealthIssue };

type WaitEndpointOptions = VerifyEndpointOptions & {
  attempts?: number;
  intervalMs?: number;
  /**
   * Wall-clock cap for the whole wait (ms). Hung `/health` probes otherwise
   * each burn `timeoutMs` (default 10s) plus `intervalMs`, so `attempts: 60`
   * can stretch to ~11 minutes instead of the intended minute.
   */
  deadlineMs?: number;
  // Called before each attempt — lets the caller surface retry progress.
  onAttempt?: (attempt: number, attempts: number) => void;
  /**
   * Called before each attempt, after the deadline check. A returned reason ends
   * the wait at once (`aborted: true`), e.g. when the server's container exited.
   */
  abortCheck?: () => string | undefined;
  /**
   * Require this many CONSECUTIVE successful verifies before declaring ready
   * (default 1). A freshly deployed service can flicker during early boot — health
   * is up but the auth'd recall route flaps as dynamic blueprints register / the
   * container restarts — so a single success is premature. Any failure resets the
   * streak.
   */
  stableChecks?: number;
};

type CommandRunner = (
  command: string,
  args: string[],
  options?: { cwd?: string; env?: NodeJS.ProcessEnv; logFile?: string }
) => void;

const AUTOMEM_REPO = 'https://github.com/verygoodplugins/automem';
const REDACTED = '<redacted>';

// Cap the openclaw CLI's `plugins install` in the guided flow. It shells out to
// an external process whose output we can't surface inside the live checklist, so
// a hang must not freeze the installer — it degrades to a soft per-agent failure.
const OPENCLAW_INSTALL_TIMEOUT_MS = 60_000;

/** A selected host port became unavailable after the preflight. */
export class LocalDockerPortConflict extends InstallError {
  constructor(
    public readonly port: number,
    hint: string
  ) {
    super("Local AutoMem server didn't start (docker compose).", hint);
    this.name = 'LocalDockerPortConflict';
  }
}

function dockerConflictPort(log: string, ports: LocalPorts): number | undefined {
  const selected = new Set(Object.values(ports));
  for (const line of log.split('\n').reverse()) {
    if (!/port is already allocated|address already in use|ports? are not available/i.test(line))
      continue;
    for (const match of line.matchAll(
      /(?:\[[^\]]+\]|(?:\d{1,3}\.){3}\d{1,3}|localhost):(\d{1,5})\b/gi
    )) {
      const port = Number(match[1]);
      if (selected.has(port)) return port;
    }
  }
  return undefined;
}

// Shorten $HOME to ~ so review paths stay readable on one line.
function tildify(filePath: string, homeDir: string = os.homedir()): string {
  if (homeDir && (filePath === homeDir || filePath.startsWith(`${homeDir}${path.sep}`))) {
    return `~${filePath.slice(homeDir.length)}`;
  }
  return filePath;
}

// Discard any keystrokes sitting in the terminal buffer. Used right before the
// apply confirm: keys pressed during the typed plan reveal (impatient Enters
// included) would otherwise be delivered to the prompt the moment it opens.
// Best-effort and brief — resumes stdin in raw mode for a beat, swallowing
// whatever arrives, then restores the paused state inquirer expects.
async function drainBufferedStdin(windowMs = 50): Promise<void> {
  const stdin = process.stdin;
  if (!stdin.isTTY) return;
  const swallow = () => {};
  try {
    stdin.setRawMode?.(true);
    stdin.on('data', swallow);
    stdin.resume();
    await new Promise((resolve) => setTimeout(resolve, windowMs));
  } finally {
    stdin.pause();
    stdin.off('data', swallow);
    stdin.setRawMode?.(false);
  }
}

// A single themed status line (the rich plan is written directly, not boxed, so
// these closers match its left-aligned look instead of a clack rail). A command goes
// below the message on a line of its own, so that it can be copied.
function writeStatus(
  message: string,
  tone: 'info' | 'ok' | 'warn' = 'info',
  command?: string
): void {
  const theme = makeTheme(process.stdout);
  const mark =
    tone === 'ok'
      ? theme.style.gold(theme.symbol.check)
      : tone === 'warn'
        ? theme.style.yellow(theme.symbol.warn)
        : theme.style.dim(theme.symbol.arrow);
  const text = command ? `${message}\n${command}` : message;
  process.stdout.write(`\n${wrapRows(`${mark} `, text).join('\n')}\n`);
}

// The instruction that turns a preview into a real install depends on two things
// renderInstallPlan cannot see, so it lives here rather than in the plan body:
//   1. WHERE dry-run came from. `--dry-run` can be dropped; AUTOMEM_DRY_RUN=1 has
//      no flag to remove (parseInstallArgs seeds dryRun from it). Unsetting the
//      shell var is NOT sufficient advice either: index.ts runs dotenv config()
//      without `override`, so a cleared shell var just falls through to the same
//      key in ./.env. AUTOMEM_DRY_RUN=0 beats both (parseBooleanEnv accepts only
//      1/true/yes, and a real shell var outranks dotenv).
//   2. Whether there is a TTY. A headless re-run also needs --yes, or
//      shouldUseNonInteractivePreview sends it straight back into preview mode.
export function dryRunApplyHint(params: {
  interactive: boolean;
  args: string[];
  env?: NodeJS.ProcessEnv;
}): string {
  const env = params.env ?? process.env;
  const fromFlag = params.args.includes('--dry-run');
  const fromEnv = parseBooleanEnv(env.AUTOMEM_DRY_RUN);
  const disable =
    fromFlag && fromEnv
      ? 'drop --dry-run and set AUTOMEM_DRY_RUN=0 (it is on in your shell or .env)'
      : fromEnv
        ? 'set AUTOMEM_DRY_RUN=0 (it is on in your shell or .env)'
        : fromFlag
          ? 'drop --dry-run'
          : 'turn off dry-run mode';
  if (!params.interactive) return `To apply, ${disable}, then re-run with --yes.`;
  // TTY wording is for a human at a keyboard, not a script: say "preview" and
  // "install for real" instead of flag-native verbs like "drop".
  if (fromFlag && fromEnv)
    return 'To install for real, remove --dry-run, set AUTOMEM_DRY_RUN=0, and run it again.';
  if (fromEnv)
    return 'To install for real, set AUTOMEM_DRY_RUN=0 (it is on in your shell or .env) and run it again.';
  return 'To install for real, run the same command without --dry-run.';
}

// Single-quote a value for the reconstructed command when it contains anything
// a shell would interpret (spaces, &, ?, …) — an unquoted "/AutoMem Server"
// splits into two arguments on paste. Plain values stay bare for readability.
function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, "'\\''")}'`;
}

// Whether a LOCAL retry command should offer --api-key. prepareLocalServer
// reuses-or-generates a token and persists it to localDir/.env BEFORE verify
// runs, so pasting a placeholder key on retry would overwrite that persisted
// real token with the literal string, rotating auth to a known value. Only
// an EXPLICIT user-supplied key (--api-key / typed at the prompt) is safe to
// echo — a generated one must stay out of the command entirely so the next
// run's prepareLocalServer call reuses what's already on disk. Scoped to
// local on purpose: cloud/existing retry commands reflect a different
// question (does a live key exist right now, computed at the call site) and
// must not be answered by this function. Named + exported so the decision is
// unit-testable, not buried inside runGuidedInstall.
export function localRetryHasExplicitApiKey(explicitApiKey: string | undefined): boolean {
  return Boolean(explicitApiKey);
}

// Reconstruct the non-interactive command equivalent to a set of resolved wizard
// answers. Shown when a run stops without applying (declined confirm, failed
// verify) so the user's prompt answers survive as something they can paste. The
// API key is always the literal placeholder YOUR_KEY_HERE — never the value.
export function equivalentInstallCommand(
  options: ConnectionOptions & {
    target: InstallTarget;
    endpoint?: string;
    cloudProvider?: CloudProviderId;
    clients: AgentClient[];
    claudeCodeMode?: ClaudeCodeMode;
    cursorMode?: CursorMode;
    hermesMode?: HermesInstallMode;
    localDir?: string;
    noAgentInstall?: boolean;
    noWelcome?: boolean;
    yes?: boolean;
    apiKeyProvided: boolean;
    localDocker?: LocalDockerPlan;
  }
): string {
  const parts = [`${AUTOMEM_NPX_COMMAND} install`, `--target ${options.target}`];
  if (
    options.target === 'local' &&
    options.localDocker?.mode === 'new' &&
    Object.entries(options.localDocker.ports).some(
      ([key, port]) => port !== LOCAL_PORTS[key as keyof typeof LOCAL_PORTS].defaultPort
    )
  ) {
    parts[0] = `${Object.entries(portEnv(options.localDocker.ports))
      .map(([key, value]) => `${key}=${value}`)
      .join(' ')} ${parts[0]}`;
  }
  // --endpoint is rejected with --target local; its port comes from Compose.
  if (options.endpoint && options.target !== 'local')
    parts.push(`--endpoint ${shellQuote(options.endpoint)}`);
  if (options.target === 'cloud' && options.cloudProvider)
    parts.push(`--cloud-provider ${options.cloudProvider}`);
  // No shell metacharacters in a placeholder: '<your key>' would be parsed as
  // redirections when pasted, silently creating a file named 'key'.
  if (options.apiKeyProvided) parts.push('--api-key YOUR_KEY_HERE');
  const connectsTools = !options.noAgentInstall && options.clients.length > 0;
  if (options.transport && connectsTools) parts.push(`--transport ${options.transport}`);
  if (options.auth && connectsTools) parts.push(`--auth ${options.auth}`);
  if (connectsTools && asksForRemote(options)) {
    if (options.mcpUrl) parts.push(`--mcp-url ${shellQuote(options.mcpUrl)}`);
    // Without the address the same command fails again. A deployment brings its own.
    else if (!deploysToCloud(options)) parts.push('--mcp-url YOUR_BRIDGE_URL');
  }
  if (options.target === 'local' && options.localDir)
    parts.push(`--local-dir ${shellQuote(options.localDir)}`);
  // clients [] with noAgentInstall unset is a CONFIRMED zero-tool selection
  // (the wizard's guard asked). Emitting neither flag would reopen the wizard —
  // or restore the headless default set — on re-run, so both map to the same
  // explicit flag.
  if (!connectsTools) parts.push('--no-agent-install');
  else parts.push(`--clients ${options.clients.join(',')}`);
  if (options.noWelcome) parts.push('--no-welcome');
  if (!options.noAgentInstall && options.clients.includes('claude-code') && options.claudeCodeMode)
    parts.push(`--claude-code-mode ${options.claudeCodeMode}`);
  if (!options.noAgentInstall && options.clients.includes('cursor') && options.cursorMode)
    parts.push(`--cursor-mode ${options.cursorMode}`);
  if (!options.noAgentInstall && options.clients.includes('hermes') && options.hermesMode)
    parts.push(`--hermes-mode ${options.hermesMode}`);
  // A headless run needed --yes to get past shouldUseNonInteractivePreview;
  // a retry command without it would only print a preview in the same shell.
  if (options.yes) parts.push('--yes');
  return parts.join(' ');
}

// Render a failure as a clean themed block — never a raw Error/stack. The message
// is shown as-is; InstallError hints add an actionable follow-up line. "Command
// failed: …" noise from execFileSync is stripped so users see intent, not internals.
export function formatInstallError(
  err: unknown,
  stream: NodeJS.WriteStream = process.stderr
): string {
  const theme = makeTheme(stream);
  const linkUrls = (text: string): string =>
    text.replace(/https?:\/\/[^\s]+/g, (url) => {
      const trimmed = url.replace(/[.,;:!?)]+$/, '');
      const trailing = url.slice(trimmed.length);
      return trimmed.length > 0 ? `${theme.link(trimmed)}${trailing}` : url;
    });
  let message = err instanceof Error ? err.message : String(err);
  message = message.replace(/^Command failed:.*$/m, '').trim() || 'AutoMem install failed.';
  const lines = [`\n${theme.style.red(theme.symbol.cross)} ${theme.style.bold(linkUrls(message))}`];
  if (err instanceof InstallError && err.hint) {
    // The hint is the recovery path — indent every line and keep it normal
    // weight (dim recovery text is illegible on light terminals). Multi-line
    // recovery blocks get a blank line so the steps don't crowd the headline.
    if (err.hint.includes('\n')) lines.push('');
    for (const hintLine of err.hint.split('\n')) {
      lines.push(`  ${linkUrls(hintLine)}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

export type LocalHealthInspect = {
  composePs?: string;
  apiLogs?: string;
};

function runDockerCompose(localDir: string, args: string[], timeoutMs = 8_000): string | undefined {
  const result = spawnSync('docker', ['compose', ...args], {
    cwd: localDir,
    encoding: 'utf8',
    timeout: timeoutMs,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const output = `${result.stdout ?? ''}${result.status === 0 ? '' : (result.stderr ?? '')}`.trim();
  if (!output) return undefined;
  return output;
}

// Best-effort snapshot of the local stack after a health timeout. Never throws —
// a hung docker CLI must not replace the recovery hint with a second crash.
export function inspectLocalHealth(localDir: string): LocalHealthInspect {
  if (!fs.existsSync(localDir)) return {};
  try {
    return {
      composePs: runDockerCompose(localDir, ['ps', '-a']),
      apiLogs: runDockerCompose(localDir, ['logs', '--no-color', '--tail', '12', 'flask-api']),
    };
  } catch {
    return {};
  }
}

// Timeout first: verifyAutoMemEndpoint formats hangs as
// "Could not reach AutoMem endpoint …: timed out after Ns", so the reachability
// pattern would otherwise steal those and send people looking for a crash or a
// port conflict.
function localConnectionFailure(waitMessage: string): 'timeout' | 'unreachable' | undefined {
  const lower = waitMessage.toLowerCase();
  if (/timed out|timeout|aborted/.test(lower)) return 'timeout';
  if (/econnrefused|fetch failed|could not reach|enotfound/.test(lower)) return 'unreachable';
  return undefined;
}

function explainLocalHealthFailure(waitMessage: string): string {
  const lower = waitMessage.toLowerCase();
  const connection = localConnectionFailure(waitMessage);
  if (connection === 'timeout') {
    return 'The health check timed out. First boot after a rebuild can take a couple of minutes while Python and models load.';
  }
  if (connection === 'unreachable') {
    return 'Nothing accepted the connection. The API container is usually still booting, crashed, or something else is bound to port 8001.';
  }
  if (/(falkordb|qdrant) disconnected/.test(lower)) {
    return 'The API is up, but FalkorDB or Qdrant is not connected. After a rebuild, leftover containers can sit on the wrong Docker network.';
  }
  if (/http \d+/.test(lower)) {
    return `The port answered, but the check failed: ${waitMessage}`;
  }
  if (/not json|status field/.test(lower)) {
    return `Something is listening on that port, but it does not look like AutoMem. ${waitMessage}`;
  }
  return waitMessage;
}

/**
 * localDir as it goes into a pasted `cd … && docker compose …`. The installer runs
 * Compose with this cwd, so Compose names the project after the real path; a
 * shell `cd` into a symlink keeps a logical $PWD that Compose would name a
 * second project after. The given path when it cannot be resolved.
 */
function recoveryDir(localDir: string): string {
  try {
    return shellQuote(fs.realpathSync(localDir));
  } catch {
    return shellQuote(localDir);
  }
}

/** 300_000 -> '5 minutes', 150_000 -> '2 minutes', 30_000 -> '30 seconds'. Never rounds up. */
function waitedPhrase(ms: number): string {
  if (ms >= 60_000) {
    const minutes = Math.floor(ms / 60_000);
    return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  }
  const seconds = Math.round(ms / 1000);
  return `${seconds} second${seconds === 1 ? '' : 's'}`;
}

function recentApiLogLines(apiLogs: string, secrets: readonly string[]): string[] {
  // One line per progress bar: its stale frames would crowd out the real lines.
  return cleanLogLines(apiLogs, secrets, { lastFrameOnly: true })
    .slice(-8)
    .map((row) => `  ${row}`);
}

function localInspectLines(
  localDir: string,
  inspect: LocalHealthInspect,
  secrets: readonly string[]
): string[] {
  const lines: string[] = [];
  if (inspect.composePs) {
    lines.push('', 'Containers right now:');
    for (const row of inspect.composePs.split('\n').slice(0, 8)) {
      lines.push(`  ${row}`);
    }
  }
  if (inspect.apiLogs) {
    lines.push('', 'Recent flask-api logs:', ...recentApiLogLines(inspect.apiLogs, secrets));
  }
  const logFile = path.join(localDir, 'install.log');
  if (fs.existsSync(logFile)) {
    lines.push('', `Full compose log: ${tildify(logFile)}`);
  }
  return lines;
}

type LocalHealthFailure = {
  endpoint: string;
  localDir: string;
  waitMessage: string;
  healthIssue?: HealthIssue;
  retryCommand: string;
  inspect?: LocalHealthInspect;
  /** Environment Compose ran with; its credentials are masked too (default process.env). */
  env?: NodeJS.ProcessEnv;
  waitedMs?: number;
  phase?: string;
};

export function localHealthRecoveryHint(params: LocalHealthFailure): string {
  const dir = recoveryDir(params.localDir);
  const inspect = params.inspect ?? inspectLocalHealth(params.localDir);
  const secrets = serverSecrets(params.localDir, params.env);
  const healthUrl = `${params.endpoint.replace(/\/$/, '')}/health`;
  const apiPort = new URL(params.endpoint).port || '8001';
  const issue = params.healthIssue;
  // The latest health response takes precedence over earlier connection errors in the logs.
  if (issue && issue !== 'disconnected') {
    const guidance = [];
    if (typeof issue === 'object') {
      guidance.push(
        `Both databases are connected. The embedding model produces ${issue.provider} values per memory, but the collection expects ${issue.collection}.`,
        'Check the API logs for errors loading or downloading the embedding model.',
        'If the sizes still differ after loading, restore the embedding model that created this collection.'
      );
    } else {
      guidance.push(
        issue === 'answered-earlier'
          ? 'The last check could not reach AutoMem.'
          : `AutoMem reports a ${issue === 'degraded' ? 'degraded' : 'failed'} health check.`,
        'Check the API logs and the latest health report.'
      );
    }
    return [
      ...guidance,
      `     cd ${dir} && docker compose logs flask-api --tail 80`,
      `     curl ${healthUrl}`,
      'When the status is healthy, re-run the installer.',
      `     ${params.retryCommand}`,
      ...localInspectLines(params.localDir, inspect, secrets),
    ].join('\n');
  }
  if (
    params.waitedMs !== undefined &&
    params.waitedMs >= 120_000 &&
    localConnectionFailure(params.waitMessage)
  ) {
    // After a long wait on a server that never answered, the likeliest cause is a
    // slow first boot (the embedding model downloads before Flask listens).
    // Re-running is only useful once /health answers: then install discovers the
    // running server and reuses it with its own tokens, instead of starting a new
    // stack on ports that are now taken.
    const lines = [
      // The error message above this hint already says how long we waited.
      'It may still be starting: on a first run the server downloads its embedding model before it listens.',
    ];
    if (params.phase) lines.push(`Last seen: ${params.phase}.`);
    lines.push(
      '',
      'What to do:',
      `1. Watch it finish starting. It is ready when curl ${healthUrl} answers:`,
      `     cd ${dir} && docker compose logs -f flask-api`,
      `     curl ${healthUrl}`,
      '2. Once it answers, re-run the install. It reuses the running server and keeps its tokens:',
      `     ${params.retryCommand}`,
      ...localInspectLines(params.localDir, inspect, secrets)
    );
    return lines.join('\n');
  }
  const lines = [
    `Docker Compose started the containers, then we waited for GET ${healthUrl}.`,
    explainLocalHealthFailure(params.waitMessage),
    '',
    'What to try:',
    '1. Confirm Docker Desktop is running (whale icon in the menu bar).',
    '2. Check containers:',
    `     cd ${dir} && docker compose ps`,
    '3. If flask-api is Exited or Restarting, read the crash:',
    `     cd ${dir} && docker compose logs flask-api --tail 80`,
    `4. If port ${apiPort} is taken by something else:`,
    `     docker ps    # or: lsof -iTCP:${apiPort} -sTCP:LISTEN`,
    '     Stop that process, then re-run.',
    '5. First start after a rebuild can take a couple of minutes. Watch logs, wait until /health works, then:',
    `     ${params.retryCommand}`,
  ];
  const inspectBlob =
    `${params.waitMessage}\n${inspect.composePs ?? ''}\n${inspect.apiLogs ?? ''}`.toLowerCase();
  if (
    /falkordb|qdrant/.test(inspectBlob) &&
    /disconnected|name or service not known|connection refused|connectionerror/.test(inspectBlob)
  ) {
    lines.push(
      '6. If the API is up but FalkorDB/Qdrant show disconnected, recreate the whole stack (old containers can sit on the wrong Docker network):',
      `     cd ${dir} && docker compose down && docker compose up -d --build`
    );
  }
  lines.push('', 'Or skip Docker and pick Hosted Cloud on the next run.');
  lines.push(...localInspectLines(params.localDir, inspect, secrets));
  return lines.join('\n');
}

export function localHealthTimeoutError(params: LocalHealthFailure): InstallError {
  const endpoint = params.endpoint.replace(/\/$/, '');
  return new InstallError(
    params.healthIssue
      ? `AutoMem answered at ${endpoint} but did not become healthy.`
      : params.waitedMs === undefined
        ? `The local server started, but AutoMem never answered at ${endpoint}.`
        : `The local server started, but AutoMem did not answer at ${endpoint} within ${waitedPhrase(params.waitedMs)}.`,
    localHealthRecoveryHint(params)
  );
}

/**
 * The API container crashed (or crash-loops) before /health ever answered. Only
 * flask-api is down: the database containers keep running and keep their ports,
 * so re-running the install at once would fail on those ports. A re-run finds the
 * server to reuse through /health, so the API has to be answering first.
 */
export function localApiExitedError(params: {
  endpoint: string;
  localDir: string;
  reason: string;
  retryCommand: string;
  inspect?: LocalHealthInspect;
  /** Environment Compose ran with; its credentials are masked too (default process.env). */
  env?: NodeJS.ProcessEnv;
}): InstallError {
  const dir = recoveryDir(params.localDir);
  const inspect = params.inspect ?? inspectLocalHealth(params.localDir);
  const secrets = serverSecrets(params.localDir, params.env);
  const healthUrl = `${params.endpoint.replace(/\/$/, '')}/health`;
  const lines = [
    "The API container's own log usually names the cause. The database containers are still running.",
  ];
  if (inspect.apiLogs) {
    lines.push('', 'Recent flask-api logs:', ...recentApiLogLines(inspect.apiLogs, secrets));
  }
  lines.push(
    '',
    'What to try:',
    '1. Read the full log:',
    `     cd ${dir} && docker compose logs flask-api --tail 80`,
    '2. Fix the cause, then start the API again:',
    `     cd ${dir} && docker compose up -d flask-api`,
    '3. When this answers, finish the install:',
    `     curl ${healthUrl}`,
    `     ${params.retryCommand}`,
    '     The re-run reuses the running server and keeps its tokens.'
  );
  const logFile = path.join(params.localDir, 'install.log');
  if (fs.existsSync(logFile)) {
    lines.push('', `Full compose log: ${tildify(logFile)}`);
  }
  return new InstallError(`The AutoMem API did not start: ${params.reason}.`, lines.join('\n'));
}

/**
 * What answers for a local install cannot be used. The installer chose the URL and
 * keeps the token in the server .env, so the advice for a remote server does not fit.
 * --yes refuses ports in use and only reuses a server whose /health succeeds, so the
 * steps get the stack to one of those states before the re-run.
 */
export function localSetupError(params: {
  reason: EndpointSetupProblem;
  message: string;
  endpoint: string;
  localDir: string;
  retryCommand: string;
}): InstallError {
  const { reason, retryCommand } = params;
  const dir = recoveryDir(params.localDir);
  const endpoint = params.endpoint.replace(/\/$/, '');
  const apiPort = new URL(endpoint).port || '8001';
  const findPortHolder = `     docker ps    # or: lsof -iTCP:${apiPort} -sTCP:LISTEN`;
  if (reason === 'mcp-bridge') {
    return new InstallError(
      SETUP_PROBLEM_HEADLINE[reason],
      [
        LOCAL_NOTHING_WRITTEN,
        `What answers at ${endpoint} is the MCP bridge or another MCP server, not the AutoMem API.`,
        '',
        'What to do:',
        `1. See what else holds port ${apiPort}:`,
        findPortHolder,
        '2. Stop that process, or choose another port: set AUTOMEM_API_HOST_PORT to a free port at the start of the command in step 4, in place of any value already there.',
        '3. Stop the local AutoMem containers, so that their ports are free again (stored memories are kept):',
        `     cd ${dir} && docker compose down`,
        '4. Re-run the install:',
        `     ${retryCommand}`,
      ].join('\n')
    );
  }
  if (reason === 'token-not-configured' || reason === 'invalid-api-key') {
    // A bad key from a flag or the environment is refused earlier, so here it came from the server .env.
    const [problem, step, restart, restartCommand, after] =
      reason === 'token-not-configured'
        ? [
            `What answers at ${endpoint} has no API token, so it refuses every request.`,
            "Check that AUTOMEM_API_TOKEN has a value in the server's .env, and add one if it does not:",
            // A new install has already written a token, and `up` alone keeps a
            // container whose settings did not change.
            'Recreate the containers, so that Compose reads that file again (stored memories are kept):',
            'docker compose down && docker compose up -d --build',
            [
              `If it still says that no token is configured, another AutoMem server may be answering on port ${apiPort}:`,
              findPortHolder,
            ],
          ]
        : [
            'AUTOMEM_API_TOKEN of the local server contains a line break or another character that cannot be sent in a header.',
            "Set AUTOMEM_API_TOKEN to a new single-line value in the server's .env:",
            'Start the API again, so that Compose reads that file again:',
            'docker compose up -d flask-api',
            [],
          ];
    return new InstallError(
      SETUP_PROBLEM_HEADLINE[reason],
      [
        LOCAL_NOTHING_WRITTEN,
        problem,
        '',
        'What to do:',
        `1. ${step}`,
        `     ${dir}/.env`,
        `2. ${restart}`,
        `     cd ${dir} && ${restartCommand}`,
        '3. When this reports "healthy", finish the install:',
        `     curl ${endpoint}/health`,
        `     ${retryCommand}`,
        '     The re-run reuses the running server and keeps its tokens.',
        ...after,
      ].join('\n')
    );
  }
  return endpointSetupError({ ...params, machineState: LOCAL_NOTHING_WRITTEN });
}

function parseBooleanEnv(value: string | undefined): boolean {
  return value === '1' || value?.toLowerCase() === 'true' || value?.toLowerCase() === 'yes';
}

function assertValue(args: string[], index: number, flag: string): string {
  const value = args[index + 1];
  if (!value) {
    throw new Error(`${flag} requires a value`);
  }
  return value;
}

function parseTarget(value: string | undefined): InstallTarget | undefined {
  if (!value) return undefined;
  if (value === 'local' || value === 'cloud' || value === 'existing') return value;
  throw new Error(`Invalid install target: ${value}. Expected local, cloud, or existing.`);
}

function parseCloudProvider(value: string | undefined): CloudProviderId | undefined {
  if (!value) return undefined;
  if ((CLOUD_PROVIDERS as readonly string[]).includes(value)) return value as CloudProviderId;
  throw new Error(`Invalid cloud provider: ${value}. Expected ${CLOUD_PROVIDERS.join(' or ')}.`);
}

function parseHermesMode(value: string | undefined): HermesInstallMode | undefined {
  if (!value) return undefined;
  if (value === 'mcp' || value === 'provider' || value === 'both') return value;
  throw new Error(`Invalid Hermes install mode: ${value}. Expected mcp, provider, or both.`);
}

function parseClaudeCodeMode(value: string | undefined): ClaudeCodeMode | undefined {
  if (!value) return undefined;
  if (value === 'plugin' || value === 'settings') return value;
  throw new Error(`Invalid Claude Code mode: ${value}. Expected plugin or settings.`);
}

function parseCursorMode(value: string | undefined): CursorMode | undefined {
  if (!value) return undefined;
  if (value === 'plugin' || value === 'files') return value;
  throw new Error(`Invalid Cursor mode: ${value}. Expected plugin or files.`);
}

function parseClients(value: string | undefined): AgentClient[] | undefined {
  if (!value) return undefined;
  const requested = value
    .split(',')
    .map((client) => client.trim())
    .filter(Boolean);
  const invalid = requested.find((client) => !AGENT_CLIENTS.includes(client as AgentClient));
  if (invalid) {
    throw new Error(
      `Invalid AutoMem client: ${invalid}. Expected one of ${AGENT_CLIENTS.join(', ')}.`
    );
  }
  return requested as AgentClient[];
}

export function parseInstallArgs(
  argv: string[] = [],
  env: NodeJS.ProcessEnv = process.env
): ParsedInstallOptions {
  const args = expandConnectionArgs(argv);
  const connection: { transport?: string; auth?: string; mcpUrl?: string } = {};
  let target = parseTarget(env.AUTOMEM_INSTALL_TARGET);
  let cloudProvider = parseCloudProvider(env.AUTOMEM_CLOUD_PROVIDER);
  let clients = parseClients(env.AUTOMEM_CLIENTS);
  const envEndpoint = env.AUTOMEM_API_URL || env.AUTOMEM_ENDPOINT;
  const envApiKey = env.AUTOMEM_API_KEY || env.AUTOMEM_API_TOKEN;
  let endpoint = envEndpoint;
  let apiKey = envApiKey;
  // Whether the URL/key came from argv rather than the environment. An explicit
  // flag is the operator naming the value for this run; an inherited one is not.
  let endpointFromFlag = false;
  let apiKeyFromFlag = false;
  let localDir = env.AUTOMEM_LOCAL_DIR;
  let hermesMode = parseHermesMode(env.AUTOMEM_HERMES_MODE);
  let claudeCodeMode = parseClaudeCodeMode(env.AUTOMEM_CLAUDE_CODE_MODE);
  let cursorMode = parseCursorMode(env.AUTOMEM_CURSOR_MODE);
  let dryRun = parseBooleanEnv(env.AUTOMEM_DRY_RUN);
  let yes = parseBooleanEnv(env.AUTOMEM_YES);
  let noAgentInstall = parseBooleanEnv(env.AUTOMEM_NO_AGENT_INSTALL);
  let noWelcome = parseBooleanEnv(env.AUTOMEM_NO_WELCOME);
  let installDocker = parseBooleanEnv(env.AUTOMEM_INSTALL_DOCKER);

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    switch (arg) {
      case '--target':
        target = parseTarget(assertValue(args, i, arg));
        i += 1;
        break;
      case '--cloud-provider':
        cloudProvider = parseCloudProvider(assertValue(args, i, arg));
        i += 1;
        break;
      case '--client':
        clients = parseClients(assertValue(args, i, arg));
        i += 1;
        break;
      case '--clients':
        clients = parseClients(assertValue(args, i, arg));
        i += 1;
        break;
      case '--endpoint':
        endpoint = assertValue(args, i, arg);
        endpointFromFlag = true;
        i += 1;
        break;
      case '--api-key':
        apiKey = assertValue(args, i, arg);
        apiKeyFromFlag = true;
        i += 1;
        break;
      case '--local-dir':
        localDir = assertValue(args, i, arg);
        i += 1;
        break;
      case '--hermes-mode':
        hermesMode = parseHermesMode(assertValue(args, i, arg));
        i += 1;
        break;
      case '--claude-code-mode':
        claudeCodeMode = parseClaudeCodeMode(assertValue(args, i, arg));
        i += 1;
        break;
      case '--cursor-mode':
        cursorMode = parseCursorMode(assertValue(args, i, arg));
        i += 1;
        break;
      case '--transport':
        connection.transport = assertValue(args, i, arg);
        i += 1;
        break;
      case '--auth':
        connection.auth = assertValue(args, i, arg);
        i += 1;
        break;
      case '--mcp-url':
        connection.mcpUrl = assertValue(args, i, arg);
        i += 1;
        break;
      case '--dry-run':
        dryRun = true;
        break;
      case '--yes':
      case '-y':
        yes = true;
        break;
      case '--no-agent-install':
        noAgentInstall = true;
        break;
      case '--no-welcome':
        noWelcome = true;
        break;
      case '--install-docker':
        installDocker = true;
        break;
      default:
        break;
    }
  }

  // An environment key belongs to the environment's endpoint. Selecting a different
  // host with --endpoint must not forward that credential to it — the per-host
  // installers receive this as an explicit apiKey, which bypasses their own pairing
  // checks, so the pairing has to happen here too.
  if (
    !apiKeyFromFlag &&
    envApiKey &&
    envEndpoint &&
    endpoint &&
    !sameEndpoint(endpoint, envEndpoint)
  ) {
    apiKey = undefined;
  }

  return {
    target,
    cloudProvider,
    clients: clients ?? [...DEFAULT_AGENT_CLIENTS],
    endpoint,
    apiKey,
    localDir,
    hermesMode: hermesMode ?? 'mcp',
    claudeCodeMode: claudeCodeMode ?? 'plugin',
    cursorMode: cursorMode ?? 'plugin',
    dryRun,
    yes,
    noAgentInstall,
    ...(noWelcome ? { noWelcome: true } : {}),
    ...(installDocker ? { installDocker: true } : {}),
    ...readConnectionOptions(connection, env),
    endpointFromFlag,
    apiKeyFromFlag,
  };
}

/**
 * Local Docker is the default: no account, nothing leaves the computer. A named
 * endpoint, or a request for a remote connection, means the user already has a
 * server, so that wins.
 */
export function defaultInstallTarget(
  options: Pick<ParsedInstallOptions, 'target' | 'endpoint'> & ConnectionOptions
): InstallTarget {
  return options.target ?? (options.endpoint || asksForRemote(options) ? 'existing' : 'local');
}

function defaultCommandExists(command: string): boolean {
  try {
    // On Windows, npm/docker/git are `.cmd`/`.bat` shims that execFileSync cannot
    // resolve without a shell, so probing 'npm' directly always throws and the
    // prerequisite check reports it missing. The command list is fixed (node, npm,
    // docker, git — never user input), so enabling the shell on win32 is safe.
    const probe = (options: { cwd?: string; env?: NodeJS.ProcessEnv }) =>
      execFileSync(command, ['--version'], {
        ...options,
        stdio: 'ignore',
        shell: process.platform === 'win32',
      });
    if (command === 'claude') withHostCommandOptions(probe);
    else probe({});
    return true;
  } catch {
    return false;
  }
}

export function detectInstallEnvironment(options: DetectOptions = {}): InstallEnvironment {
  const homeDir = options.homeDir ?? os.homedir();
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const pathExists = options.pathExists ?? fs.existsSync;
  const commandExists = options.commandExists ?? defaultCommandExists;
  const clientRoots: Record<AgentClient, string> = {
    codex: resolveCodexPaths({ homeDir, env }).home,
    'claude-code': path.join(homeDir, '.claude'),
    cursor: path.join(homeDir, '.cursor'),
    openclaw: path.join(homeDir, '.openclaw'),
    hermes: env.HERMES_HOME || path.join(homeDir, '.hermes'),
    grok: env.GROK_HOME || path.join(homeDir, '.grok'),
  };

  const candidates: DetectedClient[] = AGENT_CLIENTS.map((client) => ({
    client,
    root: clientRoots[client],
    exists: pathExists(clientRoots[client]),
  }));

  return {
    cwd,
    homeDir,
    platform: options.platform ?? process.platform,
    clientRoots,
    prerequisites: {
      node: commandExists('node'),
      npm: commandExists('npm'),
      docker: commandExists('docker'),
      git: commandExists('git'),
      // Soft prerequisite: only the plugin auto-install path uses it, and that path
      // falls back to printed /plugin commands when claude is absent. Never required.
      claude: commandExists('claude'),
    },
    detectedClients: candidates.filter((client) => client.exists),
  };
}

/** Said with the commands that take the bridge connection away before another one is added. */
const bridgeGoesFirst = (homeDir: string): string =>
  'They start with what takes away the MCP bridge connection that is there now, because with two connections every memory tool appears twice.' +
  (hasRemotePlugin(homeDir)
    ? ' The remote plugin still holds the bridge token, if one was saved for it.'
    : '');

/** Why the Claude Code plugin cannot go beside a server that the user has. Reads only. */
function claudePluginRefusal(
  homeDir: string,
  mcpUrl: string | undefined,
  runCommand: PluginCommandRunner
): InstallError | undefined {
  try {
    findDoubledUserServers({ homeDir, name: '', mcpUrl, runCommand });
    return undefined;
  } catch (error) {
    if (error instanceof InstallError) return error;
    throw error;
  }
}

/** For a machine on which the installer found no `claude`, and for a plan, which starts none. */
const NO_CLAUDE: PluginCommandRunner = () => ({ code: 127, stdout: '', stderr: '' });

/**
 * Names a remote server `memory` that stays and that the installer cannot show to be its own, or
 * the file that may have one.
 */
function strangerMemoryNote(homeDir: string, keptEntry = false): string | undefined {
  if (keptEntry) {
    return `Claude Code: a server in ${claudeUserConfigPath(homeDir)} has the name that the installer used, but it is not the entry that the installer recorded, so it was left there. It may be a second AutoMem server. If it is AutoMem, remove it.`;
  }
  const unchecked = uncheckedServersNote(homeDir);
  if (unchecked) return `Claude Code: ${unchecked}`;
  const server = findKeptClaudeServer(homeDir);
  return server && !server.recorded
    ? `Claude Code: ${server.text.replace(/^Left/, 'left')}`
    : undefined;
}

/** `claude` on the PATH, or an existing ~/.claude. */
function hasClaudeCode(environment: InstallEnvironment): boolean {
  return (
    environment.prerequisites.claude ||
    environment.detectedClients.some((detected) => detected.client === 'claude-code')
  );
}

/**
 * The tools of a run that asks nothing and names none: the default ones that are installed.
 * The others that it finds change only when they are named, so those are for a message.
 */
export function unattendedClients(environment: InstallEnvironment): {
  clients: AgentClient[];
  alsoFound: AgentClient[];
} {
  const detected = new Set(environment.detectedClients.map(({ client }) => client));
  if (hasClaudeCode(environment)) detected.add('claude-code');
  const clients = DEFAULT_AGENT_CLIENTS.filter((client) => detected.has(client));
  return {
    clients,
    alsoFound: AGENT_CLIENTS.filter(
      (client) => detected.has(client) && !(clients as AgentClient[]).includes(client)
    ),
  };
}

// Plugin-mode tool pre-approval writes ~/.claude/settings.json. Do it only on a
// machine that has Claude Code: otherwise the printed /plugin commands are the whole step and nothing is
// written under ~/.claude.
function shouldPreApproveClaudeCodePlugin(environment: InstallEnvironment): boolean {
  return hasClaudeCode(environment);
}

// Clients whose install actually failed. A non-blocking failure (the plugin is
// installed and working; only tool prompts remain) still prints its hint and
// sets the exit code, but must not drop the client from the installed list.
export function clientsWithBlockingFailures(
  failures: ReadonlyArray<{ client: AgentClient; nonBlocking?: boolean }>
): Set<AgentClient> {
  return new Set(failures.filter((failure) => !failure.nonBlocking).map((f) => f.client));
}

function defaultLocalDir(homeDir: string): string {
  return path.join(homeDir, '.automem', 'server');
}

function hermesPaths(environment: InstallEnvironment, mode: HermesInstallMode): string[] {
  const base = [
    path.join(environment.clientRoots.hermes, 'config.yaml'),
    path.join(environment.clientRoots.hermes, 'SOUL.md'),
  ];
  if (mode === 'provider' || mode === 'both') {
    base.push(
      path.join(environment.clientRoots.hermes, 'plugins', 'automem', '__init__.py'),
      path.join(environment.clientRoots.hermes, 'plugins', 'automem', 'plugin.yaml'),
      path.join(environment.clientRoots.hermes, '.env')
    );
  }
  return base;
}

function agentPaths(
  client: AgentClient,
  environment: InstallEnvironment,
  options: Pick<ResolvedInstallOptions, 'hermesMode'>,
  connection?: RemoteConnection
): string[] {
  if (connection) {
    const { codex, hermes } = environment.clientRoots;
    return [
      ...agentPaths(client, environment, options).filter(
        (file) => file !== resolveCodexPaths({ dir: codex }).connectionPath
      ),
      ...(client === 'hermes' && connection.auth === 'header' && options.hermesMode === 'mcp'
        ? [path.join(hermes, '.env')]
        : []),
      ...(client === 'claude-code' ? [claudeUserConfigPath(environment.homeDir)] : []),
      // The record of the entry, and the token in header mode.
      path.join(
        client === 'claude-code'
          ? claudeFolder(environment.homeDir)
          : environment.clientRoots[client],
        'automem'
      ),
    ];
  }
  switch (client) {
    case 'codex':
      return [
        path.join(environment.cwd, 'AGENTS.md'),
        resolveCodexPaths({ dir: environment.clientRoots.codex }).configPath,
        resolveCodexPaths({ dir: environment.clientRoots.codex }).connectionPath,
      ];
    case 'claude-code':
      return [
        path.join(environment.homeDir, '.claude', 'settings.json'),
        path.join(environment.homeDir, '.claude', 'hooks'),
        path.join(environment.homeDir, '.claude', 'scripts'),
      ];
    case 'cursor':
      return [
        path.join(environment.homeDir, '.cursor', 'mcp.json'),
        path.join(environment.cwd, '.cursor', 'rules', 'automem.mdc'),
        path.join(environment.cwd, '.cursor', 'hooks.json'),
        path.join(environment.cwd, '.cursor', 'hooks', 'automem-session-start.mjs'),
      ];
    case 'openclaw':
      return [path.join(environment.clientRoots.openclaw, 'openclaw.json')];
    case 'hermes':
      return hermesPaths(environment, options.hermesMode);
    case 'grok': {
      const grok = resolveGrokPaths({ dir: environment.clientRoots.grok });
      return [grok.configPath, grok.agentsPath];
    }
  }
}

/** Every file that a run may back up and that can hold a key or a token. */
function keyFiles(options: ResolvedInstallOptions, environment: InstallEnvironment): string[] {
  const clients = options.noAgentInstall ? [] : options.clients;
  return [
    path.join(environment.cwd, '.env'),
    path.join(options.localDir ?? defaultLocalDir(environment.homeDir), '.env'),
    ...clients.flatMap((client) => agentPaths(client, environment, { hermesMode: 'both' })),
    ...(clients.includes('claude-code') ? [claudeUserConfigPath(environment.homeDir)] : []),
  ];
}

function displayKey(apiKey: string | undefined): string | undefined {
  return apiKey ? REDACTED : undefined;
}

// Local Docker binds the selected API port. An inherited AUTOMEM_API_URL
// from a project .env is not `--endpoint` — treating it as such aborted the
// interactive Local Docker path. Pin unless the operator passed `--endpoint`.
// A key inherited alongside a foreign URL is paired to that URL, so drop it
// unless `--api-key` named a credential for this run.
export function pinLocalInstallOptions(options: ResolvedInstallOptions): ResolvedInstallOptions {
  if (options.target !== 'local') return options;
  if (options.endpointFromFlag) return options;
  const localEndpoint =
    options.localDocker?.mode === 'reuse'
      ? options.localDocker.endpoint
      : options.localDocker?.mode === 'new'
        ? `http://127.0.0.1:${options.localDocker.ports.AUTOMEM_API_HOST_PORT}`
        : DEFAULT_AUTOMEM_API_URL;
  const foreign = Boolean(options.endpoint) && !sameEndpoint(options.endpoint, localEndpoint);
  return {
    ...options,
    endpoint: localEndpoint,
    apiKey: foreign && !options.apiKeyFromFlag ? undefined : options.apiKey,
  };
}

export function buildInstallPlan(params: {
  options: ResolvedInstallOptions;
  environment: InstallEnvironment;
  /** Plugin mode only: a detected file-mode Cursor install and the removal decision. */
  cursorFileInstall?: CursorFileInstallPlan;
  /** Files mode only: an installed AutoMem Cursor plugin and the removal decision. */
  cursorLocalPlugin?: CursorLocalPluginPlan;
  /** Why Cursor stays as it is. */
  cursorBlocked?: CursorBlock;
  /** Without it every tool gets a local connection. */
  connections?: ClientConnections | 'pending';
}): InstallPlan {
  const options = pinLocalInstallOptions(params.options);
  const { environment } = params;
  const pending = params.connections === 'pending';
  const connections = params.connections === 'pending' ? undefined : params.connections;
  const needsRest = connections?.needsRest ?? true;
  const localDir = options.localDir ?? defaultLocalDir(environment.homeDir);
  // A custom --endpoint is not a local Compose host-port setting. Inherited env
  // URLs are pinned above; only an explicit flag is a contradiction.
  if (
    options.target === 'local' &&
    options.endpointFromFlag &&
    options.endpoint &&
    options.endpoint.replace(/\/$/, '') !== DEFAULT_AUTOMEM_API_URL.replace(/\/$/, '')
  ) {
    throw new InstallError(
      '--endpoint is not supported with --target local.',
      'Choose an API port during local setup, or use --target existing for another endpoint.'
    );
  }
  const endpoint = options.endpoint;
  const actions: InstallAction[] = [];

  if (options.target === 'local') {
    const reuse = options.localDocker?.mode === 'reuse' ? options.localDocker : undefined;
    actions.push({
      kind: 'prepare-local',
      title: reuse
        ? reuse.update
          ? 'Update running AutoMem server'
          : 'Use running AutoMem server'
        : 'Prepare local AutoMem server',
      detail: reuse
        ? reuse.update
          ? `Update the existing ${reuse.version} checkout and rebuild its API, keeping the database containers running.`
          : `Use the existing ${reuse.version} server without rebuilding it.`
        : `Clone or update ${AUTOMEM_REPO}, write local tokens, port and embedding settings, and start Docker Compose in ${localDir}.`,
      paths: reuse ? [] : [localDir, path.join(localDir, '.env')],
      command: reuse
        ? undefined
        : `git clone ${AUTOMEM_REPO} ${shellQuote(localDir)} && docker compose up -d --build`,
      secret: !reuse,
    });
  } else if (options.target === 'cloud' && !options.endpoint && !options.cloudProvider) {
    actions.push({
      kind: 'provision-cloud',
      title: 'Set up AutoMem at a hosting provider',
      detail: 'No provider is chosen yet.',
      paths: [],
    });
  } else if (options.target === 'cloud' && !options.endpoint && options.cloudProvider !== 'other') {
    // InstaPods + Railway produce the endpoint + token during apply (after this plan
    // is approved), so they're unknown here; the plan discloses what runs and the
    // cost, and the verify step kicks in once apply has the real endpoint. The
    // 'other' provider pastes credentials up front, so it skips this and flows
    // straight to verify + write-env like an existing endpoint.
    const railway = options.cloudProvider === 'railway';
    actions.push({
      kind: 'provision-cloud',
      title: railway ? 'Deploy AutoMem on Railway' : 'Set up AutoMem on InstaPods',
      detail: railway
        ? 'Sign in via the railway CLI, deploy the AutoMem template straight from the terminal (usage-based, ~$1–5/mo), and capture the endpoint + API token — falling back to a browser deploy if the CLI deploy can’t complete.'
        : 'Open the InstaPods setup page (it deploys AutoMem and emails your API URL + key, Grow plan ~$15/mo), then paste them — or paste credentials you already have.',
      paths: [],
    });
  }

  if (endpoint) {
    actions.push({
      kind: 'verify-endpoint',
      title: 'Verify AutoMem endpoint',
      detail: `Check ${normalizeAutoMemEndpoint(endpoint)}/health and a recall${options.apiKey ? ' with your API key' : ''}.`,
      paths: [],
      command: `curl ${options.apiKey ? `-H "Authorization: Bearer ${REDACTED}" ` : ''}${normalizeAutoMemEndpoint(endpoint)}/recall?limit=1`,
      secret: Boolean(options.apiKey),
    });
  }

  if (needsRest) {
    actions.push({
      kind: 'write-env',
      title: 'Write AutoMem environment',
      detail: `Persist AUTOMEM_API_URL=${endpoint ?? '<prompted>'}${
        options.apiKey ? ` and AUTOMEM_API_KEY=${displayKey(options.apiKey)}` : ''
      } in .env for local MCP runs.`,
      paths: [path.join(environment.cwd, '.env')],
      secret: Boolean(options.apiKey),
    });
  }

  const plannedRefusal = (mcpUrl?: string) =>
    claudePluginRefusal(environment.homeDir, mcpUrl, NO_CLAUDE);
  if (!options.noAgentInstall) {
    for (const client of options.clients) {
      const connection = connections?.remote.get(client);
      // Claude Code plugin mode installs through `claude plugin …` (or the
      // /plugin slash commands when the binary is absent). Either way the
      // installer itself writes only the settings.json allow rules that
      // pre-approve the plugin's memory tools. Settings mode keeps the full
      // scriptable path.
      if (client === 'claude-code' && options.claudeCodeMode === 'plugin') {
        const pluginPaths = [path.join(environment.homeDir, '.claude', 'settings.json')];
        const refusal = plannedRefusal(connection?.mcpUrl);
        if (refusal) {
          const title = 'Claude Code stays as it is';
          const unchecked = uncheckedServersNote(environment.homeDir) !== undefined;
          actions.push({
            kind: 'manual-step',
            title: unchecked ? title : `${title}: AutoMem would load twice`,
            detail: `${refusal.message} ${refusal.hint ?? ''}`.trimEnd(),
            client,
            paths: [],
          });
          continue;
        }
        if (environment.prerequisites.claude) {
          // `claude` is on PATH — install + configure the plugin directly via the
          // supported `claude plugin …` CLI instead of a copy-paste hand-off.
          actions.push({
            kind: 'install-agent',
            title: 'Install the Claude Code plugin (recommended)',
            detail: connection
              ? 'Add the marketplace, install the automem-remote plugin via `claude plugin install` (hooks and skill come bundled), save the address of the MCP bridge and any token in Claude Code, pre-approve its memory tools, and turn the local AutoMem plugin off.'
              : 'Add the marketplace, install the plugin via `claude plugin install` (the MCP server, hooks, and skill come bundled), save the endpoint and any API key in Claude Code, and pre-approve its memory tools.',
            client,
            paths: pluginPaths,
            showDetail: true,
          });
        } else {
          // No `claude` binary — fall back to the guided copy-paste slash commands.
          // Pre-approval only runs where Claude Code already has a ~/.claude:
          // a machine without Claude Code gets no Claude Code files.
          const preApprove = shouldPreApproveClaudeCodePlugin(environment);
          const { homeDir } = environment;
          const goFirst = claudeBridgeRemovalCommands(homeDir);
          const detail = preApprove
            ? 'Run these inside Claude Code — the plugin bundles the MCP server and hooks. The installer will update settings.json and pre-approve its memory tools.'
            : 'Run these inside Claude Code — the plugin bundles the MCP server and hooks.';
          actions.push({
            kind: 'manual-step',
            title: 'Install the Claude Code plugin (recommended)',
            detail: goFirst.length > 0 ? `${detail} ${bridgeGoesFirst(homeDir)}` : detail,
            client,
            paths: preApprove ? pluginPaths : [],
            commands: [
              ...goFirst,
              ...(connection
                ? remoteClaudePluginSteps(connection).slice(0, 2)
                : CLAUDE_CODE_PLUGIN_COMMANDS),
            ],
          });
        }
        continue;
      }
      if (client === 'cursor' && params.cursorBlocked) {
        actions.push({
          kind: 'manual-step',
          title: 'Cursor stays as it is: AutoMem would load twice',
          detail: `${params.cursorBlocked.reason} Then run:`,
          client,
          paths: [],
          commands: params.cursorBlocked.commands,
        });
        continue;
      }
      if (client === 'cursor' && options.cursorMode === 'plugin') {
        actions.push(...cursorPluginActions(environment, params.cursorFileInstall, connection));
        continue;
      }
      actions.push({
        kind: 'install-agent',
        title: `Install ${clientLabel(client)} integration`,
        detail:
          client === 'hermes'
            ? `Run the Hermes AutoMem installer in ${options.hermesMode} mode with reviewed paths and backups.`
            : client === 'claude-code'
              ? 'Write the settings-level Claude Code hooks + permissions (plugin is the recommended alternative).'
              : `Run the ${clientLabel(client)} AutoMem installer with reviewed paths and backups.`,
        client,
        paths: agentPaths(client, environment, options, connection),
      });
      if (client === 'cursor' && params.cursorLocalPlugin) {
        actions.push(cursorLocalPluginAction(params.cursorLocalPlugin));
      }
      if (client === 'grok' && !connection) {
        // `grok` is the Grok Build CLI. Grok Bot (desktop and mobile) is set up in its own
        // apps or through Cursor, which no CLI here can drive, so it is a guided step. The
        // step names no route and no screen of the app. The guide holds those, because it
        // can be corrected without a release.
        actions.push({
          kind: 'manual-step',
          title: 'Grok Bot (optional)',
          detail: GROK_BOT_STEP,
          client,
          paths: [],
        });
      }
    }
  }

  const candidates = pending ? bridgeCandidates(options) : [];
  const showConnections = pending || Boolean(connections?.remote.size);
  for (const client of options.clients) {
    const action = actions.find((item) => item.client === client);
    if (!action || (client === 'cursor' && params.cursorBlocked)) continue;
    const connection = connections?.remote.get(client);
    // Only `claude` itself takes a server or a plugin away.
    const byHand = client === 'claude-code' && !environment.prerequisites.claude;
    if (
      client === 'claude-code' &&
      options.claudeCodeMode === 'plugin' &&
      plannedRefusal(connection?.mcpUrl)
    ) {
      continue; // This run changes nothing there.
    }
    const current = readCurrentConnection(client, environment);
    const undecided = candidates.includes(client);
    const old =
      current.bridge && !connection
        ? 'the current MCP bridge connection'
        : current.local && connection
          ? 'the current local connection'
          : undefined;
    const replaced =
      old && (byHand ? `${old} goes only with steps that you do by hand` : `replaces ${old}`);
    if (!showConnections && !replaced) continue;
    action.connection = [
      undecided ? 'chosen after the deployment is checked' : describeConnection(connection),
      ...(replaced ? [replaced] : []),
    ].join('; ');
  }

  // Known now only if this run leaves Claude Code alone.
  const claudeCopy =
    !pending &&
    !options.noAgentInstall &&
    options.clients.includes('cursor') &&
    !options.clients.includes('claude-code') &&
    !params.cursorBlocked
      ? claudeCopyStep({
          homeDir: environment.homeDir,
          cursorMode: options.cursorMode,
          connection: connections?.remote.get('cursor'),
        })
      : undefined;
  const marketplaceCopy =
    !pending &&
    !options.noAgentInstall &&
    options.clients.includes('cursor') &&
    !params.cursorBlocked
      ? marketplaceCopyStep({
          homeDir: environment.homeDir,
          cursorMode: options.cursorMode,
          connection: connections?.remote.get('cursor'),
        })
      : [];

  return {
    target: options.target,
    needsRest,
    mcpUrl: [...(connections?.remote.values() ?? [])][0]?.mcpUrl,
    endpoint,
    apiKeyProvided: Boolean(options.apiKey),
    localDir,
    localPorts: options.localDocker?.mode === 'new' ? options.localDocker.ports : undefined,
    requiresReview: actions.some(
      (action) => action.paths.length > 0 || action.kind === 'prepare-local'
    ),
    dryRun: options.dryRun,
    noAgentInstall: Boolean(options.noAgentInstall),
    notes: [
      ...(connections?.notes ?? []),
      ...(claudeCopy ? [claudeCopy.hint] : []),
      ...marketplaceCopy,
    ],
    actions,
  };
}

function detectCursorFileInstallPlan(
  options: ResolvedInstallOptions,
  environment: InstallEnvironment,
  connections?: ClientConnections,
  quiet = false
): CursorFileInstallPlan | undefined {
  if (!cursorPluginSelected(options)) return undefined;
  const found = detectCursorFileInstall({
    homeDir: environment.homeDir,
    projectDir: environment.cwd,
    mcpUrl: connections?.remote.get('cursor')?.mcpUrl,
  });
  for (const filePath of quiet ? [] : found.unreadable) {
    // Plugin mode never writes this file, so an unparseable one is not fatal here.
    writeStatus(
      `Couldn't check ${tildify(filePath)} for an older AutoMem entry: it is not valid JSON.`,
      'warn'
    );
  }
  return found.paths.length > 0 || found.projectRegistrations.length > 0
    ? {
        paths: found.paths,
        remove: false,
        projectRegistrations: found.projectRegistrations,
        own: found.own,
        bridge: found.bridge,
        changed: found.changed,
      }
    : undefined;
}

function cursorLocalPluginAction(plugin: CursorLocalPluginPlan): InstallAction {
  return plugin.remove
    ? {
        kind: 'install-agent',
        title: 'Remove the Cursor plugin',
        detail: 'Remove the AutoMem Cursor plugin so AutoMem is registered once.',
        client: 'cursor',
        paths: [plugin.path],
      }
    : {
        kind: 'manual-step',
        title: 'AutoMem Cursor plugin found: AutoMem would load twice',
        detail: `Not removed automatically. Disable AutoMem in Cursor → Customize, or delete ${tildify(plugin.path)}.`,
        client: 'cursor',
        paths: [],
      };
}

function detectCursorLocalPluginPlan(
  options: ResolvedInstallOptions,
  environment: InstallEnvironment
): CursorLocalPluginPlan | undefined {
  if (options.noAgentInstall || !options.clients.includes('cursor')) return undefined;
  if (options.cursorMode !== 'files') return undefined;
  const pluginDir = cursorLocalPluginDir(environment.homeDir);
  return readCursorPluginName(pluginDir) === CURSOR_PLUGIN_NAME
    ? {
        path: pluginDir,
        remove: false,
        bridge: readCursorPluginConnection(environment.homeDir) === 'bridge',
      }
    : undefined;
}

/**
 * What this run does about AutoMem servers that Cursor has already. `answered` holds what
 * the user said about removing them. Without it nobody was asked.
 */
function planCursorDoubling(
  options: ResolvedInstallOptions,
  environment: InstallEnvironment,
  connections: ClientConnections | undefined,
  run: { answered?: { files: boolean; plugin: boolean }; quiet?: boolean; installCommand?: string }
): CursorDoubling {
  const { answered } = run;
  const files = detectCursorFileInstallPlan(options, environment, connections, run.quiet);
  const plugin = detectCursorLocalPluginPlan(options, environment);
  return decideCursorDoubling({
    files: files && { ...files, remove: answered?.files ?? false },
    plugin: plugin && { ...plugin, remove: answered?.plugin ?? false },
    toBridge: connections
      ? connections.remote.has('cursor')
      : asksForRemote(options) && bridgeCandidates(options).includes('cursor'),
    asked: answered !== undefined,
    installCommand:
      run.installCommand ??
      equivalentInstallCommand({
        ...options,
        // A command that sets up a server has to do that for every tool.
        clients: connections ? ['cursor'] : options.clients,
        apiKeyProvided: Boolean(options.apiKey),
      }),
    uninstallCommand: CURSOR_UNINSTALL_COMMAND,
  });
}

function cursorPluginActions(
  environment: InstallEnvironment,
  fileInstall: CursorFileInstallPlan | undefined,
  connection?: RemoteConnection
): InstallAction[] {
  const actions: InstallAction[] = [
    {
      kind: 'install-agent',
      title: 'Install the Cursor plugin (recommended)',
      detail: connection
        ? "Install the AutoMem plugin, connected to the MCP bridge, in Cursor's local plugins folder."
        : "Install the AutoMem plugin and save its connection in a private file inside Cursor's local plugins folder.",
      client: 'cursor',
      paths: [
        cursorLocalPluginDir(environment.homeDir),
        ...(connection ? [] : [cursorPluginConnectionPath(environment.homeDir)]),
      ],
    },
  ];
  if (fileInstall && fileInstall.paths.length > 0) {
    if (fileInstall.remove) {
      const { keep = [] } = fileInstall;
      actions.push({
        kind: 'install-agent',
        title: 'Remove the older file-based Cursor install',
        detail:
          'Remove the AutoMem entry from ~/.cursor/mcp.json (shared by every Cursor project) and this project’s rule and hook, so AutoMem is registered once.' +
          (keep.length > 0 ? ` Left in place: ${nameCursorFiles(keep)}.` : ''),
        client: 'cursor',
        paths: [...fileInstall.paths],
        ...(keep.length > 0 ? { showDetail: true as const } : {}),
      });
    } else {
      actions.push({
        kind: 'manual-step',
        title: 'File-based Cursor install found: AutoMem would load twice',
        detail:
          'Not removed automatically. Run the uninstall (it removes the file install and the plugin), then re-run this install:',
        client: 'cursor',
        paths: [],
        commands: [
          CURSOR_UNINSTALL_COMMAND,
          `${AUTOMEM_NPX_COMMAND} install --clients cursor --cursor-mode plugin`,
        ],
      });
    }
  }
  const projectRegistrations = fileInstall?.projectRegistrations ?? [];
  if (projectRegistrations.length > 0) {
    actions.push({
      kind: 'manual-step',
      title: 'Project MCP registration found: AutoMem would load twice',
      detail: `Remove the AutoMem server from ${projectRegistrations.join(', ')} by hand. The installer never writes project MCP files, and uninstall does not remove them.`,
      client: 'cursor',
      paths: [],
    });
  }
  return actions;
}

export function shouldUseNonInteractivePreview(params: {
  interactive: boolean;
  yes: boolean;
  dryRun: boolean;
}): boolean {
  return !params.interactive && !params.yes && !params.dryRun;
}

function argsSpecifyClients(args: string[]): boolean {
  return args.includes('--clients') || args.includes('--client');
}

function argsSpecifyHermesMode(args: string[]): boolean {
  return args.includes('--hermes-mode') || Boolean(process.env.AUTOMEM_HERMES_MODE);
}

function cursorPluginSelected(
  options: Pick<ResolvedInstallOptions, 'noAgentInstall' | 'clients' | 'cursorMode'>
): boolean {
  return (
    !options.noAgentInstall && options.clients.includes('cursor') && options.cursorMode === 'plugin'
  );
}

export function validateInstallPrerequisites(
  options: ResolvedInstallOptions,
  environment: InstallEnvironment
): string[] {
  const missing: string[] = [];

  // npm is only needed for the agent installs (their configs launch the server via
  // `npx`). An endpoint-only run (no agents selected) just verifies + writes .env,
  // so it must not be blocked on npm.
  const installingAgents = !options.noAgentInstall && options.clients.length > 0;
  if (installingAgents && !environment.prerequisites.npm) {
    missing.push('npm');
  }
  if (options.target === 'local') {
    if (!environment.prerequisites.docker) {
      missing.push('docker');
    }
    if (!environment.prerequisites.git && options.localDocker?.mode !== 'reuse') {
      missing.push('git');
    }
  }

  return missing;
}

const BRIDGE_FLAG_HINT = 'To connect AI tools to the bridge itself, pass its URL with --mcp-url.';

export async function verifyAutoMemEndpoint(
  options: VerifyEndpointOptions
): Promise<VerifyEndpointResult> {
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  if (!fetchFn) {
    return { ok: false, message: 'fetch is not available in this Node runtime.' };
  }

  // Each request is bounded on its own. Sharing one timer across /health then
  // /recall would let a slow health body steal the recall budget (Codex: 7s
  // health + 4s recall against a 10s per-request cap).
  const timeoutMs = options.timeoutMs ?? 10_000;
  const limits = { timeoutMs, deadlineAt: options.deadlineAt };

  // An /mcp URL is the MCP bridge; no probe is needed to say so. The message
  // leaves the URL out because bridge URLs can carry ?api_key=.
  if (hasMcpSidecarPath(options.endpoint)) {
    return {
      ok: false,
      reason: 'mcp-bridge',
      message: `This URL ends in /mcp, which is the MCP bridge, not the AutoMem API: ${MCP_SIDECAR_FIX}. ${BRIDGE_FLAG_HINT}`,
    };
  }

  const invalidUrl = describeInvalidApiUrl(options.endpoint);
  if (invalidUrl) return { ok: false, reason: 'invalid-url', message: invalidUrl };
  const invalidKey = options.apiKey ? describeInvalidApiKey(options.apiKey) : undefined;
  if (invalidKey) return { ok: false, reason: 'invalid-api-key', message: invalidKey };
  const endpoint = toBaseUrl(options.endpoint);

  const unreachable = (error: unknown): VerifyEndpointResult => {
    const err = error as Error;
    const reason = err.name === 'AbortError' ? `timed out after ${timeoutMs / 1000}s` : err.message;
    return { ok: false, message: `Could not reach AutoMem endpoint ${endpoint}: ${reason}` };
  };

  // Classified without the API key, which is sent only once the host has proved
  // to be the REST API.
  const service = await classifyAutoMemEndpoint(endpoint, { fetchFn, ...limits });
  switch (service.kind) {
    case 'rest-api':
      break;
    case 'unreachable':
      return unreachable(service.error);
    case 'invalid-url':
      return { ok: false, reason: 'invalid-url', message: service.message };
    case 'mcp-bridge':
      return {
        ok: false,
        reason: 'mcp-bridge',
        message: `This URL is the MCP bridge, not the AutoMem API: ${MCP_SIDECAR_FIX}. ${BRIDGE_FLAG_HINT}`,
      };
    case 'rest-api-no-token':
      return {
        ok: false,
        reason: 'token-not-configured',
        message:
          'The AutoMem server has no API token configured, so it refuses every request. Set AUTOMEM_API_TOKEN on the server, restart it, and use the same value as the API key here.',
      };
    case 'unknown':
      switch (service.reason) {
        case 'invalid-json':
          return {
            ok: false,
            message: `Health check returned HTTP ${service.httpStatus} but the body was not JSON — is ${endpoint} really an AutoMem endpoint?`,
          };
        case 'http-error':
          return { ok: false, message: `Health check failed with HTTP ${service.httpStatus}.` };
        case 'redirected':
          return {
            ok: false,
            message: `This URL redirects to ${service.redirectOrigin}. Use that address as the AutoMem API URL.`,
          };
        case 'no-status':
          return {
            ok: false,
            message: `Health check returned HTTP ${service.httpStatus} without an AutoMem status field — is ${endpoint} really an AutoMem endpoint?`,
          };
        default:
          return {
            ok: false,
            message: `Health check returned HTTP ${service.httpStatus} with a status field but no AutoMem database details — is ${endpoint} really an AutoMem endpoint?`,
          };
      }
  }

  const { status, falkordb, qdrant } = service.health;
  if (options.requireHealthy && status !== 'healthy') {
    const stores = [
      typeof falkordb === 'string' ? `FalkorDB ${falkordb}` : '',
      typeof qdrant === 'string' ? `Qdrant ${qdrant}` : '',
    ].filter(Boolean);
    return {
      ok: false,
      healthIssue: classifyHealthIssue(service.health),
      message: stores.length
        ? `AutoMem is ${status} (${stores.join(', ')}).`
        : `AutoMem is ${status}, not healthy yet.`,
    };
  }

  if (!options.apiKey && !options.verifyRecall) return { ok: true };
  try {
    const { recall, isAutoMem } = await runTimedProbe(limits, async ({ signal, raceAbort }) => {
      const answer = await fetchFn(`${endpoint}/recall?limit=1`, {
        signal,
        ...(options.apiKey
          ? { headers: { Authorization: bearerAuthorization(options.apiKey) } }
          : {}),
      });
      let body: unknown;
      try {
        if (answer.ok) body = await raceAbort(answer.json?.() ?? Promise.resolve(undefined));
      } catch (error) {
        if ((error as Error).name === 'AbortError') throw error;
      }
      const { results } = (body ?? {}) as { results?: unknown };
      return { recall: answer, isAutoMem: Array.isArray(results) };
    });
    // fetch follows redirects, so a 200 can be the sign-in page of a gateway that
    // lets only /health through. The page itself is never shown.
    const signInHint = options.apiKey
      ? ''
      : ' Something in front of the server may want a sign-in, or a key.';
    const answeredBy = recall.url ? new URL(recall.url).origin : undefined;
    if (answeredBy && answeredBy !== new URL(endpoint).origin) {
      return {
        ok: false,
        message: `Recall redirects to ${answeredBy}. If AutoMem is there, use that address as the AutoMem API URL.${signInHint}`,
      };
    }
    if (isAutoMem) return { ok: true };
    if (recall.ok) {
      return {
        ok: false,
        message: `Recall returned HTTP ${recall.status} but did not answer like AutoMem: there is no list of results.${signInHint}`,
      };
    }
    const refused = recall.status === 401 || recall.status === 403;
    if (refused && !options.apiKey) {
      return {
        ok: false,
        reason: 'api-key-required',
        message: `This AutoMem server needs an API key: recall without one was refused (${recall.status}). ${API_KEY_LOCATION}`,
      };
    }
    return {
      ok: false,
      ...(refused ? { reason: 'api-key-rejected' as const } : {}),
      message: `${options.apiKey ? 'Authenticated recall' : 'Recall'} probe failed with HTTP ${recall.status}.`,
    };
  } catch (error) {
    return unreachable(error);
  }
}

const CLOUD_MACHINE_STATE =
  'Your cloud deployment exists — no AutoMem files were written on this machine yet.';

const NO_TOOL_CHANGED = 'No AI tool was changed.';

const LOCAL_NOTHING_WRITTEN = 'No project .env or agent files were changed.';

const SETUP_PROBLEM_HEADLINE: Record<EndpointSetupProblem, string> = {
  'api-key-required': 'Your AutoMem server needs an API key.',
  'token-not-configured': 'Your AutoMem server has no API token configured.',
  'mcp-bridge': 'That URL is the MCP bridge, not the AutoMem API.',
  'invalid-url': 'That AutoMem API URL cannot be used.',
  'invalid-api-key': 'That AutoMem API key cannot be used.',
};

/** The final error for a server that answers but cannot be used as configured. */
export function endpointSetupError(params: {
  reason: EndpointSetupProblem;
  message: string;
  machineState: string;
  retryCommand: string;
}): InstallError {
  // The command would only repeat the wrong URL.
  const next =
    params.reason === 'mcp-bridge' || params.reason === 'invalid-url'
      ? 'Re-run the installer with the AutoMem API base URL.'
      : `Then re-run:\n  ${params.retryCommand}`;
  return new InstallError(
    SETUP_PROBLEM_HEADLINE[params.reason],
    `${params.machineState}\n${params.message}\n${next}`
  );
}

/** The final error for a cloud deploy that never passed the check while we waited. */
export function cloudNotReadyError(params: {
  endpoint: string;
  /** Connects to this deployment. Repeating the first command would make another one. */
  retryCommand: string;
  message: string;
}): InstallError {
  const { endpoint, retryCommand, message } = params;
  return new InstallError(
    `AutoMem deployed, but ${endpoint} isn't ready yet.`,
    `A multi-service deploy can take a few minutes. Check the provider's logs (e.g. \`railway logs\`), then finish with:\n  ${retryCommand}\n` +
      `Technical detail: ${message}`
  );
}

/**
 * Refuse a URL or key that can never work, before the plan or a re-run command
 * prints it. A URL is refused for what it could leak, so the text never repeats it.
 */
function assertUsableConnection(options: { endpoint?: string; apiKey?: string }): void {
  const invalidUrl = options.endpoint ? describeInvalidApiUrl(options.endpoint) : undefined;
  const invalidKey = options.apiKey ? describeInvalidApiKey(options.apiKey) : undefined;
  if (!invalidUrl && !invalidKey) return;
  throw new InstallError(
    invalidUrl ? 'That AutoMem API URL cannot be used.' : 'That AutoMem API key cannot be used.',
    `Nothing was installed — your machine wasn't changed.\n${invalidUrl ?? invalidKey}\nFix it where it is set (${invalidUrl ? '--endpoint, AUTOMEM_API_URL' : '--api-key, AUTOMEM_API_KEY'} or the project .env) and re-run the installer.`
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function waitForAutoMemEndpoint(options: WaitEndpointOptions): Promise<
  | { ok: true }
  | {
      ok: false;
      message: string;
      aborted?: true;
      reason?: EndpointSetupProblem;
      healthIssue?: HealthIssue;
    }
> {
  const attempts = options.attempts ?? 30;
  const intervalMs = options.intervalMs ?? 1000;
  const stableChecks = Math.max(1, options.stableChecks ?? 1);
  const deadlineAt = options.deadlineMs === undefined ? undefined : Date.now() + options.deadlineMs;
  const defaultProbeTimeoutMs = options.timeoutMs ?? 10_000;
  let last: VerifyEndpointResult = {
    ok: false,
    message: 'AutoMem endpoint was not checked.',
  };
  let streak = 0;
  let attempted = 0;
  let receivedHealthIssue = false;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    let remainingMs = deadlineAt === undefined ? undefined : deadlineAt - Date.now();
    if (remainingMs !== undefined && remainingMs <= 0) {
      break;
    }
    if (options.abortCheck) {
      const abortReason = options.abortCheck();
      if (abortReason) {
        return { ok: false, message: abortReason, aborted: true };
      }
      // The check can be slow (it may run docker); it must not push an attempt
      // past the deadline.
      remainingMs = deadlineAt === undefined ? undefined : deadlineAt - Date.now();
      if (remainingMs !== undefined && remainingMs <= 0) {
        break;
      }
    }
    attempted = attempt;
    options.onAttempt?.(attempt, attempts);
    last = await verifyAutoMemEndpoint({
      endpoint: options.endpoint,
      apiKey: options.apiKey,
      fetchFn: options.fetchFn,
      timeoutMs:
        remainingMs === undefined
          ? options.timeoutMs
          : Math.max(1, Math.min(defaultProbeTimeoutMs, remainingMs)),
      deadlineAt,
      requireHealthy: options.requireHealthy,
      verifyRecall: options.verifyRecall,
    });
    // Require `stableChecks` CONSECUTIVE successes so a fresh deploy that flickers
    // during early boot (health up, auth'd recall flapping) isn't declared ready on a
    // lucky single hit. Any failure resets the streak.
    streak = last.ok ? streak + 1 : 0;
    if (!last.ok && last.healthIssue) receivedHealthIssue = true;
    if (last.ok && streak >= stableChecks) {
      return last;
    }
    if (!last.ok && last.reason && last.reason !== 'api-key-rejected') {
      return { ok: false, message: last.message, reason: last.reason };
    }
    if (attempt < attempts) {
      const sleepFor =
        deadlineAt === undefined
          ? intervalMs
          : Math.min(intervalMs, Math.max(0, deadlineAt - Date.now()));
      if (sleepFor <= 0) {
        break;
      }
      await sleep(sleepFor);
    }
  }

  // Reaching here means we ran out of attempts. `last` may be a failure, or a success
  // that never strung together `stableChecks` in a row (kept flickering).
  const detail = last.ok
    ? `did not stay healthy for ${stableChecks} consecutive checks`
    : last.message;
  // A final connection failure cannot confirm an earlier diagnosis.
  let healthIssue = last.ok ? undefined : last.healthIssue;
  if (!healthIssue && receivedHealthIssue && localConnectionFailure(detail)) {
    healthIssue = 'answered-earlier';
  }
  return {
    ok: false,
    healthIssue,
    message: `AutoMem endpoint did not become healthy after ${attempted || attempts} attempts: ${detail}`,
  };
}

/**
 * How long a fresh local server gets to answer /health. A first boot downloads the
 * embedding model before Flask listens: about 210 MB for a new server, 1.2 GB with
 * VECTOR_SIZE=1024. On a slow connection that outlasts a minute.
 */
export const LOCAL_SERVER_WAIT_MS = 300_000;
const LOCAL_WAIT_INTERVAL_MS = 2_000;
const LOCAL_MILESTONE_MS = 30_000;

/**
 * Wait for a just-started local server, reporting elapsed time and any boot phase
 * recognised in the API container's log. With a Compose `project`, the container
 * is probed (at most once per `probeIntervalMs`) so a crash ends the wait within
 * seconds instead of after the full deadline. `reason` is set when the server
 * answers but cannot be used as it is, which also ends the wait.
 */
export async function waitForLocalServer(params: {
  endpoint: string;
  apiKey?: string;
  /** Compose project of the stack; without it, no probing at all. */
  project?: string;
  requireHealthy: boolean;
  deadlineMs?: number;
  fetchFn?: VerifyEndpointOptions['fetchFn'];
  probe?: (project: string) => ApiContainerProbe | undefined;
  probeIntervalMs?: number;
  onProgress: (text: string) => void;
  onMilestone?: (text: string) => void;
}): Promise<
  | { ok: true; waitedMs: number }
  | {
      ok: false;
      message: string;
      aborted?: true;
      reason?: EndpointSetupProblem;
      healthIssue?: HealthIssue;
      waitedMs: number;
      phase?: string;
    }
> {
  const deadlineMs = params.deadlineMs ?? LOCAL_SERVER_WAIT_MS;
  const probe = params.probe ?? probeApiContainer;
  const probeIntervalMs = params.probeIntervalMs ?? 5_000;
  const start = Date.now();
  let lastProbeAt = -Infinity;
  let baselineRestarts: number | undefined;
  let phase: string | undefined;
  let announcedPhase: string | undefined;
  let nextMilestone = LOCAL_MILESTONE_MS;

  const abortCheck = (): string | undefined => {
    const project = params.project;
    if (!project || Date.now() - lastProbeAt < probeIntervalMs) return undefined;
    let probed: ApiContainerProbe | undefined;
    try {
      probed = probe(project);
    } catch {
      probed = undefined;
    }
    // Count the interval from the end of the probe, so a slow docker CLI is not
    // probed back to back.
    lastProbeAt = Date.now();
    // Unknown keeps the last known phase; docker can be briefly unresponsive.
    if (!probed) return undefined;
    baselineRestarts ??= probed.restartCount;
    phase = describeBootPhase(probed.logTail);
    return apiContainerFailure(probed, baselineRestarts);
  };

  const onAttempt = () => {
    const elapsedMs = Date.now() - start;
    const elapsed = formatElapsed(elapsedMs);
    params.onProgress(`${phase ?? 'Waiting for AutoMem to come online…'} · ${elapsed}`);
    // The 30 s marks get their own line, which carries the phase; a newly seen
    // phase off a mark gets a line shaped like the progress text. One line per
    // attempt: a phase first seen on a mark is announced by the timed line.
    const newPhase = phase !== undefined && phase !== announcedPhase;
    announcedPhase = phase ?? announcedPhase;
    if (elapsedMs >= nextMilestone) {
      nextMilestone = (Math.floor(elapsedMs / LOCAL_MILESTONE_MS) + 1) * LOCAL_MILESTONE_MS;
      params.onMilestone?.(`Still waiting for AutoMem · ${elapsed}${phase ? ` · ${phase}` : ''}`);
    } else if (newPhase) {
      params.onMilestone?.(`${phase} · ${elapsed}`);
    }
  };

  const ready = await waitForAutoMemEndpoint({
    endpoint: params.endpoint,
    apiKey: params.apiKey,
    fetchFn: params.fetchFn,
    requireHealthy: params.requireHealthy,
    intervalMs: LOCAL_WAIT_INTERVAL_MS,
    timeoutMs: LOCAL_WAIT_INTERVAL_MS,
    deadlineMs,
    // One more than the deadline allows, so the deadline is what ends the wait.
    attempts: Math.ceil(deadlineMs / LOCAL_WAIT_INTERVAL_MS) + 1,
    abortCheck,
    onAttempt,
  });
  const waitedMs = Date.now() - start;
  if (ready.ok) return { ok: true, waitedMs };
  if (ready.aborted) return { ok: false, message: ready.message, aborted: true, waitedMs };
  if (ready.reason) return { ok: false, message: ready.message, reason: ready.reason, waitedMs };
  return { ...ready, waitedMs, ...(phase ? { phase } : {}) };
}

/**
 * Fit a spinner line to one terminal row: a line that wraps cannot be redrawn in
 * place, so each redraw would leave a stale copy behind. A trailing " · <elapsed>"
 * is kept when there is room, because the ticking time is the sign of life.
 */
export function fitToColumns(text: string, columns: number | undefined): string {
  // Some pseudo-terminals report 0 columns; any unusable width counts as 80.
  const usable = typeof columns === 'number' && Number.isFinite(columns) && columns > 0;
  const width = Math.max(1, (usable ? columns : 80) - 4);
  if (text.length <= width) return text;
  const tailAt = text.lastIndexOf(' · ');
  const tail = tailAt > 0 ? text.slice(tailAt) : '';
  // Keep the tail only when some of the text in front of it still fits.
  if (tail && tail.length + 8 <= width) {
    return `${text.slice(0, width - tail.length - 1)}…${tail}`;
  }
  return `${text.slice(0, width - 1)}…`;
}

function mergeEnvFile(
  filePath: string,
  updates: Record<string, string>,
  dryRun: boolean,
  removeKeys: readonly string[] = []
): void {
  const existing = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  const merged = mergeEnvContent(existing, updates);
  // .env files written by the installer carry secrets — the project .env can hold
  // AUTOMEM_API_KEY and the local server .env holds AUTOMEM_API_TOKEN/ADMIN_API_TOKEN
  // — so restrict them to 0o600, matching the uninstall path's perms.
  writeFileWithBackup(filePath, removeEnvContentKeys(merged, removeKeys), {
    dryRun,
    quiet: true,
    secret: true,
  });
}

/**
 * Write the project `.env` for a resolved endpoint/key pair.
 *
 * Split out of the install flow so the credential rule below is reachable from a
 * test with a real file — the defect it fixes is only visible in what the file
 * still contains afterwards, not in any in-memory value.
 *
 * Returns the key names it removed (and the endpoint they belonged to) so the
 * caller can say so out loud; silently deleting a user's credential is worse than
 * the bug.
 */
export function writeProjectEnv(params: {
  envPath: string;
  endpoint: string;
  apiKey?: string;
  dryRun?: boolean;
}): { removedKeys: string[]; previousEndpoint?: string } {
  const { envPath, endpoint, apiKey } = params;
  const existingEnv = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
  const envUpdates: Record<string, string> = {
    AUTOMEM_API_URL: endpoint,
    // Canonical name is AUTOMEM_API_KEY (the service/docs are standardizing on
    // _KEY); the server still reads the AUTOMEM_API_TOKEN alias.
    ...(apiKey ? { AUTOMEM_API_KEY: apiKey } : {}),
  };
  // Keep deprecated aliases in sync only if the file already uses them, so they
  // can't diverge from the canonical names (and we don't add them on fresh files).
  if (/^AUTOMEM_ENDPOINT=/m.test(existingEnv)) envUpdates.AUTOMEM_ENDPOINT = endpoint;
  if (apiKey && /^AUTOMEM_API_TOKEN=/m.test(existingEnv)) envUpdates.AUTOMEM_API_TOKEN = apiKey;

  // A key persisted in .env belongs to the endpoint it was written for, and the stdio
  // server loads this file at startup. Rewriting AUTOMEM_API_URL while leaving the old
  // credential in place would send that bearer token to the new host on every request,
  // so it is removed under both supported names.
  //
  // Derived from the file rather than from a parse-time flag: this is reached whenever
  // no key resolved for this run — an unset shell environment gets here without ever
  // taking the --endpoint/--api-key mismatch branch. Removal needs a persisted endpoint
  // to compare against; a .env holding a key and no URL is not evidence of a mismatch,
  // so it is left alone.
  const previousEndpoint =
    readEnvFileValue(envPath, 'AUTOMEM_API_URL') ?? readEnvFileValue(envPath, 'AUTOMEM_ENDPOINT');
  const persistedKeyNames = apiKey
    ? []
    : AUTOMEM_API_KEY_NAMES.filter((name) => readEnvFileValue(envPath, name));
  const removedKeys =
    persistedKeyNames.length > 0 && previousEndpoint && !sameEndpoint(previousEndpoint, endpoint)
      ? [...persistedKeyNames]
      : [];

  mergeEnvFile(envPath, envUpdates, params.dryRun ?? false, removedKeys);
  return { removedKeys, previousEndpoint };
}

/** For a run in which no tool needs the AutoMem API: what an earlier setup left in .env. */
export function unusedEnvNote(envPath: string): string | undefined {
  const has = (names: readonly string[]) => names.some((name) => readEnvFileValue(envPath, name));
  const parts = [
    ...(has(AUTOMEM_ENDPOINT_NAMES) ? ['API URL'] : []),
    ...(has(AUTOMEM_API_KEY_NAMES) ? ['API key'] : []),
  ];
  return parts.length > 0
    ? `${tildify(envPath)} still holds the AutoMem ${parts.join(' and ')} of an earlier setup. The tools of this run do not need it.`
    : undefined;
}

function randomToken(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(24)))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

// Read a single KEY's effective value from an existing .env, so a re-run can reuse
// previously-written secrets instead of regenerating them — and so the credential
// pairing compares against the endpoint that is actually in effect.
//
// Delegates to dotenv, which is literally the parser that loads this file at server
// startup. A hand-rolled reader kept disagreeing with it in ways that matter here:
// it took the *first* assignment where dotenv takes the last, and it unwrapped only
// double quotes, so `KEY='value'` or a trailing `# comment` compared as a different
// endpoint and removed a still-valid key. Matching the real parser retires that whole
// class rather than the two spellings that were reported.
function readEnvFileValue(filePath: string, key: string): string | undefined {
  if (!fs.existsSync(filePath)) return undefined;
  const value = parseDotenv(fs.readFileSync(filePath, 'utf8'))[key];
  return value ? value : undefined;
}

/** Docker missing → offer to install it (always shown first, never silent). */
export async function ensureDockerInstalled(
  environment: InstallEnvironment,
  interactive: boolean,
  yes: boolean,
  installDocker: boolean,
  deps: { commandExists?: (command: string) => boolean; run?: DockerInstallRunner } = {}
): Promise<void> {
  if (environment.prerequisites.docker) return;
  const plan = planDockerInstall(environment.platform, deps.commandExists ?? defaultCommandExists);
  const manual = new InstallError(
    "AutoMem's local option needs Docker on this machine.",
    plan && !installDocker
      ? `Re-run with --install-docker to let the installer run: ${describeDockerInstall(plan)}\nOr install Docker Desktop yourself: ${DOCKER_DOWNLOAD_URL}`
      : `Install Docker Desktop: ${DOCKER_DOWNLOAD_URL}`
  );
  if (!plan) throw manual;
  const consent =
    installDocker ||
    (interactive &&
      !yes &&
      (await cancelable(
        promptConfirm({
          message: `Docker isn't installed — AutoMem runs inside it. Install it for you now? (${plan.label})`,
          initialValue: true,
        })
      )));
  if (!consent) throw manual;
  writeStatus(`Installing Docker: ${describeDockerInstall(plan)}`);
  if (!(deps.run ?? runDockerInstall)(plan.command, plan.args)) {
    throw new InstallError(
      'Docker did not finish installing.',
      `Install Docker Desktop yourself (${DOCKER_DOWNLOAD_URL}), then re-run the installer.`
    );
  }
  environment.prerequisites.docker = true;
}

export async function ensureDockerRunning(
  environment: InstallEnvironment,
  interactive: boolean,
  yes: boolean,
  installDocker = false,
  deps: {
    commandExists?: (command: string) => boolean;
    run?: DockerInstallRunner;
    status?: () => DockerStatus;
    launch?: (platform: NodeJS.Platform) => boolean;
    wait?: typeof waitForDocker;
  } = {}
): Promise<void> {
  const freshlyInstalled = !environment.prerequisites.docker;
  await ensureDockerInstalled(environment, interactive, yes, installDocker, deps);
  const status = deps.status ?? dockerStatus;
  // A running daemon this user cannot reach (Linux, right after the install script)
  // is not a stopped one: launching or waiting would only end in a misleading timeout.
  const accessError = () =>
    new InstallError(
      'Docker is installed, but your user cannot use it yet.',
      dockerPermissionHint(environment.platform)
    );
  const first = status();
  if (first === 'running') return;
  if (first === 'permission-denied') throw accessError();
  const start =
    yes ||
    freshlyInstalled ||
    (interactive &&
      (await cancelable(
        promptConfirm({
          message: 'Docker is installed but not running. Would you like me to start Docker?',
          initialValue: true,
        })
      )));
  if (!start) {
    throw new InstallError('Docker is not running.', 'Start Docker, then re-run the installer.');
  }
  if (!(deps.launch ?? launchDocker)(environment.platform)) {
    throw new InstallError(
      'Could not start Docker automatically.',
      'Start Docker Desktop or the Docker service, then re-run the installer.'
    );
  }
  const spin = startSpinner(
    freshlyInstalled
      ? 'Starting Docker for the first time — accept any prompts it shows (up to 3 minutes)…'
      : 'Starting Docker — this can take a minute…'
  );
  // Cast, not an annotation: `settled` assigns this from a closure, which TypeScript's
  // control-flow narrowing cannot see, so an annotation would pin it to 'unavailable'.
  let latest = 'unavailable' as DockerStatus;
  const settled = () => {
    latest = status();
    return latest !== 'unavailable';
  };
  const ready = await (deps.wait ?? waitForDocker)({
    ...(freshlyInstalled ? { attempts: 90, deadlineMs: 180_000 } : {}),
    running: settled,
  });
  if (!ready) {
    spin.error('Docker did not become ready');
    throw new InstallError(
      'Docker did not start in time.',
      'Check Docker Desktop or the Docker service, then re-run the installer.'
    );
  }
  if (latest === 'permission-denied') {
    spin.error('Docker is running, but your user cannot use it yet');
    throw accessError();
  }
  spin.stop('Docker is running');
}

/** Resolve all local choices before presenting the apply plan. */
async function resolveLocalDockerOptions(
  options: ResolvedInstallOptions,
  environment: InstallEnvironment,
  interactive: boolean,
  recovery?: { initial: LocalPorts; unavailablePort: number }
): Promise<ResolvedInstallOptions> {
  if (options.target !== 'local') return options;
  if (!options.dryRun)
    await ensureDockerRunning(
      environment,
      interactive,
      options.yes,
      Boolean(options.installDocker)
    );
  let initial: LocalPorts;
  try {
    initial =
      recovery?.initial ?? readLocalPorts(options.localDir ?? defaultLocalDir(environment.homeDir));
  } catch (err) {
    throw new InstallError(
      'Could not read local Docker ports.',
      err instanceof Error ? err.message : String(err)
    );
  }
  if (options.dryRun) {
    const preview =
      options.endpointFromFlag &&
      options.endpoint &&
      sameEndpoint(options.endpoint, DEFAULT_AUTOMEM_API_URL)
        ? { ...options, endpointFromFlag: false }
        : options;
    return pinLocalInstallOptions({ ...preview, localDocker: { mode: 'new', ports: initial } });
  }
  const existing = await discoverPreferredLocalServer(initial.AUTOMEM_API_HOST_PORT);
  if (existing) {
    writeStatus(`Found AutoMem already running at ${existing.endpoint}.`);
    let apiKey = options.apiKeyFromFlag ? options.apiKey : (existing.apiKey ?? options.apiKey);
    let verified = await verifyAutoMemEndpoint({
      endpoint: existing.endpoint,
      apiKey,
      verifyRecall: true,
    });
    if (
      !verified.ok &&
      interactive &&
      !options.yes &&
      (verified.reason === 'api-key-required' || verified.reason === 'api-key-rejected')
    ) {
      promptCaption('The running server requires a working API key.');
      apiKey =
        (
          await cancelable(
            promptPassword({
              message: 'API key for the running AutoMem server',
              validate: validateApiKeyAnswer,
            })
          )
        ).trim() || undefined;
      verified = await verifyAutoMemEndpoint({
        endpoint: existing.endpoint,
        apiKey,
        verifyRecall: true,
      });
    }
    if (!verified.ok) {
      if (verified.reason === 'invalid-api-key' && existing.apiKey && !options.apiKeyFromFlag) {
        // The key was read from the running container, so AUTOMEM_API_KEY is not what to fix.
        const envFile = existing.localDir ? ` (usually ${tildify(existing.localDir)}/.env)` : '';
        throw new InstallError(
          'Could not verify the running AutoMem server.',
          `${describeInvalidApiKey(existing.apiKey, 'The API token of the running server')}\n` +
            `Change AUTOMEM_API_TOKEN in the server's settings${envFile} and recreate its API container, then re-run; the existing server was not changed.`
        );
      }
      throw new InstallError(
        'Could not verify the running AutoMem server.',
        `${verified.message}\nCheck the server and API key, then re-run; the existing server was not changed.`
      );
    }
    const version = inspectLocalVersion(existing);
    writeStatus(
      `Running checkout: ${version.label}${version.status === 'current' ? ' (up to date)' : version.status === 'different' ? ' (tracked branch has changed)' : ' (version check unavailable)'}.`
    );
    if (version.reason) writeStatus(version.reason, 'warn');
    const update =
      version.canUpdate && interactive && !options.yes
        ? await cancelable(
            promptConfirm({
              message: 'An update is available for this AutoMem checkout. Update its API now?',
              initialValue: false,
            })
          )
        : false;
    return {
      ...options,
      endpoint: existing.endpoint,
      apiKey,
      localDir: existing.localDir ?? options.localDir,
      localDocker: {
        mode: 'reuse',
        endpoint: existing.endpoint,
        project: existing.project,
        localDir: existing.localDir,
        configFile: existing.configFile,
        sourceMounted: existing.sourceMounted,
        apiToken: existing.apiKey,
        adminToken: existing.adminToken,
        update,
        version: version.label,
      },
    };
  }

  try {
    const ports = await chooseLocalPorts({
      initial,
      interactive: interactive && !options.yes,
      // Other selected ports may now belong to services Compose started before
      // the failure. Keep them; a later conflict can be handled on its own.
      available: recovery
        ? async (port) =>
            port !== recovery.unavailablePort &&
            (Object.values(recovery.initial).includes(port) || (await isPortAvailable(port)))
        : undefined,
      notice: (message) => writeStatus(message, 'warn'),
      askPort: async (key, suggested) =>
        cancelable(
          promptText({
            message: `Host port for ${LOCAL_PORTS[key].label}`,
            defaultValue: String(suggested),
          })
        ),
    });
    return pinLocalInstallOptions({ ...options, localDocker: { mode: 'new', ports } });
  } catch (err) {
    if (err instanceof InstallError) throw err;
    throw new InstallError(
      'Could not choose local Docker ports.',
      err instanceof Error ? err.message : String(err)
    );
  }
}

function defaultRunCommand(
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; logFile?: string } = {}
): void {
  // With logFile set, the child's output is contained there instead of flooding
  // the wizard (docker compose builds print hundreds of lines). Failures still
  // throw; the caller decides how much of the log to surface.
  if (options.logFile) {
    const fd = fs.openSync(options.logFile, 'a');
    try {
      const result = spawnSync(command, args, {
        cwd: options.cwd,
        env: options.env ?? process.env,
        stdio: ['ignore', fd, fd],
      });
      if (result.error) throw result.error;
      if (result.status !== 0) {
        throw new Error(`${command} exited with code ${result.status ?? 'unknown'}`);
      }
    } finally {
      fs.closeSync(fd);
    }
    return;
  }
  execFileSync(command, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    stdio: 'inherit',
  });
}

export function updateExistingLocalServer(params: {
  server: Extract<LocalDockerPlan, { mode: 'reuse' }>;
  /** Environment that Compose runs with (default process.env). */
  env?: NodeJS.ProcessEnv;
  runCommand?: CommandRunner;
  capture?: CapturedCommand;
}): void {
  const server = params.server;
  const version = inspectLocalVersion(server, params.capture);
  if (version.status === 'current') return;
  if (!version.canUpdate || !server.localDir || !server.project || !server.configFile) {
    throw new InstallError(
      'The running AutoMem checkout cannot be updated safely.',
      version.reason ?? 'Update the existing server manually, then re-run.'
    );
  }
  const runCommand = params.runCommand ?? defaultRunCommand;
  try {
    runCommand('git', ['-C', server.localDir, 'pull', '--ff-only']);
    // Override only values tied to the running API. The databases are deliberately
    // left alone; neither Compose project nor its named volumes are replaced.
    const env: NodeJS.ProcessEnv = {
      ...withoutBlankEmbeddingSettings(params.env ?? process.env),
      AUTOMEM_API_HOST_PORT: new URL(server.endpoint).port,
    };
    if (server.apiToken) env.AUTOMEM_API_TOKEN = server.apiToken;
    else delete env.AUTOMEM_API_TOKEN;
    if (server.adminToken) env.ADMIN_API_TOKEN = server.adminToken;
    else delete env.ADMIN_API_TOKEN;
    runCommand(
      'docker',
      [
        'compose',
        '-p',
        server.project,
        '-f',
        server.configFile,
        'up',
        '-d',
        '--no-deps',
        '--build',
        'flask-api',
      ],
      { cwd: server.localDir, env }
    );
  } catch {
    throw new InstallError(
      'Could not update the running AutoMem server.',
      'Check the git and Docker output above. The database containers and volumes were left in place.'
    );
  }
}

export async function prepareLocalServer(params: {
  localDir: string;
  apiKey?: string;
  ports?: LocalPorts;
  dryRun: boolean;
  checkoutPrepared?: boolean;
  /** Environment that Compose runs with (default process.env). */
  env?: NodeJS.ProcessEnv;
  runCommand?: CommandRunner;
  capture?: CapturedCommand;
}): Promise<{ endpoint: string; apiKey: string }> {
  const runCommand = params.runCommand ?? defaultRunCommand;
  const env = params.env ?? process.env;
  const envFile = path.join(params.localDir, '.env');
  // Re-running a local install must not rotate the server tokens: a fresh token
  // would invalidate every agent .env already pointing at this server. Reuse the
  // existing localDir/.env tokens when present; generate only when absent, or when
  // an explicit --api-key overrides the stored AutoMem token.
  const apiKey = params.apiKey || readEnvFileValue(envFile, 'AUTOMEM_API_TOKEN') || randomToken();
  const adminToken = readEnvFileValue(envFile, 'ADMIN_API_TOKEN') || randomToken();
  const ports = params.ports ?? readLocalPorts(params.localDir, env);
  const endpoint = `http://127.0.0.1:${ports.AUTOMEM_API_HOST_PORT}`;

  if (params.dryRun) {
    return { endpoint, apiKey };
  }

  if (!params.checkoutPrepared) {
    fs.mkdirSync(path.dirname(params.localDir), { recursive: true });
    try {
      if (fs.existsSync(path.join(params.localDir, '.git'))) {
        runCommand('git', ['-C', params.localDir, 'pull', '--ff-only']);
      } else {
        runCommand('git', ['clone', AUTOMEM_REPO, params.localDir]);
      }
    } catch {
      throw new InstallError(
        `Couldn't fetch the AutoMem server into ${tildify(params.localDir)}.`,
        'Check your network and that git can reach github.com, then re-run. (Git output is above.)'
      );
    }
  }

  const settings = {
    AUTOMEM_API_TOKEN: apiKey,
    ADMIN_API_TOKEN: adminToken,
    ...portEnv(ports),
    ...newServerEmbeddingEnv(params.localDir, env, params.capture),
  };
  mergeEnvFile(envFile, settings, false);
  const composeLog = path.join(params.localDir, 'install.log');
  const logStart = fs.existsSync(composeLog) ? fs.statSync(composeLog).size : 0;
  try {
    runCommand('docker', ['compose', '--env-file', '.env', 'up', '-d', '--build'], {
      cwd: params.localDir,
      env: { ...withoutBlankEmbeddingSettings(env), ...settings },
      logFile: composeLog,
    });
  } catch {
    // Only inspect this attempt, not stale errors from an earlier install.
    // Bound reads and output even when Docker has written a large build log.
    let currentLog = '';
    try {
      const fd = fs.openSync(composeLog, 'r');
      try {
        const size = fs.fstatSync(fd).size;
        const start = Math.max(logStart, size - 64 * 1024);
        const buffer = Buffer.alloc(Math.max(0, size - start));
        currentLog = buffer
          .subarray(0, fs.readSync(fd, buffer, 0, buffer.length, start))
          .toString('utf8');
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      /* no log — docker may have failed to launch at all */
    }
    const port = dockerConflictPort(currentLog, ports);
    let tail = currentLog.trimEnd().split('\n').slice(-15).join('\n');
    for (const secret of [apiKey, adminToken]) {
      if (secret) tail = tail.split(secret).join(REDACTED);
    }
    const hint =
      `Is Docker Desktop running? Open it, then re-run this installer.\n` +
      `Also common: a port already in use — check the selected FalkorDB, Qdrant, and API ports ` +
      `(run \`docker ps\` to find the conflict).\n` +
      `Full build log: ${tildify(composeLog)}${tail ? `\nLast lines:\n${tail}` : ''}`;
    if (port !== undefined) throw new LocalDockerPortConflict(port, hint);
    throw new InstallError("Local AutoMem server didn't start (docker compose).", hint);
  }

  return { endpoint, apiKey };
}

// The user picked a labeled option; the review should echo that label back, not
// the internal enum value ("existing" / "cloud" / "local").
function targetLabel(target: InstallTarget): string {
  switch (target) {
    case 'cloud':
      return 'hosted cloud';
    case 'local':
      return 'local docker';
    case 'existing':
      return 'existing endpoint';
  }
}

// The per-tool question, phrased for what will actually be installed.
function clientOffer(
  client: AgentClient,
  options: Pick<ParsedInstallOptions, 'claudeCodeMode' | 'cursorMode'>
): string {
  if (client === 'cursor' && options.cursorMode === 'plugin')
    return 'Want me to install the Cursor plugin?';
  if (client === 'claude-code' && options.claudeCodeMode === 'plugin')
    return 'Want me to install the Claude Code plugin?';
  return `Want me to connect AutoMem to ${clientLabel(client)}?`;
}

function clientLabel(client: AgentClient): string {
  return CLIENT_LABELS[client];
}

// One actionable line per agent that failed to apply, so a partial install ends
// with a clear "here's how to finish it by hand" rather than a dead end.
export function manualFixHint(
  client: AgentClient,
  modes: {
    cursorMode?: CursorMode;
    claudeCodeMode?: ClaudeCodeMode;
    hermesMode?: HermesInstallMode;
    endpoint?: string;
  } = {}
): string {
  // Without its mode, the command would set the tool up in the default one.
  const rerun = (flag?: string, mode?: string) =>
    `${clientLabel(client)}: re-run  ${AUTOMEM_NPX_COMMAND} install --clients ${client}${mode ? ` ${flag} ${mode}` : ''}`;
  switch (client) {
    case 'openclaw':
      // Installs the plugin, saves the connection for it and shows what OpenClaw says.
      // With the address, because the command can be run in another folder than this one,
      // whose .env holds it. The key is not repeated.
      return (
        'OpenClaw: run this with AUTOMEM_API_KEY set to the API key of your AutoMem server, if it has one:  ' +
        `${AUTOMEM_NPX_COMMAND} openclaw --mode plugin --scope shared` +
        (modes.endpoint ? ` --endpoint ${shellQuote(modes.endpoint)}` : '')
      );
    case 'hermes':
      return rerun('--hermes-mode', modes.hermesMode);
    case 'cursor':
      return rerun('--cursor-mode', modes.cursorMode);
    case 'claude-code':
      return rerun('--claude-code-mode', modes.claudeCodeMode);
    case 'codex':
    case 'grok':
      return rerun();
  }
}

/** `Tool: re-run …` with the reason in front of what to do. */
function withCause(fix: string, cause: string | undefined): string {
  return cause ? fix.replace(/: (re-)?run /, (run) => `: ${cause} Then${run.slice(1)}`) : fix;
}

function actionTag(action: InstallAction): string {
  switch (action.kind) {
    case 'prepare-local':
      return 'local';
    case 'provision-cloud':
      return 'cloud';
    case 'verify-endpoint':
      return 'verify';
    case 'write-env':
      return 'write';
    case 'install-agent':
      return 'agent';
    case 'manual-step':
      return 'guide';
  }
}

type RenderTheme = ReturnType<typeof makeTheme>;

// Distinct hue per stage kind so the plan scans at a glance.
function tagStyle(theme: RenderTheme, kind: InstallActionKind): (text: string) => string {
  switch (kind) {
    case 'prepare-local':
      return theme.style.magenta;
    case 'provision-cloud':
      return theme.style.magenta;
    case 'verify-endpoint':
      return theme.style.blue;
    case 'write-env':
      return theme.style.gold;
    case 'install-agent':
      return theme.style.green;
    case 'manual-step':
      return theme.style.yellow;
  }
}

// A small per-agent glyph (unicode terminals only; ascii falls back to a bullet).
function clientGlyph(client: AgentClient, theme: RenderTheme): string {
  if (!theme.unicode) return '-';
  const glyphs: Record<AgentClient, string> = {
    codex: '⌘',
    'claude-code': '✦',
    cursor: '❯',
    openclaw: '◆',
    hermes: '☿',
    grok: '⚡',
  };
  return glyphs[client] ?? '•';
}

// One concise line per stage. The title already names the action, so detail is
// only the single most useful fact (or nothing for an agent install). Secrets are
// never rendered as values — "+ API key" stands in for a provided key.
function renderActionDetail(
  action: InstallAction,
  plan: InstallPlan,
  theme: RenderTheme,
  stream: NodeJS.WriteStream
): string[] {
  const lines = ownDetail(action, plan, theme);
  if (action.connection) lines.push(`connection: ${action.connection}`);
  return lines.flatMap((line) => wrapRows('     ', line, stream, theme.style.dim));
}

function ownDetail(action: InstallAction, plan: InstallPlan, theme: RenderTheme): string[] {
  const endpoint = (plan.endpoint ?? '<prompted>').replace(/\/$/, '');
  switch (action.kind) {
    case 'verify-endpoint':
      return [
        `${theme.link(`${endpoint}/health`)}  + recall${plan.apiKeyProvided ? ' with key' : ''}`,
      ];
    case 'write-env':
      return [
        `AUTOMEM_API_URL=${plan.endpoint ?? '<prompted>'}${plan.apiKeyProvided ? '  + API key' : ''}`,
        'saved in the folder you ran this from:',
      ];
    case 'prepare-local':
      return action.title === 'Prepare local AutoMem server'
        ? [
            `docker compose in ${tildify(plan.localDir)}`,
            ...(plan.localPorts
              ? [
                  Object.entries(plan.localPorts)
                    .map(
                      ([key, port]) =>
                        `${LOCAL_PORTS[key as keyof typeof LOCAL_PORTS].label}: ${port}`
                    )
                    .join(' · '),
                ]
              : []),
          ]
        : [action.detail];
    case 'provision-cloud':
      return [action.detail];
    case 'manual-step':
      return [action.detail];
    case 'install-agent':
      // Path-writing agent installs are self-explanatory (title + path lines).
      // An action with no paths, or one flagged showDetail (the Claude Code
      // plugin install: its settings.json path alone doesn't say what
      // `claude plugin install` does), carries its explanation in `detail`.
      return (action.paths.length === 0 || action.showDetail) && action.detail
        ? [action.detail]
        : [];
  }
}

export function renderInstallPlan(
  plan: InstallPlan,
  stream: NodeJS.WriteStream = process.stdout
): string {
  const theme = makeTheme(stream);
  const out: string[] = [sectionTitle('Install review', theme)];

  // At-a-glance summary chip.
  // Unique clients: one tool can carry several stages (an install plus a guide).
  const agentCount = new Set(plan.actions.map((action) => action.client).filter(Boolean)).size;
  const chip = `${plan.actions.length} stage${plan.actions.length === 1 ? '' : 's'} · ${targetLabel(plan.target)} · ${
    agentCount ? `${agentCount} AI tool${agentCount === 1 ? '' : 's'}` : 'no AI tools'
  }${plan.dryRun ? ' · dry run' : ''}`;
  out.push(`  ${theme.style.dim(chip)}`, '');

  const rows: TableRow[] = [{ label: 'setup', value: targetLabel(plan.target), status: 'ok' }];
  if (plan.mcpUrl) rows.push({ label: 'mcp bridge', value: plan.mcpUrl, status: 'ok' });
  const apiRows: TableRow[] = [
    {
      label: 'endpoint',
      // A cloud plan's endpoint arrives during setup — expected, not a warning.
      value:
        plan.endpoint ??
        theme.style.dim(plan.target === 'cloud' ? 'provisioned during setup' : 'not set yet'),
      status: plan.endpoint || plan.target === 'cloud' ? (plan.endpoint ? 'ok' : 'muted') : 'warn',
    },
    {
      label: 'api key',
      value: plan.apiKeyProvided ? REDACTED : theme.style.dim('not set'),
      status: 'muted',
    },
  ];
  if (plan.needsRest) rows.push(...apiRows);
  if (plan.target === 'local') {
    rows.push({ label: 'server', value: theme.style.dim(tildify(plan.localDir)), status: 'muted' });
  }
  if (agentCount === 0 && !plan.noAgentInstall) {
    // A zero-agent plan is legal but almost never what a first-time user meant —
    // say it in the review instead of quietly omitting the clause. A deliberate
    // --no-agent-install run skips the warning (it asked for exactly this).
    rows.push({
      label: 'ai tools',
      value: 'none selected — nothing will be connected',
      status: 'warn',
    });
  }
  out.push(keyValueRows(rows, theme), '', sectionTitle('Stages', theme));

  let writesFiles = false;
  for (const action of plan.actions) {
    const title =
      action.kind === 'install-agent' && action.client
        ? `${clientGlyph(action.client, theme)} ${action.title}`
        : action.title;
    out.push(
      `  ${tagStyle(theme, action.kind)(`[${actionTag(action)}]`)} ${theme.style.bold(title)}`
    );
    out.push(...renderActionDetail(action, plan, theme, stream));
    for (const cmd of action.commands ?? []) {
      const displayed = cmd.replace(/(https?:\/\/\S+)/g, (url) => {
        const trimmed = url.replace(/[.,;:!?)]+$/, '');
        const trailing = url.slice(trimmed.length);
        return trimmed.length > 0 ? `${theme.link(trimmed)}${trailing}` : url;
      });
      out.push(`     ${theme.style.gold('$')} ${displayed}`);
    }
    // One dim path line per file — no per-file backup line (mentioned once below).
    for (const filePath of action.paths) {
      writesFiles = true;
      out.push(`     ${theme.style.dim(tildify(filePath))}`);
    }
  }

  if (plan.notes.length > 0) {
    out.push('', sectionTitle('Please note', theme));
    out.push(...plan.notes.flatMap((note) => wrapRows('  ', note, stream, theme.style.yellow)));
  }

  if (writesFiles) {
    // The path list above is identical in both modes, so this note carries the
    // difference. A dry run must not advertise backups of "changed" files — it
    // changes nothing — and should say how to actually apply the plan.
    // Stay flag-agnostic here: the renderer cannot see TTY state, and the flag
    // that actually applies the plan depends on it (a non-TTY run also needs
    // --yes, or shouldUseNonInteractivePreview sends it straight back to a
    // preview). The caller's closing status line owns that instruction.
    out.push(
      '',
      plan.dryRun
        ? `  ${theme.style.yellow(
            `dry run ${theme.symbol.arrow} nothing is written; the paths above are what a real run would change`
          )}`
        : `  ${theme.style.dim(`backups ${theme.symbol.arrow} each changed file keeps a .bak copy`)}`
    );
  }

  return out.join('\n');
}

async function askApiUrl(): Promise<string> {
  promptCaption("Your AutoMem server's web address — you got this when you set it up.");
  const entered = await cancelable(
    promptText({ message: 'AutoMem API URL', validate: validateEndpointAnswer })
  );
  return entered.trim();
}

async function askApiKey(): Promise<string | undefined> {
  promptCaption(API_KEY_PROMPT_CAPTION);
  // Masked: the key must never echo in cleartext as the user types.
  const entered = await cancelable(
    promptPassword({ message: API_KEY_PROMPT, validate: validateApiKeyAnswer })
  );
  return entered.trim() || undefined;
}

async function askBridgeUrl(): Promise<string> {
  promptCaption('With a bridge, your AI tools sign in to AutoMem and store no API key.');
  return cancelable(
    promptText({
      message: 'MCP bridge URL (leave blank for a local connection)',
      validate: (value) => {
        try {
          return !value.trim() || Boolean(normalizeMcpUrl(value));
        } catch (error) {
          return (error as Error).message;
        }
      },
    })
  );
}

/** The bridge that the AutoMem API names. A preview does not contact the server. */
async function findBridgeHint(
  options: Pick<ResolvedInstallOptions, 'dryRun' | 'endpoint'>
): Promise<string | undefined> {
  if (options.dryRun || !options.endpoint) return undefined;
  const answer = await classifyAutoMemEndpoint(options.endpoint);
  return answer.kind === 'rest-api' ? readBridgeHint(answer.health) : undefined;
}

async function resolveInteractiveOptions(
  parsed: ParsedInstallOptions,
  environment: InstallEnvironment,
  clientsExplicit: boolean,
  hermesModeExplicit: boolean
): Promise<ResolvedInstallOptions> {
  let target = parsed.target;
  if (!target) {
    target = await cancelable(
      promptSelect<InstallTarget>({
        message: 'Where should AutoMem keep your memories?',
        options: [
          {
            value: 'local',
            label: 'On this computer (recommended)',
            // Docker-aware: tell the user NOW what happens, instead of letting
            // them discover a missing prerequisite mid-wizard.
            hint: environment.prerequisites.docker
              ? 'private and free — no account needed, nothing leaves your computer'
              : "private and free — Docker isn't installed, so I'll offer to install it",
          },
          {
            value: 'cloud',
            label: 'In the cloud (optional)',
            hint: 'always on, reachable from anywhere — needs a hosting account, ~$1–15/mo',
          },
          {
            value: 'existing',
            label: 'On a server I already have',
            hint: 'paste an AutoMem URL + key',
          },
        ],
        initialValue: 'local',
      })
    );
  }

  // Before more questions, or Docker. A local install does not use an inherited URL
  // or the key that belongs to it, so only an explicit key counts there.
  // Nor does a remote connection, which may need neither: that is checked later.
  if (target !== 'local') {
    if (!asksForRemote(parsed)) assertUsableConnection(parsed);
  } else if (parsed.apiKeyFromFlag) {
    assertUsableConnection({ apiKey: parsed.apiKey });
  }

  const toolsKnown = clientsExplicit && (hermesModeExplicit || !parsed.clients.includes('hermes'));
  assertRemoteRequest(
    { ...parsed, target, clients: toolsKnown ? parsed.clients : undefined },
    true
  );

  let endpoint = parsed.endpoint;
  let localDir = parsed.localDir ?? defaultLocalDir(environment.homeDir);

  let cloudProvider = parsed.cloudProvider;
  if (target === 'cloud' && !cloudProvider) {
    cloudProvider = await cancelable(
      promptSelect<CloudProviderId>({
        message: 'How do you want to set up your hosted AutoMem?',
        options: [
          {
            value: 'instapods',
            label: 'InstaPods',
            hint: 'they run it for you and email your URL + key — ~$15/mo',
          },
          {
            value: 'railway',
            label: 'Railway (guided)',
            hint: 'we open Railway, walk you through sign-in, and grab your keys — ~$1–5/mo',
          },
          {
            value: 'other',
            label: 'Other — I already have a URL + key',
            hint: 'already deployed somewhere; just paste your endpoint + token',
          },
        ],
        initialValue: 'instapods',
      })
    );
  }

  if (target === 'local' && !parsed.dryRun) {
    if (
      parsed.endpointFromFlag &&
      parsed.endpoint &&
      !sameEndpoint(parsed.endpoint, DEFAULT_AUTOMEM_API_URL)
    ) {
      throw new InstallError(
        '--endpoint is not supported with --target local.',
        'Choose an API port during local setup, or use --target existing for another endpoint.'
      );
    }
    // Ask as soon as the user picks Local Docker, before the remaining questions.
    await ensureDockerRunning(environment, true, false, Boolean(parsed.installDocker));
  }
  if (target === 'local') {
    promptCaption("Where the server's files live — the default is fine.");
    localDir = (
      await cancelable(
        promptText({
          message: 'Local AutoMem server directory',
          defaultValue: localDir,
        })
      )
    ).trim();
    endpoint = endpoint ?? DEFAULT_AUTOMEM_API_URL;
  }

  // A remote connection may need neither, so with a remote flag these come later.
  let apiKey = parsed.apiKey;
  if (!asksForRemote(parsed) && collectsServerDetails({ target, cloudProvider })) {
    endpoint ||= await askApiUrl();
    apiKey ||= await askApiKey();
  }

  let clients = parsed.clients;
  if (!parsed.noAgentInstall && !clientsExplicit) {
    const detected = new Set(environment.detectedClients.map((client) => client.client));
    const seen = AGENT_CLIENTS.filter((client) => detected.has(client));
    if (seen.length > 0) {
      // One plain question per tool we can see on this machine.
      const chosen: AgentClient[] = [];
      for (const client of seen) {
        const yes = await cancelable(
          promptConfirm({
            message: `I see you're using ${clientLabel(client)}. ${clientOffer(client, parsed)}`,
            initialValue: true,
          })
        );
        if (yes) chosen.push(client);
      }
      const unseen = AGENT_CLIENTS.filter((client) => !detected.has(client));
      const more = await cancelable(
        promptConfirm({ message: 'Connect any other AI tools too?', initialValue: false })
      );
      if (more) {
        chosen.push(
          ...(await cancelable(
            promptMultiselect<AgentClient>({
              message: 'Which ones?',
              options: unseen.map((client) => ({
                value: client,
                label: clientLabel(client),
                hint: 'not found here — pick it anyway if you use it',
              })),
              initialValues: [],
              required: false,
            })
          ))
        );
      }
      clients = chosen;
    } else {
      // Nothing detected, so nothing is pre-checked and Enter submits an empty
      // selection — silently skipping the tool's entire purpose. Loop: an empty
      // submit gets one explicit confirm; No re-opens the list.
      for (;;) {
        const selected = await cancelable(
          promptMultiselect<AgentClient>({
            message: 'Connect AutoMem to which AI tools?',
            options: AGENT_CLIENTS.map((client) => ({
              value: client,
              label: clientLabel(client),
              hint: 'not found here — pick it anyway if you use it',
            })),
            initialValues: [],
            required: false,
          })
        );
        if (selected.length > 0) {
          clients = selected;
          break;
        }
        const skipAgents = await cancelable(
          promptConfirm({
            message:
              'No AI tools selected — AutoMem will be set up but nothing will use it. Continue anyway?',
            initialValue: false,
          })
        );
        if (skipAgents) {
          clients = [];
          break;
        }
      }
    }
  }

  let hermesMode = parsed.hermesMode;
  if (!parsed.noAgentInstall && clients.includes('hermes') && !hermesModeExplicit) {
    hermesMode = await cancelable(
      promptSelect<HermesInstallMode>({
        message: 'How should AutoMem integrate with Hermes?',
        options: [
          {
            value: 'mcp',
            label: 'MCP tools only',
            hint: "recommended — works beside Hermes's built-in memory",
          },
          {
            value: 'provider',
            label: 'Native memory provider',
            hint: asksForRemote(parsed)
              ? "replaces Hermes's built-in memory; uses the AutoMem API, not your MCP bridge"
              : "replaces Hermes's built-in memory",
          },
          {
            value: 'both',
            label: 'Both',
            hint: 'advanced; exposes two AutoMem paths',
          },
        ],
        initialValue: parsed.hermesMode,
      })
    );
  }

  // Claude Code and Cursor default to their plugins; --claude-code-mode / --cursor-mode
  // remain for anyone who wants the file-based install.
  const { claudeCodeMode, cursorMode } = parsed;

  return {
    ...parsed,
    target,
    cloudProvider,
    endpoint,
    apiKey,
    localDir,
    clients,
    hermesMode,
    claudeCodeMode,
    cursorMode,
  };
}

/**
 * Whether the user gives the server's address and key in this run. InstaPods and
 * Railway provide them during apply, unless an explicit --endpoint skips that.
 */
function collectsServerDetails(
  options: Pick<ResolvedInstallOptions, 'target' | 'cloudProvider'>
): boolean {
  return (
    options.target === 'existing' ||
    (options.target === 'cloud' && options.cloudProvider === 'other')
  );
}

/** What a run that asks nothing cannot do without. A preview shows the gap instead. */
function missingServer(
  options: ResolvedInstallOptions
): { message: string; fix: string } | undefined {
  if (options.endpoint) return undefined;
  if (options.target === 'cloud' && !options.cloudProvider) {
    return {
      message: 'A hosting provider is required.',
      fix: 'Add --cloud-provider railway or --cloud-provider instapods. For a server you already have, use --target existing with --endpoint.',
    };
  }
  // A remote connection may need no address. That is checked once it is known.
  if (collectsServerDetails(options) && !asksForRemote(options)) {
    return {
      message: 'An AutoMem API URL is required.',
      fix: 'Pass it with --endpoint, and the key with --api-key or AUTOMEM_API_KEY.',
    };
  }
  return undefined;
}

function assertServerKnown(options: ResolvedInstallOptions): void {
  const missing = missingServer(options);
  if (!missing) return;
  throw new InstallError(
    missing.message,
    `Nothing was installed — your machine wasn't changed.\n${missing.fix}`
  );
}

/** A preview still shows the plan, but the same command would stop when it applies. */
function warnServerMissing(options: ResolvedInstallOptions): void {
  const missing = missingServer(options);
  if (missing) writeStatus(`${missing.message} ${missing.fix}`, 'warn');
}

/** Whether the server has to run before the installer can tell how the tools connect. */
async function connectionsWaitForServer(
  options: ResolvedInstallOptions,
  interactive: boolean
): Promise<boolean> {
  if (bridgeCandidates(options).length === 0) return false;
  const remoteAsked = asksForRemote(options);
  if (options.target === 'local') {
    if (!remoteAsked || !options.mcpUrl) return remoteAsked;
    // A bridge on this computer may be part of the server that this run starts.
    if (!isLoopbackBridge(options.mcpUrl)) return false;
    const { status } = await checkMcpBridge(options.mcpUrl);
    return status === 'unreachable' || status === 'not-a-bridge';
  }
  if (options.endpoint || collectsServerDetails(options)) return false;
  // A new deployment. Only Railway tells the installer the address of its bridge.
  if (remoteAsked) {
    return !options.mcpUrlFromFlag && (interactive || options.cloudProvider === 'railway');
  }
  return interactive;
}

/** Reads the token of a bridge once, however many tools use it. */
function bridgeTokenReader(
  interactive: boolean
): (mcpUrl: string | undefined, restKey?: string) => Promise<string> {
  const tokens = new Map<string | undefined, Promise<string>>();
  return (mcpUrl, restKey) => {
    const known = tokens.get(mcpUrl);
    if (known) return known;
    const token = resolveBridgeToken({
      env: process.env,
      mcpUrl,
      restKey,
      prompts: interactive
        ? {
            confirmReuseRestKey: () =>
              cancelable(
                promptConfirm({
                  message: 'Send your AutoMem API key to the MCP bridge as its token?',
                  initialValue: false,
                })
              ),
            askToken: () => cancelable(promptPassword({ message: 'MCP bridge token' })),
          }
        : undefined,
    }).catch((error: Error) => {
      throw new InstallError(
        'The MCP bridge needs a token.',
        `${NO_TOOL_CHANGED}\n${error.message}`
      );
    });
    tokens.set(mcpUrl, token);
    return token;
  };
}

/**
 * Choose each tool's connection, then ask for what those connections need. When every
 * tool uses the MCP bridge, the address and key of the AutoMem API are dropped, so that
 * nothing later in the run checks, stores or prints them.
 */
async function settleConnections(
  options: ResolvedInstallOptions,
  run: {
    asks: boolean;
    bridgeToken: (mcpUrl: string | undefined, restKey?: string) => Promise<string>;
    /** The bridge of a server that this run deployed. */
    provisioned?: string;
  }
): Promise<{ options: ResolvedInstallOptions; connections: ClientConnections }> {
  const remoteAsked = asksForRemote(options);
  const interactive = run.asks;
  // Without a remote flag the user has already answered both.
  const asksDetails = interactive && remoteAsked && collectsServerDetails(options);
  const choice = await chooseBridge({
    options,
    interactive,
    provisioned: run.provisioned,
    readHint: () => findBridgeHint(options),
    confirm: (mcpUrl) =>
      cancelable(
        promptConfirm({
          message: `Connect through the MCP bridge at ${mcpUrl}?`,
          initialValue: true,
        })
      ),
    askUrl: askBridgeUrl,
  });
  options = { ...options, ...choice.options };
  if (choice.bridge && (interactive || remoteAsked)) writeStatus('Checking the MCP bridge…');
  const connections = await resolveClientConnections({
    options,
    interactive,
    bridge: choice.bridge,
    // Without the API: that run asks for its URL and key if a tool needs them.
    laterCommand: equivalentInstallCommand({
      ...options,
      target: 'existing',
      cloudProvider: undefined,
      endpoint: undefined,
      clients: bridgeCandidates(options),
      transport: undefined,
      mcpUrl: choice.bridge?.url,
      mcpUrlFromFlag: true,
      apiKeyProvided: false,
    }),
    // A preview connects nothing, so it does not need the token either.
    token: async (mcpUrl) =>
      options.dryRun ? 'not read for a preview' : run.bridgeToken(mcpUrl, options.apiKey),
  });
  if (choice.bridge && connections.remote.size > 0) {
    // A command that repeats this run names the bridge, wherever its address came from.
    options = { ...options, mcpUrl: choice.bridge.url, mcpUrlFromFlag: true };
  } else if (interactive && (choice.bridge || remoteAsked)) {
    // The user approves a local plan now. A command that repeats it must not ask again for
    // a bridge that was refused.
    options = {
      ...options,
      transport: 'stdio',
      auth: undefined,
      mcpUrl: undefined,
      mcpUrlFromFlag: undefined,
    };
  }
  // A local server is set up all the same, with the key that was given for it.
  if (!connections.needsRest && options.target !== 'local') {
    // Without its address, a server that exists would look like one to deploy.
    const exists =
      collectsServerDetails(options) || (options.target === 'cloud' && options.endpoint);
    return {
      options: {
        ...options,
        target: exists ? 'existing' : options.target,
        cloudProvider: exists ? undefined : options.cloudProvider,
        endpoint: undefined,
        apiKey: undefined,
      },
      connections,
    };
  }
  const settled = { ...options };
  if (asksDetails) {
    settled.endpoint ||= await askApiUrl();
    settled.apiKey ||= await askApiKey();
  }
  if (!settled.endpoint && remoteAsked && collectsServerDetails(options)) {
    throw new InstallError(
      'An AutoMem API URL is required.',
      [
        NO_TOOL_CHANGED,
        ...connections.notes,
        'A local connection uses the AutoMem API. Pass its URL with --endpoint and set AUTOMEM_API_KEY.',
      ].join('\n')
    );
  }
  return { options: settled, connections };
}

/**
 * Prove the token with one recall before any tool is set up. Returns whether this
 * bridge can do less than the local MCP server. An OAuth connection sends nothing here:
 * the user signs in from the tool itself.
 */
async function verifyBridgeToken(
  connections: ClientConnections,
  retryCommand: string
): Promise<boolean> {
  const connection = [...connections.remote.values()].find((item) => item.auth === 'header');
  if (connection?.auth !== 'header') return false;
  const spin = startSpinner('Checking the MCP bridge with one recall…');
  const result = await verifyBridgeRecall(connection);
  if (!result.ok) {
    spin.error('The MCP bridge cannot be used yet');
    throw new InstallError(
      'The MCP bridge did not answer a test recall.',
      `${NO_TOOL_CHANGED}\n${result.message}\nThen re-run:\n  ${retryCommand}`
    );
  }
  spin.stop('The MCP bridge answers');
  return result.hasGap;
}

/** @returns notes for the end of the install */
async function applyAgentInstall(
  client: AgentClient,
  params: {
    endpoint?: string;
    apiKey?: string;
    dryRun: boolean;
    hermesMode: HermesInstallMode;
    claudeCodeMode: ClaudeCodeMode;
    cursorMode: CursorMode;
    /** Plugin mode: remove a file-mode Cursor install after the plugin lands. */
    removeCursorFiles?: boolean;
    /** Project files that stay all the same. */
    keepCursorFiles?: string[];
    /** Files mode: remove the AutoMem Cursor plugin after the files are written. */
    removeCursorPlugin?: boolean;
    homeDir: string;
    cwd: string;
    codexHome: string;
  }
): Promise<string[]> {
  // quiet: true everywhere — the guided installer shows its own themed checklist,
  // so the per-agent installers must not dump their own ✅/📦 output into the flow.
  switch (client) {
    case 'codex':
      await applyCodexSetup({
        dryRun: params.dryRun,
        quiet: true,
        yes: true,
        targetDir: params.codexHome,
        rulesPath: path.join(params.cwd, 'AGENTS.md'),
        endpoint: params.endpoint,
        apiKey: params.apiKey,
      });
      break;
    case 'claude-code':
      // Plugin mode — the `claude plugin install` (or the printed /plugin
      // commands) and the settings.json tool pre-approval — is handled in the
      // guided apply loop before this function is reached.
      if (params.claudeCodeMode === 'plugin') break;
      // While the installer's connection to a bridge is there, this does not approve deletion.
      await applyClaudeCodeSetup({ dryRun: params.dryRun, quiet: true, yes: true });
      break;
    case 'cursor':
      if (params.cursorMode === 'plugin') {
        // Plugin first: if the copy fails, the existing file install keeps working.
        installCursorPlugin({
          homeDir: params.homeDir,
          dryRun: params.dryRun,
          quiet: true,
          connection: {
            endpoint: params.endpoint ?? DEFAULT_AUTOMEM_API_URL,
            apiKey: params.apiKey,
          },
        });
        if (params.removeCursorFiles) {
          removeCursorFileInstall({
            projectDir: params.cwd,
            keep: params.keepCursorFiles,
            dryRun: params.dryRun,
            quiet: true,
          });
        }
        break;
      }
      await applyCursorSetup({
        endpoint: params.endpoint,
        apiKey: params.apiKey,
        dryRun: params.dryRun,
        quiet: true,
        skipPrompts: true,
      });
      if (params.removeCursorPlugin) {
        removeCursorLocalPlugin({ homeDir: params.homeDir, dryRun: params.dryRun, quiet: true });
      }
      break;
    case 'openclaw':
      return applyOpenClawSetup({
        mode: 'plugin',
        scope: 'shared',
        endpoint: params.endpoint ?? DEFAULT_AUTOMEM_API_URL,
        apiKey: params.apiKey,
        dryRun: params.dryRun,
        quiet: true,
        skipPrompts: true,
        // The guided flow can't show the openclaw CLI's own output (it runs inside
        // the live checklist), so cap the wait — a hung plugin install becomes a
        // soft per-agent failure with a manual command instead of a 2-min freeze.
        timeoutMs: OPENCLAW_INSTALL_TIMEOUT_MS,
      });
    case 'hermes':
      await applyHermesSetup({
        mode: params.hermesMode,
        endpoint: params.endpoint ?? DEFAULT_AUTOMEM_API_URL,
        apiKey: params.apiKey,
        dryRun: params.dryRun,
        quiet: true,
        yes: true,
      });
      break;
    case 'grok':
      await applyGrokSetup({
        endpoint: params.endpoint ?? DEFAULT_AUTOMEM_API_URL,
        apiKey: params.apiKey,
        dryRun: params.dryRun,
        quiet: true,
        yes: true,
      });
      break;
  }
  return [];
}

export async function runInstallCommand(args: string[] = []): Promise<void> {
  // parseInstallArgs (and the splash/header) run before the main pipeline's own
  // try/catch, so a bad flag value would otherwise escape as a raw Node stack
  // trace from the top-level-await dispatch in index.ts. Wrap the whole run so
  // those throws render as a clean themed line too.
  try {
    await runGuidedInstall(args);
  } catch (err) {
    process.stderr.write(formatInstallError(err));
    process.exit(1);
  }
}

async function runGuidedInstall(args: string[] = []): Promise<void> {
  const parsed = parseInstallArgs(args);
  const environment = detectInstallEnvironment();
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const clientsExplicit = Boolean(process.env.AUTOMEM_CLIENTS) || argsSpecifyClients(args);
  const hermesModeExplicit = argsSpecifyHermesMode(args);
  // --yes answers every question, so a terminal makes no difference to what is set up.
  // Only signing in to a hosting provider and paying for it still ask in one.
  const unattended = !interactive || parsed.yes;
  const picksInstalled = unattended && !clientsExplicit && !parsed.noAgentInstall;
  let alsoFound: AgentClient[] = [];
  if (picksInstalled) {
    ({ clients: parsed.clients, alsoFound } = unattendedClients(environment));
  }

  // The splash is Unicode mascot art, so only animate when the terminal can
  // render unicode — otherwise fall through to the plain one-line brand header.
  const animate =
    shouldUseInstallerAnimation({
      stdinIsTTY: Boolean(process.stdin.isTTY),
      stdoutIsTTY: Boolean(process.stdout.isTTY),
      env: process.env,
      args,
    }) && makeTheme(process.stdout).unicode;
  await playInstallerSplash({ enabled: animate, color: !process.env.NO_COLOR });
  // The animated splash only fires on an interactive TTY; everywhere else lead
  // with a one-line branded header so dry-runs and pipes still identify the tool.
  if (animate) {
    // A typed welcome at AutoVault's cadence — the one deliberate "typing" beat.
    await revealHeroLine("Let's set up your agents' memory.");
  } else {
    process.stdout.write(renderBrandHeader(process.stdout, { compact: true }));
  }

  if (alsoFound.length > 0) {
    const names = new Intl.ListFormat('en').format(alsoFound.map(clientLabel));
    writeStatus(
      `Also found: ${names}. To set up tools beyond the default ones, name them in --clients.`
    );
  } else if (picksInstalled && parsed.clients.length === 0) {
    writeStatus('No AI tool was found here. Name yours in --clients to connect it.', 'warn');
  }

  if (shouldUseNonInteractivePreview({ interactive, yes: parsed.yes, dryRun: parsed.dryRun })) {
    let fallback = pinLocalInstallOptions({
      ...parsed,
      target: defaultInstallTarget(parsed),
      dryRun: true,
    });
    assertRemoteRequest(fallback, false);
    let connections: ClientConnections | 'pending' = 'pending';
    if (!(await connectionsWaitForServer(fallback, false))) {
      const bridgeToken = bridgeTokenReader(false);
      const settled = await settleConnections(fallback, { asks: false, bridgeToken });
      fallback = settled.options;
      connections = settled.connections;
    }
    fallback = await resolveLocalDockerOptions(fallback, environment, false);
    assertUsableConnection(fallback);
    const doubling = planCursorDoubling(
      fallback,
      environment,
      connections === 'pending' ? undefined : connections,
      {}
    );
    const plan = buildInstallPlan({
      options: fallback,
      environment,
      cursorFileInstall: doubling.files,
      cursorLocalPlugin: doubling.plugin,
      cursorBlocked: doubling.blocked,
      connections,
    });
    process.stdout.write(`\n${renderInstallPlan(plan)}\n`);
    warnServerMissing(fallback);
    writeStatus('No TTY detected. Re-run with --yes (or AUTOMEM_YES=1) to apply automatically.');
    return;
  }

  let newBackups: ReturnType<typeof watchBackups> | undefined;
  try {
    if (interactive && !parsed.yes) {
      // Docker can be started earlier with its own explicit confirmation; the
      // AutoMem setup itself waits for the reviewed plan.
      const theme = makeTheme(process.stdout);
      process.stdout.write(
        `  ${theme.style.dim('About 2 minutes. Your AutoMem setup is applied after you approve the plan.')}\n`
      );
    }
    let resolved = pinLocalInstallOptions(
      unattended
        ? { ...parsed, target: defaultInstallTarget(parsed) }
        : await resolveInteractiveOptions(parsed, environment, clientsExplicit, hermesModeExplicit)
    );
    if (unattended && !resolved.dryRun) assertServerKnown(resolved);
    if (
      resolved.target === 'local' &&
      resolved.endpointFromFlag &&
      resolved.endpoint &&
      !sameEndpoint(resolved.endpoint, DEFAULT_AUTOMEM_API_URL)
    ) {
      throw new InstallError(
        '--endpoint is not supported with --target local.',
        'Choose an API port during local setup, or use --target existing for another endpoint.'
      );
    }
    assertRemoteRequest(resolved, !unattended);
    const bridgeToken = bridgeTokenReader(!unattended);
    let connections: ClientConnections | undefined;
    const settle = async () => {
      ({ options: resolved, connections } = await settleConnections(resolved, {
        asks: !unattended,
        bridgeToken,
      }));
    };
    const waitForServer = await connectionsWaitForServer(resolved, !unattended);
    // A bridge on this computer that answers only once the server runs belongs to it.
    const bridgeWasDown =
      waitForServer && resolved.target === 'local' && resolved.mcpUrl !== undefined;
    // Without a remote flag the question about a bridge is the last one, so that the
    // others keep the order they always had.
    const settleLast = !waitForServer && !asksForRemote(resolved);
    if (!waitForServer && !settleLast) {
      await settle();
    } else if (waitForServer && resolved.auth === 'header' && unattended) {
      // Before a server is set up for a run that then stops for want of a token. An
      // interactive run asks later: a new server brings its own key.
      if (!resolved.dryRun) await bridgeToken(resolved.mcpUrl, resolved.apiKey);
    }
    assertUsableConnection(resolved);
    // A redundant explicit default endpoint must not prevent a later port choice.
    if (resolved.target === 'local' && resolved.endpointFromFlag && !resolved.dryRun) {
      resolved = { ...resolved, endpointFromFlag: false };
    }
    resolved = await resolveLocalDockerOptions(resolved, environment, !unattended);
    const missingPrerequisites = validateInstallPrerequisites(resolved, environment);
    if (!resolved.dryRun && missingPrerequisites.length > 0) {
      throw new InstallError(
        `Missing prerequisites for the ${resolved.target} install: ${missingPrerequisites.join(', ')}.`,
        'Install the missing tool(s) and re-run.'
      );
    }

    // Plugin mode next to a file-mode install would register AutoMem twice, and so does
    // files mode next to the plugin. Between two local servers only an interactive,
    // applying run may remove the other one, and only after asking. --yes and dry runs
    // list it in the plan with the uninstall command and never remove it silently. With
    // an MCP bridge on either side, planCursorDoubling decides instead.
    const asks = !unattended && !resolved.dryRun;
    const foundFiles = detectCursorFileInstallPlan(resolved, environment, connections);
    const foundPlugin = detectCursorLocalPluginPlan(resolved, environment);
    const answered = asks ? { files: false, plugin: false } : undefined;
    if (answered && foundFiles && foundFiles.paths.length > 0) {
      answered.files = await cancelable(
        promptConfirm({
          message:
            'An older file-based Cursor install of AutoMem was found. Remove it so AutoMem is not registered twice?',
          initialValue: true,
        })
      );
    }
    if (answered && foundPlugin) {
      answered.plugin = await cancelable(
        promptConfirm({
          message:
            'The AutoMem Cursor plugin is installed. Remove it so AutoMem is not registered twice?',
          initialValue: true,
        })
      );
    }
    if (settleLast) await settle();
    // Detected again, because the bridge may be in Cursor already, which only its address
    // tells.
    let doubling = planCursorDoubling(resolved, environment, connections, {
      answered,
      quiet: true,
    });
    const plan = buildInstallPlan({
      options: resolved,
      environment,
      cursorFileInstall: doubling.files,
      cursorLocalPlugin: doubling.plugin,
      cursorBlocked: doubling.blocked,
      connections: connections ?? 'pending',
    });
    // Deliberate, typed reveal: prose types in a word at a time, rules/tables snap
    // in whole. Slower than a dump so the review reads as it builds.
    await revealLines(`\n${renderInstallPlan(plan)}`, {
      typed: true,
      wordDelayMs: 34,
      lineBeatMs: 55,
      structuralBeatMs: 72,
    });

    const { files: cursorFileInstall, plugin: cursorLocalPlugin } = doubling;
    const cursorDoubleRegistration = Boolean(
      !doubling.blocked && cursorFileInstall?.paths.length && !cursorFileInstall.remove
    );
    const cursorProjectRegistrations = doubling.blocked
      ? []
      : (cursorFileInstall?.projectRegistrations ?? []);
    const cursorPluginKept = Boolean(
      !doubling.blocked && cursorLocalPlugin && !cursorLocalPlugin.remove
    );
    if (doubling.blocked) {
      writeStatus('Cursor stays as it is, because AutoMem would load twice. See the plan.', 'warn');
    }
    if (cursorPluginKept) {
      writeStatus(
        `WARNING: the AutoMem Cursor plugin is installed, so files mode makes Cursor load AutoMem twice. ` +
          `It was not removed. Disable AutoMem in Cursor → Customize, or delete ${tildify(cursorLocalPlugin!.path)}.`,
        'warn'
      );
    }
    if (cursorDoubleRegistration) {
      writeStatus(
        `WARNING: a file-based Cursor install of AutoMem is still registered, so Cursor will load AutoMem twice. ` +
          'It was not removed. Run this command, then re-run this install:',
        'warn',
        CURSOR_UNINSTALL_COMMAND
      );
    }
    if (cursorProjectRegistrations.length > 0) {
      writeStatus(
        `WARNING: ${cursorProjectRegistrations.map((p) => tildify(p)).join(', ')} also registers AutoMem, so Cursor will load it twice. ` +
          'Remove that server entry by hand; uninstall does not touch project MCP files.',
        'warn'
      );
    }

    if (resolved.dryRun) {
      if (unattended) warnServerMissing(resolved);
      writeStatus(`Dry run only. No files were changed. ${dryRunApplyHint({ interactive, args })}`);
      return;
    }

    if (!resolved.yes) {
      process.stdout.write('\n');
      // Discard keystrokes buffered while the plan was typing out — a buffered
      // Enter would otherwise answer this confirm the instant it opens and
      // silently discard the whole wizard (default is No).
      await drainBufferedStdin();
      const approved = await cancelable(
        promptConfirm({ message: 'Apply this AutoMem install plan?', initialValue: false })
      );
      if (!approved) {
        // Six prompts of answers shouldn't evaporate on a No — hand them back
        // as the equivalent one-liner so re-running skips the wizard entirely.
        writeStatus('Nothing was installed — no files were changed.');
        const theme = makeTheme(process.stdout);
        process.stdout.write(
          `  ${theme.style.dim('Your answers, ready to re-run:')}\n` +
            `  ${theme.style.gold('$')} ${equivalentInstallCommand({ ...resolved, apiKeyProvided: Boolean(resolved.apiKey) })}\n`
        );
        return;
      }
    }

    // Apply phase: a static line for streaming docker, then a live checklist that ticks
    // each remaining step ✓ as it completes.
    const theme = makeTheme(process.stdout);
    process.stdout.write(`\n${sectionTitle('Applying', theme)}\n`);

    newBackups = watchBackups(keyFiles(resolved, environment));
    const retryCommand = () =>
      equivalentInstallCommand({ ...resolved, apiKeyProvided: Boolean(resolved.apiKey) });
    let bridgeHasGap = connections ? await verifyBridgeToken(connections, retryCommand()) : false;

    let provisionedBridge: string | undefined;
    let deployedOn: CloudProviderId | undefined;
    let endpoint = resolved.endpoint ?? plan.endpoint;
    let apiKey = resolved.apiKey;
    // Reconnects to a server that already exists. The key's value is never printed.
    const retryExisting = (url: string, key: string | undefined) =>
      equivalentInstallCommand({
        ...resolved,
        target: 'existing',
        cloudProvider: undefined,
        endpoint: url,
        mcpUrl: resolved.mcpUrl ?? provisionedBridge,
        apiKeyProvided: Boolean(key),
      });

    // Local docker/git stream their own output (inherited stdio), so they run
    // BEFORE the live checklist — a redraw region can't share the screen with it.
    if (resolved.target === 'local') {
      let localDocker = resolved.localDocker;
      let checkoutPrepared = false;
      let recoveries = 0;
      for (;;) {
        if (localDocker?.mode === 'reuse' && !localDocker.update) {
          process.stdout.write(
            `  ${theme.style.gold(theme.symbol.check)} Using the running AutoMem server\n`
          );
          break;
        }
        if (localDocker?.mode === 'reuse') {
          process.stdout.write(
            `  ${theme.style.dim(theme.symbol.arrow)} Updating the existing AutoMem API; database containers stay running…\n`
          );
          updateExistingLocalServer({ server: localDocker });
        } else {
          process.stdout.write(
            `  ${theme.style.dim(theme.symbol.arrow)} Building the local server — the first time can take a few minutes ` +
              `${theme.style.dim(`(log: ${tildify(path.join(plan.localDir, 'install.log'))})`)}…\n`
          );
          let local: Awaited<ReturnType<typeof prepareLocalServer>>;
          try {
            local = await prepareLocalServer({
              localDir: plan.localDir,
              apiKey,
              dryRun: false,
              ports: localDocker?.mode === 'new' ? localDocker.ports : undefined,
              checkoutPrepared,
            });
          } catch (err) {
            if (!(err instanceof LocalDockerPortConflict) || recoveries >= 5) throw err;
            recoveries += 1;
            checkoutPrepared = true;
            writeStatus(
              `Port ${err.port} became unavailable while Docker was starting. Checking for a running AutoMem server…`,
              'warn'
            );
            resolved = await resolveLocalDockerOptions(resolved, environment, !unattended, {
              initial:
                localDocker?.mode === 'new' ? localDocker.ports : readLocalPorts(plan.localDir),
              unavailablePort: err.port,
            });
            localDocker = resolved.localDocker;
            endpoint = resolved.endpoint ?? plan.endpoint;
            apiKey = resolved.apiKey;
            continue;
          }
          endpoint = local.endpoint;
          apiKey = local.apiKey;
        }
        process.stdout.write(
          `  ${theme.style.gold(theme.symbol.check)} Local containers started\n`
        );

        if (!endpoint) throw new InstallError('The local AutoMem endpoint is missing.');
        const localDir = resolved.localDir ?? plan.localDir;
        const spin = startSpinner('Waiting for AutoMem to come online…');
        const ready = await waitForLocalServer({
          endpoint,
          apiKey,
          project:
            localDocker?.mode === 'reuse'
              ? localDocker.project
              : composeProjectName(localDir, process.env, readServerEnv(localDir)),
          requireHealthy: localDocker?.mode !== 'reuse',
          onProgress: (text) => spin.update(fitToColumns(text, process.stdout.columns)),
          // A non-TTY spinner prints nothing between its first and last line, so
          // piped and CI output gets a plain line at each milestone instead.
          onMilestone:
            process.stdout.isTTY !== true
              ? (text) => process.stdout.write(`  ${text}\n`)
              : undefined,
        });
        if (!ready.ok) {
          const retryCommand = equivalentInstallCommand({
            ...resolved,
            localDir: plan.localDir,
            yes: true,
            apiKeyProvided: resolved.apiKeyFromFlag,
          });
          if (ready.aborted) {
            spin.error('The AutoMem API did not start');
            throw localApiExitedError({
              endpoint,
              localDir,
              reason: ready.message,
              retryCommand,
            });
          }
          if (ready.reason) {
            spin.error('AutoMem cannot be used yet');
            throw localSetupError({
              reason: ready.reason,
              message: ready.message,
              endpoint,
              localDir,
              retryCommand,
            });
          }
          spin.error('AutoMem did not come online');
          throw localHealthTimeoutError({
            endpoint,
            localDir,
            waitMessage: ready.message,
            healthIssue: ready.healthIssue,
            retryCommand,
            waitedMs: ready.waitedMs,
            phase: ready.phase,
          });
        }
        spin.stop(
          ready.waitedMs >= 30_000
            ? `AutoMem is online (after ${formatElapsed(ready.waitedMs)})`
            : 'AutoMem is online'
        );
        break;
      }
    }

    // InstaPods (open setup page → paste) and Railway (guided railway CLI) provision
    // interactively BEFORE the live checklist, for the same reason as local. Both
    // degrade to a manual endpoint/token paste, so the cloud path is never worse
    // than today. ('other' already collected its endpoint up front, so !endpoint
    // is false here and this is skipped.)
    if (resolved.target === 'cloud' && !endpoint) {
      const providerLabel = resolved.cloudProvider === 'railway' ? 'Railway' : 'InstaPods';
      process.stdout.write(
        `  ${theme.style.dim(theme.symbol.arrow)} Setting up AutoMem on ${providerLabel}…\n`
      );
      const provisioned =
        resolved.cloudProvider === 'railway'
          ? await provisionViaRailway({ interactive, autoConfirm: resolved.yes })
          : await provisionViaInstaPodsLink({ interactive });
      endpoint = provisioned.endpoint;
      apiKey = provisioned.apiKey;
      provisionedBridge = provisioned.mcpUrl;
      deployedOn = resolved.cloudProvider;
      if (!resolved.mcpUrlFromFlag) {
        // AUTOMEM_MCP_URL names a server that existed before this one.
        resolved = { ...resolved, mcpUrl: undefined, mcpUrlFromFlag: undefined };
      }

      // A freshly provisioned cloud deploy isn't reachable the instant the CLI
      // returns — a Railway/InstaPods multi-service app cold-starts (build done !=
      // serving, the embedding model downloads on first boot, and a just-generated
      // domain needs DNS). Budget ~5 min (150 × 2s) so we don't false-fail verify on a
      // still-booting deployment (the embedding-model download is the long pole).
      if (endpoint) {
        const waiting =
          'Waiting for AutoMem to come online (a fresh deploy can take a few minutes)…';
        const spin = startSpinner(waiting);
        // stableChecks: a fresh deploy flickers during early boot (health up before the
        // auth'd recall blueprint registers / the container restarts once), so require a
        // few consecutive health+recall passes before declaring it ready.
        const ready = await waitForAutoMemEndpoint({
          endpoint,
          apiKey,
          attempts: 150,
          intervalMs: 2000,
          stableChecks: 3,
          verifyRecall: true,
          onAttempt: (attempt, attempts) => spin.update(`${waiting} (${attempt}/${attempts})`),
        });
        if (ready.ok) {
          spin.stop('AutoMem is online');
        } else if (ready.reason === 'api-key-required') {
          // Asked for, or reported, by the endpoint check below.
          spin.stop('AutoMem is online and needs an API key');
        } else if (ready.reason) {
          spin.error('AutoMem cannot be used yet');
          throw endpointSetupError({
            reason: ready.reason,
            message: ready.message,
            machineState: CLOUD_MACHINE_STATE,
            retryCommand: retryExisting(endpoint, apiKey),
          });
        } else {
          spin.error('AutoMem is not ready yet');
          throw cloudNotReadyError({
            endpoint,
            message: ready.message,
            retryCommand: retryExisting(endpoint, apiKey),
          });
        }
      }
    }

    // Asked before the checklist, whose redraws would overwrite a prompt. Without a remote
    // flag it also comes before the question about a bridge, which shows what is typed: a
    // user who has just read that the server needs a key would give it there.
    const askNeededKey = async () => {
      if (!endpoint || apiKey || resolved.target === 'local') return;
      if (unattended) return;
      const probe = await verifyAutoMemEndpoint({ endpoint, verifyRecall: true });
      if (probe.ok || probe.reason !== 'api-key-required') return;
      promptCaption('This AutoMem server requires an API key.');
      const entered = await cancelable(
        promptPassword({ message: 'AutoMem API key', validate: validateApiKeyAnswer })
      );
      apiKey = entered.trim() || undefined;
    };
    const keySettled = !connections && !asksForRemote(resolved);
    if (keySettled) await askNeededKey();

    if (!connections || (provisionedBridge && connections.remote.size === 0)) {
      // The server exists by now, so a second run has to connect to it.
      const again = () =>
        resolved.target === 'cloud' && endpoint ? retryExisting(endpoint, apiKey) : retryCommand();
      try {
        const settled = await settleConnections(
          { ...resolved, endpoint, apiKey },
          { asks: !unattended, bridgeToken, provisioned: provisionedBridge }
        );
        connections = settled.connections;
        resolved = settled.options;
      } catch (error) {
        if (!(error instanceof InstallError)) throw error;
        throw new InstallError(
          error.message,
          `${error.hint ?? NO_TOOL_CHANGED}\nThen re-run:\n  ${again()}`
        );
      }
      doubling = planCursorDoubling(resolved, environment, connections, {
        answered,
        quiet: true,
        installCommand: equivalentInstallCommand({
          ...resolved,
          target: endpoint ? 'existing' : resolved.target,
          cloudProvider: endpoint ? undefined : resolved.cloudProvider,
          endpoint,
          clients: ['cursor'],
          apiKeyProvided: Boolean(apiKey),
        }),
      });
      bridgeHasGap = await verifyBridgeToken(connections, again());
    }
    const { remote, needsRest } = connections;

    if (!endpoint && needsRest) {
      throw new InstallError('An AutoMem endpoint is required to continue.');
    }

    if (needsRest && !keySettled) await askNeededKey();

    const agentSteps = resolved.noAgentInstall
      ? []
      : resolved.clients.map((client) => ({ client, key: `agent:${client}` }));
    // Without the `claude` command only the user can install the plugin.
    const claudePluginByHand =
      resolved.claudeCodeMode === 'plugin' && !environment.prerequisites.claude;
    const steps: ChecklistStep[] = [
      ...(needsRest
        ? [
            { key: 'verify', label: 'Verify endpoint' },
            { key: 'env', label: 'Write .env' },
          ]
        : []),
      ...agentSteps.map(({ client, key }) => ({
        key,
        label:
          client === 'claude-code' && resolved.claudeCodeMode === 'plugin'
            ? `${clientGlyph(client, theme)} Claude Code (plugin — see below)`
            : client === 'cursor' && resolved.cursorMode === 'plugin'
              ? `${clientGlyph(client, theme)} Install Cursor plugin`
              : `${clientGlyph(client, theme)} Configure ${clientLabel(client)}`,
      })),
    ];

    const list = startChecklist(steps);
    const agentFailures: {
      client: AgentClient;
      message: string;
      hint?: string;
      showPluginCommands?: boolean;
      nonBlocking?: boolean;
    }[] = [];
    // Plain lines for the closing summary. Unlike agentFailures they are not
    // manual steps: they never change the card title or the exit code.
    const installNotes: string[] = [...connections.notes];
    /** The claude.ai account of the user has this bridge already. */
    let hasClaudeConnector = false;
    /** What the user has to do for a setup that did not fail. */
    const openSteps: string[] = [];
    let claudeRefusal: InstallError | undefined;
    let cursorHasClaudeCopy = false;
    try {
      if (needsRest && endpoint) {
        list.start('verify');
        // Retry rather than single-shot: a just-provisioned cloud endpoint can still
        // flicker for a beat after the warmup (the happy path passes on attempt 1, so
        // local/existing targets see no added delay).
        const verify = await waitForAutoMemEndpoint({
          endpoint,
          apiKey,
          attempts: 8,
          intervalMs: 2000,
          verifyRecall: true,
          // From the second try onward, show the ladder — 16 quiet seconds of
          // spinner otherwise reads as a hang.
          onAttempt: (attempt, attempts) => {
            if (attempt > 1)
              list.update('verify', `Verify endpoint — attempt ${attempt}/${attempts}`);
          },
        });
        if (!verify.ok) {
          list.fail('verify');
          // Retry against the endpoint we actually verified — for a cloud run
          // that's the freshly provisioned deployment. Reconstructing the
          // resolve-time cloud options would re-provision (and re-bill) a second
          // deployment instead of reconnecting to the one that already exists.
          const retryCommand =
            resolved.target === 'local'
              ? equivalentInstallCommand({
                  ...resolved,
                  apiKeyProvided: resolved.apiKeyFromFlag,
                })
              : retryExisting(endpoint, apiKey);
          // Be precise about machine state per target: a cloud deploy already
          // exists (and may bill), a local run has cloned/started containers.
          const machineState =
            resolved.target === 'cloud'
              ? CLOUD_MACHINE_STATE
              : resolved.target === 'local'
                ? 'The local server may still be starting — no agent files were changed.'
                : "Nothing was installed — your machine wasn't changed.";
          if (verify.reason) {
            // These steps name the folder and Compose project of a stack this run started.
            // A server that was already running can belong to another one.
            if (resolved.localDocker?.mode === 'new') {
              throw localSetupError({
                reason: verify.reason,
                message: verify.message,
                endpoint,
                localDir: resolved.localDir ?? plan.localDir,
                retryCommand,
              });
            }
            throw endpointSetupError({
              reason: verify.reason,
              message: verify.message,
              // With a specific reason, waiting for a slow start is the wrong advice.
              machineState: resolved.target === 'local' ? LOCAL_NOTHING_WRITTEN : machineState,
              retryCommand:
                verify.reason === 'api-key-required' && resolved.target !== 'local'
                  ? retryExisting(endpoint, 'needed')
                  : retryCommand,
            });
          }
          throw new InstallError(
            "Couldn't reach your AutoMem server.",
            `${machineState}\n` +
              `Check the URL is right, or wait a minute (the server may still be starting) and re-run:\n` +
              `  ${retryCommand}\n` +
              `Technical detail: ${verify.message}`
          );
        }
        list.done('verify', `Endpoint verified (${theme.link(endpoint.replace(/\/$/, ''))})`);

        list.start('env');
        const envPath = path.join(environment.cwd, '.env');
        const envResult = writeProjectEnv({ envPath, endpoint, apiKey });
        list.done(
          'env',
          envResult.removedKeys.length
            ? `Wrote ${tildify(envPath)} (removed ${envResult.removedKeys.join(', ')} — issued for ${toBaseUrl(envResult.previousEndpoint ?? '')})`
            : `Wrote ${tildify(envPath)}`
        );
      }

      // Each agent installs independently: a failure (e.g. the openclaw CLI hanging
      // or absent) marks just that step ✗ and is collected for a manual-fix note —
      // it never aborts the others. Only verify/env above are fatal.
      // Claude Code first, because Cursor also loads the plugins that are on there.
      const applyOrder = [...agentSteps].sort(
        (a, b) => Number(b.client === 'claude-code') - Number(a.client === 'claude-code')
      );
      const pushClaudeCopyStep = (connection?: RemoteConnection): boolean => {
        const { homeDir } = environment;
        const step = claudeCopyStep({ homeDir, cursorMode: resolved.cursorMode, connection });
        if (!step) return false;
        cursorHasClaudeCopy = true;
        agentFailures.push({
          client: 'cursor',
          message: 'Cursor loads the AutoMem plugin of Claude Code.',
          hint: step.hint,
          nonBlocking: !step.replaces,
        });
        return true;
      };
      for (const { client, key } of applyOrder) {
        const connection = remote.get(client);
        if (client === 'cursor' && doubling.blocked) {
          const { reason, commands } = doubling.blocked;
          list.fail(key, `${clientGlyph(client, theme)} Cursor needs a manual step`);
          agentFailures.push({
            client,
            message: reason,
            hint: `Cursor was not changed, because AutoMem would load twice. ${reason} Then run  ${commands.join('  and  ')}`,
          });
          continue;
        }
        if (connection && !(client === 'claude-code' && claudePluginByHand)) {
          list.start(key);
          try {
            // Claude Code no longer lists the connector once it has a server for this bridge.
            const doubled =
              client === 'claude-code' &&
              doubledConnectorNote(connection.mcpUrl, defaultPluginCommand);
            const { stepsToDo, notes = [] } = await applyRemoteClient(client, connection, {
              ...resolved,
              endpoint,
              apiKey,
              removeCursorFiles: doubling.files?.remove,
              keepCursorFiles: doubling.files?.keep,
              removeCursorPlugin: doubling.plugin?.remove,
              homeDir: environment.homeDir,
              cwd: environment.cwd,
              codexHome: environment.clientRoots.codex,
              runCommand: defaultPluginCommand,
            });
            installNotes.push(...notes);
            if (client === 'cursor' && doubling.removalNote) {
              installNotes.push(doubling.removalNote);
            }
            for (const hint of stepsToDo) {
              agentFailures.push({
                client,
                message: `${clientLabel(client)} needs a manual step.`,
                hint,
                showPluginCommands: false,
                nonBlocking: true,
              });
            }
            const row = `${clientGlyph(client, theme)} ${clientLabel(client)}`;
            const claudeCopy = client === 'cursor' && pushClaudeCopyStep(connection);
            if (stepsToDo.length > 0 || claudeCopy) list.fail(key, `${row} needs a manual step`);
            else if (connection.auth === 'oauth') {
              list.done(key, `${row} set up for the MCP bridge, sign-in comes next`);
            } else list.done(key, `${row} connected to the MCP bridge`);
            if (doubled) {
              installNotes.push(doubled);
              hasClaudeConnector = true;
            }
          } catch (error) {
            list.fail(
              key,
              `${clientGlyph(client, theme)} ${clientLabel(client)} needs a manual step`
            );
            const cause = printableCause(error);
            if (
              client === 'claude-code' &&
              !environment.prerequisites.claude &&
              hasRemotePlugin(environment.homeDir)
            ) {
              agentFailures.push({
                client,
                message: 'Claude Code still has the remote AutoMem plugin.',
                hint: `Claude Code: the remote AutoMem plugin is still there and holds the bridge token, if one was saved for it. Remove it before you add a server. Run  claude plugin uninstall ${CLAUDE_CODE_REMOTE_PLUGIN_REF}`,
                showPluginCommands: false,
              });
            }
            agentFailures.push({
              client,
              message: `Could not connect ${clientLabel(client)} to the MCP bridge.`,
              hint: `${clientLabel(client)}: ${cause ? `${cause} Then re-run` : 'Re-run'}  ${equivalentInstallCommand(
                {
                  ...resolved,
                  target: 'existing',
                  cloudProvider: undefined,
                  endpoint,
                  clients: [client],
                  apiKeyProvided: Boolean(apiKey),
                }
              )}`,
              showPluginCommands: false,
            });
          }
          continue;
        }
        if (client === 'claude-code' && resolved.claudeCodeMode === 'plugin') {
          // Before any change: the plugin would load every tool of such a server again.
          claudeRefusal = claudePluginRefusal(
            environment.homeDir,
            connection?.mcpUrl,
            environment.prerequisites.claude ? defaultPluginCommand : NO_CLAUDE
          );
          if (claudeRefusal) {
            list.fail(key, `${clientGlyph(client, theme)} Claude Code needs a manual step`);
            const { message, hint = '' } = claudeRefusal;
            agentFailures.push({
              client,
              message,
              hint: `Claude Code: ${message} ${hint}`.trimEnd(),
              showPluginCommands: false,
            });
            continue;
          }
          // Pre-approve the plugin's memory tools first, whether or not `claude`
          // is on PATH: without allow rules the first session prompts on every
          // memory call. A failure here never blocks the plugin install itself.
          // Skipped on a machine without Claude Code (see
          // shouldPreApproveClaudeCodePlugin) so it gets no ~/.claude files.
          let preApprovalFailed = false;
          if (shouldPreApproveClaudeCodePlugin(environment)) {
            try {
              if (connection && approveRemoteClaudeTools(environment.homeDir).length > 0) {
                throw new Error('settings.json was not updated.');
              }
              if (!connection) {
                applyClaudeCodePluginPermissions({
                  targetDir: path.join(environment.homeDir, '.claude'),
                  dryRun: false,
                  quiet: true,
                });
              }
            } catch {
              preApprovalFailed = true;
              agentFailures.push({
                client,
                message: 'Could not pre-approve AutoMem tools in ~/.claude/settings.json.',
                hint: CLAUDE_CODE_PLUGIN_PERMISSIONS_HINT,
                showPluginCommands: false,
                nonBlocking: true,
              });
            }
          }
          // Plugin mode: auto-install via `claude plugin …` when the binary is on
          // PATH; otherwise leave it for the /plugin commands printed in the outro.
          if (!environment.prerequisites.claude) {
            const { homeDir } = environment;
            const bridgeLeft = claudeBridgeRemovalCommands(homeDir).length > 0;
            if (!connection) {
              const look = { homeDir, runCommand: NO_CLAUDE, dryRun: true };
              const note = strangerMemoryNote(homeDir, removeClaudeUserServer(look).keptEntry);
              if (note) installNotes.push(note);
            }
            if (bridgeLeft) {
              // At least the token file goes. What is left is in the commands of the outro.
              removeClaudeUserServer({ homeDir, runCommand: defaultPluginCommand, dryRun: false });
              agentFailures.push({
                client,
                message: 'Claude Code still has the MCP bridge connection of an earlier setup.',
                hint: 'Claude Code: the MCP bridge connection of an earlier setup is still there, because the installer could not run the claude command. Do the steps for the plugin above, in that order.',
                showPluginCommands: false,
                nonBlocking: true,
              });
            }
            if (preApprovalFailed) {
              list.fail(
                key,
                `${clientGlyph(client, theme)} Claude Code tool pre-approval needs a manual step`
              );
            } else if (bridgeLeft) {
              list.fail(key, `${clientGlyph(client, theme)} Claude Code needs a manual step`);
            } else {
              list.done(key);
            }
            continue;
          }
          list.start(key);
          try {
            const pluginInstall = await installClaudeCodePlugin({
              endpoint: endpoint!, // a local connection always has one
              apiKey,
              dryRun: false,
              runCommand: defaultPluginCommand,
            });
            const outcome = claudeCodePluginOutcome(
              pluginInstall.keyState,
              preApprovalFailed,
              Boolean(apiKey)
            );
            const row = `${clientGlyph(client, theme)} ${outcome.row}`;
            if (outcome.ok) list.done(key, row);
            else list.fail(key, row);
            // The plugin itself is installed, so the /plugin commands stay out
            // of the outro (showPluginCommands: false).
            if (outcome.failure) {
              agentFailures.push({ client, ...outcome.failure, showPluginCommands: false });
            }
            if (outcome.note) installNotes.push(outcome.note);
            const ofEarlierBridge = findProjectBridgeServers(
              environment.homeDir,
              defaultPluginCommand
            );
            const settled = settleLocalClaudePlugin({
              ready: !outcome.failure,
              homeDir: environment.homeDir,
              runCommand: defaultPluginCommand,
            });
            if (settled.pluginGone) dropRemotePluginRules(environment.homeDir);
            const strangerNote = strangerMemoryNote(environment.homeDir, settled.keptEntry);
            installNotes.push(...(settled.notes ?? []), ...(strangerNote ? [strangerNote] : []));
            const projectSteps = claudeProjectSteps({
              homeDir: environment.homeDir,
              cwd: environment.cwd,
              use: CLAUDE_CODE_PLUGIN_REF,
              ofEarlierBridge,
            });
            for (const step of [...settled.stepsToDo, ...(outcome.failure ? [] : projectSteps)]) {
              agentFailures.push({
                client,
                message: 'Claude Code may have a local and a remote AutoMem server.',
                hint: step,
                showPluginCommands: false,
                nonBlocking: true,
              });
            }
          } catch (pluginErr) {
            list.fail(key, `${clientGlyph(client, theme)} Claude Code plugin needs a manual step`);
            // Only InstallError messages are fixed text; anything else could
            // carry command output, so it gets a fixed message instead.
            agentFailures.push({
              client,
              message:
                pluginErr instanceof InstallError
                  ? pluginErr.message
                  : "Couldn't install the Claude Code plugin.",
              showPluginCommands: true,
            });
          }
          continue;
        }
        list.start(key);
        try {
          const agentNotes = await applyAgentInstall(client, {
            endpoint,
            apiKey,
            dryRun: false,
            hermesMode: resolved.hermesMode,
            claudeCodeMode: resolved.claudeCodeMode,
            cursorMode: resolved.cursorMode,
            removeCursorFiles: doubling.files?.remove,
            keepCursorFiles: doubling.files?.keep,
            removeCursorPlugin: doubling.plugin?.remove,
            homeDir: environment.homeDir,
            cwd: environment.cwd,
            codexHome: environment.clientRoots.codex,
          });
          installNotes.push(...agentNotes);
          if (client === 'cursor' && doubling.removalNote) {
            installNotes.push(doubling.removalNote);
          }
          if (client === 'claude-code') {
            // Local again: a connection to the bridge that the installer set up goes.
            const { homeDir, cwd } = environment;
            const ofEarlierBridge = findProjectBridgeServers(homeDir, defaultPluginCommand);
            const {
              stepsToDo,
              notes = [],
              keyCopies,
              others,
              keptEntry,
              pluginGone,
            } = removeClaudeBridge({
              homeDir,
              runCommand: defaultPluginCommand,
              dryRun: false,
            });
            if (pluginGone) dropRemotePluginRules(homeDir);
            // Adds the rule for deletion if a bridge was there and is gone now.
            if (resolved.claudeCodeMode === 'settings') {
              await applyClaudeCodeSetup({ quiet: true, yes: true });
            }
            const strangerNote = strangerMemoryNote(homeDir, keptEntry);
            // Not beside a remote server that stays, and only after the steps that remove the
            // installer's own.
            const serverNote =
              others.length > 0 || strangerNote ? undefined : localServerNote(homeDir);
            const [noteNow, noteLast] =
              stepsToDo.length > 0 ? [undefined, serverNote] : [serverNote, undefined];
            installNotes.push(
              ...[...notes, keyCopies, strangerNote].filter((note) => note !== undefined)
            );
            if (noteNow) openSteps.push(noteNow);
            const hints = [
              ...stepsToDo,
              ...others.map((other) => `Claude Code: ${other}`),
              ...claudeProjectSteps({ homeDir, cwd, ofEarlierBridge }),
              ...(noteLast ? [noteLast] : []),
            ];
            for (const hint of hints) {
              agentFailures.push({
                client,
                message: 'Claude Code may still have another AutoMem server.',
                hint,
                nonBlocking: true,
              });
            }
          }
          if (client === 'cursor' && pushClaudeCopyStep()) {
            list.fail(key, `${clientGlyph(client, theme)} Cursor needs a manual step`);
            continue;
          }
          list.done(
            key,
            client === 'cursor' && resolved.cursorMode === 'plugin'
              ? `${clientGlyph(client, theme)} Cursor plugin installed`
              : `${clientGlyph(client, theme)} ${clientLabel(client)} configured`
          );
        } catch (agentErr) {
          list.fail(
            key,
            `${clientGlyph(client, theme)} ${clientLabel(client)} needs a manual step`
          );
          agentFailures.push({
            client,
            message: `Could not set up ${clientLabel(client)}.`,
            hint: withCause(
              manualFixHint(client, { ...resolved, endpoint }),
              printableCause(agentErr)
            ),
          });
        }
      }
    } catch (applyErr) {
      list.stop(); // clear the animation + restore the cursor before the error renders
      throw applyErr;
    }

    const bridge = [...remote.values()][0];
    // Only surface the manual /plugin commands when the auto-install didn't run or
    // didn't succeed — i.e. the `claude` binary was absent, or the install failed.
    const pluginAutoInstallFailed = agentFailures.some(
      (failure) => failure.client === 'claude-code' && failure.showPluginCommands !== false
    );
    // Plugin mode without the `claude` binary installs nothing yet — the /plugin
    // commands below ARE the install.
    const claudePluginIsManual =
      !resolved.noAgentInstall &&
      resolved.clients.includes('claude-code') &&
      resolved.claudeCodeMode === 'plugin' &&
      !claudeRefusal &&
      (!environment.prerequisites.claude || pluginAutoInstallFailed);
    const blockingFailureClients = clientsWithBlockingFailures(agentFailures);
    const chosenClients = resolved.noAgentInstall ? [] : resolved.clients;
    const installedClients = chosenClients.filter(
      (client) =>
        !blockingFailureClients.has(client) && !(client === 'claude-code' && claudePluginIsManual)
    );

    let tokenNote = '';
    if (bridge?.auth === 'oauth') {
      // Only a match makes the two one server: the user can name any bridge.
      const sameServer =
        bridge.mcpUrl === provisionedBridge ||
        bridge.mcpUrl === (await findBridgeHint({ endpoint, dryRun: false }));
      const { localDocker } = resolved;
      const localDir = localDocker?.mode === 'reuse' ? localDocker.localDir : plan.localDir;
      const envFile =
        resolved.target === 'local' && isLoopbackBridge(bridge.mcpUrl) && localDir
          ? tildify(path.join(localDir, '.env'))
          : undefined;
      const ownBridge = localDocker?.mode === 'new' && (sameServer || bridgeWasDown);
      tokenNote = signInTokenNote(
        sameServer && deployedOn === 'railway'
          ? { kind: 'railway' }
          : envFile
            ? { kind: 'local', envFile, ownBridge }
            : undefined
      );
    }

    // What the user still has to do, in that order. Nothing else belongs here: the guide
    // of the tool has the background.
    const finishSteps: FinishStep[] = [];
    if (claudePluginIsManual) {
      const connection = remote.get('claude-code');
      const goFirst = claudeBridgeRemovalCommands(environment.homeDir);
      finishSteps.push({
        text: 'Claude Code plugin: run these inside Claude Code',
        details: [
          ...(goFirst.length > 0 ? [bridgeGoesFirst(environment.homeDir)] : []),
          ...goFirst,
          ...(connection ? remoteClaudePluginSteps(connection) : CLAUDE_CODE_PLUGIN_COMMANDS),
          ...(apiKey && !connection ? [CLAUDE_CODE_PLUGIN_API_KEY_HINT] : []),
          ...(connection?.auth === 'oauth' ? [tokenNote] : []),
        ],
      });
    }
    // Before the sign-in, which Cursor does not even offer while it runs the other copy.
    // Claude Code's copy does not count as a failure here: its step ends with the sign-in.
    const marketplaceCopy =
      installedClients.includes('cursor') || cursorHasClaudeCopy
        ? marketplaceCopyStep({
            homeDir: environment.homeDir,
            cursorMode: resolved.cursorMode,
            connection: remote.get('cursor'),
          })
        : [];
    finishSteps.push(...marketplaceCopy.map((text) => ({ text })));
    for (const failure of agentFailures) {
      finishSteps.push({
        text: failure.hint ?? manualFixHint(failure.client, { ...resolved, endpoint }),
      });
    }
    finishSteps.push(...openSteps.map((text) => ({ text })));
    if (cursorPluginKept && !doubling.blocked) {
      finishSteps.push({
        text: `Cursor: the AutoMem plugin is still installed (loads twice). Disable it in Cursor → Customize, or delete ${tildify(cursorLocalPlugin!.path)}.`,
      });
    }
    if (cursorProjectRegistrations.length > 0) {
      finishSteps.push({
        text: `Cursor: remove the AutoMem server from ${cursorProjectRegistrations.map((p) => tildify(p)).join(', ')} by hand (loads twice).`,
      });
    }
    if (cursorDoubleRegistration && !doubling.blocked) {
      finishSteps.push({
        text: `Cursor: a file-based AutoMem install is still registered (loads twice). Run  ${CURSOR_UNINSTALL_COMMAND}  then re-run this install.`,
      });
    }
    const awaitingSignIn = installedClients.filter(
      (client) => remote.get(client)?.auth === 'oauth'
    );
    const signIn = signInStepFor(awaitingSignIn, remote, resolved, tokenNote);
    if (signIn) finishSteps.push(signIn);
    // After the sign-in, which a running tool takes up only then. The others load AutoMem in
    // their next session, which the last step asks for.
    const restarts = [
      ...(installedClients.includes('claude-code') ? ['Claude Code'] : []),
      ...(installedClients.includes('openclaw') ? ['the OpenClaw gateway'] : []),
      ...(installedClients.includes('hermes') ? ['Hermes'] : []),
    ];
    if (restarts.length > 0) {
      const names = new Intl.ListFormat('en').format(restarts);
      finishSteps.push({ text: `Restart ${names}.` });
    }
    const onlyClient = chosenClients.length === 1 ? clientLabel(chosenClients[0]) : undefined;
    // Deliberate --no-agent-install runs keep the plain title; the callout is
    // for a wizard user who ended up with nothing connected.
    const zeroAgents = !resolved.noAgentInstall && resolved.clients.length === 0;
    let finishTitle = 'AutoMem is installed';
    if (agentFailures.length > 0) finishTitle += ' — with follow-ups:';
    else if (zeroAgents) finishTitle += ' — but not connected to any AI tool';
    else if (finishSteps.length > 0) {
      finishTitle += `. To finish${onlyClient ? ` in ${onlyClient}` : ''}:`;
    } else if (installedClients.length > 0) {
      finishTitle += `. Try it${onlyClient ? ` in ${onlyClient}` : ''}:`;
    }
    if (zeroAgents) {
      finishSteps.push({
        text: `Connect one, here Claude Code: ${AUTOMEM_NPX_COMMAND} install --clients claude-code`,
      });
    }
    if (installedClients.length > 0 || claudePluginIsManual) {
      finishSteps.push(FIRST_RECALL_STEP);
    }

    // Only what this run found.
    if (bridgeHasGap) installNotes.push(BRIDGE_GAP_NOTE);
    const oldEnv = needsRest ? undefined : unusedEnvNote(path.join(environment.cwd, '.env'));
    if (oldEnv) installNotes.push(oldEnv);
    const backups = newBackups();
    if (backups) installNotes.push(backups);
    // Only for who uses Claude and signs in with OAuth, as the connector does.
    const claudeCode = remote.get('claude-code');
    const connectorLink =
      claudeCode?.auth === 'oauth' &&
      !hasClaudeConnector &&
      !blockingFailureClients.has('claude-code')
        ? claudeConnectorLink(claudeCode.mcpUrl)
        : undefined;
    await revealLines(
      renderFinish({
        title: finishTitle,
        steps: finishSteps,
        notes: installNotes,
        optional: connectorLink
          ? {
              text: 'To use AutoMem in Claude on the web, desktop and phone too, add it there:',
              url: connectorLink,
            }
          : undefined,
        addresses:
          // Not the target of `resolved`: a deployment turns that into an existing server.
          resolved.target !== 'local' && !deployedOn
            ? []
            : [
                ...(endpoint ? [{ label: 'Your server', url: endpoint }] : []),
                ...(bridge ? [{ label: 'MCP bridge', url: bridge.mcpUrl }] : []),
              ],
        guides: chosenClients.map((client) => ({
          label: clientLabel(client),
          url: CLIENT_GUIDES[client],
        })),
      }),
      { typed: true, wordDelayMs: 42, lineBeatMs: 75, structuralBeatMs: 120 }
    );
    // A partial install (some agents needed a manual step) still completes the
    // rest, but exits non-zero so scripts/CI notice the follow-ups.
    if (agentFailures.length > 0) process.exitCode = 1;

    // The tour is an ordinary user message, offered once after a successful
    // setup. Headless, --yes, dry-run and explicitly skipped installs never
    // launch an assistant, touch the clipboard, or start an inference request.
    const readyClients = installedClients.filter(
      (client) =>
        !remote.has(client) ||
        (!awaitingSignIn.includes(client) && !agentFailures.some((f) => f.client === client))
    );
    if (!unattended && !resolved.noWelcome && readyClients.length > 0) {
      const targets = welcomeTargets({ clients: readyClients, platform: environment.platform });
      process.stdout.write('\n');
      promptCaption(
        'Meet your assistant and see how AutoMem saves useful context. You can skip this.'
      );
      await drainBufferedStdin();
      const choice = await promptWelcomeTarget(targets);
      if (choice) {
        const target = targets.find((item) => item.client === choice)!;
        const result = startWelcome({
          target,
          cwd: environment.cwd,
          platform: environment.platform,
          clearCredentials: target.client === 'codex',
          configuredMemory: target.client === 'codex',
        });
        writeStatus(result.message, result.method === 'printed' ? 'warn' : 'info');
        if (result.prompt) process.stdout.write(`\n${result.prompt}\n`);
      } else {
        writeStatus(
          'Welcome conversation skipped. To start it whenever you are ready, run:',
          'info',
          `${AUTOMEM_NPX_COMMAND} welcome`
        );
      }
    }
  } catch (err) {
    // Expected failures (bad endpoint, docker port clash, missing prereqs) render
    // as a clean themed line — never a raw Node stack trace. Cancels already exited.
    process.stderr.write(formatInstallError(err));
    const backups = newBackups?.('failed');
    if (backups) process.stderr.write(`\n${backups}\n`);
    process.exit(1);
  }
}
