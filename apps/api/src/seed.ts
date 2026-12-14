/**
 * Upserts the pilot developers and their games from seed/games.json (testnet) or seed/games.mainnet.json (mainnet).
 * Run: `pnpm --filter @ownd/api seed` (uses DATABASE_URL and NETWORK like the server; SEED_FILE overrides the file).
 * Re-running updates names, nodes and listing text (including the design viewport); prices change only through the API, so the
 * price rules for players who already started always apply.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { averageRate, centsToShannons, ckb, configureDisplayRate, planPrice, validatePlan, viewportSchema, PERMISSIONS, PAYOUT_MODES, type NetworkId } from "@ownd/core";
import { SLUG_RE } from "@ownd/core";
import { loadConfig } from "./config";
import { openDatabase, type Db } from "./db/client";
import * as s from "./db/schema";
import { CccIdentity, networkClient } from "./gateways/chain";
import { sha256Hex } from "./lib/util";

export const SEED_FILE = fileURLToPath(new URL("../seed/games.json", import.meta.url));
export const MAINNET_SEED_FILE = fileURLToPath(new URL("../seed/games.mainnet.json", import.meta.url));

const seedSchema = z.object({
  developers: z.array(
    z.object({
      key: z.string().regex(/^[a-z0-9-]+$/),
      name: z.string().min(1),
      /** A real address on the seed's network lets that developer sign in; null keeps a placeholder identity. */
      ckbAddress: z.string().nullable(),
      payoutMode: z.enum(PAYOUT_MODES),
      nodeRpcUrl: z.string().url().nullable(),
    }),
  ),
  games: z.array(
    z.object({
      developer: z.string(),
      slug: z.string().regex(SLUG_RE),
      title: z.string().min(2),
      blurb: z.string(),
      authorCredit: z.string().min(2),
      licenceSpdx: z.string().min(2),
      sourceUrl: z.string().url().nullable(),
      permission: z.enum(PERMISSIONS),
      permissionStatement: z.string().min(10),
      coverUrl: z.string().nullable(),
      /** The price in dollars at the deployment's display rate, or (preferred on mainnet) a fixed CKB price. */
      priceCents: z.number().int().optional(),
      priceCkb: z.number().int().positive().optional(),
      medianMinutes: z.number().int(),
      freeMinutes: z.number().int(),
      idleTimeoutS: z.number().int().min(30).max(300),
      viewport: viewportSchema.nullable().default(null),
      status: z.enum(["draft", "review", "live", "delisted"]),
    }),
  ),
});
export type SeedFile = z.infer<typeof seedSchema>;

export async function seed(db: Db, data: unknown, now = Date.now(), network: NetworkId = "testnet"): Promise<{ developers: number; games: number }> {
  const file = seedSchema.parse(data);
  const identity = new CccIdentity(networkClient(network, "http://127.0.0.1:9/"));
  const at = new Date(now);
  const devIds = new Map<string, string>();
  for (const d of file.developers) {
    const lock = d.ckbAddress ? await identity.parseAddress(d.ckbAddress) : null;
    const lockHash = lock?.lockHash ?? "0x" + sha256Hex(`ownd-pilot-developer:${d.key}`);
    const [row] = await db
      .insert(s.developers)
      .values({ id: `dv_seed_${d.key}`, ckbLockHash: lockHash, ckbAddress: lock?.address ?? `pilot:${d.key}`, name: d.name, payoutMode: d.payoutMode, nodeRpcUrl: d.nodeRpcUrl, createdAt: at })
      .onConflictDoUpdate({ target: s.developers.ckbLockHash, set: { name: d.name, payoutMode: d.payoutMode, nodeRpcUrl: d.nodeRpcUrl } })
      .returning({ id: s.developers.id });
    devIds.set(d.key, row!.id);
  }
  for (const g of file.games) {
    const developerId = devIds.get(g.developer);
    if (!developerId) throw new Error(`game ${g.slug} names unknown developer ${g.developer}`);
    if ((g.priceCents === undefined) === (g.priceCkb === undefined)) throw new Error(`game ${g.slug}: give exactly one of priceCents and priceCkb`);
    const priceShannons = g.priceCkb !== undefined ? ckb(g.priceCkb) : centsToShannons(g.priceCents!);
    const plan = planPrice({ priceShannons, medianMinutes: g.medianMinutes, freeMinutes: g.freeMinutes });
    const errors = validatePlan(plan);
    if (errors.length) throw new Error(`game ${g.slug}: ${errors.join(" ")}`);
    const listing = {
      developerId,
      title: g.title,
      blurb: g.blurb,
      authorCredit: g.authorCredit,
      licenceSpdx: g.licenceSpdx,
      sourceUrl: g.sourceUrl,
      permission: g.permission,
      permissionStatement: g.permissionStatement,
      coverUrl: g.coverUrl,
      idleTimeoutS: g.idleTimeoutS,
      viewportWidth: g.viewport?.width ?? null,
      viewportHeight: g.viewport?.height ?? null,
      status: g.status,
      updatedAt: at,
    };
    await db
      .insert(s.games)
      .values({
        id: `gm_seed_${g.slug}`,
        slug: g.slug,
        ...listing,
        priceShannons: plan.priceShannons,
        medianMinutes: plan.medianMinutes,
        freeMinutes: plan.freeMinutes,
        minutesToOwn: plan.minutesToOwn,
        paidMinutes: plan.paidMinutes,
        rateShannons: averageRate(plan),
        createdAt: at,
      })
      .onConflictDoUpdate({ target: s.games.slug, set: listing });
  }
  return { developers: file.developers.length, games: file.games.length };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const config = loadConfig();
  configureDisplayRate(config.rate.shannonsPerCent);
  const file = process.env.SEED_FILE ?? (config.network.id === "mainnet" ? MAINNET_SEED_FILE : SEED_FILE);
  const database = await openDatabase(config.databaseUrl);
  const result = await seed(database.db, JSON.parse(readFileSync(file, "utf8")), Date.now(), config.network.id);
  console.log(`seeded ${result.developers} developers and ${result.games} games`);
  await database.close();
  process.exit(0);
}
