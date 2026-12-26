import fs from 'fs';
import os from 'os';
import path from 'path';
import fetch from 'node-fetch';
import { AutoMemClient } from '../automem-client.js';
import { toBaseUrl } from '../endpoint-classifier.js';
import { readAutoMemApiKeyFromEnv } from '../env.js';
import type { AssociateMemoryArgs, StoreMemoryArgs } from '../types.js';

interface QueueOptions {
  filePath?: string;
  dryRun?: boolean;
  limit?: number;
}

function parseQueueArgs(args: string[]): QueueOptions {
  const options: QueueOptions = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    switch (arg) {
      case '--file':
      case '-f':
        options.filePath = args[i + 1];
        i += 1;
        break;
      case '--dry-run':
        options.dryRun = true;
        break;
      case '--limit':
        options.limit = Number.parseInt(args[i + 1] ?? '', 10) || undefined;
        i += 1;
        break;
      default:
        break;
    }
  }
  return options;
}

function normalizeTags(tags: unknown): string[] {
  if (!tags) return [];
  if (Array.isArray(tags)) return tags.map((tag) => `${tag}`.trim()).filter(Boolean);
  if (typeof tags === 'string') {
    return tags
      .split(',')
      .map((tag) => tag.trim())
      .filter(Boolean);
  }
  return [];
}

function ensureObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return { ...value } as Record<string, unknown>;
  }
  return {};
}

type AutoMemConfig = { endpoint: string; apiKey?: string };

function resolveAutoMemConfig(): AutoMemConfig {
  // `||` not `??`: an empty-string env var must fall through to the next
  // source, matching the server's own resolution in src/index.ts.
  const envEndpoint = process.env.AUTOMEM_API_URL || process.env.AUTOMEM_ENDPOINT;
  const envApiKey = readAutoMemApiKeyFromEnv();

  if (envEndpoint || envApiKey) {
    return {
      endpoint: envEndpoint || 'http://127.0.0.1:8001',
      apiKey: envApiKey,
    };
  }

  try {
    const configPath = path.join(os.homedir(), '.claude.json');
    if (!fs.existsSync(configPath)) {
      return { endpoint: 'http://127.0.0.1:8001' };
    }
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as { mcpServers?: Record<string, any> };
    const servers = parsed?.mcpServers ?? {};
    for (const server of Object.values(servers)) {
      const env = server?.env ?? {};
      const keyFromServerEnv = readAutoMemApiKeyFromEnv(env);
      const serverEndpoint = env.AUTOMEM_API_URL || env.AUTOMEM_ENDPOINT;
      if (serverEndpoint || keyFromServerEnv) {
        return {
          endpoint: serverEndpoint || 'http://127.0.0.1:8001',
          apiKey: keyFromServerEnv,
        };
      }
    }
  } catch {
    // Ignore read/parse errors and use defaults.
  }

  return { endpoint: 'http://127.0.0.1:8001' };
}

async function isEndpointHealthy(endpoint: string): Promise<boolean> {
  const url = `${toBaseUrl(endpoint)}/health`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 2000);
  try {
    const response = await fetch(url, { signal: controller.signal });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function runQueueCommand(args: string[] = []): Promise<void> {
  const options = parseQueueArgs(args);
  const queuePath = path.resolve(
    options.filePath ?? path.join(os.homedir(), '.claude', 'scripts', 'memory-queue.jsonl')
  );

  if (!fs.existsSync(queuePath)) {
    console.log(`Queue file not found at ${queuePath}. Nothing to do.`);
    return;
  }

  const lines = fs
    .readFileSync(queuePath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    console.log('Memory queue empty.');
    return;
  }

  const config = resolveAutoMemConfig();
  const healthy = await isEndpointHealthy(config.endpoint);
  if (!healthy) {
    console.log('AutoMem endpoint unavailable; skipping queue drain.');
    return;
  }

  const client = new AutoMemClient({
    endpoint: config.endpoint,
    apiKey: config.apiKey,
  });

  const remaining: string[] = [];
  const associations: Array<{ source: string; target: string; type?: string; strength?: number }> =
    [];
  let storedCount = 0;
  let skippedCount = 0;

  for (const line of lines.slice(0, options.limit ?? lines.length)) {
    let parsed: any;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      console.warn('Skipping invalid queue entry:', error);
      skippedCount += 1;
      continue;
    }

    const content = typeof parsed.content === 'string' ? parsed.content.trim() : '';
    if (!content) {
      console.warn('Skipping queue entry without content');
      skippedCount += 1;
      continue;
    }

    const record: StoreMemoryArgs = {
      content,
      tags: normalizeTags(parsed.tags ?? parsed.metadata?.tags),
      importance: typeof parsed.importance === 'number' ? parsed.importance : undefined,
      metadata: ensureObject(parsed.metadata),
      timestamp: typeof parsed.timestamp === 'string' ? parsed.timestamp : undefined,
      embedding: Array.isArray(parsed.embedding) ? parsed.embedding : undefined,
    };

    if (parsed.type && !record.metadata?.type) {
      (record.metadata as Record<string, unknown>).type = parsed.type;
    }

    if (options.dryRun) {
      console.log(`[dry-run] would store memory: ${content.slice(0, 80)}...`);
      storedCount += 1;
      continue;
    }

    try {
      const result = await client.storeMemory(record);
      console.log(`Stored memory ${result.memory_id ?? ''}`);
      storedCount += 1;

      if (parsed.relatesTo) {
        associations.push({
          source: parsed.relatesTo,
          target: result.memory_id ?? '',
          type: parsed.relationshipType,
          strength: parsed.relationshipStrength,
        });
      }
    } catch (error) {
      console.error('Failed to store memory:', (error as Error).message);
      remaining.push(line);
    }
  }

  // Append untouched lines (when limit smaller than queue)
  if ((options.limit ?? lines.length) < lines.length) {
    remaining.push(...lines.slice(options.limit ?? lines.length));
  }

  if (!options.dryRun) {
    for (const relation of associations) {
      if (!relation.source || !relation.target) continue;
      try {
        const relationType = (relation.type ?? 'RELATES_TO')
          .toString()
          .toUpperCase() as AssociateMemoryArgs['type'];
        await client.associateMemories({
          memory1_id: relation.source,
          memory2_id: relation.target,
          type: relationType,
          strength: relation.strength ?? 0.5,
        });
      } catch (error) {
        console.warn('Failed to create relationship:', (error as Error).message);
      }
    }
  }

  if (!options.dryRun) {
    if (remaining.length === 0) {
      try {
        fs.unlinkSync(queuePath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw error;
        }
        // File already deleted (race condition) - ignore
      }
    } else {
      fs.writeFileSync(`${queuePath}`, `${remaining.join('\n')}\n`, 'utf8');
    }
  }

  console.log(
    `Queue processing complete. Stored: ${storedCount}, skipped: ${skippedCount}, remaining: ${remaining.length}`
  );
}
