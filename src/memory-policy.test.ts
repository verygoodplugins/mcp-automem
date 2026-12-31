import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { describe, expect, it } from 'vitest';
import {
  ASSOCIATION_GUIDANCE,
  AUTOMEM_BRIDGE_COMPAT_GUIDANCE,
  AUTOMEM_POLICY_ASSOCIATION_MAPPINGS,
  AUTOMEM_POLICY_DEFAULTS,
  AUTOMEM_POLICY_PROFILES,
  AUTOMEM_PROVIDER_EXPLICIT_RECALL_LIMIT,
  AUTOMEM_READ_ONLY_GUIDANCE,
  AUTOMEM_RECALL_FAILURE_GUIDANCE,
  AUTOMEM_STOP_NUDGE_MIN_HUMAN_TURNS,
  looksLikeExplicitRecallPrompt,
  renderClaudeDesktopInstructions,
  renderClaudeMdMemoryRules,
  renderCodexMemoryRules,
  renderCursorPluginSessionStartScript,
  renderCursorProjectRule,
  renderCursorSessionStartContext,
  renderCursorSessionStartScript,
  renderGrokMemoryRules,
  renderClaudeCodeSessionStartPrompt,
  renderCopilotSessionStartPrompt,
  renderClaudeCodeSessionStartHook,
  renderClaudeCodeStopNudgeHook,
  renderClaudeCodeStopNudgePrompt,
  renderClaudeCodeTrackStoreHook,
  renderHermesMemoryRules,
  renderHermesModeRules,
  renderHermesProviderPolicyPython,
  renderOpenClawPolicyContext,
  renderRelationTypesInline,
} from './memory-policy/shared.js';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

function readRepoFile(relativePath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relativePath), 'utf8');
}

function readPackageVersion(): string {
  return JSON.parse(readRepoFile('package.json')).version;
}

function normalize(value: string): string {
  return value
    .replace(/[–—]/g, '-')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/``/g, '`')
    .replace(/\\`/g, '`')
    .replace(/\s+/g, ' ')
    .trim();
}

function expectFileEquals(relativePath: string, expected: string): void {
  const actual = readRepoFile(relativePath);
  expect(actual, `${relativePath} drifted from shared policy renderer`).toBe(expected);
}

function extractHeredocBody(fileContents: string): string {
  const match = fileContents.match(/cat << EOF\n([\s\S]*?)\nEOF/);
  if (!match) {
    throw new Error('Could not find heredoc body.');
  }
  return match[1];
}

function extractBashSessionContext(fileContents: string): string {
  const match = fileContents.match(/read -r -d '' CONTEXT << PROMPT_END\n([\s\S]*?)\nPROMPT_END/);
  if (!match) {
    throw new Error('Could not find bash session-start context body.');
  }
  return match[1].replaceAll('__AUTOMEM_RECALL_TOOL__', 'automem-recall_memory');
}

function extractPowerShellSessionContext(fileContents: string): string {
  const match = fileContents.match(/\$context = @"\n([\s\S]*?)\n"@/);
  if (!match) {
    throw new Error('Could not find PowerShell session-start context body.');
  }
  return match[1]
    .replace(/\$project/g, '$PROJECT')
    .replaceAll('__AUTOMEM_RECALL_TOOL__', 'automem-recall_memory');
}

function expectSharedPolicySurface(source: string) {
  const normalized = normalize(source);
  expect(normalized).toContain(`limit: ${AUTOMEM_POLICY_DEFAULTS.preferenceRecallLimit}`);
  expect(normalized).toContain(`limit: ${AUTOMEM_POLICY_DEFAULTS.contextRecallLimit}`);
  expect(normalized).toContain(
    `time_query: "last ${AUTOMEM_POLICY_DEFAULTS.contextRecallWindowDays} days"`
  );
  expect(normalized).toContain(`limit: ${AUTOMEM_POLICY_DEFAULTS.debugRecallLimit}`);
  expect(normalized).toContain('No tag gate on debug recall');
  expect(normalized).toContain('issue them in parallel');
  expect(normalized).not.toContain('format: "detailed"');
  expect(normalized).not.toContain('tags: ["bugfix", "solution"]');
  expect(normalized).toContain('topic genuinely shifts');
  expect(normalized).toContain('proper noun');
  expect(normalized).toContain('When recall misses');
  expect(normalized).toContain('expand_relations: true');
  expect(normalized).toContain('project/<slug>');
  expect(normalized).toContain('debug');
  expect(normalized).toContain('INVALIDATED_BY');
  expect(normalized).toContain('PREFERS_OVER');
  expect(normalized).toContain('EXEMPLIFIES');
  expect(normalized).toContain('update_memory');
  expect(normalized).toMatch(/correct/i);
  expect(normalized).toMatch(/decision stabil/i);
  expect(normalized).toMatch(/pattern/i);

  for (const mapping of AUTOMEM_POLICY_ASSOCIATION_MAPPINGS) {
    const [_, __, relation] = mapping.split(' -> ');
    expect(normalized).toContain(relation);
  }

  for (const relationType of renderRelationTypesInline().split(', ')) {
    expect(normalized).toContain(relationType);
  }
}

describe('shared AutoMem memory policy', () => {
  it('defines rules and provider recall profiles from one policy surface', () => {
    expect(AUTOMEM_POLICY_PROFILES.rules).toEqual({
      preferenceRecallLimit: 20,
      contextRecallLimit: 30,
      debugRecallLimit: 20,
      contextRecallWindowDays: 90,
    });
    expect(AUTOMEM_POLICY_PROFILES.provider).toEqual({
      preferenceRecallLimit: 5,
      contextRecallLimit: 10,
      debugRecallLimit: 10,
      contextRecallWindowDays: 90,
    });
    expect(AUTOMEM_POLICY_DEFAULTS).toBe(AUTOMEM_POLICY_PROFILES.rules);
    expect(AUTOMEM_PROVIDER_EXPLICIT_RECALL_LIMIT).toBe(10);
  });

  it('recognizes general opinion prompts as explicit recall prompts', () => {
    expect(looksLikeExplicitRecallPrompt('do we like Example Contact?')).toBe(true);
    expect(looksLikeExplicitRecallPrompt('how do we feel about Example Org?')).toBe(true);
    expect(looksLikeExplicitRecallPrompt('what do we think of Hermes provider mode?')).toBe(true);
  });

  it('renders the Claude Code session-start prompt from shared defaults', () => {
    expect(renderClaudeCodeSessionStartPrompt('$PROJECT')).toMatchInlineSnapshot(`
      "<automem_session_context>
      MEMORY RECALL - run both recalls before your first substantive response. They are independent: issue them in parallel in a single message.

      Phase 1 - Preferences (tag-only, no time filter, no query):
        recall_memory({
          tags: ["preference"],
          limit: 20,
          sort: "updated_desc"
        })

      Phase 2 - Task context (ONE semantic query from the user's actual nouns; project-slug gate when unambiguous; 90-day window):
        recall_memory({
          query: "<proper nouns, product names, people, tools, specific topics from the user's message>",
          tags: ["$PROJECT"],    // drop if slug collides with a common word
          time_query: "last 90 days",
          limit: 30
        })

      Project slug: $PROJECT

      During work - store durable memories when triggers fire:
      - If store_memory is not offered, this connection is read-only: recall as usual and skip every storage and association step.
      - Recall related memories and store durable corrections, settled decisions, articulated patterns and root causes in the same turn. Include type, importance, confidence and bare tags.
      - When storing a memory, include associations to relevant existing memories in the same call whenever possible. Link decisions to the services, owners and dependencies they explicitly concern. Verify the stored memory afterward. Use separate association calls when needed.
      - Check the live schema. Keep batches and replacements separate from inline links. Verify by recall and add only missing links separately.
      - Bug fixes: Insight, importance 0.75, confidence 0.85. Articulated patterns: Pattern, importance 0.8. User corrections: Preference, importance 0.9, confidence 0.95.
      - Skip storage for session summaries, progress notes, confirmations, temporary output, and speculative context.

      Notes:
      - Tags are a HARD GATE - they filter before scoring. Use only the tag sets above; never invent topic tags.
      - Use bare tags only. No namespace prefixes (\`project/*\`, \`lang/*\`), no platform tags, and no date-stamped tags. Keep source attribution in metadata and dates in timestamp / t_valid / t_invalid.
      - Debugging recall is ON-DEMAND: when the user reports an error symptom, recall with the symptom as a semantic query and NO tags (a tag gate hides cross-corpus fixes), limit 20.
      - Phase 2 uses ONE targeted query, not \`queries[]\` + \`auto_decompose\`. Sub-queries converge and dedup drops results; reserve \`queries[]\` for genuinely multi-topic questions.
      - If the project slug collides with a common topic word (for example \`video\` or \`test\`), drop the Phase 2 tag gate and rely on semantic \`query\` alone.
      - Results show created/updated timestamps and importance - prefer fresh, high-importance memories. Fetch a single full record with recall_memory({ memory_id: "<id>" }) when needed.
      - Do not re-recall every turn. After turn 1, recall again only for topic shifts, new proper nouns, or active debugging.
      - ${AUTOMEM_RECALL_FAILURE_GUIDANCE}
      </automem_session_context>"
    `);
  });

  it('tells every host to skip storage on a read-only connection', () => {
    const templateVersion = readPackageVersion();
    const rules = { projectName: 'p', templateVersion };
    const claudeMdRules = renderClaudeMdMemoryRules({ templateVersion });
    for (const text of [
      renderClaudeCodeSessionStartPrompt('p'),
      renderCodexMemoryRules(rules),
      renderGrokMemoryRules(rules),
      renderCursorProjectRule({ ...rules, mcpServerName: 'memory', mcpToolPrefix: 'mcp_memory_' }),
      renderClaudeDesktopInstructions({ templateVersion }),
      claudeMdRules,
      renderHermesMemoryRules({ ...rules, modeRules: renderHermesModeRules('mcp') }),
    ]) {
      expect(text).toContain(AUTOMEM_READ_ONLY_GUIDANCE);
      expect(text).toContain(ASSOCIATION_GUIDANCE);
    }
    expect(claudeMdRules).toContain(AUTOMEM_BRIDGE_COMPAT_GUIDANCE);
  });

  it('nudges Claude Code to verify without duplicating links', () => {
    const prompt = renderClaudeCodeSessionStartPrompt('$PROJECT');

    expect(prompt).toContain('During work - store durable memories when triggers fire');
    expect(prompt).toContain('in the same turn');
    expect(prompt).toContain('add only missing links separately');
  });

  it('renders the OpenClaw policy block from shared defaults', () => {
    expect(
      renderOpenClawPolicyContext({
        defaultTags: ['mcp-automem'],
      })
    ).toMatchInlineSnapshot(`
      "<automem-policy>
      Use AutoMem with the validated shared policy.

      Recall rules:
      - First substantive turn: run automem_recall_memory for preferences with tags ["preference"], limit 20, sort "updated_desc". In parallel, run ONE semantic task-context recall using the user's real nouns, time_query "last 90 days", limit 30, and only use the project gate when it is unambiguous.
      - Active debugging only: run automem_recall_memory with the error symptom as a semantic query, NO tags (a tag gate hides cross-corpus fixes), limit 20.
      - After turn 1, recall again only for topic shifts, new proper nouns, or active debugging. Do not re-recall on routine follow-ups.
      - If the user explicitly asks what you know about a person, project, or topic, run automem_recall_memory before answering from memory. Do not promise a "live recall" without doing it.

      Tag discipline for tool calls (tags are a hard gate, not a hint):
      - Valid tag sets for automem_recall_memory: ["preference"] or the project slug (e.g. ["mcp-automem"]). Otherwise drop tags and rely on the query.
      - Never invent topic-word tags from the prompt (e.g. ["voiceink", "autohub"]). Put those nouns in query, not tags.
      - Use bare tags only. No namespace prefixes (\`project/*\`, \`lang/*\`), no platform tags, and no date-stamped tags. Keep source attribution in metadata and dates in timestamp / t_valid / t_invalid.

      Store during the conversation on these three triggers. Listen for the trigger phrases; do not queue stores for session-end.

      1. User correction or override.
         Listen for: "actually", "no, I prefer", "not X, Y", "that's wrong", "stop doing X", "never do X", "I told you before", "we decided X already".
         -> automem_store_memory as Preference, importance 0.9, confidence 0.95, include "correction" in tags. Replace only the corrected memory. Fire this turn, not later.

      2. Stabilized decision (survived at least one round of discussion).
         Listen for: "let's go with X", "yeah that's the plan", "ship it", "do it that way", "final answer", "okay let's do that".
         -> automem_store_memory as Decision, importance 0.85-0.9. Link rejected alternatives with PREFERS_OVER.

      3. Articulated pattern (user names it, you do not infer it).
         Listen for: "I always do X", "every time", "this is how I usually", "my thing is".
         -> automem_store_memory as Pattern, importance 0.8. Link concrete examples with EXEMPLIFIES.

      When storing a memory, include associations to relevant existing memories in the same call whenever possible. Link decisions to the services, owners and dependencies they explicitly concern. Verify the stored memory afterward. Use separate association calls when needed.
      Recall first for relevant IDs. Use \`associations\` only for a single new memory when both tool and server support it. Omit it for batches and replacements. Verify by recalling a distinctive phrase. If links are unconfirmed, check what persisted and add only missing links. Never repeat a store just to add links.
      Use only parameters the live tool schema lists. Older bridges may ignore unsupported fields. For corrections use \`supersedes_memory_id\` when supported. Otherwise verify the replacement and link old → new with \`INVALIDATED_BY\`.
      Use automem_recall_memory for verification and automem_associate_memories for any missing links.

      Prefer automem_update_memory over a duplicate store when a fact changes in place.
      Valid relation types for automem_associate_memories: RELATES_TO, LEADS_TO, OCCURRED_BEFORE, PREFERS_OVER, EXEMPLIFIES, CONTRADICTS, REINFORCES, INVALIDATED_BY, EVOLVED_INTO, DERIVED_FROM, PART_OF.
      Never store: session summaries, agent task-result dumps, attentiveness notes, speculative context, or confirmations ("great, that worked"). Memory is for future-you, not performance.

      Project gate for first-turn task-context recall: mcp-automem
      </automem-policy>"
    `);
  });

  it('keeps the Claude Code session-start hook aligned with the shared renderer', () => {
    const hookContents = readRepoFile('templates/claude-code/hooks/automem-session-start.sh');
    expect(normalize(extractHeredocBody(hookContents))).toBe(
      normalize(renderClaudeCodeSessionStartPrompt('$PROJECT'))
    );
    expect(hookContents).toBe(renderClaudeCodeSessionStartHook());
  });

  // The same hook ships in settings mode (mcp__memory__*) and in the plugin
  // (mcp__plugin_automem_memory__*), so it must name tools host-neutrally.
  it('Claude Code session-start hook uses host-neutral tool names', () => {
    expect(renderClaudeCodeSessionStartHook()).toContain('recall_memory({');
    expect(renderClaudeCodeSessionStartHook()).not.toContain('mcp__');
  });

  it('embeds the storage-nudge prompt as JSON with the required hookEventName field', () => {
    const hook = renderClaudeCodeStopNudgeHook();
    // Claude Code rejects Stop-hook JSON whose hookSpecificOutput lacks
    // hookEventName — the exact bug that motivated this hook's design.
    expect(hook).toContain('"hookEventName":"%s"');
    // suppressOutput:true hides raw JSON stdout. The injected context itself
    // must stay factual so Claude Code can keep it hidden where supported and
    // so older Stop behavior has little user-visible text if surfaced.
    expect(hook).toContain('"suppressOutput":true');
    expect(hook).toContain(JSON.stringify(renderClaudeCodeStopNudgePrompt()));
  });

  it('gates the storage nudge to substantive sessions and keeps it neutral', () => {
    const hook = renderClaudeCodeStopNudgeHook();
    // The gate reads transcript_path from hook stdin and counts human prompts
    // (type:"user" entries that are neither tool results nor meta entries).
    expect(hook).toContain('transcript_path');
    expect(hook).toContain(`-lt ${AUTOMEM_STOP_NUDGE_MIN_HUMAN_TURNS}`);
    // Keep the prompt a single factual line: enough state for Claude, minimal
    // text if an older host still surfaces Stop context.
    const prompt = renderClaudeCodeStopNudgePrompt();
    expect(prompt).not.toContain('\n');
    expect(prompt).toContain('AutoMem status: no memory has been stored this session.');
    expect(prompt).toContain('Durable candidates: corrections');
    expect(prompt).toContain('Non-candidates: session summaries');
    expect(prompt).not.toMatch(/store it now/i);
    expect(prompt).not.toMatch(/reply with exactly/i);
    expect(prompt).toMatch(/session summaries/i);
  });

  it('keeps generated host rule artifacts exactly aligned with shared renderers', () => {
    const templateVersion = readPackageVersion();
    expectFileEquals(
      'templates/claude-code/hooks/automem-session-start.sh',
      renderClaudeCodeSessionStartHook()
    );
    expectFileEquals(
      'plugins/automem/scripts/session-start.sh',
      renderClaudeCodeSessionStartHook()
    );
    expectFileEquals(
      'templates/claude-code/hooks/automem-stop-nudge.sh',
      renderClaudeCodeStopNudgeHook()
    );
    expectFileEquals('plugins/automem/scripts/stop-nudge.sh', renderClaudeCodeStopNudgeHook());
    expectFileEquals(
      'templates/claude-code/hooks/automem-track-store.sh',
      renderClaudeCodeTrackStoreHook()
    );
    expectFileEquals('plugins/automem/scripts/track-store.sh', renderClaudeCodeTrackStoreHook());
    expectFileEquals(
      'templates/codex/memory-rules.md',
      renderCodexMemoryRules({ projectName: '{{PROJECT_NAME}}', templateVersion })
    );
    expectFileEquals(
      'templates/cursor/automem.mdc.template',
      renderCursorProjectRule({
        projectName: '{{PROJECT_NAME}}',
        mcpServerName: '{{MCP_SERVER_NAME}}',
        mcpToolPrefix: '{{MCP_TOOL_PREFIX}}',
        templateVersion,
      })
    );
    expectFileEquals(
      'templates/cursor/session-start.mjs.template',
      renderCursorSessionStartScript({ templateVersion })
    );
    expectFileEquals(
      'templates/cursor/session-start-context.md',
      renderCursorSessionStartContext({
        projectName: '{{PROJECT_NAME}}',
        mcpServerName: '{{MCP_SERVER_NAME}}',
        mcpToolPrefix: '{{MCP_TOOL_PREFIX}}',
        templateVersion,
      })
    );
    expectFileEquals(
      'plugins/automem/rules/automem.mdc',
      renderCursorProjectRule({
        projectName: '<workspace-folder-slug>',
        mcpServerName: 'memory',
        mcpToolPrefix: '',
        templateVersion,
        scope: 'plugin',
      })
    );
    expectFileEquals(
      'plugins/automem/cursor/session-start.mjs',
      renderCursorPluginSessionStartScript({
        mcpServerName: 'memory',
        mcpToolPrefix: '',
      })
    );
    expectFileEquals(
      'templates/CLAUDE_DESKTOP_INSTRUCTIONS.md',
      renderClaudeDesktopInstructions({ templateVersion })
    );
    expectFileEquals(
      'templates/CLAUDE_MD_MEMORY_RULES.md',
      renderClaudeMdMemoryRules({ templateVersion })
    );
    expectFileEquals(
      'templates/hermes/memory-rules.md',
      renderHermesMemoryRules({
        projectName: '{{PROJECT_NAME}}',
        modeRules: '{{HERMES_MODE_RULES}}',
        templateVersion,
      })
    );
    expectFileEquals(
      'templates/grok/memory-rules.md',
      renderGrokMemoryRules({ projectName: '{{PROJECT_NAME}}', templateVersion })
    );
  });

  it('keeps the Copilot bash session-start hook aligned with the shared renderer', () => {
    const hookContents = readRepoFile('templates/copilot/scripts/automem-session-start.sh');
    expect(normalize(extractBashSessionContext(hookContents))).toBe(
      normalize(renderCopilotSessionStartPrompt('$PROJECT'))
    );
  });

  it('keeps the Copilot PowerShell session-start hook aligned with the shared renderer', () => {
    const hookContents = readRepoFile('templates/copilot/scripts/automem-session-start.ps1');
    expect(normalize(extractPowerShellSessionContext(hookContents))).toBe(
      normalize(renderCopilotSessionStartPrompt('$PROJECT'))
    );
  });

  it('keeps the Cursor template aligned with the shared defaults', () => {
    expectSharedPolicySurface(readRepoFile('templates/cursor/automem.mdc.template'));
  });

  it('keeps the Claude Desktop instructions aligned with the shared defaults', () => {
    expectSharedPolicySurface(readRepoFile('templates/CLAUDE_DESKTOP_INSTRUCTIONS.md'));
  });

  it('keeps the Codex memory rules aligned with the shared defaults', () => {
    expectSharedPolicySurface(readRepoFile('templates/codex/memory-rules.md'));
  });

  it('keeps the Grok memory rules aligned with the shared defaults', () => {
    expectSharedPolicySurface(readRepoFile('templates/grok/memory-rules.md'));
  });

  it('renders Grok calls through use_tool instead of the direct-call style', () => {
    const grok = renderGrokMemoryRules({
      projectName: '{{PROJECT_NAME}}',
      templateVersion: readPackageVersion(),
    });

    // Grok has no callable tool names — every call goes through the dispatcher.
    // Emitting `memory__recall_memory({…})` here produces rules Grok cannot execute
    // (the class of bug that shipped for Copilot in #186).
    expect(grok).toContain('use_tool({ tool_name: "memory__recall_memory"');
    expect(grok).toContain('tool_name: "memory__store_memory"');
    expect(grok).not.toMatch(/^memory__\w+\(\{/m);
    expect(grok).not.toContain('mcp__memory__');

    // Prose references are strings, not callables, so they stay backticked.
    expect(grok).toContain('Prefer `memory__update_memory`');

    // The truncated-response recovery path is an instruction Grok must be able to
    // follow: a bare `recall_memory({ memory_id })` names nothing it can call.
    expect(grok).toContain(
      'use_tool({ tool_name: "memory__recall_memory", tool_input: { memory_id: "<id>" } })'
    );
    expect(grok).not.toContain('with `recall_memory({ memory_id })`');

    // Host-specific guidance that only Grok carries.
    expect(grok).toContain('Always run `search_tool` before the first `use_tool`');
    expect(grok).toContain('~/.grok/config.toml');
    expect(grok).toContain('do not rely on Claude/Cursor compat imports alone');

    // The example uses placeholders: `use_tool` returns no promise.
    expect(grok).toContain('associations: [{ target_id:');
    expect(grok).not.toContain('const related = await');
  });

  it('keeps the direct-call style intact for hosts that expose callable tools', () => {
    const codex = renderCodexMemoryRules({
      projectName: '{{PROJECT_NAME}}',
      templateVersion: readPackageVersion(),
    });
    expect(codex).toContain('\nrecall_memory({');
    expect(codex).toContain('recall_memory({ query: "renewal service');
    expect(codex).not.toContain('mcp__memory__');
    expect(codex).not.toContain('use_tool(');
  });

  it('keeps the Hermes provider template aligned with the provider profile', () => {
    const source = readRepoFile('templates/hermes/provider/automem_policy.py');
    expect(source).toBe(renderHermesProviderPolicyPython());
    expect(source).toContain('PREFERENCE_RECALL_LIMIT = 5');
    expect(source).toContain('CONTEXT_RECALL_LIMIT = 10');
    expect(source).toContain('DEBUG_RECALL_LIMIT = 10');
    expect(source).toContain('CONTEXT_RECALL_WINDOW_DAYS = 90');
    expect(source).toContain('MAX_EXPLICIT_RECALL_LIMIT = 10');
    expect(source).toContain('time_query');
    expect(source).toContain('updated_desc');
    expect(source).toContain('topic shift');
  });

  it('renders Hermes mode-specific rules from the shared policy surface', () => {
    expect(renderHermesModeRules('mcp')).toContain('mcp__automem__recall_memory');
    expect(renderHermesModeRules('provider')).toContain('automem_recall_memory');
    expect(renderHermesModeRules('both')).toContain('mcp__automem__recall_memory');
    expect(renderHermesModeRules('both')).not.toMatch(/`automem_recall_memory`/);
  });

  it('uses the double-underscore MCP prefix Hermes registers for AutoMem tools', () => {
    // Hermes registers MCP tools as mcp__<server>__<tool>; the single-underscore
    // spelling names tools that do not exist on a Hermes host.
    for (const mode of ['mcp', 'both'] as const) {
      const rules = renderHermesModeRules(mode);
      expect(rules).toContain('`mcp__automem__store_memory`');
      expect(rules).not.toContain('mcp_automem_');
    }
    const providerSource = readRepoFile('templates/hermes/provider/__init__.py');
    expect(providerSource).toContain("AutoMem MCP server's mcp__automem__* tools");
    expect(providerSource).not.toContain('mcp_automem_');
  });

  it('sync-memory-policy is idempotent for generated policy artifacts', () => {
    const generatedFiles = [
      'templates/claude-code/hooks/automem-session-start.sh',
      'plugins/automem/scripts/session-start.sh',
      'templates/claude-code/hooks/automem-stop-nudge.sh',
      'plugins/automem/scripts/stop-nudge.sh',
      'templates/claude-code/hooks/automem-track-store.sh',
      'plugins/automem/scripts/track-store.sh',
      'templates/codex/memory-rules.md',
      'templates/cursor/automem.mdc.template',
      'templates/cursor/session-start.mjs.template',
      'templates/cursor/session-start-context.md',
      'plugins/automem/rules/automem.mdc',
      'plugins/automem/cursor/session-start.mjs',
      'templates/CLAUDE_DESKTOP_INSTRUCTIONS.md',
      'templates/CLAUDE_MD_MEMORY_RULES.md',
      'templates/hermes/memory-rules.md',
      'templates/hermes/provider/automem_policy.py',
    ];
    const before = new Map(generatedFiles.map((file) => [file, readRepoFile(file)]));
    const tsx = path.join(
      REPO_ROOT,
      'node_modules',
      '.bin',
      process.platform === 'win32' ? 'tsx.cmd' : 'tsx'
    );

    execFileSync(tsx, ['scripts/sync-memory-policy.ts'], { cwd: REPO_ROOT, stdio: 'pipe' });
    execFileSync(tsx, ['scripts/sync-memory-policy.ts'], { cwd: REPO_ROOT, stdio: 'pipe' });

    for (const file of generatedFiles) {
      expect(readRepoFile(file), `${file} changed after idempotent sync`).toBe(before.get(file));
    }
  });
});
