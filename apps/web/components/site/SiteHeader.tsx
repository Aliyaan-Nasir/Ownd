"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { OutArrow } from "../landing/Arrows";
import { PrefetchLink } from "./PrefetchLink";
import { NetworkSwitch } from "./NetworkSwitch";
import { SiteLogo } from "./SiteLogo";

/** `kind`: "app" links prefetch on intent, "site" links are client-side, "page" links load their own document. */
const NAV = [
  { href: "/library", label: "Games", kind: "app" },
  { href: "/about", label: "How it works", kind: "site" },
  // Developer pages must not inherit an isolated document (wallet popups need window.opener).
  { href: "/dev", label: "Developers", kind: "page" },
] as const;

function NavLink({ item, className, current, onClick }: { item: (typeof NAV)[number]; className: string; current: boolean; onClick?: () => void }) {
  const props = { className, "aria-current": current ? ("page" as const) : undefined, onClick };
  if (item.kind === "page")
    return (
      <a href={item.href} {...props}>
        {item.label}
      </a>
    );
  const To = item.kind === "app" ? PrefetchLink : Link;
  return (
    <To href={item.href} {...props}>
      {item.label}
    </To>
  );
}

function MenuIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M4 8h16M4 16h16" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

/** Header for the landing pages: logo, links, network and Open app; floats once scrolled; a full-height menu below lg. */
export function SiteHeader() {
  const pathname = usePathname() ?? "/";
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = "";
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const close = () => setOpen(false);
  const isCurrent = (href: string) => pathname === href || pathname.startsWith(`${href}/`);

  return (
    <header
      className={`sticky top-0 z-50 px-2 transition-[background-color,box-shadow] duration-200 sm:px-3 ${
        open ? "bg-background shadow-[0_1px_0_var(--ow-line)]" : "bg-transparent"
      }`}
    >
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <div
        data-docked={scrolled && !open}
        className="ow-bar mx-auto flex h-16 max-w-[1400px] items-center justify-between gap-4 px-2 sm:px-4 data-[docked=true]:h-14"
      >
        <Link href="/" aria-label="Ownd home" onClick={close} className="ow-touch ow-logo-hover group inline-flex items-center rounded-lg">
          <SiteLogo />
        </Link>
        <nav className="hidden items-center gap-8 lg:flex" aria-label="Main">
          {NAV.map((n) => (
            <NavLink
              key={n.href}
              item={n}
              current={isCurrent(n.href)}
              className={`ow-navitem text-[14px] transition-colors hover:text-foreground ${isCurrent(n.href) ? "text-foreground" : "text-soft"}`}
            />
          ))}
        </nav>
        <div className="flex items-center gap-2">
          <NetworkSwitch className="hidden sm:inline-flex" />
          <PrefetchLink href="/library" className="ow-btn ow-btn-ink ow-btn-sm" onClick={close}>
            Open app <OutArrow />
          </PrefetchLink>
          <button
            type="button"
            className="grid h-10 w-10 place-items-center rounded-full text-foreground transition-colors hover:bg-surface lg:hidden"
            aria-expanded={open}
            aria-controls="site-menu"
            aria-label={open ? "Close menu" : "Open menu"}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? <CloseIcon /> : <MenuIcon />}
          </button>
        </div>
      </div>

      {open && (
        <div id="site-menu" className="h-[calc(100dvh-4rem)] overflow-y-auto border-t border-line bg-background lg:hidden">
          <nav className="flex flex-col px-4 py-4" aria-label="Menu">
            {NAV.map((n) => (
              <NavLink
                key={n.href}
                item={n}
                current={isCurrent(n.href)}
                onClick={close}
                className="flex min-h-14 items-center border-b border-line text-[22px] font-light tracking-[-0.015em] text-foreground"
              />
            ))}
          </nav>
          <div className="px-4">
            <div className="mt-2 flex items-center justify-between gap-4">
              <span className="text-[14px] text-mute">Network</span>
              <NetworkSwitch />
            </div>
            <div className="mt-6">
              <PrefetchLink href="/library" className="ow-btn ow-btn-ink ow-btn-lg ow-btn-block" onClick={close}>
                Open app
              </PrefetchLink>
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
