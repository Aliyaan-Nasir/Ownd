import type { Metadata } from "next";
import type { ReactNode } from "react";
import { WarmField } from "../../../components/landing/WarmField";
import { MinuteDots } from "../../../components/landing/MinuteDots";
import { RiseIn } from "../../../components/landing/RiseIn";
import { GlowCard } from "../../../components/landing/GlowCard";
import { Mark } from "../../../components/Logo";
import { PrefetchLink } from "../../../components/site/PrefetchLink";
import { SiteFooter } from "../../../components/site/SiteFooter";
import { SiteHeader } from "../../../components/site/SiteHeader";
import { ckbShort, money } from "../../../lib/format";
import { IS_MAINNET, NETWORK_RULES, rateNote } from "../../../lib/env";

export const metadata: Metadata = { title: "How it works" };

const FLOW: { title: string; body: ReactNode }[] = [
  {
    title: "Ten minutes free.",
    body: (
      <>
        Press Play and the game starts at once. While you play, a wallet is created in this browser tab: a small Fiber node with its own keys.{" "}
        {IS_MAINNET
          ? "You protect it with a passkey, add your own CKB, and it opens a one-way payment channel to the Ownd hub."
          : "A testnet sponsor funds it and it opens a one-way payment channel to the Ownd hub."}
      </>
    ),
  },
  {
    title: "One approval at minute 10.",
    body: IS_MAINNET
      ? "The game pauses and shows the rate, the cap and your daily budget. One tap to approve; after that there is nothing to confirm each minute."
      : "The game pauses and shows the rate, the cap and your daily budget. One passkey approval protects your wallet; after that there is nothing to confirm each minute.",
  },
  {
    title: "Each minute is paid one minute ahead.",
    body: "Near the end of every minute your wallet pays for the next one over Fiber. If the payment has not landed by the boundary, the game pauses exactly there, so you never play an unpaid second and never pay for a second you did not play.",
  },
  {
    title: "Progress is “% owned”, not a meter.",
    body: "The ring fills only when your wallet sees its own payment succeed. Pausing, switching tabs or going idle stops the clock. The receipt drawer lists every minute with its payment hash.",
  },
  {
    title: "Owned at the price.",
    body: "When your payments reach the price, billing stops for good and your wallet mints a licence on CKB: a Spore cell signed by Ownd that says this wallet owns the game. Owners play with no meter.",
  },
];

const MONEY = [
  {
    label: "You",
    body: "Your keys stay in your browser. Money stays in your own channel until a minute is paid, one minute at a time. There is no prepaid balance.",
  },
  {
    label: "The developer",
    body: "Each minute is an invoice on the developer's Fiber node. They receive 90% of it within a second, on their own node.",
  },
  {
    label: "Ownd",
    body: "Ownd runs the hub that routes the payment and keeps 10% as its routing fee, taken in flight. Ownd's servers keep business records only and never hold your wallet's keys.",
  },
];

const NETWORK_FACTS: { title: string; body: ReactNode }[] = IS_MAINNET
  ? [
      {
        title: "Real CKB, small amounts.",
        body: `Every minute is a Fiber payment in real CKB, shown in dollars at ${rateNote()}. For this pilot a game costs at most ${ckbShort(NETWORK_RULES.maxPrice, 0)} (${money(
          NETWORK_RULES.maxPrice,
        )}) and a payment channel holds ${ckbShort(NETWORK_RULES.channelFunding, 0)}.`,
      },
      {
        title: "Your CKB, your keys.",
        body: "Before you add CKB, your wallet is protected with a passkey and an encrypted backup is stored, so a cleared browser can restore it. Ownd never sends CKB to players on mainnet and cannot open your wallet.",
      },
      {
        title: "Take it back at any time.",
        body: "Cash out closes your channel, and “Send to my own wallet” returns your CKB to an address you choose. Your licence deposit stays in your licence, a cell only your key controls.",
      },
      {
        title: "Watched channels.",
        body: "Ownd's watchtower keeps an eye on every in-page wallet's channel: if one is ever force-closed while your page is shut, it claims your share and Ownd sends all of it on to your own address.",
      },
      { title: "Try it free first.", body: "The testnet version runs the same games with free test CKB." },
    ]
  : [
      {
        title: "Real payments, test money.",
        body: "Every minute is a real Fiber payment on the CKB testnet. Prices are shown in dollars at a fixed 1 CKB = 1 cent, so amounts read like real prices.",
      },
      { title: "Funded for you.", body: "Ownd's testnet treasury funds each new wallet, and the payment channel opens in the background while you play." },
      {
        title: "Developers choose how they are paid.",
        body: "Each developer receives on their own Fiber node, or on a managed account that Ownd runs for them.",
      },
      {
        title: "A licence you hold.",
        body: "The licence is a Spore on CKB, held by your own key, signed by Ownd, and checkable by anyone. Every game is listed with its author's permission and credited.",
      },
    ];

const GOOD_TO_KNOW: ReactNode[] = [
  <>
    Ownd works in modern browsers on computers and phones. Want to check a device first? Open the{" "}
    {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- /play/* is cross-origin isolated: entering it needs a full page load. */}
    <a href="/play/diagnostics" className="text-foreground underline underline-offset-4">
      phone check
    </a>
    .
  </>,
  "Keep the tab open while you play: the wallet runs in it, one tab at a time.",
  "If a game crashes during a paid minute, your next minute is free (up to three times a day per game).",
  "Paid a minute twice before the game is yours? Your next minute is free, automatically.",
  "Ownd is for adults. Games here are not aimed at children.",
];

function SectionHead({ n, label, id, title, children }: { n: string; label: string; id: string; title: string; children?: ReactNode }) {
  return (
    <RiseIn className="lg:sticky lg:top-28 lg:self-start">
      <span className="ow-kicker" data-n={n} data-appear-item>
        <i />
        {label}
      </span>
      <h2 id={id} className="ow-display-l mt-5 max-w-[14ch]" data-appear-item>
        {title}
      </h2>
      {children}
    </RiseIn>
  );
}

export default function Page() {
  return (
    <div className="relative min-h-screen bg-panel text-foreground">
      <SiteHeader />

      <main id="main">
        <section aria-labelledby="about-title" className="mx-auto max-w-[1400px] px-4 pt-3 sm:px-7 sm:pt-6">
          <div className="ow-cutmarks">
            <div className="ow-panel flex min-h-[460px] flex-col justify-end px-5 pb-10 pt-24 sm:px-10 lg:min-h-[520px] lg:px-14 lg:pb-14">
              <WarmField />
              <div className="relative z-10 max-w-[760px]">
                <p className="ow-label text-soft">
                  On Fiber Network and Nervos{" "}
                  <span className="whitespace-nowrap">
                    CKB
                    <MinuteDots n={3} className="ml-3 text-gold-deep" />
                  </span>
                </p>
                <h1 id="about-title" className="ow-display-xl mt-5">
                  How Ownd works
                </h1>
                <p className="mt-6 max-w-[52ch] text-[18px] leading-[1.55] text-soft">
                  Play first, own it as you play, and never pay more than the price. This page explains where the money goes, who controls it, and how the{" "}
                  {IS_MAINNET ? "mainnet" : "testnet"} version runs.
                </p>
              </div>
            </div>
          </div>
        </section>

        <section aria-labelledby="flow" className="mx-auto max-w-[1400px] px-4 pt-20 sm:px-7 sm:pt-32">
          <div className="grid gap-12 lg:grid-cols-[1fr_2fr]">
            <SectionHead n="01" label="Step by step" id="flow" title="From Play to owning the game" />
            <RiseIn as="ol" className="grid gap-y-8" stagger={60}>
              {FLOW.map((f, i) => (
                <li key={f.title} className="grid gap-3 border-t border-foreground pt-5 sm:grid-cols-[64px_1fr]" data-appear-item>
                  <span className="tnum text-[12px] text-faint">{String(i + 1).padStart(2, "0")}</span>
                  <p className="max-w-[62ch] text-[15.5px] leading-relaxed text-mute">
                    <strong className="font-normal text-foreground">{f.title}</strong> {f.body}
                  </p>
                </li>
              ))}
            </RiseIn>
          </div>
        </section>

        <section aria-labelledby="money" className="mx-auto max-w-[1400px] px-4 pt-20 sm:px-7 sm:pt-32">
          <RiseIn className="max-w-[720px]">
            <span className="ow-kicker" data-n="02" data-appear-item>
              <i />
              The money
            </span>
            <h2 id="money" className="ow-display-l mt-5" data-appear-item>
              Who controls the money
            </h2>
          </RiseIn>
          <RiseIn className="ow-hairgrid mt-10 grid overflow-hidden rounded-[18px] [--grid-cell:var(--ow-panel)] sm:grid-cols-3">
            {MONEY.map((m, i) => (
              <GlowCard key={m.label} data-appear-item className="flex flex-col p-6 sm:p-8">
                <span className="ow-kicker" data-n={`0${i + 1}`}>
                  <i />
                  Who
                </span>
                <h3 className="mt-6 text-[20px] leading-snug tracking-[-0.012em]">{m.label}</h3>
                <p className="mt-2 max-w-[40ch] text-[14.5px] leading-relaxed text-mute">{m.body}</p>
              </GlowCard>
            ))}
          </RiseIn>
        </section>

        <section aria-labelledby={IS_MAINNET ? "mainnet" : "testnet"} className="mx-auto max-w-[1400px] px-4 pt-20 sm:px-7 sm:pt-32">
          <div className="grid gap-12 lg:grid-cols-[1fr_2fr]">
            <SectionHead n="03" label="This network" id={IS_MAINNET ? "mainnet" : "testnet"} title={IS_MAINNET ? "Running on mainnet" : "Running on testnet"} />
            <div className="ow-ticked rounded-[24px] bg-panel px-6 py-2 sm:px-8">
              <ul className="divide-y divide-line">
                {NETWORK_FACTS.map((f) => (
                  <li key={f.title} className="py-5 text-[15px] leading-relaxed text-mute">
                    <strong className="font-normal text-foreground">{f.title}</strong> {f.body}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        <section aria-labelledby="good-to-know" className="mx-auto max-w-[1400px] px-4 pt-20 sm:px-7 sm:pt-32">
          <div className="grid gap-12 lg:grid-cols-[1fr_2fr]">
            <SectionHead n="04" label="Before you play" id="good-to-know" title="Good to know" />
            <RiseIn className="grid gap-x-10 gap-y-8 sm:grid-cols-2" stagger={45}>
              {GOOD_TO_KNOW.map((g, i) => (
                <p key={i} className="border-t border-foreground pt-5 text-[15px] leading-relaxed text-mute" data-appear-item>
                  {g}
                </p>
              ))}
            </RiseIn>
          </div>
        </section>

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
                </p>
                <div className="mt-8 flex flex-wrap gap-2" data-appear-item>
                  <PrefetchLink href="/library" className="ow-btn ow-btn-ink ow-btn-lg">
                    Find a game
                  </PrefetchLink>
                  {/* A plain link: developer pages load as their own document (wallet popups need window.opener). */}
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
