import { explorerTxUrl, IS_MAINNET, NETWORK_RULES } from "../../lib/env";
import { Icon } from "../ui";
import s from "./library.module.css";

/** A licence a player's own key minted in a recorded testnet journey; it passes every check of ops/src/verify-chain.ts. */
export const EXAMPLE_LICENCE_TX = "0xb6d8b2c580d6f30c266f1f8bdc35c48f5bf608295b674effd663cd98547e885d";

/** The live pilot dashboard with real testnet minutes and payments. */
export const LIVE_DASHBOARD = "/dev/pilot/cube-composer";

/**
 * Testnet only: what someone with nothing set up can try at once. Play needs no faucet (the sponsor funds the wallet),
 * and real figures and a real licence are one click away.
 */
export function TryTestnet() {
  if (IS_MAINNET || !NETWORK_RULES.sponsor) return null;
  return (
    <section className={s.try} aria-labelledby="try-title" data-testid="try-testnet">
      <span className={s.tryIcon} aria-hidden="true">
        <Icon name="flask" size={18} />
      </span>
      <div className={s.tryText}>
        <h2 id="try-title" className={s.tryTitle}>
          Try it on testnet
        </h2>
        <p className={s.tryBody}>Play needs no faucet: the testnet sponsor funds the wallet this browser makes when you press Play.</p>
      </div>
      <div className={s.tryLinks}>
        {/* Developer pages load as their own document (they never share the player pages' isolation). */}
        <a href={LIVE_DASHBOARD} className={s.tryLink}>
          <Icon name="chart" size={15} /> Live pilot dashboard
        </a>
        <a href={explorerTxUrl(EXAMPLE_LICENCE_TX)} className={s.tryLink} target="_blank" rel="noreferrer noopener">
          <Icon name="seal" size={15} /> A real licence on the explorer <Icon name="external" size={13} />
        </a>
      </div>
    </section>
  );
}
