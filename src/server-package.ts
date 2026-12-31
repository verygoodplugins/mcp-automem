import { createRequire } from 'node:module';

// A plain exact spec can resolve to the current checkout and run a different
// binary from PATH. An npm alias keeps the exact release and avoids that match.
export function serverPackage(version: string): string {
  return `automem-server@npm:@verygoodplugins/mcp-automem@${version}`;
}

export const installedServerPackage = serverPackage(
  createRequire(import.meta.url)('../package.json').version
);
