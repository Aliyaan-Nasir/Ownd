"use client";

import Link from "next/link";
import type { CSSProperties } from "react";
import { WarmField } from "../landing/WarmField";
import { MinuteDots } from "../landing/MinuteDots";
import { PrefetchLink } from "./PrefetchLink";
import { SiteFrame } from "./SiteFrame";
import { SiteHeader } from "./SiteHeader";

const rise = (d: number) => ({ "--d": d }) as CSSProperties;

/** The not-found page in the landing's look (app/global-not-found.tsx). */
export function NotFoundView() {
  return (
    <SiteFrame className={`relative flex min-h-screen flex-col bg-panel text-foreground`}>
      <SiteHeader />

      <main id="main" className="mx-auto flex w-full max-w-[1400px] flex-1 flex-col px-4 pb-4 pt-3 sm:px-7 sm:pb-7 sm:pt-6">
        <div className="ow-cutmarks flex flex-1 flex-col">
          <div className="ow-panel ow-lit flex min-h-[calc(100svh-5rem)] flex-1 flex-col justify-end border border-line px-6 pb-10 pt-24 sm:px-12 sm:pb-14">
            <WarmField />
            <span aria-hidden className="ow-missing" />
            <div className="relative max-w-[760px]">
              <p className="ow-label ow-rise text-soft">
                Error 404
                <MinuteDots n={3} className="ml-3 text-gold-deep" />
              </p>
              <h1 style={rise(1)} className="ow-display-xl ow-rise mt-5">
                Nothing here
              </h1>
              <p style={rise(2)} className="ow-rise mt-6 max-w-[46ch] text-[16px] leading-relaxed text-soft sm:text-[17px]">
                The page you were looking for doesn&apos;t exist, or the game was taken down by its developer.
              </p>
              <div style={rise(3)} className="ow-rise mt-8 flex flex-wrap gap-2">
                <PrefetchLink href="/library" className="ow-btn ow-btn-ink ow-btn-lg">
                  Back to the library
                </PrefetchLink>
                <Link href="/" className="ow-btn ow-btn-ghost ow-btn-lg">
                  Back to home
                </Link>
                <Link href="/about" className="ow-btn ow-btn-quiet ow-btn-lg">
                  How it works
                </Link>
              </div>
            </div>
          </div>
        </div>
      </main>
    </SiteFrame>
  );
}
