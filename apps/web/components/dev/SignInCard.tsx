"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import { describeError } from "../../lib/api";
import { demoSigner, signInDeveloper } from "../../lib/dev/auth";
import { CHAIN, IS_MAINNET, IS_MOCK } from "../../lib/env";
import { DEMO_DEVELOPER } from "../../lib/mock/data";
import { Mark } from "../Logo";
import { Button, Skeleton, NetworkLabel, ui } from "../ui";
import s from "./dev.module.css";

const CccSignIn = dynamic(() => import("./CccSignIn"), {
  ssr: false,
  loading: () => <Skeleton height={52} radius={12} />,
});

export function SignInCard({ title = "Sign in to list a game", onSignedIn }: { title?: string; onSignedIn?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <section className={`${ui.panel} ${ui.lift} ${s.signCard}`} aria-labelledby="sign-in-title">
      <div className={s.signHead}>
        <span className={s.signMark} aria-hidden="true">
          <Mark size={22} />
        </span>
        <div>
          <h2 id="sign-in-title" className={s.signTitle}>
            {title}
          </h2>
          <p className={s.signLead}>
            Use JoyID (a passkey, nothing to install) or a CKB wallet. Your wallet only signs a sign-in message: no transaction, no fee.
          </p>
        </div>
      </div>
      <div className={s.signActions}>
        <CccSignIn onSignedIn={onSignedIn} />
        {!IS_MOCK && !IS_MAINNET && (
          <>
            <div className={s.divider}>no CKB wallet?</div>
            <Button
              variant="secondary"
              size="lg"
              block
              busy={busy}
              data-testid="browser-key-sign-in"
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  const { browserKeySigner } = await import("../../lib/dev/browser-key");
                  await signInDeveloper(browserKeySigner());
                  onSignedIn?.();
                } catch (e) {
                  setError(describeError(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              Use a key kept in this browser
            </Button>
            <p className={s.fine} data-testid="browser-key-note">
              {`One click signs you in on testnet: a ${CHAIN.label} developer key is created and kept in this browser. `}
              Clearing this site&apos;s data loses it and the games listed with it.
            </p>
          </>
        )}
        {IS_MOCK && (
          <>
            <div className={s.divider}>mock mode</div>
            <Button
              variant="secondary"
              size="lg"
              block
              busy={busy}
              data-testid="demo-sign-in"
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  await signInDeveloper(demoSigner(DEMO_DEVELOPER.address));
                  onSignedIn?.();
                } catch (e) {
                  setError(describeError(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              Continue with a demo wallet
            </Button>
          </>
        )}
        {error && (
          <p className={s.error} role="alert">
            {error}
          </p>
        )}
      </div>
      <p className={s.fine}>
        Ownd stores your wallet address and the games you list. Player payments go to the payout you choose; Ownd keeps 10% of each minute as the hub&apos;s fee.
      </p>
      <div>
        <NetworkLabel />
      </div>
    </section>
  );
}
