/** Músicas: envio, fila, edição, faixas, letra, favoritos e histórico. */
import { randomUUID } from "node:crypto";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { clientIp, HitCounter, requireAdmin } from "../auth.ts";
import { config } from "../config.ts";
import { favorites, lyrics, plays, settings, songs, wishes } from "../db.ts";
import { enqueueAlbumLookup } from "../album.ts";
import { fromPasted, fromTrack, getById, lyricsFor, searchCandidates } from "../lyrics.ts";
import {
  coverPath,
  moveInto,
  originalPath,
  removeFile,
  removeSongFiles,
  saveTempHashed,
  serveAudio,
  serveImage,
  sniffAudio,
  stemPath,
} from "../storage.ts";
import { normalizeYoutubeUrl, youtubeInfo } from "../youtube.ts";
import { STEM_NAMES, type SeparationMode, type StemName, type User } from "../../shared/types.ts";
import { STEM_FILE_LABEL } from "../labels.ts";
import { body, canManage, clean, type Env } from "./common.ts";

const MAX_UPLOAD_BYTES = config.maxUploadMb * 1024 * 1024;

export const songsRoutes = new Hono<Env>();

/** Visitantes sem conta: limite de pedidos por IP, para ninguém lotar a GPU do PC. */
const guestRequestsByIp = new HitCounter(config.guestRequestsPerIpPerHour, 60 * 60 * 1000);

/** Limites de pedidos e de espaço (o admin não tem limite). */
function checkLimits(c: Context<Env>, extraBytes: number): string | null {
  const user = c.get("user");
  if (user.role === "admin") return null;
  if (user.guest) {
    const ip = clientIp(c);
    const wait = guestRequestsByIp.retryIn(ip);
    if (wait > 0) {
      return `você já pediu ${config.guestRequestsPerIpPerHour} músicas na última hora; tente de novo em ${Math.ceil(wait / 60000)} min`;
    }
  }
  const s = settings.get();
  const u = songs.usage(user.id);
  if (s.max_pending_per_user > 0 && u.pending >= s.max_pending_per_user) {
    return `você já tem ${u.pending} pedidos esperando na fila (o limite é ${s.max_pending_per_user}); espere algum ficar pronto`;
  }
  if (s.quota_mb_per_user > 0 && u.bytes + extraBytes > s.quota_mb_per_user * 1024 * 1024) {
    return `seu espaço acabou (${Math.round(u.bytes / 1024 / 1024)} de ${s.quota_mb_per_user} MB); apague alguma música sua ou peça ao admin`;
  }
  return null;
}

/** Conta o pedido no limite por IP (só visitantes). */
function countRequest(c: Context<Env>) {
  if (c.get("user").guest) guestRequestsByIp.hit(clientIp(c));
}

songsRoutes.get("/", (c) => c.json(songs.list(c.get("user").id)));

/** Quanto a pessoa já usou dos limites (mostrado no envio). */
songsRoutes.get("/usage", (c) => {
  const user = c.get("user");
  const s = settings.get();
  return c.json({ ...songs.usage(user.id), max_pending: user.role === "admin" ? 0 : s.max_pending_per_user, quota_mb: user.role === "admin" ? 0 : s.quota_mb_per_user });
});

songsRoutes.post("/", bodyLimit({ maxSize: MAX_UPLOAD_BYTES + 1024 * 1024 }), async (c) => {
  const user = c.get("user");
  const form = await c.req.formData();
  const file = form.get("file");
  const title = clean(form.get("title"));
  const artist = clean(form.get("artist"));
  const mode: SeparationMode = form.get("mode") === "full" ? "full" : "karaoke";
  const wishId = clean(form.get("wish_id"), 64);
  const durationRaw = Number(form.get("duration"));
  const duration = Number.isFinite(durationRaw) && durationRaw > 0 ? durationRaw : null;

  if (!(file instanceof File)) return c.json({ error: "envie um arquivo de áudio" }, 400);
  if (file.size > MAX_UPLOAD_BYTES) return c.json({ error: `arquivo maior que ${config.maxUploadMb} MB` }, 413);
  if (!title) return c.json({ error: "informe o título" }, 400);
  const ext = sniffAudio(new Uint8Array(await file.slice(0, 16).arrayBuffer()));
  if (!ext) return c.json({ error: "esse arquivo não parece ser áudio (aceitamos MP3, FLAC, WAV, M4A, AAC e OGG)" }, 415);
  const limit = checkLimits(c, file.size);
  if (limit) return c.json({ error: limit }, 429);

  const saved = await saveTempHashed(file.stream());
  const dup = songs.byHash(saved.hash);
  if (dup) {
    await removeFile(saved.tmp);
    return c.json({ error: `essa música já está na biblioteca: "${dup.title}"${dup.artist ? ` (${dup.artist})` : ""}`, song_id: dup.id }, 409);
  }

  const id = randomUUID();
  await moveInto(saved.tmp, originalPath(id, ext));
  songs.create({ id, title, artist, duration, mode, userId: user.id, ext, hash: saved.hash, bytes: saved.bytes });
  countRequest(c);
  if (wishId) wishes.fulfill(wishId, id);
  enqueueAlbumLookup(id);
  return c.json(songs.get(id, user.id), 201);
});

/** Título e artista de um link do YouTube (para preencher o formulário). */
songsRoutes.get("/youtube-info", async (c) => {
  const url = normalizeYoutubeUrl(c.req.query("url") ?? "");
  if (!url) return c.json({ error: "link do YouTube inválido" }, 400);
  const dup = songs.bySourceUrl(url);
  try {
    const info = await youtubeInfo(url);
    if (!info) return c.json({ error: "vídeo não encontrado (privado ou removido?)" }, 404);
    return c.json({ url, ...info, existing: dup ?? null });
  } catch {
    return c.json({ url, title: "", artist: "", thumbnail: null, existing: dup ?? null });
  }
});

/** Pedido por link do YouTube: o PC baixa o áudio antes de separar. */
songsRoutes.post("/youtube", async (c) => {
  const user = c.get("user");
  const b = await body<{ url: string; title: string; artist: string; mode: SeparationMode; wish_id: string }>(c);
  const url = normalizeYoutubeUrl(clean(b.url, 500));
  if (!url) return c.json({ error: "link do YouTube inválido" }, 400);
  const title = clean(b.title);
  if (!title) return c.json({ error: "informe o título" }, 400);
  const dup = songs.bySourceUrl(url);
  if (dup) return c.json({ error: `esse vídeo já está na biblioteca: "${dup.title}"`, song_id: dup.id }, 409);
  const limit = checkLimits(c, 0);
  if (limit) return c.json({ error: limit }, 429);
  const id = randomUUID();
  songs.create({ id, title, artist: clean(b.artist), duration: null, mode: b.mode === "full" ? "full" : "karaoke", userId: user.id, sourceUrl: url, ext: "m4a" });
  countRequest(c);
  if (b.wish_id) wishes.fulfill(clean(b.wish_id, 64), id);
  return c.json(songs.get(id, user.id), 201);
});

songsRoutes.get("/:id", (c) => {
  const song = songs.get(c.req.param("id"), c.get("user").id);
  return song ? c.json(song) : c.json({ error: "música não encontrada" }, 404);
});

songsRoutes.patch("/:id", async (c) => {
  const id = c.req.param("id");
  const before = songs.get(id);
  if (!before) return c.json({ error: "música não encontrada" }, 404);
  if (!canManage(c.get("user"), id)) return c.json({ error: "só quem pediu ou o admin pode editar" }, 403);
  const b = await body<{ title: string; artist: string }>(c);
  const title = clean(b.title);
  const artist = clean(b.artist);
  if (!title) return c.json({ error: "informe o título" }, 400);
  songs.update(id, { title, artist });
  // Mudou título/artista: o álbum e a letra podem ser outros.
  if (before.title !== title || before.artist !== artist) {
    lyrics.forget(id);
    songs.resetAlbum(id);
    enqueueAlbumLookup(id);
  }
  return c.json(songs.get(id, c.get("user").id));
});

/** Busca de novo os dados do álbum (ex.: capa errada). */
songsRoutes.post("/:id/album", (c) => {
  const id = c.req.param("id");
  if (!songs.exists(id)) return c.json({ error: "música não encontrada" }, 404);
  if (!canManage(c.get("user"), id)) return c.json({ error: "só quem pediu ou o admin pode fazer isso" }, 403);
  songs.resetAlbum(id);
  enqueueAlbumLookup(id);
  return c.json(songs.get(id, c.get("user").id));
});

/** Reprocessa: demux completo de uma música que só tinha o modo sem voz, separar de novo (ex.: com o coro) ou tentar de novo após erro. */
songsRoutes.post("/:id/reprocess", async (c) => {
  const id = c.req.param("id");
  const song = songs.get(id);
  if (!song) return c.json({ error: "música não encontrada" }, 404);
  if (song.status === "queued" || song.status === "processing") return c.json({ error: "a música já está na fila" }, 409);
  const user = c.get("user");
  // Separar de novo no mesmo modo só faz sentido para quem pediu (ou o admin), ou depois de um erro.
  const { mode } = await body<{ mode: SeparationMode }>(c);
  const next: SeparationMode = mode === "full" ? "full" : "karaoke";
  if (song.status === "done" && next === song.mode && !canManage(user, id)) return c.json({ error: "só quem pediu ou o admin pode separar de novo" }, 403);
  // Separar de novo também ocupa a GPU: visitante entra no mesmo limite dos pedidos.
  const limit = user.guest ? checkLimits(c, 0) : null;
  if (limit) return c.json({ error: limit }, 429);
  songs.requeue(id, next);
  countRequest(c);
  return c.json(songs.get(id, user.id));
});

/** Admin muda a ordem da fila. */
songsRoutes.post("/:id/queue", requireAdmin, async (c) => {
  const { action } = await body<{ action: "top" | "up" | "down" }>(c);
  if (action !== "top" && action !== "up" && action !== "down") return c.json({ error: "ação inválida" }, 400);
  if (!songs.move(c.req.param("id"), action)) return c.json({ error: "a música não está esperando na fila" }, 409);
  return c.json({ ok: true });
});

songsRoutes.delete("/:id", async (c) => {
  const id = c.req.param("id");
  const song = songs.get(id);
  if (!song) return c.json({ error: "música não encontrada" }, 404);
  const user = c.get("user");
  if (!canManage(user, id)) return c.json({ error: "só quem pediu ou o admin pode apagar" }, 403);
  // Quem pediu cancela enquanto espera; uma separação em andamento só o admin interrompe.
  if (song.status === "processing" && user.role !== "admin") return c.json({ error: "a música já está sendo separada; espere terminar" }, 409);
  songs.remove(id);
  await removeSongFiles(id);
  return c.json({ ok: true });
});

songsRoutes.get("/:id/cover", (c) => serveImage(c, coverPath(c.req.param("id"))));

/** Faixa para tocar; com ?download=1 baixa como "Artista - Música (Voz).mp3". */
songsRoutes.get("/:id/stems/:stem", async (c) => {
  const { id, stem } = c.req.param();
  if (!STEM_NAMES.includes(stem as StemName)) return c.json({ error: "faixa desconhecida" }, 404);
  let name: string | undefined;
  if (c.req.query("download")) {
    const s = songs.get(id);
    if (!s) return c.json({ error: "música não encontrada" }, 404);
    name = `${s.artist ? `${s.artist} - ` : ""}${s.title} (${STEM_FILE_LABEL[stem as StemName]}).mp3`;
  }
  return serveAudio(c, stemPath(id, stem), name);
});

songsRoutes.put("/:id/favorite", async (c) => {
  const id = c.req.param("id");
  if (!songs.exists(id)) return c.json({ error: "música não encontrada" }, 404);
  const { on } = await body<{ on: boolean }>(c);
  favorites.set(c.get("user").id, id, on !== false);
  return c.json({ ok: true });
});

/** Registra que a música foi cantada (o player chama depois de 30s tocando). */
songsRoutes.post("/:id/play", async (c) => {
  const id = c.req.param("id");
  if (!songs.exists(id)) return c.json({ error: "música não encontrada" }, 404);
  const { singer } = await body<{ singer: string }>(c);
  plays.add(id, c.get("user").id, clean(singer, 60) || null);
  return c.json({ ok: true });
});

// ---------- Letra ----------

songsRoutes.get("/:id/lyrics", async (c) => {
  try {
    const l = await lyricsFor(c.req.param("id"));
    return l ? c.json(l) : c.json({ error: "música não encontrada" }, 404);
  } catch {
    return c.json({ error: "LRCLIB indisponível" }, 502);
  }
});

/** Resultados do LRCLIB para trocar a letra. */
songsRoutes.get("/:id/lyrics/search", async (c) => {
  const song = songs.get(c.req.param("id"));
  if (!song) return c.json({ error: "música não encontrada" }, 404);
  const q = (c.req.query("q") ?? `${song.artist} ${song.title}`).trim().slice(0, 200);
  if (!q) return c.json([]);
  try {
    return c.json(await searchCandidates(q, song.duration));
  } catch {
    return c.json({ error: "LRCLIB indisponível" }, 502);
  }
});

/** Troca a letra: { lrclib_id } escolhe um resultado do LRCLIB; { text } guarda uma letra colada ou sincronizada à mão. */
/** Letra vale para todo mundo: visitante só mexe na das músicas que ele pediu. */
const canEditLyrics = (user: User, id: string) => !user.guest || canManage(user, id);

songsRoutes.put("/:id/lyrics", async (c) => {
  const id = c.req.param("id");
  if (!songs.exists(id)) return c.json({ error: "música não encontrada" }, 404);
  if (!canEditLyrics(c.get("user"), id)) return c.json({ error: "só quem pediu a música ou quem tem conta pode trocar a letra" }, 403);
  const b = await body<{ lrclib_id: number; text: string; offset: number }>(c);
  const offset = Number.isFinite(b.offset) ? Number(b.offset) : 0;
  if (typeof b.lrclib_id === "number") {
    try {
      const t = await getById(b.lrclib_id);
      if (!t) return c.json({ error: "letra não encontrada no LRCLIB" }, 404);
      lyrics.save(id, fromTrack(t), offset, c.get("user").id);
    } catch {
      return c.json({ error: "LRCLIB indisponível" }, 502);
    }
  } else if (typeof b.text === "string" && b.text.trim()) {
    lyrics.save(id, fromPasted(b.text), offset, c.get("user").id);
  } else {
    return c.json({ error: "escolha uma letra ou cole o texto" }, 400);
  }
  return c.json(lyrics.get(id));
});

/** Sincronia da letra: vale para todo mundo que cantar essa música. */
songsRoutes.put("/:id/lyrics/offset", async (c) => {
  const id = c.req.param("id");
  const { offset } = await body<{ offset: number }>(c);
  if (typeof offset !== "number" || !Number.isFinite(offset) || Math.abs(offset) > 60) return c.json({ error: "ajuste inválido" }, 400);
  if (!lyrics.get(id)) return c.json({ error: "essa música ainda não tem letra" }, 404);
  if (!canEditLyrics(c.get("user"), id)) return c.json({ error: "só quem pediu a música ou quem tem conta pode ajustar a sincronia" }, 403);
  lyrics.setOffset(id, Math.round(offset * 100) / 100);
  return c.json(lyrics.get(id));
});
