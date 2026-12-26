import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { describeInvalidApiKey } from '../endpoint-classifier.js';
import { normalizeMcpUrl } from './connection.js';

export type BridgeVerifyResult =
  /** `hasGap`: this bridge's tools can do less than the local MCP server's. */
  | { ok: true; hasGap: boolean }
  | { ok: false; reason: 'token-rejected' | 'unreachable'; message: string };

const DEFAULT_TIMEOUT_MS = 20_000;

// Fixed text only: an error from the SDK or the bridge can repeat a header.
const TOKEN_REJECTED: BridgeVerifyResult = {
  ok: false,
  reason: 'token-rejected',
  message:
    'The MCP bridge rejected the token. Check that AUTOMEM_MCP_TOKEN holds the API token of the AutoMem server behind this bridge.',
};
const NO_ANSWER: BridgeVerifyResult = {
  ok: false,
  reason: 'unreachable',
  message:
    'The MCP bridge did not complete an MCP connection. Check its URL and that it is running.',
};
const RECALL_FAILED: BridgeVerifyResult = {
  ok: false,
  reason: 'unreachable',
  message:
    'The MCP bridge answered, but a test recall failed. Check that the AutoMem server behind it is running, then try again.',
};

function isRefusal(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 401 || code === 403;
}

/**
 * Prove a bridge token with a real recall. Nothing less will do: a 0.17 bridge
 * lets any token connect and list tools, and its /health never looks at one.
 * Throws, before sending anything, for a URL that normalizeMcpUrl refuses.
 */
export async function verifyBridgeRecall(params: {
  mcpUrl: string;
  token: string;
  /** Limit for the whole check. Default 20000 ms. */
  timeoutMs?: number;
}): Promise<BridgeVerifyResult> {
  const url = new URL(normalizeMcpUrl(params.mcpUrl));
  const token = params.token.trim();
  const problem = token
    ? describeInvalidApiKey(token, 'AUTOMEM_MCP_TOKEN')
    : 'AUTOMEM_MCP_TOKEN is empty.';
  if (problem) return { ok: false, reason: 'token-rejected', message: problem };

  const client = new Client({ name: 'mcp-automem-installer', version: '1' });
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { 'X-API-Key': token } },
    // Fetch keeps a custom header when it follows a redirect to another origin.
    fetch: (target, init) => globalThis.fetch(target, { ...init, redirect: 'error' }),
  });

  let connected = false;
  const check = async (): Promise<BridgeVerifyResult> => {
    await client.connect(transport);
    connected = true;
    const { tools } = await client.listTools();
    // Not callTool: it also validates the answer against the tool's schema, and
    // a mismatch there says nothing about the token.
    const recall = await client.request(
      {
        method: 'tools/call',
        params: { name: 'recall_memory', arguments: { query: 'automem', limit: 1 } },
      },
      CallToolResultSchema
    );
    if (recall.isError) {
      // The bridge passes on the REST API's words, and uses isError for an API
      // that is down as well.
      const text = JSON.stringify(recall.content);
      return /\bunauthori[sz]ed\b|\bforbidden\b|\bHTTP 40[13]\b/i.test(text)
        ? TOKEN_REJECTED
        : RECALL_FAILED;
    }
    const store = tools.find((tool) => tool.name === 'store_memory');
    return { ok: true, hasGap: !store?.inputSchema.properties?.supersedes_memory_id };
  };

  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error('timed out')),
      params.timeoutMs ?? DEFAULT_TIMEOUT_MS
    );
  });
  try {
    return await Promise.race([check(), timeout]);
  } catch (error) {
    if (isRefusal(error)) return TOKEN_REJECTED;
    return connected ? RECALL_FAILED : NO_ANSWER;
  } finally {
    clearTimeout(timer);
    // Also ends the request that a timeout left behind.
    await client.close().catch(() => {});
  }
}
