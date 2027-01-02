import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync, execSync } from 'child_process';
import { fileURLToPath } from 'url';
import { AutoMemClient } from '../automem-client.js';
import { toBaseUrl } from '../endpoint-classifier.js';
import { buildDefaultProjectTags } from '../memory-policy/shared.js';
import { buildStartupProfileFromResults } from '../openclaw-startup-profile.js';
import {
  assertEndpointFlag,
  AUTOMEM_API_KEY_NAMES,
  AUTOMEM_ENDPOINT_NAMES,
  describeMarkedBlockDefect,
  readApiKeyFrom,
  readEndpointFrom,
  resolveInheritedApiKey,
  sameEndpoint,
  scanMarkedBlock,
  stripMarkedBlock,
  withBackupNote,
  type MarkedBlockMarkers,
} from './host-toolkit.js';
import { InstallError, jsonFileProblem } from './install-error.js';
import { shellWord } from './kept-remote.js';
import { defaultPluginCommand, withHostCommandOptions } from './plugin-command.js';
import { AUTOMEM_NPX_PACKAGE, DEFAULT_AUTOMEM_API_URL } from './templates.js';
import { refuseConnectionFlags } from './connection-input.js';
import { CLIENT_GUIDES } from './clients.js';
import { FIRST_RECALL_STEP, renderFinish } from './ui/finish.js';

export const OPENCLAW_RULES_START = '<!-- BEGIN AUTOMEM OPENCLAW RULES -->';
export const OPENCLAW_RULES_END = '<!-- END AUTOMEM OPENCLAW RULES -->';
const OPENCLAW_RULES_MARKERS: MarkedBlockMarkers = {
  start: OPENCLAW_RULES_START,
  end: OPENCLAW_RULES_END,
};

export type OpenClawSetupMode = 'plugin' | 'mcp' | 'skill';
export type OpenClawSetupScope = 'workspace' | 'shared';

export interface OpenClawSetupOptions {
  workspace?: string;
  projectName?: string;
  dryRun?: boolean;
  quiet?: boolean;
  skipPrompts?: boolean;
  endpoint?: string;
  apiKey?: string;
  mode: OpenClawSetupMode;
  scope: OpenClawSetupScope;
  pluginSource?: string;
  timeoutMs?: number;
  replaceMemory?: boolean;
}

type JsonPrimitive = string | number | boolean | null;
type JsonArray = JsonValue[];
type JsonObject = { [key: string]: JsonValue | undefined };
type JsonValue = JsonPrimitive | JsonObject | JsonArray;
type BootstrapProbeClient = Pick<AutoMemClient, 'checkHealth' | 'recallMemory'>;

type BootstrapBypassProbeResult = {
  shouldSkipBootstrap: boolean;
  reason: string;
  healthStatus: 'healthy' | 'error';
  memoryCount?: number;
};

const TEMPLATE_ROOT = path.resolve(
  fileURLToPath(new URL('../../templates/openclaw', import.meta.url))
);
const PACKAGE_ROOT = path.resolve(fileURLToPath(new URL('../../package.json', import.meta.url)));
const BUNDLED_PLUGIN_ROOT = path.resolve(
  fileURLToPath(new URL('../../dist/openclaw-plugin-package', import.meta.url))
);
const DEFAULT_PLUGIN_SOURCE = '@verygoodplugins/mcp-automem';
const OPENCLAW_PLUGIN_ID = 'automem';
const NO_WORKSPACE =
  'Could not find an OpenClaw workspace. Use --workspace <path>, set OPENCLAW_WORKSPACE, or choose --scope shared.';
const OPENCLAW_TOOL_NAMES = [
  'automem_store_memory',
  'automem_recall_memory',
  'automem_update_memory',
  'automem_delete_memory',
  'automem_associate_memories',
  'automem_check_health',
] as const;
const SENSITIVE_KEY_PATTERN = /(api[-_]?key|token|secret|authorization)/i;
const OPENCLAW_ONBOARDING_ARTIFACTS = [
  'AGENTS.md',
  'SOUL.md',
  'TOOLS.md',
  'BOOTSTRAP.md',
  'IDENTITY.md',
  'USER.md',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function log(message: string, quiet?: boolean) {
  if (!quiet) {
    console.log(message);
  }
}

function fail(message: string): never {
  throw new Error(message);
}

/**
 * Strip JSON5-style comments and trailing commas, and leave every string as it is, also one
 * with a URL or a comma before a bracket in it.
 */
function stripJsonComments(raw: string): string {
  let result = '';
  let inString = false;
  /** Where the last comma is in the result, while only space has followed it. */
  let comma = -1;
  let i = 0;

  while (i < raw.length) {
    const ch = raw[i];
    const next = raw[i + 1];

    if (inString) {
      result += ch;
      if (ch === '\\') {
        result += next || '';
        i += 2;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      comma = -1;
      result += ch;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      while (i < raw.length && raw[i] !== '\n') {
        i += 1;
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) {
        i += 1;
      }
      i += 2;
      continue;
    }

    if (ch === ',') {
      comma = result.length;
    } else if (/\S/.test(ch)) {
      if (comma !== -1 && /[}\]]/.test(ch)) {
        result = result.slice(0, comma) + result.slice(comma + 1);
      }
      comma = -1;
    }
    result += ch;
    i += 1;
  }

  return result;
}

/** Parse JSON, also with comments and trailing commas. */
function parseJsonWithComments(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return JSON.parse(stripJsonComments(raw));
  }
}

/** A setup reads its files more than once, and says only once that one is not usable. */
const unreadable = new Set<string>();

function readJsonFile(filePath: string): JsonObject {
  if (!fs.existsSync(filePath)) {
    return {};
  }

  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = parseJsonWithComments(raw);
    return isRecord(parsed) ? (parsed as JsonObject) : {};
  } catch (error) {
    if (!unreadable.has(filePath)) {
      console.warn(
        `Warning: Failed to parse ${filePath}, using defaults. ${jsonFileProblem(error)}`
      );
    }
    unreadable.add(filePath);
    return {};
  }
}

/** A file that a setup would write to, and that it cannot read. It stays as it is. */
class UnreadableConfigError extends InstallError {
  constructor(filePath: string, problem: string) {
    super(`Could not read ${filePath}, so this setup did not write to it. ${problem}`);
  }
}

/** For a file that is written back: what cannot be read must not count as empty. */
function readJsonFileToWrite(filePath: string): JsonObject {
  let raw: string;
  try {
    raw = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  } catch (error) {
    throw new UnreadableConfigError(filePath, jsonFileProblem(error));
  }
  if (!stripJsonComments(raw).trim()) return {};
  let parsed: unknown;
  try {
    parsed = parseJsonWithComments(raw);
  } catch {
    // Without the parser's text, which can repeat a line with a key.
    throw new UnreadableConfigError(
      filePath,
      'The installer can read JSON, also with comments and trailing commas, but no other JSON5, such as names without quotes or text in single quotes.'
    );
  }
  if (!isRecord(parsed)) {
    throw new UnreadableConfigError(filePath, 'It does not hold a JSON object.');
  }
  return parsed as JsonObject;
}

function writeJsonFileWithBackup(
  targetPath: string,
  data: JsonObject,
  options: OpenClawSetupOptions
) {
  const serialized = `${JSON.stringify(data, null, 2)}\n`;

  if (options.dryRun) {
    log(`[DRY RUN] Would write ${targetPath}`, options.quiet);
    log(
      `[DRY RUN] Redacted preview:\n${JSON.stringify(redactConfigForOutput(data), null, 2)}`,
      options.quiet
    );
    return;
  }

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });

  if (fs.existsSync(targetPath)) {
    const current = fs.readFileSync(targetPath, 'utf8');
    if (current === serialized) {
      log(`Unchanged: ${targetPath}`, options.quiet);
      return;
    }
    const backup = backupPath(targetPath);
    fs.copyFileSync(targetPath, backup);
    log(`Backup created: ${backup}`, options.quiet);
  }

  fs.writeFileSync(targetPath, serialized, 'utf8');
  log(`Updated: ${targetPath}`, options.quiet);
}

function writeFileWithBackup(targetPath: string, content: string, options: OpenClawSetupOptions) {
  if (options.dryRun) {
    log(`[DRY RUN] Would write ${targetPath}`, options.quiet);
    return;
  }

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });

  if (fs.existsSync(targetPath)) {
    const current = fs.readFileSync(targetPath, 'utf8');
    if (current === content) {
      log(`Unchanged: ${targetPath}`, options.quiet);
      return;
    }
    const backup = backupPath(targetPath);
    fs.copyFileSync(targetPath, backup);
    log(`Backup created: ${backup}`, options.quiet);
  }

  fs.writeFileSync(targetPath, content, 'utf8');
  log(`Updated: ${targetPath}`, options.quiet);
}

function detectProjectName(): string {
  if (fs.existsSync('package.json')) {
    try {
      const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8')) as { name?: string };
      if (pkg.name) {
        return String(pkg.name).replace(/^@.*?\//, '');
      }
    } catch {
      // Fall through to git/directory detection.
    }
  }

  try {
    const remote = execSync('git remote get-url origin', {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore'],
    }).trim();
    const match = remote.match(/\/([^/]+?)(\.git)?$/);
    if (match?.[1]) {
      return match[1];
    }
  } catch {
    // Fall through to directory detection.
  }

  return path.basename(process.cwd());
}

function readCurrentPackageName(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(PACKAGE_ROOT, 'utf8')) as { name?: string };
    return pkg.name?.trim() || DEFAULT_PLUGIN_SOURCE;
  } catch {
    return DEFAULT_PLUGIN_SOURCE;
  }
}

function resolveTildePath(input: string): string {
  if (input === '~') {
    return os.homedir();
  }
  if (input.startsWith('~/')) {
    return path.join(os.homedir(), input.slice(2));
  }
  return path.resolve(input);
}

function looksLikePath(input: string): boolean {
  return input.startsWith('.') || input.startsWith('/') || input.startsWith('~');
}

function resolvePluginSource(input?: string): string {
  const candidate =
    input?.trim() ||
    (fs.existsSync(BUNDLED_PLUGIN_ROOT)
      ? BUNDLED_PLUGIN_ROOT
      : readCurrentPackageName() || DEFAULT_PLUGIN_SOURCE);
  // OpenClaw prefers a file or folder of that name to an npm package, and it does not run in
  // the folder that a relative one is relative to.
  const local = candidate.replace(/^file:(?!\/\/)/i, '');
  return looksLikePath(local) || fs.existsSync(path.resolve(local))
    ? resolveTildePath(local)
    : candidate;
}

function backupPath(filePath: string): string {
  let candidate = `${filePath}.bak`;
  let index = 1;
  while (fs.existsSync(candidate)) {
    candidate = `${filePath}.bak.${index}`;
    index += 1;
  }
  return candidate;
}

function archivePath(targetPath: string): string {
  let candidate = `${targetPath}.archived-for-plugin`;
  let index = 1;
  while (fs.existsSync(candidate)) {
    candidate = `${targetPath}.archived-for-plugin.${index}`;
    index += 1;
  }
  return candidate;
}

export function buildDefaultTags(projectName?: string): string[] {
  return buildDefaultProjectTags(projectName);
}

export function redactSensitiveValue(value: unknown): unknown {
  if (value === undefined || value === null || value === '') {
    return value;
  }
  return '<redacted>';
}

/** The API URL for a line of output. One with a sign-in or a query can hold a secret. */
const printableEndpoint = (endpoint: string): string =>
  /[@?#]/.test(endpoint) ? toBaseUrl(endpoint) : endpoint;

/** The keys that hold the API URL in the entries of OpenClaw. */
const ENDPOINT_KEYS: readonly string[] = ['endpoint', ...AUTOMEM_ENDPOINT_NAMES];

export function redactConfigForOutput(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => redactConfigForOutput(entry));
  }

  if (!isRecord(value)) {
    return value;
  }

  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      result[key] = redactSensitiveValue(entry);
      continue;
    }
    if (ENDPOINT_KEYS.includes(key) && typeof entry === 'string') {
      result[key] = printableEndpoint(entry);
      continue;
    }
    result[key] = redactConfigForOutput(entry);
  }
  return result;
}

/**
 * Resolve OpenClaw workspace directory.
 *
 * Priority:
 * 1. Explicit --workspace flag
 * 2. OPENCLAW_WORKSPACE or CLAWDBOT_WORKSPACE env var
 * 3. OpenClaw config file (agents.defaults.workspace or first agent workspace)
 * 4. Common default paths: ~/.openclaw/workspace, ~/clawd
 */
function resolveWorkspaceDir(explicit?: string): string | null {
  if (explicit) {
    return resolveTildePath(explicit);
  }

  const envWorkspace = process.env.OPENCLAW_WORKSPACE || process.env.CLAWDBOT_WORKSPACE;
  if (envWorkspace) {
    const resolved = resolveTildePath(envWorkspace);
    if (fs.existsSync(resolved)) {
      return resolved;
    }
  }

  const configWorkspace = readWorkspaceFromConfig();
  if (configWorkspace) {
    return configWorkspace;
  }

  const homeDir = os.homedir();
  const candidates = [
    path.join(homeDir, '.openclaw', 'workspace'),
    path.join(homeDir, 'clawd'),
    path.join(homeDir, '.clawdbot', 'workspace'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      const hasAgents = fs.existsSync(path.join(candidate, 'AGENTS.md'));
      const hasSoul = fs.existsSync(path.join(candidate, 'SOUL.md'));
      if (hasAgents || hasSoul) {
        return candidate;
      }
    }
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

function readWorkspaceFromConfig(): string | null {
  const homeDir = os.homedir();
  const configPaths = [
    path.join(homeDir, '.openclaw', 'openclaw.json'),
    path.join(homeDir, '.openclaw', 'config.json5'),
    path.join(homeDir, '.openclaw', 'config.json'),
    path.join(homeDir, '.clawdbot', 'config.json5'),
    path.join(homeDir, '.clawdbot', 'config.json'),
  ];

  for (const configPath of configPaths) {
    const config = readJsonFile(configPath);
    const agents = isRecord(config.agents) ? config.agents : undefined;
    const defaults = isRecord(agents?.defaults) ? agents.defaults : undefined;
    const defaultWorkspace =
      typeof defaults?.workspace === 'string' ? defaults.workspace : undefined;
    if (defaultWorkspace) {
      const resolved = resolveTildePath(defaultWorkspace);
      if (fs.existsSync(resolved)) {
        return resolved;
      }
    }

    const agentList = Array.isArray(agents?.list) ? agents.list : [];
    for (const agent of agentList) {
      if (!isRecord(agent) || typeof agent.workspace !== 'string') {
        continue;
      }
      const resolved = resolveTildePath(agent.workspace);
      if (fs.existsSync(resolved)) {
        return resolved;
      }
    }
  }

  return null;
}

const openClawConfigPath = () => path.join(os.homedir(), '.openclaw', 'openclaw.json');

const readOpenClawConfig = (): JsonObject => readJsonFileToWrite(openClawConfigPath());

/**
 * Remove old AGENTS.md AutoMem block if present from previous installs.
 */
export function cleanOldAgentsBlock(workspaceDir: string, options: OpenClawSetupOptions): boolean {
  const agentsPath = path.join(workspaceDir, 'AGENTS.md');
  if (!fs.existsSync(agentsPath)) {
    return false;
  }

  const content = fs.readFileSync(agentsPath, 'utf8');
  const scan = scanMarkedBlock(content, OPENCLAW_RULES_MARKERS);

  if (scan.absent) {
    return false;
  }

  if (!scan.paired) {
    // Stripping across a stray marker walks from a start to the *next* end and takes
    // the user's content in between with it. This is a best-effort cleanup of a legacy
    // block, so leave the file alone and say why rather than guessing at a repair.
    console.warn(
      `Warning: left ${agentsPath} untouched — ${describeMarkedBlockDefect(scan, OPENCLAW_RULES_MARKERS)}. ` +
        'Remove the stray marker by hand, then re-run.'
    );
    return false;
  }

  if (options.dryRun) {
    log('[DRY RUN] Would remove old AutoMem block from AGENTS.md', options.quiet);
    return true;
  }

  const backup = backupPath(agentsPath);
  fs.copyFileSync(agentsPath, backup);
  log(`Backup created: ${backup}`, options.quiet);

  const cleaned = `${stripMarkedBlock(content, OPENCLAW_RULES_MARKERS).replace(/\n+$/, '')}\n`;

  fs.writeFileSync(agentsPath, cleaned, 'utf8');
  log('Removed old AutoMem block from AGENTS.md', options.quiet);
  return true;
}

function ensureMemoryDir(workspaceDir: string | null, options: OpenClawSetupOptions): void {
  if (!workspaceDir) {
    return;
  }

  const memoryDir = path.join(workspaceDir, 'memory');
  if (fs.existsSync(memoryDir)) {
    log(`Exists: ${memoryDir}`, options.quiet);
    return;
  }

  if (options.dryRun) {
    log(`[DRY RUN] Would create ${memoryDir}/`, options.quiet);
    return;
  }

  fs.mkdirSync(memoryDir, { recursive: true });
  const gitkeepPath = path.join(memoryDir, '.gitkeep');
  if (!fs.existsSync(gitkeepPath)) {
    fs.writeFileSync(gitkeepPath, '', 'utf8');
  }
  log(`Created: ${memoryDir}/`, options.quiet);
}

function renderConfigEntryForOutput(label: string, entry: unknown, options: OpenClawSetupOptions) {
  log(`${label}: ${JSON.stringify(redactConfigForOutput(entry), null, 2)}`, options.quiet);
}

/** A non-blank string key, or undefined. */
function reusableKey(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function buildPluginConfigEntry(params: {
  existing?: Record<string, unknown>;
  endpoint: string;
  apiKey?: string;
  defaultTags: string[];
  startupProfile?: string;
}): Record<string, unknown> {
  const existing = isRecord(params.existing) ? params.existing : {};
  const existingConfig = isRecord(existing.config) ? existing.config : {};
  // The installed key is reused on a flagless re-run, but only when it was issued for
  // the endpoint being written. Without the pairing check, `--endpoint B` with no
  // --api-key kept A's key here and the plugin sent A's credential to B — the resolver
  // correctly returned undefined and this fallback put it straight back.
  const existingApiKey = sameEndpoint(
    typeof existingConfig.endpoint === 'string' ? existingConfig.endpoint : undefined,
    params.endpoint
  )
    ? reusableKey(existingConfig.apiKey)
    : undefined;
  const apiKey = params.apiKey?.trim() || existingApiKey;

  const config: Record<string, unknown> = {
    ...existingConfig,
    endpoint: params.endpoint,
    autoRecall: typeof existingConfig.autoRecall === 'boolean' ? existingConfig.autoRecall : true,
    ...(typeof existingConfig.autoRecallLimit === 'number' &&
    Number.isFinite(existingConfig.autoRecallLimit)
      ? { autoRecallLimit: existingConfig.autoRecallLimit }
      : {}),
    ...(typeof existingConfig.preferenceRecallLimit === 'number' &&
    Number.isFinite(existingConfig.preferenceRecallLimit)
      ? { preferenceRecallLimit: existingConfig.preferenceRecallLimit }
      : {}),
    ...(typeof existingConfig.contextRecallLimit === 'number' &&
    Number.isFinite(existingConfig.contextRecallLimit)
      ? { contextRecallLimit: existingConfig.contextRecallLimit }
      : {}),
    ...(typeof existingConfig.debugRecallLimit === 'number' &&
    Number.isFinite(existingConfig.debugRecallLimit)
      ? { debugRecallLimit: existingConfig.debugRecallLimit }
      : {}),
    ...(typeof existingConfig.contextRecallWindowDays === 'number' &&
    Number.isFinite(existingConfig.contextRecallWindowDays)
      ? { contextRecallWindowDays: existingConfig.contextRecallWindowDays }
      : {}),
    exposure:
      typeof existingConfig.exposure === 'string' && existingConfig.exposure.trim()
        ? existingConfig.exposure
        : 'dm-only',
    ...(params.defaultTags.length > 0 ? { defaultTags: params.defaultTags } : {}),
    ...(params.startupProfile ? { startupProfile: params.startupProfile } : {}),
  };
  // Explicit delete, not an omitted spread: `...existingConfig` above already copied
  // the old key forward, so leaving it out of the literal would not remove it.
  if (apiKey) config.apiKey = apiKey;
  else delete config.apiKey;

  return { ...existing, enabled: true, config };
}

export function buildSkillConfigEntry(params: {
  existing?: Record<string, unknown>;
  endpoint: string;
  apiKey?: string;
  defaultTags: string[];
}): Record<string, unknown> {
  const existing = isRecord(params.existing) ? params.existing : {};
  const existingEnv = isRecord(existing.env) ? existing.env : {};
  // Same pairing rule as the plugin entry; here the previously written endpoint lives
  // in the entry's own env block. Read under both supported names — an entry written
  // before the AUTOMEM_ENDPOINT → AUTOMEM_API_URL rename still names its endpoint, and
  // reading only the canonical one would call a matching pair unpaired and delete the
  // key out of a working authenticated install.
  const existingEndpoint = readEndpointFrom(existingEnv);
  // The credential can live in either of two places on disk, and both have to obey the
  // pairing. Pre-#77 installs wrote it *inside* this env block (`configureEnvVars` set
  // AUTOMEM_ENDPOINT and AUTOMEM_API_KEY into the same literal); the current shape is a
  // top-level `apiKey`. Guarding only the top-level field let the env copy ride along:
  // `...existingEnv` carried the old key forward while both endpoint names beside it
  // were rewritten to the new host.
  const existingApiKey = sameEndpoint(existingEndpoint, params.endpoint)
    ? (reusableKey(existing.apiKey) ?? readApiKeyFrom(existingEnv))
    : undefined;
  const apiKey = params.apiKey?.trim() || existingApiKey;

  const env: Record<string, unknown> = {
    ...existingEnv,
    AUTOMEM_API_URL: params.endpoint,
    // The spread carries a pre-rename AUTOMEM_ENDPOINT forward untouched, which would
    // leave it naming the *old* host after an endpoint change. Kept in sync when the
    // entry already uses it, never added when it does not — matching how install.ts
    // treats the same alias in .env.
    ...(typeof existingEnv.AUTOMEM_ENDPOINT === 'string'
      ? { AUTOMEM_ENDPOINT: params.endpoint }
      : {}),
    ...(params.defaultTags.length > 0
      ? { AUTOMEM_DEFAULT_TAGS: params.defaultTags.join(',') }
      : {}),
  };
  // Blank overrides, not deletes. Deleting clears the value the spread copied forward,
  // but this env block is layered over the host's own when the skill's curl commands
  // and the mcporter subprocess run — so an absent name lets a shell-exported key,
  // issued for a different endpoint, pass through to a server this entry just
  // repointed. Same boundary, and the same treatment, as the Grok and Hermes entries.
  if (apiKey) {
    // A resolved key lives in the top-level `apiKey` field, which is what OpenClaw maps
    // into the skill's environment; an env copy is only synced when the entry already
    // carried one, so the entry shape does not change.
    for (const name of AUTOMEM_API_KEY_NAMES) {
      if (Object.prototype.hasOwnProperty.call(env, name)) env[name] = apiKey;
    }
  } else {
    for (const name of AUTOMEM_API_KEY_NAMES) env[name] = '';
  }

  const entry: Record<string, unknown> = { ...existing, enabled: true, env };
  if (apiKey) entry.apiKey = apiKey;
  else delete entry.apiKey;
  return entry;
}

export function buildMcporterConfig(params: {
  existing?: Record<string, unknown>;
  serverPackage?: string;
}): Record<string, unknown> {
  const existing = isRecord(params.existing) ? params.existing : {};
  const existingServers = isRecord(existing.mcpServers) ? existing.mcpServers : {};
  const serverPackage = params.serverPackage || AUTOMEM_NPX_PACKAGE;

  return {
    ...existing,
    mcpServers: {
      ...existingServers,
      automem: {
        description: 'AutoMem memory service',
        command: 'npx',
        args: ['-y', serverPackage],
      },
    },
    imports: Array.isArray(existing.imports) ? existing.imports : [],
  };
}

function disablePluginEntry(existing?: Record<string, unknown>): Record<string, unknown> {
  const next = isRecord(existing) ? { ...existing } : {};
  next.enabled = false;
  return next;
}

function disableSkillEntry(existing?: Record<string, unknown>): Record<string, unknown> {
  const next = isRecord(existing) ? { ...existing } : {};
  next.enabled = false;
  return next;
}

export function enablePluginsCommand(config: JsonObject): void {
  const commands = isRecord(config.commands) ? { ...config.commands } : {};
  commands.plugins = true;
  config.commands = commands as JsonValue;
}

export function allowPluginWhenAllowlistExists(config: JsonObject, pluginId: string): void {
  const plugins = isRecord(config.plugins) ? { ...config.plugins } : {};
  const allow = Array.isArray(plugins.allow)
    ? plugins.allow.filter(
        (entry): entry is string => typeof entry === 'string' && entry.trim().length > 0
      )
    : [];

  if (allow.length === 0 || allow.includes(pluginId)) {
    if (plugins.allow) {
      config.plugins = plugins as JsonValue;
    }
    return;
  }

  plugins.allow = [...allow, pluginId];
  config.plugins = plugins as JsonValue;
}

export function allowAutoMemTools(config: JsonObject): void {
  const tools = isRecord(config.tools) ? { ...config.tools } : {};
  const allow = Array.isArray(tools.allow)
    ? tools.allow.filter(
        (entry): entry is string => typeof entry === 'string' && entry.trim().length > 0
      )
    : [];
  const alsoAllow = Array.isArray(tools.alsoAllow)
    ? tools.alsoAllow.filter(
        (entry): entry is string => typeof entry === 'string' && entry.trim().length > 0
      )
    : [];
  const normalizedAutoMemTools = new Set(OPENCLAW_TOOL_NAMES);
  const legacyAutoMemOnlyAllow =
    allow.length > 0 &&
    allow.every((entry) =>
      normalizedAutoMemTools.has(entry as (typeof OPENCLAW_TOOL_NAMES)[number])
    );

  if (allow.length > 0 && !legacyAutoMemOnlyAllow) {
    const nextAllow = [...allow];
    for (const toolName of OPENCLAW_TOOL_NAMES) {
      if (!nextAllow.includes(toolName)) {
        nextAllow.push(toolName);
      }
    }
    tools.allow = nextAllow;
    config.tools = tools as JsonValue;
    return;
  }

  const nextAlsoAllow = [...alsoAllow];
  for (const toolName of OPENCLAW_TOOL_NAMES) {
    if (!nextAlsoAllow.includes(toolName)) {
      nextAlsoAllow.push(toolName);
    }
  }

  tools.alsoAllow = nextAlsoAllow;
  if (legacyAutoMemOnlyAllow || allow.length === 0) {
    delete tools.allow;
  }
  config.tools = tools as JsonValue;
}

function readAgentDefaults(config: JsonObject): JsonObject {
  const agents = isRecord(config.agents) ? { ...config.agents } : {};
  const defaults = isRecord(agents.defaults) ? { ...agents.defaults } : {};
  agents.defaults = defaults as JsonValue;
  config.agents = agents as JsonValue;
  return defaults as JsonObject;
}

export function hasExplicitSkipBootstrap(config: JsonObject): boolean {
  const agents = isRecord(config.agents) ? config.agents : undefined;
  const defaults = isRecord(agents?.defaults) ? agents.defaults : undefined;
  return typeof defaults?.skipBootstrap === 'boolean';
}

export function enableSkipBootstrap(config: JsonObject): void {
  const defaults = readAgentDefaults(config);
  defaults.skipBootstrap = true;
}

export function hasOnboardingArtifacts(workspaceDir: string | null): boolean {
  if (!workspaceDir || !fs.existsSync(workspaceDir)) {
    return false;
  }

  return OPENCLAW_ONBOARDING_ARTIFACTS.some((name) => fs.existsSync(path.join(workspaceDir, name)));
}

export function isFreshOnboardingTarget(config: JsonObject, workspaceDir: string | null): boolean {
  if (hasExplicitSkipBootstrap(config)) {
    return false;
  }

  return !hasOnboardingArtifacts(workspaceDir);
}

export async function probeBootstrapBypass(
  client: BootstrapProbeClient
): Promise<BootstrapBypassProbeResult> {
  const health = await client.checkHealth();
  if (health.status !== 'healthy') {
    return {
      shouldSkipBootstrap: false,
      reason: 'AutoMem is unavailable or unhealthy; leaving bootstrap enabled.',
      healthStatus: 'error',
    };
  }

  try {
    const recall = await client.recallMemory({
      limit: 1,
      sort: 'time_desc',
      format: 'detailed',
    });

    const memoryCount = recall.count ?? recall.results?.length ?? 0;
    if (memoryCount > 0) {
      return {
        shouldSkipBootstrap: true,
        reason: 'AutoMem already has memory for this user; skipping bootstrap.',
        healthStatus: 'healthy',
        memoryCount,
      };
    }

    return {
      shouldSkipBootstrap: false,
      reason: 'AutoMem is reachable but empty; leaving bootstrap enabled.',
      healthStatus: 'healthy',
      memoryCount,
    };
  } catch (error) {
    return {
      shouldSkipBootstrap: false,
      reason: `AutoMem recall probe failed; leaving bootstrap enabled. ${String(error)}`,
      healthStatus: 'healthy',
      memoryCount: 0,
    };
  }
}

export async function hydrateStartupProfile(
  client: BootstrapProbeClient
): Promise<string | undefined> {
  try {
    const recall = await client.recallMemory({
      query: 'user name timezone preferred name work style personality tone ongoing context',
      limit: 5,
      sort: 'time_desc',
      format: 'detailed',
    });

    return buildStartupProfileFromResults(recall.results || [], { maxEntries: 4 });
  } catch {
    return undefined;
  }
}

function installSkillTemplate(params: {
  templateName: string;
  scope: OpenClawSetupScope;
  workspaceDir: string | null;
  options: OpenClawSetupOptions;
}) {
  const sourcePath = path.join(TEMPLATE_ROOT, params.templateName, 'SKILL.md');
  if (!fs.existsSync(sourcePath)) {
    fail(`Skill template not found: ${sourcePath}`);
  }

  const targetPath =
    params.scope === 'workspace'
      ? path.join(params.workspaceDir || '', 'skills', OPENCLAW_PLUGIN_ID, 'SKILL.md')
      : path.join(os.homedir(), '.openclaw', 'skills', OPENCLAW_PLUGIN_ID, 'SKILL.md');

  if (params.scope === 'workspace' && !params.workspaceDir) {
    throw new InstallError(NO_WORKSPACE);
  }

  const content = fs.readFileSync(sourcePath, 'utf8');
  writeFileWithBackup(targetPath, content, params.options);
}

function archiveSkillOverride(targetPath: string, options: OpenClawSetupOptions): string | null {
  if (!fs.existsSync(targetPath)) {
    return null;
  }

  const archived = archivePath(targetPath);
  if (options.dryRun) {
    log(`[DRY RUN] Would archive ${targetPath} -> ${archived}`, options.quiet);
    return archived;
  }

  fs.renameSync(targetPath, archived);
  log(`Archived ${targetPath} -> ${archived}`, options.quiet);
  return archived;
}

function archiveLegacySkillOverrides(
  workspaceDir: string | null,
  options: OpenClawSetupOptions
): string[] {
  const archived: string[] = [];
  const sharedSkillDir = path.join(os.homedir(), '.openclaw', 'skills', OPENCLAW_PLUGIN_ID);
  const workspaceSkillDir = workspaceDir
    ? path.join(workspaceDir, 'skills', OPENCLAW_PLUGIN_ID)
    : null;

  const sharedArchived = archiveSkillOverride(sharedSkillDir, options);
  if (sharedArchived) {
    archived.push(sharedArchived);
  }

  if (workspaceSkillDir) {
    const workspaceArchived = archiveSkillOverride(workspaceSkillDir, options);
    if (workspaceArchived) {
      archived.push(workspaceArchived);
    }
  }

  return archived;
}

const PLUGIN_SOURCE_WORD = 'YOUR_PLUGIN_SOURCE';

/** A plugin source for the preview. A URL can hold a token, so only a safe part is shown. */
function printablePluginSource(source: string): string {
  if (source.includes('://')) {
    try {
      const url = new URL(source);
      return `${url.protocol}//${url.host}${url.pathname}`;
    } catch {
      return PLUGIN_SOURCE_WORD;
    }
  }
  const npmSpec = /^(@[\w.~-]+\/)?[\w.~-]+(@[\w.~^<>=*+ -]+)?$/;
  return path.isAbsolute(source) || npmSpec.test(source) ? shellWord(source) : PLUGIN_SOURCE_WORD;
}

const ACCEPT_CAPABILITIES = '--accept-capabilities';

/**
 * Whether this OpenClaw wants the user to approve what a plugin may do. It cannot ask in the
 * guided installer or a script, and refuses the install there. Running this setup counts as the
 * approval, so the flag is always passed. An older OpenClaw refuses a flag that it does not know.
 */
function knowsAcceptCapabilities(timeoutMs: number): boolean {
  const { stdout } = defaultPluginCommand('openclaw', ['plugins', 'install', '--help'], {
    timeoutMs: Math.min(timeoutMs, 20_000),
  });
  return stdout.includes(ACCEPT_CAPABILITIES);
}

function installOpenClawPlugin(pluginSource: string, options: OpenClawSetupOptions) {
  if (options.dryRun) {
    log(
      `[DRY RUN] Would run: openclaw plugins install ${printablePluginSource(pluginSource)} --force`,
      options.quiet
    );
    // A preview never starts OpenClaw, so it cannot tell.
    log(`[DRY RUN] Would add ${ACCEPT_CAPABILITIES} if this OpenClaw knows it`, options.quiet);
    return;
  }

  const timeout = options.timeoutMs ?? 120_000;
  const flags = ['--force'];
  if (knowsAcceptCapabilities(timeout)) {
    flags.push(ACCEPT_CAPABILITIES);
    log('Approving in OpenClaw what the plugin declares, such as its tools.', options.quiet);
  }
  try {
    withHostCommandOptions((host) =>
      execFileSync('openclaw', ['plugins', 'install', pluginSource, ...flags], {
        ...host,
        stdio: options.quiet ? 'ignore' : 'inherit',
        timeout,
      })
    );
  } catch (error) {
    const err = error as NodeJS.ErrnoException & {
      killed?: boolean;
      signal?: string;
      status?: number;
    };
    if (err.killed || err.signal || err.code === 'ETIMEDOUT') {
      throw new InstallError(`OpenClaw plugin install timed out after ${timeout} ms.`);
    }
    if (err.code === 'ENOENT') {
      throw new InstallError(
        'OpenClaw CLI not found on PATH. Install OpenClaw before using --mode plugin.'
      );
    }
    // Not what Node says: that repeats the command, and a plugin source can hold a token.
    throw new InstallError(
      `Failed to install the OpenClaw plugin (${err.status === undefined ? err.code : `exit ${err.status}`}).`
    );
  }
}

/**
 * Let the plugin read the conversation where OpenClaw blocks its recall hook. A newer OpenClaw
 * grants this with the approval of the plugin, and an older one only with this setting. OpenClaw is
 * asked first, because one that does not know the setting could refuse the whole config. It gives
 * the same answer when the user has set `false`, which stays.
 *
 * @returns what the user has to know when automatic recall is, or may be, still blocked
 */
function allowConversationAccess(options: OpenClawSetupOptions): string | undefined {
  const { plugins } = readOpenClawConfig();
  const entries = isRecord(plugins) && isRecord(plugins.entries) ? plugins.entries : {};
  const entry = entries[OPENCLAW_PLUGIN_ID];
  const hooks = isRecord(entry) && isRecord(entry.hooks) ? entry.hooks : {};
  if (hooks.allowConversationAccess !== undefined) return;

  const setting = `plugins.entries.${OPENCLAW_PLUGIN_ID}.hooks.allowConversationAccess`;
  const timeoutMs = Math.min(options.timeoutMs ?? 20_000, 20_000);
  const inspect = ['plugins', 'inspect', OPENCLAW_PLUGIN_ID, '--runtime', '--json'];
  const { code: inspected, stdout } = defaultPluginCommand('openclaw', inspect, { timeoutMs });
  if (inspected !== 0) {
    return (
      'Could not check whether OpenClaw allows automatic recall. If nothing is recalled, run ' +
      `"openclaw plugins inspect ${OPENCLAW_PLUGIN_ID} --runtime" to see whether it blocks the hook.`
    );
  }
  if (!stdout.includes(`${setting}=true`)) return;

  const { code } = defaultPluginCommand('openclaw', ['config', 'set', setting, 'true'], {
    timeoutMs,
  });
  if (code !== 0) {
    return `OpenClaw blocks automatic recall. To allow it, run "openclaw config set ${setting} true" and restart the gateway.`;
  }
  log('Allowed the plugin to read the conversation, which automatic recall needs.', options.quiet);
}

export function disableBuiltInMemorySlot(config: JsonObject) {
  const plugins = isRecord(config.plugins) ? { ...config.plugins } : {};
  const slots = isRecord(plugins.slots) ? { ...plugins.slots } : {};
  slots.memory = 'none';
  plugins.slots = slots as JsonValue;
  config.plugins = plugins as JsonValue;
}

export function disableSessionMemoryHook(config: JsonObject) {
  const hooks = isRecord(config.hooks) ? { ...config.hooks } : {};
  const internal = isRecord(hooks.internal) ? { ...hooks.internal } : {};
  const entries = isRecord(internal.entries) ? { ...internal.entries } : {};
  const sessionMemory = isRecord(entries['session-memory']) ? { ...entries['session-memory'] } : {};
  sessionMemory.enabled = false;
  entries['session-memory'] = sessionMemory as JsonValue;
  internal.entries = entries as JsonValue;
  hooks.internal = internal as JsonValue;
  config.hooks = hooks as JsonValue;
}

export function disableMemoryCoreDreaming(config: JsonObject) {
  const plugins = isRecord(config.plugins) ? { ...config.plugins } : {};
  const entries = isRecord(plugins.entries) ? { ...plugins.entries } : {};
  const memoryCoreEntry = isRecord(entries['memory-core']) ? { ...entries['memory-core'] } : {};
  const memoryCoreConfig = isRecord(memoryCoreEntry.config) ? { ...memoryCoreEntry.config } : {};
  const dreaming = isRecord(memoryCoreConfig.dreaming) ? { ...memoryCoreConfig.dreaming } : {};
  dreaming.enabled = false;
  memoryCoreConfig.dreaming = dreaming as JsonValue;
  memoryCoreEntry.config = memoryCoreConfig as JsonValue;
  entries['memory-core'] = memoryCoreEntry as JsonValue;
  plugins.entries = entries as JsonValue;
  config.plugins = plugins as JsonValue;
}

export function replaceOpenClawMemorySystem(config: JsonObject, options: OpenClawSetupOptions) {
  disableBuiltInMemorySlot(config);
  disableSessionMemoryHook(config);
  disableMemoryCoreDreaming(config);
  log(
    'Configured OpenClaw to replace the built-in memory layer: plugins.slots.memory="none", session-memory hook disabled, dreaming disabled.',
    options.quiet
  );
}

function resolveMcporterConfigPath(scope: OpenClawSetupScope, workspaceDir: string | null): string {
  if (scope === 'shared') {
    return path.join(os.homedir(), '.mcporter', 'mcporter.json');
  }
  if (!workspaceDir) {
    throw new InstallError(NO_WORKSPACE);
  }
  return path.join(workspaceDir, 'config', 'mcporter.json');
}

function updateOpenClawConfig(
  config: JsonObject,
  configPath: string,
  options: OpenClawSetupOptions
) {
  writeJsonFileWithBackup(configPath, config, options);
}

async function applyPluginMode(params: {
  config: JsonObject;
  configPath: string;
  workspaceDir: string | null;
  options: OpenClawSetupOptions;
  endpoint: string;
  apiKey?: string;
  defaultTags: string[];
}): Promise<string | undefined> {
  installOpenClawPlugin(resolvePluginSource(params.options.pluginSource), params.options);
  // OpenClaw writes its record of the install to the same file.
  const config = params.options.dryRun ? params.config : readOpenClawConfig();
  archiveLegacySkillOverrides(params.workspaceDir, params.options);
  const client = new AutoMemClient({
    endpoint: params.endpoint,
    ...(params.apiKey ? { apiKey: params.apiKey } : {}),
  });
  let startupProfile: string | undefined;

  const plugins = isRecord(config.plugins) ? { ...config.plugins } : {};
  const pluginEntries = isRecord(plugins.entries) ? { ...plugins.entries } : {};
  const existingPluginEntry = isRecord(pluginEntries[OPENCLAW_PLUGIN_ID])
    ? (pluginEntries[OPENCLAW_PLUGIN_ID] as Record<string, unknown>)
    : undefined;

  if (hasExplicitSkipBootstrap(config)) {
    log('Preserving existing agents.defaults.skipBootstrap setting.', params.options.quiet);
  } else if (isFreshOnboardingTarget(config, params.workspaceDir)) {
    const probe = await probeBootstrapBypass(client);

    if (probe.shouldSkipBootstrap) {
      enableSkipBootstrap(config);
      startupProfile = await hydrateStartupProfile(client);
      if (startupProfile) {
        log(
          'Hydrated startup profile from AutoMem for the first OpenClaw turn.',
          params.options.quiet
        );
      }
      log(
        `${probe.reason}${probe.memoryCount ? ` (${probe.memoryCount} memory found in probe)` : ''}`,
        params.options.quiet
      );
    } else {
      log(probe.reason, params.options.quiet);
    }
  } else {
    log(
      'Existing OpenClaw onboarding files were found; leaving bootstrap settings unchanged.',
      params.options.quiet
    );
  }

  pluginEntries[OPENCLAW_PLUGIN_ID] = buildPluginConfigEntry({
    existing: existingPluginEntry,
    endpoint: params.endpoint,
    apiKey: params.apiKey,
    defaultTags: params.defaultTags,
    startupProfile,
  }) as JsonValue;
  plugins.entries = pluginEntries as JsonValue;
  config.plugins = plugins as JsonValue;
  allowPluginWhenAllowlistExists(config, OPENCLAW_PLUGIN_ID);
  allowAutoMemTools(config);
  enablePluginsCommand(config);
  if (params.options.replaceMemory) {
    replaceOpenClawMemorySystem(config, params.options);
  }

  const skills = isRecord(config.skills) ? { ...config.skills } : {};
  const skillEntries = isRecord(skills.entries) ? { ...skills.entries } : {};
  const existingSkillEntry = isRecord(skillEntries[OPENCLAW_PLUGIN_ID])
    ? (skillEntries[OPENCLAW_PLUGIN_ID] as Record<string, unknown>)
    : undefined;
  if (existingSkillEntry) {
    skillEntries[OPENCLAW_PLUGIN_ID] = disableSkillEntry(existingSkillEntry) as JsonValue;
    skills.entries = skillEntries as JsonValue;
    config.skills = skills as JsonValue;
  }

  if (params.options.dryRun) {
    renderConfigEntryForOutput(
      '[DRY RUN] plugins.entries.automem',
      pluginEntries[OPENCLAW_PLUGIN_ID],
      params.options
    );
  }

  updateOpenClawConfig(config, params.configPath, params.options);
  // Only now, because the plugin adds its hook once it has the address of the server.
  return params.options.dryRun ? undefined : allowConversationAccess(params.options);
}

function applySkillMode(params: {
  config: JsonObject;
  configPath: string;
  workspaceDir: string | null;
  options: OpenClawSetupOptions;
  endpoint: string;
  apiKey?: string;
  defaultTags: string[];
  templateName: 'skill-mcp' | 'skill-legacy';
}) {
  installSkillTemplate({
    templateName: params.templateName,
    scope: params.options.scope,
    workspaceDir: params.workspaceDir,
    options: params.options,
  });

  const skills = isRecord(params.config.skills) ? { ...params.config.skills } : {};
  const skillEntries = isRecord(skills.entries) ? { ...skills.entries } : {};
  const existingSkillEntry = isRecord(skillEntries[OPENCLAW_PLUGIN_ID])
    ? (skillEntries[OPENCLAW_PLUGIN_ID] as Record<string, unknown>)
    : undefined;
  skillEntries[OPENCLAW_PLUGIN_ID] = buildSkillConfigEntry({
    existing: existingSkillEntry,
    endpoint: params.endpoint,
    apiKey: params.apiKey,
    defaultTags: params.defaultTags,
  }) as JsonValue;
  skills.entries = skillEntries as JsonValue;
  params.config.skills = skills as JsonValue;

  const plugins = isRecord(params.config.plugins) ? { ...params.config.plugins } : {};
  const pluginEntries = isRecord(plugins.entries) ? { ...plugins.entries } : {};
  const existingPluginEntry = isRecord(pluginEntries[OPENCLAW_PLUGIN_ID])
    ? (pluginEntries[OPENCLAW_PLUGIN_ID] as Record<string, unknown>)
    : undefined;
  if (existingPluginEntry) {
    pluginEntries[OPENCLAW_PLUGIN_ID] = disablePluginEntry(existingPluginEntry) as JsonValue;
    plugins.entries = pluginEntries as JsonValue;
    params.config.plugins = plugins as JsonValue;
  }

  if (params.options.dryRun) {
    renderConfigEntryForOutput(
      '[DRY RUN] skills.entries.automem',
      skillEntries[OPENCLAW_PLUGIN_ID],
      params.options
    );
  }

  updateOpenClawConfig(params.config, params.configPath, params.options);
}

function applyMcpMode(params: {
  config: JsonObject;
  configPath: string;
  workspaceDir: string | null;
  options: OpenClawSetupOptions;
  endpoint: string;
  apiKey?: string;
  defaultTags: string[];
}) {
  applySkillMode({
    ...params,
    templateName: 'skill-mcp',
  });

  const mcporterPath = resolveMcporterConfigPath(params.options.scope, params.workspaceDir);
  const currentMcporterConfig = readJsonFileToWrite(mcporterPath);
  const nextMcporterConfig = buildMcporterConfig({ existing: currentMcporterConfig });

  if (params.options.dryRun) {
    renderConfigEntryForOutput('[DRY RUN] mcporter.json', nextMcporterConfig, params.options);
  }

  writeJsonFileWithBackup(mcporterPath, nextMcporterConfig as JsonObject, params.options);
}

function resolveModeSummary(mode: OpenClawSetupMode): string {
  switch (mode) {
    case 'plugin':
      return 'lean native OpenClaw plugin with typed tools and auto-recall hook';
    case 'mcp':
      return 'workspace skill plus mcporter stdio server';
    case 'skill':
      return 'legacy curl-based skill';
  }
}

function resolveEndpoint(options: OpenClawSetupOptions): string {
  return (
    options.endpoint?.trim() ||
    process.env.AUTOMEM_API_URL ||
    process.env.AUTOMEM_ENDPOINT ||
    DEFAULT_AUTOMEM_API_URL
  );
}

// A key belongs to the endpoint it was issued for: an exported key with an exported
// endpoint must not follow `--endpoint <other>` to a different host. The *stored* half
// is enforced in buildPluginConfigEntry/buildSkillConfigEntry instead, because the
// previously written endpoint lives in the config entry those functions already read.
export function resolveApiKey(options: OpenClawSetupOptions, endpoint: string): string | undefined {
  return resolveInheritedApiKey({ endpoint, explicitKey: options.apiKey });
}

/** @returns what this run found that the user has to know of, also when it is quiet */
export async function applyOpenClawSetup(cliOptions: OpenClawSetupOptions): Promise<string[]> {
  assertEndpointFlag(cliOptions.endpoint);
  const projectName = cliOptions.projectName ?? detectProjectName();
  const endpoint = resolveEndpoint(cliOptions);
  const apiKey = resolveApiKey(cliOptions, endpoint);
  const defaultTags = buildDefaultTags(projectName);
  // First, because the search for a workspace also looks into this file.
  const configPath = openClawConfigPath();
  const config = readOpenClawConfig();
  const workspaceDir = resolveWorkspaceDir(cliOptions.workspace);
  const requiresWorkspace = cliOptions.mode !== 'plugin' || cliOptions.scope === 'workspace';

  if (requiresWorkspace && !workspaceDir) {
    throw new InstallError(NO_WORKSPACE);
  }

  if (cliOptions.mode === 'mcp') {
    // Before anything is written.
    readJsonFileToWrite(resolveMcporterConfigPath(cliOptions.scope, workspaceDir));
  }

  log(`Setting up OpenClaw AutoMem for ${projectName}`, cliOptions.quiet);
  log(`Mode: ${cliOptions.mode} (${resolveModeSummary(cliOptions.mode)})`, cliOptions.quiet);
  const workspaceSource = cliOptions.workspace
    ? '(from --workspace)'
    : process.env.OPENCLAW_WORKSPACE || process.env.CLAWDBOT_WORKSPACE
      ? '(from env)'
      : workspaceDir
        ? '(auto-detected, override with --workspace <path>)'
        : '';
  log(
    `Workspace: ${workspaceDir || '(not required for this run)'}${workspaceSource ? ' ' + workspaceSource : ''}`,
    cliOptions.quiet
  );
  if (cliOptions.mode !== 'plugin') {
    log(`Scope: ${cliOptions.scope}`, cliOptions.quiet);
  }
  log(`Endpoint: ${printableEndpoint(endpoint)}`, cliOptions.quiet);
  log(
    `Default store tags: ${defaultTags.length > 0 ? defaultTags.join(', ') : '(none - semantic recall only)'}`,
    cliOptions.quiet
  );
  if (cliOptions.replaceMemory) {
    log('Memory mode: replace built-in OpenClaw memory with AutoMem', cliOptions.quiet);
  }

  const notes: string[] = [];
  if (cliOptions.mode === 'plugin') {
    const note = await applyPluginMode({
      config,
      configPath,
      workspaceDir,
      options: cliOptions,
      endpoint,
      apiKey,
      defaultTags,
    });
    if (note) notes.push(note);
  } else if (cliOptions.mode === 'mcp') {
    applyMcpMode({
      config,
      configPath,
      workspaceDir,
      options: cliOptions,
      endpoint,
      apiKey,
      defaultTags,
    });
  } else {
    applySkillMode({
      config,
      configPath,
      workspaceDir,
      options: cliOptions,
      endpoint,
      apiKey,
      defaultTags,
      templateName: 'skill-legacy',
    });
  }

  ensureMemoryDir(workspaceDir, cliOptions);

  if (workspaceDir) {
    cleanOldAgentsBlock(workspaceDir, cliOptions);
  }

  if (cliOptions.dryRun) {
    log('\nDry run: no files were changed.', cliOptions.quiet);
    return notes;
  }
  log(
    renderFinish({
      title: 'OpenClaw is set up. To finish:',
      steps: [
        ...(cliOptions.mode === 'plugin' ? [{ text: 'Restart the OpenClaw gateway.' }] : []),
        FIRST_RECALL_STEP,
      ],
      notes,
      guides: [{ label: 'OpenClaw', url: CLIENT_GUIDES.openclaw }],
    }),
    cliOptions.quiet
  );
  return notes;
}

export function parseArgs(args: string[]): OpenClawSetupOptions {
  const options: OpenClawSetupOptions = {
    mode: 'plugin',
    scope: 'workspace',
  };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    switch (arg) {
      case '--workspace':
        if (i + 1 >= args.length) {
          fail('Error: --workspace requires a path');
        }
        options.workspace = args[++i];
        break;
      case '--name':
        if (i + 1 >= args.length) {
          fail('Error: --name requires a value');
        }
        options.projectName = args[++i];
        break;
      case '--endpoint':
        if (i + 1 >= args.length) {
          fail('Error: --endpoint requires a URL');
        }
        options.endpoint = args[++i];
        break;
      case '--api-key':
        if (i + 1 >= args.length) {
          fail('Error: --api-key requires a value');
        }
        options.apiKey = args[++i];
        break;
      case '--mode': {
        if (i + 1 >= args.length) {
          fail('Error: --mode requires plugin, mcp, or skill');
        }
        const modeValue = args[++i];
        if (modeValue !== 'plugin' && modeValue !== 'mcp' && modeValue !== 'skill') {
          fail(`Error: invalid --mode "${modeValue}". Use plugin, mcp, or skill.`);
        }
        options.mode = modeValue;
        break;
      }
      case '--scope': {
        if (i + 1 >= args.length) {
          fail('Error: --scope requires workspace or shared');
        }
        const scopeValue = args[++i];
        if (scopeValue !== 'workspace' && scopeValue !== 'shared') {
          fail(`Error: invalid --scope "${scopeValue}". Use workspace or shared.`);
        }
        options.scope = scopeValue;
        break;
      }
      case '--plugin-source':
        if (i + 1 >= args.length) {
          fail('Error: --plugin-source requires an npm spec or path');
        }
        options.pluginSource = args[++i];
        break;
      case '--replace-memory':
        options.replaceMemory = true;
        break;
      case '--dry-run':
        options.dryRun = true;
        break;
      case '--yes':
      case '-y':
        options.skipPrompts = true;
        break;
      case '--quiet':
        options.quiet = true;
        break;
      default:
        break;
    }
  }

  return options;
}

/** The files that can hold a key and that a run with these options may back up. */
function configFilesOf(options: OpenClawSetupOptions): string[] {
  const files = [openClawConfigPath()];
  if (options.mode !== 'mcp') return files;
  const workspaceDir = options.scope === 'shared' ? null : resolveWorkspaceDir(options.workspace);
  // Without a workspace the setup itself stops, and says so.
  if (options.scope !== 'shared' && !workspaceDir) return files;
  return [...files, resolveMcporterConfigPath(options.scope, workspaceDir)];
}

/** What the setup would add to the files of OpenClaw, for a user who adds it by hand. */
function stepsByHand(options: OpenClawSetupOptions): string {
  const endpoint = resolveEndpoint(options);
  const params = {
    endpoint: printableEndpoint(endpoint),
    apiKey: resolveApiKey(options, endpoint) && 'YOUR_KEY_HERE',
    defaultTags: buildDefaultTags(options.projectName ?? detectProjectName()),
  };
  const config: JsonObject = {};
  const steps: string[] = [];
  if (options.mode === 'plugin') {
    steps.push(
      `Run  openclaw plugins install ${options.pluginSource ? PLUGIN_SOURCE_WORD : shellWord(resolvePluginSource())}`
    );
    config.plugins = { entries: { automem: buildPluginConfigEntry(params) } } as JsonValue;
    allowAutoMemTools(config);
    enablePluginsCommand(config);
    if (options.replaceMemory) replaceOpenClawMemorySystem(config, { ...options, quiet: true });
  } else {
    const template = options.mode === 'mcp' ? 'skill-mcp' : 'skill-legacy';
    steps.push(
      `Copy ${path.join(TEMPLATE_ROOT, template, 'SKILL.md')} to skills/${OPENCLAW_PLUGIN_ID}/SKILL.md in the ${options.scope === 'shared' ? 'folder ~/.openclaw' : 'OpenClaw workspace'}`
    );
    config.skills = { entries: { automem: buildSkillConfigEntry(params) } } as JsonValue;
  }
  steps.push(`Add this to ${openClawConfigPath()}:\n${JSON.stringify(config, null, 2)}`);
  if (options.mode === 'mcp') {
    const { mcpServers } = buildMcporterConfig({});
    steps.push(`Add this to mcporter.json:\n${JSON.stringify({ mcpServers }, null, 2)}`);
  }
  return [
    'Write the file as JSON and run this command again. Or keep it as it is, and set AutoMem up by hand:',
    ...steps.map((step, index) => `${index + 1}. ${step}`),
  ].join('\n');
}

export async function runOpenClawSetup(args: string[] = []): Promise<void> {
  let options: OpenClawSetupOptions | undefined;
  try {
    refuseConnectionFlags(args, 'openclaw');
    const parsed = parseArgs(args);
    options = parsed;
    assertEndpointFlag(parsed.endpoint);
    // Before the files are looked up, which reads this one too.
    readOpenClawConfig();
    await withBackupNote(configFilesOf(parsed), () => applyOpenClawSetup(parsed));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    if (options && error instanceof UnreadableConfigError) console.error(stepsByHand(options));
    process.exit(1);
  }
}
