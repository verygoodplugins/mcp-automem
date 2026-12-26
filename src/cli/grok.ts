import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  assertEndpointFlag,
  CommonOptions,
  detectProjectName,
  log,
  type MarkedBlockMarkers,
  parseCommonFlags,
  replaceTemplateVars,
  readSavedApi,
  resolveLocalApi,
  sameFile,
  stripMarkedBlock,
  upsertMarkedBlock,
  withBackupNote,
  writeFileWithBackup,
} from './host-toolkit.js';
import {
  buildGrokAutoMemServerEntry,
  GROK_MCP_SERVER_NAME,
  isTomlServerOff,
  type GrokPaths,
  readDisabledMcpServers,
  readExistingGrokCredentials,
  readGrokServers,
  readRemovedTomlServers,
  resolveGrokPaths,
  type RemoteTomlServerEntry,
  upsertGrokMemoryServer,
  usesPrivateFile,
} from './grok-config.js';
import {
  checkRemoteConnection,
  type Connection,
  type HostSetupResult,
  type RemoteConnection,
} from './connection.js';
import { assertApiKnown, findKeptRemote, hostFolderFlag, sameHostCommand } from './kept-remote.js';
import { readOwnedEntry, removeOwnedFiles, writeRemoteEntry } from './ownership.js';
import { refuseConnectionFlags } from './connection-input.js';
import { InstallError } from './install-error.js';

export interface GrokSetupOptions extends CommonOptions {
  endpoint?: string;
  apiKey?: string;
  rulesPath?: string;
  /** How Grok reaches AutoMem. Without it: the local server, from the fields above. */
  connection?: Connection;
}

/** Header mode: the token and nothing else, as Grok's `bearer_token_file` wants it. */
export const GROK_TOKEN_FILE = 'mcp-token';

const TEMPLATE_ROOT = path.resolve(fileURLToPath(new URL('../../templates/grok', import.meta.url)));

export const GROK_RULES_START = '<!-- BEGIN AUTOMEM GROK RULES -->';
export const GROK_RULES_END = '<!-- END AUTOMEM GROK RULES -->';
const GROK_RULES_MARKERS: MarkedBlockMarkers = { start: GROK_RULES_START, end: GROK_RULES_END };

/**
 * Stands in for the project tag when the rules land in the global
 * `~/.grok/AGENTS.md`. Matches what the Claude Desktop instructions use for the
 * same reason: the file is not project-scoped, so no single slug can be correct.
 */
export const GLOBAL_PROJECT_PLACEHOLDER = '<project-slug>';

export function stripGrokRulesMarkers(existing: string): string {
  return stripMarkedBlock(existing, GROK_RULES_MARKERS);
}

/** The local server's entry, from the options, the environment or the last install. */
function resolveLocalEntry(cliOptions: GrokSetupOptions, configPath: string) {
  const { connection } = cliOptions;
  const given = connection?.transport === 'stdio' ? connection : undefined;
  const owned = readOwnedEntry(path.dirname(configPath));
  const { endpoint, apiKey, known } = resolveLocalApi({
    endpoint: given ? given.apiUrl : cliOptions.endpoint,
    apiKey: given ? given.apiKey : cliOptions.apiKey,
    configPath,
    saved: [
      readExistingGrokCredentials(configPath),
      ...readRemovedTomlServers(configPath, { owned }).map((entry) => ({
        ...readSavedApi(entry),
        off: isTomlServerOff(entry),
      })),
    ],
  });
  if (cliOptions.keepRemote) assertApiKnown(owned, known);
  return { entry: buildGrokAutoMemServerEntry(endpoint, apiKey), hasKey: Boolean(apiKey) };
}

function connectGrokToBridge(
  paths: GrokPaths,
  connection: RemoteConnection,
  options: Pick<CommonOptions, 'dryRun' | 'quiet'>
): void {
  const { home, configPath } = paths;
  const owned = readOwnedEntry(home);
  const entry: RemoteTomlServerEntry = { url: connection.mcpUrl, enabled: true };
  const privateFiles: Record<string, string> = {};
  if (connection.auth === 'header') {
    // Grok resolves a relative path against the folder it was started in.
    entry.bearer_token_file = path.resolve(home, 'automem', GROK_TOKEN_FILE);
    privateFiles[GROK_TOKEN_FILE] = connection.token;
  }
  writeRemoteEntry(
    home,
    { server: GROK_MCP_SERVER_NAME, url: connection.mcpUrl },
    {
      ...options,
      privateFiles,
      stalePrivateFiles: connection.auth === 'header' ? [] : [GROK_TOKEN_FILE],
      writeConfig: (step) => {
        upsertGrokMemoryServer(configPath, entry, { ...step, owned });
      },
    }
  );
}

export async function applyGrokSetup(cliOptions: GrokSetupOptions): Promise<HostSetupResult> {
  assertEndpointFlag(cliOptions.endpoint);
  const paths = resolveGrokPaths({ dir: cliOptions.targetDir });
  const projectName = cliOptions.projectName ?? detectProjectName();
  const remote =
    cliOptions.connection?.transport === 'remote'
      ? checkRemoteConnection(cliOptions.connection)
      : undefined;
  const rulesPath = cliOptions.rulesPath ?? paths.agentsPath;

  // `--rules` pointing at config.toml (directly or through a symlink) would write the
  // server entry as TOML and then overwrite the whole file with Markdown rules,
  // destroying the registration it just made and leaving Grok an unparseable config.
  // The same goes for the files that setup keeps beside it.
  const reserved = ['mcp-entry.json', GROK_TOKEN_FILE].map((name) =>
    path.join(paths.home, 'automem', name)
  );
  if ([paths.configPath, ...reserved].some((file) => sameFile(rulesPath, file))) {
    throw new InstallError(
      `Refusing to write AutoMem rules to ${rulesPath}: that is the Grok config file or one of AutoMem's own files. ` +
        'Point --rules at a Markdown rules file (for example <grok-home>/AGENTS.md).'
    );
  }
  const disabledServers = readDisabledMcpServers(paths.configPath);

  // ~/.grok/AGENTS.md is injected into every Grok session regardless of which repo it
  // runs in, so no single project tag can be correct there — a baked-in slug hard-gates
  // every later recall and mistags every store, silently, because tags filter before
  // scoring. The decision is the target file, not the flags: `--name` with the default
  // path, or `--rules` pointed at the global file, are still writing the global file.
  // Compared by file identity, not spelling: the global rules are commonly a symlink
  // into a dotfiles repo, and `--rules <the real target>` addresses the same file.
  const writesGlobalRules = sameFile(rulesPath, paths.agentsPath);
  const rulesProjectName = writesGlobalRules ? GLOBAL_PROJECT_PLACEHOLDER : projectName;

  log(`\n🔧 Setting up Grok AutoMem for: ${projectName}`, cliOptions.quiet);
  log(`📁 Grok home: ${paths.home}`, cliOptions.quiet);
  log(`📄 Config: ${paths.configPath}`, cliOptions.quiet);
  log(`📄 Rules: ${rulesPath}\n`, cliOptions.quiet);

  // Everything that can reject the run happens before anything is written. Both the
  // rules content and the server entry are computed up front: upsertMarkedBlock
  // throws on a stray marker, and building the entry is pure. Validating after the
  // config write would leave a failed run having already replaced the live endpoint and
  // credentials while telling the user to repair their rules file and re-run.
  const templateContent = fs.readFileSync(path.join(TEMPLATE_ROOT, 'memory-rules.md'), 'utf8');
  const processed = replaceTemplateVars(templateContent, {
    PROJECT_NAME: rulesProjectName,
  });
  const existingContent = fs.existsSync(rulesPath) ? fs.readFileSync(rulesPath, 'utf8') : null;
  const finalContent = upsertMarkedBlock(existingContent, processed, GROK_RULES_MARKERS, rulesPath);

  const kept = cliOptions.keepRemote
    ? findKeptRemote(readGrokServers(paths.configPath), {
        host: 'grok',
        configPath: paths.configPath,
        name: GROK_MCP_SERVER_NAME,
        owned: readOwnedEntry(paths.home),
        isOwn: (entry) => usesPrivateFile(entry, paths.configPath),
        switchCommand: sameHostCommand('grok', {
          dir: hostFolderFlag(paths.home, '.grok', cliOptions.targetDir),
          rules: cliOptions.rulesPath,
          name: cliOptions.projectName,
        }),
      })
    : undefined;
  let missingKey = false;
  if (kept) {
    console.error(kept.text);
  } else if (remote) {
    connectGrokToBridge(paths, remote, cliOptions);
  } else {
    const { entry, hasKey } = resolveLocalEntry(cliOptions, paths.configPath);
    missingKey = !hasKey;
    const result = upsertGrokMemoryServer(paths.configPath, entry, {
      dryRun: cliOptions.dryRun,
      quiet: cliOptions.quiet,
      owned: readOwnedEntry(paths.home),
    });
    // The entry is local now: nothing of an earlier remote one stays.
    removeOwnedFiles(paths.home, [GROK_TOKEN_FILE], {
      dryRun: cliOptions.dryRun,
      unreadableRecord: true,
    });

    if (result.method === 'toml' && result.changed) {
      log(
        `✅ Registered AutoMem MCP server (mcp_servers.${GROK_MCP_SERVER_NAME})`,
        cliOptions.quiet
      );
    }
  }

  writeFileWithBackup(rulesPath, finalContent, cliOptions);

  // Diagnostics describe existing state rather than work performed, so they belong in
  // the preview too — a dry run is exactly when someone wants to hear about them.
  const diagnostics: string[] = [];
  if (missingKey) {
    diagnostics.push(
      '  ⚠️  No AUTOMEM_API_KEY set — use the server AUTOMEM_API_TOKEN value; local servers need it too'
    );
  }
  if (disabledServers.includes(GROK_MCP_SERVER_NAME)) {
    // This top-level list gates MCP servers independently of a server's own `enabled`
    // flag, so the install can look successful while AutoMem never loads.
    diagnostics.push(
      `  ⚠️  "${GROK_MCP_SERVER_NAME}" is listed in disabled_mcp_servers — Grok may ignore the server entry.`,
      `      Remove it from that list in ${path.basename(paths.configPath)} to enable AutoMem.`
    );
  }

  // A dry run has written nothing, so it must not claim it did. The per-step
  // "[DRY RUN] Would …" lines above are the whole report of pending work.
  if (cliOptions.dryRun) {
    log('\n📊 Dry run — no files were changed.', cliOptions.quiet);
    for (const line of diagnostics) log(line, cliOptions.quiet);
    return { stepsToDo: [] };
  }

  log('\n📊 Configuration Status:', cliOptions.quiet);
  if (!kept) {
    log(
      `  ✅ mcp_servers.${GROK_MCP_SERVER_NAME} written to ${path.basename(paths.configPath)}`,
      cliOptions.quiet
    );
  }
  log(`  ✅ AutoMem rules installed in ${path.basename(rulesPath)}`, cliOptions.quiet);
  for (const line of diagnostics) log(line, cliOptions.quiet);

  log('\n✨ Grok AutoMem setup complete! Next steps:', cliOptions.quiet);
  log('  1. Start a new Grok session (existing sessions keep the old MCP child)', cliOptions.quiet);
  if (kept) return { stepsToDo: [] };
  log(
    `  2. Confirm: grok mcp list  →  memory: ${remote ? remote.mcpUrl : 'npx -y @verygoodplugins/mcp-automem@latest'}`,
    cliOptions.quiet
  );
  log(
    remote?.auth === 'oauth'
      ? '  3. Sign in: run /mcps, select memory, press i'
      : '  3. Prefer native config.toml over Claude/Cursor compat imports for AutoMem',
    cliOptions.quiet
  );
  return { stepsToDo: [] };
}

function parseArgs(args: string[]): GrokSetupOptions {
  let endpoint: string | undefined;
  let apiKey: string | undefined;
  let rulesPath: string | undefined;
  const common = parseCommonFlags(args, {
    '--endpoint': { kind: 'value', set: (v) => (endpoint = v) },
    '--api-key': { kind: 'value', set: (v) => (apiKey = v) },
    '--rules': { kind: 'value', set: (v) => (rulesPath = v) },
  });
  return { ...common, endpoint, apiKey, rulesPath };
}

export async function runGrokSetup(args: string[] = []): Promise<void> {
  refuseConnectionFlags(args, 'grok');
  const options = parseArgs(args);
  await withBackupNote([resolveGrokPaths({ dir: options.targetDir }).configPath], () =>
    applyGrokSetup({ ...options, keepRemote: !options.endpoint })
  );
}
