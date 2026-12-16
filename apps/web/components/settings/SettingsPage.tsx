"use client";

import { DEFAULT_DAILY_BUDGET_CENTS, type Budget } from "@ownd/core";
import { useState, type ReactNode } from "react";
import { getApi } from "../../lib/api";
import { CHAIN, IS_MAINNET, NETWORK_RULES, OTHER_NETWORK_URL, rateNote } from "../../lib/env";
import { useAsync, useHydrated } from "../../lib/hooks";
import { browserStore, KEYS } from "../../lib/storage";
import { Icon, LinkButton, NetworkLabel, PageHeader, Pill, Skeleton, ui, type IconName } from "../ui";
import { BudgetEditor } from "./Budget";
import s from "./settings.module.css";

/** One setting: what it is on the left, its value or control on the right. */
function Row({ title, detail, children }: { title: ReactNode; detail?: ReactNode; children?: ReactNode }) {
  return (
    <div className={s.row}>
      <div className={s.rowText}>
        <p className={s.rowTitle}>{title}</p>
        {detail ? <div className={s.rowDetail}>{detail}</div> : null}
      </div>
      {children ? <div className={s.rowControl}>{children}</div> : null}
    </div>
  );
}

function Section({ id, title, description, icon, testId, children }: { id: string; title: string; description: string; icon: IconName; testId: string; children: ReactNode }) {
  return (
    <section className={`${ui.surface} ${s.section}`} aria-labelledby={id} data-testid={testId}>
      <div className={s.sectionHead}>
        <span className={ui.chip} aria-hidden="true">
          <Icon name={icon} size={17} />
        </span>
        <div>
          <h2 id={id} className={s.sectionTitle}>
            {title}
          </h2>
          <p className={s.sectionDescription}>{description}</p>
        </div>
      </div>
      {children}
    </section>
  );
}

function NetworkSection() {
  const other = IS_MAINNET ? "testnet" : "mainnet";
  return (
    <Section id="network-title" title="Network" icon="spark" description="Each network is its own Ownd site, with its own wallet, budget and passkey." testId="settings-network">
      <div className={s.rows}>
        <Row
          title="This site"
          detail={
            IS_MAINNET
              ? `Real CKB on ${CHAIN.label}. Every amount is capped for this pilot.`
              : `Test CKB on ${CHAIN.label}. ${NETWORK_RULES.sponsor ? "The testnet sponsor funds new wallets, so nothing here is real money." : "Nothing here is real money."}`
          }
        >
          <NetworkLabel />
        </Row>
        <Row title="Prices in dollars" detail="Games are priced and paid in CKB. Dollars are shown at this rate.">
          <span className={s.value}>{rateNote()}</span>
        </Row>
        {OTHER_NETWORK_URL && (
          <Row title={`Ownd on ${other}`} detail={IS_MAINNET ? "Free test CKB: try everything without real money." : "Real CKB, with small capped amounts."}>
            <LinkButton href={`${OTHER_NETWORK_URL}/settings`} size="sm">
              Go to {other} <Icon name="arrow-right" size={14} />
            </LinkButton>
          </Row>
        )}
      </div>
    </Section>
  );
}

function ProtectionStatus({ passkey }: { passkey: { credentialId: string } | null }) {
  const backup = useAsync(async () => (passkey ? getApi().passkeyBackup(passkey.credentialId) : null), [passkey?.credentialId ?? null]);
  if (!passkey)
    return (
      <Row
        title="Passkey"
        detail={
          NETWORK_RULES.deposit
            ? "Not protected yet. Before you add CKB, the wallet asks you to protect it with a passkey and keeps an encrypted backup."
            : "Not protected yet. Your keys are kept in this browser only. When a game first asks to pay, the wallet offers to protect them with a passkey if this browser supports one."
        }
      >
        <Pill>Not protected</Pill>
      </Row>
    );
  return (
    <>
      <Row title="Passkey" detail="Your keys are encrypted with a passkey, so this browser asks for it before the wallet can pay.">
        <Pill tone="ok">
          <Icon name="check" size={12} /> Protected
        </Pill>
      </Row>
      {backup.data !== null && (
        <Row
          title="Backup"
          detail={
            backup.data.encryptedBackup
              ? "Ownd keeps an encrypted copy that only your passkey can open, so the same wallet comes back if this browser's data is cleared."
              : "No encrypted copy is stored, so the wallet cannot be restored if this browser's data is cleared."
          }
        >
          {backup.data.encryptedBackup ? <Pill tone="ok">Stored</Pill> : <Pill>None</Pill>}
        </Row>
      )}
    </>
  );
}

export function SettingsPage() {
  const hydrated = useHydrated();
  const hasPlayer = hydrated && !!browserStore().get(KEYS.playerToken);
  const me = useAsync(async () => (hasPlayer ? getApi().me() : null), [hasPlayer]);
  const [budget, setBudget] = useState<Budget | null>(null);
  const shownBudget = budget ?? me.data?.budget ?? null;
  const loading = !hydrated || (hasPlayer && me.loading && !me.data);

  return (
    <div className={s.page} data-stagger>
      <PageHeader title="Settings" description="Your daily budget, the network this site runs on, and how this browser's wallet is protected." />

      <Section id="budget-title" title="Daily budget" icon="sliders" description="The most your wallet pays in a day, across every game." testId="settings-budget">
        {loading ? (
          <Skeleton height={96} />
        ) : !hasPlayer ? (
          <p className={s.muted} data-testid="settings-budget-guest">
            You choose a budget the first time a game asks to pay, at the end of its free minutes. Until then nothing is paid, so there is nothing to set. It starts at $
            {DEFAULT_DAILY_BUDGET_CENTS / 100} a day.
          </p>
        ) : shownBudget ? (
          <BudgetEditor budget={shownBudget} onSaved={setBudget} />
        ) : (
          <p className={s.muted}>The budget could not be loaded. Reload the page to try again.</p>
        )}
      </Section>

      <NetworkSection />

      <Section id="protection-title" title="Wallet protection" icon="key" description="Your wallet lives in this browser. Ownd never holds your keys." testId="settings-protection">
        {loading ? (
          <Skeleton height={64} />
        ) : !hasPlayer ? (
          <div className={s.rows}>
            <Row title="No wallet in this browser" detail="A wallet is made here the first time you press Play. Played here before and cleared your browser? Restore it with your passkey on the wallet page.">
              {/* A plain link: the wallet page is cross-origin isolated, so it loads as its own document. */}
              <LinkButton href="/wallet" size="sm">
                Open the wallet
              </LinkButton>
            </Row>
          </div>
        ) : me.data ? (
          <div className={s.rows}>
            <ProtectionStatus passkey={me.data.passkey} />
            <Row title="Unlock, cash out and restore" detail="Balances, the payment channel and sending CKB to your own wallet are on the wallet page.">
              <LinkButton href="/wallet" size="sm">
                Open the wallet
              </LinkButton>
            </Row>
          </div>
        ) : (
          <p className={s.muted}>Your wallet&apos;s status could not be loaded. Reload the page to try again.</p>
        )}
      </Section>
    </div>
  );
}
