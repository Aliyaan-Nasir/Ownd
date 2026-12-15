"use client";

import encodeQR from "qr";
import { useMemo } from "react";
import type { DepositView } from "../../lib/play/controller";
import { CHAIN, explorerAddressUrl, OTHER_NETWORK_URL } from "../../lib/env";
import { ckbShort, money } from "../../lib/format";
import { Button, CopyButton, Icon, Spinner } from "../ui";
import s from "./deposit.module.css";

/**
 * Adding the player's own CKB (mainnet rules). In order: the deployment must admit new wallets; the device must hold a
 * passkey; the keys are wrapped with it and the encrypted backup stored; only then is the address shown.
 */
export function DepositPanel({ d, onProtect }: { d: DepositView; onProtect: () => void }) {
  const qr = useMemo(() => (d.address ? `data:image/svg+xml;utf8,${encodeURIComponent(encodeQR(d.address, "svg", { border: 1 }))}` : null), [d.address]);

  if (!d.admitting) {
    return (
      <div className={s.panel} data-testid="deposit-paused">
        <p className={s.body}>{d.notice ?? "New wallets are paused right now. Nothing was taken."}</p>
        <p className={s.fine}>Don&apos;t send CKB yet. You can keep playing your free minutes; this card shows an address as soon as new wallets open again.</p>
      </div>
    );
  }

  if (d.passkey === "unsupported") {
    return (
      <div className={s.panel} data-testid="deposit-no-passkey">
        <p className={s.body}>
          This browser can&apos;t protect a wallet with a passkey, so it can&apos;t hold real CKB. Use a browser with passkeys (Safari or Chrome on a phone or computer with a screen lock).
        </p>
        {OTHER_NETWORK_URL && (
          <a className={s.link} href={OTHER_NETWORK_URL}>
            Try Ownd on testnet instead, with free test CKB
          </a>
        )}
      </div>
    );
  }

  if (!d.protectedAndBackedUp) {
    return (
      <div className={s.panel} data-testid="deposit-protect">
        <ol className={s.steps}>
          <li data-state="active">
            <strong>Protect your wallet with a passkey.</strong>{" "}
            Your keys are encrypted with it, and an encrypted copy is kept so you can restore the wallet if this browser&apos;s data is cleared. Ownd can&apos;t open it
            without your passkey.
          </li>
          <li data-state="todo">Then send CKB to your wallet.</li>
        </ol>
        <Button variant="primary" size="lg" busy={d.protecting} onClick={onProtect} data-testid="deposit-protect-button">
          <Icon name="key" size={18} /> Protect with a passkey
        </Button>
        {d.error && <p className={s.error}>{d.error}</p>}
      </div>
    );
  }

  const balance = d.balance ?? 0n;
  const short = d.need > balance ? d.need - balance : 0n;
  return (
    <div className={s.panel} data-testid="deposit-address">
      <p className={s.body}>
        Send at least <strong>{ckbShort(d.need, 0)}</strong> ({money(d.need)}) on {CHAIN.label} to your wallet. {ckbShort(d.suggested, 0)} also covers the licence deposit
        when you own a game.
      </p>
      <div className={s.addressRow}>
        {/* eslint-disable-next-line @next/next/no-img-element -- a generated data: URL; next/image has nothing to optimise */}
        {qr && <img className={s.qr} src={qr} width={132} height={132} alt="QR code of your wallet's address" />}
        <div className={s.addressCol}>
          <code className={s.address} data-testid="deposit-address-text">
            {d.address}
          </code>
          <div className={s.addressActions}>
            <CopyButton value={d.address ?? ""} label="Copy address" />
            <a className={s.link} href={explorerAddressUrl(d.address ?? "")} target="_blank" rel="noreferrer noopener">
              View on the explorer <Icon name="external" size={13} />
            </a>
          </div>
        </div>
      </div>
      <p className={s.status} role="status" data-testid="deposit-status">
        <Spinner /> {balance > 0n ? `Received ${ckbShort(balance)}. ${short > 0n ? `${ckbShort(short)} more to go.` : "Opening your payment channel..."}` : "Waiting for your CKB. It shows here about a minute after you send it."}
      </p>
      <p className={s.fine}>
        Send only CKB, on {CHAIN.label}. What your channel doesn&apos;t use stays in your wallet; send it back from your wallet page at any time.
      </p>
    </div>
  );
}
