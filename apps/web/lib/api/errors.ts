import { ERROR_CODES, type ErrorCode } from "@ownd/core";
import { NETWORK } from "../env";

/** Every API failure surfaces as this, with a code the UI maps to a state. */
export type ClientErrorCode = ErrorCode | "network" | "bad_response";

export class OwndApiError extends Error {
  constructor(
    readonly code: ClientErrorCode,
    message: string,
    readonly status = 0,
  ) {
    super(message);
    this.name = "OwndApiError";
  }
}

export function isApiError(e: unknown, code?: ClientErrorCode): e is OwndApiError {
  return e instanceof OwndApiError && (code === undefined || e.code === code);
}

export function toErrorCode(code: unknown): ErrorCode {
  return typeof code === "string" && (ERROR_CODES as readonly string[]).includes(code) ? (code as ErrorCode) : "internal";
}

/** Plain-language message for an error, for places that show one. */
export function describeError(e: unknown): string {
  if (e instanceof OwndApiError) {
    switch (e.code) {
      case "network":
        return "Can't reach Ownd right now. Check your connection.";
      case "rate_limited":
        return "Ownd is busy. Trying again shortly.";
      case "unauthorized":
        return "Your sign-in expired. Please sign in again.";
      case "wrong_network":
        return NETWORK === "mainnet" ? "This is Ownd on mainnet: use a mainnet (ckb1) address." : "Ownd runs on Fiber testnet: use a testnet (ckt1) address.";
      case "sponsor_unavailable":
        return e.message || "The testnet sponsor is out of funds right now.";
      default:
        return e.message || "Something went wrong.";
    }
  }
  if (e instanceof Error) return e.message;
  return "Something went wrong.";
}
