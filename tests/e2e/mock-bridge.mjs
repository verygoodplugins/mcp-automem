import http from 'node:http';

/**
 * A bridge that offers OAuth, as far as the installer looks at one without a
 * credential. It does not keep the process alive.
 */
export async function createBridgeMock() {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ path: req.url, headers: req.headers });
    const json = (status, body, headers = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
    const origin = `http://${req.headers.host}`;
    const metadata = '/.well-known/oauth-protected-resource/mcp';
    if (req.url === '/health') return json(200, { status: 'ok' });
    if (req.url === metadata) return json(200, { resource: `${origin}/mcp` });
    if (req.url !== '/mcp') return json(404, { error: 'Not found' });
    json(
      401,
      { error: 'Missing API token (use Authorization: Bearer or X-API-Key)' },
      { 'WWW-Authenticate': `Bearer resource_metadata="${origin}${metadata}"` }
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  server.unref();
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, mcpUrl: `${origin}/mcp`, requests };
}
