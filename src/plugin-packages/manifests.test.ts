import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  applyDesktopMetadata,
  renderClaudeManifest,
  renderClaudeMarketplace,
  renderCodexManifest,
  renderCodexMarketplace,
  renderCursorManifest,
  renderCursorMarketplace,
  renderCursorRemoteManifest,
  renderGrokManifest,
  renderGrokMarketplace,
  renderGrokRemoteManifest,
  renderGrokServers,
} from './manifests.js';
import { PACKAGE_LINKS } from './metadata.js';

describe('Claude listing', () => {
  it('gives the Claude manifest its listing fields', () => {
    expect(renderClaudeManifest('1.2.3')).toMatchObject({
      name: 'automem',
      version: '1.2.3',
      displayName: 'AutoMem',
      icon: './assets/icon.png',
      documentationUrl: 'https://automem.ai/docs/',
      supportUrl: 'https://github.com/verygoodplugins/mcp-automem/issues',
      privacyPolicyUrl: 'https://automem.ai/privacy/',
      mcpServers: './.mcp.json',
    });
    expect(renderClaudeManifest('1.2.3')).not.toHaveProperty('logo');
  });

  it('gives automem-remote one inline http server and an optional URL', () => {
    // Plain JSON whose nested shape is what this case checks.
    const m = renderClaudeManifest('1.2.3', 'automem-remote') as {
      mcpServers: unknown;
      userConfig: Record<string, Record<string, unknown>>;
    };
    expect(m).toMatchObject({
      name: 'automem-remote',
      version: '1.2.3',
      displayName: 'AutoMem (remote)',
      icon: './assets/icon.png',
      privacyPolicyUrl: 'https://automem.ai/privacy/',
    });
    expect(m.mcpServers).toEqual({
      memory: {
        type: 'http',
        url: '${user_config.mcp_url}',
        headers: { 'X-API-Key': '${user_config.mcp_token}' },
      },
    });
    expect(Object.keys(m.userConfig)).toEqual(['mcp_url', 'mcp_token']);
    // A required field left empty makes the server vanish without a message.
    expect(m.userConfig.mcp_url).not.toHaveProperty('required');
    expect(m.userConfig.mcp_token).not.toHaveProperty('required');
    expect(m.userConfig.mcp_token.sensitive).toBe(true);
  });

  it('lists both plugins in the Claude catalog, the local one first', () => {
    expect(renderClaudeMarketplace('1.2.3').plugins).toEqual([
      expect.objectContaining({
        name: 'automem',
        source: './plugins/automem',
        version: '1.2.3',
        displayName: 'AutoMem',
      }),
      expect.objectContaining({
        name: 'automem-remote',
        source: './plugins/automem-remote',
        version: '1.2.3',
        displayName: 'AutoMem (remote)',
      }),
    ]);
  });

  it('keeps logo out of the Claude catalog; Cursor catalog entries stay schema-thin', () => {
    expect(JSON.stringify(renderClaudeMarketplace('1.2.3'))).not.toMatch(/"(logo|icon)"/);
    const cursor = renderCursorMarketplace({ shape: 'switching' });
    expect(cursor.name).toBe('verygoodplugins-mcp-automem');
    expect(cursor.owner).toEqual({
      name: 'Very Good Plugins',
      email: 'info@verygoodplugins.com',
    });
    expect(cursor.plugins).toEqual([
      {
        name: 'automem',
        source: './plugins/automem',
        description:
          'Persistent memory across conversations. Remember preferences, decisions, and project context with AutoMem.',
      },
    ]);
    expect(renderCursorMarketplace({ shape: 'two-plugin' }).plugins).toEqual([
      {
        name: 'automem',
        source: './plugins/automem',
        description:
          'Persistent memory across conversations. Remember preferences, decisions, and project context with AutoMem.',
      },
      {
        name: 'automem-remote',
        source: './plugins/automem-remote',
        description:
          'Persistent memory across conversations through your remote AutoMem MCP bridge.',
      },
    ]);
  });

  it('omits author.url from Cursor plugin manifests and keeps it on Claude', () => {
    expect(renderClaudeManifest('1.2.3').author).toEqual({
      name: 'Very Good Plugins',
      email: 'info@verygoodplugins.com',
      url: 'https://github.com/verygoodplugins',
    });
    expect(renderCursorManifest('1.2.3').author).toEqual({
      name: 'Very Good Plugins',
      email: 'info@verygoodplugins.com',
    });
    expect(renderCursorRemoteManifest('1.2.3').author).toEqual({
      name: 'Very Good Plugins',
      email: 'info@verygoodplugins.com',
    });
    expect(renderCursorManifest('1.2.3')).toMatchObject({
      displayName: 'AutoMem',
      logo: 'assets/icon.svg',
    });
  });
});

// The manifests are plain JSON whose nested shape is what these cases check.
interface CursorManifest {
  name: string;
  mcpServers: Record<string, Record<string, unknown>>;
  variables: Record<string, unknown> & { properties: Record<string, Record<string, unknown>> };
}
const asCursor = (manifest: unknown) => manifest as CursorManifest;

const switching = asCursor(
  renderCursorManifest('1.2.3', { shape: 'switching', sendTokenHeader: true })
);
const twoPluginLocal = asCursor(renderCursorManifest('1.2.3', { shape: 'two-plugin' }));
const twoPluginRemote = asCursor(
  renderCursorRemoteManifest('1.2.3', { shape: 'two-plugin', sendTokenHeader: true })
);
const withoutHeader = asCursor(
  renderCursorManifest('1.2.3', { shape: 'switching', sendTokenHeader: false })
);

describe('Cursor manifest', () => {
  const stdio = {
    command: 'npx',
    args: ['-y', 'automem-server@npm:@verygoodplugins/mcp-automem@1.2.3'],
    env: {
      AUTOMEM_API_URL: '${AUTOMEM_API_URL:-}',
      AUTOMEM_API_KEY: '${AUTOMEM_API_KEY:-}',
      AUTOMEM_REQUIRE_API_URL: '1',
      AUTOMEM_FORM_API_URL: '${automem_api_url:-}',
      AUTOMEM_FORM_API_KEY: '${automem_api_key:-}',
      AUTOMEM_FALLBACK_CONNECTION: 'cursor',
    },
  };
  const remote = {
    url: '${automem_mcp_url:-}',
    headers: { 'X-API-Key': '${automem_mcp_token:-}' },
  };
  const enabledTools = [
    'recall_memory',
    'store_memory',
    'associate_memories',
    'update_memory',
    'check_database_health',
  ];

  it('switching shape: one entry carries both transports', () => {
    const { mcpServers, variables } = switching;
    expect(mcpServers).toEqual({ memory: { ...remote, ...stdio, enabledTools } });
    expect(Object.keys(variables.properties)).toEqual([
      'AUTOMEM_API_URL',
      'AUTOMEM_API_KEY',
      'AUTOMEM_MCP_URL',
      'AUTOMEM_MCP_TOKEN',
    ]);
    expect(variables).not.toHaveProperty('required');
    expect(variables.properties.AUTOMEM_API_URL).not.toHaveProperty('minLength');
    expect(variables.properties.AUTOMEM_MCP_URL.title).toBe('Remote MCP URL');
    expect(variables.properties.AUTOMEM_MCP_TOKEN.title).toBe('Remote MCP token');
  });

  it('fallback (a): two plugins, one transport each', () => {
    expect(twoPluginLocal.mcpServers).toEqual({ memory: { ...stdio, enabledTools } });
    expect(Object.keys(twoPluginLocal.variables.properties)).toEqual([
      'AUTOMEM_API_URL',
      'AUTOMEM_API_KEY',
    ]);
    // Neither form may point at a field that only the other plugin has.
    for (const { description } of Object.values(twoPluginLocal.variables.properties)) {
      expect(description).not.toMatch(/Remote MCP/);
    }
    // The remote-only plugin has no local server to fall back to.
    expect(twoPluginRemote.variables.properties.AUTOMEM_MCP_URL.description).not.toMatch(
      /local MCP server/
    );
    expect(twoPluginRemote.name).toBe('automem-remote');
    expect(twoPluginRemote.mcpServers).toEqual({ memory: { ...remote, enabledTools } });
    expect(Object.keys(twoPluginRemote.variables.properties)).toEqual([
      'AUTOMEM_MCP_URL',
      'AUTOMEM_MCP_TOKEN',
    ]);
    expect(twoPluginRemote.variables.required).toEqual(['AUTOMEM_MCP_URL']);
    expect(twoPluginRemote.variables.properties.AUTOMEM_MCP_URL.title).toBe(
      'Remote MCP URL (required)'
    );
    expect(twoPluginRemote.variables.properties.AUTOMEM_MCP_TOKEN.title).toBe(
      'API token (leave blank for OAuth)'
    );
  });

  // Cursor loads plugins enabled in Claude Code too, whatever its own catalog lists.
  it('switching shape: automem-remote adds nothing to Cursor', () => {
    const inert = renderCursorRemoteManifest('1.2.3', { shape: 'switching' });
    expect(inert).toMatchObject({
      name: 'automem-remote',
      version: '1.2.3',
      displayName: 'AutoMem (remote)',
    });
    // For any of these but mcpServers, leaving it out makes Cursor load the default folder.
    expect(inert).toMatchObject({
      mcpServers: {},
      hooks: {},
      rules: [],
      skills: [],
      commands: [],
    });
    expect(JSON.stringify(inert)).not.toMatch(/\$\{|variables/);
  });

  it('fallback (b): the same entry without the header', () => {
    expect(withoutHeader.mcpServers).toEqual({
      memory: { url: remote.url, ...stdio, enabledTools },
    });
    expect(withoutHeader.variables.properties).not.toHaveProperty('AUTOMEM_MCP_TOKEN');
  });

  // Every keyword Cursor 3.36.4's loader accepted when run. Any other keyword drops the whole
  // manifest without an error, and Cursor falls back to .claude-plugin/plugin.json.
  const FIELD = new Set([
    'type',
    'title',
    'description',
    'format',
    'writeOnly',
    'placeholder',
    'default',
    'enum',
    'const',
    'minLength',
    'maxLength',
  ]);
  const SCHEMA = new Set(['type', 'properties', 'required', 'additionalProperties']);
  const TOP = new Set([
    'name',
    'version',
    'description',
    'author',
    'homepage',
    'repository',
    'license',
    'keywords',
    'displayName',
    'logo',
    'hooks',
    'variables',
    'mcpServers',
  ]);

  it.each([
    ['switching', switching],
    ['two-plugin local', twoPluginLocal],
    ['two-plugin remote', twoPluginRemote],
    ['without the token header', withoutHeader],
  ])('%s uses only keywords Cursor accepts', (_name, manifest) => {
    expect(Object.keys(manifest).filter((k) => !TOP.has(k))).toEqual([]);
    expect(Object.keys(manifest.variables).filter((k) => !SCHEMA.has(k))).toEqual([]);
    for (const field of Object.values(manifest.variables.properties)) {
      expect(Object.keys(field).filter((k) => !FIELD.has(k))).toEqual([]);
      if ('enum' in field) expect((field.enum as unknown[]).length).toBeGreaterThan(0);
    }
    expect(manifest.name).toMatch(/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/);
    const text = JSON.stringify(manifest);
    expect(text).not.toContain('Authorization');
    const placeholders = [...text.matchAll(/\$\{[^}]*\}/g)].map(([match]) => match);
    expect(placeholders.length).toBeGreaterThan(0);
    for (const placeholder of placeholders) expect(placeholder).toMatch(/:-\}$/);
  });
});

// Every other check compares these strings with the generator's own output, so wrong copy
// passes them. These literals are what the copy has to say.
describe('form and listing copy', () => {
  const text = (fields: Record<string, Record<string, unknown>>, name: string) =>
    String(fields[name].description);
  const claudeForm = (plugin: 'automem' | 'automem-remote') =>
    renderClaudeManifest('1.2.3', plugin).userConfig as Record<string, Record<string, unknown>>;
  const local = claudeForm('automem');
  const remote = claudeForm('automem-remote');

  it.each([
    ['Claude automem', text(local, 'api_url')],
    ['Cursor switching', text(switching.variables.properties, 'AUTOMEM_API_URL')],
    ['Cursor two-plugin', text(twoPluginLocal.variables.properties, 'AUTOMEM_API_URL')],
  ])('%s: the API URL is the REST API, not the bridge', (_name, description) => {
    expect(description).toContain('Base URL of your AutoMem REST API (for example https://');
    expect(description).toContain(', not the remote MCP /mcp URL.');
    expect(description.match(/\/mcp\b/g)).toHaveLength(1);
  });

  it.each([
    ['Claude automem-remote', text(remote, 'mcp_url')],
    ['Cursor switching', text(switching.variables.properties, 'AUTOMEM_MCP_URL')],
    ['Cursor two-plugin', text(twoPluginRemote.variables.properties, 'AUTOMEM_MCP_URL')],
  ])('%s: the Remote MCP URL is the bridge, not the REST API', (_name, description) => {
    expect(description).toMatch(/^Your AutoMem MCP bridge URL, ending in \/mcp \(/);
    expect(description).toContain(', not the REST API URL.');
    expect(description.match(/REST/g)).toHaveLength(1);
  });

  it.each([
    ['Claude automem-remote', text(remote, 'mcp_token')],
    ['Cursor switching', text(switching.variables.properties, 'AUTOMEM_MCP_TOKEN')],
  ])('%s: the token goes in a header, never in the URL', (_name, description) => {
    expect(description).toMatch(/^Leave empty to sign in with OAuth/);
    expect(description).toMatch(/, sent (to the Remote MCP URL )?in a header\./);
    const rest = description
      .replace('sent to the Remote MCP URL in a header.', '')
      .replace('Never put it in the URL.', '');
    expect(rest).not.toContain('URL');
  });

  it('Cursor two-plugin: the token field is self-explanatory without the tooltip', () => {
    const description = text(twoPluginRemote.variables.properties, 'AUTOMEM_MCP_TOKEN');
    expect(description).toMatch(
      /^Leave empty when your bridge supports OAuth sign-in \(the default\)\./
    );
    expect(description).toContain('Fill it only for header-only bridges');
    expect(description).toMatch(/, sent to the Remote MCP URL in a header\./);
    expect(description).toContain('Never put it in the URL.');
  });

  it.each([
    ['switching', switching],
    ['two-plugin', twoPluginLocal],
  ])('Cursor %s: says to export the API URL and key together', (_shape, manifest) => {
    expect(text(manifest.variables.properties, 'AUTOMEM_API_KEY')).toContain(
      'if you export AUTOMEM_API_URL or AUTOMEM_API_KEY, export both'
    );
  });

  it.each([
    ['switching', switching],
    ['two-plugin', twoPluginRemote],
  ])('Cursor %s: offers no export for the bridge fields', (_shape, manifest) => {
    for (const name of ['AUTOMEM_MCP_URL', 'AUTOMEM_MCP_TOKEN']) {
      expect(text(manifest.variables.properties, name)).not.toMatch(/export|environment/);
    }
  });

  it('names the published package and says what automem-remote connects to', () => {
    const { interface: listing } = renderCodexManifest('1.2.3') as {
      interface: { longDescription: string };
    };
    expect(listing.longDescription).toContain(
      '(npx -y @verygoodplugins/mcp-automem@latest install)'
    );
    expect(renderClaudeManifest('1.2.3', 'automem-remote').description).toBe(
      'Persistent memory across conversations through your remote AutoMem MCP bridge.'
    );
  });

  it('pins every link', () => {
    expect(PACKAGE_LINKS).toEqual({
      homepage: 'https://automem.ai',
      docs: 'https://automem.ai/docs/',
      connectionGuide: 'https://automem.ai/docs/getting-started/choose-your-connection/',
      privacy: 'https://automem.ai/privacy/',
      support: 'https://github.com/verygoodplugins/mcp-automem/issues',
      repository: 'https://github.com/verygoodplugins/mcp-automem',
    });
  });
});

describe('Codex and ChatGPT desktop package', () => {
  it('describes AutoMem to Codex without a server or hooks', () => {
    const m = renderCodexManifest('1.2.3') as {
      interface: { shortDescription: string; defaultPrompt: string[] };
    };
    expect(m).toMatchObject({ name: 'automem', version: '1.2.3', skills: './skills/' });
    expect(m.interface).toMatchObject({
      displayName: 'AutoMem',
      shortDescription: 'Memory across conversations',
      developerName: 'Very Good Plugins',
      category: 'Productivity',
      websiteURL: 'https://automem.ai',
      supportURL: 'https://github.com/verygoodplugins/mcp-automem/issues',
      privacyPolicyURL: 'https://automem.ai/privacy/',
      composerIcon: './assets/icon.png',
      logo: './assets/icon.png',
    });
    expect(m.interface).not.toHaveProperty('termsOfServiceURL'); // AutoMem has no terms page
    expect(m.interface.shortDescription.length).toBeLessThanOrEqual(30);
    expect(m.interface.defaultPrompt.length).toBeLessThanOrEqual(3);
    for (const prompt of m.interface.defaultPrompt) expect(prompt.length).toBeLessThanOrEqual(128);
    expect(JSON.stringify(m)).not.toMatch(/user_config|"\.\/\.mcp\.json"/);
    // Leaving either field out makes Codex load the Claude files at their default paths.
    expect(m).toMatchObject({ mcpServers: {}, hooks: {} });
  });

  it('offers only automem, with the policy fields Codex requires', () => {
    const m = renderCodexMarketplace();
    expect(m.name).toBe('verygoodplugins-mcp-automem');
    expect(m.interface).toEqual({ displayName: 'AutoMem' });
    expect(m.plugins).toEqual([
      {
        name: 'automem',
        source: { source: 'local', path: './plugins/automem' },
        policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
        category: 'Productivity',
      },
    ]);
  });
});

describe('Grok Build package', () => {
  it('gives Grok Build the listing and content, no server and no hooks', () => {
    const m = renderGrokManifest('1.2.3');
    expect(m).toMatchObject({
      name: 'automem',
      version: '1.2.3',
      homepage: 'https://automem.ai',
      repository: 'https://github.com/verygoodplugins/mcp-automem',
      license: 'MIT',
      logo: 'assets/icon.svg',
    });
    expect(JSON.stringify(m)).not.toMatch(/user_config|session-start|"\.\/\.mcp\.json"/);
    // Grok ignores an empty object here and loads .mcp.json; only a path replaces that file.
    expect(m).toMatchObject({ mcpServers: './grok/mcp.json', hooks: [] });
    expect(renderGrokServers()).toEqual({ mcpServers: {} });
  });

  // Grok Build loads plugins enabled in Claude Code too, whatever its own catalog lists.
  it('gives automem-remote the same manifest under its own name', () => {
    const m = renderGrokRemoteManifest('1.2.3');
    expect(m).toMatchObject({
      name: 'automem-remote',
      version: '1.2.3',
      description: 'Persistent memory across conversations through your remote AutoMem MCP bridge.',
      logo: 'assets/icon.svg',
    });
    // `hooks: []` keeps Grok from loading hooks/hooks.json. The server path is the same form
    // as in `automem`. With no Grok manifest at all, Grok reads the Claude one: a server whose
    // URL is form text.
    expect(m).toMatchObject({ mcpServers: './grok/mcp.json', hooks: [] });
    expect(JSON.stringify(m)).not.toMatch(/user_config|\$\{|session-start/);
    expect(Object.keys(m)).toEqual(Object.keys(renderGrokManifest('1.2.3')));
  });

  it('lists only automem for Grok Build', () => {
    expect(renderGrokMarketplace().plugins).toEqual([
      expect.objectContaining({
        name: 'automem',
        source: { type: 'local', path: './plugins/automem' },
      }),
    ]);
  });
});

describe('desktop extension and MCP registry', () => {
  const readJson = (file: string) =>
    JSON.parse(fs.readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8'));

  it('gives the desktop extension its links and changes nothing else', () => {
    const before = readJson('manifest.json');
    const after = applyDesktopMetadata(before);
    expect(after).toMatchObject({
      homepage: 'https://automem.ai',
      documentation: 'https://automem.ai/docs/',
      support: 'https://github.com/verygoodplugins/mcp-automem/issues',
      privacy_policies: ['https://automem.ai/privacy/'],
      icon: 'assets/icon.png',
    });
    expect(after.tools).toEqual(before.tools);
    // The committed file is already in sync, key order included.
    expect(JSON.stringify(after)).toBe(JSON.stringify(before));
    expect(before.user_config.automem_api_url.description).toMatch(/REST.*\/mcp/);
  });

  it('puts a missing privacy link after support and keeps every other key', () => {
    const { privacy_policies: _removed, ...without } = readJson('manifest.json');
    const keys = Object.keys(applyDesktopMetadata({ ...without, version: '9.9.9' }));
    expect(keys[keys.indexOf('support') + 1]).toBe('privacy_policies');
    expect(keys.filter((key) => key !== 'privacy_policies')).toEqual(Object.keys(without));
    expect(applyDesktopMetadata({ ...without, version: '9.9.9' }).version).toBe('9.9.9');
  });

  it('requires a registry header only where OAuth does not apply', () => {
    const [http, sse] = readJson('server.json').remotes;
    expect(http.type).toBe('streamable-http');
    expect(http.headers[0]).toMatchObject({
      name: 'Authorization',
      isRequired: false,
      isSecret: true,
    });
    expect(http.headers[0].description).toMatch(/OAuth/);
    // The bridge's OAuth covers /mcp only; the legacy SSE route needs a static header.
    expect(sse).toMatchObject({
      type: 'sse',
      headers: [{ name: 'Authorization', isRequired: true, isSecret: true }],
    });
    for (const remote of [http, sse]) {
      expect(remote.headers[0].description).toMatch(/never in the URL/);
      expect(remote.variables.endpoint.description).toMatch(/MCP bridge/);
    }
  });
});
