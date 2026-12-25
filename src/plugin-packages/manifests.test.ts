import { describe, expect, it } from 'vitest';
import {
  renderClaudeManifest,
  renderClaudeMarketplace,
  renderCursorMarketplace,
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

  it('keeps logo out of the Claude catalog and in the Cursor one', () => {
    expect(JSON.stringify(renderClaudeMarketplace('1.2.3'))).not.toMatch(/"(logo|icon)"/);
    const cursor = renderCursorMarketplace();
    expect(cursor.name).toBe('verygoodplugins-mcp-automem');
    expect(cursor.plugins).toEqual([
      expect.objectContaining({
        name: 'automem',
        source: './plugins/automem',
        displayName: 'AutoMem',
        logo: 'assets/icon.svg',
      }),
    ]);
  });
});

// Every other check compares these strings with the generator's own output, so wrong copy
// passes them. These literals are what the copy has to say.
describe('form and listing copy', () => {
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
