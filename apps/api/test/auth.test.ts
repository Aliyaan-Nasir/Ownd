import { randomBytes } from "node:crypto";
import { ccc } from "@ckb-ccc/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { authMessage, ckb, devAuthResponse, meResponse, nonceResponse, passkeyBackupResponse, registerPlayerResponse } from "@ownd/core";
import { CccIdentity } from "../src/gateways/chain";
import { call, client, newPlayer, openSession, payMinutes, randomKey, seedGame, setup, type T } from "./helpers";
import { joyIdKey } from "./support/joyid";

let t: T;
beforeEach(async () => {
  t = await setup();
});
afterEach(async () => t.close());

async function nonce(path = "/api/auth/nonce") {
  return nonceResponse.parse((await call(t, { method: "POST", url: path })).json()).nonce;
}

async function register(signer: ccc.SignerCkbPrivateKey, n: string, overrides: Record<string, unknown> = {}) {
  const signature = await signer.signMessage(authMessage(n, "player"));
  return call(t, {
    method: "POST",
    url: "/api/players",
    payload: { nonce: n, ckbAddress: await signer.getRecommendedAddress(), nodePubkey: "02" + randomBytes(32).toString("hex"), signature, adultConfirmed: true, ...overrides },
  });
}

describe("player sign-in", () => {
  it("issues a 5 minute nonce", async () => {
    const res = nonceResponse.parse((await call(t, { method: "POST", url: "/api/auth/nonce" })).json());
    expect(res.expiresAt).toBe(t.clock.now() + 5 * 60_000);
    expect(res.nonce.length).toBeGreaterThanOrEqual(16);
  });

  it("registers a player whose key owns the address and returns a working token", async () => {
    const signer = new ccc.SignerCkbPrivateKey(client, randomKey());
    const res = await register(signer, await nonce());
    expect(res.statusCode).toBe(200);
    const body = registerPlayerResponse.parse(res.json());
    expect(body.ckbLockHash).toBe((await signer.getRecommendedAddressObj()).script.hash());
    const me = meResponse.parse((await call(t, { method: "GET", url: "/api/me", token: body.token })).json());
    expect(me).toMatchObject({ playerId: body.playerId, ckbAddress: await signer.getRecommendedAddress(), progress: [], sponsor: { status: "none" }, passkey: null });
    expect(me.budget.dailyLimit).toBe(ckb(100).toString());
  });

  it("rejects a signature over another message", async () => {
    const signer = new ccc.SignerCkbPrivateKey(client, randomKey());
    const n = await nonce();
    const res = await register(signer, n, { signature: await signer.signMessage(authMessage(n, "developer")) });
    expect(res.statusCode).toBe(401);
    expect(res.json().code).toBe("unauthorized");
  });

  it("rejects a key that does not own the claimed address", async () => {
    const owner = new ccc.SignerCkbPrivateKey(client, randomKey());
    const attacker = new ccc.SignerCkbPrivateKey(client, randomKey());
    const n = await nonce();
    const res = await register(attacker, n, { ckbAddress: await owner.getRecommendedAddress() });
    expect(res.statusCode).toBe(401);
    expect(res.json().message).toMatch(/does not own/);
  });

  it("refuses a replayed nonce", async () => {
    const signer = new ccc.SignerCkbPrivateKey(client, randomKey());
    const n = await nonce();
    const signature = await signer.signMessage(authMessage(n, "player"));
    const payload = { nonce: n, ckbAddress: await signer.getRecommendedAddress(), nodePubkey: "02" + "11".repeat(32), signature, adultConfirmed: true };
    expect((await call(t, { method: "POST", url: "/api/players", payload })).statusCode).toBe(200);
    const replay = await call(t, { method: "POST", url: "/api/players", payload });
    expect(replay.statusCode).toBe(401);
    expect(replay.json().message).toMatch(/already used/);
  });

  it("refuses an expired nonce and a developer nonce", async () => {
    const signer = new ccc.SignerCkbPrivateKey(client, randomKey());
    const n = await nonce();
    t.clock.advance(5 * 60_000 + 1);
    expect((await register(signer, n)).statusCode).toBe(401);
    const devNonce = await nonce("/api/dev/auth/nonce");
    expect((await register(signer, devNonce)).statusCode).toBe(401);
  });

  it("refuses mainnet addresses, other signature types and missing adult confirmation", async () => {
    const key = randomKey();
    const mainnet = new ccc.SignerCkbPrivateKey(new ccc.ClientPublicMainnet({ url: "http://127.0.0.1:9/" }), key);
    const signer = new ccc.SignerCkbPrivateKey(client, key);
    const wrong = await register(signer, await nonce(), { ckbAddress: await mainnet.getRecommendedAddress() });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().code).toBe("wrong_network");

    const n = await nonce();
    const sig = await signer.signMessage(authMessage(n, "player"));
    const evm = await register(signer, n, { signature: { ...sig, signType: "EvmPersonal" } });
    expect(evm.statusCode).toBe(401);

    const minor = await register(signer, await nonce(), { adultConfirmed: false });
    expect(minor.statusCode).toBe(400);
    expect(minor.json().code).toBe("invalid_request");
  });

  it("signs the same player in again with a new token", async () => {
    const signer = new ccc.SignerCkbPrivateKey(client, randomKey());
    const a = registerPlayerResponse.parse((await register(signer, await nonce())).json());
    const b = registerPlayerResponse.parse((await register(signer, await nonce())).json());
    expect(b.playerId).toBe(a.playerId);
    expect(b.token).not.toBe(a.token);
    expect((await call(t, { method: "GET", url: "/api/me", token: a.token })).statusCode).toBe(200);
  });

  it("rejects missing, forged and expired tokens", async () => {
    expect((await call(t, { method: "GET", url: "/api/me" })).statusCode).toBe(401);
    expect((await call(t, { method: "GET", url: "/api/me", token: "op_" + "x".repeat(43) })).statusCode).toBe(401);
    const p = await newPlayer(t);
    t.clock.advance(91 * 24 * 3600_000);
    expect((await call(t, { method: "GET", url: "/api/me", token: p.token })).statusCode).toBe(401);
  });
});

describe("player profile", () => {
  it("sets the daily budget within limits", async () => {
    const p = await newPlayer(t);
    const ok = await call(t, { method: "PUT", url: "/api/me/budget", token: p.token, payload: { dailyLimit: ckb(300).toString() } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().budget.dailyLimit).toBe(ckb(300).toString());
    for (const bad of ["0", ckb(10_001).toString(), "-5", "1.5"]) {
      const res = await call(t, { method: "PUT", url: "/api/me/budget", token: p.token, payload: { dailyLimit: bad } });
      expect(res.statusCode).toBe(400);
    }
  });

  it("stores the passkey record and returns it", async () => {
    const p = await newPlayer(t);
    const res = await call(t, { method: "POST", url: "/api/me/passkey", token: p.token, payload: { credentialId: "cred-12345678", prfSalt: "salt-1234567", encryptedBackup: null } });
    expect(res.json()).toEqual({ ok: true });
    const me = meResponse.parse((await call(t, { method: "GET", url: "/api/me", token: p.token })).json());
    expect(me.passkey).toEqual({ credentialId: "cred-12345678", prfSalt: "salt-1234567" });
    const bad = await call(t, { method: "POST", url: "/api/me/passkey", token: p.token, payload: { credentialId: "x", prfSalt: "y" } });
    expect(bad.statusCode).toBe(400);
  });
});

describe("wallet restore", () => {
  it("serves the passkey salt and encrypted backup by credential id, without auth", async () => {
    const p = await newPlayer(t);
    const backup = JSON.stringify({ v: 1, iv: "aXY", ct: "Y2lwaGVydGV4dA" });
    await call(t, { method: "POST", url: "/api/me/passkey", token: p.token, payload: { credentialId: "cred_ABC-123456", prfSalt: "salt-1234567", encryptedBackup: backup } });
    const res = await call(t, { method: "GET", url: "/api/passkeys/cred_ABC-123456" });
    expect(res.statusCode).toBe(200);
    expect(passkeyBackupResponse.parse(res.json())).toEqual({ credentialId: "cred_ABC-123456", prfSalt: "salt-1234567", encryptedBackup: backup });
    expect((await call(t, { method: "GET", url: "/api/passkeys/unknown-credential" })).statusCode).toBe(404);
    expect((await call(t, { method: "GET", url: "/api/passkeys/not%20base64url!" })).statusCode).toBe(400);
    expect((await call(t, { method: "GET", url: `/api/passkeys/${"a".repeat(513)}` })).statusCode).toBe(400);
  });

  it("limits backup lookups per IP", async () => {
    await t.close();
    t = await setup({ env: { RATE_LIMIT: "true" } });
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await call(t, { method: "GET", url: `/api/passkeys/guess-${i}-abcdefgh`, remoteAddress: "203.0.113.20" })).statusCode);
    expect(codes.slice(0, 10).every((c) => c === 404)).toBe(true);
    expect(codes.slice(10)).toEqual([429, 429]);
  });

  it("re-registers a restored wallet as the same player with progress intact", async () => {
    const g = await seedGame(t);
    const p = await newPlayer(t);
    const ses = await openSession(t, p, g.slug);
    await payMinutes(t, p, ses.sessionId, g.slug, 10, 12);
    // A cleared browser restores the same CKB key (from the passkey backup) with a fresh node key.
    const n = await nonce();
    const res = await call(t, {
      method: "POST",
      url: "/api/players",
      payload: { nonce: n, ckbAddress: p.address, nodePubkey: "02" + "77".repeat(32), signature: await p.signer.signMessage(authMessage(n, "player")), adultConfirmed: true },
    });
    const body = registerPlayerResponse.parse(res.json());
    expect(body.playerId).toBe(p.playerId);
    expect(body.ckbLockHash).toBe(p.lockHash);
    const me = meResponse.parse((await call(t, { method: "GET", url: "/api/me", token: body.token })).json());
    expect(me.nodePubkey).toBe("02" + "77".repeat(32));
    expect(me.progress).toHaveLength(1);
    expect(me.progress[0]).toMatchObject({ slug: g.slug, paidMinutes: 2 });
  });
});

describe("developer sign-in", () => {
  it("signs a developer in and keeps player and developer tokens apart", async () => {
    const signer = new ccc.SignerCkbPrivateKey(client, randomKey());
    const n = await nonce("/api/dev/auth/nonce");
    const res = await call(t, {
      method: "POST",
      url: "/api/dev/auth",
      payload: { nonce: n, address: await signer.getRecommendedAddress(), signature: await signer.signMessage(authMessage(n, "developer")) },
    });
    expect(res.statusCode).toBe(200);
    const dev = devAuthResponse.parse(res.json());
    expect((await call(t, { method: "GET", url: "/api/dev/games", token: dev.token })).json()).toEqual({ games: [] });
    expect((await call(t, { method: "GET", url: "/api/me", token: dev.token })).statusCode).toBe(401);
    const p = await newPlayer(t);
    expect((await call(t, { method: "GET", url: "/api/dev/games", token: p.token })).statusCode).toBe(401);
  });

  it("rejects a player nonce and a bad developer signature", async () => {
    const signer = new ccc.SignerCkbPrivateKey(client, randomKey());
    const n = await nonce();
    const res = await call(t, {
      method: "POST",
      url: "/api/dev/auth",
      payload: { nonce: n, address: await signer.getRecommendedAddress(), signature: await signer.signMessage(authMessage(n, "developer")) },
    });
    expect(res.statusCode).toBe(401);
    const n2 = await nonce("/api/dev/auth/nonce");
    const bad = await call(t, {
      method: "POST",
      url: "/api/dev/auth",
      payload: { nonce: n2, address: await signer.getRecommendedAddress(), signature: await signer.signMessage("something else") },
    });
    expect(bad.statusCode).toBe(401);
  });
});

describe("JoyID developer sign-in", () => {
  /** A real JoyID main key and the lock it controls, from a main-key spend on CKB testnet (tx 0xe9db60e0...a8f8). */
  const REAL = {
    publicKey: "99044e11f0b21600ad1711ce735180c23d215cbb4ce6b209af3fb4d41d7cef0c853b97e48400ea40e35a01954fb4c872f5d13eaa623e5519bdb4ebdeb72ce8f4",
    address: "ckt1qrfrwcdnvssswdwpn3s9v8fp87emat306ctjwsm3nmlkjg8qyza2cqgqq8lahglzylxsaegl9a6me2kat33j25us05rpucss",
  };
  const joyAddress = async (publicKey: string) =>
    (await new CccIdentity(client).signerLock({ signType: "JoyId", signature: "{}", identity: JSON.stringify({ keyType: "main_key", publicKey }) })).address;
  const devAuth = (payload: Record<string, unknown>) => call(t, { method: "POST", url: "/api/dev/auth", payload });

  it("derives the same lock as a real JoyID account on testnet", async () => {
    expect(await joyAddress(REAL.publicKey)).toBe(REAL.address);
  });

  it("signs a developer in with a JoyID passkey", async () => {
    const key = joyIdKey();
    const n = await nonce("/api/dev/auth/nonce");
    const res = await devAuth({ nonce: n, address: await joyAddress(key.publicKey), signature: { signType: "JoyId", identity: key.identity(), signature: key.signMessage(authMessage(n, "developer")) } });
    expect(res.statusCode).toBe(200);
    const dev = devAuthResponse.parse(res.json());
    expect((await call(t, { method: "GET", url: "/api/dev/games", token: dev.token })).json()).toEqual({ games: [] });
  });

  it("refuses a JoyID signature over another message, for another account, from a sub key, or for a player wallet", async () => {
    const key = joyIdKey();
    const other = joyIdKey();
    const sig = (n: string, keyType = "main_key", msg = authMessage(n, "developer")) => ({ signType: "JoyId", identity: key.identity(keyType), signature: key.signMessage(msg) });
    let n = await nonce("/api/dev/auth/nonce");
    expect((await devAuth({ nonce: n, address: await joyAddress(key.publicKey), signature: sig(n, "main_key", "something else") })).statusCode).toBe(401);
    n = await nonce("/api/dev/auth/nonce");
    const wrongOwner = await devAuth({ nonce: n, address: await joyAddress(other.publicKey), signature: sig(n) });
    expect(wrongOwner.statusCode).toBe(401);
    expect(wrongOwner.json().message).toMatch(/does not own/);
    n = await nonce("/api/dev/auth/nonce");
    const sub = await devAuth({ nonce: n, address: await joyAddress(key.publicKey), signature: sig(n, "sub_key") });
    expect(sub.statusCode).toBe(401);
    expect(sub.json().message).toMatch(/device that created this JoyID account/);
    n = await nonce();
    const player = await call(t, {
      method: "POST",
      url: "/api/players",
      payload: { nonce: n, ckbAddress: await joyAddress(key.publicKey), nodePubkey: "03" + randomBytes(32).toString("hex"), signature: sig(n, "main_key", authMessage(n, "player")), adultConfirmed: true },
    });
    expect(player.statusCode).toBe(401);
  });
});
