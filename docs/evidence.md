# Evidence: what was measured on CKB testnet and mainnet

Every number below comes from a recorded run with fnn v0.10.1 (hub and developer nodes run by us) and fiber-js 0.10.1 in Chromium.
Runs are on Fiber testnet unless they say they ran on CKB mainnet with real CKB, as the first mainnet purchase and the mainnet cleared-browser drill did.
Transaction links open the CKB testnet explorer; the mainnet sections give their transaction hashes.
The scripts that produced them are in `ops/src/spikes/` and `ops/src/harness/`, and each can be re-run with the command shown.
The sites now live at https://tryownd.site (testnet) and https://mainnet.tryownd.site (mainnet); runs below name the address they ran on, and those earlier vercel.app addresses still serve.

## Money path (spike 1, native and browser payer)

- Topology: player node, one-way private 500 CKB channel to the hub, then a private 10,000 CKB hub-to-developer channel with a forwarding fee of 111,111 parts per million.
- One 3 CKB minute: the developer's invoice is 270,000,027 shannons, the hub's fee is 29,999,973 shannons, and the player pays exactly 300,000,000 shannons.
- Measured: the player's balance fell by exactly 300,000,000, the developer's rose by exactly 270,000,027, and the fee reported by the payer was 29,999,973 (10% of the minute).
- The developer node's invoice reached `Paid` 209 ms after the native payer sent it; a browser payer took 278-357 ms end to end.
- The evidence record (custom record `0x1`, signed play evidence) was accepted by every node on the route.
- A hop hint toward a private channel only works when the invoice is created with `allow_trampoline_routing: true`; without it fnn rejects the payment with "invoice does not support hop hints". Every Ownd invoice sets it.
- Reproduce: `pnpm ops src/spikes/spike1-fee-route.ts` and `pnpm ops src/harness/spike-browser.ts` (with `pnpm ops src/svc.ts start harness`).

## Spendable balance (spike 4)

- A 500 CKB one-way channel paid 133 minutes of 3 CKB (399 CKB) before the next payment failed; the remaining 100 CKB is the channel reserve.
- Payment latency over 132 consecutive minutes: p50 107 ms, p95 109 ms (native payer, local hub).
- The failure text when the channel is empty is "Insufficient balance: max outbound liquidity ... is insufficient"; the play page shows it as "Your wallet is low".
- Reproduce: `pnpm ops src/spikes/spike4-spendable.ts`.

## Licence size (spike 2)

- A Spore cell costs a fixed 166 bytes of overhead (capacity, lock, Spore type script, SporeData header with `application/json`) plus its content, at 1 CKB per byte.
- The first licence design (545 bytes of JSON) needed 711 CKB: [mint](https://testnet.explorer.nervos.org/transaction/0xbb564ac885741d32f8aa46ae88593b07969638f2c95d512585a09749d97355c5), confirmed in 45 s, then melted to return the deposit.
- Ownd now writes a compact, self-verifying licence (game, player lock hash, amount paid, time, and Ownd's licence-key signature over those fields): 268 bytes and a 434 CKB deposit.
- A licence minted by a player's own key in the end-to-end journey: [transaction](https://testnet.explorer.nervos.org/transaction/0xb6d8b2c580d6f30c266f1f8bdc35c48f5bf608295b674effd663cd98547e885d), Spore id `0x32c691402c7c80c5456cf33d30e3d8593e6a235df940b29f8363c8827f5c5cc2`.
- The deposit is the player's own CKB, held in the licence cell their key controls.

## Passkey on an existing wallet (spike 3)

- The wallet starts with plain keys so the free minutes begin at once; at minute 10 a passkey with the WebAuthn PRF extension wraps both keys (HKDF-SHA256 to AES-256-GCM) and the plaintext copy is deleted.
- Measured with a Chrome DevTools virtual authenticator: wrapping took 41 ms and did not restart the node; the next payment succeeded; after a reload the wallet came up locked, the passkey unlocked the same node public key and the same channel, and a payment succeeded.
- A second tab on the same wallet is refused by a Web Lock ("Open in another tab").
- Reproduce: `pnpm ops src/harness/spike-browser.ts`.

## Network cuts and the browser node (spike 5)

- fnn does not redial a dropped peer by itself; Ownd's wallet redials.
- In the browser, fiber-js does not notice a dead WebSocket for about 50 s, while fiber-lib force-closes a channel whose payment message has gone unacknowledged for 30 s (`PEER_CHANNEL_RESPONSE_TIMEOUT`). The first browser cut drill reproduced this, which led to the fix below.
- Fix in the wallet: a payment still in flight after 3 s means the link is dead, so the wallet drops the hub connection and redials every second; the browser `offline` and `online` events do the same.
- After the fix, a 20 s cut that began as a payment was being sent ended with the payment succeeding 0.6 s after the network returned, with no force-close and no double charge.
- Native two-hour soak (120 payments of 3 CKB, one a minute, through a chaos proxy): 120 of 120 succeeded on the first try, p50 264 ms, p95 317 ms, worst 793 ms, no double charge, and no force-close through a 20 s cut between payments (minute 30) and a 20 s cut right after a payment's message was sent (minute 70).
- Browser two-hour soak (the real fiber-js node in headless Chromium, through a chaos proxy in front of the hub's WebSocket): 120 of 120 minutes paid, p50 264 ms, p95 357 ms, no force-close; the payment caught by the cut between payments finished in 2.0 s, and the one cut 60 ms after it started finished in 21.5 s, as soon as the 20 s outage ended.
- Reproduce: `pnpm ops src/spikes/spike5-soak.ts` (native) and `pnpm ops src/harness/soak-browser.ts` (browser).

## End-to-end journey (live)

- Through the real API, the real browser wallet and the testnet nodes, with 3-second minutes: register with a signed nonce, sponsored funding, channel open, 35 paid minutes of Cube Composer (p50 227 ms, p95 288 ms), ownership at exactly 100 CKB, the licence minted by the player's key and confirmed on chain by the API, three minutes of Elevator Saga (a second developer) over the same channel, and the developer dashboard counting the minutes.
- The default $1 daily budget stopped the second game until the player raised it, as designed.
- Reproduce: `pnpm ops src/svc.ts start e2e-api harness`, then `pnpm ops src/harness/e2e-journey.ts`.

## Developer node offline (live drill)

- With the Elevator Saga developer's node stopped, a player paid two minutes; the API routed both invoices to the hub (a labelled fallback in the receipt drawer) and the developer's dashboard showed 5.40000054 CKB owed.
- When the node came back, the payout reconciler sent exactly 5.40000054 CKB to it by keysend over the hub's channel, and "owed" returned to zero.
- During the outage Ownd briefly held the developer's share; this is disclosed as the only custodial step, and it lasts until the developer's node is back.
- Reproduce: `pnpm ops src/harness/e2e-fallback.ts` (with `pnpm ops src/svc.ts start e2e-api harness`).

## Hosted deployment smoke (2026-12-13)

Run: `ops/src/harness/e2e-hosted.ts` against https://ownd-rose.vercel.app, real 60-second minutes, CKB testnet, headless Chromium with a virtual passkey (PRF).
Result: PASS.
Fresh wallet ready during the free minutes (cross-origin isolated, hub reached over WSS through Caddy on the GCP host).
The minute-10 prompt appeared at 661 s; after passkey approval, 2 paid minutes of 2.86 CKB each (fee 0.29 CKB) arrived at the developer node within 1 s of payment, ring at 26% (12 of 45 minutes).
After the redeploy with a nonce CSP on every page: no console or CSP errors on the store, about, developer and play pages; wallet ready in 139 s.

## On-chain scripts (2026-12-14)

Ownd deploys no contracts of its own; it uses the standard CKB secp256k1 lock, the Spore protocol for licences and Fiber's channel scripts.
Run: `pnpm ops src/verify-chain.ts [licenceTxHash]` (reads only public testnet data). Result: all 11 checks PASS for the journey licence `0xb6d8b2c5...e885d`.
- Spore type script: code hash `0x685a6021...0a0d` (data1), Spore V2; the same hash the Spore project lists for its testnet deployment (spore-contract docs/VERSIONS.md, v0.2.2-beta.2), and blake2b of the 75,792-byte code cell the transaction loads equals it.
- The licence cell is locked by the player's own secp256k1 key, names that player's lock hash, and its signature recovers to Ownd's published licence key `0x021942b4...19e7`.
- Fiber channels: the hub's channel funding outputs (`0x9a6b639a...`, `0x8ec87139...`, committed) use the funding lock `0x6c67887f...6d7c` (type), identical to Fiber v0.10.1's official testnet config.

## Fit-to-screen and phones (2026-12-14, hosted)

Both real games through the live play page, in Chromium with device profiles: desktop 1440x900, Pixel 7 (412x915), iPhone SE size (375x667) and a landscape phone (915x412).
- The game frame stays fully inside the viewport with no sideways scrolling on every size; desktop plays unscaled; Cube Composer (designed for 820 x 816) scales to 0.50 on a Pixel 7 and Elevator Saga (1240 x 500) to 0.74 in landscape.
- A tap on a Cube Composer function lands in the scaled game and adds it to the program on every size.
- First load to playable on a Pixel 7: 3.2 to 4.4 s, since the wallet's identity is derived from its keys and the 16.6 MB Fiber node downloads while the free minutes run (it was 6.4 to 9.5 s).
- Hosted paid-minute run after these changes: PASS; the minute-10 passkey prompt, then 2 paid minutes arrived at the developer node.
- Phone check reports received from Safari 17.6 (all 12 checks, node started in 10.6 s) and the Pixel 7 profile (all 12, 13 s).


## Mainnet rules, rehearsed on testnet (2026-12-15)

`ops/src/harness/e2e-deposit.ts` drove the real web app in Chromium (real fiber-js node, CDP virtual passkey with PRF) against an API with `RULES=mainnet`, a fresh hub and developer node, and Ownd's watchtower node, on CKB testnet with 3-second minutes.
- **No sponsor.** The page showed "add CKB to keep playing after" during the free minutes; no address appeared until the passkey had wrapped the keys and the server had stored the backup.
- **Deposit.** 1,500 CKB sent to the shown address (`0xf71c9d67...b76f`) was seen within seconds of commit; the 1,000 CKB channel opened during the free minutes.
- **Paying to ownership.** 35 paid minutes, 100% owned at exactly $1.00 ("45 min played, 35 paid, $1.00, 100% owned, never more than $1"), owned after 217 s.
- **Licence.** Minted by the player's key (`0xa0c06a0e...9028`) and verified on chain: 11 of 11 checks.
- **Withdraw.** The wallet page sent the remaining on-chain CKB to an address of the player's choosing (`0x6762fa6b...62a6`).
- **Watchtower relay.** In an earlier run of the same journey the node's channel updates reached the watchtower through the relay: about 280 updates relayed (`create_watch_channel`, `update_revocation`, `update_local_settlement`, `update_pending_remote_settlement`, `create_preimage`, `remove_preimage`), none refused.
- **No console errors** in the browser across the run.

## Background tab in real Safari and the hosted watchtower (2026-12-15)

- **Safari 17.6 on macOS, tab in the background.** `/play/diagnostics?hold=120` booted a Fiber node, reached the hub, and kept it linked while another tab was in front for the whole check: hidden 122 of 120 s, hub linked at 58 of 58 checks, no re-dials, longest timer gap 2.2 s on a 2 s timer (report `8QVR3K`).
- **Hosted testnet after the network release.** The live smoke run passed: free minutes, the minute-10 passkey, 2 paid minutes arrived at the developer node.
  The hosted API relayed 19 of the wallet's channel updates to the watchtower node in that run, none refused.
- **Hosted mainnet, before funding.** The mainnet API started (its CKB endpoint and hub both report the mainnet chain) and answers `admitting: false` with a plain notice; the live play page offered no deposit address.
  The mainnet MCP server reports CKB mainnet, the mainnet licence issuer and $1.00 (800 CKB) games.
- **Play tokens, live on both networks.** `ops/src/harness/play-token-live.ts` opened the real play page, and inside the game frame subscribed through the shim's SDK (`window.ownd.onPlayToken`) as a multiplayer game would.
  The token it received verified offline against the key the API publishes (`/api/play-token/key`): `net` testnet (and mainnet on the mainnet site), the right game, state `free`, a 20 s lifetime.
  The same token with a changed signature was refused (`bad_signature`).

## Force close: the watchtower claims, the API forwards (2026-12-15, testnet)

Two in-page wallets' channels from the rehearsal were force-closed by the hub at 01:01 UTC (commitment `0x3fa16d69...5a80` for the watched one, `0x8a780c37...06a6` for a control that never registered with the watchtower).
- **The watched wallet.** After one epoch (the commitment delay), Ownd's watchtower node claimed the wallet's 900 CKB share at 05:05 UTC (`0x781125c2...5787`).
  As Fiber v0.10.1's watchtower does, it paid the claim to its own key.
  The API's settlement forwarder found the claim and sent exactly 900 CKB to the wallet's own address (`0xece90564...2968`, committed); the wallet went from 66 to 966 CKB.
- **The control wallet** (no watchtower) still has its share locked in the commitment cell: without a watchtower, nothing claims it for a wallet whose page is gone.
- **Scope.** This covers a force close by the hub. A force close started by the wallet's own node (for example after a long outage mid-payment) goes through the same commitment and settlement scripts but was not separately run.

## Mainnet amounts, rehearsed on testnet (2026-12-15)

The same journey with the mainnet deployment's settings on testnet: dollars at the market CKB price (1 CKB = $0.00125, so Cube Composer cost 800 CKB), and a hub that auto-accepts nothing, so the API accepted the wallet's channel itself.
- 1,500 CKB deposited (`0x0f94a1bc...1a4c`); the API accepted the 1,000 CKB channel ("accepted a player channel").
- 35 paid minutes to 100% owned at $1.00 (800 CKB), owned after 230 s; the licence (`0x041165ff...4b46`) verified 11 of 11 checks.
- The run then cashed out the channel (its remainder landed on chain: 266 CKB in the wallet) and sent everything to the return address (`0x53367f29...c2c2`), so nothing was left in the browser.

## Live on CKB mainnet (2026-12-15)

The first purchase with real CKB, on the hosted mainnet site (https://ownd-mainnet.vercel.app), in a real browser with 60-second minutes.
- **Setup.** The operator's 8,003 CKB funded the hub (1,800), the developer node (300) and the watchtower (150); the hub opened a 1,100 CKB private channel to the developer node.
- **Deposit.** 1,500 CKB to the wallet's own address (`0x458b5aba...02d2`) after the passkey and backup; the API accepted its 1,000 CKB channel (the mainnet hub auto-accepts nothing).
- **Paying to ownership.** 35 paid minutes of 22.86 CKB: 20.57 CKB to the developer node and 2.29 CKB hub fee each, every one marked arrived. Owned at exactly $1.00 (800 CKB): "44 min played, 35 paid, $1.00, 100% owned, never more than $1". The public dashboard shows 720 CKB to the developer and 80 CKB to Ownd.
- **Licence.** Minted by the player's own key (`0xa652ea7a...6724`, block 21,263,450) and verified with `pnpm ops src/verify-chain.ts --mainnet`: 11 of 11 checks, Spore V2 (code hash `0x4a4dce1d...b9f5`, data1), signed by Ownd's mainnet licence key `0x03649788...9407`.
- **Nothing left behind.** The run cashed out the channel (266 CKB came back on chain) and sent everything to the operator's address (`0x8deca4a7...3dfb`); the licence's 434 CKB deposit stays in the licence cell.
- **What the first funded run found.** The API contract only accepted testnet invoices (`fibt`), so the play page refused every mainnet invoice and paid nothing. It was fixed and redeployed within the hour. That run, and a diagnostic run, then cashed out and returned their full 1,500 CKB each through the harness's recovery path.

## A cleared browser: the wallet comes back, and so does the money in its channel (2026-12-15, hosted testnet)

`ops/src/harness/e2e-restore.ts` plays a game in real Chromium on the hosted testnet site with a virtual passkey (PRF), pays three 60-second minutes, then clears all of the site's data (storage, IndexedDB, caches, cookies) while the passkey stays, as clearing a real browser does.
- **The problem, reproduced.** "Restore with passkey" brought back the same wallet: the same address, its 600 CKB on chain, its progress.
  The channel did not come back: the page said "Payment channel: Not open", while the hub still held the channel `ChannelReady` with 391.43 CKB on the player's side, and kept it so (nothing on either side reacts by itself).
  A channel's live state lives only in the browser that opened it, and each channel's keys come from a random per-channel seed (Fiber v0.10.1 `generate_channel_seed`), so the wallet's own keys cannot rebuild them.
  What still holds the player's side is Ownd's watchtower: the page gave it the channel's settlement key and every balance update.
- **Bringing it back.** The restored wallet page showed "Your earlier channel" with the hub's view of the player's balance, 391.43 CKB.
  One tap at 09:35:09 UTC signed the exact channel id with the wallet's own key; the hub force-closed the channel 18 s later (commitment `0x34f82596...a93b`, `UNCOOPERATIVE_LOCAL`).
  After the commitment delay the watchtower claimed the player's share at 13:27:59 (`0x136b6f08...999a`, paying the fee from its own cell), and the API forwarded it at 13:29:15 (`0x2badfe3f...94a7`): exactly 491.42857143 CKB to the wallet's own address, 3 h 54 min after the tap.
  That is the 391.43 CKB balance plus the 100 CKB reserve the wallet put up when it opened the channel, which Fiber leaves out of the balance it reports but pays back on close; the hub's side paid the commitment fee.
  The card first showed only the balance, so it now shows the whole share, reserve included (`ops/src/harness/wait-return.ts` checks the forward to the shannon).
- **Through an API restart.** The same drill with the testnet API restarted after the first paid minute, as every deploy does.
  It found three things, all fixed and then re-run:
  - The in-page node opens its watchtower WebSocket once and never redials it, and drops an update it cannot send (Fiber v0.10.1 `fiber-wasm` and `event_handler.rs`): after a restart the watchtower would have fallen behind without anyone noticing. The API now refuses a watched wallet's new minute while its relay is down (`watchtower_offline`); the page restarts its node and pays. Live: the first minute after the restart was refused at 10:40:19, the relay was back at 10:40:22, the restarted node re-registered its channel with the watchtower, and every later minute's updates were relayed.
  - The API took 56 s to stop, waiting for relay sockets that only its last shutdown hook closed; it now closes them first and restarts in under a second.
  - The page's event stream never came back after the restart (EventSource gives up when a redial meets the proxy's 502), so minutes were paid but never shown as arrived. It now reopens itself with backoff.
  After the fixes the restart run paid all three minutes through the restart, every one marked arrived, then cleared, restored and asked for its channel back (`0xfa45d25e...72ce`, 391.43 CKB plus its 100 CKB reserve).
  The watchtower claimed it at 14:59:00 (`0x0834a1e5...367d`) and the API forwarded exactly 491.42857143 CKB at 14:59:41 (`0x63aef1c0...0f56`), about four hours after the tap: the watchtower had every update, including those made after the restart.
- **A forward that waited.** Two more recovered channels (drills 9 and 10) were claimed by the watchtower on time (`0xeba0755c...ecc4` at 15:15, `0x3b0662a7...36cd` at 15:32), but their forwards were refused for four hours.
  Fiber's watchtower and the API's forwarder spend from the same key, and the watchtower had paid its claim fee with the change of drill 8's forward; the API's chain client (CCC) remembers the outputs of transactions it sent as spendable and kept picking that spent cell ("TransactionFailedToResolve ... Unknown(OutPoint(0x63aef1c0...))").
  The money waited, safe, on the watchtower key. The watchtower key now has its own client whose cache never offers cells from memory, only the chain's live set (`apps/api/test/shared-key-cache.test.ts` reproduces the stale cell with CCC's real cache).
  The deploy's restart emptied the old cache, so both then went out: drill 10's 491.42857143 CKB at 19:41 (`0x30311321...b9e9`) and drill 9's at 19:55 (`0xdbdae583...7612`). A restart alone would have done that too, so the fix itself was proven separately: `ops/src/spikes/spike6-shared-key.ts` plays both spenders on testnet with one key, and the default cache's next send was refused with the same error (`0x2ea96dc9...`) while the fixed client's went through (`0x59ee387a...`).
- **The closing fee.** Drill 9 came back 457 shannons short (491.42856686 CKB).
  The commitment transaction's fee is paid by whichever side settles last, a race between the hub and the watchtower: in drills 3, 8 and 10 the watchtower settled first and the hub's side paid it, in drill 9 the hub settled first (`0x9d71d486...069e`).
  Ownd asked for the close, so the forwarder now makes up that fee for a channel closed for recovery (at most 0.01 CKB), and the player gets the whole share either way.
- **Under mainnet rules, before switching it on for mainnet.** The same drill on the rehearsal stack (`RULES=mainnet` on testnet: no sponsor, the passkey and backup before the deposit address, the hub's auto-accept off) with 3-second minutes: 1,500 CKB deposited, a 1,000 CKB channel accepted by the API, 3 paid minutes, then the browser cleared and the wallet restored with its passkey.
  The card showed 931.43 CKB (the balance plus the 100 CKB reserve) and noted that playing on needs a new deposit until it is back; one tap had the hub force-close the channel (`0x137701d1...32e7`, `UNCOOPERATIVE_LOCAL`), on chain 70 s later, and the page then read "931.43 CKB is on its way back to this wallet". Start to close on chain took under 4 minutes.
- **Playing on while the old channel closes.** In the restored browser the player pressed Play, unlocked with the passkey, and the wallet opened a new channel from its on-chain CKB (`0x8002fc53...`); minute 4 was paid on it while the old channel was still closing.
- **Scope.** The restore was run on the same device after clearing its data; a second device needs the passkey synced to it (iCloud Keychain, Google Password Manager), which was not exercised here (Chrome's virtual authenticator does not export a passkey's PRF secret).
  Runs that stopped early (harness faults, the restart bugs above before their fixes, and once the per-IP sponsor limit refusing a new wallet as designed) left five testnet channels open for wallets whose virtual passkeys were discarded with their browsers; they hold test CKB only.

## A cleared browser on mainnet, with real CKB (2026-12-16)

The same drill (`ops/src/harness/e2e-restore.ts`) on the live mainnet site, https://ownd-mainnet.vercel.app, in real Chromium with a virtual passkey and 60-second minutes, funded from the operator's address and returning everything to it.
- **Before the loss.** 1,500 CKB deposited to the wallet's own address (`0xe54efad5...7d52`) after the passkey and backup; the API accepted its 1,000 CKB channel; 2 minutes were paid through the hub to the developer node.
- **The loss and the tap.** The site's data was cleared and the wallet restored with its passkey: same address, no channel.
  The wallet page showed "Your earlier channel" with 954.29 CKB (the balance plus the 100 CKB reserve).
  One tap at 23:52:47 UTC signed the channel id; the hub force-closed it, on chain at 23:53:26 (`0x1353b537...ad4e`, `UNCOOPERATIVE_LOCAL`).
  The wallet's on-chain leftover went home at once (`0x31516062...a4c8`).
- **The return.** Ownd's mainnet watchtower claimed the player's share at 03:51:17 (`0x603965da...855a`, block 21,270,567), and the API forwarded it at 03:52:22 (`0x78dd33d7...44fb`, block 21,270,571): exactly 954.28571429 CKB to the wallet's address, 3 h 59 min after the tap.
  `ops/src/harness/wait-return.ts` watched the chain and confirmed it to the shannon.
- **Home.** The drill's browser then sent the returned CKB from the wallet page to the operator's address (`0xba509b47...edf2`, 03:53:41).
- The rehearsal under mainnet rules came back the same way before this run: exactly 931.43 CKB (`0x03d2c1dd...89ac`, 00:48:26 UTC), 3 h 56 min after its tap.
- **A limit found on the way.** A passkey exported from Chrome's virtual authenticator loses its PRF secret, so it cannot reopen the wallet in another browser; a drill with real CKB therefore keeps its own browser open until everything is home.
