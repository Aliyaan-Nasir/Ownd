import { mcpCard } from "../../../lib/mcp-card";

export function GET(): Response {
  return Response.json(mcpCard(), { headers: { "cache-control": "public, max-age=3600", "access-control-allow-origin": "*" } });
}
