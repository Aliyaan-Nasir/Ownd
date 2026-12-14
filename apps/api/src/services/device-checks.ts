/**
 * Phone device checks: the tester's browser sends its own results, so nobody copies them by hand.
 * Reports are appended to a JSON-lines file (no IP address is stored); operators read the file.
 */
import { randomInt } from "node:crypto";
import { appendFile, mkdir, stat } from "node:fs/promises";
import { dirname } from "node:path";
import type { z } from "zod";
import type { deviceCheckRequest } from "@ownd/core";
import type { Ctx } from "../context";
import { ApiError } from "../lib/errors";

/** Refuse new reports past this size so a flood cannot fill the disk. */
export const DEVICE_CHECKS_MAX_BYTES = 20 * 1024 * 1024;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O or 1/I: read aloud without mistakes

export function deviceCheckCode(): string {
  let code = "";
  for (let i = 0; i < 6; i++) code += ALPHABET[randomInt(ALPHABET.length)];
  return code;
}

export async function recordDeviceCheck(ctx: Ctx, req: z.output<typeof deviceCheckRequest>, userAgent: string): Promise<{ code: string }> {
  const file = ctx.config.deviceChecksFile;
  const size = await stat(file).then((s) => s.size, () => 0);
  if (size > DEVICE_CHECKS_MAX_BYTES) throw new ApiError("rate_limited", "Too many device checks stored; try again later.", 429);
  const code = deviceCheckCode();
  const line = JSON.stringify({ code, at: new Date(ctx.clock.now()).toISOString(), userAgent: userAgent.slice(0, 400), ...req });
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, line + "\n", { mode: 0o640 });
  return { code };
}
