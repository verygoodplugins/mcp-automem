import { CLIENT_LABELS, type AgentClient } from './clients.js';
import { makeTheme, type Theme } from './ui/theme.js';

/**
 * A picture of how the pieces connect, drawn from what this run actually set
 * up: connected tools → AutoMem → where the memories live, with the phone link
 * only when it exists. Tools on the MCP bridge get a path of their own. Plain
 * text, so it survives pipes and CI logs.
 */
export function renderConnectionMap(params: {
  /** Tools that reach the AutoMem API through a local MCP server. */
  clients: AgentClient[];
  /** The AutoMem API. Unknown when every tool uses the bridge. */
  endpoint?: string;
  local: boolean;
  /** `sameServer` only when it is known that the bridge belongs to `endpoint`. */
  bridge?: { clients: AgentClient[]; url: string; sameServer?: boolean };
  theme?: Theme;
}): string {
  const { bridge } = params;
  const theme = params.theme ?? makeTheme(process.stdout);
  const [down, bar, join, dash] = theme.unicode ? ['▼', '│', ' · ', '—'] : ['v', '|', ', ', '-'];
  const names = (clients: AgentClient[]) => clients.map((c) => CLIENT_LABELS[c]).join(join);
  const bridged = Boolean(bridge && bridge.clients.length > 0);
  // Nothing below may claim that the bridge leads to a server it was not matched with.
  const apart = bridged && params.endpoint !== undefined && !bridge?.sameServer;
  const known = params.clients.length > 0 || !apart;
  const where = !known
    ? 'at the server of this bridge'
    : params.local
      ? 'in Docker on this computer'
      : 'on your host';
  const store = `FalkorDB (how things relate) + Qdrant (what is similar) ${dash} ${where}`;
  const pad = '  ';
  const arrow = (label = '') => [`${pad}  ${theme.style.dim(`${bar}${label}`)}`, `${pad}  ${down}`];
  const lines = [theme.style.bold('How it all connects'), ''];
  if (bridge && bridged) {
    lines.push(`${pad}${names(bridge.clients)}`, ...arrow(' MCP over HTTP'));
    lines.push(`${pad}MCP bridge  ${theme.style.dim(bridge.url)}`, ...arrow());
    if (params.clients.length > 0) {
      const server = apart ? 'the server of this bridge' : 'the same server as below';
      lines.push(`${pad}AutoMem (${server})`, '');
    }
  }
  if (params.clients.length > 0 || !bridged) {
    lines.push(`${pad}${names(params.clients) || 'no AI tool yet'}`, ...arrow(' MCP'));
  }
  lines.push(
    `${pad}${['AutoMem', known && params.endpoint && theme.style.dim(params.endpoint)].filter(Boolean).join('  ')}`,
    ...arrow(),
    `${pad}${store}`
  );
  return lines.join('\n');
}
