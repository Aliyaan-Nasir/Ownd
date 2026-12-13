/**
 * Player key storage in IndexedDB.
 * On Play the page creates two random 32-byte secrets, the Fiber node key and the CKB key, stored in
 * plaintext so the free minutes start at once. At minute 10 a passkey wraps them (AES-GCM under a
 * key derived from the WebAuthn PRF output) and the plaintext copy is deleted. The node keeps running,
 * because fiber-js received the keys at start.
 */

const DB_NAME = "ownd-keystore";
const STORE = "profiles";

export interface WrappedKeys {
  credentialId: string; // base64url
  prfSalt: string; // base64url, 32 bytes
  iv: string; // base64url, 12 bytes
  ciphertext: string; // base64url of AES-GCM(fiberKey || ckbKey)
}

export interface KeyRecord {
  profileId: string;
  createdAt: number;
  /** Present until a passkey wraps the keys. */
  plain: { fiberKey: Uint8Array; ckbKey: Uint8Array } | null;
  wrapped: WrappedKeys | null;
}

export interface PlainKeys {
  fiberKey: Uint8Array;
  ckbKey: Uint8Array;
}

function open(idb: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = idb.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "profileId" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(idb: IDBFactory, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await open(idb);
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const req = fn(t.objectStore(STORE));
      let value: T | undefined;
      if (req) req.onsuccess = () => (value = req.result);
      t.oncomplete = () => resolve(value);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error ?? new Error("keystore transaction aborted"));
    });
  } finally {
    db.close();
  }
}

export class Keystore {
  constructor(private readonly idb: IDBFactory = indexedDB) {}

  async get(profileId: string): Promise<KeyRecord | null> {
    return ((await tx<KeyRecord>(this.idb, "readonly", (s) => s.get(profileId))) as KeyRecord | undefined) ?? null;
  }

  async put(record: KeyRecord): Promise<void> {
    await tx(this.idb, "readwrite", (s) => s.put(record));
  }

  async delete(profileId: string): Promise<void> {
    await tx(this.idb, "readwrite", (s) => s.delete(profileId));
  }

  /** Loads the profile's keys, creating fresh random ones on first use. */
  async loadOrCreate(profileId: string, random: () => Uint8Array): Promise<KeyRecord> {
    const existing = await this.get(profileId);
    if (existing) return existing;
    const record: KeyRecord = { profileId, createdAt: Date.now(), plain: { fiberKey: random(), ckbKey: random() }, wrapped: null };
    await this.put(record);
    return record;
  }
}

// ---------- base64url ----------

export function b64u(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function unb64u(text: string): Uint8Array {
  const s = atob(text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

// ---------- wrapping ----------

const HKDF_INFO = new TextEncoder().encode("ownd-wallet-v1");

/** AES-256-GCM key from the passkey's PRF output (HKDF-SHA256, salt = the PRF salt). */
export async function deriveWrappingKey(prfOutput: ArrayBuffer | Uint8Array, prfSalt: Uint8Array, subtle: SubtleCrypto = crypto.subtle): Promise<CryptoKey> {
  const ikm = await subtle.importKey("raw", prfOutput as BufferSource, "HKDF", false, ["deriveKey"]);
  return subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: prfSalt as BufferSource, info: HKDF_INFO }, ikm, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function wrapKeys(keys: PlainKeys, wrappingKey: CryptoKey, meta: { credentialId: string; prfSalt: Uint8Array }, subtle: SubtleCrypto = crypto.subtle): Promise<WrappedKeys> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new Uint8Array(64);
  plain.set(keys.fiberKey, 0);
  plain.set(keys.ckbKey, 32);
  const ct = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv }, wrappingKey, plain));
  plain.fill(0);
  return { credentialId: meta.credentialId, prfSalt: b64u(meta.prfSalt), iv: b64u(iv), ciphertext: b64u(ct) };
}

export async function unwrapKeys(wrapped: WrappedKeys, wrappingKey: CryptoKey, subtle: SubtleCrypto = crypto.subtle): Promise<PlainKeys> {
  const plain = new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: unb64u(wrapped.iv) as BufferSource }, wrappingKey, unb64u(wrapped.ciphertext) as BufferSource));
  if (plain.length !== 64) throw new Error("wrapped key blob has the wrong length");
  return { fiberKey: plain.slice(0, 32), ckbKey: plain.slice(32) };
}
