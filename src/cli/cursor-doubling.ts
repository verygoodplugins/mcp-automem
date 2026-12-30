import fs from 'node:fs';
import path from 'node:path';
import { CLAUDE_CODE_PLUGIN_REF, claudePluginEnabled } from './claude-plugin.js';
import { signInStep } from './connection-input.js';
import type { RemoteConnection } from './connection.js';
import {
  CURSOR_PLUGIN_NAME,
  CURSOR_REMOTE_PLUGIN_NAME,
  cursorMarketplaceDownloads,
} from './cursor-plugin.js';
import { sameFile } from './host-toolkit.js';
import { AUTOMEM_NPX_COMMAND } from './templates.js';
import type { CursorFileInstallPlan, CursorLocalPluginPlan } from './install.js';
import { PACKAGE_METADATA } from '../plugin-packages/metadata.js';

// Cursor loads AutoMem from ~/.cursor/mcp.json and from a local plugin alike. Two local
// servers are an old, known state that the installer warns about. When one of the two is
// an MCP bridge, Cursor must end with one server, so that is settled here.

/** What the user has to do before the installer can connect Cursor. */
export interface CursorBlock {
  reason: string;
  /** To run in this order, after the step in `reason`. */
  commands: string[];
}

/** Where Cursor looks for Claude Code's plugins. It knows no variable of Claude Code. */
const claudeFolderForCursor = (homeDir: string): string => path.join(homeDir, '.claude');

/**
 * The folder of the copy of the plugin that Cursor loads from Claude Code. Undefined when it
 * loads none: the plugin is off, or Claude Code lists no copy that is installed for the user.
 */
function findClaudeCopy(homeDir: string): string | undefined {
  const folder = claudeFolderForCursor(homeDir);
  if (!claudePluginEnabled(folder, CLAUDE_CODE_PLUGIN_REF)) return undefined;
  try {
    const file = path.join(folder, 'plugins', 'installed_plugins.json');
    const { plugins } = JSON.parse(fs.readFileSync(file, 'utf8'));
    const installs: Array<{ scope?: string; installPath: string }> =
      plugins[CLAUDE_CODE_PLUGIN_REF];
    return path.resolve(installs.find((install) => install.scope === 'user')!.installPath);
  } catch {
    return undefined; // Cursor cannot read it either.
  }
}

/**
 * Whether that copy can use the connection that the installer saves with the local Cursor
 * plugin. Its Cursor manifest says so.
 */
function usesSavedConnection(copy: string): boolean {
  try {
    const manifest = path.join(copy, '.cursor-plugin', 'plugin.json');
    return fs.readFileSync(manifest, 'utf8').includes('AUTOMEM_FALLBACK_CONNECTION');
  } catch {
    return false;
  }
}

/** `claude`, for the files that Cursor reads. The variables of this shell can name others. */
function claudeForCursor(homeDir: string): string {
  const folder = claudeFolderForCursor(homeDir);
  const plugins = path.join(folder, 'plugins');
  const { CLAUDE_CONFIG_DIR, CLAUDE_CODE_PLUGIN_CACHE_DIR } = process.env;
  const elsewhere = [
    ...(CLAUDE_CONFIG_DIR && !sameFile(CLAUDE_CONFIG_DIR, folder) ? ['CLAUDE_CONFIG_DIR'] : []),
    ...(CLAUDE_CODE_PLUGIN_CACHE_DIR && !sameFile(CLAUDE_CODE_PLUGIN_CACHE_DIR, plugins)
      ? ['CLAUDE_CODE_PLUGIN_CACHE_DIR']
      : []),
  ];
  return elsewhere.length > 0
    ? `env ${elsewhere.map((name) => `-u ${name}`).join(' ')} claude`
    : 'claude';
}

/**
 * What is wrong with this connection of Cursor when `automem` is on in Claude Code, whose
 * plugins Cursor loads as well. Undefined when nothing is.
 */
export function claudeCopyStep(params: {
  homeDir: string;
  cursorMode: 'plugin' | 'files';
  connection?: RemoteConnection;
}): { hint: string; replaces: boolean } | undefined {
  const { homeDir, cursorMode, connection } = params;
  const copy = findClaudeCopy(homeDir);
  if (!copy) return undefined;
  const usesSaved = usesSavedConnection(copy);
  const replaces = cursorMode === 'plugin';
  // The copy takes the place of a local Cursor plugin and works from its saved connection.
  if (replaces && !connection && usesSaved) return undefined;

  const claude = claudeForCursor(homeDir);
  const update = `update it with  ${claude} plugin update ${CLAUDE_CODE_PLUGIN_REF} --scope user  (Cursor needs version 0.20.0 or newer of it)`;
  const switchOff = `witch that plugin off with  ${claude} plugin disable ${CLAUDE_CODE_PLUGIN_REF} --scope user , which also takes AutoMem out of Claude Code. If Cursor still uses it, reload its window.`;
  if (replaces && !connection) {
    return {
      replaces,
      hint:
        "Cursor loads Claude Code's copy of the AutoMem plugin instead of this one. That copy is too old to use the connection saved for Cursor. Depending on its version, memory calls in Cursor are refused or go to http://127.0.0.1:8001. " +
        `In Claude Code, ${update}. Or s${switchOff}`,
    };
  }
  const problem = replaces
    ? "Cursor loads Claude Code's copy of the AutoMem plugin instead of this one, and that copy does not use the MCP bridge."
    : "Cursor also loads Claude Code's copy of the AutoMem plugin, so every memory tool appears twice.";
  const signIn =
    replaces && connection?.auth === 'oauth'
      ? ` Then sign in: ${signInStep('cursor', { claudeCodeMode: 'plugin', cursorMode })}.`
      : '';
  // The installer replaces its own bridge entry by itself, but leaves local files in place.
  const first = replaces || connection ? '' : `${AUTOMEM_NPX_COMMAND} uninstall cursor && `;
  return {
    replaces,
    hint:
      `${problem} S${switchOff}${signIn} ` +
      `Or keep it${usesSaved ? '' : `, ${update},`} and give Cursor a local plugin, whose saved connection that copy then uses: ` +
      // Last, so that it can be pasted.
      `set AUTOMEM_API_KEY to the API key of your AutoMem server and run: ${first}${AUTOMEM_NPX_COMMAND} ` +
      'install --clients cursor --cursor-mode plugin --transport stdio --target existing --endpoint YOUR_API_URL',
  };
}

/**
 * What to do about the AutoMem plugins from a Cursor marketplace, which the installer can
 * neither see for sure nor remove. One step for each plugin that Cursor has downloaded:
 * - `automem` has the server id of the plugin that the installer copies, and Cursor runs it
 *   instead of that one. Beside a files setup it is a second server.
 * - `automem-remote` has a server id of its own. Once its Remote MCP URL is filled in, Cursor
 *   runs it beside whatever this run sets up, a plugin on either connection or the files, so
 *   every memory tool appears twice.
 * Each step is conditional, because the download stays when the plugin is removed. The guide
 * has the way to keep a marketplace copy instead.
 */
export function marketplaceCopyStep(params: {
  homeDir: string;
  cursorMode: 'plugin' | 'files';
  connection?: RemoteConnection;
}): string[] {
  const downloads = cursorMarketplaceDownloads(params.homeDir);
  const files = params.cursorMode === 'files';
  const remote = PACKAGE_METADATA.remoteDisplayName;
  const sameId = files
    ? 'In Cursor, open Customize and remove AutoMem if it is listed there. With that marketplace copy too, every memory tool appears twice.'
    : params.connection
      ? 'In Cursor, open Customize and remove AutoMem if it is listed without the Local tag. Cursor would run that marketplace copy instead of this one.'
      : 'In Cursor, open Customize. If AutoMem is listed without the Local tag too, Cursor runs that marketplace copy, with the connection in its own form. Keep one of the two. If you keep the marketplace one, fill in its form before you remove the Local copy.';
  // The same on the MCP bridge and on the AutoMem API: the two servers never replace each other.
  const ownId = files
    ? `In Cursor, open Customize and remove ${remote} if it is listed there. With that marketplace copy too, every memory tool can appear twice.`
    : `In Cursor, open Customize. If ${remote} is listed too, keep only one AutoMem plugin: with two, every memory tool can appear twice. If you keep ${remote}, check its form and its sign-in before you remove the others.`;
  return [
    ...(downloads.includes(CURSOR_PLUGIN_NAME) ? [sameId] : []),
    ...(downloads.includes(CURSOR_REMOTE_PLUGIN_NAME) ? [ownId] : []),
  ];
}

export interface CursorDoubling {
  files?: CursorFileInstallPlan;
  plugin?: CursorLocalPluginPlan;
  /** Set when nothing of Cursor may be changed in this run. */
  blocked?: CursorBlock;
  /** Said once the other registration is gone. Names also the project files that stay. */
  removalNote?: string;
}

/** For a sentence. Of hooks.json only the entry is meant. */
export const nameCursorFiles = (files: readonly string[]): string =>
  files
    .map((file) => (path.basename(file) === 'hooks.json' ? `the AutoMem entry in ${file}` : file))
    .join(' and ');

export function decideCursorDoubling(params: {
  files?: CursorFileInstallPlan;
  plugin?: CursorLocalPluginPlan;
  /** Whether this run connects Cursor to an MCP bridge. */
  toBridge: boolean;
  /** Whether the user was asked about the removals, so that `remove` is an answer. */
  asked: boolean;
  /** Repeats this run. */
  installCommand: string;
  uninstallCommand: string;
}): CursorDoubling {
  const { toBridge, asked, installCommand } = params;
  let { files, plugin } = params;
  const changed = files?.changed ?? [];
  // Who agrees to the removal sees every file in the plan, and a copy of each stays.
  if (files && asked && files.remove) {
    files = { ...files, paths: [...new Set([...files.paths, ...changed])] };
  }
  if (!toBridge && !files?.bridge && !plugin?.bridge) return { files, plugin };

  // Unasked, only what the installer provably wrote goes.
  if (files && !asked) {
    files = { ...files, remove: files.own === true };
    if (files.remove && changed.length > 0) {
      const paths = files.paths.filter((file) => !changed.includes(file));
      files = { ...files, paths, keep: changed };
    }
  }
  if (plugin && !asked) plugin = { ...plugin, remove: true };

  const byHand = files?.projectRegistrations ?? [];
  let blocked: CursorBlock | undefined;
  if (byHand.length > 0) {
    blocked = {
      reason: `Remove the AutoMem server from ${byHand.join(' and ')} by hand.`,
      commands: [installCommand],
    };
  } else if (files && files.paths.length > 0 && !files.remove) {
    blocked = {
      reason: `${files.paths[0]} still has an AutoMem setup${files.own ? '' : ' that the installer did not write in this form'}. Uninstall it first.`,
      commands: [params.uninstallCommand, installCommand],
    };
  } else if (plugin && !plugin.remove) {
    blocked = {
      reason: `The AutoMem Cursor plugin is still installed. Delete ${plugin.path} first.`,
      commands: [installCommand],
    };
  }
  if (blocked) return { files, plugin, blocked };

  const removed = [...(files?.remove ? files.paths : []), ...(plugin?.remove ? [plugin.path] : [])];
  const keep = files?.keep ?? [];
  const notes = [
    ...(removed.length > 0
      ? [
          `Cursor: removed the earlier AutoMem setup from ${removed.join(' and ')}, so that AutoMem loads once.`,
        ]
      : []),
    ...(keep.length > 0
      ? [
          `Cursor: left ${nameCursorFiles(keep)} in place. That is not exactly what this version of the installer writes: ` +
            'you may have changed it, or another version wrote it. Cursor still uses it beside the plugin. If you do not need it, remove it by hand.',
        ]
      : []),
  ];
  return { files, plugin, ...(notes.length > 0 ? { removalNote: notes.join(' ') } : {}) };
}
