import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  assertEndpointFlag,
  CommonOptions,
  describeMarkedBlockDefect,
  detectProjectName,
  isAutoMemServerEntry,
  isRecord,
  log,
  type MarkedBlockMarkers,
  parseCommonFlags,
  replaceTemplateVars,
  AUTOMEM_API_KEY_NAMES,
  AUTOMEM_ENDPOINT_NAMES,
  backupPath,
  copyConfigBackup,
  mergeEnvContent,
  readEndpointFrom,
  removeEnvContentKeys,
  readSavedApi,
  resolveLocalApi,
  sameFile,
  sameMcpUrl,
  scanMarkedBlock,
  upsertMarkedBlock,
  withBackupNote,
  withUserSettings,
  writeFileWithBackup,
} from './host-toolkit.js';
import { CODEX_RULES_MARKERS } from './codex.js';
import {
  assertReplaceableMcpServer,
  buildAutoMemServerEntry,
  buildRemoteAutoMemServerEntry,
  findDoubledHermesServers,
  HERMES_BRIDGE_TOKEN_NAME,
  isHermesServerOff,
  isOwnLocalHermesServer,
  type HermesRun,
  planHermesTokenLine,
  readCredentialsFromEnvFile,
  readExistingHermesCredentials,
  readHermesMemoryProvider,
  readHermesServers,
  removeHermesMemoryProvider,
  removeMcpServerEntry,
  resolveHermesPaths,
  upsertHermesMemoryProvider,
  upsertMcpServer,
  upsertViaYaml,
} from './hermes-config.js';
import {
  checkRemoteConnection,
  type Connection,
  type HostSetupResult,
  type RemoteConnection,
} from './connection.js';
import {
  asksForRemote,
  expandConnectionArgs,
  parseConnectionFlags,
  type ConnectionFlags,
  signInStep,
} from './connection-input.js';
import { CLIENT_GUIDES } from './clients.js';
import { FIRST_RECALL_STEP, renderFinish } from './ui/finish.js';
import {
  findKeptRemote,
  hostFolderFlag,
  sameHostCommand,
  unknownApiError,
  warnAboutOtherBridgeEntries,
  warnAboutOtherLocalEntries,
} from './kept-remote.js';
import {
  readOwnedEntry,
  removeOwnedFiles,
  writeOwnedEntry,
  writeRemoteEntry,
} from './ownership.js';
import { PREVIEW_TOKEN, resolveStandaloneConnection } from './standalone-connection.js';
import { renderHermesModeRules } from '../memory-policy/shared.js';
import { AUTOMEM_NPX_COMMAND } from './templates.js';

export type HermesInstallMode = 'mcp' | 'provider' | 'both';

export interface HermesSetupOptions extends CommonOptions {
  endpoint?: string;
  apiKey?: string;
  rulesPath?: string;
  mode?: HermesInstallMode;
  /**
   * How the MCP entry reaches AutoMem. Without it: the local server, from the fields
   * above. The provider always calls the REST API, so `both` with a remote connection
   * uses this for the entry and the fields above for the provider.
   */
  connection?: Connection;
}

const HERMES_TEMPLATE_ROOT = path.resolve(
  fileURLToPath(new URL('../../templates/hermes', import.meta.url))
);
const HERMES_PROVIDER_TEMPLATE_ROOT = path.join(HERMES_TEMPLATE_ROOT, 'provider');
const HERMES_MCP_SERVER_NAME = 'automem';
const HERMES_PROVIDER_NAME = 'automem';
export const HERMES_RULES_START = '<!-- BEGIN AUTOMEM HERMES RULES -->';
export const HERMES_RULES_END = '<!-- END AUTOMEM HERMES RULES -->';
const HERMES_RULES_MARKERS: MarkedBlockMarkers = {
  start: HERMES_RULES_START,
  end: HERMES_RULES_END,
};

// Remove only the marked text and its separator. stripMarkedBlock also collapses blank
// lines throughout the file, which would change the user's Markdown outside our block.
function withoutRules(raw: string, markers: MarkedBlockMarkers): string {
  let remaining = raw;
  let kept = '';
  for (;;) {
    const scan = scanMarkedBlock(remaining, markers);
    if (!scan.paired) return kept + remaining;
    const before = remaining.slice(0, scan.startIndex);
    remaining = remaining.slice(scan.endIndex + markers.end.length).replace(/^\r?\n/, '');
    // Drop the installer's separator only if it isn't the sole paragraph break.
    const extra = before.endsWith('\n\n') && (!remaining || remaining.startsWith('\n'));
    kept += extra ? before.slice(0, -1) : before;
  }
}

type EnvFileOptions = Pick<CommonOptions, 'dryRun' | 'quiet'> & {
  run?: HermesRun;
};

export type HermesRulesStripResult = 'absent' | 'stripped' | 'removed' | 'malformed' | 'dry-run';

/**
 * Remove the AutoMem Hermes rules block from `filePath`, keeping everything else in the
 * file. With `legacyCodex`, a paired AutoMem Codex block is removed too: old Hermes
 * installers wrote the Codex rules into <HERMES_HOME>/AGENTS.md. Only pass it for that
 * file — anywhere else a Codex block may be a live Codex install.
 *
 * A file left holding nothing but whitespace is deleted rather than kept empty: for
 * SOUL.md that lets Hermes seed its default identity again (it only seeds a missing
 * file), and an empty legacy AGENTS.md serves no one. A backup is written first either
 * way. A file whose Hermes markers are unpaired is left untouched and reported as
 * `malformed` — cutting at a stray marker could delete user text.
 */
export function stripHermesRulesFromFile(
  filePath: string,
  options: Pick<CommonOptions, 'dryRun' | 'quiet'> & { legacyCodex?: boolean }
): HermesRulesStripResult {
  if (!fs.existsSync(filePath)) return 'absent';
  const raw = fs.readFileSync(filePath, 'utf8');
  const hermesScan = scanMarkedBlock(raw, HERMES_RULES_MARKERS);
  const codexScan = options.legacyCodex ? scanMarkedBlock(raw, CODEX_RULES_MARKERS) : undefined;
  if (hermesScan.absent && (!codexScan || codexScan.absent)) return 'absent';
  for (const [scan, markers] of [
    [hermesScan, HERMES_RULES_MARKERS],
    [codexScan, CODEX_RULES_MARKERS],
  ] as const) {
    if (!scan || scan.absent || scan.paired) continue;
    log(
      `⚠️  Left ${filePath} untouched — ${describeMarkedBlockDefect(scan, markers)}. ` +
        'Remove the AutoMem block by hand.',
      options.quiet
    );
    return 'malformed';
  }
  if (options.dryRun) {
    log(`[DRY RUN] Would strip AutoMem block from: ${filePath}`, options.quiet);
    return 'dry-run';
  }

  let next = withoutRules(raw, HERMES_RULES_MARKERS);
  if (codexScan?.paired) next = withoutRules(next, CODEX_RULES_MARKERS);
  const backup = backupPath(filePath);
  fs.copyFileSync(filePath, backup);
  if (!next.trim()) {
    fs.unlinkSync(filePath);
    log(`🗑️  Removed ${filePath} (it held only the AutoMem block)`, options.quiet);
    log(`   Backup: ${backup}`, options.quiet);
    return 'removed';
  }
  fs.writeFileSync(filePath, next, 'utf8');
  log(`🗑️  Stripped AutoMem block from ${filePath}`, options.quiet);
  log(`   Backup: ${backup}`, options.quiet);
  return 'stripped';
}

export function sameRulesFile(a: string, b: string): boolean {
  if (sameFile(a, b)) return true;
  if (!fs.existsSync(a) || !fs.existsSync(b)) return false;
  // Hard links share an inode even when their real paths differ.
  const left = fs.statSync(a, { throwIfNoEntry: false });
  const right = fs.statSync(b, { throwIfNoEntry: false });
  return !!left && !!right && left.dev === right.dev && left.ino === right.ino;
}

/**
 * Set and remove names in Hermes' `.env`, leaving every other line as it is. The old file
 * is kept in an owner-only backup, because a line that goes may be the only copy of a key.
 * Returns whether the file changed.
 */
function updateHermesEnvFile(
  envPath: string,
  change: { set?: Record<string, string | undefined>; remove?: readonly string[] },
  options: EnvFileOptions
): boolean {
  const existed = fs.existsSync(envPath);
  const current = existed ? fs.readFileSync(envPath, 'utf8') : '';
  const set = Object.fromEntries(
    Object.entries(change.set ?? {}).filter((entry): entry is [string, string] => Boolean(entry[1]))
  );
  const content = mergeEnvContent(removeEnvContentKeys(current, change.remove ?? []), set);
  const keepPrivate = () => {
    try {
      fs.chmodSync(envPath, 0o600);
    } catch {
      // Best effort on platforms that do not support POSIX chmod.
    }
  };
  if (content.trimEnd() === current.trimEnd()) {
    if (existed && Object.keys(set).length > 0 && !options.dryRun) keepPrivate();
    return false;
  }

  if (options.dryRun) {
    log(`[DRY RUN] Would update the AutoMem settings in: ${envPath}`, options.quiet);
    return false;
  }
  fs.mkdirSync(path.dirname(envPath), { recursive: true });
  if (existed && !options.run?.envChanged) {
    const backup = backupPath(envPath);
    copyConfigBackup(envPath, backup, true);
    log(`📦 Backup created: ${backup}`, options.quiet);
  }
  fs.writeFileSync(envPath, content, { encoding: 'utf8', mode: 0o600 });
  if (options.run) options.run.envChanged = true;
  keepPrivate();
  log(`✅ Updated Hermes environment: ${path.basename(envPath)}`, options.quiet);
  return true;
}

function installHermesProviderFiles(
  paths: ReturnType<typeof resolveHermesPaths>,
  options: EnvFileOptions
): void {
  const providerRoot = path.join(paths.home, 'plugins', HERMES_PROVIDER_NAME);
  const files = ['__init__.py', 'plugin.yaml', 'cli.py', 'automem_policy.py'];
  for (const fileName of files) {
    const sourcePath = path.join(HERMES_PROVIDER_TEMPLATE_ROOT, fileName);
    const targetPath = path.join(providerRoot, fileName);
    const content = fs.readFileSync(sourcePath, 'utf8');
    writeFileWithBackup(targetPath, content, options);
  }
}

function enableHermesProvider(
  paths: ReturnType<typeof resolveHermesPaths>,
  endpoint: string,
  apiKey: string | undefined,
  providerToolsEnabled: boolean,
  options: EnvFileOptions
): void {
  const envPath = path.join(paths.home, '.env');
  // An absent value is not a deletion. So when no key resolved for this run, the
  // persisted one has to be removed explicitly: rewriting AUTOMEM_API_URL to a new
  // endpoint while leaving the old credential in place makes the provider send that
  // credential to the new host. Both supported names go, since either authenticates.
  updateHermesEnvFile(
    envPath,
    {
      remove: apiKey ? [] : AUTOMEM_API_KEY_NAMES,
      set: {
        AUTOMEM_API_URL: endpoint,
        AUTOMEM_API_KEY: apiKey,
        AUTOMEM_HERMES_PROVIDER_TOOLS: providerToolsEnabled ? 'true' : 'false',
      },
    },
    options
  );

  upsertHermesMemoryProvider(paths.configPath, HERMES_PROVIDER_NAME, options);
}

/**
 * Write the entry for the MCP bridge, and its token to `.env` in header mode. The record
 * says whether the token line is ours: only then is it changed or removed later.
 */
function connectHermesToBridge(
  paths: ReturnType<typeof resolveHermesPaths>,
  connection: RemoteConnection,
  replaced: unknown,
  tokenLine: { write: boolean; remove: boolean },
  options: EnvFileOptions
): void {
  const envPath = path.join(paths.home, '.env');
  const entry = withUserSettings(buildRemoteAutoMemServerEntry(connection), replaced);
  const change = {
    set:
      tokenLine.write && connection.auth === 'header'
        ? { [HERMES_BRIDGE_TOKEN_NAME]: connection.token }
        : {},
    remove: tokenLine.remove ? [HERMES_BRIDGE_TOKEN_NAME] : [],
  };
  const record = { server: HERMES_MCP_SERVER_NAME, url: connection.mcpUrl };
  writeRemoteEntry(
    paths.home,
    // A line that goes stays on record until it is gone.
    {
      ...record,
      env: tokenLine.write || tokenLine.remove ? HERMES_BRIDGE_TOKEN_NAME : undefined,
    },
    {
      ...options,
      writeConfig: (step) => {
        const before = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : undefined;
        const changed = updateHermesEnvFile(envPath, change, { ...step, run: options.run });
        try {
          upsertViaYaml(paths.configPath, HERMES_MCP_SERVER_NAME, entry, {
            ...step,
            run: options.run,
          });
        } catch (error) {
          // The entry still in the config needs the token it had.
          if (changed && before !== undefined) fs.writeFileSync(envPath, before, 'utf8');
          else if (changed) fs.rmSync(envPath, { force: true });
          throw error;
        }
      },
    }
  );
  if (tokenLine.remove) writeOwnedEntry(paths.home, record, options);
}

/**
 * What a new key from `--api-key` changes in `.env` when the run keeps the remote entry and
 * the mode. The key belongs to the API URL that the provider has: an exported one counts
 * only when none is saved. Stops when nothing would use the key.
 */
function planProviderKey(
  paths: ReturnType<typeof resolveHermesPaths>,
  apiKey: string,
  mode: HermesInstallMode
): Record<string, string | undefined> {
  if (mode === 'mcp') {
    throw new Error(
      'Nothing would use the key from --api-key: Hermes keeps its remote MCP server, and mode mcp has no memory provider. ' +
        'Nothing was changed. Leave the key out, add --mode both to set up the provider too, or add --endpoint YOUR_API_URL to use a local server instead.'
    );
  }
  // Only `.env` counts: the provider does not read the environment of an MCP entry.
  if (readCredentialsFromEnvFile(path.join(paths.home, '.env')).endpoint) {
    return { AUTOMEM_API_KEY: apiKey };
  }
  const endpoint = readEndpointFrom(process.env);
  if (!endpoint) throw unknownApiError('The Hermes memory provider');
  return { AUTOMEM_API_URL: endpoint, AUTOMEM_API_KEY: apiKey };
}

/** The REST endpoint and key, for the local server and the provider. */
function resolveRestApi(
  cliOptions: HermesSetupOptions,
  paths: ReturnType<typeof resolveHermesPaths>,
  /** The entry under our name. */
  current: unknown,
  /** The entries that go in this run. */
  removed: readonly unknown[]
): { endpoint: string; apiKey?: string; known: boolean } {
  const { connection } = cliOptions;
  const given = connection?.transport === 'stdio' ? connection : undefined;
  // Preserve credentials already installed for Hermes so a re-run (e.g. to
  // switch --mode) without flags or env vars does not clobber a remote
  // endpoint/key with the local default. Explicit flags and env still win.
  return resolveLocalApi({
    endpoint: given ? given.apiUrl : cliOptions.endpoint,
    apiKey: given ? given.apiKey : cliOptions.apiKey,
    configPath: paths.configPath,
    saved: [
      {
        ...readExistingHermesCredentials(paths),
        off: isHermesServerOff(current) && Boolean(readSavedApi(current).endpoint),
      },
      ...removed.map((entry) => ({ ...readSavedApi(entry), off: isHermesServerOff(entry) })),
    ],
  });
}

export async function applyHermesSetup(options: HermesSetupOptions): Promise<HostSetupResult> {
  assertEndpointFlag(options.endpoint);
  const run: HermesRun = {};
  const cliOptions = { ...options, run };
  const paths = resolveHermesPaths({ dir: cliOptions.targetDir });
  const projectName = cliOptions.projectName ?? detectProjectName();
  // A run that names no mode keeps the one that is set up, when it keeps the connection too.
  const setUp =
    readHermesMemoryProvider(paths.configPath) === HERMES_PROVIDER_NAME ? 'both' : 'mcp';
  const { connection } = cliOptions;
  const remote =
    connection?.transport === 'remote' && cliOptions.mode !== 'provider'
      ? checkRemoteConnection(connection)
      : undefined;
  const owned = readOwnedEntry(paths.home);
  // Without a server in this run: a remote entry of the user's own stays in every mode,
  // and the bridge connection stays unless the run asks for the provider alone.
  const remoteThere = connection
    ? undefined
    : findKeptRemote(readHermesServers(paths.configPath), {
        host: 'hermes',
        configPath: paths.configPath,
        name: HERMES_MCP_SERVER_NAME,
        owned,
        switchCommand: sameHostCommand('hermes', {
          dir: hostFolderFlag(paths.home, '.hermes', cliOptions.targetDir),
          rules: cliOptions.rulesPath,
          name: cliOptions.projectName,
          mode: cliOptions.mode ?? (setUp === 'both' ? setUp : undefined),
        }),
      });
  const kept =
    cliOptions.keepRemote && !(remoteThere?.recorded && cliOptions.mode === 'provider')
      ? remoteThere
      : undefined;
  const mode = cliOptions.mode ?? (kept ? setUp : 'mcp');
  const onlyRefreshes = kept !== undefined && cliOptions.mode === undefined;
  const givenKey = cliOptions.apiKey?.trim();
  const providerKey =
    givenKey && kept && (onlyRefreshes || mode === 'mcp')
      ? planProviderKey(paths, givenKey, mode)
      : undefined;
  // SOUL.md, not AGENTS.md: Hermes loads <HERMES_HOME>/SOUL.md into every session but
  // reads AGENTS.md only from the session's working-directory chain, so rules in
  // <HERMES_HOME>/AGENTS.md never reached the prompt.
  const rulesPath = cliOptions.rulesPath ?? paths.soulPath;

  log(`\n🔧 Setting up Hermes AutoMem for: ${projectName}`, cliOptions.quiet);
  log(`🧭 Mode: ${mode}`, cliOptions.quiet);
  log(`📁 Hermes home: ${paths.home}`, cliOptions.quiet);
  log(`📄 Config: ${paths.configPath}`, cliOptions.quiet);
  log(`📄 Rules: ${rulesPath}\n`, cliOptions.quiet);

  // Everything that can reject the run happens before anything is written, matching
  // applyGrokSetup. upsertRulesWithMarkers throws on a stray marker, and rendering the
  // template is pure — so validating here is what makes "nothing was written" true.
  // Validating after the config write would leave a failed mode switch having already
  // moved the MCP entry, the memory provider, the .env, and the provider files while
  // telling the user to repair their rules file and re-run.
  const templateContent = fs.readFileSync(
    path.join(HERMES_TEMPLATE_ROOT, 'memory-rules.md'),
    'utf8'
  );
  const processed = replaceTemplateVars(templateContent, {
    PROJECT_NAME: projectName,
    HERMES_MODE_RULES: renderHermesModeRules(mode),
  });
  const existingContent = fs.existsSync(rulesPath) ? fs.readFileSync(rulesPath, 'utf8') : null;
  // Only the old default file ever received Codex rules from the Hermes installer.
  const legacyTarget =
    sameRulesFile(rulesPath, paths.agentsPath) && !sameRulesFile(rulesPath, paths.soulPath);
  const base =
    legacyTarget && existingContent
      ? withoutRules(existingContent, CODEX_RULES_MARKERS)
      : existingContent;
  const finalContent = upsertMarkedBlock(base, processed, HERMES_RULES_MARKERS, rulesPath);

  if (mode !== 'provider' && (connection || (remoteThere && !kept))) {
    assertReplaceableMcpServer(paths.configPath, HERMES_MCP_SERVER_NAME, {
      owned,
      url: remote?.mcpUrl,
    });
  }

  const servers = readHermesServers(paths.configPath);
  // The installer's own servers under other names. Provider mode does not stop here for one
  // that the user wrote: it adds no server, and leaves that one.
  const doubled =
    mode === 'provider'
      ? Object.keys(servers).filter(
          (name) => name !== HERMES_MCP_SERVER_NAME && isOwnLocalHermesServer(name, servers[name])
        )
      : kept
        ? []
        : findDoubledHermesServers(paths.configPath, { owned, url: remote?.mcpUrl });

  const usesRest = !onlyRefreshes && (mode !== 'mcp' || !(remote || kept));
  // Not one that is another server: its settings are not meant for AutoMem.
  const current = servers[HERMES_MCP_SERVER_NAME];
  const isOurs =
    isAutoMemServerEntry(current, { name: HERMES_MCP_SERVER_NAME, owned }) ||
    (remote && isRecord(current) && sameMcpUrl(current.url, remote.mcpUrl));
  const replaced = isOurs ? current : servers[doubled[0]];
  // This command always took the name `automem` for itself. The user has to hear of it, so
  // it is not silenced by --quiet.
  const isOther = !isOurs && current !== undefined && current !== null;
  const warnAboutOtherServer = (verb: 'remove' | 'replace') =>
    console.warn(
      `Warning: the MCP server "${HERMES_MCP_SERVER_NAME}" in ${paths.configPath} did not look like AutoMem. ` +
        (cliOptions.dryRun
          ? `This run would ${verb} it, and keep the old entry in a backup.`
          : `This run ${verb}d it. The old entry is in the backup ${run.configBackup}.`)
    );
  const { endpoint, apiKey, known } = usesRest
    ? resolveRestApi(
        cliOptions,
        paths,
        current,
        doubled.map((name) => servers[name])
      )
    : { endpoint: '', apiKey: undefined, known: true };
  // Only a local server that the user changed may name the address. Provider mode does not
  // take the default beside one, and stops as the other modes do.
  if (!known && mode === 'provider') findDoubledHermesServers(paths.configPath, {});
  if (!known && (remote || owned)) {
    // The default is a server on this computer. A bridge setup removes the saved API URL
    // and key, so this would end there without a word.
    throw unknownApiError(mode === 'mcp' ? undefined : 'The Hermes memory provider');
  }

  const ownsTokenLine = owned?.env === HERMES_BRIDGE_TOKEN_NAME;
  const writesTokenLine =
    remote?.auth === 'header' &&
    planHermesTokenLine(paths, {
      owned,
      token: remote.token === PREVIEW_TOKEN ? undefined : remote.token,
      replaced: [HERMES_MCP_SERVER_NAME, ...doubled],
    });

  const connect = (step: EnvFileOptions) => {
    if (!remote) return;
    const tokenLine = {
      write: writesTokenLine,
      remove: remote.auth === 'oauth' && ownsTokenLine,
    };
    connectHermesToBridge(paths, remote, replaced, tokenLine, step);
  };
  const localEntry =
    !remote && !kept && mode !== 'provider'
      ? withUserSettings(buildAutoMemServerEntry(endpoint, apiKey), replaced)
      : undefined;
  const setsProvider = mode !== 'mcp' && !onlyRefreshes;
  // What can still stop the run has to do so before the first write: a refusal of the bridge,
  // or a config.yaml with something other than a map in the place of our settings.
  if (!cliOptions.dryRun) {
    const check = { dryRun: true, quiet: true };
    connect(check);
    if (localEntry) upsertViaYaml(paths.configPath, HERMES_MCP_SERVER_NAME, localEntry, check);
    if (setsProvider) upsertHermesMemoryProvider(paths.configPath, HERMES_PROVIDER_NAME, check);
  }

  if (kept) console.error(kept.text);
  else if (remoteThere && !remoteThere.recorded) console.error(remoteThere.text);

  // From here on each new place is written before the old one is removed. The old one may be
  // the only copy of the API URL and key, and a run that fails in between can then be
  // finished by running it again.
  if (mode === 'provider' || mode === 'both') {
    installHermesProviderFiles(paths, cliOptions);
    if (setsProvider) {
      enableHermesProvider(paths, endpoint, apiKey, mode === 'provider', cliOptions);
    } else if (providerKey) {
      updateHermesEnvFile(path.join(paths.home, '.env'), { set: providerKey }, cliOptions);
    }
  }
  connect(cliOptions);
  if (localEntry) {
    const result = await upsertMcpServer(paths, HERMES_MCP_SERVER_NAME, localEntry, {
      dryRun: cliOptions.dryRun,
      quiet: cliOptions.quiet,
      run,
    });
    if (isOther) warnAboutOtherServer('replace');

    if (result.method === 'yaml' && result.changed) {
      log('✅ Registered AutoMem MCP server in config.yaml', cliOptions.quiet);
    }
  }

  if (mode === 'provider') {
    const onlyIfAutoMem = connection !== undefined || remoteThere?.recorded === false;
    removeMcpServerEntry(paths.configPath, HERMES_MCP_SERVER_NAME, {
      dryRun: cliOptions.dryRun,
      quiet: cliOptions.quiet,
      onlyIfAutoMem,
      owned,
      run,
    });
    if (isOther && !onlyIfAutoMem) warnAboutOtherServer('remove');
    if (owned && isRecord(current) && sameMcpUrl(current.url, owned.url)) {
      // Not silenced by --quiet: the user asked for a mode, not for this.
      console.warn(
        `${cliOptions.dryRun ? 'Would remove' : 'Removed'} the MCP bridge connection "${HERMES_MCP_SERVER_NAME}" from ${paths.configPath}. ` +
          'Provider mode has no MCP server, and the provider uses the AutoMem API.'
      );
    }
  }

  // Beside a server that is not known to be AutoMem, what is set up now stays.
  const settled = !kept || kept.recorded;
  if (settled || mode === 'provider') {
    removeMcpServerEntry(paths.configPath, 'memory', {
      dryRun: cliOptions.dryRun,
      quiet: cliOptions.quiet,
      onlyIfAutoMem: true,
      run,
    });
    for (const name of doubled.filter((it) => it !== 'memory')) {
      removeMcpServerEntry(paths.configPath, name, cliOptions);
    }
  }

  if (mode === 'mcp' && settled) {
    removeHermesMemoryProvider(paths.configPath, HERMES_PROVIDER_NAME, {
      dryRun: cliOptions.dryRun,
      quiet: cliOptions.quiet,
      run,
    });
    // The provider was just uninstalled, so its dotenv credentials are dead config —
    // and worse than dead: Hermes loads this file before MCP discovery, so a key left
    // here for the previous endpoint is inherited by the MCP server whose entry now
    // names a different one. Removing the endpoint names too, since they belong to the
    // provider that is going away; a later re-run recovers both from config.yaml.
    updateHermesEnvFile(
      path.join(paths.home, '.env'),
      {
        remove: [
          'AUTOMEM_HERMES_PROVIDER_TOOLS',
          ...AUTOMEM_API_KEY_NAMES,
          ...AUTOMEM_ENDPOINT_NAMES,
        ],
      },
      cliOptions
    );
  }

  if (mode === 'provider') {
    // The provider and such a server both give Hermes the memory. One that is off does not.
    const staying = Object.entries(servers).filter(
      ([name, entry]) => !doubled.includes(name) && !isHermesServerOff(entry)
    );
    warnAboutOtherLocalEntries(Object.fromEntries(staying), {
      configPath: paths.configPath,
      name: HERMES_MCP_SERVER_NAME,
      dryRun: cliOptions.dryRun,
      isOwn: () => false,
    });
  }

  if (!remote && !kept) {
    // Only provider mode gets here with another entry for the bridge; the others stop.
    warnAboutOtherBridgeEntries(readHermesServers(paths.configPath), {
      configPath: paths.configPath,
      owned,
      dryRun: cliOptions.dryRun,
    });
    // No entry uses the bridge now, so its token and record go too.
    if (ownsTokenLine) {
      updateHermesEnvFile(
        path.join(paths.home, '.env'),
        { remove: [HERMES_BRIDGE_TOKEN_NAME] },
        cliOptions
      );
    }
    removeOwnedFiles(paths.home, [], { dryRun: cliOptions.dryRun, unreadableRecord: true });
  }

  const createdSoul = sameFile(rulesPath, paths.soulPath) && existingContent === null;
  writeFileWithBackup(rulesPath, finalContent, cliOptions);

  // Earlier releases wrote the rules to <HERMES_HOME>/AGENTS.md, which Hermes never
  // loads. Drop that dead block now that the rules live where Hermes reads them.
  if (!sameRulesFile(rulesPath, paths.agentsPath)) {
    stripHermesRulesFromFile(paths.agentsPath, { ...cliOptions, legacyCodex: true });
  }

  if (usesRest && !apiKey) {
    log(
      '\n⚠️  No AUTOMEM_API_KEY set — use the server AUTOMEM_API_TOKEN value; local servers need it too',
      cliOptions.quiet
    );
  }
  if (cliOptions.dryRun) {
    log('\n📊 Dry run — no files were changed.', cliOptions.quiet);
    return { stepsToDo: [] };
  }
  log('\n📊 Configuration Status:', cliOptions.quiet);
  if (!kept && (mode === 'mcp' || mode === 'both')) {
    log(
      `  ✅ mcp_servers.${HERMES_MCP_SERVER_NAME} written to ${path.basename(paths.configPath)}`,
      cliOptions.quiet
    );
  }
  if (mode === 'provider' || mode === 'both') {
    log(`  ✅ memory.provider set to ${HERMES_PROVIDER_NAME}`, cliOptions.quiet);
    log(`  ✅ Hermes provider installed in plugins/${HERMES_PROVIDER_NAME}`, cliOptions.quiet);
  }
  log(`  ✅ AutoMem rules installed in ${path.basename(rulesPath)}`, cliOptions.quiet);
  if (createdSoul) {
    log(
      '  ℹ️  SOUL.md did not exist, so it now holds only the AutoMem rules. Hermes seeds its ' +
        'default persona only into a missing SOUL.md — add your own persona above the block if you want one.',
      cliOptions.quiet
    );
  }

  log(
    renderFinish({
      title: 'Hermes is set up. To finish:',
      steps: [
        ...(remote?.auth === 'oauth' ? [{ text: `Sign in: ${signInStep('hermes')}` }] : []),
        { text: 'Restart Hermes, or run /reload-mcp in it.' },
        FIRST_RECALL_STEP,
      ],
      guides: [{ label: 'Hermes', url: CLIENT_GUIDES.hermes }],
    }),
    cliOptions.quiet
  );
  return { stepsToDo: [] };
}

export const HERMES_USAGE = `HERMES SETUP:
  ${AUTOMEM_NPX_COMMAND} hermes [options]

  Options:
    --dir <path>          Hermes home directory (default: $HERMES_HOME or ~/.hermes)
    --name <name>         Project name (auto-detected if not provided)
    --endpoint <url>      AutoMem endpoint (default: $AUTOMEM_API_URL or http://127.0.0.1:8001)
    --api-key <key>       Your server's AUTOMEM_API_TOKEN (local or hosted)
    --mode <mode>         Install mode: mcp, provider, or both (default: mcp)
    --mcp-url <url>       Connect the MCP entry to this MCP bridge (or set AUTOMEM_MCP_URL and
                          pass --transport or --auth). Not for --mode provider
    --transport <stdio|remote>  Local MCP server (default for a new setup) or MCP bridge
    --auth <oauth|header>  MCP bridge sign-in: OAuth (default) or a token, read from
                          AUTOMEM_MCP_TOKEN and never from a flag
    --rules <path>        Target rules file (default: <hermes-home>/SOUL.md)
    --dry-run             Show what would be changed
    --quiet               Suppress output`;

function parseHermesMode(value: string): HermesInstallMode {
  if (value === 'mcp' || value === 'provider' || value === 'both') {
    return value;
  }
  throw new Error(`Invalid Hermes install mode: ${value}. Expected mcp, provider, or both.`);
}

function parseArgs(args: string[]): { options: HermesSetupOptions; flags: ConnectionFlags } {
  let endpoint: string | undefined;
  let apiKey: string | undefined;
  let rulesPath: string | undefined;
  let mode: HermesInstallMode | undefined;
  const raw: Parameters<typeof parseConnectionFlags>[0] = {};
  const common = parseCommonFlags(expandConnectionArgs(args), {
    '--endpoint': { kind: 'value', set: (v) => (endpoint = v) },
    '--api-key': { kind: 'value', set: (v) => (apiKey = v) },
    '--rules': { kind: 'value', set: (v) => (rulesPath = v) },
    '--mode': { kind: 'value', set: (v) => (mode = parseHermesMode(v)) },
    '--transport': { kind: 'value', set: (v) => (raw.transport = v) },
    '--auth': { kind: 'value', set: (v) => (raw.auth = v) },
    '--mcp-url': { kind: 'value', set: (v) => (raw.mcpUrl = v) },
  });
  return {
    options: { ...common, endpoint, apiKey, rulesPath, mode },
    flags: parseConnectionFlags(raw),
  };
}

export async function runHermesSetup(args: string[] = []): Promise<void> {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(HERMES_USAGE);
    return;
  }
  const { options, flags } = parseArgs(args);
  if (options.mode === 'provider' && asksForRemote({ ...flags, mcpUrlFromFlag: true })) {
    throw new Error(
      'Provider mode uses the REST API and cannot connect to an MCP bridge. Use --mode mcp or --mode both.'
    );
  }
  const { connection, notes } = await resolveStandaloneConnection({
    host: 'hermes',
    flags,
    env: process.env,
    dryRun: options.dryRun,
  });
  // `--transport stdio` or an API URL asks for the local server.
  const keepRemote = !options.endpoint && flags.transport !== 'stdio';
  const { home, configPath } = resolveHermesPaths({ dir: options.targetDir });
  await withBackupNote([configPath, path.join(home, '.env')], () =>
    applyHermesSetup({ ...options, connection, keepRemote })
  );
  // What the user has to know about the connection. --quiet is for the progress lines.
  for (const note of notes) console.error(note);
}
