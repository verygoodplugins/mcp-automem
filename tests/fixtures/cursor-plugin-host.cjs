// Child process for runCursorPluginHost in tests/helpers/cursor-plugin-loader.ts.
// Usage: node cursor-plugin-host.cjs <engine dir> <home>, with the saved form on stdin.
// Prints one JSON line on stdout: the servers Cursor's MCP host ended up with.
const { Console } = require('node:console');
const fs = require('node:fs');
const path = require('node:path');

// The host logs through console. Move that to stderr before its modules load.
globalThis.console = new Console(process.stderr, process.stderr);

const SETTLE_MS = 8_000;
const [engineDir, home] = process.argv.slice(2);

async function main() {
  const saved = JSON.parse(fs.readFileSync(0, 'utf8'));
  const { loadPlugins } = require(path.join(engineDir, 'plugins-loader.cjs'));
  const { startPluginMcpHost } = require(path.join(engineDir, 'plugin-mcp-host.cjs'));

  const { plugins } = await loadPlugins({
    roots: [],
    home,
    backend: null,
    userLocal: true,
    localVariables: () => new Map(Object.entries(saved)),
    skipInstalls: () => new Map(),
  });

  const tokens = path.join(home, 'tokens');
  fs.mkdirSync(tokens, { recursive: true });
  const host = await startPluginMcpHost(
    plugins,
    {}, // no team policy
    { cursorClientIdByHostname: {} },
    new Set(), // nothing disabled
    path.join(tokens, 'mcp-auth.json'),
    null,
    () => {},
    undefined, // plain token file, never the keychain
    async () => undefined,
    undefined
  );

  // Null means the host found no server at all.
  let servers = [];
  if (host !== null) {
    const deadline = Date.now() + SETTLE_MS;
    for (;;) {
      servers = await host.servers();
      if (Date.now() >= deadline || servers.every((s) => s.status !== 'loading')) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await host.dispose();
  }
  return {
    servers: servers.map(({ identifier, status, error, tools }) => ({
      identifier,
      status,
      ...(error === undefined ? {} : { error }),
      tools: tools.map((tool) => tool.name),
    })),
  };
}

main().then(
  (result) => process.stdout.write(`${JSON.stringify(result)}\n`, () => process.exit(0)),
  (error) => {
    console.error(error);
    process.exit(1);
  }
);
