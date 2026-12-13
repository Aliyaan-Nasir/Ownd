/**
 * Signed play evidence.
 * Each paid minute carries a small JSON statement of the play that justified it, signed by the
 * player's CKB key. Its SHA-256 goes into the invoice description on the developer node, and the
 * evidence plus signature travel inside the payment as custom record 0x1.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { z } from "zod";

export const EVIDENCE_VERSION = 1;
/** fnn caps custom records at 2,048 bytes including encoding overhead: one record holds at most 2,012 value bytes. */
export const MAX_CUSTOM_RECORDS_BYTES = 2000;
export const EVIDENCE_RECORD_KEY = "0x1";

export const evidenceSchema = z.object({
  v: z.literal(EVIDENCE_VERSION),
  session: z.string().min(1).max(64),
  game: z.string().min(1).max(64),
  minute: z.number().int().min(0).max(100_000),
  active_s: z.number().int().min(0).max(10_000_000),
  last_input_at: z.number().int().min(0),
  level: z.number().int().min(0).max(100_000).nullable(),
  prev_payment_hash: z
    .string()
    .regex(/^0x[0-9a-f]{64}$/)
    .nullable(),
});
export type Evidence = z.infer<typeof evidenceSchema>;

/** Canonical serialization: fixed key order, no whitespace. Signed and hashed byte for byte. */
export function canonicalEvidence(e: Evidence): string {
  const parsed = evidenceSchema.parse(e);
  return JSON.stringify({
    v: parsed.v,
    session: parsed.session,
    game: parsed.game,
    minute: parsed.minute,
    active_s: parsed.active_s,
    last_input_at: parsed.last_input_at,
    level: parsed.level,
    prev_payment_hash: parsed.prev_payment_hash,
  });
}

export function sha256Hex(text: string): string {
  return bytesToHex(sha256(utf8ToBytes(text)));
}

export function evidenceHash(canonical: string): string {
  return sha256Hex(canonical);
}

/** Invoice description on the developer node: "ownd:<game>:<session>:<minute>:<evidence sha256>". */
export function invoiceDescription(game: string, session: string, minute: number, hash: string): string {
  return `ownd:${game}:${session}:${minute}:${hash}`;
}

/** Hex-encodes {e, s} for custom record 0x1, enforcing fnn's size cap. */
export function encodeEvidenceRecord(canonical: string, signature: string): string {
  const payload = `{"e":${canonical},"s":${JSON.stringify(signature)}}`;
  const bytes = utf8ToBytes(payload);
  if (bytes.length > MAX_CUSTOM_RECORDS_BYTES) throw new RangeError(`evidence record is ${bytes.length} bytes, over ${MAX_CUSTOM_RECORDS_BYTES}`);
  return "0x" + bytesToHex(bytes);
}

export function decodeEvidenceRecord(hex: string): { evidence: Evidence; canonical: string; signature: string } {
  if (!/^0x([0-9a-f]{2})*$/i.test(hex)) throw new Error("custom record is not hex");
  const bytes = new Uint8Array((hex.length - 2) / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(2 + i * 2, 4 + i * 2), 16);
  const parsed = JSON.parse(new TextDecoder().decode(bytes)) as { e: unknown; s: unknown };
  const evidence = evidenceSchema.parse(parsed.e);
  if (typeof parsed.s !== "string") throw new Error("missing signature");
  return { evidence, canonical: canonicalEvidence(evidence), signature: parsed.s };
}
