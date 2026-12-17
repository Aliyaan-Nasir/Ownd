# @ownd/gamehost

Serves every game from its own origin, `<slug>.<host of GAMES_BASE_URL>`, so uploaded code can never read the play page or the wallet.
The play page frames that origin in a sandboxed iframe and talks to it only through the pause shim's `postMessage` protocol (`ownd/1`).

## Run

```sh
pnpm --filter @ownd/gamehost start
pnpm --filter @ownd/gamehost test
pnpm --filter @ownd/gamehost typecheck
```

| Variable | Default |
|---|---|
| `GAMES_DIR` | `<repo>/var/games` |
| `GAMES_BASE_URL` | `http://games.localhost:43002` |
| `PLAY_ORIGIN` | `http://localhost:43000` (one origin, or a comma-separated list) |
| `PORT` | `43002` |
| `HOST` | `127.0.0.1` |

Browsers resolve every `*.localhost` name to loopback, so no hosts file is needed locally.

`PLAY_ORIGIN` names the play page's origins, the primary first, as exact origins with no path and no trailing slash, such as `https://tryownd.site,https://ownd-rose.vercel.app`.
List an old address beside a new one while players still use it: a wallet's passkey is bound to the origin it was made on.
An empty, malformed or repeated entry stops the boot.
The API reads the same value, so both env files can carry the same line.

## What it serves

- `GET /healthz` on the bare games host returns `{ "ok": true }`.
- A game's files are served under `/b/<buildId>/`, mapped into `<GAMES_DIR>/<slug>/<buildId>/`.
- Every other path on a game origin answers `302` to the same path and query under the current build, which `current.json` names (written by `activateBuild` in `@ownd/builds`).
  So the play page frames `/`, lands on `/b/<current>/`, and every relative URL in the page stays inside that build.
- `/__ownd/shim.js` on any game origin is the pause shim, bundled once at startup with the `PLAY_ORIGIN` list baked in.
  It accepts messages only from its parent window at a listed origin, and the parent's first accepted message locks it to that origin for the life of the page.
  Until then it posts each message once per listed origin, and the browser delivers only the copy addressed to the parent's real origin (it may log a console warning for each other copy).
  Builds reference it by that absolute path, outside any `/b/` prefix.
- Unknown slugs, games with no active build, build ids that are not servable and missing files get 404; paths with dot segments, empty segments, backslashes or bad escapes get 400.

## Builds are pinned per page load

A page keeps loading files from the build it was loaded from, even after another build is activated, so it never mixes files from two builds.
`/b/<buildId>/` is served for the active build and for builds it replaced within the last 24 hours (`retired` in `current.json`).
A build that was extracted but never activated is never served.
To take a build down at once, delete its folder.
A game that fetches absolute paths (`/levels/1.json`) still works, through the redirect, but those requests follow the current build rather than the page's.
A segment after `/b/` that is not a build id is an ordinary path (a game may have its own `b/` folder).

`current.json` is cached per game and checked with one async `stat` per request; the atomic rename in `activateBuild` gives the file a new inode, so the next request sees an activation.

## Headers

Every response carries `Cross-Origin-Embedder-Policy: require-corp`, `Cross-Origin-Resource-Policy: cross-origin`, `Content-Security-Policy: frame-ancestors <every PLAY_ORIGIN entry>`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`.
Files under `/b/` are sent with `Cache-Control: public, max-age=31536000, immutable` and an ETag that names the build; redirects to the current build are `no-store`, and the shim is `no-cache`.
Unity-style precompressed files (`x.wasm.br`, `x.data.gz`, `x.svgz`) are sent with the inner file's type, `Content-Encoding` and `Vary: Accept-Encoding`.
They are never decoded on the server: a client that does not accept the coding gets `406`.
Compressed pages (`x.html.gz`) are sent as opaque downloads, never as pages, because only plain pages carry the shim; uploads refuse them anyway.
Single byte ranges are supported for media; any range of an empty file gets `416`.
Requests that carry `Service-Worker` (a worker script fetch) get `403`, and no response sends `Service-Worker-Allowed`, so no build can install a worker that intercepts the shim or outlives a rollback.

## Cookies

No response ever sets a cookie, because sibling game subdomains are same-site.
The host drops the `Cookie` header before anything reads it, and accepts request headers up to 64 KB, so cookies one game sets for the whole games domain cannot make every game answer `431` to that player.
The shim also rewrites `document.cookie` and `cookieStore.set` calls that name a `Domain` into host-only cookies.
Both layers are mitigations, not a boundary: a game can reach the native cookie setter from a fresh frame, and cookies over 64 KB still break every game for that player.
The real fix is listing GAMES_DOMAIN on the Public Suffix List, which makes each game its own site (roadmap).
Any proxy in front of the game host must also allow 64 KB of request headers.

## Traps

- Builds must load all their files from their own origin: COEP `require-corp` blocks third-party files that lack CORP headers, which is why the upload report lists external hosts.
- `fastify.inject` resolves `..` and `%2e%2e` before the handler sees the URL and ignores header size limits, so raw traversal and large headers are tested over a real socket on the first free port from 43070 to 43074.
- A route-level automatic HEAD would reset `Content-Length` to 0, so the catch-all route registers GET and HEAD explicitly.
- Browsers may advertise `br` over https only. Chrome also sends it over plain http to `*.localhost` (checked), so test Unity brotli builds there or over https: other clients get `406`.
