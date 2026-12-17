import { buildServer, loadConfig } from "./server";

const config = loadConfig();
const app = await buildServer(config, { logger: true });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void app.close().then(() => process.exit(0));
  });
}

await app.listen({ port: config.port, host: config.host });
app.log.info({ gamesDir: config.gamesDir, gamesBaseUrl: config.gamesBaseUrl, playOrigins: config.playOrigins }, "gamehost ready");
