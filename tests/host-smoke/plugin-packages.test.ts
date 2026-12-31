import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renderPackageFiles, syncPackageFiles } from '../../src/plugin-packages/files.js';

/**
 * Disk parity for the generated host packages. The renderers cannot validate themselves,
 * so the literal expectations live in plugin-manifests.test.ts and
 * src/plugin-packages/manifests.test.ts; this file only checks that what is committed is
 * what the generator prints, and that the release tooling knows about it.
 */
const ROOT = path.resolve(__dirname, '../..');

function readJson(relativePath: string) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relativePath), 'utf8'));
}

/** Every file below a folder, relative to the repository root. */
function listFiles(dir: string): string[] {
  return fs
    .readdirSync(path.join(ROOT, dir), { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory() ? listFiles(`${dir}/${entry.name}`) : [`${dir}/${entry.name}`]
    );
}

const files = renderPackageFiles(ROOT);
const manifests = files.filter((f) => f.kind === 'manifest');
const release = readJson('release-please-config.json').packages['.']['extra-files'];

describe('generated plugin packages', () => {
  it.each(files.map((f) => [f.path, f] as const))('%s matches the generator', (file, expected) => {
    expect(
      fs.readFileSync(path.join(ROOT, file)).equals(expected.content),
      `${file}: run npm run build`
    ).toBe(true);
    if (process.platform !== 'win32') {
      expect(fs.statSync(path.join(ROOT, file)).mode & 0o111).toBe(expected.mode & 0o111);
    }
  });

  it.each(files.map((f) => f.path))('%s is not hidden by a git ignore rule', (file) => {
    const listed = spawnSync(
      'git',
      ['ls-files', '--cached', '--others', '--exclude-standard', '--', file],
      { cwd: ROOT, encoding: 'utf8' }
    ).stdout.trim();
    expect(listed).toBe(file);
  });

  it('wires every version field and generated JSON file into the release tooling', () => {
    const stringify = readJson('.prettierrc').overrides[0].files;
    for (const entry of release) {
      if (entry.type === 'json') {
        expect(stringify, entry.path).toContain(entry.path);
      }
    }
    for (const file of manifests) {
      const json = JSON.parse(file.content.toString());
      expect(stringify, file.path).toContain(file.path);
      if (json.version) {
        expect(release).toContainEqual({ type: 'json', path: file.path, jsonpath: '$.version' });
      }
      (json.plugins ?? []).forEach((entry: { version?: string }, i: number) => {
        if (entry.version) {
          expect(release).toContainEqual({
            type: 'json',
            path: file.path,
            jsonpath: `$.plugins[${i}].version`,
          });
        }
      });
    }
  });
});

describe('automem-remote plugin', () => {
  it('holds exactly the generated files and its README', () => {
    const generated = files
      .map((f) => f.path)
      .filter((file) => file.startsWith('plugins/automem-remote/'));
    expect(generated).toContain('plugins/automem-remote/skills/memory-management/SKILL.md');
    expect(listFiles('plugins/automem-remote').sort()).toEqual(
      [...generated, 'plugins/automem-remote/README.md'].sort()
    );
    // Many machines ignore .mcp.json globally; the plugin would then install with no server.
    expect(fs.existsSync(path.join(ROOT, 'plugins/automem-remote/.mcp.json'))).toBe(false);
  });

  // Grok Build loads this plugin when it is enabled in Claude Code. Without a Grok manifest it
  // reads the Claude one, whose server URL is form text that Grok cannot fill in.
  it('has a Grok manifest that names an empty server list and no hooks', () => {
    const grok = readJson('plugins/automem-remote/.grok-plugin/plugin.json');
    expect(grok).toMatchObject({ name: 'automem-remote', hooks: [] });
    // The manifest names this file by path, so it has to be in the same folder.
    expect(readJson(path.posix.join('plugins/automem-remote', grok.mcpServers))).toEqual({
      mcpServers: {},
    });
  });

  it('tracks stores from either plugin', () => {
    const [{ matcher }] = readJson('plugins/automem-remote/hooks/hooks.json').hooks.PostToolUse;
    for (const name of ['automem', 'automem-remote']) {
      expect(`mcp__plugin_${name}_memory__store_memory`).toMatch(new RegExp(`^${matcher}$`));
    }
  });
});

describe.skipIf(process.platform === 'win32')('with both Claude plugins enabled', () => {
  const PROMPT = '<automem_session_context>';
  const script = (plugin: string) => path.join(ROOT, 'plugins', plugin, 'scripts/session-start.sh');
  const input = (id: string) => JSON.stringify({ session_id: id, source: 'startup' });
  let env: NodeJS.ProcessEnv;
  let isolatedTmp: string;

  beforeEach(() => {
    isolatedTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-both-plugins-'));
    env = { PATH: process.env.PATH, TMPDIR: isolatedTmp };
  });

  afterEach(() => {
    fs.rmSync(isolatedTmp, { recursive: true, force: true });
  });

  it('prompts once when the hooks run one after the other', () => {
    const run = (plugin: string) =>
      spawnSync('bash', [script(plugin)], { input: input('both-enabled'), encoding: 'utf8', env })
        .stdout;
    expect(run('automem')).toContain(PROMPT);
    expect(run('automem-remote')).toBe('');
  });

  // Claude Code starts matching hooks in parallel, so the claim has to be atomic. Left alone
  // the hooks rarely collide, so bash pauses each one right before it writes the sentinel:
  // a hook that checks first and writes later then loses the race every time.
  it('prompts once when the hooks run at the same time', async () => {
    const pause = path.join(isolatedTmp, 'pause.sh');
    fs.writeFileSync(
      pause,
      `trap 'case "$BASH_COMMAND" in *"> \\"\\$SENTINEL\\""*) sleep 2 ;; esac' DEBUG\n`
    );
    env.BASH_ENV = pause;
    const run = (plugin: string, id: string) =>
      new Promise<string>((resolve, reject) => {
        const child = spawn('bash', [script(plugin)], { env, stdio: ['pipe', 'pipe', 'inherit'] });
        let stdout = '';
        child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
        child.on('error', reject).on('close', () => resolve(stdout));
        child.stdin.end(input(id));
      });
    for (let round = 0; round < 3; round += 1) {
      const id = `parallel-${round}`;
      const outputs = await Promise.all(['automem', 'automem-remote'].map((name) => run(name, id)));
      expect(
        outputs.filter((output) => output.includes(PROMPT)),
        id
      ).toHaveLength(1);
    }
  }, 60_000);

  it('still prompts when the temporary folder cannot be written', () => {
    env.TMPDIR = path.join(isolatedTmp, 'missing');
    const result = spawnSync('bash', [script('automem')], {
      input: input('no-tmp'),
      encoding: 'utf8',
      env,
    });
    expect(result.stdout).toContain(PROMPT);
    expect(result.stderr).toBe('');
  });
});

describe('syncPackageFiles', () => {
  let copy: string;

  beforeEach(() => {
    copy = fs.mkdtempSync(path.join(os.tmpdir(), 'automem-packages-'));
    for (const entry of ['package.json', 'manifest.json', 'assets', 'plugins']) {
      fs.cpSync(path.join(ROOT, entry), path.join(copy, entry), { recursive: true });
    }
    // The copy leaves the root catalogs out, so the first run also proves they can be
    // written from nothing.
    syncPackageFiles(copy);
  });

  afterEach(() => {
    fs.rmSync(copy, { recursive: true, force: true });
  });

  it('writes nothing on a second run', () => {
    expect(syncPackageFiles(copy)).toEqual({ written: [], removed: [] });
  });

  it('rewrites only the file that drifted', () => {
    const drifted = 'plugins/automem/.claude-plugin/plugin.json';
    fs.writeFileSync(path.join(copy, drifted), '{}\n');
    expect(syncPackageFiles(copy)).toEqual({ written: [drifted], removed: [] });
    expect(fs.readFileSync(path.join(copy, drifted))).toEqual(
      fs.readFileSync(path.join(ROOT, drifted))
    );
  });

  it('removes stale files from automem-remote and never touches its README', () => {
    const remote = 'plugins/automem-remote';
    const strays = [`${remote}/.mcp.json`, `${remote}/skills/old-skill/SKILL.md`];
    for (const stray of strays) {
      fs.mkdirSync(path.dirname(path.join(copy, stray)), { recursive: true });
      fs.writeFileSync(path.join(copy, stray), 'stale');
    }
    fs.writeFileSync(path.join(copy, `${remote}/README.md`), 'edited by hand');
    const { written, removed } = syncPackageFiles(copy);
    expect(written).toEqual([]);
    expect(removed.sort()).toEqual(strays);
    expect(fs.existsSync(path.join(copy, `${remote}/skills/old-skill`))).toBe(false);
    expect(fs.readFileSync(path.join(copy, `${remote}/README.md`), 'utf8')).toBe('edited by hand');
  });

  it('refuses to package a saved connection and skips dotfiles', () => {
    fs.writeFileSync(path.join(copy, 'plugins/automem/cursor/.DS_Store'), 'noise');
    expect(syncPackageFiles(copy)).toEqual({ written: [], removed: [] });
    // The installer's staged Cursor copy keeps the API key in a file with this name.
    fs.writeFileSync(path.join(copy, 'plugins/automem/cursor/connection.json'), '{}');
    expect(() => syncPackageFiles(copy)).toThrow(/connection\.json/);
  });

  it.skipIf(process.platform === 'win32')('refuses to package a symlink', () => {
    fs.symlinkSync('SKILL.md', path.join(copy, 'plugins/automem/skills/memory-management/link.md'));
    expect(() => syncPackageFiles(copy)).toThrow(/symlink/);
  });
});
