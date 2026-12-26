import {
  CLAUDE_LOCAL_USER_CONFIG,
  CLAUDE_REMOTE_USER_CONFIG,
  CURSOR_LOCAL_ONLY_VARIABLES,
  CURSOR_LOCAL_VARIABLES,
  CURSOR_PLUGIN_SHAPE,
  CURSOR_REMOTE_ONLY_URL_DESCRIPTION,
  CURSOR_REMOTE_VARIABLES,
  CURSOR_SEND_TOKEN_HEADER,
  PACKAGE_LINKS,
  PACKAGE_METADATA,
  PLUGIN_ENABLED_TOOLS,
  STDIO_LAUNCHER,
  type CursorRenderOptions,
} from './metadata.js';

export type JsonObject = Record<string, unknown>;
export type ClaudePluginName = 'automem' | 'automem-remote';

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
  server: JsonObject
): JsonObject {
  return {
    ...identity,
    logo: 'assets/icon.svg',
    hooks: './cursor/hooks.json',
    variables: { type: 'object', properties: variables },
    mcpServers: { memory: { ...server, enabledTools: PLUGIN_ENABLED_TOOLS } },
  };
}

/**
 * The `automem` plugin for Cursor and Grok Bot. In the `switching` shape one entry holds
 * both transports: a filled `url` wins, and a blank one runs `command`. That rule is
 * Cursor's own and undocumented, so tests/host-smoke/cursor-transport-switch.test.ts pins
 * it against the installed app.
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
    { ...sharedFields(version), displayName: PACKAGE_METADATA.displayName },
    { ...local, ...remote.variables },
    {
      ...remote.server,
      ...STDIO_LAUNCHER,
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
  const identity = { ...sharedFields(version), ...REMOTE_IDENTITY };
  if (shape === 'switching') {
    const nothing = { mcpServers: {}, hooks: {}, rules: [], skills: [], commands: [] };
    return { ...identity, logo: 'assets/icon.svg', ...nothing };
  }
  const remote = cursorRemote(sendTokenHeader);
  return cursorManifest(
    identity,
    {
      ...remote.variables,
      AUTOMEM_MCP_URL: {
        ...CURSOR_REMOTE_VARIABLES.AUTOMEM_MCP_URL,
        description: CURSOR_REMOTE_ONLY_URL_DESCRIPTION,
      },
    },
    remote.server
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

function cursorCatalogEntry(name: string, displayName: string, description: string): JsonObject {
  return {
    name,
    source: `./plugins/${name}`,
    displayName,
    description,
    author: PACKAGE_METADATA.author,
    homepage: PACKAGE_LINKS.homepage,
    repository: PACKAGE_LINKS.repository,
    license: PACKAGE_METADATA.license,
    keywords: PACKAGE_METADATA.keywords,
    logo: 'assets/icon.svg',
  };
}

/**
 * Cursor and Grok Bot read this catalog before the Claude one, so what Claude lists never
 * decides what they show. Entries carry no version: each plugin manifest has it.
 */
export function renderCursorMarketplace(options: Partial<CursorRenderOptions> = {}): JsonObject {
  const { shape = CURSOR_PLUGIN_SHAPE } = options;
  const plugins = [
    cursorCatalogEntry(
      PACKAGE_METADATA.name,
      PACKAGE_METADATA.displayName,
      PACKAGE_METADATA.description
    ),
  ];
  if (shape === 'two-plugin') {
    plugins.push(
      cursorCatalogEntry(
        PACKAGE_METADATA.remoteName,
        PACKAGE_METADATA.remoteDisplayName,
        PACKAGE_METADATA.remoteDescription
      )
    );
  }
  return {
    name: PACKAGE_METADATA.marketplaceName,
    owner: PACKAGE_METADATA.author,
    metadata: {
      description: 'AutoMem for Cursor and Grok Bot: persistent memory for AI assistants.',
    },
    plugins,
  };
}
