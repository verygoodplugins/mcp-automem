import {
  CLAUDE_LOCAL_USER_CONFIG,
  CURSOR_VARIABLES,
  PACKAGE_LINKS,
  PACKAGE_METADATA,
  PLUGIN_ENABLED_TOOLS,
  STDIO_LAUNCHER,
} from './metadata.js';

export type JsonObject = Record<string, unknown>;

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

export function renderClaudeManifest(version: string): JsonObject {
  return {
    ...sharedFields(version),
    // Claude Code names these fields its own way, and Cursor documents no equivalent.
    displayName: PACKAGE_METADATA.displayName,
    icon: './assets/icon.png',
    documentationUrl: PACKAGE_LINKS.docs,
    supportUrl: PACKAGE_LINKS.support,
    privacyPolicyUrl: PACKAGE_LINKS.privacy,
    mcpServers: './.mcp.json',
    userConfig: CLAUDE_LOCAL_USER_CONFIG,
  };
}

export function renderCursorManifest(version: string): JsonObject {
  return {
    ...sharedFields(version),
    displayName: PACKAGE_METADATA.displayName,
    logo: 'assets/icon.svg',
    hooks: './cursor/hooks.json',
    variables: {
      type: 'object',
      properties: CURSOR_VARIABLES,
      required: ['AUTOMEM_API_URL'],
    },
    mcpServers: {
      memory: {
        ...STDIO_LAUNCHER,
        env: {
          AUTOMEM_API_URL: '${AUTOMEM_API_URL}',
          AUTOMEM_API_KEY: '${AUTOMEM_API_KEY:-}',
        },
        enabledTools: PLUGIN_ENABLED_TOOLS,
      },
    },
  };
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
    ],
  };
}

/**
 * Cursor and Grok Bot read this catalog before the Claude one, so what Claude lists never
 * decides what they show. Entries carry no version: each plugin manifest has it.
 */
export function renderCursorMarketplace(): JsonObject {
  return {
    name: PACKAGE_METADATA.marketplaceName,
    owner: PACKAGE_METADATA.author,
    metadata: {
      description: 'AutoMem for Cursor and Grok Bot: persistent memory for AI assistants.',
    },
    plugins: [
      {
        name: PACKAGE_METADATA.name,
        source: './plugins/automem',
        displayName: PACKAGE_METADATA.displayName,
        description: PACKAGE_METADATA.description,
        author: PACKAGE_METADATA.author,
        homepage: PACKAGE_LINKS.homepage,
        repository: PACKAGE_LINKS.repository,
        license: PACKAGE_METADATA.license,
        keywords: PACKAGE_METADATA.keywords,
        logo: 'assets/icon.svg',
      },
    ],
  };
}
