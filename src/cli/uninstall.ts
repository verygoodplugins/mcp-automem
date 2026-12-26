import fs from 'fs';
import os from 'os';
import path from 'path';
import { stdin as input, stdout as output } from 'node:process';
import { createInterface } from 'node:readline/promises';
import { getCopilotSupportScriptBaseNames } from './copilot.js';
import { resolveCopilotHome } from './hook-model.js';
import {
  automemOwnedFiles,
  CLAUDE_CODE_MCP_PERMISSIONS,
  CLAUDE_CODE_PLUGIN_MCP_PERMISSIONS,
  removeManagedHookEntries,
  RETIRED_PERMISSIONS,
} from './claude-code.js';
import {
  removeHermesMemoryProvider,
  removeMcpServerEntry,
  resolveHermesPaths,
} from './hermes-config.js';
import { removeGrokMemoryServer, resolveGrokPaths, usesPrivateFile } from './grok-config.js';
import { GROK_RULES_END, GROK_RULES_START, stripGrokRulesMarkers } from './grok.js';
// Marker literals come from the host modules that write them. Re-typing the strings
// here is the hand-written duplication that caused #186; the strip logic below is
// deliberately left as-is (its output shape differs from the install-time helper and
// is pinned by uninstall.test.ts).
import { CODEX_RULES_END, CODEX_RULES_START } from './codex.js';
import {
  isCodexHomeOfOurs,
  isOwnCodexServer,
  readCodexServers,
  removeCodexMemory,
  resolveCodexPaths,
  type CodexPaths,
} from './codex-config.js';
import { COPILOT_RULES_END, COPILOT_RULES_START } from './copilot.js';
import { HERMES_RULES_END, HERMES_RULES_START } from './hermes.js';
import { inlineTokenNote, isAutoMemServerEntry, isForMcpBridge } from './host-toolkit.js';
import { warnAboutOtherBridgeEntries, warnAboutOtherLocalEntries } from './kept-remote.js';
import {
  hasOwnedFiles,
  readOwnedEntry,
  unusableRecordAdvice,
  type OwnedEntry,
} from './ownership.js';
import {
  assertCursorHooksRemovable,
  removeCursorHook,
  removeCursorMemoryServers,
} from './cursor-config.js';
import { UNINSTALL_PLATFORMS, type UninstallPlatform } from './clients.js';
import { removeCursorLocalPlugin } from './cursor-plugin.js';
import { AUTOMEM_NPX_COMMAND } from './templates.js';

interface UninstallOptions {
  platform: UninstallPlatform;
  projectDir?: string;
  rulesPath?: string;
  cleanAll?: boolean;
  dryRun?: boolean;
  yes?: boolean;
  quiet?: boolean;
}

interface UninstallResult {
  /** An entry under our name was left, because it is not the one that AutoMem wrote. */
  keptEntry: boolean;
  /** Something that AutoMem set up could not be removed. */
  failed?: boolean;
}

function log(message: string, quiet?: boolean) {
  if (!quiet) {
    console.log(message);
  }
}

async function confirm(message: string, defaultYes = false): Promise<boolean> {
  if (!input.isTTY || !output.isTTY) {
    return defaultYes;
  }

  const rl = createInterface({ input, output });
  try {
    const prompt = defaultYes ? `${message} [Y/n]: ` : `${message} [y/N]: `;
    const answer = await rl.question(prompt);
    const normalized = answer.trim().toLowerCase();

    if (!normalized) {
      return defaultYes;
    }

    return normalized === 'y' || normalized === 'yes';
  } finally {
    rl.close();
  }
}

function removeFileWithBackup(filePath: string, dryRun: boolean, quiet?: boolean): boolean {
  if (!fs.existsSync(filePath)) {
    return false;
  }

  if (dryRun) {
    log(`[DRY RUN] Would remove: ${filePath}`, quiet);
    return true;
  }

  // Create backup before deletion
  const backupPath = `${filePath}.removed.${Date.now()}`;
  try {
    fs.copyFileSync(filePath, backupPath);
    fs.unlinkSync(filePath);
    log(`🗑️  Removed: ${filePath}`, quiet);
    log(`   Backup: ${backupPath}`, quiet);
    return true;
  } catch (error) {
    log(`❌ Failed to remove ${filePath}: ${(error as Error).message}`, quiet);
    return false;
  }
}

function removeDirectory(dirPath: string, dryRun: boolean, quiet?: boolean): boolean {
  if (!fs.existsSync(dirPath)) {
    return false;
  }

  if (dryRun) {
    log(`[DRY RUN] Would remove directory: ${dirPath}`, quiet);
    return true;
  }

  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
    log(`🗑️  Removed directory: ${dirPath}`, quiet);
    return true;
  } catch (error) {
    log(`❌ Failed to remove ${dirPath}: ${(error as Error).message}`, quiet);
    return false;
  }
}

function removeEnvKeysWithBackup(
  envPath: string,
  keys: string[],
  dryRun: boolean,
  quiet?: boolean
): boolean {
  if (!fs.existsSync(envPath)) return false;
  const keySet = new Set(keys);
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  const filtered = lines.filter((line) => {
    const match = line.match(/^\s*([A-Za-z0-9_]+)\s*=/);
    return !match || !keySet.has(match[1]);
  });
  if (filtered.join('\n') === lines.join('\n')) return false;

  if (dryRun) {
    log(`[DRY RUN] Would remove AutoMem environment keys from: ${envPath}`, quiet);
    return true;
  }

  const backupPath = `${envPath}.backup.${Date.now()}`;
  fs.copyFileSync(envPath, backupPath);
  const content = filtered.join('\n').replace(/\s+$/, '');
  fs.writeFileSync(envPath, content.length ? `${content}\n` : '', {
    encoding: 'utf8',
    mode: 0o600,
  });
  try {
    fs.chmodSync(envPath, 0o600);
  } catch {
    // Best effort on platforms that do not support POSIX chmod.
  }
  log(`🗑️  Removed AutoMem environment keys from ${envPath}`, quiet);
  log(`   Backup: ${backupPath}`, quiet);
  return true;
}

function getClaudeDesktopConfigPath(): string {
  const homeDir = os.homedir();
  const platform = os.platform();

  if (platform === 'darwin') {
    return path.join(
      homeDir,
      'Library',
      'Application Support',
      'Claude',
      'claude_desktop_config.json'
    );
  } else if (platform === 'win32') {
    return path.join(homeDir, 'AppData', 'Roaming', 'Claude', 'claude_desktop_config.json');
  } else {
    // Linux/other
    return path.join(homeDir, '.config', 'Claude', 'claude_desktop_config.json');
  }
}

function removeClaudeDesktopMemoryServer(dryRun: boolean, quiet?: boolean): boolean {
  const configPath = getClaudeDesktopConfigPath();

  if (!fs.existsSync(configPath)) {
    log('ℹ️  Claude Desktop config not found', quiet);
    return false;
  }

  if (dryRun) {
    log(`[DRY RUN] Would remove memory server from: ${configPath}`, quiet);
    return true;
  }

  try {
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));

    const servers = config?.mcpServers;
    if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return false;
    const ownedNames = Object.entries(servers)
      .filter(([, entry]) => isAutoMemServerEntry(entry))
      .map(([name]) => name);
    if (!ownedNames.length) {
      log('ℹ️  No AutoMem server configured in Claude Desktop', quiet);
      return false;
    }
    for (const name of ownedNames) delete servers[name];

    // Backup original
    const backupPath = `${configPath}.backup.${Date.now()}`;
    fs.copyFileSync(configPath, backupPath);
    if (process.platform !== 'win32') fs.chmodSync(backupPath, 0o600);

    // Write updated config
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
    if (process.platform !== 'win32') fs.chmodSync(configPath, 0o600);

    log(`🗑️  Removed memory server from Claude Desktop config`, quiet);
    log(`   Backup: ${backupPath}`, quiet);
    return true;
  } catch (error) {
    log(`❌ Failed to update Claude Desktop config: ${(error as Error).message}`, quiet);
    return false;
  }
}

/**
 * Remove a file-mode Cursor install: the AutoMem entry in the shared ~/.cursor/mcp.json,
 * the project sessionStart hook entry and script, and the project rule. Shared by
 * `uninstall cursor` and the guided installer's plugin mode, which offers to remove a
 * file install so AutoMem is not registered twice.
 */
export function removeCursorFileInstall(options: {
  projectDir?: string;
  rulesPath?: string;
  dryRun?: boolean;
  quiet?: boolean;
}): void {
  const projectDir = options.projectDir ?? process.cwd();
  const automemRuleFile =
    options.rulesPath ?? path.join(projectDir, '.cursor', 'rules', 'automem.mdc');
  const hooksFile = path.join(projectDir, '.cursor', 'hooks.json');
  // Preflight both shared documents before disconnecting the global server.
  assertCursorHooksRemovable(hooksFile);
  // Said before the write, not after: ~/.cursor/mcp.json is shared, so this is
  // the step that stops AutoMem in the user's *other* Cursor projects too.
  log(
    'Removing the AutoMem MCP registration from ~/.cursor/mcp.json, which Cursor shares across every project.',
    options.quiet
  );
  removeCursorMemoryServers(options);
  removeCursorHook(hooksFile, options);
  removeFileWithBackup(automemRuleFile, options.dryRun ?? false, options.quiet);
  removeFileWithBackup(
    path.join(projectDir, '.cursor', 'hooks', 'automem-session-start.mjs'),
    options.dryRun ?? false,
    options.quiet
  );
}

async function uninstallCursor(options: UninstallOptions): Promise<void> {
  log('\n🗑️  Uninstalling Cursor AutoMem...', options.quiet);
  // The plugin is owned independently of the file-mode documents: a malformed
  // hooks.json or mcp.json must stop the file-mode teardown (which preflights them),
  // not strand a plugin-only install that never wrote either file.
  let fileModeError: unknown;
  try {
    removeCursorFileInstall(options);
  } catch (error) {
    fileModeError = error;
  }
  removeCursorLocalPlugin({ dryRun: options.dryRun, quiet: options.quiet });
  if (fileModeError) throw fileModeError;
  log('Cursor AutoMem configuration removed.', options.quiet);
}

async function uninstallHermes(options: UninstallOptions): Promise<void> {
  const paths = resolveHermesPaths({ dir: options.projectDir });
  // Mirror `hermes` setup's --rules: strip the AutoMem block from the same
  // rules file it was installed into (defaults to <hermes-home>/AGENTS.md).
  const rulesFile = options.rulesPath ?? paths.agentsPath;

  log('\n🗑️  Uninstalling Hermes AutoMem...', options.quiet);

  let didChange = false;
  if (fs.existsSync(paths.configPath)) {
    didChange =
      removeMcpServerEntry(paths.configPath, 'automem', {
        dryRun: options.dryRun,
        quiet: options.quiet,
      }) || didChange;
    didChange =
      removeMcpServerEntry(paths.configPath, 'memory', {
        dryRun: options.dryRun,
        quiet: options.quiet,
        onlyIfAutoMem: true,
      }) || didChange;
    didChange =
      removeHermesMemoryProvider(paths.configPath, 'automem', {
        dryRun: options.dryRun,
        quiet: options.quiet,
      }) || didChange;
  } else {
    log(`ℹ️  No Hermes config at ${paths.configPath}`, options.quiet);
  }

  if (fs.existsSync(rulesFile)) {
    const start = HERMES_RULES_START;
    const end = HERMES_RULES_END;
    const raw = fs.readFileSync(rulesFile, 'utf8');
    const startIdx = raw.indexOf(start);
    const endIdx = raw.indexOf(end);

    if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
      log(`ℹ️  No AutoMem rule block in ${rulesFile}`, options.quiet);
    } else if (options.dryRun) {
      log(`[DRY RUN] Would strip AutoMem block from: ${rulesFile}`, options.quiet);
    } else {
      const before = raw.slice(0, startIdx).replace(/\s+$/, '');
      const after = raw.slice(endIdx + end.length).replace(/^\s+/, '');
      // Collapse trailing newlines to exactly one (`after` keeps its own).
      const joined = before && after ? `${before}\n\n${after}` : `${before}${after}`;
      const next = `${joined.replace(/\n+$/, '')}\n`;
      const backupPath = `${rulesFile}.backup.${Date.now()}`;
      fs.copyFileSync(rulesFile, backupPath);
      fs.writeFileSync(rulesFile, next, 'utf8');
      log(`🗑️  Stripped AutoMem block from ${rulesFile}`, options.quiet);
      log(`   Backup: ${backupPath}`, options.quiet);
      didChange = true;
    }
  }

  const providerDir = path.join(paths.home, 'plugins', 'automem');
  if (fs.existsSync(providerDir)) {
    didChange = removeDirectory(providerDir, options.dryRun ?? false, options.quiet) || didChange;
  }

  didChange =
    removeEnvKeysWithBackup(
      path.join(paths.home, '.env'),
      [
        'AUTOMEM_API_URL',
        'AUTOMEM_ENDPOINT',
        'AUTOMEM_API_KEY',
        'AUTOMEM_API_TOKEN',
        'AUTOMEM_HERMES_PROVIDER_TOOLS',
      ],
      options.dryRun ?? false,
      options.quiet
    ) || didChange;

  if (didChange) {
    log('\n✅ Hermes AutoMem configuration removed', options.quiet);
  } else if (!options.dryRun) {
    log('\nℹ️  Nothing to remove for Hermes AutoMem', options.quiet);
  }
}

async function uninstallGrok(options: UninstallOptions): Promise<void> {
  const paths = resolveGrokPaths({ dir: options.projectDir });
  const rulesFile = options.rulesPath ?? paths.agentsPath;

  log('\n🗑️  Uninstalling Grok AutoMem...', options.quiet);

  let didChange = false;
  if (fs.existsSync(paths.configPath)) {
    didChange =
      removeGrokMemoryServer(paths.configPath, {
        dryRun: options.dryRun,
        quiet: options.quiet,
        onlyIfAutoMem: true,
      }) || didChange;
  } else {
    log(`ℹ️  No Grok config at ${paths.configPath}`, options.quiet);
  }

  if (fs.existsSync(rulesFile)) {
    const raw = fs.readFileSync(rulesFile, 'utf8');
    const startIdx = raw.indexOf(GROK_RULES_START);
    const endIdx = raw.indexOf(GROK_RULES_END);

    if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
      log(`ℹ️  No AutoMem rule block in ${rulesFile}`, options.quiet);
    } else if (options.dryRun) {
      log(`[DRY RUN] Would strip AutoMem block from: ${rulesFile}`, options.quiet);
    } else {
      const next = `${stripGrokRulesMarkers(raw).replace(/\n+$/, '')}\n`;
      const backupPath = `${rulesFile}.backup.${Date.now()}`;
      fs.copyFileSync(rulesFile, backupPath);
      fs.writeFileSync(rulesFile, next, 'utf8');
      log(`🗑️  Stripped AutoMem block from ${rulesFile}`, options.quiet);
      log(`   Backup: ${backupPath}`, options.quiet);
      didChange = true;
    }
  }

  if (didChange) {
    log('\n✅ Grok AutoMem configuration removed', options.quiet);
  } else if (!options.dryRun) {
    log('\nℹ️  Nothing to remove for Grok AutoMem', options.quiet);
  }
}

/** Our entries, private files and record in one Codex home. */
function uninstallCodexHome(paths: CodexPaths, options: UninstallOptions): boolean {
  const unreadableRecord = unusableRecordAdvice(paths.home, 'memory') !== undefined;
  const hadOwnedFiles = hasOwnedFiles(paths.home) || fs.existsSync(paths.connectionPath);
  const owned = readOwnedEntry(paths.home);
  const removed = removeCodexMemory({ paths, dryRun: options.dryRun, quiet: options.quiet });
  const changedEntry = hadOwnedFiles && removed.keptEntry;
  const servers = readCodexServers(paths.configPath);
  const others = warnAboutOtherBridgeEntries(servers, {
    configPath: paths.configPath,
    owned,
    dryRun: options.dryRun,
    isOwn: (entry) => usesPrivateFile(entry, paths.configPath),
  });
  const otherLocal = warnAboutOtherLocalEntries(servers, {
    configPath: paths.configPath,
    name: 'memory',
    dryRun: options.dryRun,
    isOwn: (entry) => isOwnCodexServer(entry, paths),
  });
  if (changedEntry) {
    warnAboutKeptEntry(paths.configPath, 'memory', {
      unreadableRecord,
      dryRun: options.dryRun,
      extra: tokenNote(servers.memory, owned),
    });
  }
  return changedEntry || others || otherLocal;
}

/**
 * The Codex homes to clean. `codex --dir` names one, and here `--dir` also names the folder
 * with the rules in AGENTS.md. So a folder that the installer has set up is cleaned as both.
 */
function codexHomes(options: UninstallOptions): CodexPaths[] {
  const usual = resolveCodexPaths();
  if (options.projectDir === undefined) return [usual];
  const given = resolveCodexPaths({ dir: options.projectDir });
  return given.home !== usual.home && isCodexHomeOfOurs(given) ? [usual, given] : [usual];
}

async function uninstallCodex(options: UninstallOptions): Promise<UninstallResult> {
  const projectDir = options.projectDir ?? process.cwd();
  const rulesFile = options.rulesPath ?? path.join(projectDir, 'AGENTS.md');

  log('\n🗑️  Uninstalling Codex AutoMem...', options.quiet);
  const homes = codexHomes(options);
  // A file that cannot be read stops the run before anything is removed.
  for (const { configPath } of homes) readCodexServers(configPath);
  const kept = homes.map((paths) => uninstallCodexHome(paths, options));
  const result = { keptEntry: kept.includes(true) };
  if (homes.length > 1 && !options.rulesPath) {
    log(
      `ℹ️  ${projectDir} is a Codex home. To remove the memory rules from a project, add --rules <project>/AGENTS.md.`,
      options.quiet
    );
  }

  if (!fs.existsSync(rulesFile)) {
    log(`ℹ️  No rules file at ${rulesFile}`, options.quiet);
    return result;
  }

  const start = CODEX_RULES_START;
  const end = CODEX_RULES_END;
  const raw = fs.readFileSync(rulesFile, 'utf8');
  const startIdx = raw.indexOf(start);
  const endIdx = raw.indexOf(end);

  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    log(`ℹ️  No AutoMem rule block in ${rulesFile}`, options.quiet);
    return result;
  }

  if (options.dryRun) {
    log(`[DRY RUN] Would strip AutoMem block from: ${rulesFile}`, options.quiet);
    return result;
  }

  const before = raw.slice(0, startIdx).replace(/\s+$/, '');
  const after = raw.slice(endIdx + end.length).replace(/^\s+/, '');
  // `after` keeps its own trailing newline, so collapse any trailing newlines to
  // exactly one — otherwise a block with content after it leaves a blank EOF line.
  const joined = before && after ? `${before}\n\n${after}` : `${before}${after}`;
  const next = `${joined.replace(/\n+$/, '')}\n`;
  const backupPath = `${rulesFile}.backup.${Date.now()}`;
  fs.copyFileSync(rulesFile, backupPath);
  fs.writeFileSync(rulesFile, next, 'utf8');
  log(`🗑️  Stripped AutoMem block from ${rulesFile}`, options.quiet);
  log(`   Backup: ${backupPath}`, options.quiet);
  // An entry that stays can still use the file with the API key.
  const label = homes.some(({ connectionPath }) => fs.existsSync(connectionPath))
    ? 'rules'
    : removedLabel(result.keptEntry);
  log(`\n✅ Codex AutoMem ${label} removed`, options.quiet);
  return result;
}

async function uninstallClaudeCode(options: UninstallOptions): Promise<void> {
  const claudeDir = path.join(os.homedir(), '.claude');
  const settingsPath = path.join(claudeDir, 'settings.json');

  log('\n🗑️  Uninstalling Claude Code AutoMem...', options.quiet);

  let settingsCleared = true;
  if (!fs.existsSync(settingsPath)) {
    log('ℹ️  No Claude Code settings.json found', options.quiet);
  } else if (options.dryRun) {
    log(
      `[DRY RUN] Would remove MCP permissions and AutoMem hook entries from: ${settingsPath}`,
      options.quiet
    );
  } else {
    settingsCleared = uninstallClaudeCodeSettings(settingsPath, options);
  }

  // Delete installer-owned files only once settings.json no longer references
  // them. If the settings update failed, removing the scripts would strand the
  // unchanged config pointing at missing files — broken hooks. Skip and warn.
  if (!settingsCleared) {
    log(
      '⚠️  Skipped removing AutoMem hook/script files because settings.json still references them (update failed above). Fix settings.json and re-run, or remove the files manually.',
      options.quiet
    );
    return;
  }

  // Remove installer-owned files (current hooks + retired machinery). The
  // list comes from the installer itself so install-time cleanup and
  // uninstall cannot drift; foreign files in the shared dirs are untouched.
  let filesRemoved = 0;
  for (const relativePath of automemOwnedFiles()) {
    const filePath = path.join(claudeDir, relativePath);
    if (removeFileWithBackup(filePath, options.dryRun ?? false, options.quiet)) {
      filesRemoved += 1;
    }
  }
  if (filesRemoved > 0 && !options.dryRun) {
    log(`\n✅ Removed ${filesRemoved} AutoMem hook/script file(s)`, options.quiet);
  }
}

// Returns true when settings.json no longer references AutoMem hooks (updated
// cleanly, or had nothing to remove), and false when the update failed — in
// which case the caller must NOT delete the on-disk scripts the config still
// points at.
function uninstallClaudeCodeSettings(settingsPath: string, options: UninstallOptions): boolean {
  // Settings-mode MCP grants, plugin-mode pre-approvals, and the hook-era Bash
  // grants old templates shipped. All three lists are shared with the
  // installer so they cannot drift.
  const removablePermissions = [
    ...CLAUDE_CODE_MCP_PERMISSIONS,
    ...CLAUDE_CODE_PLUGIN_MCP_PERMISSIONS,
    ...RETIRED_PERMISSIONS,
  ];

  try {
    const raw = fs.readFileSync(settingsPath, 'utf8');
    const settings = JSON.parse(raw);

    // Remove MCP permissions
    let permissionsRemoved = 0;
    if (settings.permissions?.allow) {
      const originalLength = settings.permissions.allow.length;
      settings.permissions.allow = settings.permissions.allow.filter(
        (perm: string) => !removablePermissions.includes(perm)
      );
      permissionsRemoved = originalLength - settings.permissions.allow.length;
    }

    // Remove AutoMem-managed hook entries (current and retired spellings),
    // preserving hooks the installer didn't author.
    let hooksRemoved = 0;
    if (settings.hooks) {
      const result = removeManagedHookEntries(settings.hooks);
      hooksRemoved = result.removedCount;
      if (hooksRemoved > 0) {
        if (Object.keys(result.hooks).length > 0) {
          settings.hooks = result.hooks;
        } else {
          delete settings.hooks;
        }
      }
    }

    if (permissionsRemoved === 0 && hooksRemoved === 0) {
      log('ℹ️  No AutoMem configuration found in settings.json', options.quiet);
      return true;
    }

    // Backup and write
    const backupPath = `${settingsPath}.backup.${Date.now()}`;
    fs.copyFileSync(settingsPath, backupPath);
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2), 'utf8');

    if (permissionsRemoved > 0) {
      log(`🗑️  Removed ${permissionsRemoved} MCP permissions from settings.json`, options.quiet);
    }
    if (hooksRemoved > 0) {
      log(`🗑️  Removed ${hooksRemoved} AutoMem hook entries from settings.json`, options.quiet);
    }
    log(`   Backup: ${backupPath}`, options.quiet);
    log('\n✅ Claude Code AutoMem configuration removed', options.quiet);
    return true;
  } catch (error) {
    log(`❌ Failed to update settings.json: ${(error as Error).message}`, options.quiet);
    return false;
  }
}

async function uninstallCopilot(options: UninstallOptions): Promise<void> {
  const copilotDir = options.projectDir ?? resolveCopilotHome();
  const hooksDir = path.join(copilotDir, 'hooks');
  const scriptsDir = path.join(copilotDir, 'scripts');

  log('\n🗑️  Uninstalling Copilot AutoMem...', options.quiet);

  let removedCount = 0;

  // Remove automem-*.json hook files
  if (fs.existsSync(hooksDir)) {
    const hookFiles = fs
      .readdirSync(hooksDir)
      .filter((f) => f.startsWith('automem-') && f.endsWith('.json'));

    for (const hookFile of hookFiles) {
      if (
        removeFileWithBackup(path.join(hooksDir, hookFile), options.dryRun ?? false, options.quiet)
      ) {
        removedCount++;
      }
    }
  }

  // Remove AutoMem support scripts (.sh and .ps1)
  if (fs.existsSync(scriptsDir)) {
    const automemScriptPatterns = getCopilotSupportScriptBaseNames();

    const scriptFiles = fs.readdirSync(scriptsDir).filter((f) => {
      const base = f.replace(/\.(sh|ps1|py)$/, '');
      return automemScriptPatterns.includes(base);
    });

    for (const script of scriptFiles) {
      if (
        removeFileWithBackup(path.join(scriptsDir, script), options.dryRun ?? false, options.quiet)
      ) {
        removedCount++;
      }
    }

    // Also remove memory-filters.json and memory-queue.jsonl
    for (const extra of ['memory-filters.json', 'memory-queue.jsonl']) {
      const extraPath = path.join(scriptsDir, extra);
      if (fs.existsSync(extraPath)) {
        if (removeFileWithBackup(extraPath, options.dryRun ?? false, options.quiet)) {
          removedCount++;
        }
      }
    }
  }

  // Remove memory rules files
  const vscodeRulesPath = path.join(copilotDir, 'instructions', 'automem.instructions.md');
  if (removeFileWithBackup(vscodeRulesPath, options.dryRun ?? false, options.quiet)) {
    removedCount++;
  }

  // Strip AutoMem marker block from copilot-instructions.md
  const cliRulesPath = path.join(copilotDir, 'copilot-instructions.md');
  if (fs.existsSync(cliRulesPath)) {
    const startMarker = COPILOT_RULES_START;
    const endMarker = COPILOT_RULES_END;
    const content = fs.readFileSync(cliRulesPath, 'utf8');
    const startIdx = content.indexOf(startMarker);
    const endIdx = content.indexOf(endMarker);
    if (startIdx !== -1 && endIdx !== -1) {
      if (options.dryRun) {
        log(`[DRY RUN] Would strip AutoMem block from: ${cliRulesPath}`, options.quiet);
        removedCount++;
      } else {
        const before = content.slice(0, startIdx);
        const after = content.slice(endIdx + endMarker.length);
        const updated = (before + after).replace(/\n{3,}/g, '\n\n').trim();
        if (updated.length === 0) {
          // File is empty after removal - delete it
          if (removeFileWithBackup(cliRulesPath, false, options.quiet)) {
            removedCount++;
          }
        } else {
          const backup = `${cliRulesPath}.removed.${Date.now()}`;
          fs.copyFileSync(cliRulesPath, backup);
          fs.writeFileSync(cliRulesPath, updated + '\n', 'utf8');
          log(`🗑️  Stripped AutoMem block from: ${cliRulesPath}`, options.quiet);
          removedCount++;
        }
      }
    }
  }

  if (removedCount > 0) {
    log(`\n\u2705 Removed ${removedCount} AutoMem files from Copilot directory`, options.quiet);
  } else {
    log('\nℹ️  No AutoMem files found to remove', options.quiet);
  }
}

/**
 * Not silenced by --quiet. An entry under our name stays because it is not the one we
 * wrote, or because the record cannot say so. Our own files are removed all the same.
 */
function warnAboutKeptEntry(
  configPath: string,
  server: string,
  details: { unreadableRecord: boolean; dryRun?: boolean; extra?: string }
): void {
  const [left, removed] = details.dryRun
    ? ['would be left', 'would be removed']
    : ['was left', 'were removed'];
  const reason = details.unreadableRecord
    ? 'The record of what AutoMem wrote is damaged or from a later version, so AutoMem cannot tell whose it is.'
    : 'It is no longer the entry that AutoMem wrote: it was changed or replaced by hand.';
  console.warn(
    [
      `Warning: the MCP server "${server}" ${left} in ${configPath}. ${reason}`,
      details.extra,
      `AutoMem's own files for it ${removed}. If this server is AutoMem, remove the entry yourself.`,
    ]
      .filter(Boolean)
      .join(' ')
  );
}

/** Whether the entry that stays is for our bridge, and holds a token itself. */
const tokenNote = (entry: unknown, owned: OwnedEntry | undefined): string =>
  isForMcpBridge(entry, owned?.url) ? inlineTokenNote(entry).trim() : '';

const removedLabel = (keptEntry: boolean): string =>
  keptEntry ? 'rules and private files' : 'configuration';

function removeCopilotMcpServer(copilotDir: string, dryRun: boolean, quiet?: boolean): boolean {
  const configPath = path.join(copilotDir, 'mcp-config.json');

  if (!fs.existsSync(configPath)) {
    log('ℹ️  Copilot MCP config not found', quiet);
    return false;
  }

  if (dryRun) {
    log(`[DRY RUN] Would remove memory server from: ${configPath}`, quiet);
    return true;
  }

  try {
    const raw = fs.readFileSync(configPath, 'utf8');
    const config = JSON.parse(raw);

    const hadMemory = config?.mcpServers?.memory;
    const hadAutomem = config?.mcpServers?.automem;
    const memoryIsAutoMem = isAutoMemMcpServer(hadMemory);

    if (!memoryIsAutoMem && !hadAutomem) {
      log('ℹ️  No memory server configured in Copilot MCP config', quiet);
      return false;
    }

    if (config?.mcpServers) {
      if (memoryIsAutoMem) {
        delete config.mcpServers.memory;
      }
      delete config.mcpServers.automem;
    }

    const backupFile = `${configPath}.backup.${Date.now()}`;
    fs.copyFileSync(configPath, backupFile);
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');

    log('🗑️  Removed memory server from Copilot MCP config', quiet);
    log(`   Backup: ${backupFile}`, quiet);
    return true;
  } catch (error) {
    log(`❌ Failed to update Copilot MCP config: ${(error as Error).message}`, quiet);
    return false;
  }
}

function isAutoMemMcpServer(server: unknown): boolean {
  if (!server || typeof server !== 'object') {
    return false;
  }
  const entry = server as { command?: unknown; args?: unknown };
  const values = [entry.command, ...(Array.isArray(entry.args) ? entry.args : [])].filter(
    (value): value is string => typeof value === 'string'
  );
  return values.some((value) => value.includes('mcp-automem'));
}

/**
 * Platform → handler. A total `Record` rather than an if-chain so TypeScript rejects a
 * new `UninstallPlatform` that has no handler, and so the parity suite can assert the
 * mapping directly. Grepping the source for `options.platform === 'x'` could not: the
 * same predicate appears in the `--clean-all` and next-steps blocks below, so deleting
 * a real dispatch branch still left a match.
 */
const UNINSTALL_HANDLERS: Record<
  UninstallPlatform,
  (options: UninstallOptions) => Promise<UninstallResult | void>
> = {
  cursor: uninstallCursor,
  'claude-code': uninstallClaudeCode,
  copilot: uninstallCopilot,
  codex: uninstallCodex,
  hermes: uninstallHermes,
  grok: uninstallGrok,
};

/** Platforms with a registered uninstall handler, for the parity suite. */
export function uninstallHandlerPlatforms(): string[] {
  return Object.keys(UNINSTALL_HANDLERS);
}

export async function runUninstall(options: UninstallOptions): Promise<void> {
  log(`\n🚮 AutoMem Uninstaller`, options.quiet);
  log(`   Platform: ${options.platform}`, options.quiet);

  if (!options.yes && !options.dryRun) {
    const confirmed = await confirm(
      '\n⚠️  This will remove AutoMem configuration. Continue?',
      false
    );
    if (!confirmed) {
      log('\nUninstall cancelled.', options.quiet);
      return;
    }
  }

  // Platform-specific uninstall
  await UNINSTALL_HANDLERS[options.platform](options);

  // Clean up external changes (Claude Desktop config) if requested
  if (options.cleanAll) {
    log('\n🧹 Cleaning external configurations...', options.quiet);
    if (options.platform === 'copilot') {
      const copilotDir = options.projectDir ?? resolveCopilotHome();
      removeCopilotMcpServer(copilotDir, options.dryRun ?? false, options.quiet);
    } else {
      // Remove from Claude Desktop config (if present)
      removeClaudeDesktopMemoryServer(options.dryRun ?? false, options.quiet);
      // Remove a legacy Cursor registration left by another platform's install.
      // Skipped for `cursor` itself, where uninstallCursor already removed it and
      // this call could only ever be a no-op.
      if (options.platform !== 'cursor') removeCursorMemoryServers(options);
    }
  }

  log('\n✨ Uninstall complete!', options.quiet);

  if (options.platform === 'claude-code' && !options.cleanAll && !options.dryRun) {
    log('\nNote: To also remove the memory server from Claude Desktop config, run:', options.quiet);
    log(`  ${AUTOMEM_NPX_COMMAND} uninstall ${options.platform} --clean-all`, options.quiet);
  } else if (options.platform === 'copilot' && !options.cleanAll && !options.dryRun) {
    log('\nNote: To also remove the MCP server config from Copilot, run:', options.quiet);
    log(`  ${AUTOMEM_NPX_COMMAND} uninstall copilot --clean-all`, options.quiet);
  }

  // The installer's plugin mode installs the plugin through Claude Code and saves
  // its endpoint and API key there. Uninstall leaves both; only Claude Code can
  // remove them (`claude plugin uninstall` also deletes the saved key).
  if (options.platform === 'claude-code' && !options.dryRun) {
    log(
      '\nNote: if you installed the Claude Code plugin, it and any endpoint and API key saved for it are left in place. To remove them, run:',
      options.quiet
    );
    log('  claude plugin uninstall automem@verygoodplugins-mcp-automem', options.quiet);
  }
}

export function parseUninstallArgs(args: string[]): UninstallOptions | null {
  // Derived from AGENT_CLIENTS so a new installer client cannot quietly ship without
  // an uninstall path — it either lands here or is listed in UNINSTALL_UNSUPPORTED_CLIENTS.
  const allowed = UNINSTALL_PLATFORMS;
  if (args.length === 0 || !allowed.includes(args[0] as UninstallPlatform)) {
    const list = allowed.join(', ');
    console.error(`❌ Error: Platform required (${list})`);
    console.error(`Usage: mcp-automem uninstall <${allowed.join('|')}> [options]`);
    return null;
  }

  const options: UninstallOptions = {
    platform: args[0] as UninstallOptions['platform'],
  };

  for (let i = 1; i < args.length; i += 1) {
    const arg = args[i];
    switch (arg) {
      case '--dir':
        if (i + 1 >= args.length) {
          console.error('Error: --dir requires a path value');
          process.exit(1);
        }
        options.projectDir = args[i + 1];
        i += 1;
        break;
      case '--rules':
        if (i + 1 >= args.length) {
          console.error('Error: --rules requires a path value');
          return null;
        }
        options.rulesPath = args[i + 1];
        i += 1;
        break;
      case '--clean-all':
        options.cleanAll = true;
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
      default:
        break;
    }
  }

  return options;
}

export async function runUninstallCommand(args: string[] = []): Promise<void> {
  const options = parseUninstallArgs(args);
  if (!options) {
    process.exit(1);
  }
  await runUninstall(options);
}
