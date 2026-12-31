import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ASSOCIATION_GUIDANCE,
  AUTOMEM_BARE_TAG_GUIDANCE,
  AUTOMEM_BRIDGE_COMPAT_GUIDANCE,
  AUTOMEM_IMPORTANCE_GUIDANCE,
  AUTOMEM_READ_ONLY_GUIDANCE,
  AUTOMEM_RECALL_FAILURE_GUIDANCE,
  AUTOMEM_TOOL_NAME_GUIDANCE,
  renderClaudeCodeSessionStartPrompt,
} from './memory-policy/shared.js';

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

describe('shipped memory policy consistency', () => {
  const rules = [
    'AGENTS.md',
    'templates/codex/memory-rules.md',
    'templates/cursor/automem.mdc.template',
    'templates/cursor/user-rules.md',
    'templates/CLAUDE_DESKTOP_INSTRUCTIONS.md',
    'templates/CLAUDE_MD_MEMORY_RULES.md',
    'templates/hermes/memory-rules.md',
    'templates/grok/memory-rules.md',
    'templates/openclaw/skill-mcp/SKILL.md',
    'templates/openclaw/skill-legacy/SKILL.md',
    'templates/COPILOT_INSTRUCTIONS_MEMORY_RULES.md',
    'templates/copilot/automem.instructions.md',
    'plugins/automem/skills/memory-management/SKILL.md',
    'plugins/automem/skills/memory-management/patterns.md',
    'plugins/automem/commands/memory-store.md',
    'plugins/automem/README.md',
  ];

  it.each([
    ...rules.filter((file) => !/user-rules|patterns.md|README/.test(file)),
    'skills/automem/SKILL.md',
    ...['automem', 'automem-remote'].flatMap((name) =>
      [
        'scripts/session-start.sh',
        'rules/automem.mdc',
        'skills/memory-management/SKILL.md',
        'commands/memory-store.md',
      ].map((path) => `plugins/${name}/${path}`)
    ),
  ])('%s prefers inline links and retains a fallback', (file) => {
    const text = read(file);
    expect(text).toContain(ASSOCIATION_GUIDANCE);
    expect(text).not.toMatch(/every store runs all four steps|store -> verify -> associate/i);
  });

  it.each(rules)('%s forbids namespace prefixes, platform and date tags', (file) => {
    const text = read(file);
    expect(text).toMatch(/no namespace prefixes/i);
    expect(text).toMatch(/(?:no|do not (?:add|use)|avoid)[^\n.]*platform tags/i);
    expect(text).toMatch(/(?:no|do not (?:add|use)|avoid)[^\n.]*date[- ](?:stamped )?tags/i);
  });

  it.each([
    'AGENTS.md',
    'plugins/automem/skills/memory-management/SKILL.md',
    'plugins/automem/commands/memory-store.md',
    'plugins/automem/README.md',
    'templates/CLAUDE_CODE_INTEGRATION.md',
  ])('%s agrees with correction, bugfix and pattern importance', (file) => {
    const text = read(file);
    expect(text).toContain(AUTOMEM_IMPORTANCE_GUIDANCE);
    expect(text).toContain('Bug fixes: Insight, importance 0.75, confidence 0.85.');
    expect(text).toContain('Articulated patterns: Pattern, importance 0.8.');
    expect(text).toContain('User corrections: Preference, importance 0.9, confidence 0.95.');
    expect(text).not.toMatch(/\|\s*\*?\*?Insight\*?\*?\s*\|\s*0\.8\s*\|/);
    expect(text).not.toMatch(/\|\s*\*?\*?Pattern\*?\*?\s*\|\s*0\.7\s*\|/);
  });

  it('recall failure guidance covers asked-for recall, missing tools and a rejected credential', () => {
    // An explicit "what do you remember" must not be met with silence.
    expect(AUTOMEM_RECALL_FAILURE_GUIDANCE).toContain(
      'Empty recall: continue silently, unless the user asked what you remember.'
    );
    // A host where the tools never appeared gets guidance too.
    expect(AUTOMEM_RECALL_FAILURE_GUIDANCE).toContain('If the AutoMem tools are missing');
    // /health skips auth, so check_database_health can't diagnose a bad credential. An OAuth
    // connection has no key to check, so the advice names neither variable nor mode.
    expect(AUTOMEM_RECALL_FAILURE_GUIDANCE).toContain('sign in again, or check the saved key');
    expect(AUTOMEM_RECALL_FAILURE_GUIDANCE).not.toContain('AUTOMEM_API_KEY');
    // Must survive the bash heredoc, the PowerShell here-string and JSON embedding.
    expect(AUTOMEM_RECALL_FAILURE_GUIDANCE).not.toMatch(/[`$"'\\]/);
    expect(AUTOMEM_READ_ONLY_GUIDANCE).not.toMatch(/[`$"'\\]/);
  });

  it.each([
    'AGENTS.md',
    'templates/claude-code/hooks/automem-session-start.sh',
    'plugins/automem/scripts/session-start.sh',
    'templates/copilot/scripts/automem-session-start.sh',
    'templates/copilot/scripts/automem-session-start.ps1',
    'templates/codex/memory-rules.md',
    'templates/grok/memory-rules.md',
    'templates/cursor/automem.mdc.template',
    'plugins/automem/rules/automem.mdc',
    'templates/cursor/session-start-context.md',
    'plugins/automem/cursor/session-start.mjs',
    'templates/CLAUDE_DESKTOP_INSTRUCTIONS.md',
  ])('%s reports service errors and no longer hides them', (file) => {
    const text = read(file);
    expect(text).toContain(AUTOMEM_RECALL_FAILURE_GUIDANCE);
    expect(text).not.toMatch(/do not mention the failure/i);
    expect(text).not.toMatch(/continue the task normally/i);
  });

  const SKILL = read('plugins/automem/skills/memory-management/SKILL.md');

  it('the skill allows both Claude plugin prefixes and never delete_memory', () => {
    const allowed = [...SKILL.split('---')[1].matchAll(/^ {2}- (mcp__\S+)$/gm)].map((m) => m[1]);
    const tools = [
      'store_memory',
      'recall_memory',
      'associate_memories',
      'update_memory',
      'check_database_health',
    ];
    const prefixes = [
      'mcp__plugin_automem_memory__',
      'mcp__plugin_automem-remote_memory__',
      'mcp__memory__',
    ];
    expect(allowed.sort()).toEqual(
      prefixes.flatMap((prefix) => tools.map((tool) => prefix + tool)).sort()
    );
  });

  it.each([
    'templates/codex/memory-rules.md',
    'templates/CLAUDE_DESKTOP_INSTRUCTIONS.md',
    'templates/CLAUDE_MD_MEMORY_RULES.md',
    'plugins/automem/rules/automem.mdc',
    'plugins/automem/cursor/session-start.mjs',
  ])('%s calls tools without a fixed prefix', (file) => {
    const text = read(file);
    expect(text).not.toMatch(/mcp_{1,2}memory_{1,2}\w+\(/);
    expect(text).toMatch(/recall_memory\(\{/);
    expect(text).toContain(AUTOMEM_TOOL_NAME_GUIDANCE);
  });

  it('plugin commands give advice that works on any connection', () => {
    expect(read('plugins/automem/commands/memory-health.md')).not.toContain(
      '`AUTOMEM_API_URL` environment variable'
    );
    expect(read('plugins/automem/commands/memory-store.md')).toContain(AUTOMEM_READ_ONLY_GUIDANCE);
    expect(SKILL).toContain(AUTOMEM_TOOL_NAME_GUIDANCE);
    expect(SKILL).toContain(AUTOMEM_READ_ONLY_GUIDANCE);
    expect(SKILL).toContain(AUTOMEM_BRIDGE_COMPAT_GUIDANCE);
    expect(SKILL).toContain('sign in again, or check the saved key');
  });

  it('live repository storage guidance follows the bare-tag policy', () => {
    const storageGuidelines = read('AGENTS.md')
      .split('**Storage Timestamp and Tagging Guidelines:**')[1]
      .split('**Hook Script Patterns:**')[0];
    expect(storageGuidelines).toContain(AUTOMEM_BARE_TAG_GUIDANCE);
    expect(storageGuidelines).not.toMatch(/prefer[^\n]*namespace.style tags/i);
    expect(storageGuidelines).not.toContain('slack:*');
  });

  it('legacy OpenClaw skill includes canonical namespace and date tag prohibitions', () => {
    expect(read('templates/openclaw/skill-legacy/SKILL.md')).toContain(AUTOMEM_BARE_TAG_GUIDANCE);
  });

  it('Claude Code session-start prompt includes canonical tag and importance guidance', () => {
    const prompt = renderClaudeCodeSessionStartPrompt('project-slug');
    expect(prompt).toContain(AUTOMEM_BARE_TAG_GUIDANCE);
    expect(prompt).toContain(AUTOMEM_IMPORTANCE_GUIDANCE);
  });

  it.each([
    'templates/claude-code/hooks/automem-session-start.sh',
    'plugins/automem/scripts/session-start.sh',
  ])('%s injects canonical guidance without interpreting Markdown as shell code', (file) => {
    const hook = fileURLToPath(new URL(`../${file}`, import.meta.url));
    const emittedPrompt = execFileSync('bash', [hook], { encoding: 'utf8', input: '' });
    expect(emittedPrompt).toContain(AUTOMEM_BARE_TAG_GUIDANCE);
    expect(emittedPrompt).toContain(AUTOMEM_IMPORTANCE_GUIDANCE);
    expect(emittedPrompt).toContain('`project/*`, `lang/*`');
  });

  it.each([
    ['Insight', 0.75],
    ['Pattern', 0.8],
    ['Preference', 0.9],
  ])('plugin companion examples use %s importance %s', (type, expectedImportance) => {
    const text = read('plugins/automem/skills/memory-management/patterns.md');
    const examples = [...text.matchAll(/```javascript\s*([\s\S]*?)```/g)].map((match) =>
      match[1].trim()
    );
    const typedExamples = examples.filter((example) =>
      new RegExp(`type:\\s*["']${type}["']`).test(example)
    );
    expect(typedExamples).not.toHaveLength(0);
    for (const example of typedExamples) {
      const importance = example.match(/importance:\s*([0-9.]+)/);
      expect(importance, example).not.toBeNull();
      expect(Number(importance![1])).toBe(expectedImportance);
      if (type === 'Preference') expect(example).toContain('"correction"');
    }
  });

  it('Hermes captures source in metadata without adding a platform tag', () => {
    const provider = fileURLToPath(
      new URL('../templates/hermes/provider/__init__.py', import.meta.url)
    );
    const captured = JSON.parse(
      execFileSync(
        'python3',
        [
          '-c',
          `
import importlib.util, json, pathlib, sys, types
sys.dont_write_bytecode = True
memory = types.ModuleType('agent.memory_provider')
memory.MemoryProvider = object
sys.modules['agent.memory_provider'] = memory
registry = types.ModuleType('tools.registry')
registry.tool_error = lambda message: message
sys.modules['tools.registry'] = registry
sys.path.insert(0, str(pathlib.Path(sys.argv[1]).parent))
spec = importlib.util.spec_from_file_location('automem_capture_test', sys.argv[1])
module = importlib.util.module_from_spec(spec)
module.__package__ = ""
spec.loader.exec_module(module)
captured = []
class Client:
    def store(self, payload): captured.append(payload)
provider = module.AutoMemMemoryProvider()
provider._active = provider._auto_capture = True
provider._client = Client()
provider.sync_turn('A durable user message with sufficient length', 'A durable assistant response with sufficient length', session_id='capture-test')
provider.shutdown()
print(json.dumps(captured))
`,
          provider,
        ],
        { encoding: 'utf8' }
      )
    );
    expect(captured).toHaveLength(1);
    expect(captured[0].tags).toEqual(['conversation-turn']);
    expect(captured[0].metadata).toEqual({ source: 'hermes_provider', session_id: 'capture-test' });
    expect(read('templates/hermes/memory-rules.md')).not.toContain('`hermes`');
  });
});
