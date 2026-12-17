# @ownd/mcp: Ownd for AI agents

A read-only [Model Context Protocol](https://modelcontextprotocol.io) server that lets an AI agent browse Ownd's games, work out what owning one costs, read a live game's public dashboard, check the network and verify an ownership licence on chain.
No tool moves money, signs anything or needs a player's key, and there is nothing to log in to.
One server per network: the testnet server reports test CKB, with dollars at a fixed demo rate of 1 CKB = 1 US cent; the mainnet server (`OWND_NETWORK=mainnet`) reports real CKB at the deployment's market rate.

It is built on the official TypeScript MCP SDK, v2 (`@modelcontextprotocol/server`), and serves clients of both the 2025 and the 2026-07-28 protocol revisions.

## Tools

| Tool | Input | What it returns |
|---|---|---|
| `list_games` | none | Every live game: price in dollars, CKB and shannons; average charge per paid minute; free minutes; minutes to own; author, developer, code licence and source; play URL (`https://tryownd.site/play/<slug>`) and game page URL (`https://tryownd.site/g/<slug>`). |
| `get_game` | `slug` | The same for one game, plus a plain explanation of what owning it costs from zero minutes. |
| `ownership_cost` | `slug`, `minutesAlreadyPlayed` (whole minutes, default 0) | Percent owned, free minutes left, minutes and paid minutes left, what is paid so far, what is left to pay (split into the developer's share and Ownd's fee) and the next minute's exact charge. Computed with the pricing functions in `@ownd/core`, exact to the shannon. It is a calculation from the minutes you give, not a lookup of a real player. |
| `game_dashboard` | `slug` | The public dashboard of a live pilot game: minutes, players, paying players, revenue, Ownd's fee, revenue per 1,000 minutes against an ads baseline, drop-off by minute, levels, the A/B funnel and recent payment hashes. |
| `verify_licence` | `txHash` | Runs the on-chain licence checks of `@ownd/chain` (the same code as `ops/src/verify-chain.ts`): committed transaction, official Spore deployment whose code really hashes to its code hash, Ownd licence content naming the cell's owner, the player's own lock, a signature that recovers to Ownd's published licence key, and a deposit that covers the cell. Returns every check with its evidence and the decoded licence. |
| `network_status` | none | API health (database, payment hub, game uploads), the Fiber hub's public key and dial address, and Ownd's licence issuer key. |

Every tool returns structured JSON (with an output schema) plus a short text summary, and is annotated read-only.
Errors (unknown slug, API down, RPC timeout) come back as tool errors with a sentence an agent can act on.

## Resources

- `ownd://how-it-works`: a short Markdown explanation of the model (free minutes, per-minute payments over Fiber, the 90/10 split, the cap at the price, the Spore licence).
- `ownd://games/{slug}`: one game as JSON; the template lists every live game and completes slugs.

## Use the hosted server

Streamable HTTP endpoint: `https://mcp.tryownd.site/mcp` (stateless, no authentication).
The mainnet deployment has its own server at `https://mcp.mainnet.tryownd.site/mcp` (`OWND_NETWORK=mainnet`): the same tools, reporting mainnet games, real-CKB prices at the deployment's rate, and mainnet licences.

Claude Code:

```bash
claude mcp add --transport http ownd https://mcp.tryownd.site/mcp
```

Claude Desktop or claude.ai: open Settings, then Connectors, choose "Add custom connector" and paste `https://mcp.tryownd.site/mcp`.
To configure it in `claude_desktop_config.json` instead, bridge it through `mcp-remote`:

```json
{
  "mcpServers": {
    "ownd": {
      "command": "npx",
      "args": ["-y", "mcp-remote@0.18.3", "https://mcp.tryownd.site/mcp"]
    }
  }
}
```

Cursor (`~/.cursor/mcp.json`, or `.cursor/mcp.json` in a project):

```json
{
  "mcpServers": {
    "ownd": {
      "url": "https://mcp.tryownd.site/mcp"
    }
  }
}
```

## Run it locally over stdio

From a clone of this repository, after `pnpm install`, the client starts the server itself.
Use an absolute path: clients do not start servers in the repository's directory, and the launcher resolves everything from its own location.

Claude Code:

```bash
claude mcp add ownd -- node /path/to/ownd/apps/mcp/bin/ownd-mcp.mjs
```

Claude Desktop (`~/Library/Application Support/Claude/claude_desktop_config.json` on macOS, `%APPDATA%\Claude\claude_desktop_config.json` on Windows):

```json
{
  "mcpServers": {
    "ownd": {
      "command": "node",
      "args": ["/path/to/ownd/apps/mcp/bin/ownd-mcp.mjs"]
    }
  }
}
```

Cursor (`~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "ownd": {
      "command": "node",
      "args": ["/path/to/ownd/apps/mcp/bin/ownd-mcp.mjs"]
    }
  }
}
```

Add `"env": { "OWND_API_URL": "http://127.0.0.1:43001", "OWND_SITE_URL": "http://localhost:43000" }` to point it at a local stack started with `pnpm dev`.

From the repository you can also run `pnpm --silent --filter @ownd/mcp start`.
Keep `--silent`: without it pnpm prints a script banner on stdout, which is the protocol channel in stdio mode.

## Run it over HTTP

```bash
pnpm --silent --filter @ownd/mcp start:http
```

This serves `http://127.0.0.1:43003/mcp` and `GET /healthz`.
`--port` and `--host` override the address; the server accepts only `localhost`, `127.0.0.1` and `[::1]` in the Host header (DNS-rebinding protection) unless `OWND_MCP_ALLOWED_HOSTS` names more.
Behind Caddy (`infra/gcp/Caddyfile`, site `mcp.<domain>`) the proxy rewrites Host to the upstream address, so no extra names are needed.

| Variable | Default |
|---|---|
| `OWND_API_URL` | `https://api.tryownd.site` (mainnet: `https://api.mainnet.tryownd.site`) |
| `OWND_SITE_URL` | `https://tryownd.site` (mainnet: `https://mainnet.tryownd.site`) |
| `OWND_MCP_HOST`, `OWND_MCP_PORT` | `127.0.0.1`, `43003` |
| `OWND_MCP_ALLOWED_HOSTS` | none (comma-separated extra Host names) |
| `OWND_API_TIMEOUT_MS` | `10000` per API request |
| `OWND_CHAIN_DEADLINE_MS` | `30000` per licence verification |
| `CKB_RPC_URL` | public testnet nodes, over HTTP |

## Hosting

The VM runs it as `ownd-mcp.service` (`infra/gcp/systemd/`), with optional overrides in `/etc/ownd/mcp.env`.
`infra/gcp/deploy.sh backend` installs and enables the unit, reloads Caddy and restarts it with the API and the game host.

## Tests

```bash
pnpm --filter @ownd/mcp test
```

Every tool and resource is exercised through the SDK's in-memory transport against a fake API built from responses recorded from the live one; licence checks replay recorded CKB testnet answers (`@ownd/chain/testing`).
The HTTP transport is tested with the SDK's Streamable HTTP client on a free port in 43070-43099, and the stdio launcher with the SDK's stdio client from an unrelated working directory.
`pnpm --filter @ownd/mcp test:live` calls every tool against the live API and testnet over both transports.
