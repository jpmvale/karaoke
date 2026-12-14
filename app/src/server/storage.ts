import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Context } from "hono";
import { config } from "./config.ts";

const ID_RE = /^[0-9a-f-]{36}$/;

export function songDir(id: string): string {
  if (!ID_RE.test(id)) throw new Error("id inválido");
  return path.join(config.dataDir, "songs", id);
}
export const originalPath = (id: string) => path.join(songDir(id), "original.mp3");
export const coverPath = (id: string) => path.join(songDir(id), "cover.jpg");
export const stemPath = (id: string, stem: string) => path.join(songDir(id), "stems", `${stem}.mp3`);

export async function saveStream(file: string, body: ReadableStream<Uint8Array>) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.part`;
  await pipeline(Readable.fromWeb(body as import("node:stream/web").ReadableStream), createWriteStream(tmp));
  await rename(tmp, file);
}

export async function removeSongFiles(id: string) {
  await rm(songDir(id), { recursive: true, force: true });
}

/** Serve um arquivo de áudio com suporte a Range (necessário para busca no player). */
export async function serveAudio(c: Context, file: string): Promise<Response> {
  let size: number;
  try {
    size = (await stat(file)).size;
  } catch {
    return c.json({ error: "arquivo não encontrado" }, 404);
  }

  const headers: Record<string, string> = {
    "content-type": "audio/mpeg",
    "accept-ranges": "bytes",
    "cache-control": "private, max-age=86400",
  };

  const range = c.req.header("range")?.match(/^bytes=(\d*)-(\d*)$/);
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : size - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : size - 1;
    start = Math.max(0, start);
    end = Math.min(end, size - 1);
    if (start > end) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    headers["content-range"] = `bytes ${start}-${end}/${size}`;
    headers["content-length"] = String(end - start + 1);
    return new Response(Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream, { status: 206, headers });
  }

  headers["content-length"] = String(size);
  return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, { headers });
}

export async function serveImage(c: Context, file: string): Promise<Response> {
  try {
    const { size } = await stat(file);
    return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, {
      headers: { "content-type": "image/jpeg", "content-length": String(size), "cache-control": "private, max-age=86400" },
    });
  } catch {
    return c.json({ error: "sem capa" }, 404);
  }
}
