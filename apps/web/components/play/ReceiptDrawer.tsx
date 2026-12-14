"use client";

import { formatCkb, type ReceiptRow } from "@ownd/core";
import { useEffect, useRef } from "react";
import { ckbShort, clockTime, money, priceShort } from "../../lib/format";
import type { PlayController, PlayView } from "../../lib/play/controller";
import { Ring } from "../Ring";
import { Button, Hash, Icon, IconButton, Pill, Spinner } from "../ui";
import s from "./play.module.css";
import { IS_MAINNET, rateNote } from "../../lib/env";

function statusPill(r: ReceiptRow) {
  if (r.kind === "credit") return <Pill tone="ok">Free minute</Pill>;
  switch (r.status) {
    case "paid":
      return <Pill tone="accent">Paid</Pill>;
    case "failed":
    case "cancelled":
      return <Pill tone="warn">Not charged</Pill>;
    default:
      return <Pill>Confirming</Pill>;
  }
}

export function ReceiptDrawer({ c, view, open, onClose }: { c: PlayController; view: PlayView; open: boolean; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    void c.refreshReceipts();
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, c, onClose]);

  const paid = view.receipts.filter((r) => r.kind === "paid" && r.status === "paid");
  const total = paid.reduce((a, r) => a + BigInt(r.total), 0n);
  const fee = paid.reduce((a, r) => a + BigInt(r.fee), 0n);
  const rows = [...view.receipts].reverse();
  const own = view.ownership;
  const live = view.payment && (view.payment.phase === "paying" || view.payment.phase === "confirming" || view.payment.phase === "requesting") ? view.payment : null;
  const price = view.plan ? priceShort(view.plan.priceShannons) : "";
  const route = view.receipts.at(-1)?.route ?? "Your wallet > Ownd hub > developer node";

  return (
    <aside id="receipt-drawer" className={`${s.drawer} ${open ? s.drawerOpen : ""}`} aria-label="Receipts" aria-hidden={!open} data-testid="receipt-drawer">
      <div className={s.drawerHead}>
        <h2 className={s.drawerTitle}>Receipts</h2>
        <IconButton ref={closeRef} label="Close receipts" onClick={onClose}>
          <Icon name="close" size={18} />
        </IconButton>
      </div>
      <div className={s.summary}>
        <Ring size={56} free={own?.freeFraction ?? 0} paid={own?.paidFraction ?? 0} owned={view.owned} ariaLabel={view.owned ? "Owned" : `${own?.percent ?? 0}% owned`} />
        <div className={s.summaryRows}>
          <span>
            <strong data-testid="drawer-paid-count">{paid.length}</strong> paid {paid.length === 1 ? "minute" : "minutes"}, <strong>{money(total)}</strong> ({ckbShort(total)})
          </span>
          <span title={formatCkb(fee)}>Ownd fee {ckbShort(fee)} - included, not extra</span>
          <span className={s.cap}>Never more than {price}</span>
        </div>
      </div>
      {rows.length === 0 && !live ? (
        <div className={s.empty}>
          <Icon name="receipt" size={22} />
          <span>No paid minutes yet.</span>
          <span>{view.game ? `Your first ${view.game.freeMinutes} minutes are free.` : ""}</span>
        </div>
      ) : (
        <div className={s.ledger}>
          <div className={s.ledgerHead} aria-hidden="true">
            <span>Minute</span>
            <span>Payment</span>
            <span>Amount</span>
          </div>
          <ul className={s.rows} aria-label="Minutes">
            {live && !rows.some((r) => r.minute === live.minute && r.status === "paid") && (
              <li className={`${s.row} ${s.rowLive}`}>
                <span className={s.rowMinute}>
                  <span className="visually-hidden">Minute </span>
                  {live.minute + 1}
                </span>
                <span className={s.rowMain}>
                  <span className={s.waiting}>
                    <Spinner /> {live.phase === "confirming" ? "Confirming" : "Paying"}
                  </span>
                </span>
              </li>
            )}
            {rows.map((r) => (
              <li key={r.minute} className={s.row} data-testid="receipt-row">
                <span className={s.rowMinute}>
                  <span className="visually-hidden">Minute </span>
                  {r.minute + 1}
                </span>
                <span className={s.rowMain}>
                  {r.paymentHash ? <Hash value={r.paymentHash} /> : <span className={s.rowNoHash}>{r.kind === "credit" ? "No payment" : "-"}</span>}
                  <span className={s.rowMeta}>
                    {statusPill(r)}
                    {r.kind === "paid" && <span title={formatCkb(BigInt(r.fee))}>fee {ckbShort(BigInt(r.fee))}</span>}
                    <span>{clockTime(r.createdAt)}</span>
                  </span>
                  {r.kind === "paid" && r.status === "paid" &&
                    (r.arrivedAt ? (
                      <span className={s.arrived} data-testid="arrived">
                        <Icon name="check" size={14} /> Arrived at developer node {clockTime(r.arrivedAt)}
                      </span>
                    ) : (
                      <span className={s.waiting}>Waiting for the developer node to confirm</span>
                    ))}
                </span>
                <span className={s.rowAmount}>
                  {r.kind === "credit" ? "Free" : ckbShort(BigInt(r.total))}
                  {r.kind !== "credit" && <small>{money(BigInt(r.total))}</small>}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className={s.drawerFoot}>
        <span>Route: {route}</span>
        <span>The developer receives 90% on their own node; Ownd keeps 10% as the hub&apos;s routing fee. {IS_MAINNET ? "Mainnet" : "Testnet"} - {rateNote()}.</span>
        <div className={s.drawerFootRow}>
          <span />
          <Button variant="ghost" size="sm" onClick={() => void c.reportProblem("Reported from the receipt drawer")} disabled={view.stage !== "playing"}>
            <Icon name="flag" size={14} /> Report a problem
          </Button>
        </div>
      </div>
    </aside>
  );
}
