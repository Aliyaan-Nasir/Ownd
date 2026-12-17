import type { Metadata } from "next";
import { Archivo, Geist, Geist_Mono } from "next/font/google";
import { connection } from "next/server";
import { NotFoundView } from "../components/site/NotFoundView";
import { SITE_URL } from "../lib/site";
import "./tokens.css";
import "./globals.css";

// Every address no route answers, in the landing's look. A page of its own, outside the root layout: a stylesheet
// imported by app/not-found.tsx would ship with every page of the app, while the landing's stylesheet (imported by
// SiteFrame) stays with this page. Its fonts are not preloaded, since a preload declared here is sent with every page.
const geist = Geist({ subsets: ["latin"], variable: "--font-geist", display: "swap", preload: false });
const geistMono = Geist_Mono({ subsets: ["latin"], variable: "--font-geist-mono", display: "swap", preload: false });
const archivo = Archivo({ subsets: ["latin"], axes: ["wdth"], variable: "--font-archivo", display: "swap", preload: false });

export const metadata: Metadata = {
  // Outside the root layout, so it needs its own base for the site's Open Graph image.
  metadataBase: new URL(SITE_URL),
  title: "Page not found - Ownd",
  robots: { index: false, follow: true },
};

export default async function GlobalNotFound() {
  // Rendered per request, like every page, so the proxy's CSP nonce reaches Next's inline scripts.
  await connection();
  return (
    <html lang="en" className={`${geist.variable} ${geistMono.variable} ${archivo.variable}`}>
      <body>
        <NotFoundView />
      </body>
    </html>
  );
}
