/**
 * Modo TV: a TV mostra o palco e um código de 4 dígitos; o celular entra com o código e vira controle remoto.
 * Comunicação em tempo real por SSE (o servidor só repassa mensagens; as salas ficam na memória).
 */
import { Hono } from "hono";
import { streamSSE, type SSEStreamingApi } from "hono/streaming";
import { party } from "../db.ts";
import { body, type Env } from "./common.ts";

type Role = "tv" | "ctrl";
interface Room {
  code: string;
  listeners: Map<SSEStreamingApi, Role>;
  state: unknown;
  touched: number;
}

const rooms = new Map<string, Room>();
const ROOM_TTL_MS = 12 * 3600 * 1000;

function newCode(): string {
  for (;;) {
    const code = String(Math.floor(1000 + Math.random() * 9000));
    if (!rooms.has(code)) return code;
  }
}

function send(room: Room, to: Role | "all", event: string, data: unknown) {
  room.touched = Date.now();
  const payload = JSON.stringify(data);
  for (const [stream, role] of room.listeners) {
    if (to === "all" || role === to) void stream.writeSSE({ event, data: payload }).catch(() => room.listeners.delete(stream));
  }
}

/** A fila da festa mudou: avisa todas as TVs e controles. */
export function broadcastParty() {
  const list = party.list();
  for (const room of rooms.values()) send(room, "all", "party", list);
}

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) if (!room.listeners.size && now - room.touched > ROOM_TTL_MS) rooms.delete(code);
}, 10 * 60 * 1000).unref();

export const remoteRoutes = new Hono<Env>();

/** A TV abre uma sala (ou reaproveita a que já tinha, se ainda existir). */
remoteRoutes.post("/rooms", async (c) => {
  const { code: wanted } = await body<{ code: string }>(c);
  if (wanted && rooms.has(wanted)) return c.json({ code: wanted });
  const code = newCode();
  rooms.set(code, { code, listeners: new Map(), state: null, touched: Date.now() });
  return c.json({ code });
});

remoteRoutes.get("/rooms/:code", (c) => {
  const room = rooms.get(c.req.param("code"));
  if (!room) return c.json({ error: "sala não encontrada; confira o código na TV" }, 404);
  return c.json({ code: room.code, state: room.state, tv_online: [...room.listeners.values()].includes("tv") });
});

remoteRoutes.get("/rooms/:code/events", (c) => {
  const room = rooms.get(c.req.param("code"));
  if (!room) return c.json({ error: "sala não encontrada" }, 404);
  const role: Role = c.req.query("role") === "tv" ? "tv" : "ctrl";
  return streamSSE(c, async (stream) => {
    room.listeners.set(stream, role);
    let open = true;
    stream.onAbort(() => {
      open = false;
      room.listeners.delete(stream);
      if (role === "tv") send(room, "ctrl", "tv", { online: [...room.listeners.values()].includes("tv") });
    });
    await stream.writeSSE({ event: "hello", data: JSON.stringify({ state: room.state, party: party.list() }) });
    if (role === "tv") send(room, "ctrl", "tv", { online: true });
    while (open) {
      await stream.sleep(20_000);
      if (open) await stream.writeSSE({ event: "ping", data: "{}" }).catch(() => (open = false));
    }
  });
});

/** Controle -> TV: tocar, pausar, pular, tom, voz, abrir música... */
remoteRoutes.post("/rooms/:code/command", async (c) => {
  const room = rooms.get(c.req.param("code"));
  if (!room) return c.json({ error: "sala não encontrada" }, 404);
  const cmd = await body<Record<string, unknown>>(c);
  if (typeof cmd.type !== "string") return c.json({ error: "comando inválido" }, 400);
  send(room, "tv", "command", { ...cmd, from: c.get("user").username });
  return c.json({ ok: true, tv_online: [...room.listeners.values()].includes("tv") });
});

/** TV -> controles: o que está tocando agora. */
remoteRoutes.post("/rooms/:code/state", async (c) => {
  const room = rooms.get(c.req.param("code"));
  if (!room) return c.json({ error: "sala não encontrada" }, 404);
  room.state = await body<Record<string, unknown>>(c);
  send(room, "ctrl", "state", room.state);
  return c.json({ ok: true });
});
