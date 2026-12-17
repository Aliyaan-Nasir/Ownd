import { describe, expect, it } from "vitest";
import { gamesResponse, openApiDocument, PUBLIC_OPERATIONS } from "../src";

const doc = openApiDocument({ servers: [{ url: "https://site.example", description: "the site" }], network: "testnet" }) as {
  openapi: string;
  servers: unknown[];
  paths: Record<string, Record<string, { operationId: string; responses: Record<string, unknown> }>>;
  components: { schemas: Record<string, Record<string, unknown>> };
};

describe("OpenAPI document", () => {
  it("is OpenAPI 3.1 with the given servers", () => {
    expect(doc.openapi).toBe("3.1.0");
    expect(doc.servers).toEqual([{ url: "https://site.example", description: "the site" }]);
  });

  it("describes every public operation once, each with a 200 response", () => {
    const ops = Object.entries(doc.paths).flatMap(([path, methods]) => Object.entries(methods).map(([method, op]) => ({ path, method, op })));
    expect(ops).toHaveLength(PUBLIC_OPERATIONS.length);
    expect(new Set(ops.map((o) => o.op.operationId)).size).toBe(ops.length);
    for (const o of ops) expect(o.op.responses).toHaveProperty("200");
  });

  it("resolves every reference to a component", () => {
    const refs = [...JSON.stringify(doc).matchAll(/"\$ref":"#\/components\/schemas\/(\w+)"/g)].map((m) => m[1]!);
    expect(refs.length).toBeGreaterThan(10);
    for (const r of refs) expect(doc.components.schemas, r).toHaveProperty(r);
    expect(JSON.stringify(doc)).not.toMatch(/"\$(id|schema|defs)"/);
  });

  it("generates the game list from the contract's own schema", () => {
    expect(doc.components.schemas.GamesResponse).toEqual({ type: "object", properties: { games: { type: "array", items: { $ref: "#/components/schemas/Game" } } }, required: ["games"] });
    const game = doc.components.schemas.Game as { required: string[] };
    expect(game.required).toEqual(expect.arrayContaining(Object.keys(gamesResponse.shape.games.element.shape).filter((k) => k !== "viewport")));
  });
});
