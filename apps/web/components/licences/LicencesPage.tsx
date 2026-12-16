"use client";

import type { ProgressDto } from "@ownd/core";
import Link from "next/link";
import { describeError } from "../../lib/api";
import { CHAIN, explorerTxUrl } from "../../lib/env";
import { usePlayerMe } from "../../lib/player";
import { TryTestnet } from "../library/TryTestnet";
import { Button, EmptyState, Hash, Icon, PageHeader, Panel, Pill, Skeleton, Stat, StatRow, ui } from "../ui";
import s from "./licences.module.css";

const DATE = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "short", day: "numeric" });

export function LicencesPage() {
  const me = usePlayerMe();
  const owned = (me.data?.progress ?? []).filter((p) => p.ownedAt !== null).sort((a, b) => (b.ownedAt ?? 0) - (a.ownedAt ?? 0));
  const confirmed = owned.filter((p) => p.licenceStatus === "confirmed").length;

  return (
    <div className={s.page} data-stagger>
      <PageHeader title="Licences" description="The games you own. Each licence is a Spore cell on CKB that your own key minted; its deposit stays in it." />

      {me.loading && !me.data ? (
        <Panel title="Your licences">
          <div className={s.loading} aria-busy="true" aria-label="Loading licences">
            <Skeleton height={44} />
            <Skeleton height={44} />
          </div>
        </Panel>
      ) : me.error ? (
        <div role="alert">
          <EmptyState icon="alert" title="Your licences could not be loaded" description={describeError(me.error)} action={<Button onClick={me.reload}>Try again</Button>} />
        </div>
      ) : owned.length === 0 ? (
        <EmptyState
          testId="licences-empty"
          icon="seal"
          title="No licences yet"
          description="Keep playing a game and it becomes yours at its price; your wallet then mints the licence."
          action={
            <Link href="/library" className={`${ui.btn} ${ui.secondary} ${ui.sm}`}>
              Go to the Library <Icon name="arrow-right" size={14} />
            </Link>
          }
        />
      ) : (
        <>
          <div className={s.stats}>
            <StatRow label="Your licences">
              <Stat label="Games owned" value={owned.length} tone="accent" note="yours to keep" icon="seal" />
              <Stat label="Licences on chain" value={confirmed} note={`confirmed on ${CHAIN.label}`} icon="check" bar={confirmed / owned.length} />
              <Stat label="Latest" value={owned[0]?.ownedAt ? DATE.format(owned[0].ownedAt) : "-"} note={owned[0]?.title} icon="clock" />
            </StatRow>
          </div>
          <section className={`${ui.surface} ${s.listCard}`} aria-labelledby="licences-title">
            <div className={s.listHead}>
              <h2 id="licences-title" className={ui.panelTitle}>
                Your licences
              </h2>
              <p className={ui.panelDescription}>Newest first. Copy a hash, or open the transaction on the CKB explorer.</p>
            </div>
            <table className={`${ui.table} ${s.table}`} data-testid="licences-table">
              <caption className="visually-hidden">The games you own and their licences</caption>
              <thead>
                <tr>
                  <th scope="col">Game</th>
                  <th scope="col">Owned since</th>
                  <th scope="col">Spore id</th>
                  <th scope="col">Licence transaction</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {owned.map((p) => (
                  <LicenceRow key={p.slug} p={p} />
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}
      <TryTestnet />
    </div>
  );
}

function LicenceRow({ p }: { p: ProgressDto }) {
  return (
    <tr data-testid={`licence-${p.slug}`}>
      <th scope="row" className={s.game}>
        <span className={s.gameCell}>
          <span className={s.seal} aria-hidden="true">
            <Icon name="seal" size={16} />
          </span>
          <Link href={`/g/${p.slug}`}>{p.title}</Link>
        </span>
      </th>
      <td data-label="Owned since">{p.ownedAt !== null ? DATE.format(p.ownedAt) : "-"}</td>
      <td data-label="Spore id">{p.sporeId ? <Hash value={p.sporeId} head={10} tail={6} /> : <span className={s.muted}>Not on chain yet</span>}</td>
      <td data-label="Licence transaction">
        {p.licenceTxHash ? (
          <span className={s.tx}>
            <Hash value={p.licenceTxHash} head={10} tail={6} />
            <a className={s.explorer} href={explorerTxUrl(p.licenceTxHash)} target="_blank" rel="noreferrer noopener" data-testid="licence-explorer">
              Explorer <Icon name="external" size={13} />
            </a>
          </span>
        ) : (
          <span className={s.muted}>None yet</span>
        )}
      </td>
      <td data-label="Status">
        <LicenceStatus p={p} />
      </td>
    </tr>
  );
}

function LicenceStatus({ p }: { p: ProgressDto }) {
  if (p.licenceStatus === "confirmed") return <Pill tone="ok">Confirmed</Pill>;
  if (p.licenceStatus === "pending")
    return (
      <span className={s.status}>
        <Pill tone="accent">Pending</Pill>
        <span className={s.muted}>Confirming on chain (about a minute).</span>
      </span>
    );
  return (
    <span className={s.status}>
      {p.licenceStatus === "failed" ? <Pill tone="warn">Failed</Pill> : <Pill>Not minted</Pill>}
      <span className={s.muted}>
        {/* /play is cross-origin isolated: a full document load, never next/link. */}
        Open <a href={`/play/${encodeURIComponent(p.slug)}`}>the game</a> to mint it.
      </span>
    </span>
  );
}
