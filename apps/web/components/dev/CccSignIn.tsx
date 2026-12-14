"use client";

/**
 * Developer sign-in with a CKB wallet through CCC, on this deployment's network: secp256k1 wallets and JoyID (a passkey).
 * The API derives the developer's address from those two signature types, so EVM and BTC signers are hidden.
 * Loaded with next/dynamic (ssr: false): the connector is a web component. Connecting and signing are
 * two separate clicks, because wallet popups need a user gesture of their own.
 */
import { ccc } from "@ckb-ccc/connector-react";
import { useEffect, useState } from "react";

const client = NETWORK === "mainnet" ? new ccc.ClientPublicMainnet() : new ccc.ClientPublicTestnet();
const SIGN_IN_TYPES: readonly ccc.SignerSignType[] = [ccc.SignerSignType.CkbSecp256k1, ccc.SignerSignType.JoyId];
const signInWallets = async (info: ccc.SignerInfo) => SIGN_IN_TYPES.includes(info.signer.signType);
import { describeError } from "../../lib/api";
import { signInDeveloper } from "../../lib/dev/auth";
import { shortHash } from "../../lib/format";
import { Button, Icon } from "../ui";
import s from "./dev.module.css";
import { NETWORK } from "../../lib/env";

function Inner({ onSignedIn }: { onSignedIn?: () => void }) {
  const { open, disconnect, wallet } = ccc.useCcc();
  const signer = ccc.useSigner();
  const [found, setFound] = useState<{ signer: unknown; address: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const address = found && found.signer === signer ? found.address : null;

  useEffect(() => {
    if (!signer) return;
    let live = true;
    signer.getRecommendedAddress().then(
      (a) => live && setFound({ signer, address: a }),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [signer]);

  if (!signer)
    return (
      <Button variant="primary" size="lg" block onClick={() => open()} data-testid="ccc-connect">
        <Icon name="key" size={18} /> Sign in with a CKB wallet
      </Button>
    );

  return (
    <div className={s.signActions}>
      <div className={s.connected}>
        <span>Connected{wallet?.name ? ` with ${wallet.name}` : ""}</span>
        {address ? (
          <span className={s.address} title={address}>
            {shortHash(address, 14, 10)}
          </span>
        ) : null}
      </div>
      <Button
        variant="primary"
        size="lg"
        block
        busy={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await signInDeveloper(signer);
            onSignedIn?.();
          } catch (e) {
            setError(/cancel|reject|denied|closed/i.test(String(e)) ? "The signature was cancelled. Try again when you're ready." : describeError(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        Sign the sign-in message
      </Button>
      <Button variant="ghost" size="sm" onClick={() => disconnect()}>
        Use a different wallet
      </Button>
      {error && (
        <p className={s.error} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export default function CccSignIn({ onSignedIn }: { onSignedIn?: () => void }) {
  return (
    <ccc.Provider name="Ownd" hideMark defaultClient={client} signerFilter={signInWallets}>
      <Inner onSignedIn={onSignedIn} />
    </ccc.Provider>
  );
}
