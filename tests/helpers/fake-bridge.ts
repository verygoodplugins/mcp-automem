import { once } from 'node:events';
import http from 'node:http';

// A stand-in for the MCP bridge (automem/mcp-sse-server 0.17), for tests of the
// installer's remote modes. It copies the parts a client can notice, including
// this one: any token can initialize and list tools, and a wrong one fails only
// when a tool reads or writes memory.

export interface FakeBridgeOptions {
  /** Default 'oauth'. 'open' serves everything without a credential, as old bridges did. */
  auth?: 'oauth' | 'header-only' | 'open';
  /** Also serve the metadata that a client needs to start the OAuth sign-in, as the bridge does. */
  signIn?: boolean;
  /** '0.17' has no `supersedes_memory_id` on store_memory. Default 'full'. */
  tools?: '0.17' | 'full';
  /** Answer /health with the `transports` and `endpoints` body of older bridges. */
  oldHealth?: boolean;
  /** Answer every /mcp request with a redirect to this URL. */
  redirectMcpTo?: string;
  /** Default: any free port. */
  port?: number;
}

export interface FakeBridge {
  origin: string;
  mcpUrl: string;
  /** The one token whose memory calls succeed. */
  token: string;
  /** Every request in order. `path` includes a query, so a leaked token shows up. */
  requests: Array<{
    method: string;
    path: string;
    headers: http.IncomingHttpHeaders;
    body: unknown;
  }>;
  close(): Promise<void>;
}

const TOKEN = 'fake-bridge-token';
const MISSING_TOKEN = 'Missing API token (use Authorization: Bearer or X-API-Key)';

function toolList(toolset: '0.17' | 'full') {
  const tool = (name: string, properties: string[], required: string[] = []) => ({
    name,
    description: `Fake ${name}`,
    inputSchema: {
      type: 'object',
      properties: Object.fromEntries(properties.map((property) => [property, {}])),
      required,
    },
  });
  return [
    tool(
      'store_memory',
      ['content', 'tags', ...(toolset === 'full' ? ['supersedes_memory_id'] : [])],
      ['content']
    ),
    tool('recall_memory', ['query', 'tags', 'limit', 'memory_id']),
    tool('associate_memories', ['memory1_id', 'memory2_id', 'type', 'strength']),
    tool('update_memory', ['memory_id', 'content'], ['memory_id']),
    tool('delete_memory', ['memory_id'], ['memory_id']),
    tool('check_database_health', []),
  ];
}

/** The caller's token, read as the bridge does: Bearer first, and a blank one is none. */
function tokenFrom(headers: http.IncomingHttpHeaders): string | undefined {
  const bearer = /^Bearer\s+(.+)$/i.exec(headers.authorization?.trim() ?? '')?.[1];
  return bearer?.trim() || String(headers['x-api-key'] ?? '').trim() || undefined;
}

export async function startFakeBridge(options: FakeBridgeOptions = {}): Promise<FakeBridge> {
  const auth = options.auth ?? 'oauth';
  const requests: FakeBridge['requests'] = [];
  let origin = '';

  const answer = (method: string, params: Record<string, unknown>, authorized: boolean) => {
    switch (method) {
      case 'initialize':
        return {
          protocolVersion: params.protocolVersion ?? '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'automem-mcp-sse', version: '0.1.0' },
        };
      case 'tools/list':
        return { tools: toolList(options.tools ?? 'full') };
      case 'tools/call':
        return authorized
          ? { content: [{ type: 'text', text: `Fake answer from ${String(params.name)}` }] }
          : {
              content: [
                { type: 'text', text: 'AutoMem error: Unauthorized (request_id: fake-request)' },
              ],
              isError: true,
            };
      case 'ping':
        return {};
      default:
        return undefined;
    }
  };

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk as Buffer));
    const text = Buffer.concat(chunks).toString('utf8');
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      body = text;
    }
    const method = req.method ?? 'GET';
    requests.push({ method, path: req.url ?? '/', headers: req.headers, body });

    const json = (status: number, payload: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(JSON.stringify(payload));
    };
    const { pathname } = new URL(req.url ?? '/', origin);
    const metadataPath = '/.well-known/oauth-protected-resource/mcp';

    if (method === 'GET' && pathname === '/health') {
      return json(
        200,
        options.oldHealth
          ? {
              status: 'healthy',
              transports: ['streamable-http', 'sse'],
              endpoints: { streamableHttp: '/mcp', sse: '/mcp/sse' },
            }
          : { status: 'ok' }
      );
    }
    if (method === 'GET' && pathname === metadataPath && auth === 'oauth') {
      return json(200, {
        resource: `${origin}/mcp`,
        ...(options.signIn ? { authorization_servers: [origin] } : {}),
      });
    }
    if (options.signIn && pathname === '/.well-known/oauth-authorization-server') {
      return json(200, {
        issuer: origin,
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        registration_endpoint: `${origin}/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
        client_id_metadata_document_supported: true,
      });
    }
    if (pathname !== '/mcp') return json(404, { error: 'Not found' });
    if (options.redirectMcpTo) {
      res.writeHead(307, { Location: options.redirectMcpTo });
      res.end();
      return;
    }

    const token = tokenFrom(req.headers);
    if (!token && auth !== 'open') {
      return json(
        401,
        { error: MISSING_TOKEN },
        auth === 'oauth'
          ? { 'WWW-Authenticate': `Bearer resource_metadata="${origin}${metadataPath}"` }
          : {}
      );
    }
    if (method === 'GET') {
      // The server-to-client stream. It says nothing and stays open.
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.flushHeaders();
      return;
    }
    if (method === 'DELETE') return json(200, {});

    const message = (body ?? {}) as {
      id?: unknown;
      method?: string;
      params?: Record<string, unknown>;
    };
    if (message.id === undefined) {
      res.writeHead(202);
      res.end();
      return;
    }
    const result = answer(
      message.method ?? '',
      message.params ?? {},
      auth === 'open' || token === TOKEN
    );
    json(200, {
      jsonrpc: '2.0',
      id: message.id,
      ...(result ? { result } : { error: { code: -32601, message: 'Method not found' } }),
    });
  });

  server.listen(options.port ?? 0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Fake MCP bridge did not bind a TCP port');
  }
  origin = `http://127.0.0.1:${address.port}`;

  return {
    origin,
    mcpUrl: `${origin}/mcp`,
    token: TOKEN,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  };
}
