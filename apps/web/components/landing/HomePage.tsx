import Link from "next/link";
import { IS_MAINNET, NETWORK_RULES, rateNote } from "../../lib/env";
import { ckbShort } from "../../lib/format";
import { Mark } from "../Logo";
import { PrefetchLink } from "../site/PrefetchLink";
import { PILOT_DASHBOARD_HREF } from "../site/links";
import { SiteFooter } from "../site/SiteFooter";
import { SiteHeader } from "../site/SiteHeader";
import { NextArrow, OutArrow } from "./Arrows";
import { SnippetCard } from "./SnippetCard";
import { WarmField } from "./WarmField";
import { HeroJourney } from "./HeroJourney";
import { LandingGames } from "./LandingGames";
import { LiveFigures } from "./LiveFigures";
import { MinuteDots } from "./MinuteDots";
import { MinuteStream } from "./MinuteStream";
import { RiseIn } from "./RiseIn";
import { GlowCard } from "./GlowCard";

/**
 * The home page at /. Section by section: hero, what Ownd is, the minute stream, how a minute is paid with live
 * figures, games, the licence, developers, what Fiber and CKB provide, status, and the closing call to action.
 * Figures are either the demo plan (marked "Example") or read from the API at runtime (LiveFigures).
 */

/** Testnet only: the recorded journey's licence, minted by a player's own key (it passes every check of verify-chain). */
const EXAMPLE_LICENCE_TX = "https://testnet.explorer.nervos.org/transaction/0xb6d8b2c580d6f30c266f1f8bdc35c48f5bf608295b674effd663cd98547e885d";
const perMinute = "a few cents";

/** `kind`: "app" links prefetch on intent, "site" links are client-side, "page" links load their own document. */
const WHAT = [
  {
    label: "Play",
    title: "Ten minutes free on every game",
    body: IS_MAINNET
      ? "Short indie games for the web, each listed with its licence and credited to its author. The free minutes need no CKB."
      : "Short indie games for the web, each listed with its licence and credited to its author. Press Play and the game starts at once.",
    href: "/library",
    kind: "app",
    cta: "Open the library",
  },
  {
    label: "Own",
    title: "A licence your own key mints",
    body: "Each minute you keep playing pays toward the game's price. At the price, billing stops for good and your wallet mints a Spore licence on Nervos CKB.",
    href: "/licences",
    kind: "app",
    cta: "Your licences",
  },
  {
    label: "Build",
    title: "90% of every paid minute",
    body: "For developers: upload an HTML5 build and set a price. Each paid minute is an invoice on your own Fiber node, which receives 90% of it within a second.",
    href: "/dev",
    kind: "page",
    cta: "List your game",
  },
] as const;

const STEPS = [
  {
    n: "1",
    title: "Paid one minute ahead",
    body: "Near the end of every minute your wallet pays for the next one, so you never play an unpaid second and never pay for one you did not play.",
  },
  {
    n: "2",
    title: "Through the Ownd hub",
    body: "The Fiber node in your tab pays over its one-way channel to the Ownd hub, which forwards the payment to the developer's node.",
  },
  {
    n: "3",
    title: "90% to the developer",
    body: "Each minute is an invoice on the developer's own node for 90% of it. The hub keeps 10% as its routing fee, taken in flight.",
  },
  {
    n: "4",
    title: "The ring moves on success",
    body: "% owned rises only when your wallet sees its own payment succeed. If a payment has not landed, the game pauses right there.",
  },
];

const LICENCE_FACTS = [
  ["Minted by", "Your wallet, with your own key"],
  ["Held in", "Its own Spore cell on CKB"],
  ["Signed by", "Ownd, so anyone can check it"],
  ["Melted", "Ends the licence, returns its deposit"],
];

const PLAY_TOKEN_SNIPPET = `// In the game: window.ownd comes from Ownd's pause shim.
window.ownd.onPlayToken((token) => {
  if (token) socket.send(JSON.stringify({ type: "token", token }));
});

// On your server: check each token with Ownd's public key.
const r = verifyPlayToken(token, {
  publicKey,
  game: "your-game-slug",
  network: "${IS_MAINNET ? "mainnet" : "testnet"}",
});
if (!r.ok) closeConnection(r.reason);`;

const DEV_LINKS = [
  { label: "Your games", href: "/dev" },
  { label: "Upload a game", href: "/dev/new" },
  { label: "Pilot dashboard", href: PILOT_DASHBOARD_HREF },
  { label: "llms.txt", href: "/llms.txt" },
];

const BUILT_IN = [
  {
    title: "A Fiber node in your tab",
    body: "Your wallet is a small Fiber node that runs in the page, with its own keys. Ownd's servers never hold them.",
  },
  {
    title: "A one-way payment channel",
    body: "Your node opens one channel to the Ownd hub, so paying for a minute needs no transaction on chain.",
  },
  {
    title: "One invoice per minute",
    body: "Every paid minute is its own invoice on the developer's node, one per player, game and minute, so no minute is paid twice.",
  },
  {
    title: "A fee taken in flight",
    body: "The hub keeps its 10% routing fee as it forwards each payment, so the developer receives 90% straight away.",
  },
  {
    title: "A licence that is a Spore",
    body: "At the price your own key mints a Spore on CKB: a cell holding the licence, signed by Ownd, that anyone can check.",
  },
  {
    title: "A deposit you get back",
    body: "A Spore keeps some CKB in its cell as a deposit. Melting it ends the licence and returns that deposit to its owner.",
  },
  {
    title: "A watchtower on your channel",
    body: "If your channel is ever force-closed while your page is shut, Ownd's watchtower claims your share and sends it on to you.",
  },
  {
    title: "Keys behind a passkey",
    body: "One passkey approval protects your wallet's keys. After that, a new page asks for the passkey before the wallet opens.",
  },
  {
    title: "Cash out at any time",
    body: "Cash out closes your channel and returns what is left in it to your wallet on CKB.",
  },
];

const STATUS = [
  IS_MAINNET
    ? {
        title: "Mainnet, small amounts",
        body: `Every minute is a Fiber payment in real CKB, shown in dollars at ${rateNote()}. For this pilot a game costs at most ${ckbShort(NETWORK_RULES.maxPrice, 0)}. To try it for free, switch to testnet.`,
      }
    : {
        title: "Live on testnet and mainnet",
        body: "This is the testnet site: every minute is a real Fiber payment in test CKB, shown at a fixed 1 CKB = 1 cent, and no real money moves. The same Ownd runs on CKB mainnet with real CKB, in small amounts.",
      },
  IS_MAINNET
    ? { title: "Your own CKB", body: "Your wallet is protected with a passkey and backed up before you add CKB. Ownd never sends CKB to players on mainnet." }
    : { title: "Funded for you", body: "Ownd's testnet sponsor funds each new wallet, and the payment channel opens in the background while you play." },
  { title: "Your keys stay with you", body: "Ownd's servers keep business records only and never hold your wallet's keys." },
  { title: "One tab at a time", body: "The wallet runs in the page, one tab at a time. Keep it open while you play; pausing or going idle stops the clock." },
  { title: "A crash earns a free minute", body: "If a game crashes during a paid minute, your next minute is free, up to three times a day per game." },
  { title: "For adults", body: "Ownd is for adults (18+). Games listed here are not aimed at children." },
];

export function HomePage() {
  return (
    <div className="relative min-h-screen bg-panel text-foreground">
      <SiteHeader />

      <main id="main">
        {/* hero: a full-height panel with cut marks; on desktop the example journey card on the right */}
        <section aria-labelledby="hero-title" className="mx-auto max-w-[1400px] px-4 pt-3 sm:px-7 sm:pt-6">
          <div className="ow-cutmarks">
            <div className="ow-panel grid min-h-[max(520px,calc(100svh-8rem))] items-end gap-10 px-5 pb-8 pt-24 sm:px-10 sm:pb-10 lg:h-[calc(100svh-10rem)] lg:max-h-[980px] lg:min-h-[640px] lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)] lg:px-14 lg:pb-14">
              <WarmField />
              <div className="relative z-10 max-w-[760px]">
                <p className="ow-label text-soft">
                  On Fiber Network and Nervos CKB{" "}
                  <span className="whitespace-nowrap">
                    {IS_MAINNET ? "mainnet" : "testnet"}
                    <MinuteDots n={3} className="ml-3 text-gold-deep" />
                  </span>
                </p>
                <h1 id="hero-title" className="ow-display-xl mt-5">
                  Play first.{" "}
                  <br />
                  Own it as you play.
                </h1>
                <p className="mt-6 max-w-[48ch] text-[18px] leading-[1.55] text-soft">
                  <span className="text-foreground">You never pay more than the price.</span> The first 10 minutes of every game are free. Keep playing and each minute
                  pays {perMinute} toward the price, over Fiber. When you reach it, the game is yours, with a licence on CKB.
                </p>
                <div className="mt-8 flex flex-wrap items-center gap-2">
                  <PrefetchLink href="/library" className="ow-btn ow-btn-ink ow-btn-lg">
                    Play free
                  </PrefetchLink>
                  <Link href="/about" className="ow-next ml-4 self-center">
                    How it works <NextArrow />
                  </Link>
                </div>
              </div>
              <div className="relative z-10 hidden justify-end self-center lg:flex">
                <HeroJourney />
              </div>
              <a
                href="#how"
                className="ow-rim absolute right-8 top-8 z-10 hidden h-10 items-center gap-2 rounded-xl px-4 text-[13.5px] text-foreground transition-colors hover:bg-panel/70 sm:inline-flex lg:right-14 lg:top-12"
              >
                How a minute is paid <span aria-hidden>↓</span>
              </a>
            </div>
          </div>
        </section>

        {/* testnet only: something to try with nothing to set up */}
        {!IS_MAINNET && (
          <section aria-label="Try it on testnet" className="mx-auto max-w-[1400px] px-4 pt-8 sm:px-7" data-testid="testnet-note">
            <p className="flex flex-wrap items-center gap-x-6 gap-y-2 px-1 text-[13.5px] leading-relaxed text-mute sm:px-3">
              <span className="inline-flex items-start gap-2">
                <span aria-hidden className="mt-[0.6em] h-1.5 w-1.5 shrink-0 rounded-full bg-gold-deep" />
                <span>
                  <span className="text-foreground">Nothing to set up on testnet.</span>{" "}
                  Ownd&apos;s testnet sponsor funds your wallet when you press Play: no faucet, nothing to buy.
                </span>
              </span>
              <a href={PILOT_DASHBOARD_HREF} className="ow-next text-[13.5px]">
                Live pilot dashboard <NextArrow />
              </a>
              <a href={EXAMPLE_LICENCE_TX} target="_blank" rel="noreferrer" className="ow-next text-[13.5px]">
                A licence a player&apos;s key minted <OutArrow className="text-faint" />
              </a>
            </p>
          </section>
        )}

        {/* what Ownd is: play, own, build */}
        <section aria-labelledby="what-ownd-is" className={`mx-auto max-w-[1400px] px-4 sm:px-7 ${IS_MAINNET ? "pt-16 sm:pt-24" : "pt-10 sm:pt-14"}`}>
          <h2 id="what-ownd-is" className="sr-only">
            What Ownd is
          </h2>
          <RiseIn className="ow-hairgrid grid overflow-hidden rounded-[18px] [--grid-cell:var(--ow-panel)] sm:grid-cols-3">
            {WHAT.map((w, i) => (
              <GlowCard key={w.label} data-appear-item className="flex flex-col p-6 sm:p-8">
                <span className="ow-kicker" data-n={`0${i + 1}`}>
                  <i />
                  {w.label}
                </span>
                <p className="mt-6 text-[20px] leading-snug tracking-[-0.012em]">{w.title}</p>
                <p className="mt-2 max-w-[38ch] text-[14px] leading-relaxed text-mute">{w.body}</p>
                {w.kind === "page" ? (
                  <a href={w.href} className="ow-next mt-auto pt-6">
                    {w.cta} <NextArrow />
                  </a>
                ) : (
                  <PrefetchLink href={w.href} className="ow-next mt-auto pt-6">
                    {w.cta} <NextArrow />
                  </PrefetchLink>
                )}
              </GlowCard>
            ))}
          </RiseIn>
        </section>

        {/* why play first, and the minute stream */}
        <section aria-labelledby="thesis" className="pb-6 pt-24 sm:pt-36">
          <RiseIn className="mx-auto max-w-[900px] px-6 text-center">
            <h2 id="thesis" className="ow-display-l" data-appear-item>
              Buying a game before you play it is a guess. Ownd lets you play first.
            </h2>
            <p className="mx-auto mt-6 max-w-[58ch] text-[17px] leading-[1.6] text-mute sm:text-[19px]" data-appear-item>
              Every minute you keep playing is paid as you play it, {perMinute} at a time, over Fiber. Each one moves you closer to owning the game, and the
              payments stop at the price.
            </p>
          </RiseIn>
          <div className="mt-12">
            <MinuteStream />
          </div>
          <div className="mx-auto mt-6 flex max-w-[900px] justify-between gap-6 px-6 text-[12px] text-mute sm:px-24">
            <span>What you play</span>
            <span className="text-faint">An illustration</span>
            <span className="text-right">What Fiber records</span>
          </div>
        </section>

        {/* how a minute is paid: four numbered steps, then the live figures */}
        <section id="how" aria-labelledby="how-title" className="mx-auto max-w-[1400px] scroll-mt-20 px-4 pb-10 pt-20 sm:px-7 sm:pb-16 sm:pt-32">
          <div className="ow-cutmarks">
            <div className="ow-panel overflow-clip bg-surface px-5 py-12 sm:px-10 sm:py-16">
              <div aria-hidden className="ow-warm-soft" />
              <RiseIn className="relative mx-auto max-w-[720px] text-center">
                <span className="ow-kicker" data-n="01" data-appear-item>
                  <i />
                  How it works
                </span>
                <h2 id="how-title" className="ow-display-l mt-5" data-appear-item>
                  How a minute is paid
                </h2>
                <p className="mx-auto mt-4 max-w-[52ch] text-[17px] leading-[1.6] text-mute sm:text-[19px]" data-appear-item>
                  After the free minutes, four steps for every minute you play, each one a real Fiber payment. You pay only for minutes you actually played.
                </p>
              </RiseIn>
              <RiseIn className="relative mt-12" stagger={140}>
                <div aria-hidden className="relative mb-5 hidden lg:block">
                  <span className="absolute left-[15px] right-[calc(25%-15px)] top-[15px] h-px bg-line-strong" />
                  <span className="ow-rule-draw absolute left-[15px] right-[calc(25%-15px)] top-[15px] h-px bg-foreground" />
                  <div className="relative grid grid-cols-4 gap-3">
                    {STEPS.map((s) => (
                      <span key={s.n} className="ow-step-node" data-appear-item>
                        {s.n}
                      </span>
                    ))}
                  </div>
                </div>
                <ol className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {STEPS.map((s) => (
                    <GlowCard key={s.n} as="li" data-appear-item className="ow-lit flex flex-col rounded-[16px] border border-line bg-panel p-5">
                      <span className="ow-label tnum lg:hidden">Step {s.n}</span>
                      <span className="mt-4 text-[18px] leading-snug tracking-[-0.01em] text-foreground lg:mt-0">{s.title}</span>
                      <span className="mt-2 text-[14px] leading-relaxed text-mute">{s.body}</span>
                    </GlowCard>
                  ))}
                </ol>
              </RiseIn>
              <div className="relative mx-auto mt-12 max-w-[960px]">
                <p className="mb-3 text-center text-[13px] text-mute">Ownd right now, as its API reports it</p>
                <LiveFigures />
              </div>
              <div className="relative mt-8 flex justify-center">
                <Link href="/about" className="ow-next">
                  How Ownd works, in detail <NextArrow />
                </Link>
              </div>
            </div>
          </div>
        </section>

        {/* games, read from the API */}
        <section aria-labelledby="games-title" className="mx-auto max-w-[1400px] px-4 py-20 sm:px-7 sm:py-32">
          <RiseIn className="max-w-[720px]">
            <span className="ow-kicker" data-n="02" data-appear-item>
              <i />
              Games
            </span>
            <h2 id="games-title" className="ow-display-l mt-5" data-appear-item>
              Games you can play now
            </h2>
            <p className="mt-5 max-w-[56ch] text-[17px] leading-[1.6] text-mute sm:text-[19px]" data-appear-item>
              Short indie games for the web, each listed with its licence and used with credit to its author. Prices settle in {IS_MAINNET ? "CKB on mainnet" : "testnet CKB"}.
            </p>
          </RiseIn>
          <LandingGames />
          <p className="mt-8 max-w-[70ch] text-[15px] leading-relaxed text-mute">
            <span className="text-foreground">Ownd is for adults (18+).</span> Games listed here are not aimed at children. Every game shows its price before you play,
            and its first 10 minutes are free.{" "}
            <PrefetchLink href="/library" className="text-foreground underline-offset-4 hover:underline">
              See the library <NextArrow />
            </PrefetchLink>
          </p>
        </section>

        {/* the licence, as anyone can check it */}
        <section id="licence" aria-labelledby="licence-title" className="mx-auto max-w-[1400px] scroll-mt-20 px-4 sm:px-7">
          <div className="grid gap-3 lg:grid-cols-2">
            <RiseIn className="ow-ticked flex flex-col justify-between rounded-[24px] bg-panel p-7 sm:p-10">
              <div>
                <span className="ow-kicker" data-n="03" data-appear-item>
                  <i />
                  The licence
                </span>
                <h2 id="licence-title" className="ow-display-l mt-5 max-w-[14ch]" data-appear-item>
                  A licence you hold, on CKB
                </h2>
                <p className="mt-5 max-w-[46ch] text-[17px] leading-[1.6] text-mute sm:text-[18px]" data-appear-item>
                  At the price your wallet mints a licence with your own key: a Spore on Nervos CKB, signed by Ownd, that says this wallet owns the game. Owners play
                  with no meter.
                </p>
              </div>
              <div className="mt-10" data-appear-item>
                <ul className="divide-y divide-line border-y border-line text-[15px]">
                  {LICENCE_FACTS.map(([k, v]) => (
                    <li key={k} className="flex flex-wrap justify-between gap-x-6 gap-y-1 py-4">
                      <span>{k}</span>
                      <span className="text-mute">{v}</span>
                    </li>
                  ))}
                </ul>
                <div className="mt-8 flex flex-wrap gap-2">
                  <PrefetchLink href="/licences" className="ow-btn ow-btn-ink">
                    Your licences
                  </PrefetchLink>
                  <Link href="/about" className="ow-btn ow-btn-quiet">
                    How owning works
                  </Link>
                </div>
              </div>
            </RiseIn>
            <div className="ow-panel flex min-h-[500px] items-center justify-center px-4 py-10 sm:px-10">
              <div aria-hidden className="ow-warm ow-sway" />
              <figure className="ow-rim ow-lit relative w-full max-w-[420px] p-2" aria-labelledby="licence-cell-title">
                <div className="rounded-[12px] bg-panel p-5">
                  <div className="flex items-center justify-between gap-3">
                    <p id="licence-cell-title" className="ow-label">
                      A licence cell on CKB
                    </p>
                    <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[12px] font-medium text-gold">
                      <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-gold-deep" />
                      Your key
                    </span>
                  </div>
                  <dl className="mt-4 divide-y divide-line text-[14px]">
                    {[
                      ["Lock", "Your key"],
                      ["Type", "Spore"],
                      ["Content", "The game, your lock hash, the amount paid and the time, signed by Ownd"],
                      ["Deposit", "CKB held in the cell"],
                    ].map(([k, v]) => (
                      <div key={k} className="grid gap-1 py-3 sm:grid-cols-[96px_1fr] sm:gap-4">
                        <dt className="text-mute">{k}</dt>
                        <dd className="text-foreground">{v}</dd>
                      </div>
                    ))}
                  </dl>
                  <div className="mt-3 flex items-center justify-between gap-3 rounded-[10px] bg-surface px-3.5 py-2.5 text-[13px]">
                    <span className="text-mute">The meter</span>
                    <span className="inline-flex items-center gap-2 text-foreground">
                      Stopped for good <MinuteDots n={4} className="text-gold-deep" />
                    </span>
                  </div>
                  {IS_MAINNET ? (
                    <PrefetchLink href="/licences" className="ow-next mt-5">
                      Your licences <NextArrow />
                    </PrefetchLink>
                  ) : (
                    <a href={EXAMPLE_LICENCE_TX} target="_blank" rel="noreferrer" className="ow-next mt-5">
                      See one on the CKB explorer <OutArrow />
                    </a>
                  )}
                </div>
              </figure>
            </div>
          </div>
        </section>

        {/* developers: a dark panel with a dot texture */}
        <section aria-labelledby="dev-title" className="mx-auto max-w-[1400px] px-4 pb-20 pt-20 sm:px-7 sm:pb-32 sm:pt-32">
          <div className="ow-cutmarks">
            <div className="ow-ink-scope ow-panel grid gap-10 bg-background px-6 py-12 text-foreground sm:px-12 sm:py-16 lg:grid-cols-[1fr_1.1fr] lg:items-center">
              <div className="ow-dot-texture" />
              <RiseIn className="relative min-w-0">
                <span className="ow-kicker" data-n="04" data-appear-item>
                  <i />
                  For developers
                </span>
                <h2 id="dev-title" className="ow-display-l mt-5 max-w-[15ch] text-foreground" data-appear-item>
                  Earn from every minute someone keeps playing
                </h2>
                <p className="mt-5 max-w-[48ch] text-[17px] leading-[1.6] text-mute sm:text-[18px]" data-appear-item>
                  Upload your HTML5 build, set a price and a typical playthrough, and share one link. Each paid minute is an invoice on your own Fiber node for 90%
                  of the minute, and it arrives within a second. Games with their own server check every player with a play token.
                </p>
                <div className="mt-8 flex flex-wrap gap-2" data-appear-item>
                  {/* Plain links: developer pages load as their own document (wallet popups need window.opener). */}
                  <a href="/dev" className="ow-btn ow-btn-ink">
                    List your game
                  </a>
                  <a href={PILOT_DASHBOARD_HREF} className="ow-btn ow-btn-quiet">
                    See a pilot dashboard <NextArrow />
                  </a>
                </div>
              </RiseIn>
              <div className="relative min-w-0">
                <SnippetCard code={PLAY_TOKEN_SNIPPET} title="Play tokens, for games with their own server" meta="JavaScript" className="ow-lit bg-surface" />
                <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-[13.5px]">
                  {DEV_LINKS.map((l) => (
                    <a key={l.label} href={l.href} className="ow-touch text-soft transition-colors hover:text-foreground">
                      {l.label}
                    </a>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* what Fiber and CKB provide: nine cells */}
        <section aria-labelledby="built-in" className="mx-auto max-w-[1400px] px-4 pb-20 sm:px-7 sm:pb-32">
          <div className="grid gap-12 lg:grid-cols-[1fr_2fr]">
            <RiseIn className="lg:sticky lg:top-28 lg:self-start">
              <span className="ow-kicker" data-n="05" data-appear-item>
                <i />
                Built in
              </span>
              <h2 id="built-in" className="ow-display-l mt-5 max-w-[11ch]" data-appear-item>
                Built on Fiber and CKB
              </h2>
              <p className="mt-5 max-w-[38ch] text-[15px] leading-relaxed text-mute" data-appear-item>
                Ownd leans on what Fiber Network and Nervos CKB already do. Each of these is part of how a minute is paid today.
              </p>
            </RiseIn>
            <RiseIn className="ow-hairgrid grid overflow-hidden rounded-[18px] [--grid-cell:var(--ow-panel)] sm:grid-cols-2 xl:grid-cols-3" stagger={45}>
              {BUILT_IN.map((n, i) => (
                // with two columns (sm to xl) an odd last cell takes the whole row
                <GlowCard key={n.title} data-appear-item className="p-6 sm:max-xl:last:odd:col-span-2">
                  <span className="text-[12px] tabular-nums text-faint">{String(i + 1).padStart(2, "0")}</span>
                  <p className="mt-4 text-[17px] leading-snug tracking-[-0.01em]">{n.title}</p>
                  <p className="mt-2.5 text-[14px] leading-relaxed text-mute">{n.body}</p>
                </GlowCard>
              ))}
            </RiseIn>
          </div>
        </section>

        {/* status: what holds on this network */}
        <section aria-labelledby="status" className="mx-auto max-w-[1400px] px-4 sm:px-7">
          <div className="grid gap-12 lg:grid-cols-[1fr_2fr]">
            <RiseIn>
              <span className="ow-kicker" data-n="06" data-appear-item>
                <i />
                Status
              </span>
              <h2 id="status" className="ow-display-l mt-5 max-w-[11ch]" data-appear-item>
                Where it stands
              </h2>
              <div className="mt-6 flex flex-col items-start gap-3" data-appear-item>
                <Link href="/about" className="ow-next">
                  How Ownd works <NextArrow />
                </Link>
                {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- /play/* is cross-origin isolated: entering it needs a full page load. */}
                <a href="/play/diagnostics" className="ow-next">
                  Check your device <NextArrow />
                </a>
              </div>
            </RiseIn>
            <RiseIn className="grid gap-x-10 gap-y-10 sm:grid-cols-2 xl:grid-cols-3" stagger={45}>
              {STATUS.map((t) => (
                <div key={t.title} className="border-t border-foreground pt-5" data-appear-item>
                  <p className="text-[18px] leading-snug tracking-[-0.01em]">{t.title}</p>
                  <p className="mt-3 text-[14px] leading-relaxed text-mute">{t.body}</p>
                </div>
              ))}
            </RiseIn>
          </div>
        </section>

        {/* closing call to action */}
        <section aria-labelledby="start" className="mx-auto max-w-[1400px] px-4 pt-20 sm:px-7 sm:pt-32">
          <div className="ow-cutmarks">
            <div className="ow-panel flex min-h-[420px] flex-col justify-end px-6 pb-10 pt-24 sm:px-12 sm:pb-14">
              <WarmField />
              <div className="pointer-events-none absolute -right-16 top-1/2 z-0 hidden -translate-y-1/2 opacity-[0.08] md:block">
                <Mark size={420} />
              </div>
              <RiseIn className="relative z-10 max-w-[720px]">
                <h2 id="start" className="ow-display-l" data-appear-item>
                  Ten minutes free on every game
                </h2>
                <p className="mt-5 max-w-[50ch] text-[17px] leading-[1.6] text-soft" data-appear-item>
                  Press Play and the game starts at once. Pay only if you keep playing, and never more than the price.
                  {IS_MAINNET ? "" : " On testnet there is nothing to set up: the sponsor funds your wallet."}
                </p>
                <div className="mt-8 flex flex-wrap gap-2" data-appear-item>
                  <PrefetchLink href="/library" className="ow-btn ow-btn-ink ow-btn-lg">
                    Play free
                  </PrefetchLink>
                  <a href="/dev" className="ow-btn ow-btn-ghost ow-btn-lg">
                    List your game
                  </a>
                </div>
              </RiseIn>
            </div>
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}
