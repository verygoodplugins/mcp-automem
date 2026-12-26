import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  CommonOptions,
  detectProjectName,
  log,
  type MarkedBlockMarkers,
  parseCommonFlags,
  replaceTemplateVars,
  sameFile,
  upsertMarkedBlock,
  withBackupNote,
  writeFileWithBackup,
} from './host-toolkit.js';
import {
  configureCodexMemory,
  configureCodexRemote,
  readCodexServers,
  resolveCodexPaths,
  type CodexPaths,
} from './codex-config.js';
import type {
  Connection,
  HostSetupResult,
  PluginCommandRunner,
  RemoteConnection,
} from './connection.js';
import { defaultPluginCommand } from './plugin-command.js';
import { GROK_MCP_SERVER_NAME, usesPrivateFile } from './grok-config.js';
import { findKeptRemote, hostFolderFlag, sameHostCommand } from './kept-remote.js';
import { readOwnedEntry } from './ownership.js';
import { AUTOMEM_NPX_COMMAND } from './templates.js';
import { refuseConnectionFlags, signInStep } from './connection-input.js';
import { CLIENT_GUIDES } from './clients.js';
import { FIRST_RECALL_STEP, renderFinish } from './ui/finish.js';
import { InstallError } from './install-error.js';

export interface CodexSetupOptions extends CommonOptions {
  rulesPath?: string; // default: ./AGENTS.md
  endpoint?: string;
  apiKey?: string;
  /** How Codex reaches AutoMem. Without it: the local server, from the two fields above. */
  connection?: Connection;
  /** Runs `codex mcp get`. Tests replace it. */
  runCommand?: PluginCommandRunner;
}

const TEMPLATE_ROOT = path.resolve(
  fileURLToPath(new URL('../../templates/codex', import.meta.url))
);

export const CODEX_RULES_START = '<!-- BEGIN AUTOMEM CODEX RULES -->';
export const CODEX_RULES_END = '<!-- END AUTOMEM CODEX RULES -->';
export const CODEX_RULES_MARKERS: MarkedBlockMarkers = {
  start: CODEX_RULES_START,
  end: CODEX_RULES_END,
};
export const CODEX_USAGE = `CODEX SETUP:
  ${AUTOMEM_NPX_COMMAND} codex [options]

  Options:
    --dir <path>          Codex home directory (default: $CODEX_HOME or ~/.codex)
    --name <name>         Project name (auto-detected if not provided)
    --rules <path>        Target rules file (default: ./AGENTS.md)
    --endpoint <url>      AutoMem endpoint (default: $AUTOMEM_API_URL or http://127.0.0.1:8001)
    --api-key <key>       API key (or use $AUTOMEM_API_KEY)
    --dry-run             Show what would be changed
    --quiet               Suppress output`;

/**
 * Whether the installed Codex can take its headers from a command. It is asked about an
 * entry in a temporary home, so the user's configuration is written once, in the form
 * that this Codex reads, and the token is saved only where it is used.
 */
function readsHeadersHelper(runCommand: PluginCommandRunner): boolean {
  let home: string | undefined;
  try {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-codex-'));
    fs.writeFileSync(
      path.join(home, 'config.toml'),
      `[mcp_servers.${GROK_MCP_SERVER_NAME}]\nurl = "https://bridge.invalid/mcp"\nhttp_headers_helper = "true"\n`
    );
    const { code, stdout } = runCommand('codex', ['mcp', 'get', GROK_MCP_SERVER_NAME], {
      env: { CODEX_HOME: home },
      timeoutMs: 30_000,
    });
    // Codex prints a field it knows but did not get as `-`, and the value it got as
    // `<redacted>`. An older one does not print the field, or fails.
    return code === 0 && /^\s*http_headers_helper:[ \t]*(?!-?[ \t]*$)\S/m.test(stdout);
  } catch {
    return false; // No temporary folder: the token then comes from the environment.
  } finally {
    if (home) fs.rmSync(home, { recursive: true, force: true });
  }
}

function connectCodexToBridge(
  paths: CodexPaths,
  connection: RemoteConnection,
  options: CodexSetupOptions
): HostSetupResult {
  const { dryRun, quiet, runCommand = defaultPluginCommand } = options;
  const target = { paths, connection, dryRun, quiet };
  if (connection.auth === 'oauth') {
    configureCodexRemote({ ...target, tokenFrom: 'file' });
    return { stepsToDo: [] };
  }
  // The helper is a POSIX shell command. A preview does not run Codex.
  const usesFile = process.platform !== 'win32' && (dryRun || readsHeadersHelper(runCommand));
  configureCodexRemote({ ...target, tokenFrom: usesFile ? 'file' : 'environment' });
  if (usesFile) return { stepsToDo: [] };
  return {
    stepsToDo: [
      'Codex: this Codex did not confirm that it can read the token from a file. Export AUTOMEM_MCP_TOKEN, set to the API token of the AutoMem server behind the bridge, before you start Codex.',
    ],
  };
}

export async function applyCodexSetup(cliOptions: CodexSetupOptions): Promise<HostSetupResult> {
  const projectName = cliOptions.projectName ?? detectProjectName();
  const rulesPath = cliOptions.rulesPath ?? path.join(process.cwd(), 'AGENTS.md');
  const paths = resolveCodexPaths({ dir: cliOptions.targetDir });
  if (
    [
      paths.configPath,
      paths.connectionPath,
      paths.headersPath,
      path.join(paths.home, 'automem', 'mcp-entry.json'),
    ].some((file) => sameFile(file, rulesPath))
  ) {
    throw new InstallError(
      'Refusing to write Codex rules over the MCP configuration or connection file.'
    );
  }

  const vars = {
    PROJECT_NAME: projectName,
  };

  log(`\n🔧 Setting up Codex AutoMem rules for: ${projectName}`, cliOptions.quiet);
  log(`📄 Target rules file: ${rulesPath}\n`, cliOptions.quiet);

  const templateContent = fs.readFileSync(path.join(TEMPLATE_ROOT, 'memory-rules.md'), 'utf8');
  const processed = replaceTemplateVars(templateContent, vars);

  const existingContent = fs.existsSync(rulesPath) ? fs.readFileSync(rulesPath, 'utf8') : null;
  const finalContent = upsertMarkedBlock(
    existingContent,
    processed,
    CODEX_RULES_MARKERS,
    rulesPath
  );
  const { connection } = cliOptions;
  const kept = cliOptions.keepRemote
    ? findKeptRemote(readCodexServers(paths.configPath), {
        host: 'codex',
        configPath: paths.configPath,
        name: GROK_MCP_SERVER_NAME,
        owned: readOwnedEntry(paths.home),
        isOwn: (entry) => usesPrivateFile(entry, paths.configPath),
        switchCommand: sameHostCommand('codex', {
          dir: hostFolderFlag(paths.home, '.codex', cliOptions.targetDir),
          rules: cliOptions.rulesPath,
          name: cliOptions.projectName,
        }),
      })
    : undefined;
  let result: HostSetupResult = { stepsToDo: [] };
  if (kept) {
    console.error(kept.text);
  } else if (connection?.transport === 'remote') {
    result = connectCodexToBridge(paths, connection, cliOptions);
  } else {
    configureCodexMemory({
      paths,
      endpoint: connection ? connection.apiUrl : cliOptions.endpoint,
      apiKey: connection ? connection.apiKey : cliOptions.apiKey,
      keepRemote: cliOptions.keepRemote,
      dryRun: cliOptions.dryRun,
      quiet: cliOptions.quiet,
    });
  }
  writeFileWithBackup(rulesPath, finalContent, cliOptions);

  log('\n📊 Configuration Status:', cliOptions.quiet);
  log(
    cliOptions.dryRun
      ? '  ℹ️ Dry run — no files changed.'
      : `  ✅ AutoMem ${kept ? 'project rules' : 'MCP server and project rules'} installed.`,
    cliOptions.quiet
  );
  if (!kept && connection?.transport !== 'remote') {
    log(
      `  🔒 Connection ${cliOptions.dryRun ? 'would be stored' : 'stored'} in ${paths.connectionPath}`,
      cliOptions.quiet
    );
  }
  for (const step of result.stepsToDo) log(`  ⚠️  ${step}`, cliOptions.quiet);
  if (cliOptions.dryRun) return result;

  log(
    renderFinish({
      title: 'Codex is set up. To finish:',
      steps: [
        ...(connection?.transport === 'remote' && connection.auth === 'oauth'
          ? [{ text: `Sign in: ${signInStep('codex')}` }]
          : []),
        FIRST_RECALL_STEP,
      ],
      guides: [{ label: 'Codex', url: CLIENT_GUIDES.codex }],
    }),
    cliOptions.quiet
  );
  return result;
}

function parseArgs(args: string[]): CodexSetupOptions {
  let rulesPath: string | undefined;
  let endpoint: string | undefined;
  let apiKey: string | undefined;
  const common = parseCommonFlags(args, {
    '--rules': { kind: 'value', set: (v) => (rulesPath = v) },
    '--endpoint': { kind: 'value', set: (v) => (endpoint = v) },
    '--api-key': { kind: 'value', set: (v) => (apiKey = v) },
  });
  return { ...common, rulesPath, endpoint, apiKey };
}

export async function runCodexSetup(args: string[] = []): Promise<void> {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(CODEX_USAGE);
    return;
  }
  refuseConnectionFlags(args, 'codex');
  const options = parseArgs(args);
  await withBackupNote([resolveCodexPaths({ dir: options.targetDir }).configPath], () =>
    applyCodexSetup({ ...options, keepRemote: !options.endpoint })
  );
}
