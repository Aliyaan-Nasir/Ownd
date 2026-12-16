"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { IS_MOCK } from "../../lib/env";
import { useStoredValue } from "../../lib/hooks";
import { KEYS } from "../../lib/storage";
import { Logo, Mark } from "../Logo";
import { NetworkSwitch } from "../site/NetworkSwitch";
import { Icon } from "../ui";
import u from "../ui.module.css";
import { GROUPS, hard, isActive, NAV, type NavItem } from "./nav";
import { openPalette, Palette } from "./Palette";
import s from "./shell.module.css";

const RAIL_KEY = "ownd:rail";
const RAIL_EVENT = "ownd:rail";

function readRail(): boolean {
  try {
    return localStorage.getItem(RAIL_KEY) === "collapsed";
  } catch {
    return false;
  }
}

function subscribeRail(cb: () => void) {
  window.addEventListener(RAIL_EVENT, cb);
  return () => window.removeEventListener(RAIL_EVENT, cb);
}

/** A link inside the app: a full document load when it enters or leaves an isolated page (see `hard`). */
function AppLink({ href, path, className, children, ...rest }: { href: string; path: string; className?: string; children: ReactNode; "aria-label"?: string; "aria-current"?: "page"; title?: string; onClick?: () => void }) {
  return hard(path, href) ? (
    <a href={href} className={className} {...rest}>
      {children}
    </a>
  ) : (
    <Link href={href} className={className} {...rest}>
      {children}
    </Link>
  );
}

function NavList({ path, collapsed = false, onNavigate }: { path: string; collapsed?: boolean; onNavigate?: () => void }) {
  return (
    <div className={s.groups}>
      {GROUPS.map((g) => {
        const items = NAV.filter((i) => i.group === g);
        return (
          <div key={g} className={s.group}>
            <p className={s.groupLabel}>{g}</p>
            <ul className={s.items}>
              {items.map((item) => (
                <li key={item.href}>
                  <NavLink item={item} path={path} collapsed={collapsed} onNavigate={onNavigate} />
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

function NavLink({ item, path, collapsed, onNavigate }: { item: NavItem; path: string; collapsed: boolean; onNavigate?: () => void }) {
  const current = isActive(item, path);
  return (
    <AppLink href={item.href} path={path} className={s.link} aria-current={current ? "page" : undefined} title={collapsed ? item.label : undefined} onClick={onNavigate}>
      <span className={s.linkIcon}>
        <Icon name={item.icon} size={18} />
      </span>
      <span className={s.linkLabel}>{item.label}</span>
    </AppLink>
  );
}

/** Desktop: the sidebar of grouped sections, collapsible to an icon rail; the choice is remembered in this browser. */
function Sidebar({ path }: { path: string }) {
  const collapsed = useSyncExternalStore(subscribeRail, readRail, () => false);
  // The width animates only after the first paint, so a remembered rail does not slide in on every load.
  const [animate, setAnimate] = useState(false);
  useEffect(() => {
    const t = requestAnimationFrame(() => setAnimate(true));
    return () => cancelAnimationFrame(t);
  }, []);
  const toggle = () => {
    try {
      localStorage.setItem(RAIL_KEY, collapsed ? "open" : "collapsed");
    } catch {
      /* storage unavailable: the rail still toggles for this page */
    }
    window.dispatchEvent(new Event(RAIL_EVENT));
  };
  return (
    <aside className={s.sidebar} data-collapsed={collapsed || undefined} data-animate={animate || undefined} aria-label="App">
      <div className={s.brandRow}>
        <AppLink href="/" path={path} className={s.brand} aria-label="Ownd home">
          {collapsed ? <Mark size={24} /> : <Logo size={21} />}
        </AppLink>
      </div>
      <nav className={s.nav} aria-label="Sections">
        <NavList path={path} collapsed={collapsed} />
      </nav>
      <button type="button" className={s.collapse} onClick={toggle} aria-label={collapsed ? "Expand the menu" : "Collapse the menu"} aria-expanded={!collapsed}>
        <span className={s.linkIcon}>
          <Icon name="chevron-left" size={18} />
        </span>
        <span className={s.linkLabel}>Collapse</span>
      </button>
    </aside>
  );
}

/** Phones and tablets: a glass bar of the main pages at the bottom, and a sheet with all of them. */
function MobileNav({ path }: { path: string }) {
  const sheet = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const d = sheet.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);
  // The sheet exists only below the desktop width: a window widened past it (a tablet turned) closes the sheet, so the
  // page is never left inert behind a dialog that no longer shows.
  useEffect(() => {
    const wide = window.matchMedia("(min-width: 1024px)");
    const onChange = () => wide.matches && setOpen(false);
    wide.addEventListener("change", onChange);
    return () => wide.removeEventListener("change", onChange);
  }, []);
  const primary = NAV.filter((i) => i.primary);
  const inMore = !primary.some((i) => isActive(i, path));
  return (
    <>
      <nav className={`${u.surface} ${s.bottomBar}`} aria-label="App">
        <ul className={s.bottomList}>
          {primary.map((item) => {
            const current = isActive(item, path);
            return (
              <li key={item.href}>
                <AppLink href={item.href} path={path} className={s.bottomLink} aria-current={current ? "page" : undefined}>
                  <Icon name={item.icon} size={19} />
                  <span>{item.short ?? item.label}</span>
                </AppLink>
              </li>
            );
          })}
          <li>
            <button type="button" className={s.bottomLink} data-current={inMore || undefined} onClick={() => setOpen(true)} aria-haspopup="dialog">
              <Icon name="more" size={19} />
              <span>More</span>
            </button>
          </li>
        </ul>
      </nav>
      <dialog ref={sheet} className={`${u.surface} ${u.lift} ${s.sheet}`} aria-labelledby="sheet-title" onClose={() => setOpen(false)} onClick={(e) => e.target === sheet.current && setOpen(false)}>
        <div className={s.sheetHead}>
          <h2 id="sheet-title" className={s.sheetTitle}>
            All pages
          </h2>
          <button type="button" className={`${u.btn} ${u.ghost} ${u.icon}`} onClick={() => setOpen(false)} aria-label="Close menu">
            <Icon name="close" />
          </button>
        </div>
        <nav aria-label="All pages">
          <NavList path={path} onNavigate={() => setOpen(false)} />
        </nav>
      </dialog>
    </>
  );
}

/** The app's frame: the sidebar, a glass top bar with the network, search and the wallet, and the page. */
export function AppShell({ children }: { children: ReactNode }) {
  const path = usePathname() ?? "/";
  const hasWallet = !!useStoredValue(KEYS.playerToken);

  return (
    <div className={s.frame}>
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <Sidebar path={path} />
      <div className={s.column}>
        <header className={s.topbar}>
          <AppLink href="/" path={path} className={s.topBrand} aria-label="Ownd home">
            <Mark size={24} />
          </AppLink>
          <NetworkSwitch compact="tiny" className={s.network} />
          {IS_MOCK ? (
            <span className={s.mock}>
              Mock<span className={s.mockMore}>&nbsp;data</span>
            </span>
          ) : null}
          <div className={s.topRight}>
            <button type="button" className={s.search} onClick={openPalette} aria-label="Search games and pages" aria-keyshortcuts="Meta+K Control+K">
              <Icon name="search" size={16} />
              <span className={s.searchWord}>Search</span>
              <span className={`${u.kbd} ${s.searchKey}`} aria-hidden="true">
                ⌘K
              </span>
            </button>
            {/* The wallet page is cross-origin isolated: a full document load. */}
            <a href="/wallet" className={s.walletButton} aria-current={path.startsWith("/wallet") ? "page" : undefined}>
              <span className={s.walletDot} data-on={hasWallet || undefined} aria-hidden="true" />
              <Icon name="wallet" size={16} />
              <span>{hasWallet ? "Your wallet" : "Wallet"}</span>
            </a>
          </div>
          <Palette path={path} />
        </header>
        <main id="main" className={s.main} tabIndex={-1}>
          <div className={s.page}>{children}</div>
        </main>
      </div>
      <MobileNav path={path} />
    </div>
  );
}
