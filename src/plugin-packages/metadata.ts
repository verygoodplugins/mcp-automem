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
  marketplaceName: 'verygoodplugins-mcp-automem',
  displayName: 'AutoMem',
  description:
    'Persistent memory across conversations. Remember preferences, decisions, and project context with AutoMem.',
  author: {
    name: 'Very Good Plugins',
    email: 'info@verygoodplugins.com',
    url: 'https://github.com/verygoodplugins',
  },
  license: 'MIT',
  keywords: ['memory', 'context', 'automem', 'mcp', 'persistence', 'knowledge-graph'],
} as const;

/**
 * The tools Cursor and Grok Bot may call. `delete_memory` stays out: a Bot that reads mail
 * and web pages is prompt-injectable, and delete-by-tag has no dry run.
 */
export const PLUGIN_ENABLED_TOOLS: readonly string[] = [
  'recall_memory',
  'store_memory',
  'associate_memories',
  'update_memory',
  'check_database_health',
];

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

/** The Configure form Cursor and Grok Bot show. */
export const CURSOR_VARIABLES = {
  AUTOMEM_API_URL: {
    type: 'string',
    title: 'AutoMem API URL',
    description:
      'Base URL of your AutoMem REST API (for example https://your-app.railway.app), not the remote MCP /mcp URL. It must be reachable from the computer that runs the plugin; on Grok Bot that is the cloud Bot computer, so localhost will not work.',
    minLength: 1,
  },
  AUTOMEM_API_KEY: {
    type: 'string',
    title: 'AutoMem API key',
    description:
      'The AUTOMEM_API_TOKEN set on your AutoMem server, local or hosted. Docker Compose falls back to test-token. Leave empty only if an AutoMem v0.16.3 or older server has no token.',
    default: '',
  },
} as const;
