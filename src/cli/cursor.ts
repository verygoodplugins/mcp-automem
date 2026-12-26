import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  detectProjectName,
  log,
  parseCommonFlags,
  replaceTemplateVars,
  withBackupNote,
  writeFileWithBackup,
} from './host-toolkit.js';
import type { Connection, HostSetupResult } from './connection.js';
import { removeOwnedFiles, writeRemoteEntry } from './ownership.js';
import {
  cursorMcpConfigPath,
  planCursorHooks,
  planCursorMcpSetup,
  writeCursorMcpDocument,
} from './cursor-config.js';
import { claudeCopyStep } from './cursor-doubling.js';
import { CURSOR_PLUGIN_NAME, cursorLocalPluginDir, readCursorPluginName } from './cursor-plugin.js';
import { AUTOMEM_NPX_COMMAND } from './templates.js';
import { refuseConnectionFlags } from './connection-input.js';
import { InstallError } from './install-error.js';

export interface CursorSetupOptions {
  targetDir?: string;
  projectDir?: string;
  projectName?: string;
  endpoint?: string;
  apiKey?: string;
  dryRun?: boolean;
  quiet?: boolean;
  skipPrompts?: boolean;
  /** See CommonOptions. */
  keepRemote?: boolean;
  /** How Cursor reaches AutoMem. Without it: the local server, from the fields above. */
  connection?: Connection;
}

const TEMPLATE_ROOT = fileURLToPath(new URL('../../templates/cursor/', import.meta.url));

export async function applyCursorSetup(options: CursorSetupOptions): Promise<HostSetupResult> {
  const projectDir = path.resolve(options.projectDir ?? process.cwd());
  const projectName = options.projectName ?? detectProjectName(projectDir);
  const rulePath = path.resolve(
    options.targetDir ?? path.join(projectDir, '.cursor', 'rules'),
    'automem.mdc'
  );
  const hooksPath = path.join(projectDir, '.cursor', 'hooks.json');
  const scriptPath = path.join(projectDir, '.cursor', 'hooks', 'automem-session-start.mjs');

  // Preflight every JSON document and read every template before making any changes.
  const mcp = planCursorMcpSetup(projectDir, options);
  const hooks = planCursorHooks(hooksPath);
  const vars = {
    PROJECT_NAME: projectName,
    MCP_SERVER_NAME: mcp.serverName,
    MCP_TOOL_PREFIX: `mcp_${mcp.serverName.replace(/[^A-Za-z0-9_]/g, '_')}_`,
  };
  const rule = replaceTemplateVars(
    fs.readFileSync(path.join(TEMPLATE_ROOT, 'automem.mdc.template'), 'utf8'),
    vars
  );
  // Runtime values are serialized as JavaScript strings, never interpolated into code.
  const script = fs
    .readFileSync(path.join(TEMPLATE_ROOT, 'session-start.mjs.template'), 'utf8')
    .replace('"{{CURSOR_RECALL_CONTEXT}}"', () =>
      JSON.stringify(
        replaceTemplateVars(
          fs.readFileSync(path.join(TEMPLATE_ROOT, 'session-start-context.md'), 'utf8'),
          vars
        )
      )
    );

  log(`\nSetting up Cursor AutoMem for ${projectName}`, options.quiet);
  for (const name of mcp.removed) {
    const did = options.dryRun ? '[DRY RUN] Would remove' : 'Removing';
    log(`${did} the second AutoMem server, ${name}`, options.quiet);
  }
  const hostHome = path.dirname(mcp.configPath);
  if (mcp.kept) {
    console.error(mcp.kept.text);
  } else if (mcp.remoteUrl) {
    writeRemoteEntry(
      hostHome,
      { server: mcp.serverName, url: mcp.remoteUrl },
      {
        dryRun: options.dryRun,
        quiet: options.quiet,
        writeConfig: (step) => writeCursorMcpDocument(mcp.configPath, mcp.document, step),
      }
    );
  } else {
    writeCursorMcpDocument(mcp.configPath, mcp.document, options);
    removeOwnedFiles(hostHome, [], { dryRun: options.dryRun, unreadableRecord: true });
  }
  writeFileWithBackup(rulePath, rule, options);
  writeFileWithBackup(scriptPath, script, options);
  writeFileWithBackup(hooksPath, `${JSON.stringify(hooks, null, 2)}\n`, options);
  log(
    options.dryRun
      ? '\nCursor setup preview complete; no files changed.'
      : `\nCursor ${mcp.kept ? 'rule and hook' : 'configuration'} installed. Open a new Agent conversation${mcp.kept ? '' : ' and approve the memory MCP server when prompted'}.`,
    options.quiet
  );
  log(
    'The session-start hook guides recall; the always-on rule supplies the fallback. Memory storage remains model-judged.',
    options.quiet
  );
  if (options.connection?.transport === 'remote' && options.connection.auth === 'oauth') {
    log(`Then open Settings, MCP, and sign in to ${mcp.serverName}.`, options.quiet);
  }
  return { stepsToDo: [] };
}

/**
 * For a run that only writes files. The installed plugin has a server, rule and hook of its
 * own. The guided installer does not call this, because it can remove the plugin itself.
 */
function assertNoCursorPlugin(): void {
  const pluginDir = cursorLocalPluginDir();
  if (readCursorPluginName(pluginDir) !== CURSOR_PLUGIN_NAME) return;
  throw new InstallError(
    `Refusing to add a second AutoMem server: the AutoMem plugin in ${pluginDir} already gives Cursor one, with its own rule and hook. ` +
      `To use files instead, first run: ${AUTOMEM_NPX_COMMAND} uninstall cursor`
  );
}

/** The setup as a command runs it. Its notes go to stderr also with --quiet. */
export async function runCursorSetupWithNotes(options: CursorSetupOptions): Promise<void> {
  assertNoCursorPlugin();
  await withBackupNote([cursorMcpConfigPath()], () => applyCursorSetup(options));
  const copy = claudeCopyStep({ homeDir: os.homedir(), cursorMode: 'files' });
  if (copy) console.error(`Warning: ${copy.hint}`);
}

export async function runCursorSetup(args: string[] = []): Promise<void> {
  refuseConnectionFlags(args, 'cursor');
  let endpoint: string | undefined;
  let apiKey: string | undefined;
  const common = parseCommonFlags(args, {
    '--endpoint': {
      kind: 'value',
      set: (value) => {
        endpoint = value;
      },
    },
    '--api-key': {
      kind: 'value',
      set: (value) => {
        apiKey = value;
      },
    },
    '--desc': { kind: 'value', set: () => {} },
    '--description': { kind: 'value', set: () => {} },
  });
  await runCursorSetupWithNotes({
    ...common,
    endpoint,
    apiKey,
    skipPrompts: common.yes,
    keepRemote: !endpoint,
  });
}
