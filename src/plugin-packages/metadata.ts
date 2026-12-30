/**
 * The one source for what every host package says about AutoMem: names, copy, links and the
 * tools a plugin offers. `manifests.ts` turns it into each host's format, and
 * `scripts/sync-plugin-packages.ts` writes the files during prebuild. The version is never
 * kept here; it always comes from package.json.
 */

export const PACKAGE_LINKS: Readonly<
  Record<'homepage' | 'docs' | 'connectionGuide' | 'privacy' | 'support' | 'repository', string>
> = {
  homepage: 'https://automem.ai',
  docs: 'https://automem.ai/docs/',
  connectionGuide: 'https://automem.ai/docs/getting-started/choose-your-connection/',
  privacy: 'https://automem.ai/privacy/',
  support: 'https://github.com/verygoodplugins/mcp-automem/issues',
  repository: 'https://github.com/verygoodplugins/mcp-automem',
};

export const PACKAGE_METADATA = {
  name: 'automem',
  remoteName: 'automem-remote',
  marketplaceName: 'verygoodplugins-mcp-automem',
  displayName: 'AutoMem',
  description:
    'Persistent memory across conversations. Remember preferences, decisions, and project context with AutoMem.',
  author: {
    name: 'Very Good Plugins',
    email: 'info@verygoodplugins.com',
    url: 'https://github.com/verygoodplugins',
  },
  remoteDisplayName: 'AutoMem (remote)',
  remoteDescription:
    'Persistent memory across conversations through your remote AutoMem MCP bridge.',
  license: 'MIT',
  keywords: ['memory', 'context', 'automem', 'mcp', 'persistence', 'knowledge-graph'],
} as const;

/**
 * The tools Cursor and Grok Bot may call. `delete_memory` stays out: a Bot that reads mail
 * and web pages is prompt-injectable, and delete-by-tag has no dry run.
 * A request only: Cursor 3.36.4 enables the tool all the same.
 */
export const PLUGIN_ENABLED_TOOLS: readonly string[] = [
  'recall_memory',
  'store_memory',
  'associate_memories',
  'update_memory',
  'check_database_health',
];

export type CursorPluginShape = 'switching' | 'two-plugin';
export interface CursorRenderOptions {
  /** One plugin that switches transport, or a local and a remote plugin side by side. */
  shape: CursorPluginShape;
  /** Whether the remote entry sends the Remote MCP token as `X-API-Key`. */
  sendTokenHeader: boolean;
}
/**
 * Change one constant to switch shape, then run npm run build.
 *
 * `two-plugin` is the shipped shape. Cursor's desktop loader can keep `url` and
 * `command` on one entry and pick the filled transport, but Grok Bot infers the
 * transport from `command` when both are present. A marketplace install then
 * starts the stdio server with no form, and remote HTTP OAuth never begins.
 * One plugin per transport keeps each server entry unambiguous.
 */
export const CURSOR_PLUGIN_SHAPE: CursorPluginShape = 'two-plugin';
export const CURSOR_SEND_TOKEN_HEADER: boolean = true;

/** The published local MCP server. The dist-tag keeps npx working inside a clone of this repo. */
export const STDIO_LAUNCHER = {
  command: 'npx',
  args: ['-y', '@verygoodplugins/mcp-automem@latest'],
} as const;

/** The form Claude Code shows for the local `automem` plugin. */
export const CLAUDE_LOCAL_USER_CONFIG = {
  api_url: {
    type: 'string',
    title: 'AutoMem API URL',
    description:
      "Base URL of your AutoMem REST API (for example https://your-app.railway.app or http://127.0.0.1:8001), not the remote MCP /mcp URL. AUTOMEM_API_URL in your environment or a project .env overrides the saved value. Leave empty to use your environment's setting, or http://127.0.0.1:8001.",
  },
  api_key: {
    type: 'string',
    title: 'AutoMem API key',
    description:
      'The AUTOMEM_API_TOKEN set on your AutoMem server, local or hosted. Docker Compose falls back to test-token. Leave empty only if an AutoMem v0.16.3 or older server has no token. When an API URL is saved, the key is sent only to that URL. AUTOMEM_API_KEY in your environment or a project .env overrides the saved value.',
    sensitive: true,
  },
} as const;

/**
 * The form for `automem-remote`. Neither field is marked `required`: Claude Code drops the
 * server without a message when a required one is empty.
 */
export const CLAUDE_REMOTE_USER_CONFIG = {
  mcp_url: {
    type: 'string',
    title: 'Remote MCP URL',
    description:
      'Your AutoMem MCP bridge URL, ending in /mcp (for example https://your-bridge.railway.app/mcp), not the REST API URL. After saving, open /mcp and sign in to memory.',
  },
  mcp_token: {
    type: 'string',
    title: 'Remote MCP token',
    description:
      'Leave empty to sign in with OAuth from /mcp. Fill it only for a bridge without OAuth sign-in or a headless install: the AUTOMEM_API_TOKEN set on your AutoMem server, sent in a header. To go back to OAuth, uninstall and reinstall this plugin.',
    sensitive: true,
  },
} as const;

/**
 * An exported variable replaces only its own field. The server then keeps a saved key from an
 * exported URL (misplacedFormKey in src/env.ts), but an exported key alone goes to the saved URL.
 */
const EXPORT_API_PAIR =
  ' The saved key belongs to the saved URL: if you export AUTOMEM_API_URL or AUTOMEM_API_KEY, export both.';

/**
 * The Configure form Cursor and Grok Bot show. Use only `type`, `title` and `description`:
 * one keyword the loader does not know drops the whole manifest without an error, and the
 * loader never applies `default`.
 *
 * The two bridge fields do not take the exported variable of the same name; see cursorRemote in
 * manifests.ts.
 */
export const CURSOR_LOCAL_VARIABLES = {
  AUTOMEM_API_URL: {
    type: 'string',
    title: 'AutoMem API URL',
    description:
      'Fill this and the API key to run the local MCP server, or fill Remote MCP URL instead. Base URL of your AutoMem REST API (for example https://your-app.railway.app), not the remote MCP /mcp URL. It must be reachable from the computer that runs the plugin; on Grok Bot that is the cloud Bot computer, so localhost will not work.',
  },
  AUTOMEM_API_KEY: {
    type: 'string',
    title: 'AutoMem API key',
    description:
      'Goes with the AutoMem API URL. The AUTOMEM_API_TOKEN set on your AutoMem server, local or hosted. Docker Compose falls back to test-token. Leave empty only if an AutoMem v0.16.3 or older server has no token, or if you filled Remote MCP URL.' +
      EXPORT_API_PAIR,
  },
} as const;

/** The same two fields for the `two-plugin` shape, whose local form has no Remote MCP URL. */
export const CURSOR_LOCAL_ONLY_VARIABLES = {
  AUTOMEM_API_URL: {
    ...CURSOR_LOCAL_VARIABLES.AUTOMEM_API_URL,
    description:
      'Base URL of your AutoMem REST API (for example https://your-app.railway.app), not the remote MCP /mcp URL. It must be reachable from the computer that runs the plugin; on Grok Bot that is the cloud Bot computer, so localhost will not work.',
  },
  AUTOMEM_API_KEY: {
    ...CURSOR_LOCAL_VARIABLES.AUTOMEM_API_KEY,
    description:
      'Goes with the AutoMem API URL. The AUTOMEM_API_TOKEN set on your AutoMem server, local or hosted. Docker Compose falls back to test-token. Leave empty only if an AutoMem v0.16.3 or older server has no token.' +
      EXPORT_API_PAIR,
  },
} as const;

/** The Remote MCP URL text for `automem-remote`, which has no local server to fall back to. */
export const CURSOR_REMOTE_ONLY_URL_DESCRIPTION =
  'Your AutoMem MCP bridge URL, ending in /mcp (for example https://your-bridge.railway.app/mcp), not the REST API URL.';

/**
 * Cursor's Configure form has labelled every remote field Optional. The URL is required
 * for this plugin, so the title says so even if the host still prints Optional. The token
 * title has to stand without the tooltip: a filled token on an OAuth bridge produced an
 * unclear save error and a blank form.
 */
export const CURSOR_REMOTE_ONLY_URL_TITLE = 'Remote MCP URL (required)';
export const CURSOR_REMOTE_ONLY_TOKEN_TITLE = 'API token (leave blank for OAuth)';
export const CURSOR_REMOTE_ONLY_TOKEN_DESCRIPTION =
  'Leave empty when your bridge supports OAuth sign-in (the default). Fill it only for header-only bridges: the AUTOMEM_API_TOKEN set on your AutoMem server, sent to the Remote MCP URL in a header. Never put it in the URL.';

export const CURSOR_REMOTE_VARIABLES = {
  AUTOMEM_MCP_URL: {
    type: 'string',
    title: 'Remote MCP URL',
    description:
      'Your AutoMem MCP bridge URL, ending in /mcp (for example https://your-bridge.railway.app/mcp), not the REST API URL. When this is filled it wins, and the API URL and key are not used. Leave empty to run the local MCP server.',
  },
  AUTOMEM_MCP_TOKEN: {
    type: 'string',
    title: 'Remote MCP token',
    description:
      'Leave empty to sign in with OAuth. Fill it only when your bridge has no OAuth sign-in: the AUTOMEM_API_TOKEN set on your AutoMem server, sent to the Remote MCP URL in a header. Never put it in the URL.',
  },
} as const;

/** What the Codex and ChatGPT desktop plugin listing shows. */
export const CODEX_LISTING = {
  // At most 30 characters.
  shortDescription: 'Memory across conversations',
  longDescription:
    'AutoMem teaches the assistant to recall preferences, decisions and project context when a session starts, and to store new ones as they settle. This plugin adds the memory instructions, not the connection. Connect AutoMem separately, with the AutoMem installer (npx -y @verygoodplugins/mcp-automem@latest install) or with codex mcp add.',
  category: 'Productivity',
  // At most three, of at most 128 characters each.
  defaultPrompt: [
    'What do you remember about this project?',
    'Remember this decision and why we made it.',
    'Have we fixed an error like this before?',
  ],
} as const;
