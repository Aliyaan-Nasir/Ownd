/** Per-route rate limit for sign-in, funding and uploads (ignored when rate limiting is off). */
export const STRICT_LIMIT = { rateLimit: { max: 30, timeWindow: "1 minute" } };
export const SPONSOR_LIMIT = { rateLimit: { max: 5, timeWindow: "1 minute" } };
/** Unauthenticated passkey backup lookups, per IP. */
export const PASSKEY_LIMIT = { rateLimit: { max: 10, timeWindow: "1 minute" } };
/** Public device-check reports, per IP. */
export const DEVICE_CHECK_LIMIT = { rateLimit: { max: 6, timeWindow: "1 minute" } };
/** Watchtower relay: a channel update or two per paid minute, from each wallet. */
export const WATCHTOWER_LIMIT = { rateLimit: { max: 240, timeWindow: "1 minute" } };
