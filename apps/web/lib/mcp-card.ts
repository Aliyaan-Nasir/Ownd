/**
 * What /.well-known/mcp.json says about Ownd's MCP server: where it is, how to connect and what it offers.
 * The MCP SDK documents no discovery file, so this is a plain description; its endpoint entry follows the MCP
 * registry's `remotes` shape. A test keeps the tool list in step with apps/mcp/src/server.ts.
 */
import { CHAIN, NETWORK } from "./env";
import { MCP_URL, REPO_URL, SITE_URL } from "./site";

/** Keep in step with apps/mcp/package.json (a test checks). */
export const MCP_SERVER_VERSION = "0.1.0";

export const MCP_TOOLS = [
  { name: "list_games", description: "Every live game with its price, per-minute rate, free minutes, minutes to own, author credit, code licence and URLs." },
  { name: "get_game", description: "One game by slug, with what owning it costs from zero minutes." },
  { name: "ownership_cost", description: "Percent owned, minutes and amount left to pay, and the next minute's exact charge, for a game and a number of minutes played." },
  { name: "game_dashboard", description: "A live pilot game's public dashboard: minutes, players, revenue, Ownd's fee, drop-off and recent payment hashes." },
  { name: "verify_licence", description: "Checks an ownership licence transaction on chain: the official Spore script, the player's own lock and Ownd's signature." },
  { name: "network_status", description: "API health, the Fiber hub's public key and dial address, and Ownd's licence issuer key." },
] as const;

export function mcpCard(): Record<string, unknown> {
  return {
    name: "ownd",
    title: "Ownd",
    version: MCP_SERVER_VERSION,
    description: `Read-only MCP server for Ownd on ${CHAIN.label}: browse games, work out what owning one costs, read public dashboards, check the network and verify ownership licences on chain. No tool moves money or needs a key.`,
    network: NETWORK,
    websiteUrl: SITE_URL,
    remotes: [{ type: "streamable-http", url: MCP_URL }],
    authentication: "none",
    readOnly: true,
    tools: MCP_TOOLS,
    resources: [
      { uri: "ownd://how-it-works", description: "How Ownd works, in Markdown." },
      { uriTemplate: "ownd://games/{slug}", description: "One game as JSON." },
    ],
    documentation: `${REPO_URL}/blob/main/apps/mcp/README.md`,
    repository: { url: REPO_URL, source: "github", subfolder: "apps/mcp" },
  };
}
