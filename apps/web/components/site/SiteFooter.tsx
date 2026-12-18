import Link from "next/link";
import { IS_MAINNET, IS_MOCK, rateNote } from "../../lib/env";
import { REPO_URL, VIDEO_URL, X_URL } from "../../lib/site";
import { OutArrow } from "../landing/Arrows";
import { PrefetchLink } from "./PrefetchLink";
import { NameBand } from "./NameBand";
import { PILOT_DASHBOARD_HREF } from "./links";
import { NetworkSwitch } from "./NetworkSwitch";
import { SiteLogo } from "./SiteLogo";

/** `kind` as in the header: "app" prefetches on intent, "site" is client-side, "page" loads its own document. */
type FooterLink = { href: string; label: string; kind: "app" | "site" | "page" };

// /wallet and /play/* are cross-origin isolated and /dev must keep window.opener: those load as their own document.
const GROUPS: { title: string; links: FooterLink[] }[] = [
  {
    title: "Play",
    links: [
      { href: "/library", label: "Library", kind: "app" },
      { href: "/licences", label: "Licences", kind: "app" },
      { href: "/wallet", label: "Wallet", kind: "page" },
    ],
  },
  {
    title: "Build",
    links: [
      { href: "/dev", label: "Developers", kind: "page" },
      { href: "/dev/new", label: "Upload a game", kind: "page" },
      { href: PILOT_DASHBOARD_HREF, label: "Pilot dashboard", kind: "page" },
    ],
  },
  {
    title: "Learn",
    links: [
      { href: "/about", label: "How it works", kind: "site" },
      { href: "/play/diagnostics", label: "Phone check", kind: "page" },
      { href: "/llms.txt", label: "llms.txt", kind: "page" },
      { href: VIDEO_URL, label: "Demo video", kind: "page" },
      { href: REPO_URL, label: "GitHub", kind: "page" },
      { href: X_URL, label: "X", kind: "page" },
    ],
  },
];

const linkClass = "ow-touch inline-flex items-center gap-1.5 text-[14.5px] text-soft transition-colors hover:text-foreground";

function FooterLinkItem({ l }: { l: FooterLink }) {
  if (l.kind === "page")
    return (
      <a href={l.href} className={linkClass}>
        {l.label}
      </a>
    );
  const To = l.kind === "app" ? PrefetchLink : Link;
  return (
    <To href={l.href} className={linkClass}>
      {l.label}
    </To>
  );
}

/** Footer for the landing pages: a dark panel with the brand, link columns, the legal note and network, then NameBand. */
export function SiteFooter() {
  const year = new Date().getFullYear();

  return (
    <footer className="mx-auto w-full max-w-[1400px] px-4 pt-24 sm:px-7 sm:pt-32">
      <div className="ow-ink-scope ow-panel rounded-[28px] bg-background text-foreground">
        <div className="relative z-10 mx-auto max-w-[1240px] px-6 pb-8 pt-12 sm:px-12 sm:pb-10 sm:pt-16">
          <div className="grid gap-12 lg:grid-cols-[1.25fr_2fr]">
            <div>
              <SiteLogo />
              <p className="mt-6 max-w-[17ch] text-[26px] font-light leading-[1.15] tracking-[-0.02em] text-soft">Play first. Own it as you play.</p>
              <div className="mt-8 flex items-center gap-1">
                <PrefetchLink href="/library" className="ow-btn ow-btn-ink ow-btn-sm">
                  Open app <OutArrow />
                </PrefetchLink>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-x-8 gap-y-10 sm:grid-cols-3">
              {GROUPS.map((g) => (
                <div key={g.title}>
                  <p className="text-[11.5px] font-medium uppercase tracking-[0.14em] text-foreground">{g.title}</p>
                  <ul className="mt-5 space-y-3">
                    {g.links.map((l) => (
                      <li key={l.href}>
                        <FooterLinkItem l={l} />
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>

          <div className="mt-14 flex flex-col gap-5 border-t border-line pt-6 lg:flex-row lg:items-center lg:justify-between">
            <div className="max-w-[78ch] text-[12.5px] leading-relaxed text-mute">
              <p>&copy; {year} Ownd</p>
              <p className="mt-1">
                {IS_MAINNET
                  ? `Ownd is for adults (18+). This is Ownd on CKB mainnet: payments are real CKB, shown in dollars at ${rateNote()}, and every amount is capped for the pilot. `
                  : "Ownd is for adults (18+). This is Ownd on CKB testnet: test CKB is shown in dollars at 1 CKB = 1 cent, and no real money moves. "}
                <Link href="/about" className="ow-touch text-soft underline underline-offset-4 transition-colors hover:text-foreground">
                  How it works
                </Link>
                {IS_MOCK ? " - this build uses mock data and a stand-in wallet." : "."}
              </p>
            </div>
            <NetworkSwitch className="self-start lg:self-center" />
          </div>
        </div>
      </div>
      <NameBand />
    </footer>
  );
}
