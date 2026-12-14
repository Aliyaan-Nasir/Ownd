/**
 * Developer portal: sign-in, games, builds, price, listing settings, payout and the dashboard.
 */
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import type { FastifyInstance } from "fastify";
import { createGameRequest, devAuthRequest, payoutRequest, updateGameSettingsRequest, updatePriceRequest } from "@ownd/core";
import type { Ctx } from "../context";
import { ApiError, invalid, parse } from "../lib/errors";
import { STRICT_LIMIT } from "../lib/http";
import { issueNonce, requireDeveloper, signInDeveloper } from "../services/auth";
import { dashboard } from "../services/dashboard";
import { createGame, ownGame, publicGames, setPayout, updatePrice, updateSettings, uploadBuild } from "../services/games";

export async function registerDevRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.post("/api/dev/auth/nonce", { config: STRICT_LIMIT }, async () => issueNonce(ctx, "developer"));

  app.post("/api/dev/auth", { config: STRICT_LIMIT }, async (req) => signInDeveloper(ctx, parse(devAuthRequest, req.body)));

  app.get("/api/dev/games", async (req) => {
    const dev = await requireDeveloper(ctx, req);
    return { games: await publicGames(ctx, { developerId: dev.id }) };
  });

  app.post("/api/dev/games", async (req) => {
    const dev = await requireDeveloper(ctx, req);
    return { game: await createGame(ctx, dev, parse(createGameRequest, req.body)) };
  });

  // The zip streams to a private temp file (never into memory); one upload per developer at a time.
  app.post<{ Params: { id: string } }>("/api/dev/games/:id/builds", { config: STRICT_LIMIT }, async (req) => {
    const dev = await requireDeveloper(ctx, req);
    if (!req.isMultipart()) throw invalid("upload the zip as multipart/form-data");
    await ownGame(ctx, dev, req.params.id);
    if (ctx.uploading.has(dev.id)) throw new ApiError("rate_limited", "Another upload from your account is still in progress. Wait for it to finish.");
    ctx.uploading.add(dev.id);
    const dir = await mkdtemp(join(tmpdir(), "ownd-upload-"));
    try {
      const file = await req.file();
      if (!file) throw invalid("no file in the upload");
      const path = join(dir, "build.zip");
      await pipeline(file.file, createWriteStream(path, { mode: 0o600 }));
      if (file.file.truncated) throw new ApiError("invalid_request", `The upload is larger than ${Math.round(ctx.config.maxUploadBytes / 1024 / 1024)} MB.`, 413);
      return await uploadBuild(ctx, dev, req.params.id, path);
    } finally {
      ctx.uploading.delete(dev.id);
      await rm(dir, { recursive: true, force: true });
    }
  });

  app.put<{ Params: { id: string } }>("/api/dev/games/:id/price", async (req) => {
    const dev = await requireDeveloper(ctx, req);
    return { game: await updatePrice(ctx, dev, req.params.id, parse(updatePriceRequest, req.body)) };
  });

  app.put<{ Params: { id: string } }>("/api/dev/games/:id/settings", async (req) => {
    const dev = await requireDeveloper(ctx, req);
    return { game: await updateSettings(ctx, dev, req.params.id, parse(updateGameSettingsRequest, req.body)) };
  });

  app.put("/api/dev/payout", async (req) => {
    const dev = await requireDeveloper(ctx, req);
    return { payout: await setPayout(ctx, dev, parse(payoutRequest, req.body)) };
  });

  app.get<{ Params: { id: string } }>("/api/dev/games/:id/dashboard", async (req) => dashboard(ctx, await requireDeveloper(ctx, req), req.params.id));
}
