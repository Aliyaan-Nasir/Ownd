/**
 * The CSP (lib/csp.ts) forbids eval, so zod's JIT can never run in the browser. Without `jitless`
 * zod probes `new Function("")` when it builds its first object schema (at module evaluation), which
 * the browser reports as a CSP violation. instrumentation-client.ts imports this before any app module.
 */
import { config } from "zod";

config({ jitless: true });
