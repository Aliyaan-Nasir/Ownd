#!/usr/bin/env node
// Launcher for MCP clients: runs the TypeScript entry through tsx, resolved from this package rather than the
// caller's working directory, so `node /path/to/ownd/apps/mcp/bin/ownd-mcp.mjs` works from anywhere.
import { register } from "tsx/esm/api";

// Same as `node --no-deprecation`: a dependency's punycode warning would otherwise show up in every client's log.
process.noDeprecation = true;
register();
await import("../src/main.ts");
