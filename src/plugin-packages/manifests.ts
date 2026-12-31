import {
  CLAUDE_LOCAL_USER_CONFIG,
  CLAUDE_REMOTE_USER_CONFIG,
  CODEX_LISTING,
  CURSOR_LOCAL_ONLY_VARIABLES,
  CURSOR_LOCAL_VARIABLES,
  CURSOR_PLUGIN_SHAPE,
  CURSOR_REMOTE_ONLY_TOKEN_DESCRIPTION,
  CURSOR_REMOTE_ONLY_TOKEN_TITLE,
  CURSOR_REMOTE_ONLY_URL_DESCRIPTION,
  CURSOR_REMOTE_ONLY_URL_TITLE,
  CURSOR_REMOTE_VARIABLES,
  CURSOR_SEND_TOKEN_HEADER,
  PACKAGE_LINKS,
  PACKAGE_METADATA,
  PLUGIN_ENABLED_TOOLS,
  type CursorRenderOptions,
} from './metadata.js';
import { serverPackage } from '../server-package.js';

export type JsonObject = Record<string, unknown>;
export type ClaudePluginName = 'automem' | 'automem-remote';

/**
 * Cursor's plugin and marketplace schemas allow only `name` and `email` on author/owner
 * (`additionalProperties: false`). Claude Code may keep `author.url`.
 */
const CURSOR_AUTHOR = {
  name: PACKAGE_METADATA.author.name,
  email: PACKAGE_METADATA.author.email,
} as const;

/** The fields every plugin manifest starts with, in the order they are printed. */
function sharedFields(version: string): JsonObject {
  return {
    name: PACKAGE_METADATA.name,
    version,
    description: PACKAGE_METADATA.description,
    author: PACKAGE_METADATA.author,
    homepage: PACKAGE_LINKS.homepage,
    repository: PACKAGE_LINKS.repository,
    license: PACKAGE_METADATA.license,
    keywords: PACKAGE_METADATA.keywords,
  };
}

/** Same listing fields as `sharedFields`, with Cursor's author shape. */
function cursorSharedFields(version: string): JsonObject {
  return { ...sharedFields(version), author: CURSOR_AUTHOR };
}

/** What sets the remote-only sibling apart from `automem`, in every host's manifest. */
const REMOTE_IDENTITY: JsonObject = {
  name: PACKAGE_METADATA.remoteName,
  description: PACKAGE_METADATA.remoteDescription,
  displayName: PACKAGE_METADATA.remoteDisplayName,
};

/**
 * `automem-remote` declares its server inline, because many machines ignore `.mcp.json`
 * globally and a plugin without that file installs with no server. The token goes in
 * `X-API-Key`: a blank one still lets Claude Code sign in with OAuth, while a blank
 * `Authorization` header blocks it.
 */
const CLAUDE_CONNECTIONS: Record<ClaudePluginName, JsonObject> = {
  automem: { mcpServers: './.mcp.json', userConfig: CLAUDE_LOCAL_USER_CONFIG },
  'automem-remote': {
    mcpServers: {
      memory: {
        type: 'http',
        url: '${user_config.mcp_url}',
        headers: { 'X-API-Key': '${user_config.mcp_token}' },
      },
    },
    userConfig: CLAUDE_REMOTE_USER_CONFIG,
  },
};

export function renderClaudeManifest(
  version: string,
  plugin: ClaudePluginName = 'automem'
): JsonObject {
  return {
    ...sharedFields(version),
    // Claude Code names these fields its own way, and Cursor documents no equivalent.
    displayName: PACKAGE_METADATA.displayName,
    ...(plugin === 'automem-remote' ? REMOTE_IDENTITY : {}),
    icon: './assets/icon.png',
    documentationUrl: PACKAGE_LINKS.docs,
    supportUrl: PACKAGE_LINKS.support,
    privacyPolicyUrl: PACKAGE_LINKS.privacy,
    ...CLAUDE_CONNECTIONS[plugin],
  };
}

/**
 * The bridge half of a Cursor server entry and the form fields it reads. Every placeholder
 * needs the `:-` form, because without it an unfilled field stays as literal text. The names
 * are in lower case on purpose: Cursor looks for an exported variable with the exact case, and
 * for a saved field in any case. An exported AUTOMEM_MCP_URL or AUTOMEM_MCP_TOKEN therefore
 * never joins the saved other half. An exported lower-case automem_mcp_url or automem_mcp_token
 * still does: we know of no placeholder that reads only the form. On Windows, where names have no
 * case, any export probably wins; that is not tested. The token goes in `X-API-Key`: a blank one
 * still lets Cursor sign in with OAuth, while a blank `Authorization` header blocks it.
 */
function cursorRemote(sendTokenHeader: boolean): { server: JsonObject; variables: JsonObject } {
  const { AUTOMEM_MCP_URL, AUTOMEM_MCP_TOKEN } = CURSOR_REMOTE_VARIABLES;
  const url = '${automem_mcp_url:-}';
  return sendTokenHeader
    ? {
        server: { url, headers: { 'X-API-Key': '${automem_mcp_token:-}' } },
        variables: { AUTOMEM_MCP_URL, AUTOMEM_MCP_TOKEN },
      }
    : { server: { url }, variables: { AUTOMEM_MCP_URL } };
}

function cursorManifest(
  identity: JsonObject,
  variables: JsonObject,
  server: JsonObject,
  required?: readonly string[]
): JsonObject {
  return {
    ...identity,
    logo: 'assets/icon.svg',
    hooks: './cursor/hooks.json',
    variables: {
      type: 'object',
      properties: variables,
      ...(required ? { required: [...required] } : {}),
    },
    mcpServers: { memory: { ...server, enabledTools: PLUGIN_ENABLED_TOOLS } },
  };
}

/**
 * The `automem` plugin for Cursor and Grok Bot. In the `switching` shape one entry holds
 * both transports: a filled `url` wins, and a blank one runs `command`. That rule is
 * Cursor's own and undocumented, so tests/host-smoke/cursor-transport-switch.test.ts pins
 * it against the installed app. The shipped `two-plugin` shape gives this plugin only
 * the local stdio server; `automem-remote` holds the bridge.
 */
export function renderCursorManifest(
  version: string,
  options: Partial<CursorRenderOptions> = {}
): JsonObject {
  const { shape = CURSOR_PLUGIN_SHAPE, sendTokenHeader = CURSOR_SEND_TOKEN_HEADER } = options;
  const switching = shape === 'switching';
  const remote = switching ? cursorRemote(sendTokenHeader) : { server: {}, variables: {} };
  const local = switching ? CURSOR_LOCAL_VARIABLES : CURSOR_LOCAL_ONLY_VARIABLES;
  return cursorManifest(
    { ...cursorSharedFields(version), displayName: PACKAGE_METADATA.displayName },
    { ...local, ...remote.variables },
    {
      ...remote.server,
      command: 'npx',
      args: ['-y', serverPackage(version)],
      env: {
        AUTOMEM_API_URL: '${AUTOMEM_API_URL:-}',
        AUTOMEM_API_KEY: '${AUTOMEM_API_KEY:-}',
        // An unfilled URL arrives blank. This tells the server not to use its localhost
        // default then, where a different AutoMem could get the key (isApiUrlUnfilled in env.ts).
        AUTOMEM_REQUIRE_API_URL: '1',
        // What the form alone holds, read by the lower-case names as in cursorRemote. The server
        // needs it to keep a saved key from an exported URL (misplacedFormKey in env.ts).
        AUTOMEM_FORM_API_URL: '${automem_api_url:-}',
        AUTOMEM_FORM_API_KEY: '${automem_api_key:-}',
        // Cursor prefers a copy enabled in Claude Code, which has no form here. Its server may
        // then use what the installer saved for Cursor (readCursorFallbackConnection in env.ts).
        AUTOMEM_FALLBACK_CONNECTION: 'cursor',
      },
    }
  );
}

/**
 * The `automem-remote` folder's Cursor manifest. Cursor also loads plugins enabled in Claude
 * Code, whatever its own catalog lists. Such a copy has no form there to hold a
 * bridge URL. In the `switching` shape this one therefore adds nothing. The empty hooks, rules,
 * skills and commands are needed, because Cursor loads the default folder for one that is left
 * out. Without mcpServers it loads no server either; the empty one only says so outright.
 * The `two-plugin` shape lists the plugin and gives it the bridge.
 */
export function renderCursorRemoteManifest(
  version: string,
  options: Partial<CursorRenderOptions> = {}
): JsonObject {
  const { shape = CURSOR_PLUGIN_SHAPE, sendTokenHeader = CURSOR_SEND_TOKEN_HEADER } = options;
  const identity = { ...cursorSharedFields(version), ...REMOTE_IDENTITY };
  if (shape === 'switching') {
    const nothing = { mcpServers: {}, hooks: {}, rules: [], skills: [], commands: [] };
    return { ...identity, logo: 'assets/icon.svg', ...nothing };
  }
  const remote = cursorRemote(sendTokenHeader);
  // The vendored Cursor plugin schema allows `required` on `variables`. Claude Code's
  // `.claude-plugin` form stays optional: a required field left empty drops that server.
  return cursorManifest(
    identity,
    {
      ...remote.variables,
      AUTOMEM_MCP_URL: {
        ...CURSOR_REMOTE_VARIABLES.AUTOMEM_MCP_URL,
        title: CURSOR_REMOTE_ONLY_URL_TITLE,
        description: CURSOR_REMOTE_ONLY_URL_DESCRIPTION,
      },
      ...(sendTokenHeader
        ? {
            AUTOMEM_MCP_TOKEN: {
              ...CURSOR_REMOTE_VARIABLES.AUTOMEM_MCP_TOKEN,
              title: CURSOR_REMOTE_ONLY_TOKEN_TITLE,
              description: CURSOR_REMOTE_ONLY_TOKEN_DESCRIPTION,
            },
          }
        : {}),
    },
    remote.server,
    ['AUTOMEM_MCP_URL']
  );
}

export function renderClaudeMarketplace(version: string): JsonObject {
  return {
    name: PACKAGE_METADATA.marketplaceName,
    owner: PACKAGE_METADATA.author,
    description: 'AutoMem plugin: persistent memory for AI assistants.',
    metadata: {
      description: `Marketplace catalog for the AutoMem Claude Code plugin. Install with /plugin install ${PACKAGE_METADATA.name}@${PACKAGE_METADATA.marketplaceName}.`,
    },
    plugins: [
      {
        name: PACKAGE_METADATA.name,
        source: './plugins/automem',
        description: PACKAGE_METADATA.description,
        version,
        author: { name: PACKAGE_METADATA.author.name },
        displayName: PACKAGE_METADATA.displayName,
      },
      {
        name: PACKAGE_METADATA.remoteName,
        source: './plugins/automem-remote',
        description: PACKAGE_METADATA.remoteDescription,
        version,
        author: { name: PACKAGE_METADATA.author.name },
        displayName: PACKAGE_METADATA.remoteDisplayName,
      },
    ],
  };
}

/**
 * Cursor's marketplace schema allows only `name`, `source`, `description` and
 * `minClientVersions` on each `plugins[]` entry (`additionalProperties: false`). Display
 * name, author, homepage, repository, license, keywords and logo belong on the plugin's
 * own `.cursor-plugin/plugin.json`, which Cursor merges with the catalog entry.
 */
function cursorCatalogEntry(name: string, description: string): JsonObject {
  return {
    name,
    source: `./plugins/${name}`,
    description,
  };
}

/**
 * Cursor and Grok Bot read this catalog before the Claude one, so what Claude lists never
 * decides what they show. Entries carry no version: each plugin manifest has it.
 */
export function renderCursorMarketplace(options: Partial<CursorRenderOptions> = {}): JsonObject {
  const { shape = CURSOR_PLUGIN_SHAPE } = options;
  const plugins = [cursorCatalogEntry(PACKAGE_METADATA.name, PACKAGE_METADATA.description)];
  if (shape === 'two-plugin') {
    plugins.push(
      cursorCatalogEntry(PACKAGE_METADATA.remoteName, PACKAGE_METADATA.remoteDescription)
    );
  }
  return {
    name: PACKAGE_METADATA.marketplaceName,
    owner: CURSOR_AUTHOR,
    metadata: {
      description: 'AutoMem for Cursor and Grok Bot: persistent memory for AI assistants.',
    },
    plugins,
  };
}

/**
 * The `automem` package for Codex and the ChatGPT desktop app: the skill and the listing,
 * with no server and no hooks. The user connects AutoMem separately. Hooks stay out because
 * Codex keeps each one inactive until the user trusts it, and the installer's AGENTS.md block
 * already prompts the recalls.
 *
 * Both empty objects are needed. Tested with Codex 0.180.0: without the fields it loads
 * `.mcp.json` and `hooks/hooks.json`, which belong to Claude Code, while an empty object
 * gives no server and no hooks. tests/host-smoke/codex-real-host.test.ts pins this.
 */
export function renderCodexManifest(version: string): JsonObject {
  return {
    ...sharedFields(version),
    skills: './skills/',
    mcpServers: {},
    hooks: {},
    interface: {
      displayName: PACKAGE_METADATA.displayName,
      shortDescription: CODEX_LISTING.shortDescription,
      longDescription: CODEX_LISTING.longDescription,
      developerName: PACKAGE_METADATA.author.name,
      category: CODEX_LISTING.category,
      capabilities: [],
      websiteURL: PACKAGE_LINKS.homepage,
      supportURL: PACKAGE_LINKS.support,
      privacyPolicyURL: PACKAGE_LINKS.privacy,
      defaultPrompt: CODEX_LISTING.defaultPrompt,
      composerIcon: './assets/icon.png',
      logo: './assets/icon.png',
    },
  };
}

/** Codex reads this catalog before the Claude one, so it never offers `automem-remote`. */
export function renderCodexMarketplace(): JsonObject {
  return {
    name: PACKAGE_METADATA.marketplaceName,
    interface: { displayName: PACKAGE_METADATA.displayName },
    plugins: [
      {
        name: PACKAGE_METADATA.name,
        source: { source: 'local', path: './plugins/automem' },
        policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
        category: CODEX_LISTING.category,
      },
    ],
  };
}

/**
 * The `automem` package for Grok Build: the listing, skill and commands. It has no server
 * and no hooks, because Grok cannot fill in Claude's configuration form, so the bundled
 * server would point at localhost. The installer or `grok mcp add` makes the connection.
 *
 * Tested with Grok 1.0.77, and pinned by tests/host-smoke/grok-real-host.test.ts:
 * - `mcpServers` left out, `{}` or `[]` still loads the Claude `.mcp.json`. Only a path
 *   replaces it, so this names a file with an empty map.
 * - `hooks` left out loads `hooks/hooks.json`. `{}` and an empty file each leave a blank
 *   entry in `grok inspect`; an empty list leaves none.
 */
export function renderGrokManifest(version: string): JsonObject {
  return {
    ...sharedFields(version),
    logo: 'assets/icon.svg',
    mcpServers: './grok/mcp.json',
    hooks: [],
  };
}

/**
 * The `automem-remote` folder's Grok Build manifest. Grok Build also loads plugins enabled in
 * Claude Code, whatever its own catalog lists, and it cannot fill in Claude's form. Without
 * this manifest it reads the Claude one. That gives it Claude's hooks and a `memory` server
 * whose URL is the literal text `${user_config.mcp_url}`. So this one takes the form of
 * `renderGrokManifest`: the skill and commands, no server and no hooks. Tested with Grok
 * 1.0.77, and pinned by tests/host-smoke/grok-real-host.test.ts.
 */
export function renderGrokRemoteManifest(version: string): JsonObject {
  return {
    ...renderGrokManifest(version),
    name: PACKAGE_METADATA.remoteName,
    description: PACKAGE_METADATA.remoteDescription,
  };
}

/** The file both Grok manifests name in place of the Claude servers. */
export function renderGrokServers(): JsonObject {
  return { mcpServers: {} };
}

/**
 * Grok Build reads this catalog before the Claude one, so it never offers `automem-remote`.
 * It still loads that plugin when it is enabled in Claude Code, which is why
 * `renderGrokRemoteManifest` exists.
 */
export function renderGrokMarketplace(): JsonObject {
  return {
    name: PACKAGE_METADATA.marketplaceName,
    description: 'AutoMem for Grok Build: persistent memory for AI assistants.',
    owner: PACKAGE_METADATA.author,
    plugins: [
      {
        name: PACKAGE_METADATA.name,
        description: PACKAGE_METADATA.description,
        category: 'productivity',
        source: { type: 'local', path: './plugins/automem' },
        homepage: PACKAGE_LINKS.homepage,
        keywords: PACKAGE_METADATA.keywords,
      },
    ],
  };
}

/**
 * The Claude Desktop extension's links and icon. The rest of `manifest.json` (tools, form,
 * marketing text, version) is written by hand or by Release Please, and passes through.
 */
export function applyDesktopMetadata(manifest: JsonObject): JsonObject {
  // Taken out and put back, so the privacy link always sits right after `support`.
  const { privacy_policies: _placed, ...rest } = manifest;
  const links: JsonObject = {
    homepage: PACKAGE_LINKS.homepage,
    documentation: PACKAGE_LINKS.docs,
    support: PACKAGE_LINKS.support,
    icon: 'assets/icon.png',
  };
  const entries = Object.entries({ ...rest, ...links }).flatMap((entry): [string, unknown][] =>
    entry[0] === 'support' ? [entry, ['privacy_policies', [PACKAGE_LINKS.privacy]]] : [entry]
  );
  return Object.fromEntries(entries);
}
