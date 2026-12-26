import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { CLAUDE_CODE_PLUGIN_REF, claudeFolder, claudePluginEnabled } from './claude-plugin.js';
import {
  CLAUDE_CODE_REMOTE_PLUGIN_REF,
  claudeUserConfigPath,
  readUserServers,
  remoteMemoryProject,
  uncheckedServersNote,
  usesOwnHeadersFile,
} from './claude-remote.js';
import { refuseConnectionFlags } from './connection-input.js';
import { withBackupNote } from './host-toolkit.js';
import { InstallError } from './install-error.js';
import { findKeptRemote, keptRemotePlugin, type KeptRemote } from './kept-remote.js';
import { readOwnedEntry } from './ownership.js';
import { AUTOMEM_NPX_COMMAND } from './templates.js';

interface ClaudeCodeSetupOptions {
  targetDir?: string;
  dryRun?: boolean;
  yes?: boolean;
  quiet?: boolean;
  profile?: 'silent' | 'nudged';
  /**
   * The server is an MCP bridge, so the tool that deletes memories is not pre-approved, and
   * an earlier approval goes. By default, whether Claude Code has a bridge connection that
   * the installer set up.
   */
  remote?: boolean;
}

/** `keepsDeletePrompt`: do not add the approval of deletion, but leave one that is there. */
type SettingsMerge = ClaudeCodeSetupOptions & { keepsDeletePrompt?: boolean };

const TEMPLATE_ROOT = path.resolve(
  fileURLToPath(new URL('../../templates/claude-code', import.meta.url))
);
const DEFAULT_SETTINGS_TEMPLATE = 'settings.json';
const STOP_NUDGE_SETTINGS_TEMPLATE = 'settings.stop-nudge.json';
const HOOK_SCRIPTS = [
  'automem-session-start.sh',
  'automem-stop-nudge.sh',
  'automem-track-store.sh',
];

// Files earlier installer versions wrote under ~/.claude that the current
// template no longer ships. Re-running the installer deletes them (they are
// installer-owned: every install overwrote them wholesale, so user edits were
// never preserved anyway). smart-notify.sh is deliberately absent — it was
// never a retired hook, so a user-registered copy stays untouched. Uninstall
// removes the same set plus the current HOOK_SCRIPTS.
export const RETIRED_FILES: ReadonlyArray<string> = [
  'hooks/capture-build-result.sh',
  'hooks/capture-test-pattern.sh',
  'hooks/capture-deployment.sh',
  'hooks/session-memory.sh',
  'scripts/queue-cleanup.sh',
  'scripts/process-session-memory.py',
  'scripts/python-command.sh',
  'scripts/memory-filters.json',
];

// Everything the installer owns on disk (relative to ~/.claude), for uninstall.
export function automemOwnedFiles(): string[] {
  return [...HOOK_SCRIPTS.map((name) => `hooks/${name}`), ...RETIRED_FILES];
}

function log(message: string, quiet?: boolean) {
  if (!quiet) {
    console.log(message);
  }
}

function backupPath(filePath: string): string {
  let candidate = `${filePath}.bak`;
  let counter = 1;
  while (fs.existsSync(candidate)) {
    candidate = `${filePath}.bak.${counter}`;
    counter += 1;
  }
  return candidate;
}

function writeFileWithBackup(targetPath: string, content: string, options: ClaudeCodeSetupOptions) {
  if (options.dryRun) {
    log(`dry-run: would write ${targetPath}`, options.quiet);
    return;
  }

  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });

  if (fs.existsSync(targetPath)) {
    const current = fs.readFileSync(targetPath, 'utf8');
    if (current === content) {
      return;
    }
    const backup = backupPath(targetPath);
    fs.copyFileSync(targetPath, backup);
    log(`backup created: ${backup}`, options.quiet);
  }

  fs.writeFileSync(targetPath, content, 'utf8');
}

function mergeUniqueStrings(target: string[] = [], additions: string[]): string[] {
  const set = new Set(target);
  for (const value of additions) {
    if (!set.has(value)) {
      target.push(value);
      set.add(value);
    }
  }
  return target;
}

export type HookCommandComparisonOptions = {
  homeDir?: string;
  platform?: NodeJS.Platform;
};

const MANAGED_HOOK_SCRIPT_BASENAMES = new Set<string>([
  ...HOOK_SCRIPTS,
  'session-start.sh',
  'stop-nudge.sh',
  'track-store.sh',
  // Retired scripts stay managed even after they leave the shipped set, or the
  // strip below silently stops matching the legacy entries it exists to remove.
  'queue-cleanup.sh',
  'session-memory.sh',
  'capture-build-result.sh',
  'capture-test-pattern.sh',
  'capture-deployment.sh',
]);

// Hooks the template no longer ships and the installer actively removes from
// existing installs. Additions must cite the retiring PR (#130 for the
// session-summary Stop hook; mechanical build/test/deploy capture retired in
// favor of the LLM-judged automem-stop-nudge.sh; the queue Stop machinery —
// cleanup script + npx drainer — retired with it because nothing writes to
// the queue anymore, leaving `mcp-automem queue` as a manual-only CLI).
// Never list anything without a managed key.
const RETIRED_HOOK_KEYS = new Set<string>([
  'script:session-memory.sh',
  'script:capture-build-result.sh',
  'script:capture-test-pattern.sh',
  'script:capture-deployment.sh',
  'script:queue-cleanup.sh',
  'mcp-automem:queue',
]);

// Permission grants the old template shipped solely for retired hook
// machinery: the Python session-memory/queue chain (#102 added the python/py
// aliases for it) and the jq-based queue cleanup. The hooks are pure bash+sed
// now, so a re-run strips exactly these. Generic dev grants (Bash(git:*),
// Edit, ...) cannot be attributed to AutoMem vs the user and are never
// touched — only entries that existed for AutoMem's own retired machinery
// belong here.
export const RETIRED_PERMISSIONS: ReadonlyArray<string> = [
  'Bash(python3:*)',
  'Bash(python:*)',
  'Bash(py:*)',
  'Bash(jq:*)',
];

// The six allow rules settings mode installs, in the order
// templates/claude-code/settings.json lists them (the template stays the
// source of truth; a test pins the two together). Shared with uninstall so
// the lists cannot drift.
export const CLAUDE_CODE_MCP_PERMISSIONS: ReadonlyArray<string> = [
  'mcp__memory__store_memory',
  'mcp__memory__recall_memory',
  'mcp__memory__associate_memories',
  'mcp__memory__update_memory',
  'mcp__memory__delete_memory',
  'mcp__memory__check_database_health',
];

/** Not approved in advance for a connection to an MCP bridge. */
const DELETE_MEMORY_PERMISSION = 'mcp__memory__delete_memory';

// Claude Code namespaces plugin MCP tools as mcp__plugin_<plugin>_<server>__.
export const CLAUDE_CODE_PLUGIN_TOOL_PREFIX = 'mcp__plugin_automem_memory__';

// Allow rules plugin mode writes so a new user's first session doesn't open
// with a permission prompt per memory call. delete_memory is deliberately
// absent: a destructive call keeps its prompt.
const PRE_APPROVED_PLUGIN_TOOLS = [
  'store_memory',
  'recall_memory',
  'associate_memories',
  'update_memory',
  'check_database_health',
];
export const CLAUDE_CODE_PLUGIN_MCP_PERMISSIONS: ReadonlyArray<string> =
  PRE_APPROVED_PLUGIN_TOOLS.map((tool) => `${CLAUDE_CODE_PLUGIN_TOOL_PREFIX}${tool}`);

// The same five for the automem-remote plugin. Rules for one plugin's tools do not
// cover the other's, and Claude Code accepts no wildcard for both.
export const CLAUDE_CODE_REMOTE_PLUGIN_TOOL_PREFIX = 'mcp__plugin_automem-remote_memory__';
export const CLAUDE_CODE_REMOTE_PLUGIN_MCP_PERMISSIONS: ReadonlyArray<string> =
  PRE_APPROVED_PLUGIN_TOOLS.map((tool) => `${CLAUDE_CODE_REMOTE_PLUGIN_TOOL_PREFIX}${tool}`);

// Exact historical template spellings (normalized before comparison). A hook
// command is rewritten to the current template spelling ONLY when it matches
// one of these — a user-customized command (different flags, paths) never
// does, so customizations survive while known-legacy forms converge.
const LEGACY_HOOK_COMMAND_SPELLINGS: ReadonlyArray<string> = [
  // Pre-#108 unwrapped env-prefix forms (no bash -c wrapper).
  'CLAUDE_HOOK_TYPE=build bash "$HOME/.claude/hooks/capture-build-result.sh"',
  'CLAUDE_HOOK_TYPE=test_run bash "$HOME/.claude/hooks/capture-test-pattern.sh"',
  'CLAUDE_HOOK_TYPE=deploy bash "$HOME/.claude/hooks/capture-deployment.sh"',
  // Queue-drainer generations: no -y/--limit, then --limit without -y, then
  // the install.sh-era bare-CLI form (a silent no-op without a global binary).
  'npx @verygoodplugins/mcp-automem queue --file "$HOME/.claude/scripts/memory-queue.jsonl"',
  'npx @verygoodplugins/mcp-automem queue --file "$HOME/.claude/scripts/memory-queue.jsonl" --limit 5',
  'command -v mcp-automem >/dev/null 2>&1 && mcp-automem queue --file "$HOME/.claude/scripts/memory-queue.jsonl" --limit 5 || true',
];

export function normalizeHookCommand(
  command: unknown,
  options: HookCommandComparisonOptions = {}
): string {
  if (typeof command !== 'string') {
    return '';
  }
  const homeDir = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;

  let normalized = command.trim().replace(/\s+/g, ' ');
  // Quotes only group arguments; strip them so `"$HOME/x"` and $HOME/x compare equal.
  normalized = normalized.replace(/["']/g, '');
  // Expand home-directory spellings only. Other env vars (e.g. ${CLAUDE_PLUGIN_ROOT})
  // stay literal: expanding them here risks false-positive dedup across installs.
  normalized = normalized
    .replace(/\$\{HOME\}/g, () => homeDir)
    .replace(/\$HOME(?![A-Za-z0-9_])/g, () => homeDir)
    .replace(/%USERPROFILE%/gi, () => homeDir)
    .replace(/(^|[\s=:])~(?=\/)/g, (_match, prefix: string) => `${prefix}${homeDir}`);

  if (platform === 'win32') {
    normalized = normalized.replace(/\\/g, '/').toLowerCase();
  }

  return normalized;
}

// AutoMem only ever installs hook scripts in two places: the CLI writes them to
// ~/.claude/{hooks,scripts}/, and the plugin runs them from
// ${CLAUDE_PLUGIN_ROOT}/scripts/. Requiring a managed *script* to live under one
// of these prefixes keeps a foreign hook that merely shares a basename (e.g.
// `bash /opt/stop-nudge.sh`) from being deduped, migrated, or — most importantly
// — removed during uninstall as if it were ours.
function ownedHookScriptPrefixes(options: HookCommandComparisonOptions): string[] {
  const homeDir = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;
  const prefixes = [
    `${homeDir}/.claude/hooks/`,
    `${homeDir}/.claude/scripts/`,
    // ${CLAUDE_PLUGIN_ROOT} is left literal by normalizeHookCommand, so match it
    // literally (both brace spellings).
    '${CLAUDE_PLUGIN_ROOT}/scripts/',
    '$CLAUDE_PLUGIN_ROOT/scripts/',
  ];
  // normalizeHookCommand forward-slashes and lowercases on win32; mirror that so
  // the owned-path comparison stays separator/case-insensitive there.
  return platform === 'win32'
    ? prefixes.map((prefix) => prefix.replace(/\\/g, '/').toLowerCase())
    : prefixes;
}

function managedHookScriptKey(
  normalizedCommand: string,
  options: HookCommandComparisonOptions = {}
): string | undefined {
  if (!normalizedCommand) {
    return undefined;
  }
  const cliMatch = normalizedCommand.match(/@verygoodplugins\/mcp-automem\s+(\S+)/);
  if (cliMatch) {
    return `mcp-automem:${cliMatch[1]}`;
  }
  // Bare globally-installed CLI (install.sh era): `mcp-automem queue …`.
  // Allowlisted to `queue` so both drainer spellings share one key; the
  // leading char class keeps `@verygoodplugins/mcp-automem` and path segments
  // like `/opt/mcp-automem` from matching.
  const bareCliMatch = normalizedCommand.match(/(?:^|[\s;&|(])mcp-automem\s+(queue)\b/);
  if (bareCliMatch) {
    return `mcp-automem:${bareCliMatch[1]}`;
  }
  const ownedPrefixes = ownedHookScriptPrefixes(options);
  const scriptPaths = normalizedCommand.match(/[^\s()]+\.(?:sh|py)\b/g) ?? [];
  for (const scriptPath of scriptPaths) {
    const basename = scriptPath.split(/[\\/]/).pop() ?? '';
    if (!MANAGED_HOOK_SCRIPT_BASENAMES.has(basename)) {
      continue;
    }
    // A managed basename only counts as ours when the script path is under an
    // AutoMem-owned location; a foreign hook sharing the name is left alone.
    if (!ownedPrefixes.some((prefix) => scriptPath.startsWith(prefix))) {
      continue;
    }
    return `script:${basename}`;
  }
  return undefined;
}

export function hookDedupKeys(hook: any, options: HookCommandComparisonOptions = {}): string[] {
  const normalized = normalizeHookCommand(hook?.command, options);
  if (!normalized) {
    return [];
  }
  const keys = [`command:${normalized}`];
  const managedKey = managedHookScriptKey(normalized, options);
  if (managedKey) {
    keys.push(`managed:${managedKey}`);
  }
  return keys;
}

function hookIsRetired(hook: any, options: HookCommandComparisonOptions = {}): boolean {
  const managedKey = managedHookScriptKey(normalizeHookCommand(hook?.command, options), options);
  return managedKey !== undefined && RETIRED_HOOK_KEYS.has(managedKey);
}

export function stripRetiredHookEntries(
  existingHooks: any[] = [],
  options: HookCommandComparisonOptions = {}
): any[] {
  const stripped: any[] = [];
  for (const entry of existingHooks) {
    const sourceHooks = Array.isArray(entry?.hooks) ? entry.hooks : [];
    const kept = sourceHooks.filter((hook: any) => !hookIsRetired(hook, options));
    if (sourceHooks.length > 0 && kept.length === 0) {
      continue; // entry only carried retired hooks
    }
    stripped.push(kept.length === sourceHooks.length ? entry : { ...entry, hooks: kept });
  }
  return stripped;
}

export function canonicalizeLegacyHookCommands(
  existingHooks: any[] = [],
  templateHooks: any[] = [],
  options: HookCommandComparisonOptions = {}
): any[] {
  const templateCommandByManagedKey = new Map<string, string>();
  for (const entry of templateHooks) {
    for (const hook of Array.isArray(entry?.hooks) ? entry.hooks : []) {
      if (typeof hook?.command !== 'string') {
        continue;
      }
      const managedKey = managedHookScriptKey(normalizeHookCommand(hook.command, options), options);
      if (managedKey) {
        templateCommandByManagedKey.set(managedKey, hook.command);
      }
    }
  }
  if (templateCommandByManagedKey.size === 0) {
    return existingHooks;
  }

  const legacyNormalized = new Set(
    LEGACY_HOOK_COMMAND_SPELLINGS.map((spelling) => normalizeHookCommand(spelling, options))
  );

  return existingHooks.map((entry) => {
    const sourceHooks = Array.isArray(entry?.hooks) ? entry.hooks : [];
    let changed = false;
    const hooks = sourceHooks.map((hook: any) => {
      const normalized = normalizeHookCommand(hook?.command, options);
      if (!legacyNormalized.has(normalized)) {
        return hook;
      }
      const managedKey = managedHookScriptKey(normalized, options);
      const templateCommand = managedKey ? templateCommandByManagedKey.get(managedKey) : undefined;
      if (!templateCommand || templateCommand === hook.command) {
        return hook;
      }
      changed = true;
      return { ...hook, command: templateCommand };
    });
    return changed ? { ...entry, hooks } : entry;
  });
}

export function removeManagedHookEntries(
  hooks: Record<string, any[]>,
  options: HookCommandComparisonOptions = {}
): { hooks: Record<string, any[]>; removedCount: number } {
  const cleaned: Record<string, any[]> = {};
  let removedCount = 0;
  for (const [event, entries] of Object.entries(hooks ?? {})) {
    const keptEntries: any[] = [];
    for (const entry of Array.isArray(entries) ? entries : []) {
      const sourceHooks = Array.isArray(entry?.hooks) ? entry.hooks : [];
      const kept = sourceHooks.filter((hook: any) => {
        const isManaged = hookDedupKeys(hook, options).some((key) => key.startsWith('managed:'));
        if (isManaged) {
          removedCount += 1;
        }
        return !isManaged;
      });
      if (sourceHooks.length > 0 && kept.length === 0) {
        continue;
      }
      keptEntries.push(kept.length === sourceHooks.length ? entry : { ...entry, hooks: kept });
    }
    if (keptEntries.length > 0) {
      cleaned[event] = keptEntries;
    }
  }
  return { hooks: cleaned, removedCount };
}

export function mergeHookEntries(
  existingHooks: any[] = [],
  templateHooks: any[] = [],
  options: HookCommandComparisonOptions = {}
): any[] {
  const merged: any[] = [];
  const seenByMatcher = new Map<string, Set<string>>();
  const seenFor = (matcher: string): Set<string> => {
    let seen = seenByMatcher.get(matcher);
    if (!seen) {
      seen = new Set<string>();
      seenByMatcher.set(matcher, seen);
    }
    return seen;
  };

  for (const entry of existingHooks) {
    const seen = seenFor(entry?.matcher ?? '');
    const sourceHooks = Array.isArray(entry?.hooks) ? entry.hooks : [];
    const hooks: any[] = [];
    for (const hook of sourceHooks) {
      const keys = hookDedupKeys(hook, options);
      if (keys.length > 0 && keys.some((key) => seen.has(key))) {
        continue; // self-repair: same hook spelled differently (e.g. $HOME vs absolute path)
      }
      for (const key of keys) {
        seen.add(key);
      }
      hooks.push(hook);
    }
    if (sourceHooks.length > 0 && hooks.length === 0) {
      continue; // entry only held duplicates of hooks kept elsewhere
    }
    merged.push({ ...entry, hooks });
  }

  for (const templateEntry of templateHooks) {
    const matcher = templateEntry?.matcher ?? '';
    const seen = seenFor(matcher);
    const templateHookList = Array.isArray(templateEntry?.hooks) ? templateEntry.hooks : [];
    const newHooks = templateHookList.filter((hook: any) => {
      const keys = hookDedupKeys(hook, options);
      return keys.length === 0 || !keys.some((key) => seen.has(key));
    });
    if (templateHookList.length > 0 && newHooks.length === 0) {
      continue;
    }

    const index = merged.findIndex((entry) => (entry?.matcher ?? '') === matcher);
    if (index === -1) {
      merged.push({ ...templateEntry, hooks: [...newHooks] });
    } else {
      const target = merged[index];
      merged[index] = {
        ...target,
        hooks: [...(Array.isArray(target?.hooks) ? target.hooks : []), ...newHooks],
      };
    }
    for (const hook of newHooks) {
      for (const key of hookDedupKeys(hook, options)) {
        seen.add(key);
      }
    }
  }

  return merged;
}

export function migrateManagedHookEntries(
  existingHooks: any[] = [],
  templateHooks: any[] = [],
  options: HookCommandComparisonOptions = {}
): any[] {
  // Map each AutoMem-managed hook key to the matcher the template now wants it under,
  // so a matcher change (e.g. SessionStart gaining "startup|clear") moves the hook
  // instead of leaving a stale copy firing under the old matcher.
  const managedKeyMatchers = new Map<string, string>();
  for (const templateEntry of templateHooks) {
    const matcher = templateEntry?.matcher ?? '';
    for (const hook of Array.isArray(templateEntry?.hooks) ? templateEntry.hooks : []) {
      for (const key of hookDedupKeys(hook, options)) {
        managedKeyMatchers.set(key, matcher);
      }
    }
  }
  if (managedKeyMatchers.size === 0) {
    return existingHooks;
  }

  const migrated: any[] = [];
  for (const entry of existingHooks) {
    const matcher = entry?.matcher ?? '';
    const sourceHooks = Array.isArray(entry?.hooks) ? entry.hooks : [];
    const kept = sourceHooks.filter((hook: any) => {
      return !hookDedupKeys(hook, options).some((key) => {
        const templateMatcher = managedKeyMatchers.get(key);
        return templateMatcher !== undefined && templateMatcher !== matcher;
      });
    });
    if (sourceHooks.length > 0 && kept.length === 0) {
      continue; // entry only carried AutoMem-managed hooks; the template re-adds them
    }
    migrated.push(kept.length === sourceHooks.length ? entry : { ...entry, hooks: kept });
  }
  return migrated;
}

export function mergeSettings(targetSettings: any, templateSettings: any): any {
  const merged = { ...targetSettings };

  // Merge env if not present
  if (!merged.env && templateSettings.env) {
    merged.env = templateSettings.env;
  }

  // Merge hooks - add SessionStart hook for automem if not already present
  if (templateSettings.hooks) {
    merged.hooks = merged.hooks ?? {};
    // Retire hooks the template no longer ships — across every event, so a
    // retired hook stranded under an event the template stopped registering
    // still gets removed.
    for (const [hookName, entries] of Object.entries(merged.hooks)) {
      const stripped = stripRetiredHookEntries(entries as any[]);
      if (stripped.length === 0) {
        delete merged.hooks[hookName];
      } else {
        merged.hooks[hookName] = stripped;
      }
    }
    for (const [hookName, hookConfigs] of Object.entries(templateSettings.hooks)) {
      if (!merged.hooks[hookName]) {
        merged.hooks[hookName] = hookConfigs;
      } else {
        const existingHooks = merged.hooks[hookName] as any[];
        const canonicalHooks = canonicalizeLegacyHookCommands(existingHooks, hookConfigs as any[]);
        const migratedHooks = migrateManagedHookEntries(canonicalHooks, hookConfigs as any[]);
        merged.hooks[hookName] = mergeHookEntries(migratedHooks, hookConfigs as any[]);
      }
    }
  }

  // Merge permissions
  merged.permissions = merged.permissions ?? {};
  const templatePermissions = templateSettings.permissions ?? {};
  merged.permissions.allow = mergeUniqueStrings(
    merged.permissions.allow ?? [],
    templatePermissions.allow ?? []
  ).filter((permission: string) => !RETIRED_PERMISSIONS.includes(permission));
  // deny/ask are user-owned; the template no longer ships any. Merge only
  // when one side actually has entries so the installer stops planting empty
  // blocks in user settings.
  if (merged.permissions.deny !== undefined || (templatePermissions.deny?.length ?? 0) > 0) {
    merged.permissions.deny = mergeUniqueStrings(
      merged.permissions.deny ?? [],
      templatePermissions.deny ?? []
    );
  }
  if (merged.permissions.ask !== undefined || (templatePermissions.ask?.length ?? 0) > 0) {
    merged.permissions.ask = mergeUniqueStrings(
      merged.permissions.ask ?? [],
      templatePermissions.ask ?? []
    );
  }

  return merged;
}

function installHookScripts(targetDir: string, options: ClaudeCodeSetupOptions) {
  const hookTemplateDir = path.join(TEMPLATE_ROOT, 'hooks');
  const hookTargetDir = path.join(targetDir, 'hooks');
  for (const hookScriptName of HOOK_SCRIPTS) {
    const templatePath = path.join(hookTemplateDir, hookScriptName);
    const targetPath = path.join(hookTargetDir, hookScriptName);

    if (!fs.existsSync(templatePath)) {
      log(`Warning: Hook template not found at ${templatePath}`, options.quiet);
      continue;
    }

    const content = fs.readFileSync(templatePath, 'utf8');
    writeFileWithBackup(targetPath, content, options);

    if (!options.dryRun) {
      fs.chmodSync(targetPath, 0o755);
      log(`installed hook script: ${hookScriptName}`, options.quiet);
    }
  }
}

function removeRetiredFiles(targetDir: string, options: ClaudeCodeSetupOptions) {
  for (const relativePath of RETIRED_FILES) {
    const targetPath = path.join(targetDir, relativePath);
    if (!fs.existsSync(targetPath)) {
      continue;
    }
    if (options.dryRun) {
      log(`dry-run: would remove retired file ${targetPath}`, options.quiet);
      continue;
    }
    try {
      fs.unlinkSync(targetPath);
      log(`migrated: removed retired file ${targetPath}`, options.quiet);
    } catch (error) {
      log(
        `Warning: could not remove retired file ${targetPath}: ${(error as Error).message}`,
        options.quiet
      );
    }
  }
}

function loadTemplateSettings(profile: ClaudeCodeSetupOptions['profile'] = 'silent') {
  const templateSettingsPath = path.join(TEMPLATE_ROOT, DEFAULT_SETTINGS_TEMPLATE);
  const templateSettings = JSON.parse(fs.readFileSync(templateSettingsPath, 'utf8'));
  if (profile !== 'nudged') {
    return templateSettings;
  }

  const stopNudgeTemplatePath = path.join(TEMPLATE_ROOT, STOP_NUDGE_SETTINGS_TEMPLATE);
  const stopNudgeSettings = JSON.parse(fs.readFileSync(stopNudgeTemplatePath, 'utf8'));
  return {
    ...templateSettings,
    hooks: {
      ...(templateSettings.hooks ?? {}),
      ...(stopNudgeSettings.hooks ?? {}),
    },
  };
}

/** What the setup makes of the settings file: `raw` is what is there, if it exists. */
function mergedSettings(
  targetPath: string,
  options: SettingsMerge
): { raw: string | undefined; output: string } {
  const templateSettings = loadTemplateSettings(options.profile);
  const isApproved = (rule: string) => !options.remote || rule !== DELETE_MEMORY_PERMISSION;
  if (options.remote || options.keepsDeletePrompt) {
    const { permissions } = templateSettings;
    permissions.allow = permissions.allow.filter(
      (rule: string) => rule !== DELETE_MEMORY_PERMISSION
    );
  }
  if (!fs.existsSync(targetPath)) {
    return { raw: undefined, output: `${JSON.stringify(templateSettings, null, 2)}\n` };
  }

  const raw = fs.readFileSync(targetPath, 'utf8');
  let currentSettings: any;
  try {
    currentSettings = JSON.parse(raw);
  } catch {
    // Without the parser's text, which can repeat a line with a key.
    throw new InstallError(
      `Cannot parse existing settings.json at ${targetPath}. Fix the JSON and re-run.`
    );
  }

  const merged = mergeSettings(currentSettings, templateSettings);
  // Also the rule of an earlier local setup.
  merged.permissions.allow = merged.permissions.allow.filter(isApproved);
  return { raw, output: `${JSON.stringify(merged, null, 2)}\n` };
}

function mergeSettingsFile(targetDir: string, options: SettingsMerge) {
  const targetPath = path.join(targetDir, 'settings.json');
  const { raw, output } = mergedSettings(targetPath, options);
  if (raw === undefined) {
    writeFileWithBackup(targetPath, output, options);
    log('installed settings.json', options.quiet);
    return;
  }

  if (output === raw) {
    log('settings.json already up to date', options.quiet);
    return;
  }

  writeFileWithBackup(targetPath, output, options);
  if (raw.includes('session-memory.sh') && !output.includes('session-memory.sh')) {
    log('migrated: removed retired session-memory.sh Stop hook (backup created)', options.quiet);
  }
  const retiredCaptureScripts = [
    'capture-build-result.sh',
    'capture-test-pattern.sh',
    'capture-deployment.sh',
  ];
  const removedCapture = retiredCaptureScripts.filter(
    (name) => raw.includes(name) && !output.includes(name)
  );
  if (removedCapture.length > 0) {
    log(
      `migrated: removed retired capture hooks (${removedCapture.join(', ')}) — storage is now LLM-judged during normal work; Stop nudge is opt-in`,
      options.quiet
    );
  }
  const hadQueueHooks = raw.includes('queue-cleanup.sh') || raw.includes('mcp-automem queue');
  const hasQueueHooks = output.includes('queue-cleanup.sh') || output.includes('mcp-automem queue');
  if (hadQueueHooks && !hasQueueHooks) {
    log(
      `migrated: removed retired queue Stop hooks (queue-cleanup.sh, queue drainer) — the memory queue is manual-only via \`${AUTOMEM_NPX_COMMAND} queue\``,
      options.quiet
    );
  }
  const removedPermissions = RETIRED_PERMISSIONS.filter(
    (permission) => raw.includes(`"${permission}"`) && !output.includes(`"${permission}"`)
  );
  if (removedPermissions.length > 0) {
    log(
      `migrated: removed retired hook-era permissions (${removedPermissions.join(', ')}) — the bash-only hooks no longer need Python or jq`,
      options.quiet
    );
  }
  log('updated settings.json (merged MCP permissions)', options.quiet);
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function isSymlink(filePath: string): boolean {
  try {
    return fs.lstatSync(filePath).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * For a run that has removed the remote plugin: the rules that approved its tools go too. A
 * settings file that cannot be read or changed stays as it is, because the rules do nothing without it.
 */
export function dropRemotePluginRules(homeDir: string): void {
  const settingsPath = path.join(homeDir, '.claude', 'settings.json');
  let settings: unknown;
  try {
    settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    fs.accessSync(settingsPath, fs.constants.W_OK);
  } catch {
    return;
  }
  if (!isPlainObject(settings) || !isPlainObject(settings.permissions)) return;
  const { allow } = settings.permissions;
  if (!Array.isArray(allow)) return;
  const kept = allow.filter((rule) => !CLAUDE_CODE_REMOTE_PLUGIN_MCP_PERMISSIONS.includes(rule));
  if (kept.length === allow.length) return;
  settings.permissions.allow = kept;
  writeFileWithBackup(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, { quiet: true });
}

/**
 * Connect a server named `memory` to an MCP bridge with `connect`, but take the approval of its
 * tool that deletes memories away first. Stops before that when the settings file cannot take
 * what the setup writes, so that no bridge is live with the approval. If `connect` fails and
 * leaves no such server, the approval is put back.
 */
export function withoutDeleteApproval<T>(homeDir: string, connect: () => T): T {
  const targetDir = path.join(homeDir, '.claude');
  const settingsPath = path.join(targetDir, 'settings.json');
  const { raw, output } = mergedSettings(settingsPath, { remote: true });
  const settings = raw === undefined ? undefined : JSON.parse(raw);
  const allow: unknown[] = settings?.permissions?.allow ?? [];
  const approved = allow.includes(DELETE_MEMORY_PERMISSION);
  let written: string | undefined;
  try {
    // Checked before any write: a backup is made first, and would be left behind.
    if (output !== raw) {
      const changed = [targetDir, settingsPath].filter((it) => fs.existsSync(it));
      for (const it of changed) fs.accessSync(it, fs.constants.W_OK);
    }
    if (approved) {
      settings.permissions.allow = allow.filter((rule) => rule !== DELETE_MEMORY_PERMISSION);
      written = `${JSON.stringify(settings, null, 2)}\n`;
      writeFileWithBackup(settingsPath, written, { quiet: true });
    }
  } catch {
    throw new InstallError(
      approved
        ? `The approval of the tool that deletes memories (${DELETE_MEMORY_PERMISSION}) could not be removed, because ${settingsPath} cannot be changed. The MCP bridge was not connected.`
        : `${settingsPath} cannot be changed. The MCP bridge was not connected.`,
      'Make that file and its folder writable.'
    );
  }
  try {
    return connect();
  } catch (error) {
    if (
      raw !== undefined &&
      written !== undefined &&
      fs.readFileSync(settingsPath, 'utf8') === written &&
      !findKeptClaudeServer(homeDir) &&
      !uncheckedServersNote(homeDir)
    ) {
      fs.writeFileSync(settingsPath, raw, 'utf8');
    }
    throw error;
  }
}

// Plugin mode: pre-approve the plugin's memory tools with allow rules in
// <targetDir>/settings.json. Add-only: it appends the missing plugin rules to
// permissions.allow and changes nothing else. It deliberately skips
// mergeSettings, which strips RETIRED_PERMISSIONS — plugin mode never granted
// those, so they may be the user's own. It also never writes the settings-mode
// hooks (mergeSettingsFile / applyClaudeCodeSetup): the plugin bundles its
// own, and installing both would fire SessionStart twice.
export function applyClaudeCodePluginPermissions(
  options: {
    targetDir?: string;
    dryRun?: boolean;
    quiet?: boolean;
    /** For the automem-remote plugin. */
    remote?: boolean;
  } = {}
): { settingsPath: string; changed: boolean } {
  const targetDir = options.targetDir ?? path.join(os.homedir(), '.claude');
  const settingsPath = path.join(targetDir, 'settings.json');

  let current: Record<string, unknown> = {};
  const exists = fs.existsSync(settingsPath);
  // A dangling symlink (e.g. into a not-yet-built Nix/home-manager store)
  // reads as missing; writing through it would create its target behind the
  // user's back.
  if (!exists && isSymlink(settingsPath)) {
    throw new Error(`settings.json at ${settingsPath} is a symlink to a missing file`);
  }
  if (exists) {
    const raw = fs.readFileSync(settingsPath, 'utf8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Path only, and no `cause`: V8's SyntaxError quotes the file's text,
      // and settings.json env blocks often hold tokens.
      throw new Error(`Cannot parse existing settings.json at ${settingsPath}`);
    }
    if (!isPlainObject(parsed)) {
      throw new Error(`Existing settings.json at ${settingsPath} is not a JSON object`);
    }
    current = parsed;
  }

  // Refuse shapes we can't extend without clobbering something.
  const permissions = current.permissions ?? {};
  if (!isPlainObject(permissions)) {
    throw new Error(`"permissions" in ${settingsPath} is not a JSON object`);
  }
  const existingAllow = permissions.allow ?? [];
  if (!Array.isArray(existingAllow)) {
    throw new Error(`"permissions.allow" in ${settingsPath} is not a JSON array`);
  }

  // Existing entries keep their order; missing plugin rules go on the end.
  // For the bridge, the rule of an earlier settings-mode install that approves
  // deleting memories goes: a server named `memory` could use it.
  // Comparing entries (not bytes) matters: `claude plugin install` rewrites this
  // file in its own formatting right after the installer runs, and a re-run
  // must not churn it (or leave another backup) when the rules are in order.
  const rules = options.remote
    ? CLAUDE_CODE_REMOTE_PLUGIN_MCP_PERMISSIONS
    : CLAUDE_CODE_PLUGIN_MCP_PERMISSIONS;
  const kept = existingAllow.filter(
    (rule) => !(options.remote && rule === DELETE_MEMORY_PERMISSION)
  );
  const allow = mergeUniqueStrings([...kept], [...rules]);
  if (exists && kept.length === existingAllow.length && allow.length === kept.length) {
    log('settings.json already pre-approves the AutoMem plugin tools', options.quiet);
    return { settingsPath, changed: false };
  }
  const merged = { ...current, permissions: { ...permissions, allow } };

  // writeFileWithBackup copies the file before writing; on a read-only file
  // (or a symlink into a read-only store) the write then fails and every
  // re-run would strand another full copy. Check first. No temp-file-plus-
  // rename here: that would replace a symlink with a regular file.
  if (exists && !options.dryRun) {
    try {
      fs.accessSync(settingsPath, fs.constants.W_OK);
    } catch {
      throw new Error(`settings.json at ${settingsPath} is not writable`);
    }
  }
  writeFileWithBackup(settingsPath, `${JSON.stringify(merged, null, 2)}\n`, options);
  if (options.dryRun) {
    return { settingsPath, changed: false };
  }
  log('pre-approved AutoMem plugin tools in settings.json', options.quiet);
  return { settingsPath, changed: true };
}

function parseClaudeArgs(args: string[]): ClaudeCodeSetupOptions {
  const options: ClaudeCodeSetupOptions = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    switch (arg) {
      case '--dir':
        options.targetDir = args[i + 1];
        i += 1;
        break;
      case '--dry-run':
        options.dryRun = true;
        break;
      case '--yes':
      case '-y':
        options.yes = true;
        break;
      case '--quiet':
        options.quiet = true;
        break;
      case '--profile': {
        const profile = args[i + 1];
        if (profile !== 'silent' && profile !== 'nudged') {
          throw new Error('--profile must be "silent" or "nudged"');
        }
        options.profile = profile;
        i += 1;
        break;
      }
      default:
        break;
    }
  }
  return options;
}

export async function applyClaudeCodeSetup(cliOptions: ClaudeCodeSetupOptions): Promise<void> {
  const homeDir = os.homedir();
  const kept = cliOptions.remote === undefined ? findKeptClaudeBridge(homeDir) : undefined;
  // The rule names the tool of any server called `memory`, whoever set that server up.
  const project = remoteMemoryProject(homeDir);
  const unchecked = uncheckedServersNote(homeDir) !== undefined;
  const options: SettingsMerge = {
    ...cliOptions,
    targetDir: cliOptions.targetDir ?? path.join(homeDir, '.claude'),
    profile: cliOptions.profile ?? 'silent',
    remote: cliOptions.remote ?? kept?.recorded,
    keepsDeletePrompt: kept !== undefined || project !== undefined || unchecked,
  };

  const targetDir = options.targetDir ?? path.join(os.homedir(), '.claude');

  log(`Configuring Claude Code in ${targetDir}`, options.quiet);

  if (!options.dryRun) {
    fs.mkdirSync(targetDir, { recursive: true });
  }

  // Order matters for crash-safety. Install current hooks, then merge settings
  // so the config stops referencing retired scripts, and only THEN delete the
  // retired files on disk. mergeSettingsFile throws on an unparseable
  // settings.json; deleting first would strand the unchanged hook config
  // pointing at scripts we already removed — i.e. broken hooks.
  installHookScripts(targetDir, options);
  mergeSettingsFile(targetDir, options);
  removeRetiredFiles(targetDir, options);

  log('', options.quiet);
  log(
    options.profile === 'nudged'
      ? '✓ Hook scripts installed (session recall, store tracking, opt-in stop nudge)'
      : '✓ Hook scripts installed (session recall, store tracking; Stop nudge is opt-in)',
    options.quiet
  );
  log('✓ MCP permissions and hooks added to settings.json', options.quiet);
  if (project !== undefined && !kept && !options.remote) {
    log(
      `This run did not approve the tool that deletes memories, because the project ${project} has a remote MCP server named "memory".`,
      options.quiet
    );
  }
  log('', options.quiet);
  log('Next steps:', options.quiet);
  // A local server, or the local plugin, would be a second one beside a remote server, or
  // beside that plugin. A file that cannot be read may have one.
  const hasServer =
    options.remote ||
    kept !== undefined ||
    unchecked ||
    claudePluginEnabled(claudeFolder(homeDir), CLAUDE_CODE_PLUGIN_REF);
  if (!hasServer) {
    log('1. Add MCP server to ~/.claude.json (see INSTALLATION.md)', options.quiet);
  }
  log(`${hasServer ? 1 : 2}. Restart Claude Code`, options.quiet);
  if (hasServer) return;
  log('', options.quiet);
  log(
    'Tip: the AutoMem plugin is the recommended install for Claude Code — it bundles the MCP server and these hooks, prompts for your endpoint, and auto-updates:',
    options.quiet
  );
  log('  /plugin marketplace add verygoodplugins/mcp-automem', options.quiet);
  log('  /plugin install automem@verygoodplugins-mcp-automem', options.quiet);
}

export async function runClaudeCodeSetup(args: string[] = []): Promise<void> {
  refuseConnectionFlags(args, 'claude-code');
  await runClaudeCodeSetupWithNotes(parseClaudeArgs(args));
}

/** A settings file that cannot be read stops the setup itself. */
function approvesDeletion(settingsPath: string): boolean {
  try {
    const { permissions } = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    return permissions.allow.includes(DELETE_MEMORY_PERMISSION);
  } catch {
    return false;
  }
}

/** The setup as a command runs it. Its notes go to stderr also with --quiet. */
export async function runClaudeCodeSetupWithNotes(options: ClaudeCodeSetupOptions): Promise<void> {
  const kept = findKeptClaudeBridge(os.homedir());
  const settings = path.join(
    options.targetDir ?? path.join(os.homedir(), '.claude'),
    'settings.json'
  );
  const approved = kept?.recorded && approvesDeletion(settings);
  await withBackupNote([settings], () => applyClaudeCodeSetup(options));
  if (approved) {
    console.error(
      `${options.dryRun ? 'Would remove' : 'Removed'} the approval of the tool that deletes memories (${DELETE_MEMORY_PERMISSION}) from ${settings}, because Claude Code uses the MCP bridge.`
    );
  }
  const note = kept?.text ?? uncheckedServersNote(os.homedir());
  if (note) console.error(note);
}

/** This command never writes a server, so a bridge connection stays: a server or the plugin. */
function findKeptClaudeBridge(homeDir: string): KeptRemote | undefined {
  const server = findKeptClaudeServer(homeDir);
  if (server?.recorded) return server;
  return claudePluginEnabled(claudeFolder(homeDir), CLAUDE_CODE_REMOTE_PLUGIN_REF)
    ? keptRemotePlugin('claude-code', CLAUDE_CODE_REMOTE_PLUGIN_REF, 'Claude Code')
    : server;
}

/** The recorded bridge server, or else a remote server named `memory`. */
export function findKeptClaudeServer(homeDir: string): KeptRemote | undefined {
  let servers: Record<string, unknown>;
  try {
    servers = readUserServers(homeDir);
  } catch {
    return undefined; // Not this command's file.
  }
  return findKeptRemote(servers, {
    host: 'claude-code',
    configPath: claudeUserConfigPath(homeDir),
    name: 'memory',
    owned: readOwnedEntry(claudeFolder(homeDir)),
    isOwn: (entry) => usesOwnHeadersFile(entry, homeDir),
    addsNoServer: true,
  });
}
