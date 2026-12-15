import { describe, expect, it } from "vitest";
import { formatVerification, OWND_LICENCE_PUBKEY, SAMPLE_LICENCE_TX, verifyLicence, VerifyTimeoutError } from "../src/index";
import { replayClient, rpcKey, sampleLicenceRecording, type RpcRecording } from "../src/testing";

const TX_KEY = rpcKey("get_transaction", [SAMPLE_LICENCE_TX]);

/** A copy of the recording with the licence transaction changed by `edit`. */
function withTx(edit: (tx: { outputs: Array<{ type: unknown }>; outputs_data: string[] }) => void): RpcRecording {
  const rec = structuredClone(sampleLicenceRecording());
  edit((rec[TX_KEY] as { transaction: never }).transaction);
  return rec;
}

const hexOf = (s: string) => Buffer.from(s, "utf8").toString("hex");

describe("verifyLicence (replayed testnet data)", () => {
  it("passes every check for the real licence and decodes it", async () => {
    const { client, transport } = replayClient();
    const v = await verifyLicence(client, SAMPLE_LICENCE_TX);
    expect(v.ok).toBe(true);
    expect(v.checks.map((c) => c.name)).toEqual([
      "transaction committed on CKB testnet",
      "an output carries an official Spore type script",
      "Spore script matches CCC's published deployment",
      "the deployed Spore code is the code the hash names",
      "deployment cell deps match CCC's list",
      "Spore content type",
      "content is an Ownd licence (v1)",
      "licence names the cell's owner",
      "licence cell is held by the player's own key",
      "signature recovers to Ownd's published licence key",
      "deposit covers the cell",
    ]);
    expect(v.checks.every((c) => c.ok)).toBe(true);
    expect(v.licence).toMatchObject({
      game: "cube-composer",
      paidShannons: "10000000000",
      paidCkb: "100 CKB",
      paidUsd: "$1.00",
      issuedAt: "2026-12-13T00:57:27.000Z",
      depositCkb: "434 CKB",
    });
    expect(v.licence!.ownerAddress).toMatch(/^ckt1/);
    expect(v.explorerUrl).toBe(`https://testnet.explorer.nervos.org/transaction/${SAMPLE_LICENCE_TX}`);
    expect(transport.calls.every((c) => c.startsWith("get_transaction "))).toBe(true);
  });

  it("accepts an upper-case hash", async () => {
    const v = await verifyLicence(replayClient().client, SAMPLE_LICENCE_TX.toUpperCase().replace("0X", "0x"));
    expect(v.ok).toBe(true);
  });

  it("reports an unknown transaction as one failed check", async () => {
    const v = await verifyLicence(replayClient().client, `0x${"ab".repeat(32)}`);
    expect(v.ok).toBe(false);
    expect(v.checks).toEqual([{ name: "transaction found on CKB testnet", ok: false, detail: expect.stringContaining("no transaction") }]);
    expect(v.licence).toBeNull();
  });

  it("fails the signature when the paid amount was changed after signing", async () => {
    const rec = withTx((tx) => {
      tx.outputs_data[0] = tx.outputs_data[0]!.replace(hexOf('"n":"1'), hexOf('"n":"9'));
    });
    const v = await verifyLicence(replayClient(rec).client, SAMPLE_LICENCE_TX);
    expect(v.ok).toBe(false);
    const failed = v.checks.filter((c) => !c.ok).map((c) => c.name);
    expect(failed).toEqual(["signature recovers to Ownd's published licence key"]);
    expect(v.licence!.paidShannons).toBe("90000000000");
  });

  it("fails the signature against a different issuer key", async () => {
    const other = OWND_LICENCE_PUBKEY.replace("0x02", "0x03");
    const v = await verifyLicence(replayClient().client, SAMPLE_LICENCE_TX, { licencePubkey: other });
    expect(v.ok).toBe(false);
    expect(v.checks.find((c) => !c.ok)!.name).toBe("signature recovers to Ownd's published licence key");
  });

  it("stops when no output is a Spore", async () => {
    const rec = withTx((tx) => {
      for (const o of tx.outputs) o.type = null;
    });
    const v = await verifyLicence(replayClient(rec).client, SAMPLE_LICENCE_TX);
    expect(v.ok).toBe(false);
    expect(v.checks.at(-1)).toEqual({ name: "an output carries an official Spore type script", ok: false, detail: "no Spore output" });
    expect(v.licence).toBeNull();
  });

  it("reports Spore content that is not an Ownd licence", async () => {
    const rec = withTx((tx) => {
      tx.outputs_data[0] = tx.outputs_data[0]!.replace(hexOf('{"v":1'), hexOf('["v",1'));
    });
    const v = await verifyLicence(replayClient(rec).client, SAMPLE_LICENCE_TX);
    expect(v.ok).toBe(false);
    expect(v.checks.at(-1)!.name).toBe("content is an Ownd licence (v1)");
    expect(v.checks.at(-1)!.ok).toBe(false);
  });

  it("rejects with a timeout when the RPC never answers", async () => {
    const t = Date.now();
    await expect(verifyLicence(replayClient(sampleLicenceRecording(), { hang: true }).client, SAMPLE_LICENCE_TX, { deadlineMs: 200 })).rejects.toBeInstanceOf(
      VerifyTimeoutError,
    );
    expect(Date.now() - t).toBeLessThan(2_000);
  });

  it("rejects input that is not a transaction hash", async () => {
    await expect(verifyLicence(replayClient().client, "0x1234")).rejects.toThrow(/not a transaction hash/);
  });

  it("formats the CLI report", async () => {
    const text = formatVerification(await verifyLicence(replayClient().client, SAMPLE_LICENCE_TX));
    expect(text).toContain(`Licence transaction ${SAMPLE_LICENCE_TX}`);
    expect(text).toContain("PASS  signature recovers to Ownd's published licence key");
    expect(text.endsWith("All checks passed.")).toBe(true);
  });
});

describe("networks", () => {
  it("reads a client's chain and uses that chain's issuer key and explorer", async () => {
    const { chainOf, explorerTxUrl, mainnetClient, testnetClient } = await import("../src");
    const { CHAINS } = await import("@ownd/core");
    expect(chainOf(mainnetClient())).toBe(CHAINS.mainnet);
    expect(chainOf(testnetClient())).toBe(CHAINS.testnet);
    expect(CHAINS.mainnet.licencePubkey).not.toBe(CHAINS.testnet.licencePubkey);
    expect(explorerTxUrl("0xab", CHAINS.mainnet)).toBe("https://explorer.nervos.org/transaction/0xab");
  });
});
