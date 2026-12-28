/**
 * Endpoint/key resolution (src/env.ts).
 *
 * The Claude Code plugin prompts for the AutoMem endpoint and key via
 * userConfig. Claude Code does not pass plugin options to a stdio MCP server
 * by itself: the plugin's .mcp.json maps them into the server's environment as
 * CLAUDE_PLUGIN_OPTION_API_URL / CLAUDE_PLUGIN_OPTION_API_KEY. AUTOMEM_* names
 * stay out of .mcp.json — a config-level AUTOMEM_API_URL would shadow the
 * user's own environment, including a legacy AUTOMEM_ENDPOINT (see
 * tests/installer/plugin-mcp-config.test.ts).
 *
 * Precedence: AUTOMEM_API_URL (explicit, documented) beats the plugin option;
 * the plugin option beats the deprecated AUTOMEM_ENDPOINT; everything beats
 * the localhost default. Blank values and unexpanded `${...}` placeholders
 * fall through. An environment key always wins; when the plugin also has a
 * saved URL, its key is sent only to that endpoint (resolveAutoMemApiKey).
 */

import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_AUTOMEM_API_URL,
  describeUnexpandedSettings,
  fillUnexpandedSettings,
  hasMcpSidecarPath,
  isMcpSidecarHealth,
  isLegacyEndpointShadowedByPlugin,
  isPluginApiKeyWithheld,
  readAutoMemApiKeyFromEnv,
  readAutoMemConnectionFile,
  resolveAutoMemApiKey,
  resolveAutoMemApiUrl,
  sameAutoMemEndpoint,
} from './env.js';

describe('readAutoMemConnectionFile', () => {
  it('reads a protected connection exactly and allows an intentionally empty key', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-connection-'));
    try {
      const file = path.join(dir, 'connection.json');
      fs.writeFileSync(
        file,
        JSON.stringify({ endpoint: 'https://memory.example', apiKey: 'key-${env:VALUE}-"quoted"' })
      );
      expect(readAutoMemConnectionFile({ AUTOMEM_CONNECTION_FILE: file })).toEqual({
        endpoint: 'https://memory.example',
        apiKey: 'key-${env:VALUE}-"quoted"',
      });
      fs.writeFileSync(file, JSON.stringify({ endpoint: 'http://127.0.0.1:8001', apiKey: '' }));
      expect(readAutoMemConnectionFile({ AUTOMEM_CONNECTION_FILE: file })).toEqual({
        endpoint: 'http://127.0.0.1:8001',
        apiKey: undefined,
      });
      expect(readAutoMemConnectionFile({})).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails closed without disclosing credentials when the file is missing or invalid', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-connection-'));
    try {
      const file = path.join(dir, 'connection.json');
      expect(() => readAutoMemConnectionFile({ AUTOMEM_CONNECTION_FILE: file })).toThrow(
        /missing or invalid/
      );
      fs.writeFileSync(file, '{"endpoint":"not-a-url", "apiKey":"secret-in-file"}');
      expect(() => readAutoMemConnectionFile({ AUTOMEM_CONNECTION_FILE: file })).toThrow(
        /missing or invalid/
      );
      try {
        readAutoMemConnectionFile({ AUTOMEM_CONNECTION_FILE: file });
      } catch (error) {
        expect(String(error)).not.toContain('secret-in-file');
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('resolveAutoMemApiUrl', () => {
  it('prefers AUTOMEM_API_URL over everything', () => {
    expect(
      resolveAutoMemApiUrl({
        AUTOMEM_API_URL: 'https://primary.example',
        CLAUDE_PLUGIN_OPTION_API_URL: 'https://plugin.example',
        AUTOMEM_ENDPOINT: 'https://legacy.example',
      })
    ).toEqual({ url: 'https://primary.example', source: 'AUTOMEM_API_URL' });
  });

  it('plugin userConfig answer beats the deprecated AUTOMEM_ENDPOINT', () => {
    expect(
      resolveAutoMemApiUrl({
        CLAUDE_PLUGIN_OPTION_API_URL: 'https://plugin.example',
        AUTOMEM_ENDPOINT: 'https://legacy.example',
      })
    ).toEqual({ url: 'https://plugin.example', source: 'CLAUDE_PLUGIN_OPTION_API_URL' });
  });

  it('accepts the lowercase CLAUDE_PLUGIN_OPTION_api_url spelling', () => {
    expect(
      resolveAutoMemApiUrl({ CLAUDE_PLUGIN_OPTION_api_url: 'https://plugin.example' })
    ).toEqual({ url: 'https://plugin.example', source: 'CLAUDE_PLUGIN_OPTION_API_URL' });
  });

  it('falls back to the deprecated AUTOMEM_ENDPOINT, tagged as such', () => {
    expect(resolveAutoMemApiUrl({ AUTOMEM_ENDPOINT: 'https://legacy.example' })).toEqual({
      url: 'https://legacy.example',
      source: 'AUTOMEM_ENDPOINT',
    });
  });

  it('a blank plugin answer falls through to AUTOMEM_ENDPOINT (the blind-accept case)', () => {
    expect(
      resolveAutoMemApiUrl({
        CLAUDE_PLUGIN_OPTION_API_URL: '   ',
        AUTOMEM_ENDPOINT: 'https://legacy.example',
      })
    ).toEqual({ url: 'https://legacy.example', source: 'AUTOMEM_ENDPOINT' });
  });

  it('defaults to localhost when nothing is set', () => {
    expect(resolveAutoMemApiUrl({})).toEqual({
      url: 'http://127.0.0.1:8001',
      source: 'default',
    });
  });
});

describe('unexpanded ${...} templates', () => {
  const templates = [
    '${AUTOMEM_API_URL}',
    ' ${AUTOMEM_API_URL:-} ',
    '${user_config.api_url}',
    '${AUTOMEM_API_URL:-${user_config.api_url}}',
  ];

  it.each(templates)('treats %s as unset for every URL variable', (template) => {
    expect(
      resolveAutoMemApiUrl({
        AUTOMEM_API_URL: template,
        CLAUDE_PLUGIN_OPTION_API_URL: template,
        AUTOMEM_ENDPOINT: 'https://legacy.example',
      })
    ).toEqual({ url: 'https://legacy.example', source: 'AUTOMEM_ENDPOINT' });
    const env = { AUTOMEM_ENDPOINT: template };
    expect(resolveAutoMemApiUrl(env)).toEqual({ url: DEFAULT_AUTOMEM_API_URL, source: 'default' });
    expect(isLegacyEndpointShadowedByPlugin({ ...env, CLAUDE_PLUGIN_OPTION_API_URL: 'x' })).toBe(
      false
    );
  });

  it('treats a template key as unset, so a real one further down is used', () => {
    expect(
      resolveAutoMemApiKey({
        AUTOMEM_API_KEY: '${AUTOMEM_API_KEY:-}',
        AUTOMEM_API_TOKEN: '${AUTOMEM_API_TOKEN}',
        CLAUDE_PLUGIN_OPTION_API_KEY: 'plugin-key',
      })
    ).toBe('plugin-key');
    expect(resolveAutoMemApiKey({ AUTOMEM_API_KEY: '${user_config.api_key}' })).toBeUndefined();
  });

  it('keeps a real value that merely contains a template', () => {
    expect(resolveAutoMemApiKey({ AUTOMEM_API_KEY: 'a${b}c' })).toBe('a${b}c');
  });

  it('explains the built-in default only when a template caused it', () => {
    const note = describeUnexpandedSettings({
      AUTOMEM_API_URL: '${AUTOMEM_API_URL}',
      AUTOMEM_API_KEY: 'fake-real-key',
    }).endpoint;
    expect(note).toContain('literal placeholder text');
    expect(note).toContain(DEFAULT_AUTOMEM_API_URL);
    expect(note).toContain('plugin settings');
    expect(note).toContain('fully restart');
    expect(note).not.toContain('fake-real-key');

    expect(describeUnexpandedSettings({})).toEqual({});
  });

  it('refuses memory calls only when the lost URL was the one that counted', () => {
    for (const name of ['AUTOMEM_API_URL', 'AUTOMEM_ENDPOINT']) {
      expect(describeUnexpandedSettings({ [name]: '${X}' }).refuseCalls).toBe(true);
    }
    // An unfilled plugin option has always meant the local default.
    const plugin = {
      CLAUDE_PLUGIN_OPTION_API_URL: '${user_config.api_url}',
      AUTOMEM_API_KEY: 'fake-host-key',
    };
    expect(describeUnexpandedSettings(plugin).endpoint).toBeDefined();
    expect(describeUnexpandedSettings(plugin).refuseCalls).toBeUndefined();
    expect(resolveAutoMemApiKey(plugin)).toBe('fake-host-key');
  });

  it('does not send the host key to the URL used in place of a template', () => {
    const lost = { AUTOMEM_API_URL: '${AUTOMEM_API_URL}', AUTOMEM_API_KEY: 'fake-host-key' };
    expect(resolveAutoMemApiKey(lost)).toBeUndefined();

    const legacy = { ...lost, AUTOMEM_ENDPOINT: 'https://legacy.example' };
    expect(resolveAutoMemApiKey(legacy)).toBeUndefined();
    const { endpoint, refuseCalls } = describeUnexpandedSettings(legacy);
    expect(endpoint).toContain('the URL in AUTOMEM_ENDPOINT is in use');
    expect(endpoint).toContain('is not sent there');
    expect(endpoint).not.toMatch(/fake-host-key|legacy\.example/);
    expect(refuseCalls).toBeUndefined();

    // A plugin key saved with the plugin URL still belongs to that URL.
    expect(
      resolveAutoMemApiKey({
        ...lost,
        CLAUDE_PLUGIN_OPTION_API_URL: 'https://plugin.example',
        CLAUDE_PLUGIN_OPTION_API_KEY: 'plugin-key',
      })
    ).toBe('plugin-key');
  });

  describe('with a project .env', () => {
    /** As index.ts does: dotenv sets the names the host left out, then the fill runs. */
    const start = (host: Record<string, string>, project: Record<string, string>) => {
      const env: NodeJS.ProcessEnv = { ...project, ...host };
      const note = fillUnexpandedSettings(env, project, host).endpoint;
      return { url: resolveAutoMemApiUrl(env).url, key: resolveAutoMemApiKey(env), note };
    };
    const keyNote = (host: Record<string, string>, project: Record<string, string>) => {
      const env: NodeJS.ProcessEnv = { ...project, ...host };
      fillUnexpandedSettings(env, project, host);
      return describeUnexpandedSettings(env).key;
    };
    const url = 'https://project.example';
    const host = { AUTOMEM_API_URL: '${AUTOMEM_API_URL}', AUTOMEM_API_KEY: 'fake-host-key' };

    it.each(['AUTOMEM_API_URL', 'AUTOMEM_ENDPOINT'])(
      'never sends the host key to a URL from its %s',
      (name) => {
        const keyless = start(host, { [name]: url });
        expect(keyless).toMatchObject({ url, key: undefined });
        expect(keyless.note).toContain('project .env');
        expect(keyless.note).toContain('is not sent there');
        expect(keyless.note).not.toContain('fake-host-key');

        for (const keyName of ['AUTOMEM_API_KEY', 'AUTOMEM_API_TOKEN']) {
          const paired = start(host, { [name]: url, [keyName]: 'fake-project-key' });
          expect(paired).toMatchObject({ url, key: 'fake-project-key' });
          const unfilled = { ...host, AUTOMEM_API_KEY: '${AUTOMEM_API_KEY:-}' };
          const filled = start(unfilled, { [name]: url, [keyName]: 'fake-project-key' });
          expect(filled).toMatchObject({ url, key: 'fake-project-key' });
          expect(filled.note).toContain('project .env');
          expect(filled.note).not.toContain('is not sent there');
        }
      }
    );

    it('covers a host that passes the older AUTOMEM_ENDPOINT name as a template', () => {
      expect(
        start(
          { AUTOMEM_ENDPOINT: '${AUTOMEM_ENDPOINT}', AUTOMEM_API_TOKEN: 'fake-host-key' },
          { AUTOMEM_ENDPOINT: url }
        )
      ).toMatchObject({ url, key: undefined });
    });

    describe.each([
      ['AUTOMEM_API_KEY', 'AUTOMEM_API_TOKEN'],
      ['AUTOMEM_API_TOKEN', 'AUTOMEM_API_KEY'],
    ])('when the host passes %s as a template', (template, other) => {
      const hostUrl = 'https://host.example';
      const unfilled = { AUTOMEM_API_URL: hostUrl, [template]: `\${${template}}` };

      it.each([template, other])('keeps a .env %s off a server the .env does not name', (name) => {
        const project = { AUTOMEM_API_URL: url, [name]: 'fake-project-key' };
        expect(start(unfilled, project)).toEqual({
          url: hostUrl,
          key: undefined,
          note: undefined,
        });
        const note = keyNote(unfilled, project);
        expect(note).toContain('literal placeholder text');
        expect(note).not.toMatch(/fake-project-key|project\.example|host\.example/);
      });

      it.each([template, other])(
        'uses a .env %s for its own server, or when it names none',
        (name) => {
          for (const server of [{ AUTOMEM_API_URL: `${hostUrl}/` }, {}]) {
            const project = { ...server, [name]: 'fake-project-key' };
            expect(start(unfilled, project).key).toBe('fake-project-key');
            expect(keyNote(unfilled, project)).toBeUndefined();
          }
        }
      );

      it('keeps a real key the host passed under the other name', () => {
        const host = { ...unfilled, [other]: 'fake-host-key' };
        for (const server of [url, hostUrl]) {
          for (const value of ['fake-project-key', 'fake-host-key']) {
            const project = {
              AUTOMEM_API_URL: server,
              AUTOMEM_API_KEY: value,
              AUTOMEM_API_TOKEN: value,
            };
            expect(start(host, project).key).toBe('fake-host-key');
          }
        }
        // Not on the .env server that stands in for a URL template, though.
        const lost = { ...host, AUTOMEM_API_URL: '${AUTOMEM_API_URL}' };
        const project = { AUTOMEM_API_URL: url, [template]: 'fake-project-key' };
        expect(start(lost, project)).toMatchObject({ url, key: 'fake-project-key' });
      });

      it('lets a blank the host passed under the other name hide the .env key', () => {
        const host = { ...unfilled, [other]: '' };
        expect(start(host, { [other]: 'fake-project-key' }).key).toBeUndefined();
      });
    });

    it('still gives the .env key to a host that passes no key variable at all', () => {
      const project = { AUTOMEM_API_URL: url, AUTOMEM_API_TOKEN: 'fake-project-key' };
      expect(start({ AUTOMEM_API_URL: 'https://host.example' }, project).key).toBe(
        'fake-project-key'
      );
    });

    it('changes nothing when the host passed a real URL or none', () => {
      const real = { AUTOMEM_API_URL: 'https://host.example', AUTOMEM_API_KEY: 'fake-host-key' };
      expect(start(real, { AUTOMEM_API_URL: url, AUTOMEM_API_KEY: 'other' })).toEqual({
        url: 'https://host.example',
        key: 'fake-host-key',
        note: undefined,
      });
      expect(start({ AUTOMEM_API_KEY: 'fake-host-key' }, { AUTOMEM_API_URL: url })).toEqual({
        url,
        key: 'fake-host-key',
        note: undefined,
      });
    });
  });

  /** As index.ts does: dotenv sets the names the host left out, then the fill runs. */
  const start = (host: NodeJS.ProcessEnv, project: Record<string, string> = {}) => {
    const env: NodeJS.ProcessEnv = { ...project, ...host };
    const fillNotes = fillUnexpandedSettings(env, project, host);
    return {
      url: resolveAutoMemApiUrl(env).url,
      key: resolveAutoMemApiKey(env),
      notes: { ...describeUnexpandedSettings(env), ...fillNotes },
      env,
    };
  };

  describe('when the plugin form requires an API URL', () => {
    // A host that fills `${NAME:-}` passes a blank for an empty field, so the marker is what
    // tells an unfilled form from a blank that someone set on purpose.
    const form = (saved: Record<string, string> = {}): NodeJS.ProcessEnv => ({
      AUTOMEM_API_URL: '',
      AUTOMEM_API_KEY: '',
      AUTOMEM_REQUIRE_API_URL: '1',
      ...saved,
    });

    it.each([{}, { AUTOMEM_API_KEY: 'fake-form-key' }])(
      'refuses calls and withholds the key with no URL saved (%j)',
      (saved) => {
        const env = form(saved);
        const { endpoint, refuseCalls } = describeUnexpandedSettings(env);
        expect(refuseCalls).toBe(true);
        expect(endpoint).toMatch(
          /^The host passed no value for AUTOMEM_API_URL\. Memory calls are/
        );
        expect(endpoint).toContain('AutoMem (remote)');
        // The copy of a plugin that one host loads from another can have no form.
        expect(endpoint).toContain('or export AUTOMEM_API_URL and AUTOMEM_API_KEY together');
        expect(endpoint).not.toMatch(/placeholder|fake-form-key/);
        expect(resolveAutoMemApiKey(env)).toBeUndefined();
      }
    );

    it('changes nothing once the URL is saved, or without the marker', () => {
      const env = form({ AUTOMEM_API_URL: 'https://api.example', AUTOMEM_API_KEY: 'fake-key' });
      expect(describeUnexpandedSettings(env)).toEqual({});
      expect(resolveAutoMemApiKey(env)).toBe('fake-key');

      const plain = { AUTOMEM_API_URL: '', AUTOMEM_API_KEY: 'fake-key' };
      expect(describeUnexpandedSettings(plain)).toEqual({});
      expect(resolveAutoMemApiKey(plain)).toBe('fake-key');
    });

    it('never sends the form key to a URL that came from somewhere else', () => {
      const legacy = {
        ...form({ AUTOMEM_API_KEY: 'fake-form-key' }),
        AUTOMEM_ENDPOINT: 'https://legacy.example',
      };
      expect(resolveAutoMemApiKey(legacy)).toBeUndefined();
      expect(describeUnexpandedSettings(legacy).refuseCalls).toBeUndefined();
      expect(describeUnexpandedSettings(legacy).endpoint).toContain('is not sent there');

      const env = form({ AUTOMEM_API_KEY: 'fake-form-key' });
      const project = { AUTOMEM_API_URL: 'https://project.example' };
      const note = fillUnexpandedSettings(env, project, { ...env });
      expect(resolveAutoMemApiUrl(env).url).toBe('https://project.example');
      expect(resolveAutoMemApiKey(env)).toBeUndefined();
      expect(note.endpoint).toMatch(/^The host passed no value for AUTOMEM_API_URL, so/);
    });

    describe('and a project .env', () => {
      const url = 'https://project.example';
      const formUrl = 'https://form.example';

      it.each<[string, Record<string, string>]>([
        ['AUTOMEM_API_KEY', { AUTOMEM_API_KEY: 'fake-project-key' }],
        ['AUTOMEM_API_TOKEN', { AUTOMEM_API_TOKEN: 'fake-project-key' }],
        ['both names', { AUTOMEM_API_KEY: 'fake-project-key', AUTOMEM_API_TOKEN: 'other' }],
      ])('sends the .env key under %s with the .env URL when the form is blank', (_label, keys) => {
        for (const name of ['AUTOMEM_API_URL', 'AUTOMEM_ENDPOINT']) {
          for (const host of [form(), { AUTOMEM_REQUIRE_API_URL: '1' }]) {
            const { notes, ...used } = start(host, { [name]: url, ...keys });
            expect(used).toMatchObject({ url, key: 'fake-project-key' });
            expect(notes.endpoint).toContain('the project .env is in use');
            expect(notes.endpoint).not.toContain('is not sent there');
            expect(notes.refuseCalls).toBeUndefined();
          }
        }
      });

      it('keeps the .env key off a server the .env does not name', () => {
        for (const name of ['AUTOMEM_API_KEY', 'AUTOMEM_API_TOKEN']) {
          const legacy = { ...form(), AUTOMEM_ENDPOINT: 'https://legacy.example' };
          for (const project of [{}, { AUTOMEM_ENDPOINT: url }]) {
            expect(start(legacy, { ...project, [name]: 'fake-project-key' })).toMatchObject({
              url: 'https://legacy.example',
              key: undefined,
            });
          }
          const nowhere = start(form(), { [name]: 'fake-project-key' });
          expect(nowhere.notes.refuseCalls).toBe(true);
          expect(nowhere.key).toBeUndefined();
        }
      });

      it('sends no key and gives no note when the form has a URL and a blank key', () => {
        const host = form({ AUTOMEM_API_URL: formUrl });
        for (const server of [{}, { AUTOMEM_API_URL: url }, { AUTOMEM_API_URL: formUrl }]) {
          for (const name of ['AUTOMEM_API_KEY', 'AUTOMEM_API_TOKEN']) {
            expect(start(host, { ...server, [name]: 'fake-project-key' })).toMatchObject({
              url: formUrl,
              key: undefined,
              notes: {},
            });
          }
        }
      });

      it('replaces a form key that has no form URL with the key of the .env', () => {
        const project = { AUTOMEM_API_URL: url, AUTOMEM_API_TOKEN: 'fake-project-key' };
        const saved = form({ AUTOMEM_API_KEY: 'fake-form-key' });
        const { AUTOMEM_API_URL: _blank, ...unset } = saved;
        for (const host of [saved, unset]) {
          const paired = start(host, project);
          expect(paired).toMatchObject({ url, key: 'fake-project-key' });
          expect(paired.notes.endpoint).toContain('is not sent there');
          expect(start(host, { AUTOMEM_API_URL: url })).toMatchObject({ url, key: undefined });
        }
      });

      it('leaves blanks from a host without the marker alone', () => {
        const blanks = { AUTOMEM_API_URL: '', AUTOMEM_API_KEY: '' };
        const project = { AUTOMEM_API_URL: url, AUTOMEM_API_KEY: 'fake-project-key' };
        expect(start(blanks, project)).toMatchObject({
          url: 'http://127.0.0.1:8001',
          key: undefined,
          notes: {},
        });
        const keyless = { AUTOMEM_API_URL: formUrl, AUTOMEM_API_KEY: '' };
        expect(start(keyless, { AUTOMEM_API_TOKEN: 'fake-project-key' }).key).toBe(
          'fake-project-key'
        );
      });
    });
  });

  describe('when the host also passes what its form alone says', () => {
    const URL_A = 'https://a.example';
    const URL_B = 'https://b.example';
    const KEY_A = 'fake-key-for-a';
    /** Exports first and the form second, as the host fills them. */
    const startWith = (
      saved: { url?: string; key?: string },
      exported: { url?: string; key?: string } = {},
      extra: Record<string, string> = {},
      project: Record<string, string> = {}
    ) => {
      const host: NodeJS.ProcessEnv = {
        AUTOMEM_API_URL: exported.url ?? saved.url ?? '',
        AUTOMEM_API_KEY: exported.key ?? saved.key ?? '',
        AUTOMEM_REQUIRE_API_URL: '1',
        AUTOMEM_FORM_API_URL: saved.url ?? '',
        AUTOMEM_FORM_API_KEY: saved.key ?? '',
        ...extra,
      };
      return start(host, project);
    };
    const pair = { url: URL_A, key: KEY_A };

    it('sends a saved key to the saved URL, in any spelling of it', () => {
      for (const exported of [{}, { url: URL_A }, { url: `${URL_A}/` }]) {
        const used = startWith(pair, exported);
        expect(used.key).toBe(KEY_A);
        expect(used.notes).toEqual({});
      }
    });

    it('does not send a saved key to an exported URL, and says why', () => {
      // The second form has a key and no URL, so no URL in use can be the one saved with it.
      for (const saved of [pair, { key: KEY_A }]) {
        const { url, key, notes } = startWith(saved, { url: URL_B });
        expect([url, key]).toEqual([URL_B, undefined]);
        expect(notes).toEqual({
          key: expect.stringMatching(
            /^The key saved in the plugin form was not sent, .*export AUTOMEM_API_KEY together with AUTOMEM_API_URL .*remove the exported/
          ),
        });
        expect(notes.key).not.toMatch(/example|fake/);
        // It must hold for a form without a URL as well, and its first remedy must work there.
        expect(notes.key).toContain('goes only to the API URL saved in the form');
        expect(notes.key).toContain('Save the API URL and the key you want together in the form');
        expect(startWith({ url: URL_B, key: KEY_A }, { url: URL_B }).key).toBe(KEY_A);
      }
    });

    it('recognizes a saved key with spaces around it, and under the old name', () => {
      for (const [saved, extra] of [
        [{ url: URL_A, key: ` ${KEY_A} ` }, {}],
        [pair, { AUTOMEM_API_TOKEN: KEY_A }],
      ] as const) {
        const { key, notes } = startWith(saved, { url: URL_B }, extra);
        expect(key).toBeUndefined();
        expect(notes.key).toContain('was not sent');
      }
    });

    it('says that an empty export hides the saved URL when nothing else names a server', () => {
      const hidden = startWith(pair, { url: '' });
      expect(hidden.notes.refuseCalls).toBe(true);
      expect(hidden.notes.endpoint).toMatch(
        /^An empty AUTOMEM_API_URL is exported and hides .*Memory calls are refused, .*Remove the empty/
      );
      expect(hidden.notes.endpoint).not.toMatch(/a\.example|fake/);
      for (const saved of [{}, { key: KEY_A }]) {
        expect(startWith(saved).notes.endpoint).toMatch(/^The host passed no value/);
      }
    });

    it('lets an exported key win, with or without an exported URL', () => {
      const exported = { url: URL_B, key: 'fake-key-for-b' };
      expect(startWith(pair, exported)).toMatchObject({ ...exported, notes: {} });
      // An accepted limit: an exported key alone goes to the saved URL.
      expect(startWith(pair, { key: 'fake-key-for-b' })).toMatchObject({
        url: URL_A,
        key: 'fake-key-for-b',
        notes: {},
      });
    });

    it('cannot tell an exported key from a saved one with the same value', () => {
      const { key, notes } = startWith(pair, { url: URL_B, key: KEY_A });
      expect(key).toBeUndefined();
      expect(notes.key).toContain('an exported key that equals the saved one counts as');
    });

    it.each(['AUTOMEM_API_KEY', 'AUTOMEM_API_TOKEN'])(
      'treats the withheld key as a blank one beside a project .env %s',
      (name) => {
        const project = { AUTOMEM_API_URL: URL_B, [name]: 'fake-project-key' };
        // The host still named a server, so the .env key is no stand-in for a blank one.
        expect(startWith(pair, { url: URL_B }, {}, project).key).toBeUndefined();
        // An exported empty URL leaves the server to the .env, which brings its own key.
        const cleared = startWith(pair, { url: '' }, {}, project);
        expect(cleared).toMatchObject({ url: URL_B, key: 'fake-project-key' });
        expect(cleared.notes.endpoint).toContain('the project .env is in use');
        expect(cleared.notes.endpoint).not.toContain('is not sent there');
        expect(cleared.notes.key).toContain('was not sent');
        // The .env may name the saved server, or hold the same key for its own.
        expect(startWith(pair, { url: '' }, {}, { AUTOMEM_API_URL: URL_A }).key).toBe(undefined);
        const same = startWith(pair, { url: '' }, {}, { ...project, [name]: KEY_A });
        expect(same.key).toBe(KEY_A);
        expect(same.notes.key).toBeUndefined();
      }
    );

    it('keeps a saved key from AUTOMEM_ENDPOINT and from the localhost default', () => {
      const legacy = startWith(pair, { url: '' }, { AUTOMEM_ENDPOINT: URL_B });
      expect(legacy).toMatchObject({ url: URL_B, key: undefined });
      expect(legacy.notes.key).toContain('was not sent');
      const nowhere = startWith(pair, { url: '' });
      expect(nowhere.notes.refuseCalls).toBe(true);
      expect(nowhere.key).toBeUndefined();
    });

    it('lets a key exported under the old name stand in for a withheld one', () => {
      const extra = { AUTOMEM_API_TOKEN: 'fake-exported-token' };
      expect(startWith(pair, { url: URL_B }, extra).key).toBe('fake-exported-token');
    });

    it('ignores the form values of a project .env and removes them from the environment', () => {
      const project = { AUTOMEM_FORM_API_KEY: KEY_A, AUTOMEM_FORM_API_URL: URL_A };
      const host = { AUTOMEM_API_URL: URL_B, AUTOMEM_API_KEY: KEY_A };
      const env: NodeJS.ProcessEnv = { ...project, ...host };
      expect(fillUnexpandedSettings(env, project, host)).toEqual({});
      expect(env).toEqual(host);
      for (const exported of [{}, { url: URL_B }, { url: '' }]) {
        const names = Object.keys(startWith(pair, exported).env);
        expect(names.filter((name) => name.includes('FORM'))).toEqual([]);
      }
    });
  });

  describe('notes on a replaced URL say only what is true', () => {
    const marked = { AUTOMEM_API_URL: '', AUTOMEM_API_KEY: '', AUTOMEM_REQUIRE_API_URL: '1' };
    const pluginUrl = { CLAUDE_PLUGIN_OPTION_API_URL: 'https://plugin.example' };

    it('does not call the plugin settings empty when their URL is in use', () => {
      const { endpoint } = describeUnexpandedSettings({ ...marked, ...pluginUrl });
      expect(endpoint).toMatch(
        /^The host passed no value for AUTOMEM_API_URL, so the URL in the plugin settings is in use\. Set/
      );
    });

    it('does not say that the host passed a key that a project .env supplied', () => {
      // dotenv skips the blank AUTOMEM_API_KEY and copies the .env token.
      const env = {
        ...marked,
        AUTOMEM_API_TOKEN: 'fake-project-key',
        AUTOMEM_ENDPOINT: 'https://legacy.example',
      };
      expect(resolveAutoMemApiKey(env)).toBeUndefined();
      expect(describeUnexpandedSettings(env).endpoint).toContain(
        'AUTOMEM_ENDPOINT is in use. A key in AUTOMEM_API_KEY or AUTOMEM_API_TOKEN is not sent there.'
      );
      const { endpoint } = fillUnexpandedSettings(
        { AUTOMEM_API_URL: '${X}', AUTOMEM_API_KEY: '', AUTOMEM_API_TOKEN: 'fake-second' },
        {
          AUTOMEM_API_URL: 'https://project.example',
          AUTOMEM_API_KEY: 'fake-first',
          AUTOMEM_API_TOKEN: 'fake-second',
        },
        { AUTOMEM_API_URL: '${X}', AUTOMEM_API_KEY: '' }
      );
      expect(endpoint).toContain('the project .env is in use');
      expect(endpoint).not.toContain('not sent');
    });

    it('does not say that a key is kept back when the plugin settings send the same one', () => {
      const env = {
        ...marked,
        ...pluginUrl,
        AUTOMEM_API_KEY: 'fake-key',
        CLAUDE_PLUGIN_OPTION_API_KEY: 'fake-key',
      };
      expect(resolveAutoMemApiKey(env)).toBe('fake-key');
      expect(describeUnexpandedSettings(env).endpoint).not.toContain('not sent');
      expect(
        describeUnexpandedSettings({ ...env, AUTOMEM_API_KEY: 'fake-other' }).endpoint
      ).toContain('is not sent there');

      const project = { AUTOMEM_API_URL: 'https://project.example' };
      const host = { AUTOMEM_API_URL: '${X}', AUTOMEM_API_KEY: 'fake-key' };
      const same = start({ ...host, CLAUDE_PLUGIN_OPTION_API_KEY: 'fake-key' }, project);
      expect(same.key).toBe('fake-key');
      expect(same.notes.endpoint).toContain('the project .env is in use');
      expect(same.notes.endpoint).not.toContain('not sent');
      expect(start(host, project).notes.endpoint).toContain('is not sent there');
    });
  });

  it('explains a missing key only when a template caused it', () => {
    const url = { AUTOMEM_API_URL: 'https://memory.example' };
    const note = describeUnexpandedSettings({ ...url, AUTOMEM_API_KEY: '${AUTOMEM_API_KEY}' });
    expect(note.endpoint).toBeUndefined();
    expect(note.key).toContain('literal placeholder text');
    expect(
      describeUnexpandedSettings({
        ...url,
        AUTOMEM_API_KEY: '${AUTOMEM_API_KEY}',
        AUTOMEM_API_TOKEN: 'fake',
      })
    ).toEqual({});
  });

  it('names a key that arrived as a template while no URL was set at all', () => {
    for (const env of [
      { AUTOMEM_API_KEY: '${AUTOMEM_API_KEY}' },
      { AUTOMEM_API_TOKEN: '${AUTOMEM_API_TOKEN:-}' },
      { CLAUDE_PLUGIN_OPTION_API_URL: '', CLAUDE_PLUGIN_OPTION_API_KEY: '${user_config.api_key}' },
    ]) {
      const notes = describeUnexpandedSettings(env);
      expect(notes.key).toContain('literal placeholder text');
      expect(notes.endpoint).toBeUndefined();
      expect(notes.refuseCalls).toBeUndefined();
    }
    expect(describeUnexpandedSettings({ AUTOMEM_API_KEY: 'fake' })).toEqual({});

    // A dropped URL template is the bigger problem, so only its note is given.
    const lost = { AUTOMEM_API_KEY: '${AUTOMEM_API_KEY}' };
    expect(describeUnexpandedSettings({ ...lost, AUTOMEM_API_URL: '${X}' })).toEqual({
      endpoint: expect.stringContaining('Memory calls are refused'),
      refuseCalls: true,
    });
    expect(describeUnexpandedSettings({ ...lost, CLAUDE_PLUGIN_OPTION_API_URL: '${X}' })).toEqual({
      endpoint: expect.stringContaining('is in use'),
    });
  });
});

describe('readAutoMemApiKeyFromEnv', () => {
  it('prefers AUTOMEM_API_KEY, then AUTOMEM_API_TOKEN', () => {
    expect(readAutoMemApiKeyFromEnv({ AUTOMEM_API_KEY: 'key', AUTOMEM_API_TOKEN: 'token' })).toBe(
      'key'
    );
    expect(readAutoMemApiKeyFromEnv({ AUTOMEM_API_TOKEN: 'token' })).toBe('token');
  });

  it('falls back to the plugin userConfig answer in either casing', () => {
    expect(readAutoMemApiKeyFromEnv({ CLAUDE_PLUGIN_OPTION_API_KEY: 'plugin-key' })).toBe(
      'plugin-key'
    );
    expect(readAutoMemApiKeyFromEnv({ CLAUDE_PLUGIN_OPTION_api_key: 'plugin-key' })).toBe(
      'plugin-key'
    );
  });

  it('explicit env keys beat the plugin answer; blanks fall through', () => {
    expect(
      readAutoMemApiKeyFromEnv({
        AUTOMEM_API_KEY: 'key',
        CLAUDE_PLUGIN_OPTION_API_KEY: 'plugin-key',
      })
    ).toBe('key');
    expect(
      readAutoMemApiKeyFromEnv({
        AUTOMEM_API_KEY: '  ',
        CLAUDE_PLUGIN_OPTION_API_KEY: 'plugin-key',
      })
    ).toBe('plugin-key');
    expect(readAutoMemApiKeyFromEnv({})).toBeUndefined();
  });
});

const P = (url?: string, key?: string) => ({
  CLAUDE_PLUGIN_OPTION_API_URL: url,
  CLAUDE_PLUGIN_OPTION_API_KEY: key,
});

describe('plugin option placeholders', () => {
  it('treats an unexpanded placeholder as blank', () => {
    expect(
      resolveAutoMemApiUrl({
        ...P('${user_config.api_url}'),
        AUTOMEM_ENDPOINT: 'https://legacy.example',
      })
    ).toEqual({ url: 'https://legacy.example', source: 'AUTOMEM_ENDPOINT' });
    expect(resolveAutoMemApiUrl(P(' ${user_config.api_url} '))).toEqual({
      url: DEFAULT_AUTOMEM_API_URL,
      source: 'default',
    });
    expect(readAutoMemApiKeyFromEnv(P(undefined, '${user_config.api_key}'))).toBeUndefined();
  });

  it('keeps a real value that merely contains ${', () => {
    expect(readAutoMemApiKeyFromEnv(P(undefined, 'ab${cd}ef'))).toBe('ab${cd}ef');
  });

  it('a blank or placeholder upper-case name does not hide the lower-case one', () => {
    expect(
      resolveAutoMemApiUrl({ CLAUDE_PLUGIN_OPTION_API_URL: '', CLAUDE_PLUGIN_OPTION_api_url: 'x' })
    ).toEqual({ url: 'x', source: 'CLAUDE_PLUGIN_OPTION_API_URL' });
    expect(
      readAutoMemApiKeyFromEnv({
        CLAUDE_PLUGIN_OPTION_API_KEY: '${user_config.api_key}',
        CLAUDE_PLUGIN_OPTION_api_key: 'real-key',
      })
    ).toBe('real-key');
    expect(
      readAutoMemApiKeyFromEnv({
        CLAUDE_PLUGIN_OPTION_API_KEY: 'upper-key',
        CLAUDE_PLUGIN_OPTION_api_key: 'lower-key',
      })
    ).toBe('upper-key');
  });

  it('a placeholder plugin URL counts as blank, so the plugin key is used', () => {
    expect(
      resolveAutoMemApiKey({
        ...P('${user_config.api_url}', 'plugin-key'),
        AUTOMEM_API_URL: 'https://hosted.example',
      })
    ).toBe('plugin-key');
  });
});

describe('resolveAutoMemApiKey', () => {
  it('uses the plugin key with the plugin URL', () => {
    expect(resolveAutoMemApiKey(P('http://127.0.0.1:8100', 'plugin-key'))).toBe('plugin-key');
  });

  it('uses the plugin key when the plugin has no URL, whatever URL is in use', () => {
    expect(
      resolveAutoMemApiKey({ ...P('', 'plugin-key'), AUTOMEM_API_URL: 'https://hosted.example' })
    ).toBe('plugin-key');
    expect(resolveAutoMemApiKey(P(undefined, 'plugin-key'))).toBe('plugin-key');
  });

  it('withholds the plugin key from a different endpoint', () => {
    expect(
      resolveAutoMemApiKey({
        ...P('http://127.0.0.1:8001', 'local-key'),
        AUTOMEM_API_URL: 'https://hosted.example',
      })
    ).toBeUndefined();
  });

  it('keeps the plugin key when the environment URL names the same endpoint', () => {
    expect(
      resolveAutoMemApiKey({
        ...P('http://127.0.0.1:8001', 'local-key'),
        AUTOMEM_API_URL: 'http://127.0.0.1:8001/',
      })
    ).toBe('local-key');
  });

  it('an environment key always wins', () => {
    expect(
      resolveAutoMemApiKey({
        ...P('http://127.0.0.1:8001', 'local-key'),
        AUTOMEM_API_URL: 'https://hosted.example',
        AUTOMEM_API_KEY: 'env-key',
      })
    ).toBe('env-key');
    expect(
      resolveAutoMemApiKey({
        ...P('http://127.0.0.1:8001', 'local-key'),
        AUTOMEM_API_TOKEN: 'env-token',
      })
    ).toBe('env-token');
  });

  it('accepts the lower-case option names the server already accepts', () => {
    expect(
      resolveAutoMemApiKey({
        CLAUDE_PLUGIN_OPTION_api_url: 'http://127.0.0.1:8100',
        CLAUDE_PLUGIN_OPTION_api_key: 'k',
      })
    ).toBe('k');
  });

  it('pairs the plugin key with an explicitly passed URL', () => {
    expect(
      resolveAutoMemApiKey(P('http://127.0.0.1:8100', 'plugin-key'), {
        url: 'https://elsewhere.example',
        source: 'AUTOMEM_API_URL',
      })
    ).toBeUndefined();
    expect(
      resolveAutoMemApiKey(P('http://127.0.0.1:8100', 'plugin-key'), {
        url: 'http://127.0.0.1:8100/',
        source: 'CLAUDE_PLUGIN_OPTION_API_URL',
      })
    ).toBe('plugin-key');
  });
});

describe('isLegacyEndpointShadowedByPlugin', () => {
  it('is true when a different AUTOMEM_ENDPOINT is outranked by the saved plugin URL', () => {
    expect(
      isLegacyEndpointShadowedByPlugin({
        ...P('http://127.0.0.1:8001'),
        AUTOMEM_ENDPOINT: 'https://legacy.example',
      })
    ).toBe(true);
  });

  it('is false for the same endpoint, also with a trailing slash', () => {
    expect(
      isLegacyEndpointShadowedByPlugin({
        ...P('http://127.0.0.1:8001'),
        AUTOMEM_ENDPOINT: 'http://127.0.0.1:8001',
      })
    ).toBe(false);
    expect(
      isLegacyEndpointShadowedByPlugin({
        ...P('http://127.0.0.1:8001'),
        AUTOMEM_ENDPOINT: 'http://127.0.0.1:8001/',
      })
    ).toBe(false);
  });

  it('is false without AUTOMEM_ENDPOINT, with AUTOMEM_API_URL set, or without a plugin URL', () => {
    expect(isLegacyEndpointShadowedByPlugin(P('http://127.0.0.1:8001'))).toBe(false);
    expect(
      isLegacyEndpointShadowedByPlugin({ ...P('http://127.0.0.1:8001'), AUTOMEM_ENDPOINT: '  ' })
    ).toBe(false);
    expect(
      isLegacyEndpointShadowedByPlugin({
        ...P('http://127.0.0.1:8001'),
        AUTOMEM_API_URL: 'https://primary.example',
        AUTOMEM_ENDPOINT: 'https://legacy.example',
      })
    ).toBe(false);
    expect(
      isLegacyEndpointShadowedByPlugin({ ...P(), AUTOMEM_ENDPOINT: 'https://legacy.example' })
    ).toBe(false);
  });
});

describe('isPluginApiKeyWithheld', () => {
  it('is true only when a plugin key is withheld from a different endpoint', () => {
    expect(
      isPluginApiKeyWithheld({
        ...P('http://127.0.0.1:8001', 'local-key'),
        AUTOMEM_API_URL: 'https://hosted.example',
      })
    ).toBe(true);
  });

  it('is false when an environment key is set', () => {
    expect(
      isPluginApiKeyWithheld({
        ...P('http://127.0.0.1:8001', 'local-key'),
        AUTOMEM_API_URL: 'https://hosted.example',
        AUTOMEM_API_KEY: 'env-key',
      })
    ).toBe(false);
  });

  it('is false when the URLs match, the plugin has no URL, or there is no plugin key', () => {
    expect(
      isPluginApiKeyWithheld({
        ...P('http://127.0.0.1:8001', 'local-key'),
        AUTOMEM_API_URL: 'http://127.0.0.1:8001/',
      })
    ).toBe(false);
    expect(
      isPluginApiKeyWithheld({ ...P(undefined, 'k'), AUTOMEM_API_URL: 'https://hosted.example' })
    ).toBe(false);
    expect(
      isPluginApiKeyWithheld({
        ...P('http://127.0.0.1:8001'),
        AUTOMEM_API_URL: 'https://hosted.example',
      })
    ).toBe(false);
    expect(isPluginApiKeyWithheld({})).toBe(false);
  });
});

// Pins the comparison host-toolkit's sameEndpoint has always used: trim, strip
// trailing slashes, compare strings. No URL parsing, no case folding.
describe('sameAutoMemEndpoint', () => {
  it('compares trimmed spellings without trailing slashes', () => {
    expect(sameAutoMemEndpoint('http://127.0.0.1:8001', 'http://127.0.0.1:8001/')).toBe(true);
    expect(sameAutoMemEndpoint(' https://x.example// ', 'https://x.example')).toBe(true);
    expect(sameAutoMemEndpoint('http://127.0.0.1:8001', 'http://127.0.0.1:8100')).toBe(false);
    expect(sameAutoMemEndpoint('https://X.example', 'https://x.example')).toBe(false);
  });

  it('does not parse: unparseable strings compare as plain text', () => {
    expect(sameAutoMemEndpoint('not a url', 'also not a url')).toBe(false);
    expect(sameAutoMemEndpoint('not a url', 'not a url/')).toBe(true);
  });

  it('an empty side is never the same endpoint', () => {
    expect(sameAutoMemEndpoint('', '')).toBe(false);
    expect(sameAutoMemEndpoint('', 'http://127.0.0.1:8001')).toBe(false);
  });
});

// The remote MCP sidecar (automem/mcp-sse-server) answers /health with a 200
// and a `status`, so a sidecar URL pasted into AUTOMEM_API_URL looks healthy
// until the first recall 404s. Its payload carries `transports` and
// `endpoints`, which the REST API's /health never returns.
describe('isMcpSidecarHealth', () => {
  it('recognizes the sidecar /health payload', () => {
    expect(
      isMcpSidecarHealth({
        status: 'healthy',
        transports: ['streamable-http', 'sse'],
        endpoints: { streamableHttp: '/mcp', sse: '/mcp/sse' },
        upstream: 'https://automem.example',
      })
    ).toBe(true);
    expect(isMcpSidecarHealth({ status: 'healthy', endpoints: {} })).toBe(true);
    expect(isMcpSidecarHealth({ status: 'healthy', transports: [] })).toBe(true);
  });

  it('does not flag the REST API /health payload', () => {
    expect(
      isMcpSidecarHealth({
        status: 'healthy',
        falkordb: 'connected',
        qdrant: 'connected',
        memory_count: 12,
      })
    ).toBe(false);
    // A future REST /health that advertises the MCP URL must not trip this.
    expect(
      isMcpSidecarHealth({
        status: 'healthy',
        falkordb: 'connected',
        qdrant: 'connected',
        endpoints: { mcp: 'https://mcp.example/mcp' },
      })
    ).toBe(false);
    expect(isMcpSidecarHealth(null)).toBe(false);
    expect(isMcpSidecarHealth('healthy')).toBe(false);
    expect(isMcpSidecarHealth(undefined)).toBe(false);
  });
});

describe('hasMcpSidecarPath', () => {
  it('matches the sidecar transport paths, ignoring query and trailing slash', () => {
    expect(hasMcpSidecarPath('https://mcp.example/mcp')).toBe(true);
    expect(hasMcpSidecarPath('https://mcp.example/mcp/')).toBe(true);
    expect(hasMcpSidecarPath('https://mcp.example/mcp/sse')).toBe(true);
    expect(hasMcpSidecarPath('https://mcp.example/mcp?api_key=abc')).toBe(true);
    expect(hasMcpSidecarPath('https://mcp.example/MCP')).toBe(true);
  });

  // Requests drop every trailing slash and the whitespace around the URL, so
  // these all reach the bridge's /mcp.
  it.each([
    'https://mcp.example/mcp//',
    'https://mcp.example/mcp///',
    'https://mcp.example/mcp/sse//',
    'https://mcp.example/pre//mcp//',
    'https://mcp.example/mcp//?api_key=abc',
    'https://mcp.example/mcp/./',
    ' https://mcp.example/mcp ',
    // The spaces that a copy from a web page can carry.
    'https://mcp.example/mcp\u00a0',
    '\ufeffhttps://mcp.example/mcp/',
  ])('sees the same path as a request for %j', (url) => {
    expect(hasMcpSidecarPath(url)).toBe(true);
  });

  it('leaves REST API base URLs alone', () => {
    expect(hasMcpSidecarPath('https://automem.example')).toBe(false);
    expect(hasMcpSidecarPath('http://127.0.0.1:8001/')).toBe(false);
    expect(hasMcpSidecarPath('https://mcp-automem.example')).toBe(false);
    expect(hasMcpSidecarPath('https://example.com/mcpx')).toBe(false);
    expect(hasMcpSidecarPath('not a url')).toBe(false);
  });
});
