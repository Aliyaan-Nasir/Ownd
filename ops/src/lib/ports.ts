/**
 * Port map. This Mac is shared with other projects: Ownd uses only 43000-43099.
 * Never use the Fiber (8227/8228) or framework default ports.
 */
export const PORTS = {
  web: 43000,
  api: 43001,
  gamehost: 43002,
  mcp: 43003, // apps/mcp Streamable HTTP (/mcp, /healthz)
  hubP2p: 43010, // TCP and WebSocket on one port (reuse_port_for_websocket)
  hubRpc: 43011,
  hubWsProxy: 43012, // chaos proxy in front of hubP2p for network-cut drills
  dev1P2p: 43020,
  dev1Rpc: 43021,
  dev2P2p: 43030,
  dev2Rpc: 43031,
  playerP2p: 43040, // native "player simulator" node used by spikes and soak
  playerRpc: 43041,
  playerProxy: 43042, // chaos proxy between player simulator and hub
  postgres: 43050,
  e2eWeb: 43060,
  e2eApi: 43061,
  e2eGamehost: 43062,
  harness: 43064, // browser wallet harness (spikes 1b and 3, browser soak)
  // Watchtower node for in-page wallets (testnet): its RPC is reached only through the API's relay.
  wtP2p: 43033,
  wtRpc: 43034,
  // Mainnet rules rehearsed on testnet (this Mac only): a fresh hub and developer node with mainnet settings.
  rhubP2p: 43013,
  rhubRpc: 43014,
  rdevP2p: 43023,
  rdevRpc: 43024,
  // Mainnet deployment (the GCP host): its own API, game host, nodes and watchtower.
  // The rehearsal stack's own web app, API and game host (this Mac).
  rWeb: 43086,
  rApi: 43087,
  rGamehost: 43088,
  apiMain: 43005,
  gamehostMain: 43006,
  mcpMain: 43007,
  hubMainP2p: 43015,
  hubMainRpc: 43016,
  devMainP2p: 43025,
  devMainRpc: 43026,
  wtMainP2p: 43035,
  wtMainRpc: 43036,
  // 43070-43099: slices of five ports for test servers (43075-43079: API tests; 43080-43084: Playwright; 43085: game host TLS test; 43086-43088: the rehearsal stack).
} as const;
