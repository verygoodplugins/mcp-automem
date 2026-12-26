import fs from 'node:fs';
import path from 'node:path';
import type { PluginCommandResult, PluginCommandRunner } from './connection.js';
import { isRecord } from './host-toolkit.js';
import { InstallError } from './install-error.js';

// What both AutoMem plugins for Claude Code need from the `claude plugin …`
// commands, the supported way to add the marketplace and install a plugin without
// the in-TUI slash commands. Output of every call is treated as secret: it is
// parsed, never copied into a message.

export const CLAUDE_CODE_MARKETPLACE_SOURCE = 'verygoodplugins/mcp-automem';
// The name Claude Code gives the marketplace once added (`claude plugin marketplace list`).
export const CLAUDE_CODE_MARKETPLACE_NAME = 'verygoodplugins-mcp-automem';
export const CLAUDE_CODE_PLUGIN_REF = `automem@${CLAUDE_CODE_MARKETPLACE_NAME}`;

// Quick reads and saves vs. calls that may clone or download the plugin.
export const CLAUDE_QUICK = { timeoutMs: 30_000 };
export const CLAUDE_SLOW = { timeoutMs: 180_000 };

export function claudePluginMarketplaceAddArgs(): string[] {
  return ['plugin', 'marketplace', 'add', CLAUDE_CODE_MARKETPLACE_SOURCE];
}

export function updateClaudeMarketplace(runCommand: PluginCommandRunner): void {
  runCommand(
    'claude',
    ['plugin', 'marketplace', 'update', CLAUDE_CODE_MARKETPLACE_NAME],
    CLAUDE_SLOW
  );
}

// A re-run that re-adds the marketplace or re-installs the plugin may exit non-zero
// just because it's already there — tolerate that rather than falling back to the
// manual commands every time.
export function isAlreadyPresent(result: PluginCommandResult): boolean {
  return /already (installed|added|exists|registered|enabled)/i.test(
    `${result.stdout}\n${result.stderr}`
  );
}

/** Add the AutoMem marketplace unless Claude Code already has it. */
export function ensureClaudeMarketplace(runCommand: PluginCommandRunner): void {
  const marketplaces = runCommand('claude', ['plugin', 'marketplace', 'list'], CLAUDE_QUICK);
  if (
    marketplaces.stdout.includes(CLAUDE_CODE_MARKETPLACE_SOURCE) ||
    /verygoodplugins[-/]mcp-automem/.test(marketplaces.stdout)
  ) {
    return;
  }
  const added = runCommand('claude', claudePluginMarketplaceAddArgs(), CLAUDE_SLOW);
  if (added.code !== 0 && !isAlreadyPresent(added)) {
    throw new InstallError(
      "Couldn't add the AutoMem marketplace via `claude plugin marketplace add`.",
      'Run the two /plugin commands inside Claude Code instead (shown below).'
    );
  }
}

function parseJson(result: PluginCommandResult): unknown {
  if (result.code !== 0) return undefined;
  try {
    return JSON.parse(result.stdout);
  } catch {
    return undefined;
  }
}

export interface ClaudePluginOptions {
  /** Names of the options that have a value. A sensitive value itself is never printed. */
  configured: unknown[];
  /** Values of the options that are not sensitive. */
  inputs: Record<string, unknown>;
}

/** An installed plugin's saved options, or undefined when they cannot be read. */
export function readClaudePluginOptions(
  ref: string,
  runCommand: PluginCommandRunner
): ClaudePluginOptions | undefined {
  const parsed = parseJson(
    runCommand('claude', ['plugin', 'configure', ref, '--json'], CLAUDE_QUICK)
  );
  if (!isRecord(parsed) || !Array.isArray(parsed.configured)) return undefined;
  return { configured: parsed.configured, inputs: isRecord(parsed.inputs) ? parsed.inputs : {} };
}

/** Where Claude Code keeps its settings and plugins, and the installer its `automem/` folder. */
export const claudeFolder = (homeDir: string): string =>
  path.resolve(process.env.CLAUDE_CONFIG_DIR || path.join(homeDir, '.claude'));

/** Whether a plugin is on in the user settings in this folder. Read without `claude`. */
export function claudePluginEnabled(folder: string, ref: string): boolean {
  try {
    const settings: unknown = JSON.parse(
      fs.readFileSync(path.join(folder, 'settings.json'), 'utf8')
    );
    return (
      isRecord(settings) &&
      isRecord(settings.enabledPlugins) &&
      settings.enabledPlugins[ref] === true
    );
  } catch {
    return false; // No such file, or one that Claude Code cannot read either.
  }
}

/** An option of a plugin that is not sensitive, from the user settings. Read without `claude`. */
export function readClaudePluginSetting(folder: string, ref: string, option: string): unknown {
  let value: unknown;
  try {
    value = JSON.parse(fs.readFileSync(path.join(folder, 'settings.json'), 'utf8'));
  } catch {
    return undefined; // No such file, or one that Claude Code cannot read either.
  }
  for (const key of ['pluginConfigs', ref, 'options', option]) {
    if (!isRecord(value)) return undefined;
    value = value[key];
  }
  return value;
}

export interface InstalledClaudePlugin {
  id: string;
  enabled: boolean;
  /** Its `memory` server as written in the plugin, with placeholders and not values. */
  memory?: Record<string, unknown>;
}

/** The plugins Claude Code has installed for the user, or undefined when the list cannot be read. */
export function listClaudePlugins(
  runCommand: PluginCommandRunner
): InstalledClaudePlugin[] | undefined {
  const parsed = parseJson(runCommand('claude', ['plugin', 'list', '--json'], CLAUDE_QUICK));
  if (!Array.isArray(parsed)) return undefined;
  return parsed.flatMap((item): InstalledClaudePlugin[] => {
    if (!isRecord(item) || typeof item.id !== 'string') return [];
    // Installed for one project only: not what the installer sets up.
    if (item.scope === 'project' || item.scope === 'local') return [];
    const memory = isRecord(item.mcpServers) ? item.mcpServers.memory : undefined;
    return [
      {
        id: item.id,
        enabled: item.enabled === true,
        ...(isRecord(memory) ? { memory } : {}),
      },
    ];
  });
}
