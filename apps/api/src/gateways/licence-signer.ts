/**
 * LicenceSigner: signs licence messages with Ownd's dedicated licence key through CCC
 * `signMessage`, so anyone can verify a minted licence against the published public key.
 */
import { readFileSync } from "node:fs";
import { ccc } from "@ckb-ccc/core";

export interface LicenceSigner {
  /** 0x-prefixed 33-byte compressed public key. */
  publicKey(): Promise<string>;
  /** CCC CkbSecp256k1 signature over `message`: 0x + 65 bytes. */
  sign(message: string): Promise<string>;
}

export class CccLicenceSigner implements LicenceSigner {
  private readonly signer: ccc.SignerCkbPrivateKey;
  constructor(client: ccc.Client, privateKey: string) {
    this.signer = new ccc.SignerCkbPrivateKey(client, privateKey);
  }

  static fromFile(client: ccc.Client, path: string): CccLicenceSigner {
    const key = readFileSync(path, "utf8").trim();
    if (!/^0x[0-9a-f]{64}$/.test(key)) throw new Error("licence key file is not a 32-byte hex secret");
    return new CccLicenceSigner(client, key);
  }

  async publicKey(): Promise<string> {
    return this.signer.getIdentity();
  }

  async sign(message: string): Promise<string> {
    const sig = await this.signer.signMessage(message);
    return sig.signature;
  }
}

/** Used when no licence key is configured: preparing a licence fails with a clear error. */
export class MissingLicenceSigner implements LicenceSigner {
  constructor(private readonly reason: string) {}
  async publicKey(): Promise<string> {
    throw new Error(this.reason);
  }
  async sign(): Promise<string> {
    throw new Error(this.reason);
  }
}
