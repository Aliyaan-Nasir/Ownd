import { openApiDocument } from "@ownd/core";
import { NETWORK } from "../../lib/env";
import { API_URL, SITE_URL } from "../../lib/site";

export function GET(): Response {
  const doc = openApiDocument({
    network: NETWORK,
    servers: [
      { url: SITE_URL, description: "This site, which forwards /api to the API" },
      { url: API_URL, description: "The API itself" },
    ],
  });
  return Response.json(doc, { headers: { "cache-control": "public, max-age=3600", "access-control-allow-origin": "*" } });
}
