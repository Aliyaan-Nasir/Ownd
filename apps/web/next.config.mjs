// Ownd web app. Only the wallet pages (/play/*, /wallet) are cross-origin isolated, because the
// fiber-js WASM node needs SharedArrayBuffer. Developer pages (/dev/*) must keep window.opener for
// wallet popups (JoyID), so they never get COOP same-origin.
// The strict, nonce-based CSP for every page lives in proxy.ts (it needs a nonce per request).

import { fileURLToPath } from "node:url";

const apiOrigin = process.env.OWND_API_ORIGIN ?? "http://127.0.0.1:43001";
// The pnpm workspace root (two levels up), so Turbopack never picks a parent checkout's lockfile.
const workspaceRoot = fileURLToPath(new URL("../..", import.meta.url));

const isolation = [
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Embedder-Policy", value: "require-corp" },
];

const common = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // A second dev server (the fast e2e stack) needs its own build folder.
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  poweredByHeader: false,
  devIndicators: false,
  turbopack: { root: workspaceRoot },
  // Unknown addresses render app/global-not-found.tsx, a page of its own outside the root layout, so the landing's
  // stylesheet it uses never ships with the app's pages.
  experimental: { globalNotFound: true },
  outputFileTracingRoot: workspaceRoot,
  // Workspace packages are consumed as TypeScript source; fiber-js is listed for the lead's integration.
  transpilePackages: ["@ownd/core", "@ownd/wallet", "@nervosnetwork/fiber-js"],
  // Mock games are served by this dev server from <slug>.games.localhost (a separate origin).
  allowedDevOrigins: ["*.games.localhost", "games.localhost", "127.0.0.1"],
  async headers() {
    return [
      { source: "/:path*", headers: common },
      { source: "/play/:path*", headers: isolation },
      { source: "/wallet", headers: isolation },
    ];
  },
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${apiOrigin}/api/:path*` }];
  },
};

export default nextConfig;
