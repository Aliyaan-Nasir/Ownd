import type { Metadata, Viewport } from "next";
import { Fraunces, Instrument_Sans, JetBrains_Mono } from "next/font/google";
import { connection } from "next/server";
import type { ReactNode } from "react";
import { SITE_URL, TAGLINE } from "../lib/site";
import "./tokens.css";
import "./globals.css";

// next/font downloads the fonts at build time and serves them from this origin, which keeps the
// cross-origin isolated pages (COEP require-corp) free of third-party requests.
const fraunces = Fraunces({ subsets: ["latin"], variable: "--font-fraunces", display: "swap", axes: ["opsz", "SOFT"] });
const text = Instrument_Sans({ subsets: ["latin"], variable: "--font-text", display: "swap" });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains", display: "swap", weight: ["400", "500"] });

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: "Ownd - Play first. Own it as you play.", template: "%s - Ownd" },
  description: TAGLINE,
  applicationName: "Ownd",
  openGraph: { type: "website", siteName: "Ownd", title: "Ownd - Play first. Own it as you play.", description: TAGLINE, url: SITE_URL },
  twitter: { card: "summary_large_image", title: "Ownd - Play first. Own it as you play.", description: TAGLINE },
  // For agents: the llms.txt files, the public API's OpenAPI description and the MCP server's description.
  alternates: {
    types: {
      "text/plain": [
        { url: "/llms.txt", title: "llms.txt" },
        { url: "/llms-full.txt", title: "llms-full.txt" },
      ],
      "application/vnd.oai.openapi+json": [{ url: "/openapi.json", title: "Ownd public API (OpenAPI 3.1)" }],
      "application/json": [{ url: "/.well-known/mcp.json", title: "Ownd MCP server" }],
    },
  },
};

export const viewport: Viewport = {
  themeColor: "#fbfaf6",
  colorScheme: "light",
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Every page renders per request, so the proxy's CSP nonce (proxy.ts) reaches Next's inline scripts;
  // a page prerendered at build time would carry no nonce and its scripts would be blocked.
  await connection();
  return (
    <html lang="en" className={`${fraunces.variable} ${text.variable} ${mono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
