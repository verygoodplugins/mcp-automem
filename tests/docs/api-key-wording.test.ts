import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Stale API-key wording guard.
 *
 * AutoMem 0.17.0 and later refuses every request until AUTOMEM_API_TOKEN is set
 * on the server, and Docker Compose falls back to `test-token`, so local installs
 * need a key too. These phrases told readers otherwise. The one real exception,
 * a tokenless "0.16.3 or older" server, matches none of them.
 */
const STALE_PHRASES: RegExp[] = [
  /skip (it )?for local/,
  /no authentication required/,
  /(does not|doesn't) require auth/,
  /if (not )?using authentication/,
  /if-required/,
  /if your [^.]{0,40}\brequires? (auth|one\b|it\b)/,
  /unauthenticated local/,
  /api key \(optional/,
  /\(optional\) api key/,
  /optional: (add )?(an )?api key/,
  /optional bearer token/,
];

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

const templates = readdirSync(`${ROOT}templates`, { recursive: true, encoding: 'utf8' })
  .filter((file) => /\.(md|json|toml|template|sh|ps1|py|yaml)$/.test(file))
  .map((file) => `templates/${file.replaceAll('\\', '/')}`);

const FILES = [
  'README.md',
  'INSTALLATION.md',
  'env.example',
  'install.sh',
  'openclaw.plugin.json',
  'plugins/automem/README.md',
  'plugins/automem/.claude-plugin/plugin.json',
  'plugins/automem/.cursor-plugin/plugin.json',
  'plugins/automem-remote/README.md',
  'plugins/automem-remote/.claude-plugin/plugin.json',
  'plugins/automem-remote/.cursor-plugin/plugin.json',
  ...templates,
];

/** Joins hard-wrapped prose and `#` comments so a phrase split across lines still matches. */
const flatten = (text: string): string => text.replace(/\n\s*[#>]+ ?/g, ' ').replace(/\s+/g, ' ');

const stalePhrases = (text: string): string[] =>
  STALE_PHRASES.flatMap((phrase) => flatten(text).toLowerCase().match(phrase)?.[0] ?? []);

describe('API key wording', () => {
  it('covers the template config files', () => {
    expect(FILES).toContain('templates/codex/config.toml');
    expect(FILES).toContain('templates/openclaw/OPENCLAW_SETUP.md');
  });

  it.each(FILES)('%s does not call the API key optional', (file) => {
    expect(stalePhrases(readFileSync(`${ROOT}${file}`, 'utf8'))).toEqual([]);
  });

  it('catches wrapped phrases and allows the 0.16.3 exception', () => {
    expect(stalePhrases('Service runs with no\nauthentication required.')).toHaveLength(1);
    expect(stalePhrases('# Remove this if not\n# using authentication')).toHaveLength(1);
    expect(
      stalePhrases('Leave blank only if an AutoMem v0.16.3 or older server has no token.')
    ).toEqual([]);
    expect(stalePhrases('Set a key only if your deployment requires auth.')).toHaveLength(1);
    expect(stalePhrases('`/health` is unauthenticated.')).toEqual([]);
    expect(stalePhrases('AutoMem 0.17.0 requires authentication on every request.')).toEqual([]);
  });
});
