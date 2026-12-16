import { serve } from "@hono/node-server";
import { app } from "./app.ts";
import { ensureAdmin } from "./auth.ts";
import { backfillAlbums } from "./album.ts";
import { config } from "./config.ts";
import { songs, users } from "./db.ts";
import { hashFile, originalPath, songBytes } from "./storage.ts";

await ensureAdmin();

// Visitantes antigos que nunca pediram nada: some com eles uma vez por dia.
const pruneGuests = () => {
  const n = users.pruneGuests();
  if (n) console.log(`${n} visitantes antigos apagados.`);
};
pruneGuests();
setInterval(pruneGuests, 24 * 60 * 60 * 1000).unref();

backfillAlbums();
// Tenta de novo a cada 30 min as buscas que falharam por rede.
setInterval(backfillAlbums, 30 * 60 * 1000).unref();

// Músicas de antes da detecção de repetidas: calcula o hash do original e o espaço ocupado.
void (async () => {
  for (const s of songs.missingFileInfo()) {
    songs.setFileInfo(s.id, s.file_hash ?? (await hashFile(originalPath(s.id, s.original_ext))), await songBytes(s.id));
  }
})();

serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`Servidor do karaokê em http://localhost:${info.port} (dados em ${config.dataDir})`);
});
