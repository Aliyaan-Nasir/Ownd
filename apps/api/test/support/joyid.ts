/**
 * A real JoyID-style passkey signature for tests: a P-256 key signs a WebAuthn assertion whose client data
 * carries the message as its challenge, exactly as the JoyID app returns it to CCC's signMessage.
 */
import { createHash, generateKeyPairSync, sign } from "node:crypto";

const b64url = (b: Buffer) => b.toString("base64url");

export function joyIdKey() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const pub = Buffer.concat([Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]).toString("hex");
  return {
    /** 64-byte uncompressed P-256 key without the 04 prefix, hex without 0x (what JoyID reports). */
    publicKey: pub,
    identity: (keyType = "main_key") => JSON.stringify({ keyType, publicKey: pub }),
    signMessage(message: string): string {
      const authData = Buffer.concat([createHash("sha256").update("app.joy.id").digest(), Buffer.from([0x05]), Buffer.from([0, 0, 0, 1])]);
      const clientData = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge: b64url(Buffer.from(message, "utf8")), origin: "https://app.joy.id", crossOrigin: false }));
      const signed = Buffer.concat([authData, createHash("sha256").update(clientData).digest()]);
      const der = sign("sha256", signed, privateKey);
      return JSON.stringify({ signature: b64url(der), message: b64url(Buffer.concat([authData, clientData])) });
    },
  };
}
