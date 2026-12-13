/**
 * Money units.
 * Everything is settled in CKB shannons (1 CKB = 100,000,000 shannons) and held as bigint.
 * Prices are shown in dollars at the deployment's display rate: on testnet a fixed, labelled demo rate of
 * 1 CKB = 1 US cent; on mainnet a real CKB price set for the deployment (see network.ts). One process serves one
 * network, so the rate is configured once at startup with `configureDisplayRate`.
 */

export type Shannons = bigint;

export const SHANNONS_PER_CKB = 100_000_000n;

/** Testnet demo display rate: 1 CKB is shown as 1 cent. Mocked; the real 2026-12-12 price is about 0.12 cents. */
export const DEMO_SHANNONS_PER_CENT = SHANNONS_PER_CKB;

export function ckb(amount: number | string): Shannons {
  const [whole = "0", frac = ""] = String(amount).split(".");
  if (!/^\d+$/.test(whole) || !/^\d*$/.test(frac) || frac.length > 8) throw new Error(`invalid CKB amount ${amount}`);
  return BigInt(whole) * SHANNONS_PER_CKB + BigInt(frac.padEnd(8, "0"));
}

let activeShannonsPerCent: bigint = DEMO_SHANNONS_PER_CENT;

/**
 * Sets the dollar display rate for this process (shannons per US cent). Called once at startup by the API, the
 * web app and the MCP server from their network profile; the default is testnet's demo rate.
 */
export function configureDisplayRate(shannonsPerCent: bigint): void {
  if (shannonsPerCent <= 0n) throw new Error("display rate must be positive");
  activeShannonsPerCent = shannonsPerCent;
}

/** Shannons per US cent at the current display rate. */
export function shannonsPerCent(): bigint {
  return activeShannonsPerCent;
}

/** True at testnet's demo rate (1 CKB shown as 1 cent), where the dollar figure already says the CKB amount. */
export function isDemoRate(): boolean {
  return activeShannonsPerCent === DEMO_SHANNONS_PER_CENT;
}

export function centsToShannons(cents: number): Shannons {
  if (!Number.isFinite(cents) || cents < 0) throw new Error(`invalid cents ${cents}`);
  // Exact for the demo rate (1e8 per cent); rounded to the shannon for market rates.
  return (BigInt(Math.round(cents * 1_000_000)) * activeShannonsPerCent) / 1_000_000n;
}

/** Cents as a float, for display only. */
export function shannonsToCents(s: Shannons): number {
  return Number(s) / Number(activeShannonsPerCent);
}

/** "3 CKB", "2.7 CKB", "0.00000001 CKB". */
export function formatCkb(s: Shannons): string {
  const negative = s < 0n;
  const abs = negative ? -s : s;
  const whole = abs / SHANNONS_PER_CKB;
  const frac = (abs % SHANNONS_PER_CKB).toString().padStart(8, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${frac ? "." + frac : ""} CKB`;
}

/** "$3.00" for whole-cent precision; amounts under a dollar can render as cents ("36c"). */
export function formatUsd(s: Shannons, opts: { centsBelowDollar?: boolean } = {}): string {
  const cents = shannonsToCents(s);
  if (opts.centsBelowDollar && cents < 100) {
    const rounded = Math.round(cents * 10) / 10;
    return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}c`;
  }
  return `$${(cents / 100).toFixed(2)}`;
}

/** JSON-safe bigint transport: decimal strings. */
export function toDecimal(s: Shannons): string {
  return s.toString(10);
}

export function fromDecimal(v: string): Shannons {
  if (!/^-?\d+$/.test(v)) throw new Error(`invalid decimal amount ${v}`);
  return BigInt(v);
}

/** fnn JSON-RPC encodes u64/u128 as 0x-prefixed hex. */
export function toHex(n: bigint | number): string {
  const v = BigInt(n);
  if (v < 0n) throw new Error("negative values cannot be hex encoded");
  return "0x" + v.toString(16);
}
