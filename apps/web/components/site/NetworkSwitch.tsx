"use client";

import { usePathname } from "next/navigation";
import { IS_MAINNET, OTHER_NETWORK_URL, rateNote } from "../../lib/env";
import { NetworkLabel } from "../ui";
import s from "./site.module.css";

/**
 * Testnet | Mainnet. Each network is its own deployment (its own wallet, storage and passkeys), so the other side is a
 * plain link to the same page there. Without a configured other deployment it is just the network label.
 */
export function NetworkSwitch({ className, compact }: { className?: string; compact?: boolean | "tiny" }) {
  const path = usePathname() ?? "/";
  if (!OTHER_NETWORK_URL) return <NetworkLabel className={className} compact={compact} />;
  // Play and wallet pages hold this network's wallet; the other network starts from its library.
  const target = path.startsWith("/play/") || path.startsWith("/wallet") ? "/library" : path;
  const other = `${OTHER_NETWORK_URL}${target}`;
  const here = (
    <span className={`${s.netOption} ${s.netActive} ${IS_MAINNET ? s.netMain : ""}`} aria-current="true" title={IS_MAINNET ? `Real CKB, ${rateNote()}` : "Test CKB, shown as 1 cent each"}>
      {IS_MAINNET ? "Mainnet" : "Testnet"}
    </span>
  );
  const there = (
    <a className={s.netOption} href={other} title={IS_MAINNET ? "Free test CKB: try everything without real money" : "Real CKB on mainnet, with small capped amounts"} data-testid="network-switch">
      {IS_MAINNET ? "Testnet" : "Mainnet"}
    </a>
  );
  return (
    <nav className={`${s.netSwitch} ${className ?? ""}`} aria-label="Network">
      {IS_MAINNET ? (
        <>
          {there}
          {here}
        </>
      ) : (
        <>
          {here}
          {there}
        </>
      )}
    </nav>
  );
}
