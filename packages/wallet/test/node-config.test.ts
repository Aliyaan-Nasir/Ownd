import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";
import { Fiber } from "@nervosnetwork/fiber-js";
import { nodeConfig } from "../src/browser";

// fiber-js's constructor spawns workers, so its pure getDefaultConfig is called on a bare object.
const getDefaultConfig = (Fiber.prototype as unknown as { getDefaultConfig(n: string, u: string): string }).getDefaultConfig;
const source = { getDefaultConfig: (n: "testnet" | "mainnet", u: string) => getDefaultConfig.call({}, n, u) };

describe("nodeConfig", () => {
  it("mainnet: Fiber's mainnet scripts and chain, no bootnodes, no UDTs, the watchtower URL", () => {
    const yaml = nodeConfig(source, "mainnet", "https://mainnet.ckbapp.dev/", "https://api.example/api/watchtower/02ab");
    const doc = parseDocument(yaml, { schema: "failsafe" }).toJS() as { fiber: Record<string, unknown>; ckb: Record<string, unknown> };
    expect(doc.fiber.chain).toBe("mainnet");
    expect(doc.fiber.bootnode_addrs).toEqual([]);
    expect(doc.fiber.standalone_watchtower_rpc_url).toBe("https://api.example/api/watchtower/02ab");
    expect(doc.ckb.rpc_url).toBe("https://mainnet.ckbapp.dev/");
    expect(doc.ckb.udt_whitelist).toEqual([]);
    expect(yaml).toContain("0xe45b1f8f21bff23137035a3ab751d75b36a981deec3e7820194b9c042967f4f1"); // FundingLock (mainnet)
  });

  it("testnet without a watchtower keeps the testnet scripts", () => {
    const yaml = nodeConfig(source, "testnet", "https://testnet.ckbapp.dev/");
    const doc = parseDocument(yaml, { schema: "failsafe" }).toJS() as { fiber: Record<string, unknown> };
    expect(doc.fiber.chain).toBe("testnet");
    expect(doc.fiber.standalone_watchtower_rpc_url).toBeUndefined();
    expect(yaml).toContain("0x6c67887fe201ee0c7853f1682c0b77c0e6214044c156c7558269390a8afa6d7c"); // FundingLock (testnet)
  });
});
