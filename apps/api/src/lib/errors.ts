import type { z } from "zod";
import type { ErrorCode } from "@ownd/core";

const STATUS: Record<ErrorCode, number> = {
  unauthorized: 401,
  not_found: 404,
  invalid_request: 400,
  device_conflict: 409,
  budget_exhausted: 402,
  owned: 409,
  not_due: 409,
  free_minute: 409,
  minute_conflict: 409,
  invoice_failed: 502,
  developer_node_offline: 503,
  rate_limited: 429,
  sponsor_unavailable: 503,
  wrong_network: 400,
  game_unavailable: 409,
  watchtower_offline: 503,
  internal: 500,
};

/** An error the API returns as `{ code, message }` with the code's HTTP status. */
export class ApiError extends Error {
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    message: string,
    status?: number,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status ?? STATUS[code];
  }
}

export const notFound = (what: string) => new ApiError("not_found", `${what} not found`);
export const unauthorized = (message = "sign in first") => new ApiError("unauthorized", message);
export const invalid = (message: string) => new ApiError("invalid_request", message);

/** Parses with a core zod schema and turns failures into a readable 400. */
export function parse<S extends z.ZodType>(schema: S, data: unknown): z.infer<S> {
  const r = schema.safeParse(data);
  if (r.success) return r.data;
  const message = r.error.issues
    .slice(0, 5)
    .map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message))
    .join("; ");
  throw invalid(message || "invalid request");
}
