import { serve } from "@hono/node-server";
import { app } from "./app.ts";
import { ensureAdmin } from "./auth.ts";
import { backfillAlbums } from "./album.ts";
import { config } from "./config.ts";

await ensureAdmin();

backfillAlbums();
// Tenta de novo a cada 30 min as buscas que falharam por rede.
setInterval(backfillAlbums, 30 * 60 * 1000).unref();

serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`Servidor do karaokê em http://localhost:${info.port} (dados em ${config.dataDir})`);
});
