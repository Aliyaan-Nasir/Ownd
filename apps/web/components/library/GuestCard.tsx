"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { NETWORK_RULES } from "../../lib/env";
import { useStoredValue } from "../../lib/hooks";
import { KEYS } from "../../lib/storage";
import { Mark } from "../Logo";
import { Icon, ui } from "../ui";
import s from "./library.module.css";

function Path({ icon, title, children, action }: { icon: ReactNode; title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className={`${ui.well} ${s.path}`}>
      <div className={s.pathHead}>
        <span className={ui.chip} aria-hidden="true">
          {icon}
        </span>
        <div>
          <h3 className={s.pathTitle}>{title}</h3>
          <p className={s.pathBody}>{children}</p>
        </div>
      </div>
      {action ? <div className={s.pathAction}>{action}</div> : null}
    </div>
  );
}

/** What a player gets before paying anything: shown until they choose to keep playing a game. */
export function GuestCard({ freeMinutes }: { freeMinutes: number }) {
  const hasWallet = !!useStoredValue(KEYS.playerToken);
  return (
    <section className={`${ui.surface} ${s.guest}`} aria-labelledby="guest-title" data-testid="guest-card">
      <div className={s.guestHead}>
        <span className={s.guestMark} aria-hidden="true">
          <Mark size={22} />
        </span>
        <div>
          <h2 id="guest-title" className={s.guestTitle}>
            The first {freeMinutes} minutes of every game are free
          </h2>
          <p className={s.guestLead}>
            {NETWORK_RULES.deposit ? "No sign-up." : "No sign-up and nothing to buy."} You pay only if you choose to keep playing, and never more than the price.
          </p>
        </div>
      </div>
      <div className={s.paths}>
        <Path
          icon={<Icon name="play" size={18} />}
          title="Press Play"
          action={
            !hasWallet ? (
              <p className={s.restore}>
                Played here before and cleared your browser?{" "}
                {/* /wallet is cross-origin isolated: a full document load, never next/link. */}
                <a href="/wallet">Restore your wallet with your passkey</a> first.
              </p>
            ) : null
          }
        >
          {NETWORK_RULES.deposit
            ? "The game starts at once. A wallet is created in this browser when you press Play; the free minutes need no CKB."
            : "The game starts at once. A testnet wallet is created in this browser and the testnet sponsor funds it in the background: no faucet, nothing to install."}
        </Path>
        <Path
          icon={<Icon name="seal" size={18} />}
          title="Keep playing to own it"
          action={
            <Link href="/about" className={s.pathLink}>
              How it works <Icon name="arrow-right" size={14} />
            </Link>
          }
        >
          {NETWORK_RULES.deposit
            ? `At minute ${freeMinutes} the game pauses and asks. To go on, protect your wallet with a passkey and add your own CKB; each minute then pays a few cents toward the price. At the price your own key mints a Spore licence on CKB.`
            : `At minute ${freeMinutes} the game pauses and asks. Say yes and each minute pays a few cents toward the price; nothing is paid before that. At the price your own key mints a Spore licence on CKB.`}
        </Path>
      </div>
    </section>
  );
}
