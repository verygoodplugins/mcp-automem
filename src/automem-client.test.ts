import { format } from 'node:util';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AutoMemClient, isUuidAcceptedByApi } from './automem-client.js';
import type { StoreMemoryArgs } from './types.js';

const mockFetch = vi.fn();

// The client refuses ids the API's uuid.UUID() would reject, so fixtures use UUIDs.
const OLD_MEMORY_ID = '11111111-1111-4111-8111-111111111111';
const NEW_MEMORY_ID = '22222222-2222-4222-8222-222222222222';
const MISSING_MEMORY_ID = '33333333-3333-4333-8333-333333333333';
const MEMORY_ID = '67c0f41f-3818-48fd-8dac-af659cbb2a4f';

describe('AutoMemClient', () => {
  let client: AutoMemClient;

  beforeEach(async () => {
    vi.stubGlobal('fetch', mockFetch);
    client = new AutoMemClient({
      endpoint: 'http://localhost:8001',
      apiKey: 'test-key',
    });
    // A keyed client checks once that the host is the REST API before its first
    // call (see endpoint-classifier.test.ts). Do that here, so each test sees only
    // the requests of the call it makes.
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ status: 'healthy', falkordb: 'connected' }))
    );
    await client.checkHealth();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  describe('constructor', () => {
    it('should create client with endpoint', () => {
      const c = new AutoMemClient({ endpoint: 'http://example.com' });
      expect(c).toBeInstanceOf(AutoMemClient);
    });

    it('should create client with endpoint and apiKey', () => {
      const c = new AutoMemClient({
        endpoint: 'http://example.com',
        apiKey: 'secret',
      });
      expect(c).toBeInstanceOf(AutoMemClient);
    });
  });

  describe('storeMemory', () => {
    it('should store memory successfully', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ memory_id: 'mem-123', message: 'Memory stored' }),
      } as any);

      const result = await client.storeMemory({
        content: 'Test memory content',
        tags: ['test', 'unit'],
        importance: 0.8,
      });

      expect(result.memory_id).toBe('mem-123');
      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:8001/memory',
        expect.objectContaining({
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer test-key',
          },
        })
      );
    });

    describe('inline associations', () => {
      const link = { target_id: OLD_MEMORY_ID, type: 'LEADS_TO', direction: 'in' } as const;
      const request = {
        content: 'Fixed the parser',
        associations: [link, { target_id: MEMORY_ID, type: 'PART_OF', strength: 0 } as const],
        idempotency_key: MISSING_MEMORY_ID,
      };
      const associations = [
        {
          index: 0,
          memory1_id: OLD_MEMORY_ID,
          memory2_id: NEW_MEMORY_ID,
          relation_type: 'LEADS_TO',
          strength: 0.5,
        },
        {
          index: 1,
          memory1_id: NEW_MEMORY_ID,
          memory2_id: MEMORY_ID,
          relation_type: 'PART_OF',
          strength: 0,
        },
      ];

      it('makes a single store request and returns both directions in order', async () => {
        mockFetch.mockResolvedValueOnce(
          Response.json({
            memory_id: NEW_MEMORY_ID,
            associations,
            replayed: true,
            qdrant: 'missing',
          })
        );
        await expect(client.storeMemory(request)).resolves.toMatchObject({
          memory_id: NEW_MEMORY_ID,
          associations,
          replayed: true,
          message: expect.stringContaining('missing'),
        });
        expect(mockFetch).toHaveBeenCalledTimes(1);
        const [url, options] = mockFetch.mock.calls[0];
        expect(url).toBe('http://localhost:8001/memory');
        expect(options.method).toBe('POST');
        expect(JSON.parse(options.body)).toMatchObject(request);
      });

      it.each([
        { associations: [] },
        { associations: Array(11).fill(link) },
        { associations: [null] },
        { associations: [link, link] },
        { associations: [{ ...link, target_id: 'by-tag' }] },
        { associations: [{ ...link, type: 'DISCOVERED' }] },
        { associations: [{ ...link, type: 'INVALIDATED_BY' }] },
        { associations: [{ ...link, type: 'EVOLVED_INTO' }] },
        { associations: [{ ...link, direction: 'backwards' }] },
        { associations: [{ ...link, strength: NaN }] },
        { associations: [{ ...link, strength: 2 }] },
        { associations: [{ ...link, reason: 'unsupported' }] },
        { ...request, idempotency_key: 'bad' },
        { idempotency_key: MEMORY_ID },
        { ...request, supersedes_memory_id: MEMORY_ID },
        { ...request, supersede_relation: 'INVALIDATED_BY' },
        { ...request, supersede_reason: 'old' },
        { content: undefined, memories: [request] },
        { content: undefined, associations: [link], memories: [{ content: 'test' }] },
        { content: undefined, memories: [{ content: 'test', idempotency_key: MEMORY_ID }] },
      ])('rejects invalid input %j before writing', async (args) => {
        await expect(
          client.storeMemory({ content: 'Fix', ...args } as StoreMemoryArgs)
        ).rejects.toThrow('store_memory:');
        expect(mockFetch).not.toHaveBeenCalled();
      });

      it.each([
        { memory_id: NEW_MEMORY_ID },
        { id: NEW_MEMORY_ID },
        { response: { memory_id: NEW_MEMORY_ID } },
        { memory_id: NEW_MEMORY_ID, associations: associations.slice(0, 1) },
        {
          memory_id: NEW_MEMORY_ID,
          associations: [{ ...associations[0], memory1_id: NEW_MEMORY_ID }, associations[1]],
        },
      ])('preserves the memory ID if the service did not confirm the links', async (response) => {
        mockFetch.mockResolvedValueOnce(Response.json(response));
        await expect(client.storeMemory(request)).rejects.toThrow(NEW_MEMORY_ID);
        expect(mockFetch).toHaveBeenCalledTimes(1);
      });

      it('does not retry a server error on an unkeyed store', async () => {
        mockFetch.mockResolvedValueOnce(
          Response.json({ message: 'Temporary error' }, { status: 503 })
        );
        await expect(
          client.storeMemory({ content: request.content, associations: request.associations })
        ).rejects.toThrow('Temporary error');
        expect(mockFetch).toHaveBeenCalledTimes(1);
      });

      it.each([
        ['a server error', () => Promise.resolve(Response.json({}, { status: 503 })), 503],
        ['a lost connection', () => Promise.reject(new Error('Connection lost')), undefined],
      ])('marks a linked store as outcome unknown after %s', async (_case, respond, status) => {
        mockFetch.mockImplementationOnce(respond);
        const error = await client.storeMemory(request).catch((e: unknown) => e);
        expect(error).toMatchObject({ outcomeUnknown: true });
        expect((error as { status?: number }).status).toBe(status);
      });

      it('never retries automatically after an ambiguous failure, even with a key', async () => {
        mockFetch.mockRejectedValueOnce(new Error('Connection lost'));
        await expect(client.storeMemory(request)).rejects.toThrow(
          /Connection lost.*ranked miss does not prove failure.*original key/
        );
        expect(mockFetch).toHaveBeenCalledTimes(1);
      });
    });

    it('should include metadata when provided', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ memory_id: 'mem-456' }),
      } as any);

      await client.storeMemory({
        content: 'Test',
        metadata: { source: 'test', custom: 'value' },
      });

      const callArgs = mockFetch.mock.calls[0];
      const body = JSON.parse(callArgs[1]?.body as string);
      expect(body.metadata).toEqual({ source: 'test', custom: 'value' });
    });

    it('should throw on HTTP error', async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 500,
        json: async () => ({ message: 'Server error' }),
      } as any);

      await expect(client.storeMemory({ content: 'Test' })).rejects.toThrow('Server error');
    });

    it('should supersede an existing memory by storing replacement, patching old state, and associating old to new', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            memory: {
              id: OLD_MEMORY_ID,
              content: 'Old memory',
              metadata: { source: 'test', existing: true },
            },
          }),
        } as any)
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ memory_id: NEW_MEMORY_ID, message: 'Memory stored' }),
        } as any)
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ memory_id: OLD_MEMORY_ID, message: 'Updated' }),
        } as any)
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ message: 'Association created' }),
        } as any);

      const result = await client.storeMemory({
        content: 'Corrected memory',
        tags: ['project-x', 'correction'],
        metadata: { source: 'replacement' },
        supersedes_memory_id: OLD_MEMORY_ID,
        supersede_reason: 'FAMA stale fact correction',
      });

      expect(result.memory_id).toBe(NEW_MEMORY_ID);
      expect(result.superseded_memory_id).toBe(OLD_MEMORY_ID);
      expect(result.association_created).toBe(true);

      const fetchOldCall = mockFetch.mock.calls[0];
      expect(fetchOldCall[0]).toBe(`http://localhost:8001/memory/${OLD_MEMORY_ID}`);
      expect(fetchOldCall[1]?.method).toBe('GET');

      const storeCall = mockFetch.mock.calls[1];
      expect(storeCall[0]).toBe('http://localhost:8001/memory');
      expect(JSON.parse(storeCall[1]?.body as string)).toMatchObject({
        content: 'Corrected memory',
        tags: ['project-x', 'correction'],
        metadata: { source: 'replacement' },
      });

      const patchCall = mockFetch.mock.calls[2];
      expect(patchCall[0]).toBe(`http://localhost:8001/memory/${OLD_MEMORY_ID}`);
      expect(patchCall[1]?.method).toBe('PATCH');
      const patchBody = JSON.parse(patchCall[1]?.body as string);
      expect(patchBody.t_invalid).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(patchBody.metadata).toEqual({
        source: 'test',
        existing: true,
        deprecated: true,
        superseded_by: NEW_MEMORY_ID,
        supersede_relation: 'INVALIDATED_BY',
        supersede_reason: 'FAMA stale fact correction',
      });

      const associateCall = mockFetch.mock.calls[3];
      expect(associateCall[0]).toBe('http://localhost:8001/associate');
      expect(JSON.parse(associateCall[1]?.body as string)).toEqual({
        memory1_id: OLD_MEMORY_ID,
        memory2_id: NEW_MEMORY_ID,
        type: 'INVALIDATED_BY',
        strength: 0.9,
      });
    });

    it('should support EVOLVED_INTO as a supersede relation', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ memory: { id: OLD_MEMORY_ID, metadata: {} } }),
        } as any)
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ memory_id: NEW_MEMORY_ID }),
        } as any)
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ memory_id: OLD_MEMORY_ID }),
        } as any)
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ message: 'Association created' }),
        } as any);

      await client.storeMemory({
        content: 'Updated concept memory',
        supersedes_memory_id: OLD_MEMORY_ID,
        supersede_relation: 'EVOLVED_INTO',
      });

      const associateBody = JSON.parse(mockFetch.mock.calls[3][1]?.body as string);
      expect(associateBody.type).toBe('EVOLVED_INTO');
    });

    it('should prevalidate superseded memory before storing a replacement', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({ message: 'Not found' }),
      } as any);

      await expect(
        client.storeMemory({
          content: 'Corrected memory',
          supersedes_memory_id: MISSING_MEMORY_ID,
        })
      ).rejects.toThrow(`store_memory: superseded memory not found: ${MISSING_MEMORY_ID}`);

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch.mock.calls[0][0]).toBe(`http://localhost:8001/memory/${MISSING_MEMORY_ID}`);
    });

    it('should report patch failures and clean up the replacement before old memory is updated', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ memory: { id: OLD_MEMORY_ID, metadata: {} } }),
        } as any)
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ memory_id: NEW_MEMORY_ID }),
        } as any)
        .mockResolvedValueOnce({
          ok: false,
          status: 400,
          json: async () => ({ message: 'Patch failed' }),
        } as any)
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ memory_id: NEW_MEMORY_ID, message: 'Deleted' }),
        } as any);

      await expect(
        client.storeMemory({
          content: 'Corrected memory',
          supersedes_memory_id: OLD_MEMORY_ID,
        })
      ).rejects.toThrow(
        /old_memory_updated=false, association_created=false; replacement cleanup succeeded.*Patch failed/
      );

      expect(mockFetch).toHaveBeenCalledTimes(4);
      expect(mockFetch.mock.calls[3][0]).toBe(`http://localhost:8001/memory/${NEW_MEMORY_ID}`);
      expect(mockFetch.mock.calls[3][1]?.method).toBe('DELETE');
    });

    it('should report association failures without deleting a replacement linked from the old memory', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ memory: { id: OLD_MEMORY_ID, metadata: {} } }),
        } as any)
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ memory_id: NEW_MEMORY_ID }),
        } as any)
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ memory_id: OLD_MEMORY_ID, message: 'Updated' }),
        } as any)
        .mockResolvedValueOnce({
          ok: false,
          status: 400,
          json: async () => ({ message: 'Association failed' }),
        } as any);

      await expect(
        client.storeMemory({
          content: 'Corrected memory',
          supersedes_memory_id: OLD_MEMORY_ID,
        })
      ).rejects.toThrow(
        /old_memory_updated=true, association_created=false; replacement cleanup not attempted.*Association failed/
      );

      expect(mockFetch).toHaveBeenCalledTimes(4);
      expect(mockFetch.mock.calls.map((call) => call[1]?.method)).not.toContain('DELETE');
    });
  });

  describe('recallMemory', () => {
    it('should recall with query', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          results: [
            {
              id: 'mem-1',
              match_type: 'semantic',
              score: 0.95,
              memory: { content: 'Recalled content', tags: ['test'] },
            },
          ],
          count: 1,
        }),
      } as any);

      const result = await client.recallMemory({ query: 'test query' });

      expect(result.count).toBe(1);
      expect(result.results[0].id).toBe('mem-1');
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining('recall?query=test+query'),
        expect.any(Object)
      );
    });

    it('should normalize relations into a single field and never fabricate related_to', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          results: [
            {
              id: 'mem-1',
              match_type: 'semantic',
              score: 0.95,
              relations: [{ memory: { id: 'rel-1' }, type: 'REINFORCES', strength: 0.8 }],
              memory: { content: 'Recalled content', tags: ['test'] },
            },
          ],
          count: 1,
        }),
      } as any);

      const result = await client.recallMemory({ query: 'test query' });

      expect(result.results[0].relations).toHaveLength(1);
      expect(result.results[0]).not.toHaveProperty('related_to');
    });

    it('should fall back to related_to when the server sends only related_to', async () => {
      const related = [{ memory: { id: 'rel-2' }, type: 'RELATES_TO', strength: 0.5 }];
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          results: [
            {
              id: 'mem-1',
              match_type: 'semantic',
              score: 0.95,
              related_to: related,
              memory: { content: 'Recalled content', tags: ['test'] },
            },
          ],
          count: 1,
        }),
      } as any);

      const result = await client.recallMemory({ query: 'test query' });

      expect(result.results[0].relations).toEqual(related);
      expect(result.results[0]).not.toHaveProperty('related_to');
    });

    it('should map the memory summary when the server provides one', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          results: [
            {
              id: 'mem-1',
              match_type: 'semantic',
              score: 0.95,
              memory: {
                content: 'Recalled content',
                summary: 'Short standalone summary.',
                tags: ['test'],
              },
            },
          ],
          count: 1,
        }),
      } as any);

      const result = await client.recallMemory({ query: 'test query' });

      expect(result.results[0].memory.summary).toBe('Short standalone summary.');
    });

    it('should support multiple queries', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ results: [], count: 0 }),
      } as any);

      await client.recallMemory({ queries: ['query1', 'query2'] });

      const url = mockFetch.mock.calls[0][0] as string;
      expect(url).toContain('queries=query1');
      expect(url).toContain('queries=query2');
    });

    it('should support tags filtering', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ results: [], count: 0 }),
      } as any);

      await client.recallMemory({ tags: ['project-x', 'bug-fix'], tag_mode: 'all' });

      const url = mockFetch.mock.calls[0][0] as string;
      expect(url).toContain('tags=project-x');
      expect(url).toContain('tags=bug-fix');
      expect(url).toContain('tag_mode=all');
    });

    it('should support time query', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ results: [], count: 0 }),
      } as any);

      await client.recallMemory({ time_query: 'last 7 days' });

      const url = mockFetch.mock.calls[0][0] as string;
      expect(url).toContain('time_query=last+7+days');
    });

    it('should support graph expansion options', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ results: [], count: 0 }),
      } as any);

      await client.recallMemory({
        query: 'test',
        expand_entities: true,
        expand_relations: true,
        auto_decompose: true,
      });

      const url = mockFetch.mock.calls[0][0] as string;
      expect(url).toContain('expand_entities=true');
      expect(url).toContain('expand_relations=true');
      expect(url).toContain('auto_decompose=true');
    });

    it('should forward current-state recall flags', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ results: [], count: 0 }),
      } as any);

      await client.recallMemory({
        query: 'stale correction',
        current_only: false,
        state_debug: true,
      });

      const url = mockFetch.mock.calls[0][0] as string;
      expect(url).toContain('current_only=false');
      expect(url).toContain('state_debug=true');
    });

    it('should forward recall state, scope fallback, recency, and score filter params', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ results: [], count: 0 }),
      } as any);

      await client.recallMemory({
        query: 'latest scoped memory',
        state_mode: 'history',
        recency_bias: 'auto',
        scope_fallback: true,
        expand_relations: true,
        expand_respect_tags: true,
        min_score: 0.25,
        adaptive_floor: false,
      } as any);

      const url = mockFetch.mock.calls[0][0] as string;
      expect(url).toContain('state_mode=history');
      expect(url).toContain('recency_bias=auto');
      expect(url).toContain('scope_fallback=true');
      expect(url).toContain('expand_respect_tags=true');
      expect(url).toContain('min_score=0.25');
      expect(url).toContain('adaptive_floor=false');
    });

    it('should preserve recall diagnostics and per-result scope metadata', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          results: [
            {
              id: 'mem-1',
              match_type: 'semantic',
              score: 0.95,
              deduped_from: ['older-duplicate'],
              outside_tag_scope: true,
              jit_enriched: true,
              state_replaces: 'suppressed-memory',
              memory: {
                content: 'Recalled content',
                tags: ['test'],
                last_accessed: '2026-06-19T09:00:00Z',
              },
            },
          ],
          count: 1,
          state_mode: 'history',
          tag_scope: { filtered: true, pool_size_hint: 12, gated_low_evidence: 2 },
          scope_fallback: true,
          recency_bias: 'on',
          score_filter: { min_score: 0.2, adaptive_floor: 0.4, filtered_count: 3 },
          query_time_ms: 42.5,
          vector_search: { enabled: true, matched: true },
          exclude_tags: ['archived'],
          jit_enriched_count: 1,
          entities: [{ slug: 'automem', identity: 'AutoMem memory service' }],
          queries: ['q1', 'q2'],
        }),
      } as any);

      const result = await client.recallMemory({ query: 'test query' });

      expect(result).toMatchObject({
        state_mode: 'history',
        tag_scope: { filtered: true, pool_size_hint: 12, gated_low_evidence: 2 },
        scope_fallback: true,
        recency_bias: 'on',
        score_filter: { min_score: 0.2, adaptive_floor: 0.4, filtered_count: 3 },
        query_time_ms: 42.5,
        vector_search: { enabled: true, matched: true },
        exclude_tags: ['archived'],
        jit_enriched_count: 1,
        entities: [{ slug: 'automem', identity: 'AutoMem memory service' }],
        queries: ['q1', 'q2'],
      });
      expect(result.results[0]).toMatchObject({
        deduped_from: ['older-duplicate'],
        outside_tag_scope: true,
        jit_enriched: true,
        state_replaces: 'suppressed-memory',
        memory: { last_accessed: '2026-06-19T09:00:00Z' },
      });
    });

    it('should keep memory state fields on every path and drop null ones', async () => {
      const id = '67c0f41f-3818-48fd-8dac-af659cbb2a4f';
      const superseded = {
        id,
        content: 'Old fact',
        t_valid: '2026-05-01T00:00:00+00:00',
        t_invalid: '2026-06-01T00:00:00+00:00',
        archived: true,
      };
      const current = { id, content: 'Fact', t_valid: '2026-05-01T00:00:00+00:00' };
      const nulls = { id, content: 'Fact', t_invalid: null, archived: null };
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            results: [
              { id, score: 0.9, memory: superseded },
              { id, score: 0.8, memory: nulls },
            ],
            count: 2,
          }),
        } as any)
        .mockResolvedValueOnce({ ok: true, json: async () => ({ memory: superseded }) } as any)
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ memories: [current, nulls], count: 2, has_more: false }),
        } as any);

      const ranked = await client.recallMemory({ query: 'old fact', current_only: false });
      const fetched = await client.recallMemory({ memory_id: id });
      const listed = await client.recallMemory({ tags: ['x'], exhaustive: true });

      const state = (memory: Record<string, unknown>) => ({
        t_valid: memory.t_valid,
        t_invalid: memory.t_invalid,
        archived: memory.archived,
      });
      expect(state(ranked.results[0].memory)).toEqual({
        t_valid: '2026-05-01T00:00:00+00:00',
        t_invalid: '2026-06-01T00:00:00+00:00',
        archived: true,
      });
      expect(state(fetched.results[0].memory)).toEqual(state(ranked.results[0].memory));
      expect(state(listed.results[0].memory)).toEqual({
        t_valid: '2026-05-01T00:00:00+00:00',
        t_invalid: undefined,
        archived: undefined,
      });
      for (const memory of [ranked.results[1].memory, listed.results[1].memory]) {
        expect(memory).not.toHaveProperty('t_invalid');
        expect(memory).not.toHaveProperty('archived');
      }
    });

    it('should support expansion filtering', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ results: [], count: 0 }),
      } as any);

      await client.recallMemory({
        query: 'test',
        expand_relations: true,
        expand_min_importance: 0.5,
        expand_min_strength: 0.3,
      });

      const url = mockFetch.mock.calls[0][0] as string;
      expect(url).toContain('expand_relations=true');
      expect(url).toContain('expand_min_importance=0.5');
      expect(url).toContain('expand_min_strength=0.3');
    });

    it('should support context hints', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ results: [], count: 0 }),
      } as any);

      await client.recallMemory({
        query: 'patterns',
        language: 'typescript',
        context: 'coding-style',
        context_types: ['Style', 'Pattern'],
      });

      const url = mockFetch.mock.calls[0][0] as string;
      expect(url).toContain('language=typescript');
      expect(url).toContain('context=coding-style');
      expect(url).toContain('context_types=Style');
      expect(url).toContain('context_types=Pattern');
    });

    it('should reject offset in ranked mode instead of forwarding it', async () => {
      // /recall never reads offset, so a second "page" would repeat the first.
      await expect(client.recallMemory({ query: 'auth', offset: 5 })).rejects.toThrow(
        '`offset` only pages enumeration mode'
      );
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('should accept offset 0 in ranked mode without forwarding it', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ results: [], count: 0 }),
      } as any);

      await client.recallMemory({ query: 'auth', offset: 0 });

      const url = mockFetch.mock.calls[0][0] as string;
      expect(url).not.toContain('offset');
    });
  });

  describe('recallMemory — ID fetch mode', () => {
    it('should route memory_id to GET /memory/{id}', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          status: 'success',
          memory: { id: MEMORY_ID, content: 'hello', tags: ['x'], importance: 0.7 },
        }),
      } as any);

      const result = await client.recallMemory({ memory_id: MEMORY_ID });

      expect(mockFetch.mock.calls[0][0]).toBe(`http://localhost:8001/memory/${MEMORY_ID}`);
      expect(mockFetch.mock.calls[0][1]?.method).toBe('GET');
      expect(result.mode).toBe('id_fetch');
      expect(result.count).toBe(1);
      expect(result.results[0].memory.memory_id).toBe(MEMORY_ID);
      expect(result.results[0].memory.content).toBe('hello');
    });

    it('should ignore other params when memory_id is set', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ memory: { id: MEMORY_ID, content: 'x' } }),
      } as any);

      await client.recallMemory({ memory_id: MEMORY_ID, query: 'should be ignored', tags: ['x'] });

      const url = mockFetch.mock.calls[0][0] as string;
      expect(url).toBe(`http://localhost:8001/memory/${MEMORY_ID}`);
      expect(url).not.toContain('query=');
      expect(url).not.toContain('tags=');
    });
  });

  describe('recallMemory — enumeration mode', () => {
    it('should route exhaustive+tags to GET /memory/by-tag', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          status: 'success',
          tags: ['benchmark'],
          count: 2,
          limit: 20,
          offset: 0,
          has_more: false,
          memories: [
            { id: 'mem-1', content: 'A', tags: ['benchmark'] },
            { id: 'mem-2', content: 'B', tags: ['benchmark'] },
          ],
        }),
      } as any);

      const result = await client.recallMemory({ tags: ['benchmark'], exhaustive: true });

      const url = mockFetch.mock.calls[0][0] as string;
      expect(url).toContain('memory/by-tag');
      expect(url).toContain('tags=benchmark');
      expect(result.mode).toBe('enumeration');
      expect(result.count).toBe(2);
      expect(result.has_more).toBe(false);
      expect(result.limit).toBe(20);
      expect(result.offset).toBe(0);
      expect(result.results).toHaveLength(2);
    });

    it('should pass through limit and offset, clamping limit at 200', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ memories: [], count: 0, limit: 200, offset: 100, has_more: false }),
      } as any);

      await client.recallMemory({
        tags: ['x'],
        exhaustive: true,
        limit: 9999,
        offset: 100,
      });

      const url = mockFetch.mock.calls[0][0] as string;
      expect(url).toContain('limit=200');
      expect(url).toContain('offset=100');
    });

    it('should reject exhaustive without tags', async () => {
      await expect(client.recallMemory({ exhaustive: true } as any)).rejects.toThrow(
        'non-empty `tags`'
      );
    });

    it('should reject exhaustive + tag_match=prefix', async () => {
      await expect(
        client.recallMemory({
          tags: ['x'],
          exhaustive: true,
          tag_match: 'prefix',
        } as any)
      ).rejects.toThrow('exact tag matching');
    });

    it('should reject exhaustive + tag_mode=all', async () => {
      await expect(
        client.recallMemory({ tags: ['x'], exhaustive: true, tag_mode: 'all' } as any)
      ).rejects.toThrow('any-of tag matching');
    });

    it('should reject exhaustive combined with ranked-only params (e.g., time_query)', async () => {
      await expect(
        client.recallMemory({
          tags: ['x'],
          exhaustive: true,
          time_query: 'last 7 days',
        } as any)
      ).rejects.toThrow(/Remove ranked-only param\(s\): time_query/);
    });

    it('should reject exhaustive combined with multiple ranked-only params at once', async () => {
      await expect(
        client.recallMemory({
          tags: ['x'],
          exhaustive: true,
          query: 'foo',
          exclude_tags: ['y'],
          expand_relations: true,
        } as any)
      ).rejects.toThrow(/query.*exclude_tags.*expand_relations/);
    });

    it('should reject exhaustive combined with new ranked-only recall params', async () => {
      await expect(
        client.recallMemory({
          tags: ['x'],
          exhaustive: true,
          state_mode: 'history',
          recency_bias: 'auto',
          scope_fallback: true,
          expand_respect_tags: true,
          min_score: 0.2,
          adaptive_floor: false,
        } as any)
      ).rejects.toThrow(
        /state_mode.*recency_bias.*scope_fallback.*expand_respect_tags.*min_score.*adaptive_floor/
      );
    });

    it('should reject exhaustive combined with context hints and per_query_limit', async () => {
      // GET /memory/by-tag reads only tags, limit and offset, so these would be ignored.
      await expect(
        client.recallMemory({
          tags: ['x'],
          exhaustive: true,
          context: 'coding-style',
          language: 'typescript',
          active_path: 'src/auth.ts',
          context_tags: ['style'],
          context_types: ['Style'],
          priority_ids: ['67c0f41f-3818-48fd-8dac-af659cbb2a4f'],
          per_query_limit: 3,
        })
      ).rejects.toThrow(
        /Remove ranked-only param\(s\): context, language, active_path, context_tags, context_types, priority_ids, per_query_limit\./
      );
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('should accept exhaustive + format (format is allowed in enumeration mode)', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ memories: [], count: 0, has_more: false }),
      } as any);

      await expect(
        client.recallMemory({ tags: ['x'], exhaustive: true, format: 'detailed' } as any)
      ).resolves.toBeDefined();
    });
  });

  describe('recallMemory — exclude_tags', () => {
    it('should emit exclude_tags as repeated query params', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ results: [], count: 0 }),
      } as any);

      await client.recallMemory({
        query: 'auth',
        exclude_tags: ['deprecated', 'archived'],
      });

      const url = mockFetch.mock.calls[0][0] as string;
      expect(url).toContain('exclude_tags=deprecated');
      expect(url).toContain('exclude_tags=archived');
    });
  });

  describe('storeMemory — batch mode', () => {
    it('should route memories[] to POST /memory/batch', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          status: 'success',
          stored: 2,
          memory_ids: ['m1', 'm2'],
        }),
      } as any);

      const result = await client.storeMemory({
        memories: [
          { content: 'one', tags: ['x'] },
          { content: 'two', tags: ['x'] },
        ],
      });

      const callArgs = mockFetch.mock.calls[0];
      const url = callArgs[0] as string;
      expect(url).toBe('http://localhost:8001/memory/batch');
      expect(callArgs[1]?.method).toBe('POST');
      const body = JSON.parse(callArgs[1]?.body as string);
      expect(body.memories).toHaveLength(2);
      expect(body.memories[0].content).toBe('one');
      expect(result.stored).toBe(2);
      expect(result.memory_ids).toEqual(['m1', 'm2']);
    });

    it('should reject empty memories array', async () => {
      await expect(client.storeMemory({ memories: [] } as any)).rejects.toThrow(
        'at least one item'
      );
    });

    it('should reject memories array exceeding 500 items', async () => {
      const big = Array.from({ length: 501 }, (_, i) => ({ content: `item ${i}` }));
      await expect(client.storeMemory({ memories: big } as any)).rejects.toThrow('exceeds max 500');
    });

    it('should reject items with disallowed fields (id, embedding, t_valid, t_invalid)', async () => {
      await expect(
        client.storeMemory({
          memories: [{ content: 'x', t_valid: '2026-01-01T00:00:00Z' } as any],
        } as any)
      ).rejects.toThrow('not allowed in batch mode');
      await expect(
        client.storeMemory({ memories: [{ content: 'x', id: 'custom-id' } as any] } as any)
      ).rejects.toThrow('not allowed in batch mode');
      await expect(
        client.storeMemory({ memories: [{ content: 'x', embedding: [0.1, 0.2] } as any] } as any)
      ).rejects.toThrow('not allowed in batch mode');
    });

    it('should reject items with empty content', async () => {
      await expect(client.storeMemory({ memories: [{ content: '   ' }] } as any)).rejects.toThrow(
        'content is required'
      );
    });

    it('should reject XOR collision (content + memories)', async () => {
      await expect(
        client.storeMemory({ content: 'single', memories: [{ content: 'one' }] } as any)
      ).rejects.toThrow('Remove top-level single-mode field(s): content');
    });

    it('should reject shared top-level fields in batch mode instead of dropping them', async () => {
      await expect(
        client.storeMemory({
          tags: ['import'],
          importance: 0.8,
          memories: [{ content: 'one' }],
        } as any)
      ).rejects.toThrow('Remove top-level single-mode field(s): tags, importance');
    });

    it('should reject supersede fields in batch mode', async () => {
      await expect(
        client.storeMemory({
          memories: [{ content: 'one' }],
          supersedes_memory_id: OLD_MEMORY_ID,
        } as any)
      ).rejects.toThrow('Remove top-level single-mode field(s): supersedes_memory_id');
    });
  });

  describe('associateMemories', () => {
    it('should create association', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ message: 'Association created' }),
      } as any);

      const result = await client.associateMemories({
        memory1_id: 'mem-1',
        memory2_id: 'mem-2',
        type: 'RELATES_TO',
        strength: 0.9,
      });

      expect(result.success).toBe(true);
      const callArgs = mockFetch.mock.calls[0];
      const body = JSON.parse(callArgs[1]?.body as string);
      expect(body.type).toBe('RELATES_TO');
      expect(body.strength).toBe(0.9);
    });

    it('should preserve relation-specific properties in single mode', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ message: 'Association created' }),
      } as any);

      await client.associateMemories({
        memory1_id: 'mem-1',
        memory2_id: 'mem-2',
        type: 'CONTRADICTS',
        strength: 0.8,
        reason: 'New evidence replaced the older claim',
        resolution: 'Prefer the newer decision',
      } as any);

      const body = JSON.parse(mockFetch.mock.calls[0][1]?.body as string);
      expect(body).toMatchObject({
        type: 'CONTRADICTS',
        reason: 'New evidence replaced the older claim',
        resolution: 'Prefer the newer decision',
      });
    });

    it('should create associations in batch mode', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({
          status: 'success',
          created_count: 2,
          failed_count: 0,
          succeeded: [
            { memory1_id: 'mem-1', memory2_id: 'mem-2', type: 'RELATES_TO', strength: 0.9 },
            { memory1_id: 'mem-2', memory2_id: 'mem-3', type: 'REINFORCES', strength: 0.8 },
          ],
          failed: [],
          summary: 'Created 2 associations.',
        }),
      } as any);

      const result = await client.associateMemories({
        associations: [
          { memory1_id: 'mem-1', memory2_id: 'mem-2', type: 'RELATES_TO', strength: 0.9 },
          {
            memory1_id: 'mem-2',
            memory2_id: 'mem-3',
            type: 'REINFORCES',
            strength: 0.8,
            observations: ['kept previous workaround relevant'],
          },
        ],
      } as any);

      const callArgs = mockFetch.mock.calls[0];
      const body = JSON.parse(callArgs[1]?.body as string);
      expect(body.associations).toHaveLength(2);
      expect(body.associations[1]).toMatchObject({
        type: 'REINFORCES',
        observations: ['kept previous workaround relevant'],
      });
      expect(result).toMatchObject({
        success: true,
        created_count: 2,
        failed_count: 0,
        summary: 'Created 2 associations.',
      });
    });

    it('should explain a pre-0.16.0 service rejecting batch mode', async () => {
      // An older service ignores `associations` and validates the payload as a single
      // association, so it reports the very fields the client did send in every item.
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: async () => ({
          code: 400,
          message: "'memory1_id' and 'memory2_id' are required",
          status: 'error',
        }),
      } as any);

      const promise = client.associateMemories({
        associations: [
          { memory1_id: 'mem-1', memory2_id: 'mem-2', type: 'RELATES_TO', strength: 0.9 },
        ],
      } as any);

      await expect(promise).rejects.toThrow(/requires AutoMem 0\.16\.0 or newer/);
      await expect(promise).rejects.toThrow(/one per call/);
      // The service's own wording is preserved so the failure stays greppable.
      await expect(promise).rejects.toThrow(/'memory1_id' and 'memory2_id' are required/);
    });

    it('should not rewrite unrelated batch association failures', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
        json: async () => ({ message: 'Unauthorized' }),
      } as any);

      await expect(
        client.associateMemories({
          associations: [
            { memory1_id: 'mem-1', memory2_id: 'mem-2', type: 'RELATES_TO', strength: 0.9 },
          ],
        } as any)
      ).rejects.toThrow(/Unauthorized/);
    });

    it('should return partial batch association results for 207 responses', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 207,
        json: async () => ({
          status: 'partial_success',
          created_count: 1,
          failed_count: 1,
          succeeded: [
            { memory1_id: 'mem-1', memory2_id: 'mem-2', type: 'RELATES_TO', strength: 0.9 },
          ],
          failed: [
            {
              index: 1,
              association: {
                memory1_id: 'missing',
                memory2_id: 'mem-3',
                type: 'REINFORCES',
                strength: 0.8,
              },
              error: 'memory not found',
            },
          ],
          summary: 'Created 1 association; 1 failed.',
        }),
      } as any);

      const result = await client.associateMemories({
        associations: [
          { memory1_id: 'mem-1', memory2_id: 'mem-2', type: 'RELATES_TO', strength: 0.9 },
          { memory1_id: 'missing', memory2_id: 'mem-3', type: 'REINFORCES', strength: 0.8 },
        ],
      } as any);

      expect(result).toMatchObject({
        success: false,
        created_count: 1,
        failed_count: 1,
        summary: 'Created 1 association; 1 failed.',
      });
      expect(result.failed).toHaveLength(1);
    });

    it('should reject batch associations combined with top-level relation props', async () => {
      await expect(
        client.associateMemories({
          associations: [
            { memory1_id: 'mem-1', memory2_id: 'mem-2', type: 'RELATES_TO', strength: 0.9 },
          ],
          reason: 'would otherwise be ignored',
        } as any)
      ).rejects.toThrow('Remove top-level single-mode field(s): reason');
    });
  });

  describe('updateMemory', () => {
    it('should update memory fields', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ memory_id: MEMORY_ID, message: 'Updated' }),
      } as any);

      const result = await client.updateMemory({
        memory_id: MEMORY_ID,
        importance: 0.95,
        tags: ['updated', 'tag'],
      });

      expect(result.memory_id).toBe(MEMORY_ID);
      expect(mockFetch).toHaveBeenCalledWith(
        `http://localhost:8001/memory/${MEMORY_ID}`,
        expect.objectContaining({ method: 'PATCH' })
      );
    });

    it('should URL-encode accepted UUID spellings when patching', async () => {
      const braced = `{${MEMORY_ID}}`;
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ memory_id: braced, message: 'Updated' }),
      } as any);

      const result = await client.updateMemory({
        memory_id: braced,
        importance: 0.95,
      });

      expect(result.memory_id).toBe(braced);
      expect(mockFetch).toHaveBeenCalledWith(
        `http://localhost:8001/memory/%7B${MEMORY_ID}%7D`,
        expect.objectContaining({ method: 'PATCH' })
      );
    });

    it('should throw if memory_id missing', async () => {
      await expect(client.updateMemory({} as any)).rejects.toThrow('memory_id is required');
    });
  });

  describe('deleteMemory', () => {
    it('should delete memory', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ memory_id: MEMORY_ID, message: 'Deleted' }),
      } as any);

      const result = await client.deleteMemory({ memory_id: MEMORY_ID });

      expect(result.memory_id).toBe(MEMORY_ID);
      expect(mockFetch).toHaveBeenCalledWith(
        `http://localhost:8001/memory/${MEMORY_ID}`,
        expect.objectContaining({ method: 'DELETE' })
      );
    });

    it('should throw if neither memory_id nor tags provided', async () => {
      await expect(client.deleteMemory({} as any)).rejects.toThrow(
        '`memory_id` or `tags` is required'
      );
    });

    it('should bulk-delete by tag and emit no limit/offset on DELETE', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ status: 'success', tags: ['benchmark'], deleted_count: 42 }),
      } as any);

      const result = await client.deleteMemory({ tags: ['benchmark'] });

      expect(result.deleted_count).toBe(42);
      expect(result.tags).toEqual(['benchmark']);
      const url = mockFetch.mock.calls[0][0] as string;
      expect(url).toBe('http://localhost:8001/memory/by-tag?tags=benchmark');
      expect(url).not.toContain('limit=');
      expect(url).not.toContain('offset=');
      expect(mockFetch.mock.calls[0][1]?.method).toBe('DELETE');
    });

    it('should reject when both memory_id and tags are passed', async () => {
      await expect(client.deleteMemory({ memory_id: 'mem-1', tags: ['x'] } as any)).rejects.toThrow(
        'not both'
      );
    });

    it('should reject when tags contains only whitespace entries (treated as no input)', async () => {
      await expect(client.deleteMemory({ tags: ['', '  '] } as any)).rejects.toThrow(
        '`memory_id` or `tags` is required'
      );
    });
  });

  describe('memory id validation', () => {
    // Ids go into the URL path, so one the API would reject can reach another route
    // first: "by-tag" hits GET/DELETE /memory/by-tag and ".." normalizes to "/".
    const routeShaped = [
      '67c0f41f',
      'by-tag',
      '..',
      `${'a'.repeat(30)}..`,
      `${'a'.repeat(31)}/`,
      `${'a'.repeat(15)}__${'a'.repeat(15)}`,
      `\x1c${'a'.repeat(31)}`,
      // A radix prefix needs a zero: a Unicode one before x is not one.
      `\u0661x${'a'.repeat(30)}`,
    ];

    it('refuses ids uuid.UUID() rejects before any request, in every path', async () => {
      for (const memoryId of routeShaped) {
        await expect(client.recallMemory({ memory_id: memoryId }), memoryId).rejects.toThrow(
          'memory_id must be a valid UUID'
        );
        await expect(client.updateMemory({ memory_id: memoryId, importance: 0.5 })).rejects.toThrow(
          'memory_id must be a valid UUID'
        );
        await expect(client.deleteMemory({ memory_id: memoryId })).rejects.toThrow(
          'memory_id must be a valid UUID'
        );
        await expect(
          client.storeMemory({ content: 'replacement', supersedes_memory_id: memoryId })
        ).rejects.toThrow('memory_id must be a valid UUID');
      }
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('forwards every spelling uuid.UUID() accepts, URL-encoded', async () => {
      // uuid.UUID() strips urn:uuid: and braces, drops hyphens, then parses with
      // int(s, 16), which also takes a 0x prefix, single underscores between digits,
      // padding whitespace and any Unicode decimal digit.
      const spellings = [
        MEMORY_ID,
        `{${MEMORY_ID}}`,
        `urn:uuid:${MEMORY_ID}`,
        MEMORY_ID.replaceAll('-', ''),
        MEMORY_ID.toUpperCase(),
        `0x${'a'.repeat(30)}`,
        `${'a'.repeat(16)}_${'a'.repeat(15)}`,
        `{ ${'a'.repeat(30)} }`,
        `\u0661${'a'.repeat(31)}`,
        // int() reads Unicode digits as ASCII first, so a Unicode zero starts a prefix.
        `\u0660x${'a'.repeat(30)}`,
        `\u{1D7CE}X_${'a'.repeat(29)}`,
      ];
      for (const memoryId of spellings) {
        mockFetch.mockResolvedValueOnce({
          ok: true,
          json: async () => ({ memory: { id: memoryId, content: 'x' } }),
        } as any);
        const result = await client.recallMemory({ memory_id: memoryId });
        expect(result.count, memoryId).toBe(1);
      }
      expect(mockFetch.mock.calls.map((call) => call[0])).toEqual(
        spellings.map((memoryId) => `http://localhost:8001/memory/${encodeURIComponent(memoryId)}`)
      );
    });

    it('matches uuid.UUID() on the length check, which counts code points', () => {
      expect(isUuidAcceptedByApi('a'.repeat(32))).toBe(true);
      expect(isUuidAcceptedByApi('a'.repeat(31))).toBe(false);
      expect(isUuidAcceptedByApi('a'.repeat(33))).toBe(false);
      // An astral digit is one code point, as in Python, though two UTF-16 units.
      expect(isUuidAcceptedByApi(`\u{1D7CE}${'a'.repeat(31)}`)).toBe(true);
    });
  });

  describe('checkHealth', () => {
    it('reports an older MCP bridge as an error instead of a false green', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          status: 'healthy',
          transports: ['streamable-http', 'sse'],
          endpoints: { streamableHttp: '/mcp', sse: '/mcp/sse' },
          upstream: 'https://automem.example',
        }),
      } as any);

      const result = await client.checkHealth();

      expect(result.status).toBe('error');
      expect(result.error).toContain('MCP bridge');
      expect(result.error).toContain('AutoMem API base URL');
    });

    it('should return healthy status', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          status: 'healthy',
          falkordb: { status: 'connected' },
          qdrant: { status: 'connected' },
        }),
      } as any);

      const result = await client.checkHealth();

      expect(result.status).toBe('healthy');
      expect(result.backend).toBe('automem');
    });

    it('should preserve degraded service health diagnostics', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          status: 'degraded',
          falkordb: {
            status: 'connected',
            latency_ms: 4,
          },
          qdrant: {
            status: 'disconnected',
            error: 'connection refused',
          },
          memory_count: 20,
          vector_count: 18,
          sync_status: 'drift_detected',
          vector_dimensions: {
            configured: 1536,
            effective: 1536,
            collection: 768,
            mismatch: true,
          },
          enrichment: {
            status: 'running',
            queue_depth: 4,
            pending: 2,
            inflight: 1,
            processed: 100,
            failed: 3,
          },
          graph: 'automem',
          timestamp: '2026-06-19T09:00:00Z',
        }),
      } as any);

      const result = await client.checkHealth();

      expect(result).toMatchObject({
        status: 'degraded',
        statistics: {
          falkordb: {
            status: 'connected',
            latency_ms: 4,
          },
          qdrant: {
            status: 'disconnected',
            error: 'connection refused',
          },
          memory_count: 20,
          vector_count: 18,
          sync_status: 'drift_detected',
          vector_dimensions: {
            configured: 1536,
            effective: 1536,
            collection: 768,
            mismatch: true,
          },
          enrichment: {
            status: 'running',
            queue_depth: 4,
            pending: 2,
            inflight: 1,
            processed: 100,
            failed: 3,
          },
        },
      });
      expect(result.error).toBeUndefined();
    });

    it('should return error status on failure', async () => {
      mockFetch.mockRejectedValue(new Error('Connection refused'));

      const result = await client.checkHealth();

      expect(result.status).toBe('error');
      expect(result.error).toBe('Connection refused');
    });
  });

  describe('settings the host passed as literal placeholder text', () => {
    const note = 'NOTE: literal placeholder text';
    const withNotes = (settingNotes: { endpoint?: string; key?: string }, apiKey?: string) =>
      new AutoMemClient({ endpoint: 'http://localhost:8001', apiKey, maxRetries: 0, settingNotes });

    it('says so when nothing answers on the default URL', async () => {
      mockFetch.mockRejectedValue(new Error('Connection refused'));

      for (const apiKey of [undefined, 'fake-secret-key']) {
        const noted = withNotes({ endpoint: note }, apiKey);
        const error = await noted.recallMemory({ query: 'x' }).catch((e: Error) => e);
        expect((error as Error).message).toBe(`Connection refused. ${note}`);
        expect((await noted.checkHealth()).error).toBe(`Connection refused. ${note}`);
      }
    });

    it('warns when another AutoMem answers on the default URL', async () => {
      mockFetch.mockImplementation(
        async () => new Response(JSON.stringify({ status: 'healthy', falkordb: 'connected' }))
      );
      expect(await withNotes({ endpoint: note }).checkHealth()).toMatchObject({
        status: 'healthy',
        warning: note,
      });
      expect(await withNotes({ key: note }).checkHealth()).not.toHaveProperty('warning');
    });

    it('sends no memory call to the default URL when that is not what the user set', async () => {
      const refusing = new AutoMemClient({
        endpoint: 'http://localhost:8001',
        settingNotes: { endpoint: note, refuseCalls: true },
      });
      const id = '00000000-0000-4000-8000-000000000001';
      const calls = [
        () => refusing.storeMemory({ content: 'x' }),
        () => refusing.storeMemory({ memories: [{ content: 'x' }] }),
        () => refusing.recallMemory({ query: 'x' }),
        () => refusing.updateMemory({ memory_id: id, content: 'x' }),
        () => refusing.deleteMemory({ memory_id: id }),
        () =>
          refusing.associateMemories({
            memory1_id: id,
            memory2_id: id,
            type: 'RELATES_TO',
            strength: 1,
          }),
      ];
      for (const call of calls) await expect(call()).rejects.toThrow(note);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('explains a missing key when the server asks for one', async () => {
      mockFetch.mockImplementation(
        async () => new Response(JSON.stringify({ message: 'Unauthorized' }), { status: 401 })
      );
      await expect(withNotes({ key: note }).recallMemory({ query: 'x' })).rejects.toThrow(note);
    });
  });

  describe('URL handling', () => {
    it('uses one base for /health and every other route', async () => {
      const client = new AutoMemClient({ endpoint: 'http://localhost:8001/pre//', apiKey: 'fake' });
      mockFetch.mockImplementation(
        async () => new Response(JSON.stringify({ falkordb: 'connected', results: [], count: 0 }))
      );
      await client.recallMemory({ query: 'x' });
      expect(mockFetch.mock.calls.map((call) => call[0])).toEqual([
        'http://localhost:8001/pre/health',
        'http://localhost:8001/pre/recall?query=x',
      ]);
    });

    it('should handle endpoint with trailing slash', async () => {
      const clientWithSlash = new AutoMemClient({ endpoint: 'http://localhost:8001/' });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ status: 'healthy', falkordb: 'connected' }),
      } as any);

      await clientWithSlash.checkHealth();

      expect(mockFetch).toHaveBeenCalledWith('http://localhost:8001/health', expect.any(Object));
    });
  });

  describe('a URL or key that cannot be used', () => {
    const SECRET = 'fake-url-secret';
    const fixed = 'The AutoMem API URL must not contain credentials, a query or a fragment.';
    let stderr: string;

    beforeEach(() => {
      stderr = '';
      vi.spyOn(console, 'error').mockImplementation((...args) => {
        stderr += `${format(...args)}\n`;
      });
    });

    it.each([
      `https://user:${SECRET}@host.example`,
      `https://host.example/?api_key=${SECRET}`,
      `https://host.example/#${SECRET}`,
      `https://bridge.example/mcp?api_key=${SECRET}`,
    ])('refuses %s at once, with or without a key', async (endpoint) => {
      for (const apiKey of [undefined, 'fake-key']) {
        const broken = new AutoMemClient({ endpoint, apiKey });
        const errors = [
          await broken.recallMemory({ query: 'x' }).catch((e: Error) => e.message),
          await broken.storeMemory({ content: 'x' }).catch((e: Error) => e.message),
          (await broken.checkHealth()).error,
        ];
        for (const error of errors) {
          expect(error).toContain(fixed);
          expect(error).not.toContain(SECRET);
        }
      }
      // No request, and no "retrying" line.
      expect(mockFetch).not.toHaveBeenCalled();
      expect(stderr).toBe('');
    });

    it('logs a failed request without its query', async () => {
      mockFetch.mockRejectedValue(new Error('Connection refused'));
      const keyless = new AutoMemClient({ endpoint: 'http://localhost:8001', maxRetries: 0 });
      await expect(keyless.recallMemory({ query: 'zz-search words' })).rejects.toThrow();
      mockFetch.mockImplementation(async () => new Response('{}', { status: 400 }));
      await expect(keyless.deleteMemory({ tags: ['zz-search words'] })).rejects.toThrow();
      expect(stderr).toContain('(GET http://localhost:8001/recall)');
      expect(stderr).toContain('(DELETE http://localhost:8001/memory/by-tag)');
      // Not any "?": the log also holds a stack trace with this checkout's path.
      expect(stderr).not.toMatch(/zz-search|(recall|by-tag)[?]/);
    });

    it.each(['fake\nsplit-key', 'fake\r\nsplit-key', 'fake\tsplit-key', 'fake\u2028split-key'])(
      'refuses the key %j before any request',
      async (apiKey) => {
        // The real Headers check, whose own error repeats the value.
        mockFetch.mockImplementation(async (_url, init) => {
          new Headers(init?.headers);
          return new Response(JSON.stringify({ status: 'healthy', falkordb: 'connected' }));
        });
        const broken = new AutoMemClient({ endpoint: 'http://localhost:8001', apiKey });
        const error = await broken.recallMemory({ query: 'x' }).catch((e: Error) => e);
        expect((error as Error).message).toContain('AUTOMEM_API_KEY contains a line break');
        expect(mockFetch).not.toHaveBeenCalled();

        // A server that hides /health would otherwise be asked again with the key.
        mockFetch.mockImplementation(async (_url, init) => {
          new Headers(init?.headers);
          return new Response('{}', { status: 403 });
        });
        const health = await broken.checkHealth();
        // Not healthy either while every call would be refused.
        mockFetch.mockImplementation(
          async () => new Response(JSON.stringify({ status: 'healthy', falkordb: 'connected' }))
        );
        for (const { status, error: reason } of [health, await broken.checkHealth()]) {
          expect(status).toBe('error');
          expect(reason).toContain('AUTOMEM_API_KEY contains a line break');
        }
        expect(`${format(error)}${health.error}${stderr}`).not.toContain('split-key');
      }
    );
  });

  describe('Authentication', () => {
    it('still accepts a key with a line break at the end', async () => {
      const padded = new AutoMemClient({ endpoint: 'http://localhost:8001', apiKey: 'fake-key\n' });
      mockFetch.mockImplementation(
        async () => new Response(JSON.stringify({ falkordb: 'connected', results: [], count: 0 }))
      );
      await padded.recallMemory({ query: 'x' });
      expect(mockFetch.mock.calls.at(-1)?.[1]?.headers.Authorization).toBe('Bearer fake-key');
    });

    it('should not include auth header when no apiKey', async () => {
      const clientNoKey = new AutoMemClient({ endpoint: 'http://localhost:8001' });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ status: 'healthy', falkordb: 'connected' }),
      } as any);

      await clientNoKey.checkHealth();

      const headers = mockFetch.mock.calls[0][1]?.headers as Record<string, string>;
      expect(headers.Authorization).toBeUndefined();
    });
  });

  describe('makeRequest — truncated JSON bodies', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('retries a 200 response whose body is truncated JSON, then succeeds', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => {
            throw new SyntaxError('Unexpected end of JSON input');
          },
        } as any)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({ results: [], count: 0 }),
        } as any);

      const resultPromise = client.recallMemory({ query: 'sweep' });
      await vi.advanceTimersByTimeAsync(500);
      const result = await resultPromise;

      expect(result.count).toBe(0);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('retries invalid JSON on 503 then succeeds', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: false,
          status: 503,
          json: async () => {
            throw new SyntaxError('Unexpected token < in JSON');
          },
        } as any)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({ results: [], count: 0 }),
        } as any);

      const resultPromise = client.recallMemory({ query: 'sweep' });
      await vi.advanceTimersByTimeAsync(500);
      const result = await resultPromise;

      expect(result.count).toBe(0);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('retries a truncated /health body in a health check', async () => {
      const health = JSON.stringify({ status: 'healthy', falkordb: 'connected' });
      mockFetch
        .mockResolvedValueOnce(new Response(health.slice(0, -5)))
        .mockResolvedValueOnce(new Response(health));

      const pending = client.checkHealth();
      await vi.advanceTimersByTimeAsync(500);
      expect((await pending).status).toBe('healthy');
    });

    it('does not retry invalid JSON on 400', async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 400,
        json: async () => {
          throw new SyntaxError('Unexpected token < in JSON');
        },
      } as any);

      await expect(client.storeMemory({ content: 'x' })).rejects.toThrow(
        'Invalid JSON response (400)'
      );
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('does not replay a truncated 201 from POST /memory', async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        status: 201,
        json: async () => {
          throw new SyntaxError('Unexpected end of JSON input');
        },
      } as any);

      await expect(client.storeMemory({ content: 'x' })).rejects.toThrow(
        'Invalid JSON response (201)'
      );
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    // The bridge answers unknown REST routes with Express's HTML 404.
    it('adds the MCP bridge hint to a non-JSON 404', async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 404,
        json: async () => {
          throw new SyntaxError('Unexpected token < in JSON');
        },
      } as any);

      const keyless = new AutoMemClient({ endpoint: 'http://localhost:8001' });
      const error = await keyless.recallMemory({ query: 'sweep' }).catch((e: Error) => e);

      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain('Invalid JSON response (404)');
      expect((error as Error).message).toContain('MCP bridge');
      expect((error as Error).message).toContain('AutoMem API base URL');
      // The recall, then one credential-free /health to name the service.
      expect(mockFetch.mock.calls.map((call) => call[0])).toEqual([
        'http://localhost:8001/recall?query=sweep',
        'http://localhost:8001/health',
      ]);
    });

    it('fails health with the bridge hint when AUTOMEM_API_URL ends in /mcp', async () => {
      const bridgeClient = new AutoMemClient({ endpoint: 'https://mcp.example/mcp' });
      mockFetch.mockResolvedValue({
        ok: false,
        status: 404,
        json: async () => {
          throw new SyntaxError('Unexpected token < in JSON');
        },
      } as any);

      const result = await bridgeClient.checkHealth();

      expect(mockFetch).not.toHaveBeenCalled();
      expect(result.status).toBe('error');
      expect(result.error).toContain('MCP bridge');
      expect(result.error).toContain('AutoMem API base URL');
    });

    // `?api_key=` was a bridge auth mode (bridges up to automem v0.16.3 still
    // accept it), so a URL a user copied can carry it. `${endpoint}/health` then
    // lands on the bridge's /mcp handler, which answers with JSON rather than an
    // HTML 404.
    it('fails health for an /mcp URL whatever the bridge answers', async () => {
      const bridgeClient = new AutoMemClient({ endpoint: 'https://mcp.example/mcp?api_key=k' });
      mockFetch.mockResolvedValue({
        ok: false,
        status: 401,
        json: async () => ({ error: 'Missing API token' }),
      } as any);

      const result = await bridgeClient.checkHealth();

      expect(result.status).toBe('error');
      expect(result.error).toContain('MCP bridge');
      expect(result.error).toContain('AutoMem API base URL');
      expect(result.error).not.toContain('api_key');
    });

    it('adds the bridge hint to JSON errors when AUTOMEM_API_URL ends in /mcp', async () => {
      const bridgeClient = new AutoMemClient({ endpoint: 'https://mcp.example/mcp' });
      mockFetch.mockResolvedValue({
        ok: false,
        status: 406,
        json: async () => ({ message: 'Not Acceptable' }),
      } as any);

      const error = await bridgeClient.recallMemory({ query: 'sweep' }).catch((e: Error) => e);

      expect((error as Error).message).toContain('Not Acceptable');
      expect((error as Error).message).toContain('MCP bridge');
    });

    it('does not add the bridge hint to other non-JSON statuses', async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 400,
        json: async () => {
          throw new SyntaxError('Unexpected token < in JSON');
        },
      } as any);

      const error = await client.storeMemory({ content: 'x' }).catch((e: Error) => e);

      expect((error as Error).message).toBe('Invalid JSON response (400)');
    });

    it('does not replay POST /memory when a 503 body is not JSON', async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 503,
        json: async () => {
          throw new SyntaxError('Unexpected token < in JSON');
        },
      } as any);

      await expect(client.storeMemory({ content: 'x' })).rejects.toThrow(
        'Invalid JSON response (503)'
      );
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });
});

describe('configurable timeout and retry budget', () => {
  it('looks at the host within one timeout when the bridge paths never answer', async () => {
    vi.stubGlobal('fetch', (url: string | URL, init?: RequestInit) => {
      const { pathname } = new URL(url);
      if (pathname === '/health') return Promise.resolve(new Response('{}', { status: 401 }));
      if (pathname === '/recall') return Promise.resolve(new Response('{"results":[]}'));
      return new Promise((_resolve, reject) =>
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
      );
    });
    const keyed = new AutoMemClient({
      endpoint: 'http://localhost:8001',
      apiKey: 'test-key',
      timeoutMs: 200,
      maxRetries: 0,
    });
    const started = Date.now();
    await expect(keyed.recallMemory({ query: 'x' })).resolves.toMatchObject({ results: [] });
    expect(Date.now() - started).toBeLessThan(1_500);
    vi.unstubAllGlobals();
  });

  it('honors a configured maxRetries of 0', async () => {
    let calls = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      calls += 1;
      throw new Error('boom');
    }) as typeof fetch;
    try {
      const client = new AutoMemClient({ endpoint: 'http://x', maxRetries: 0 });
      await expect(client.storeMemory({ content: 'x' })).rejects.toThrow();
      expect(calls).toBe(1); // no retries
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('still defaults to three retries when unconfigured', async () => {
    let calls = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      calls += 1;
      throw new Error('boom');
    }) as typeof fetch;
    try {
      const client = new AutoMemClient({ endpoint: 'http://x' });
      await expect(client.recallMemory({ query: 'x' })).rejects.toThrow();
      expect(calls).toBe(4); // initial + 3
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('makeRequest — writes are never replayed', () => {
  // Behaves like real fetch: never settles until the AbortController fires.
  const hangUntilAborted = (_url: string, init?: RequestInit): Promise<Response> =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(new DOMException('This operation was aborted', 'AbortError'));
      });
    });

  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    fetchMock.mockReset();
  });

  it('sends a timed-out batch store once and reports the outcome as unknown', async () => {
    fetchMock.mockImplementation(hangUntilAborted);
    const client = new AutoMemClient({ endpoint: 'http://x', timeoutMs: 100 });

    const result = client
      .storeMemory({ memories: [{ content: 'a' }, { content: 'b' }] })
      .catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(10_000);
    const error = (await result) as Error & { outcomeUnknown?: boolean };

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]?.method).toBe('POST');
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain('POST /memory/batch outcome unknown');
    expect(error.message).toContain('no response within 100ms');
    expect(error.message).toContain('may have been applied');
    expect(error.message).toContain('recall_memory');
    expect(error.outcomeUnknown).toBe(true);
  });

  it('sends a store that hits a network error once', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    const client = new AutoMemClient({ endpoint: 'http://x' });

    const result = client.storeMemory({ content: 'x' }).catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(10_000);
    const error = (await result) as Error;

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(error.message).toContain('POST /memory outcome unknown: network error (fetch failed)');
  });

  it.each([
    ['POST', (c: AutoMemClient) => c.storeMemory({ content: 'x' })],
    [
      'POST',
      (c: AutoMemClient) =>
        c.associateMemories({
          memory1_id: OLD_MEMORY_ID,
          memory2_id: NEW_MEMORY_ID,
          type: 'RELATES_TO',
          strength: 0.9,
        }),
    ],
    ['PATCH', (c: AutoMemClient) => c.updateMemory({ memory_id: MEMORY_ID, content: 'y' })],
    ['DELETE', (c: AutoMemClient) => c.deleteMemory({ memory_id: MEMORY_ID })],
  ])('sends a %s that receives a 5xx once and keeps the status', async (method, call) => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 504,
      json: async () => ({ message: 'Gateway Timeout' }),
    } as any);
    const client = new AutoMemClient({ endpoint: 'http://x' });

    const result = call(client).catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(10_000);
    const error = (await result) as Error & { status?: number };

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]?.method).toBe(method);
    expect(error.status).toBe(504);
    expect(error.message).toContain('outcome unknown: Gateway Timeout');
  });

  it('still retries a GET that times out, then succeeds', async () => {
    fetchMock.mockImplementationOnce(hangUntilAborted).mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ results: [], count: 0 }),
    } as any);
    const client = new AutoMemClient({ endpoint: 'http://x', timeoutMs: 100 });

    const result = client.recallMemory({ query: 'x' });
    await vi.advanceTimersByTimeAsync(10_000);

    expect((await result).count).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('still retries a GET that receives a 5xx up to the budget', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ message: 'Service Unavailable' }),
    } as any);
    const client = new AutoMemClient({ endpoint: 'http://x' });

    const result = client.recallMemory({ query: 'x' }).catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(10_000);
    const error = (await result) as Error;

    expect(fetchMock).toHaveBeenCalledTimes(4); // initial + 3
    expect(error.message).toBe('Service Unavailable');
  });
});
