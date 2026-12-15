/**
 * The Ownd MCP server: read-only tools and resources over Ownd's public API and its CKB network (OWND_NETWORK).
 * No tool moves money, signs anything or needs a player's key; there is nothing to authenticate.
 * `createServerFactory` returns a factory because the HTTP transport builds a fresh server per request.
 */
import { readFileSync } from "node:fs";
import { McpServer, ResourceTemplate, type CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import { TX_HASH_RE, VerifyTimeoutError, type LicenceVerification } from "@ownd/chain";
import { mcpChain, moneyNote } from "./network";
import { SLUG_RE } from "@ownd/core";
import { OwndApiError, type OwndApi } from "./api";
import { SERVER_NAME, SERVER_VERSION } from "./config";
import {
  costSchema,
  costSummary,
  dashboardView,
  dashboardViewSchema,
  gameSchema,
  gameView,
  ownershipCost,
  ownershipExplanation,
} from "./present";

export const HOW_IT_WORKS_URI = "ownd://how-it-works";
const HOW_IT_WORKS = readFileSync(new URL("./how-it-works.md", import.meta.url), "utf8");

/** The how-it-works Markdown for the configured network: its money sentence, its name and its licence key. */
export function howItWorks(): string {
  const chain = mcpChain();
  return HOW_IT_WORKS.replaceAll("{{MONEY_NOTE}}", moneyNote()).replaceAll("{{NETWORK}}", chain.label).replaceAll("{{LICENCE_PUBKEY}}", chain.licencePubkey);
}

export interface ServerDeps {
  api: OwndApi;
  siteUrl: string;
  /** Runs the on-chain licence checks (packages/chain). */
  verifyLicence: (txHash: string) => Promise<LicenceVerification>;
}

const instructions = () => [
  `Ownd is a store for short web games on ${mcpChain().label}: the first minutes are free, then the play page pays per minute over the Fiber Network until the game's price is reached, and the player's own key mints a Spore licence.`,
  "This server is read-only and needs no account: use list_games to find games and slugs, get_game for one game, ownership_cost to work out what is left to pay after some minutes of play, game_dashboard for a live game's public figures, verify_licence to check a licence transaction on chain, and network_status for the API and payment hub.",
  "Read the ownd://how-it-works resource for the model in full.",
  moneyNote(),
].join(" ");

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

const slugInput = z
  .string()
  .regex(SLUG_RE, "a game slug: lower-case letters, digits and dashes")
  .describe('The game\'s slug, as returned by list_games (for example "cube-composer")');

function ok<T extends object>(summary: string, data: T) {
  return { content: [{ type: "text" as const, text: summary }, { type: "text" as const, text: JSON.stringify(data, null, 2) }], structuredContent: data };
}

function fail(e: unknown, slug?: string): CallToolResult & { isError: true } {
  let text: string;
  if (e instanceof OwndApiError && e.code === "not_found" && slug) text = `No live game with slug "${slug}". Call list_games for the available slugs.`;
  else if (e instanceof OwndApiError) text = `Ownd API error (${e.code}): ${e.message}`;
  else if (e instanceof VerifyTimeoutError) text = e.message;
  else text = `Unexpected error: ${(e as Error).message ?? String(e)}`;
  return { isError: true, content: [{ type: "text", text }] };
}

const verificationSchema = z.object({
  txHash: z.string(),
  explorerUrl: z.string(),
  ok: z.boolean().describe("True only when every check passed: this is a genuine Ownd licence"),
  checks: z.array(z.object({ name: z.string(), ok: z.boolean(), detail: z.string() })),
  licence: z
    .object({
      game: z.string(),
      paidShannons: z.string(),
      paidCkb: z.string(),
      paidUsd: z.string(),
      issuedAt: z.string(),
      playerLockHash: z.string(),
      ownerAddress: z.string().nullable(),
      sporeId: z.string(),
      depositCkb: z.string(),
    })
    .nullable()
    .describe("The decoded licence, when the transaction carries one"),
});

const networkSchema = z.object({
  network: z.enum(["CKB testnet", "CKB mainnet"]),
  site: z.string(),
  api: z.object({
    url: z.string(),
    reachable: z.boolean(),
    healthy: z.boolean().nullable().describe("Database up and the payment hub answering"),
    database: z.boolean().nullable(),
    hubReachableFromApi: z.boolean().nullable(),
    gameUploads: z.boolean().nullable(),
    serverTime: z.string().nullable(),
    error: z.string().nullable(),
  }),
  hub: z.object({
    pubkey: z.string().nullable().describe("The Fiber hub's node public key"),
    dialAddress: z.string().nullable().describe("Multiaddr a Fiber node dials to reach the hub (WebSocket over TLS)"),
    error: z.string().nullable(),
  }),
  licenceIssuerPubkey: z.string().describe("The key that signs every Ownd licence"),
  checkedAt: z.string(),
});

export function createServerFactory(deps: ServerDeps): () => McpServer {
  const { api, siteUrl } = deps;
  return () => {
    const server = new McpServer(
      { name: SERVER_NAME, title: "Ownd", version: SERVER_VERSION, websiteUrl: siteUrl },
      // stdout is the protocol channel in stdio mode: SDK diagnostics go to stderr, never to console.debug (stdout).
      { instructions: instructions(), logger: { warn: (...a: unknown[]) => process.stderr.write(`[ownd-mcp] ${a.map(String).join(" ")}\n`) } },
    );

    server.registerTool(
      "list_games",
      {
        title: "List Ownd games",
        description:
          "List every game open to players on Ownd, with its price (dollars at the deployment's display rate, CKB and exact shannons), the average charge per paid minute, free minutes, minutes of play until owned, author credit, code licence, play URL and game page URL. Start here to find a game's slug.",
        inputSchema: z.object({}),
        outputSchema: z.object({ games: z.array(gameSchema), note: z.string() }),
        annotations: { title: "List Ownd games", ...READ_ONLY },
      },
      async () => {
        try {
          const games = (await api.games()).map((g) => gameView(g, siteUrl));
          const lines = games.map(
            (g) => `- ${g.title} (${g.slug}) by ${g.author}: own it for ${g.price.usd} (${g.price.ckb}); ${g.freeMinutes} free minutes, then about ${g.ratePerMinute.usd} a minute; owned after ${g.minutesToOwn} minutes. Play: ${g.playUrl}`,
          );
          const summary = games.length ? `${games.length} game${games.length === 1 ? "" : "s"} on Ownd:\n${lines.join("\n")}\n${moneyNote()}` : "No games are open to players right now.";
          return ok(summary, { games, note: moneyNote() });
        } catch (e) {
          return fail(e);
        }
      },
    );

    server.registerTool(
      "get_game",
      {
        title: "Get one Ownd game",
        description:
          "Everything about one game: price, per-minute rate, free minutes, minutes to own, author, licence, source, play URL and game page URL, plus a plain-language explanation of what owning it costs starting from zero minutes played.",
        inputSchema: z.object({ slug: slugInput }),
        outputSchema: z.object({ game: gameSchema, ownershipFromZero: z.string() }),
        annotations: { title: "Get one Ownd game", ...READ_ONLY },
      },
      async ({ slug }) => {
        try {
          const game = gameView(await api.game(slug), siteUrl);
          const ownershipFromZero = ownershipExplanation(game);
          return ok(`${game.title} by ${game.author} (${game.licence}). ${ownershipFromZero}\nPlay: ${game.playUrl}\nGame page: ${game.storeUrl}`, { game, ownershipFromZero });
        } catch (e) {
          return fail(e, slug);
        }
      },
    );

    server.registerTool(
      "ownership_cost",
      {
        title: "Cost left to own a game",
        description:
          "Work out how many more minutes of play, and how much more money, until a player owns a game, given how many whole minutes they have already played. Uses the game's current price and Ownd's own pricing rules (exact to the shannon), including the split between the developer and Ownd's fee. This is a calculation from the number of minutes you give; it does not look up any real player's progress (this server has no access to player accounts).",
        inputSchema: z.object({
          slug: slugInput,
          minutesAlreadyPlayed: z
            .number()
            .int()
            .min(0)
            .max(100_000)
            .default(0)
            .describe("Whole minutes of active play so far, free minutes included (0 for a new player)"),
        }),
        outputSchema: costSchema,
        annotations: { title: "Cost left to own a game", ...READ_ONLY },
      },
      async ({ slug, minutesAlreadyPlayed }) => {
        try {
          const game = await api.game(slug);
          const cost = ownershipCost(game, minutesAlreadyPlayed);
          return ok(costSummary(game, cost), cost);
        } catch (e) {
          return fail(e, slug);
        }
      },
    );

    server.registerTool(
      "game_dashboard",
      {
        title: "A live game's public dashboard",
        description:
          "The public dashboard of a game Ownd runs for its pilot: minutes played, players and paying players, revenue, Ownd's fee and the developer's share, revenue per 1,000 minutes against an ads baseline, drop-off by minute, levels reached, the A/B funnel of the game page headline and the most recent per-minute payments with their payment hashes. Figures come from real Fiber payments on the deployment's network.",
        inputSchema: z.object({ slug: slugInput }),
        outputSchema: dashboardViewSchema,
        annotations: { title: "A live game's public dashboard", ...READ_ONLY },
      },
      async ({ slug }) => {
        try {
          const d = dashboardView(await api.dashboard(slug));
          const t = d.totals;
          const last = d.recentPayments[0];
          const summary = [
            `${d.game.title}: ${t.minutesPlayed} minutes played by ${t.players} players (${t.payingPlayers} paying), ${t.paidMinutes} paid minutes.`,
            `Revenue ${t.revenue.usd} (${t.revenue.ckb}): ${t.developerShare.usd} to the developer, ${t.owndFee.usd} Ownd fee.`,
            `Revenue per 1,000 minutes ${t.revenuePer1000Minutes.usd} against ${t.adsBaselinePer1000Minutes.lowUsd}-${t.adsBaselinePer1000Minutes.highUsd} from ads.`,
            last ? `Latest payment: minute ${last.minute}, ${last.paymentHash}, arrived ${last.arrivedAt ?? "pending"}.` : "No payments yet.",
            moneyNote(),
          ].join(" ");
          return ok(summary, d);
        } catch (e) {
          if (e instanceof OwndApiError && e.code === "not_found")
            return { isError: true, content: [{ type: "text", text: `No public dashboard for "${slug}": dashboards are public only for the live games Ownd runs. Call list_games for their slugs.` }] };
          return fail(e, slug);
        }
      },
    );

    server.registerTool(
      "verify_licence",
      {
        title: "Verify an Ownd licence on chain",
        description:
          `Check that a ${mcpChain().label} transaction holds a genuine Ownd ownership licence, from public chain data alone: the transaction is committed; an output uses an official Spore deployment whose on-chain code really hashes to its code hash; the content is an Ownd licence naming the cell's owner; the cell is held by the player's own key; the licence signature recovers to Ownd's published licence key; and the deposit covers the cell. Returns every check with its evidence and the decoded licence (game, amount paid, date, owner).`,
        inputSchema: z.object({
          txHash: z.string().regex(TX_HASH_RE, "a 32-byte transaction hash: 0x followed by 64 hex digits").describe(`The licence's ${mcpChain().label} transaction hash (the mint transaction)`),
        }),
        outputSchema: verificationSchema,
        annotations: { title: "Verify an Ownd licence on chain", ...READ_ONLY },
      },
      async ({ txHash }) => {
        try {
          const v = await deps.verifyLicence(txHash);
          const failed = v.checks.filter((c) => !c.ok);
          const head = v.ok
            ? `Genuine Ownd licence: ${v.licence!.game}, paid ${v.licence!.paidCkb} (${v.licence!.paidUsd}), issued ${v.licence!.issuedAt}, held by ${v.licence!.ownerAddress}. All ${v.checks.length} checks passed.`
            : `Not a valid Ownd licence: ${failed.length} check(s) failed (${failed.map((c) => `${c.name}: ${c.detail}`).join("; ")}).`;
          return ok(`${head}\nExplorer: ${v.explorerUrl}`, v);
        } catch (e) {
          return fail(e);
        }
      },
    );

    server.registerTool(
      "network_status",
      {
        title: "Ownd network status",
        description:
          "Whether Ownd's API is up (database, payment hub, game uploads) and the Fiber hub's public key and dial address, plus the public key that signs every Ownd licence. Use it to check the service before sending someone to play.",
        inputSchema: z.object({}),
        outputSchema: networkSchema,
        annotations: { title: "Ownd network status", ...READ_ONLY },
      },
      async () => {
        const [health, hub] = await Promise.allSettled([api.health(), api.hub()]);
        const errText = (r: PromiseRejectedResult) => (r.reason instanceof Error ? r.reason.message : String(r.reason));
        const h = health.status === "fulfilled" ? health.value : null;
        const status = {
          network: mcpChain().label as "CKB testnet" | "CKB mainnet",
          site: siteUrl,
          api: {
            url: api.baseUrl,
            reachable: h !== null,
            healthy: h?.ok ?? null,
            database: h?.db ?? null,
            hubReachableFromApi: h?.hub.ok ?? null,
            gameUploads: h?.builds ?? null,
            serverTime: h ? new Date(h.time).toISOString() : null,
            error: health.status === "rejected" ? errText(health) : null,
          },
          hub: {
            pubkey: hub.status === "fulfilled" ? hub.value.pubkey : (h?.hub.pubkey ?? null),
            dialAddress: hub.status === "fulfilled" ? hub.value.peerAddress : null,
            error: hub.status === "rejected" ? errText(hub) : null,
          },
          licenceIssuerPubkey: mcpChain().licencePubkey,
          checkedAt: new Date().toISOString(),
        };
        const summary = !h
          ? `Ownd API unreachable: ${status.api.error}`
          : `Ownd API ${h.ok ? "healthy" : "degraded"} (database ${h.db ? "up" : "down"}, hub ${h.hub.ok ? "up" : "down"}). Hub ${status.hub.pubkey ?? "unknown"} at ${status.hub.dialAddress ?? `unknown address (${status.hub.error})`}.`;
        return ok(summary, status);
      },
    );

    server.registerResource(
      "how-it-works",
      HOW_IT_WORKS_URI,
      { title: "How Ownd works", description: "Free minutes, per-minute payments over Fiber, the 90/10 split, the cap at the price and the Spore licence.", mimeType: "text/markdown" },
      async (uri) => ({ contents: [{ uri: uri.href, mimeType: "text/markdown", text: howItWorks() }] }),
    );

    server.registerResource(
      "game",
      new ResourceTemplate("ownd://games/{slug}", {
        list: async () => ({
          resources: (await api.games()).map((g) => ({
            uri: `ownd://games/${g.slug}`,
            name: g.slug,
            title: g.title,
            description: g.blurb,
            mimeType: "application/json",
          })),
        }),
        complete: { slug: async (prefix) => (await api.games()).map((g) => g.slug).filter((s) => s.startsWith(prefix)) },
      }),
      { title: "An Ownd game", description: "One game as JSON: price, per-minute rate, free minutes, minutes to own, credits and URLs.", mimeType: "application/json" },
      async (uri, variables) => {
        const slug = String(variables.slug);
        if (!SLUG_RE.test(slug)) throw new Error(`invalid game slug "${slug}"`);
        const game = gameView(await api.game(slug), siteUrl);
        return { contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify({ game, ownershipFromZero: ownershipExplanation(game) }, null, 2) }] };
      },
    );

    return server;
  };
}
