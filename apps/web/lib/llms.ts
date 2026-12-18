/** The text served at /llms.txt and /llms-full.txt (https://llmstxt.org), built from live game data. */
import type { GamePublic } from "@ownd/core";
import { CHAIN, explorerTxUrl, IS_MAINNET, NETWORK, NETWORK_RULES, OTHER_NETWORK_URL, rateNote } from "./env";
import { API_URL, centsPerMinute, dollars, HOSTED, MCP_URL, REPO_URL, SITE_URL, TAGLINE, VIDEO_URL, X_URL } from "./site";

/** A licence minted by a player's own key on each network (docs/evidence.md and the README); both verify 11 of 11 checks. */
export const EXAMPLE_LICENCE_TX = {
  testnet: "0xb6d8b2c580d6f30c266f1f8bdc35c48f5bf608295b674effd663cd98547e885d",
  mainnet: "0xa652ea7a82ec5548c4be17df9b795e2b172b1fb936d7aa9067f7929b18e96724",
} as const;

const doc = (path: string) => `${REPO_URL}/blob/main/${path}`;

function gameLine(g: GamePublic): string {
  return `- [${g.title}](${SITE_URL}/g/${g.slug}): by ${g.authorCredit} (${g.licenceSpdx}). ${dollars(g.priceShannons)} to own, ${centsPerMinute(g.rateShannons)} a minute after ${g.freeMinutes} free minutes; owned after about ${g.minutesToOwn} minutes of play. Play: ${SITE_URL}/play/${g.slug}`;
}

export function llmsTxt(games: GamePublic[]): string {
  const licenceTx = EXAMPLE_LICENCE_TX[NETWORK];
  // The other network's MCP server, when the network switch leads to Ownd's own deployment of it.
  const other = HOSTED[IS_MAINNET ? "testnet" : "mainnet"];
  const otherMcp = OTHER_NETWORK_URL === other.site ? other.mcp : null;
  return `# Ownd

> ${TAGLINE} Ownd is a play page and small store for short indie web games on the Fiber Network (${CHAIN.label}): the first 10 minutes are free, then the page pays a few cents for each minute of real play from a wallet inside the page, and when the payments reach the game's price the player's own key mints an ownership licence (a Spore) on CKB.

${IS_MAINNET ? `Every payment is a real Fiber payment in CKB on mainnet, shown in dollars at ${rateNote()}; amounts are capped for the pilot.` : "Prices are shown in dollars at a fixed 1 CKB = 1 cent; every payment is a real Fiber payment on CKB testnet with test money."}${OTHER_NETWORK_URL ? `\nOwnd also runs on ${IS_MAINNET ? "CKB testnet, free with test CKB" : "CKB mainnet with real CKB"}: ${OTHER_NETWORK_URL}/llms.txt` : ""}
Developers receive 90% of every minute on their own Fiber node within a second; Ownd keeps 10% as the hub's routing fee.
Source: ${REPO_URL} (source-available under the Ownd Community License 1.0).
Demo video: ${VIDEO_URL}
X: ${X_URL}

## Games

${games.length ? games.map(gameLine).join("\n") : `- [Library](${SITE_URL}/library): the current game list`}

## For AI agents

- [MCP server](${MCP_URL}): Streamable HTTP Model Context Protocol server for ${CHAIN.label}, stateless, no authentication, read-only tools: list_games, get_game, ownership_cost, game_dashboard, verify_licence, network_status.
- [MCP server description](${SITE_URL}/.well-known/mcp.json): the endpoint, transport, tools and network as JSON.${otherMcp ? `\n- [MCP server for ${IS_MAINNET ? "CKB testnet" : "CKB mainnet"}](${otherMcp}): the same tools on the other network.` : ""}
- [OpenAPI 3.1](${SITE_URL}/openapi.json): the public read-only API routes and their response shapes.
- [Full explanation](${SITE_URL}/llms-full.txt): how payments, ownership, licences and the developer split work, in one file.
- [Public API: games](${API_URL}/api/games): JSON list of live games with prices in shannons (1 CKB = 100,000,000 shannons).
- [Review in 10 minutes](${doc("docs/review.md")}): what to try, which tests to run and how to check the on-chain claims.
- [Repository llms.txt](${doc("llms.txt")}): where each part of the code lives.

## Pages

- [Home](${SITE_URL}/): what Ownd is, how a minute is paid, and a few live games.
- [Library](${SITE_URL}/library): every live game, with its price and your progress toward owning it.
- Game page (${SITE_URL}/g/<slug>): one game's price, rate, licence and credit; Play opens ${SITE_URL}/play/<slug>.
- [Licences](${SITE_URL}/licences): the games this browser's wallet owns, each with its Spore on CKB.
- [Wallet](${SITE_URL}/wallet): the in-page wallet, its payment channel, and locked versus spendable CKB.
- [Settings](${SITE_URL}/settings): the daily budget, the network and its display rate, and how this browser's wallet is protected.
- [How it works](${SITE_URL}/about): where the money goes and who controls it.
- [For developers](${SITE_URL}/dev): sign in with a CKB wallet, see your games' dashboards; pilot dashboards at ${SITE_URL}/dev/pilot/<slug>.
- [List a game](${SITE_URL}/dev/new): upload an HTML5 zip, set a price and a typical playthrough length.
- [Phone check](${SITE_URL}/play/diagnostics): checks in about 20 seconds that a device can run the in-page wallet.
- [Sitemap](${SITE_URL}/sitemap.xml): every public page.

## Evidence

- [Recorded runs](${doc("docs/evidence.md")}): every measured number, on testnet and mainnet, with transaction hashes and the command that reproduces it.
- [An Ownd licence on ${CHAIN.label}](${explorerTxUrl(licenceTx)}): transaction ${licenceTx}; check it with the verify_licence MCP tool or \`pnpm ops src/verify-chain.ts${IS_MAINNET ? " --mainnet" : ""} ${licenceTx}\` from the repository.
- [Tests](${doc("docs/testing.md")}): what each test suite covers; \`pnpm verify\` runs them all.

## Optional

- [Fiber Network](https://www.fiber.world/): the payment channel network Ownd pays over.
- [Spore protocol](https://github.com/sporeprotocol/spore-contract): the on-chain digital object standard used for licences.
- [Licence](${doc("LICENSE")}): Ownd Community License 1.0. Anyone may run, study, change and share Ownd; building it into a different product needs written permission.
- [Security](${doc("SECURITY.md")}): every protection and how it is tested.
`;
}

export function llmsFullTxt(games: GamePublic[]): string {
  return `${llmsTxt(games)}
## How a session works

1. The player opens a game and presses Play. The game starts at once; meanwhile a Fiber node starts inside the page, ${NETWORK_RULES.sponsor ? "Ownd's testnet treasury funds it" : "the player protects it with a passkey and adds their own CKB"}, and it opens a one-way payment channel to Ownd's hub (about 90 seconds, during the free minutes).
2. The first 10 minutes are free. Progress shows as "% owned": a ring that fills as the player plays.
3. At minute 10 the game pauses once and asks to continue, showing the per-minute rate, the cap (the game's price) and a daily budget. ${IS_MAINNET ? "One tap approves" : "One passkey approval protects the wallet's keys"}; after that there is nothing to confirm each minute.
4. Each paid minute is paid one minute ahead: the developer's node issues an invoice for 90% of the minute, and the page pays it through the hub, which keeps 10% in flight. The ring only moves when a payment succeeds.
5. The game pauses, and billing stops, whenever the tab is hidden, the player is idle, the game is not responding, or the player pauses.
6. When the payments reach the price, billing stops for good and the player mints a licence with their own key: a Spore on CKB signed by Ownd's licence key on ${CHAIN.label} (public key ${CHAIN.licencePubkey}). From then on the game is "Owned - no meter".

## Money

- The player never pays more than the price: the API never issues an invoice above what is left under the cap.
- Ownd's servers never hold a wallet's keys or a player balance; money stays in the player's channel until each minute is paid.
- A crash during a paid minute makes the next minute free (up to three times a day per game).
- Developers see every paid minute, drop-off by minute and level, and revenue on a live dashboard.

## Verifying a licence

A licence is a Spore cell whose content is compact JSON: game slug, the player's lock hash, the amount paid in shannons, the issue time, and Ownd's signature over "ownd-licence:v1:<game>:<player lock hash>:<paid>:<time>".
The verify_licence MCP tool checks a licence transaction end to end: the official Spore code, the player's ownership and the signature.

## Public API (read-only)

Described in OpenAPI 3.1 at ${SITE_URL}/openapi.json. The site forwards /api to the API, so each path also works on ${SITE_URL}.

- GET ${API_URL}/api/games: live games.
- GET ${API_URL}/api/games/<slug>: one game.
- GET ${API_URL}/api/games/<slug>/dashboard: a pilot game's public dashboard.
- GET ${API_URL}/api/hub: the hub's public key and dial address.
- GET ${API_URL}/api/network: the network, its rules (sponsor or deposit, caps) and whether new wallets are admitted.
- GET ${API_URL}/api/health: service health.
- GET ${API_URL}/api/play-token/key: the public key game servers verify play tokens with.
- POST ${API_URL}/api/play-token/verify: checks a play token online (body: token and game slug).

## MCP

- Endpoint: ${MCP_URL} (Streamable HTTP, stateless, no authentication). Claude Code: \`claude mcp add --transport http ownd ${MCP_URL}\`.
- Tools: list_games, get_game (slug), ownership_cost (slug, minutesAlreadyPlayed), game_dashboard (slug), verify_licence (txHash), network_status.
- Resources: ownd://how-it-works (Markdown) and ownd://games/{slug} (JSON).
- Setup for other clients: ${doc("apps/mcp/README.md")}.
`;
}
