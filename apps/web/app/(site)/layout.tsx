import { Archivo, Geist, Geist_Mono } from "next/font/google";
import type { ReactNode } from "react";
import { SiteFrame } from "../../components/site/SiteFrame";

// The landing's own type, loaded only in this group (the app keeps its fonts): Geist for everything, Geist Mono for
// code and hashes, and Archivo, expanded and black, only for the footer's wordmark (fetched when it first renders).
// app/global-not-found.tsx declares the same three for the not-found page. The stylesheet comes with SiteFrame.
const geist = Geist({ subsets: ["latin"], variable: "--font-geist", display: "swap" });
const geistMono = Geist_Mono({ subsets: ["latin"], variable: "--font-geist-mono", display: "swap" });
const archivo = Archivo({ subsets: ["latin"], axes: ["wdth"], variable: "--font-archivo", display: "swap", preload: false });

export default function SiteLayout({ children }: { children: ReactNode }) {
  return <SiteFrame className={`${geist.variable} ${geistMono.variable} ${archivo.variable}`}>{children}</SiteFrame>;
}
