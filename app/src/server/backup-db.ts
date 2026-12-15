/**
 * Cópia consistente do banco com o servidor no ar (copiar o karaoke.db na mão perderia o que está no WAL).
 * Uso: node src/server/backup-db.ts <destino.db>   (o DATA_DIR vem do ambiente, como no servidor)
 *
 * Grava num .part, confere a integridade e se os áudios das músicas prontas existem, e só então renomeia.
 * Sai com 1 se a cópia não presta; arquivo de música faltando é só aviso.
 */
import { existsSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const dataDir = path.resolve(process.env.DATA_DIR ?? "./data");
const dest = process.argv[2];
if (!dest) {
  console.error("uso: node src/server/backup-db.ts <destino.db>");
  process.exit(2);
}

const part = `${path.resolve(dest)}.part`;
rmSync(part, { force: true });
const src = new DatabaseSync(path.join(dataDir, "karaoke.db"), { readOnly: true });
src.exec("PRAGMA busy_timeout = 10000");
src.prepare("VACUUM INTO ?").run(part);
src.close();

const copy = new DatabaseSync(part, { readOnly: true });
const { integrity_check: check } = copy.prepare("PRAGMA integrity_check").get() as { integrity_check: string };
if (check !== "ok") {
  console.error(`cópia do banco corrompida: ${check}`);
  process.exit(1);
}
const songs = copy.prepare("SELECT id, status, original_ext, stems FROM songs").all() as { id: string; status: string; original_ext: string; stems: string }[];
const { n: users } = copy.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number };
copy.close();

let missing = 0;
for (const s of songs.filter((x) => x.status === "done")) {
  const files = [`original.${s.original_ext}`, ...(JSON.parse(s.stems) as string[]).map((n) => `stems/${n}.mp3`)];
  for (const f of files) {
    if (existsSync(path.join(dataDir, "songs", s.id, f))) continue;
    missing++;
    console.warn(`aviso: falta songs/${s.id}/${f}`);
  }
}

renameSync(part, dest);
console.log(`banco copiado: ${songs.length} músicas, ${users} contas, ${missing} arquivos faltando`);
