/** Playlists, lista de desejos, fila da festa e histórico. */
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { party, playlists, plays, songs, wishes } from "../db.ts";
import { body, clean, type Env } from "./common.ts";
import { broadcastParty } from "./remote.ts";

export const libraryRoutes = new Hono<Env>();

// ---------- Playlists (todo mundo vê; só o dono ou o admin muda) ----------

const ownsPlaylist = (c: { get: (k: "user") => { id: string; role: string } }, id: string) => {
  const p = playlists.get(id);
  const u = c.get("user");
  return p ? { p, ok: u.role === "admin" || p.owner_id === u.id } : null;
};

libraryRoutes.get("/playlists", (c) => c.json(playlists.list()));

libraryRoutes.post("/playlists", async (c) => {
  const { name, song_id } = await body<{ name: string; song_id: string }>(c);
  const n = clean(name, 80);
  if (!n) return c.json({ error: "dê um nome à playlist" }, 400);
  const id = randomUUID();
  playlists.create(id, c.get("user").id, n);
  if (song_id && songs.exists(song_id)) playlists.add(id, song_id);
  return c.json(playlists.get(id), 201);
});

libraryRoutes.patch("/playlists/:id", async (c) => {
  const r = ownsPlaylist(c, c.req.param("id"));
  if (!r) return c.json({ error: "playlist não encontrada" }, 404);
  if (!r.ok) return c.json({ error: "só quem criou pode mudar a playlist" }, 403);
  const { name, song_ids } = await body<{ name: string; song_ids: string[] }>(c);
  if (name !== undefined) {
    if (!clean(name, 80)) return c.json({ error: "dê um nome à playlist" }, 400);
    playlists.rename(r.p.id, clean(name, 80));
  }
  if (Array.isArray(song_ids)) playlists.reorder(r.p.id, song_ids.filter((x) => typeof x === "string"));
  return c.json(playlists.get(r.p.id));
});

libraryRoutes.delete("/playlists/:id", (c) => {
  const r = ownsPlaylist(c, c.req.param("id"));
  if (!r) return c.json({ error: "playlist não encontrada" }, 404);
  if (!r.ok) return c.json({ error: "só quem criou pode apagar a playlist" }, 403);
  playlists.remove(r.p.id);
  return c.json({ ok: true });
});

libraryRoutes.put("/playlists/:id/songs/:songId", (c) => {
  const r = ownsPlaylist(c, c.req.param("id"));
  if (!r) return c.json({ error: "playlist não encontrada" }, 404);
  if (!r.ok) return c.json({ error: "só quem criou pode mudar a playlist" }, 403);
  if (!songs.exists(c.req.param("songId"))) return c.json({ error: "música não encontrada" }, 404);
  playlists.add(r.p.id, c.req.param("songId"));
  return c.json(playlists.get(r.p.id));
});

libraryRoutes.delete("/playlists/:id/songs/:songId", (c) => {
  const r = ownsPlaylist(c, c.req.param("id"));
  if (!r) return c.json({ error: "playlist não encontrada" }, 404);
  if (!r.ok) return c.json({ error: "só quem criou pode mudar a playlist" }, 403);
  playlists.removeSong(r.p.id, c.req.param("songId"));
  return c.json(playlists.get(r.p.id));
});

// ---------- Lista de desejos ----------

libraryRoutes.get("/wishes", (c) => c.json(wishes.list()));

libraryRoutes.post("/wishes", async (c) => {
  const b = await body<{ title: string; artist: string; note: string }>(c);
  const title = clean(b.title);
  if (!title) return c.json({ error: "informe a música" }, 400);
  const id = randomUUID();
  wishes.create({ id, title, artist: clean(b.artist), note: clean(b.note, 300) || null, userId: c.get("user").id });
  return c.json(wishes.get(id), 201);
});

libraryRoutes.delete("/wishes/:id", (c) => {
  const w = wishes.get(c.req.param("id"));
  if (!w) return c.json({ error: "pedido não encontrado" }, 404);
  const u = c.get("user");
  if (u.role !== "admin" && w.requested_by_id !== u.id) return c.json({ error: "só quem pediu ou o admin pode tirar da lista" }, 403);
  wishes.remove(w.id);
  return c.json({ ok: true });
});

// ---------- Fila da festa (compartilhada) ----------

libraryRoutes.get("/party", (c) => c.json(party.list()));

libraryRoutes.post("/party", async (c) => {
  const { song_id, singer } = await body<{ song_id: string; singer: string }>(c);
  const s = song_id ? songs.get(song_id) : undefined;
  if (!s) return c.json({ error: "música não encontrada" }, 404);
  if (s.status !== "done") return c.json({ error: "essa música ainda não está pronta" }, 409);
  const id = randomUUID();
  party.add(id, s.id, clean(singer, 60) || (c.get("user").guest ? "Visitante" : c.get("user").username), c.get("user").id);
  broadcastParty();
  return c.json(party.list(), 201);
});

libraryRoutes.put("/party/order", async (c) => {
  const { ids } = await body<{ ids: string[] }>(c);
  if (!Array.isArray(ids)) return c.json({ error: "ordem inválida" }, 400);
  party.reorder(ids.filter((x) => typeof x === "string"));
  broadcastParty();
  return c.json(party.list());
});

libraryRoutes.delete("/party/:id", (c) => {
  party.remove(c.req.param("id"));
  broadcastParty();
  return c.json(party.list());
});

libraryRoutes.delete("/party", (c) => {
  party.clear();
  broadcastParty();
  return c.json([]);
});

// ---------- Histórico ----------

libraryRoutes.get("/history", (c) => c.json(plays.recent(Number(c.req.query("limit") ?? 30) || 30)));
