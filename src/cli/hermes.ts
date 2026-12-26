import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  CommonOptions,
  detectProjectName,
  log,
  type MarkedBlockMarkers,
  parseCommonFlags,
  replaceTemplateVars,
  AUTOMEM_API_KEY_NAMES,
  AUTOMEM_ENDPOINT_NAMES,
  parseEnvAssignment,
  resolveInheritedApiKey,
  scanMarkedBlock,
  stripMarkedBlock,
  upsertMarkedBlock,
  writeFileWithBackup,
} from './host-toolkit.js';
import { CODEX_RULES_MARKERS } from './codex.js';
import {
  buildAutoMemServerEntry,
  readExistingHermesCredentials,
  removeHermesMemoryProvider,
  removeMcpServerEntry,
  resolveHermesPaths,
  upsertHermesMemoryProvider,
  upsertMcpServer,
} from './hermes-config.js';
import { renderHermesModeRules } from '../memory-policy/shared.js';
import { DEFAULT_AUTOMEM_API_URL } from './templates.js';

export type HermesInstallMode = 'mcp' | 'provider' | 'both';

export interface HermesSetupOptions extends CommonOptions {
  endpoint?: string;
  apiKey?: string;
  rulesPath?: string;
  mode?: HermesInstallMode;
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

function upsertRulesWithMarkers(existing: string | null, block: string, rulesPath: string): string {
  if (!existing) {
    return upsertMarkedBlock(null, block, HERMES_RULES_MARKERS, rulesPath);
  }
  // Hermes used to install the Codex rules into this same file. Dropping that block is
  // a best-effort migration, so a malformed Codex pair is left alone rather than made
  // fatal — the Hermes block is what this run is responsible for, and refusing the
  // install over someone else's stray marker helps nobody.
  const codexScan = scanMarkedBlock(existing, CODEX_RULES_MARKERS);
  const cleaned = codexScan.paired ? stripMarkedBlock(existing, CODEX_RULES_MARKERS) : existing;
  return upsertMarkedBlock(cleaned, block, HERMES_RULES_MARKERS, rulesPath);
}

function formatEnvValue(value: string): string {
  const needsQuotes = /[^A-Za-z0-9_@/:.,+-]/.test(value);
  if (!needsQuotes) return value;
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function mergeHermesEnvFile(
  envPath: string,
  updates: Record<string, string | undefined>,
  options: Pick<CommonOptions, 'dryRun' | 'quiet'>
): void {
  const filtered = Object.fromEntries(
    Object.entries(updates).filter((entry): entry is [string, string] => Boolean(entry[1]))
  );
  if (Object.keys(filtered).length === 0) return;

  if (options.dryRun) {
    log(`[DRY RUN] Would write AutoMem environment to: ${envPath}`, options.quiet);
    return;
  }

  const lines: Array<{ key?: string; exported?: boolean; line: string }> = [];
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) {
        lines.push({ line });
        continue;
      }
      const assignment = parseEnvAssignment(line);
      lines.push(
        assignment ? { key: assignment.key, exported: assignment.exported, line } : { line }
      );
    }
  }

  const updatedKeys = new Set<string>();
  for (const entry of lines) {
    if (entry.key && Object.prototype.hasOwnProperty.call(filtered, entry.key)) {
      // Put the `export ` prefix back rather than silently changing what the line
      // means to a shell sourcing this file.
      entry.line = `${entry.exported ? 'export ' : ''}${entry.key}=${formatEnvValue(filtered[entry.key])}`;
      updatedKeys.add(entry.key);
    }
  }
  for (const [key, value] of Object.entries(filtered)) {
    if (!updatedKeys.has(key)) {
      lines.push({ key, line: `${key}=${formatEnvValue(value)}` });
    }
  }

  const content = lines
    .map((entry) => entry.line)
    .join('\n')
    .replace(/\s+$/, '');
  fs.mkdirSync(path.dirname(envPath), { recursive: true });
  fs.writeFileSync(envPath, content.length ? `${content}\n` : '', {
    encoding: 'utf8',
    mode: 0o600,
  });
  try {
    fs.chmodSync(envPath, 0o600);
  } catch {
    // Best effort on platforms that do not support POSIX chmod.
  }
  log(`✅ Updated Hermes environment: ${path.basename(envPath)}`, options.quiet);
}

function removeHermesEnvKeys(
  envPath: string,
  keys: string[],
  options: Pick<CommonOptions, 'dryRun' | 'quiet'>
): boolean {
  if (!fs.existsSync(envPath)) return false;
  const keySet = new Set(keys);
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  const filtered = lines.filter((line) => {
    const assignment = parseEnvAssignment(line);
    return !assignment || !keySet.has(assignment.key);
  });
  if (filtered.join('\n') === lines.join('\n')) return false;

  if (options.dryRun) {
    log(`[DRY RUN] Would remove AutoMem Hermes environment keys from: ${envPath}`, options.quiet);
    return false;
  }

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
  log(`🗑️  Removed AutoMem Hermes environment keys from ${path.basename(envPath)}`, options.quiet);
  return true;
}

function installHermesProvider(
  paths: ReturnType<typeof resolveHermesPaths>,
  endpoint: string,
  apiKey: string | undefined,
  providerToolsEnabled: boolean,
  options: Pick<CommonOptions, 'dryRun' | 'quiet'>
): void {
  const providerRoot = path.join(paths.home, 'plugins', HERMES_PROVIDER_NAME);
  const files = ['__init__.py', 'plugin.yaml', 'cli.py', 'automem_policy.py'];
  for (const fileName of files) {
    const sourcePath = path.join(HERMES_PROVIDER_TEMPLATE_ROOT, fileName);
    const targetPath = path.join(providerRoot, fileName);
    const content = fs.readFileSync(sourcePath, 'utf8');
    writeFileWithBackup(targetPath, content, options);
  }

  const envPath = path.join(paths.home, '.env');
  // An absent update is not a deletion — mergeHermesEnvFile drops undefined values so
  // unrelated settings survive a partial write. So when no key resolved for this run,
  // the persisted one has to be removed explicitly: rewriting AUTOMEM_API_URL to a new
  // endpoint while leaving the old credential in place makes the provider send that
  // credential to the new host. Both supported names go, since either authenticates.
  if (!apiKey) {
    removeHermesEnvKeys(envPath, [...AUTOMEM_API_KEY_NAMES], options);
  }
  mergeHermesEnvFile(
    envPath,
    {
      AUTOMEM_API_URL: endpoint,
      AUTOMEM_API_KEY: apiKey,
      AUTOMEM_HERMES_PROVIDER_TOOLS: providerToolsEnabled ? 'true' : 'false',
    },
    options
  );

  upsertHermesMemoryProvider(paths.configPath, HERMES_PROVIDER_NAME, options);
}

export async function applyHermesSetup(cliOptions: HermesSetupOptions): Promise<void> {
  const paths = resolveHermesPaths({ dir: cliOptions.targetDir });
  const projectName = cliOptions.projectName ?? detectProjectName();
  const mode = cliOptions.mode ?? 'mcp';
  // Preserve credentials already installed for Hermes so a re-run (e.g. to
  // switch --mode) without flags or env vars does not clobber a remote
  // endpoint/key with the local default. Explicit flags and env still win.
  const existing = readExistingHermesCredentials(paths);
  // `||` not `??`: an empty-string env var must fall through to the next
  // source, matching the server's own resolution in src/index.ts.
  const endpoint =
    cliOptions.endpoint ||
    process.env.AUTOMEM_API_URL ||
    process.env.AUTOMEM_ENDPOINT ||
    existing.endpoint ||
    DEFAULT_AUTOMEM_API_URL;
  // A key belongs to the endpoint it was issued for: an exported key must not follow
  // `--endpoint <other>` to a host it was never issued for, and neither must the key
  // already installed for Hermes when the endpoint changes underneath it.
  const apiKey = resolveInheritedApiKey({
    endpoint,
    explicitKey: cliOptions.apiKey,
    storedEndpoint: existing.endpoint,
    storedKey: existing.apiKey,
  });
  const rulesPath = cliOptions.rulesPath ?? paths.agentsPath;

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
  const finalContent = upsertRulesWithMarkers(existingContent, processed, rulesPath);

  if (mode === 'provider') {
    removeMcpServerEntry(paths.configPath, HERMES_MCP_SERVER_NAME, {
      dryRun: cliOptions.dryRun,
      quiet: cliOptions.quiet,
    });
    removeMcpServerEntry(paths.configPath, 'memory', {
      dryRun: cliOptions.dryRun,
      quiet: cliOptions.quiet,
      onlyIfAutoMem: true,
    });
  }

  if (mode === 'mcp' || mode === 'both') {
    removeMcpServerEntry(paths.configPath, 'memory', {
      dryRun: cliOptions.dryRun,
      quiet: cliOptions.quiet,
      onlyIfAutoMem: true,
    });
  }

  if (mode === 'mcp') {
    removeHermesMemoryProvider(paths.configPath, HERMES_PROVIDER_NAME, {
      dryRun: cliOptions.dryRun,
      quiet: cliOptions.quiet,
    });
    // The provider was just uninstalled, so its dotenv credentials are dead config —
    // and worse than dead: Hermes loads this file before MCP discovery, so a key left
    // here for the previous endpoint is inherited by the MCP server whose entry now
    // names a different one. Removing the endpoint names too, since they belong to the
    // provider that is going away; a later re-run recovers both from config.yaml.
    removeHermesEnvKeys(
      path.join(paths.home, '.env'),
      ['AUTOMEM_HERMES_PROVIDER_TOOLS', ...AUTOMEM_API_KEY_NAMES, ...AUTOMEM_ENDPOINT_NAMES],
      cliOptions
    );
  }

  if (mode === 'mcp' || mode === 'both') {
    const entry = buildAutoMemServerEntry(endpoint, apiKey);
    const result = await upsertMcpServer(paths, HERMES_MCP_SERVER_NAME, entry, {
      dryRun: cliOptions.dryRun,
      quiet: cliOptions.quiet,
    });

    if (result.method === 'yaml' && result.changed) {
      log('✅ Registered AutoMem MCP server in config.yaml', cliOptions.quiet);
    }
  }

  if (mode === 'provider' || mode === 'both') {
    installHermesProvider(paths, endpoint, apiKey, mode === 'provider', cliOptions);
  }

  writeFileWithBackup(rulesPath, finalContent, cliOptions);

  log('\n📊 Configuration Status:', cliOptions.quiet);
  if (mode === 'mcp' || mode === 'both') {
    log(
      `  ✅ mcp_servers.${HERMES_MCP_SERVER_NAME} written to ${path.basename(paths.configPath)}`,
      cliOptions.quiet
    );
  }
  if (mode === 'provider' || mode === 'both') {
    log(`  ✅ memory.provider set to ${HERMES_PROVIDER_NAME}`, cliOptions.quiet);
    log(`  ✅ Hermes provider installed in plugins/${HERMES_PROVIDER_NAME}`, cliOptions.quiet);
    log(
      '  ℹ️  If `hermes plugins list` shows AutoMem as not enabled, that is expected for memory providers',
      cliOptions.quiet
    );
  }
  log(`  ✅ AutoMem rules installed in ${path.basename(rulesPath)}`, cliOptions.quiet);
  if (!apiKey) {
    log(
      '  ⚠️  No AUTOMEM_API_KEY set — use the server AUTOMEM_API_TOKEN value; local servers need it too',
      cliOptions.quiet
    );
  }

  log('\n✨ Hermes AutoMem setup complete! Next steps:', cliOptions.quiet);
  log('  1. Restart Hermes (or run /reload-mcp) to pick up AutoMem changes', cliOptions.quiet);
  if (mode === 'mcp') {
    log('  2. Verify MCP tools: hermes mcp test automem', cliOptions.quiet);
    log(
      '  3. Start a task — Hermes should use the mcp_automem_* tools when relevant',
      cliOptions.quiet
    );
  } else if (mode === 'both') {
    log('  2. Verify MCP tools: hermes mcp test automem', cliOptions.quiet);
    log('  3. Verify provider mode: hermes memory status', cliOptions.quiet);
    log('  4. Run diagnostics: hermes automem doctor', cliOptions.quiet);
    log(
      '  5. Explicit tools use mcp_automem_*; provider recall is injected into the model payload',
      cliOptions.quiet
    );
  } else {
    log('  2. Verify provider mode: hermes memory status', cliOptions.quiet);
    log('  3. Run diagnostics: hermes automem doctor', cliOptions.quiet);
    log(
      '  4. Recall context is injected into the model payload; Hermes may not print it in the terminal UI',
      cliOptions.quiet
    );
  }
}

function parseHermesMode(value: string): HermesInstallMode {
  if (value === 'mcp' || value === 'provider' || value === 'both') {
    return value;
  }
  throw new Error(`Invalid Hermes install mode: ${value}. Expected mcp, provider, or both.`);
}

function parseArgs(args: string[]): HermesSetupOptions {
  let endpoint: string | undefined;
  let apiKey: string | undefined;
  let rulesPath: string | undefined;
  let mode: HermesInstallMode | undefined;
  const common = parseCommonFlags(args, {
    '--endpoint': { kind: 'value', set: (v) => (endpoint = v) },
    '--api-key': { kind: 'value', set: (v) => (apiKey = v) },
    '--rules': { kind: 'value', set: (v) => (rulesPath = v) },
    '--mode': { kind: 'value', set: (v) => (mode = parseHermesMode(v)) },
  });
  return { ...common, endpoint, apiKey, rulesPath, mode };
}

export async function runHermesSetup(args: string[] = []): Promise<void> {
  const options = parseArgs(args);
  await applyHermesSetup(options);
}
