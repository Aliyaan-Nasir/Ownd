import type { IconName } from "../ui";

export type NavItem = {
  href: string;
  label: string;
  icon: IconName;
  group: (typeof GROUPS)[number];
  /** On the phone's bottom bar (the rest are under More). */
  primary?: boolean;
  /** The word on the phone's bottom bar, when the label is too long for it. */
  short?: string;
  match?: (path: string) => boolean;
};

export const GROUPS = ["Play", "Own", "Developers", "Ownd"] as const;

export const NAV: NavItem[] = [
  { href: "/library", label: "Library", icon: "grid", group: "Play", primary: true, match: (p) => p.startsWith("/library") || p.startsWith("/g/") },
  { href: "/licences", label: "Licences", icon: "seal", group: "Own", primary: true },
  { href: "/wallet", label: "Wallet", icon: "wallet", group: "Own", primary: true },
  { href: "/dev", label: "Your games", icon: "chart", group: "Developers", short: "Games", match: (p) => p === "/dev" || p.startsWith("/dev/games") },
  { href: "/dev/new", label: "Upload a game", icon: "upload", group: "Developers" },
  { href: "/settings", label: "Settings", icon: "settings", group: "Ownd", primary: true },
  { href: "/about", label: "How it works", icon: "book", group: "Ownd" },
];

export function isActive(item: NavItem, path: string): boolean {
  return item.match ? item.match(path) : path === item.href || path.startsWith(`${item.href}/`);
}

/**
 * Pages that hold the in-page wallet are cross-origin isolated (COOP/COEP), and developer pages must never inherit that
 * isolation (wallet popups need window.opener). A move that enters or leaves either is a full document load.
 */
export function hard(from: string, to: string): boolean {
  const isolated = (p: string) => p.startsWith("/wallet") || p.startsWith("/play/");
  return isolated(from) || isolated(to) || to.startsWith("/dev");
}
