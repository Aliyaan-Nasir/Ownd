/**
 * On-chain licence content, measured in spike 2.
 * A Spore cell costs 166 bytes of overhead (capacity, lock, Spore type script, SporeData header with
 * "application/json") plus its content, at 1 CKB per byte. The full 545-byte licence needed 711 CKB,
 * so the on-chain content is this compact, self-verifying form (268 bytes and a 434 CKB deposit for the live games):
 * anyone can rebuild the signed message from the fields and check Ownd's published licence key.
 */
import { z } from "zod";
import { SLUG_RE } from "./protocol";

export const LICENCE_CONTENT_TYPE = "application/json";
/** Fixed Spore cell overhead in bytes (and CKB) for LICENCE_CONTENT_TYPE without a cluster. */
export const SPORE_OVERHEAD_BYTES = 166;

export const licenceContentSchema = z
  .object({
    v: z.literal(1),
    /** Game slug. */
    g: z.string().regex(SLUG_RE),
    /** Player lock hash, 32 bytes hex without 0x. */
    p: z.string().regex(/^[0-9a-f]{64}$/),
    /** Total paid, shannons, decimal. */
    n: z.string().regex(/^\d+$/),
    /** Issued at, Unix seconds. */
    t: z.number().int().positive(),
    /** Ownd licence key signature (CCC CkbSecp256k1 signMessage) over licenceMessage, 65 bytes hex without 0x. */
    s: z.string().regex(/^[0-9a-f]{130}$/),
  })
  .strict();
export type LicenceContent = z.infer<typeof licenceContentSchema>;
export type LicenceFields = Omit<LicenceContent, "s">;

/** The exact message the licence key signs. */
export function licenceMessage(f: LicenceFields): string {
  return `ownd-licence:v1:${f.g}:${f.p}:${f.n}:${f.t}`;
}

/** Canonical JSON with fixed key order; this string is the Spore content. */
export function encodeLicence(c: LicenceContent): string {
  const v = licenceContentSchema.parse(c);
  return JSON.stringify({ v: v.v, g: v.g, p: v.p, n: v.n, t: v.t, s: v.s });
}

export function decodeLicence(content: string): LicenceContent {
  return licenceContentSchema.parse(JSON.parse(content));
}

/** CKB deposit the licence cell locks, in whole CKB. */
export function licenceDepositCkb(content: string): number {
  return SPORE_OVERHEAD_BYTES + new TextEncoder().encode(content).length;
}

/** Strips 0x and lowercases a hash or signature for the compact fields. */
export function bare(hex: string): string {
  return hex.replace(/^0x/i, "").toLowerCase();
}
