import { randomBytes } from "node:crypto";
import { ccc } from "@ckb-ccc/core";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bare, ckb, confirmLicenceResponse, decodeLicence, licenceDepositCkb, licenceMessage, meResponse, prepareLicenceResponse } from "@ownd/core";
import * as s from "../src/db/schema";
import { call, newPlayer, openSession, payMinutes, seedGame, setup, type T, type TestPlayer } from "./helpers";

let t: T;
beforeEach(async () => {
  t = await setup();
});
afterEach(async () => t.close());

const hash = () => "0x" + randomBytes(32).toString("hex");

async function owner(): Promise<{ p: TestPlayer; slug: string; lastHash: string }> {
  const g = await seedGame(t, { priceShannons: ckb(10), medianMinutes: 4, freeMinutes: 1, slug: "tiny-game" });
  const p = await newPlayer(t);
  const ses = await openSession(t, p, g.slug);
  const lastHash = await payMinutes(t, p, ses.sessionId, g.slug, 1, 3);
  return { p, slug: g.slug, lastHash: lastHash! };
}

const prepare = (p: TestPlayer, slug: string) => call(t, { method: "POST", url: `/api/licences/${slug}/prepare`, token: p.token });
const confirm = (p: TestPlayer, slug: string, body: { txHash: string; sporeId: string }) => call(t, { method: "POST", url: `/api/licences/${slug}/confirm`, token: p.token, payload: body });

describe("licences", () => {
  it("refuses to prepare a licence before the player owns the game", async () => {
    const g = await seedGame(t);
    const p = await newPlayer(t);
    await openSession(t, p, g.slug);
    const res = await prepare(p, g.slug);
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/don't own/);
    expect((await prepare(p, "no-such-game")).statusCode).toBe(404);
  });

  it("prepares a compact licence signed by the licence key, identical on every call", async () => {
    const { p, slug, lastHash } = await owner();
    const first = prepareLicenceResponse.parse((await prepare(p, slug)).json());
    const content = decodeLicence(first.content);
    expect(content).toMatchObject({ v: 1, g: slug, p: bare(p.lockHash), t: Math.floor(t.clock.now() / 1000) });
    expect(BigInt(content.n)).toBeLessThanOrEqual(ckb(10));
    expect(BigInt(content.n)).toBeGreaterThan(ckb(10) - 100n);
    expect(first.issuerPubkey).toBe(await t.licence.publicKey());
    const { s: sig, ...fields } = content;
    expect(ccc.verifyMessageCkbSecp256k1(licenceMessage(fields), "0x" + sig, first.issuerPubkey)).toBe(true);
    expect(first.depositCkb).toBe(licenceDepositCkb(first.content));
    expect(first.depositCkb).toBeLessThanOrEqual(470);
    t.clock.advance(60_000);
    const again = prepareLicenceResponse.parse((await prepare(p, slug)).json());
    expect(again.content).toBe(first.content);
    const [row] = await t.db.select().from(s.licences);
    expect(row).toMatchObject({ lastPaymentHash: lastHash, priceVersion: 1, status: "prepared" });
  });

  it("confirms a Spore under the player's lock with exactly the prepared content", async () => {
    const { p, slug } = await owner();
    expect((await confirm(p, slug, { txHash: hash(), sporeId: hash() })).statusCode).toBe(400);
    const { content } = prepareLicenceResponse.parse((await prepare(p, slug)).json());
    const mint = { txHash: hash(), sporeId: hash() };
    const pending = confirmLicenceResponse.parse((await confirm(p, slug, mint)).json());
    expect(pending).toEqual({ status: "pending", ...mint });
    await t.jobs.run("licenceConfirmer");
    expect((await t.db.select().from(s.licences))[0]!.status).toBe("pending");

    t.chain.spores.set(mint.sporeId, { lockHash: p.lockHash, contentUtf8: content });
    await t.jobs.run("licenceConfirmer");
    const me = meResponse.parse((await call(t, { method: "GET", url: "/api/me", token: p.token })).json());
    expect(me.progress[0]).toMatchObject({ sporeId: mint.sporeId, licenceTxHash: mint.txHash });
    expect((await confirm(p, slug, mint)).json().status).toBe("confirmed");
    expect((await confirm(p, slug, { txHash: hash(), sporeId: hash() })).statusCode).toBe(409);
  });

  it("marks a Spore with other content or under another lock invalid", async () => {
    const { p, slug } = await owner();
    const { content } = prepareLicenceResponse.parse((await prepare(p, slug)).json());
    const a = { txHash: hash(), sporeId: hash() };
    await confirm(p, slug, a);
    t.chain.spores.set(a.sporeId, { lockHash: p.lockHash, contentUtf8: content.replace(`"v":1`, `"v":1 `) });
    await t.jobs.run("licenceConfirmer");
    let [row] = await t.db.select().from(s.licences);
    expect(row).toMatchObject({ status: "invalid", failure: expect.stringMatching(/content/) });

    const b = { txHash: hash(), sporeId: hash() };
    await confirm(p, slug, b);
    t.chain.spores.set(b.sporeId, { lockHash: hash(), contentUtf8: content });
    await t.jobs.run("licenceConfirmer");
    [row] = await t.db.select().from(s.licences);
    expect(row).toMatchObject({ status: "invalid", failure: expect.stringMatching(/lock/) });
  });

  it("fails a mint that was rejected or never appeared, and allows another attempt", async () => {
    const { p, slug } = await owner();
    const { content } = prepareLicenceResponse.parse((await prepare(p, slug)).json());
    const a = { txHash: hash(), sporeId: hash() };
    await confirm(p, slug, a);
    t.chain.statuses.set(a.txHash, "rejected");
    await t.jobs.run("licenceConfirmer");
    expect((await t.db.select().from(s.licences))[0]!.status).toBe("failed");

    const b = { txHash: hash(), sporeId: hash() };
    await confirm(p, slug, b);
    t.clock.advance(31 * 60_000);
    await t.jobs.run("licenceConfirmer");
    expect((await t.db.select().from(s.licences))[0]!.status).toBe("failed");

    const c = { txHash: hash(), sporeId: hash() };
    t.chain.spores.set(c.sporeId, { lockHash: p.lockHash, contentUtf8: content });
    expect(confirmLicenceResponse.parse((await confirm(p, slug, c)).json()).status).toBe("confirmed");
    const [row] = await t.db.select().from(s.licences).where(eq(s.licences.sporeId, c.sporeId));
    expect(row!.confirmedAt).not.toBeNull();
  });
});
