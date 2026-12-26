import {
  classifyAutoMemEndpoint,
  probeOpenBridge,
  type AutoMemEndpointClassification,
  type ClassifyEndpointOptions,
} from '../endpoint-classifier.js';
import { normalizeMcpUrl, type BridgeStatus } from './connection.js';

export interface BridgeCheck {
  status: BridgeStatus;
  /** The normalized URL that was checked. */
  mcpUrl: string;
}

function toBridgeStatus(answer: AutoMemEndpointClassification): BridgeStatus {
  switch (answer.kind) {
    case 'rest-api':
    case 'rest-api-no-token':
      return 'rest-api';
    case 'mcp-bridge':
      return answer.oauth ? 'oauth' : 'header-only';
    case 'unreachable':
      return 'unreachable';
    case 'unknown':
      // A hosting platform answers 5xx for a service that is still booting, as
      // JSON or as a web page. Neither says what will answer there later.
      return answer.httpStatus >= 500 ? 'unreachable' : 'not-a-bridge';
    case 'invalid-url':
      return 'not-a-bridge';
  }
}

/**
 * What answers at an MCP bridge URL. Sends no credential, so it is safe to call
 * before a token goes anywhere. Throws, before any request, for a URL that
 * normalizeMcpUrl refuses.
 */
export async function checkMcpBridge(
  mcpUrl: string,
  options: ClassifyEndpointOptions = {}
): Promise<BridgeCheck> {
  const url = normalizeMcpUrl(mcpUrl);
  const answer = await classifyAutoMemEndpoint(url, options);
  const status = toBridgeStatus(answer);
  if (status === 'rest-api' || answer.kind === 'unreachable') return { status, mcpUrl: url };

  // Whatever /health says, a bridge can still serve memory without a credential.
  const base = url.slice(0, -'/mcp'.length);
  const open = await probeOpenBridge(
    base,
    options.fetchFn ?? ((target, init) => globalThis.fetch(target, init)),
    options
  );
  // Without an answer nobody knows whether the bridge is open, so it gets no token.
  if (open === 'unknown') return { status: 'unreachable', mcpUrl: url };
  return { status: open === 'open' ? 'open' : status, mcpUrl: url };
}

/**
 * The bridge that a REST API names in its /health body, if any. A hint only:
 * check it and ask before using it. https only, because it comes from a server.
 */
export function readBridgeHint(health: Record<string, unknown>): string | undefined {
  if (typeof health.mcp_url !== 'string') return undefined;
  try {
    const url = normalizeMcpUrl(health.mcp_url);
    return url.startsWith('https://') ? url : undefined;
  } catch {
    return undefined;
  }
}
