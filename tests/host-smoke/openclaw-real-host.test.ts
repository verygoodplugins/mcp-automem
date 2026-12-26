/**
 * OpenClaw plugin boundary: make the host spec executable rather than declarative.
 *
 * OpenClaw is the one supported host that does not speak stdio MCP — it loads
 * src/openclaw-plugin.ts in-process and receives tools through `api.registerTool`.
 * A spec entry in tests/helpers/host-specs.ts therefore proves nothing on its own:
 * stale or invented names there would still satisfy the parity suite. This registers
 * the real plugin and checks the names it actually hands OpenClaw against that spec,
 * then drives one tool through the shared fake AutoMem API.
 */

import { describe, expect, it } from 'vitest';
import openClawPlugin from '../../src/openclaw-plugin.js';
import { HOST_SMOKE_SPECS } from '../helpers/host-specs.js';
import { fakeMemoryId, startFakeAutoMemApi } from '../helpers/host-smoke.js';

interface RegisteredTool {
  name: string;
  execute: (toolCallId: string, params: unknown) => Promise<unknown>;
}

function registerPlugin(
  endpoint: string,
  apiKey?: string,
  defaultTags?: string[]
): RegisteredTool[] {
  const tools: RegisteredTool[] = [];
  openClawPlugin.register({
    pluginConfig: {
      endpoint,
      ...(apiKey ? { apiKey } : {}),
      autoRecall: false,
      defaultTags,
    },
    logger: { warn: () => {} },
    registerTool: (tool) => {
      tools.push({ name: tool.name, execute: tool.execute });
    },
    on: () => {},
  });
  return tools;
}

const openClawSpec = HOST_SMOKE_SPECS.find((spec) => spec.host === 'openclaw');

describe('OpenClaw plugin boundary', () => {
  it('has a host spec to validate against', () => {
    expect(openClawSpec, 'HOST_SMOKE_SPECS is missing the openclaw entry').toBeDefined();
  });

  it('registers exactly the tool names the host spec declares', () => {
    const registered = registerPlugin('http://127.0.0.1:8001')
      .map((tool) => tool.name)
      .sort();
    // Ties the declaration to reality: renaming a tool in the plugin, or drifting the
    // spec, now fails here instead of passing as "smoke-covered".
    expect(registered).toEqual(openClawSpec!.expectedToolNames);
  });

  it('drives every AutoMem operation through the registered tools', async () => {
    const fakeApi = await startFakeAutoMemApi();
    try {
      const tools = registerPlugin(fakeApi.url, 'openclaw-smoke-key', ['acme-api']);
      const call = async (name: string, params: unknown) => {
        const tool = tools.find((candidate) => candidate.name === name);
        expect(tool, `plugin did not register ${name}`).toBeDefined();
        return tool!.execute(`call-${name}`, params);
      };

      // Exercising only recall would leave wrong methods, payloads or auth on the other
      // tools invisible — the host-integration contract names all five operations.
      await call('automem_check_health', {});
      await call('automem_recall_memory', { query: 'openclaw smoke', limit: 1 });
      await call('automem_store_memory', {
        content: 'openclaw host smoke memory',
        tags: ['openclaw-smoke'],
        importance: 0.6,
      });
      await call('automem_update_memory', { memory_id: fakeMemoryId(1), importance: 0.8 });
      await call('automem_update_memory', { memory_id: fakeMemoryId(1), tags: ['replacement'] });
      await call('automem_update_memory', { memory_id: fakeMemoryId(1), tags: [] });
      await call('automem_associate_memories', {
        memory1_id: fakeMemoryId(1),
        memory2_id: fakeMemoryId(2),
        type: 'RELATES_TO',
        strength: 0.7,
      });

      // Route + method + auth, and the bodies: the fake API accepts any payload, so a
      // dropped or renamed field would otherwise sail through every other assertion.
      const find = (method: string, pathMatch: (p: string) => boolean) => {
        const request = fakeApi.requests.find((r) => r.method === method && pathMatch(r.path));
        expect(request, `no ${method} request matching`).toBeDefined();
        return request!;
      };

      expect(find('GET', (p) => p === '/health').path).toBe('/health');

      // Recall is a GET, so its arguments live in the query string.
      const recallRequest = find('GET', (p) => p.startsWith('/recall'));
      const recallParams = new URLSearchParams(recallRequest.path.split('?')[1] ?? '');
      expect(recallParams.get('query')).toBe('openclaw smoke');
      expect(recallParams.get('limit')).toBe('1');

      expect(find('POST', (p) => p === '/memory').body).toMatchObject({
        content: 'openclaw host smoke memory',
        tags: ['acme-api', 'openclaw-smoke'],
        importance: 0.6,
      });

      expect(
        fakeApi.requests
          .filter((request) => request.method === 'PATCH')
          .map((request) => request.body)
      ).toEqual([{ importance: 0.8 }, { tags: ['replacement'] }, { tags: [] }]);

      expect(find('POST', (p) => p === '/associate').body).toMatchObject({
        memory1_id: fakeMemoryId(1),
        memory2_id: fakeMemoryId(2),
        type: 'RELATES_TO',
        strength: 0.7,
      });

      expect(
        fakeApi.requests.every(
          (request) =>
            request.authorization ===
            (request.path === '/health' ? undefined : 'Bearer openclaw-smoke-key')
        )
      ).toBe(true);
    } finally {
      await fakeApi.close();
    }
  }, 20_000);
});
