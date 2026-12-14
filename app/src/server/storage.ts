import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, rename, rm, stat, statfs } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Context } from "hono";
import { config } from "./config.ts";

const ID_RE = /^[0-9a-f-]{36}$/;

export function songDir(id: string): string {
  if (!ID_RE.test(id)) throw new Error("id inválido");
  return path.join(config.dataDir, "songs", id);
}
export const originalPath = (id: string, ext = "mp3") => path.join(songDir(id), `original.${ext}`);
export const coverPath = (id: string) => path.join(songDir(id), "cover.jpg");
export const stemPath = (id: string, stem: string) => path.join(songDir(id), "stems", `${stem}.mp3`);

// ---------- Formatos aceitos ----------

/** Formatos de áudio aceitos no envio, reconhecidos pelo conteúdo (não pelo nome do arquivo). */
export const AUDIO_FORMATS = ["mp3", "flac", "wav", "m4a", "ogg", "aac"] as const;
export type AudioFormat = (typeof AUDIO_FORMATS)[number];

const MIME: Record<string, string> = {
  mp3: "audio/mpeg",
  flac: "audio/flac",
  wav: "audio/wav",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  aac: "audio/aac",
  webm: "audio/webm",
  opus: "audio/ogg",
};

/** Descobre o formato pelos primeiros bytes; null = não é um áudio que a gente aceita. */
export function sniffAudio(head: Uint8Array): AudioFormat | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...head.subarray(from, to));
  if (head.length < 12) return null;
  if (ascii(0, 3) === "ID3") return "mp3";
  if (ascii(0, 4) === "fLaC") return "flac";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE") return "wav";
  if (ascii(4, 8) === "ftyp") return "m4a";
  if (ascii(0, 4) === "OggS") return "ogg";
  if (head[0] === 0xff && (head[1] & 0xf6) === 0xf0) return "aac"; // ADTS (layer = 00)
  if (head[0] === 0xff && (head[1] & 0xe0) === 0xe0 && ((head[1] >> 1) & 0x3) !== 0) return "mp3"; // frame MPEG sem ID3
  return null;
}

// ---------- Gravação ----------

export async function saveStream(file: string, body: ReadableStream<Uint8Array>) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.part`;
  await pipeline(Readable.fromWeb(body as import("node:stream/web").ReadableStream), createWriteStream(tmp));
  await rename(tmp, file);
}

/** Grava num arquivo temporário calculando o SHA-256 (para achar músicas repetidas). */
export async function saveTempHashed(body: ReadableStream<Uint8Array>): Promise<{ tmp: string; hash: string; bytes: number }> {
  const dir = path.join(config.dataDir, "tmp");
  await mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `${Date.now()}-${Math.random().toString(36).slice(2)}.part`);
  const hash = createHash("sha256");
  let bytes = 0;
  const tap = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      hash.update(chunk);
      bytes += chunk.length;
      cb(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(body as import("node:stream/web").ReadableStream), tap, createWriteStream(tmp));
  return { tmp, hash: hash.digest("hex"), bytes };
}

export async function moveInto(tmp: string, file: string) {
  await mkdir(path.dirname(file), { recursive: true });
  await rename(tmp, file);
}

export async function removeFile(file: string) {
  await rm(file, { force: true });
}

export async function removeSongFiles(id: string) {
  await rm(songDir(id), { recursive: true, force: true });
}

/** Espaço ocupado pela pasta da música (original, capa e faixas). */
export async function songBytes(id: string): Promise<number> {
  let total = 0;
  const walk = async (dir: string) => {
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else total += (await stat(p).catch(() => ({ size: 0 }))).size;
    }
  };
  await walk(songDir(id));
  return total;
}

export async function hashFile(file: string): Promise<string | null> {
  try {
    const hash = createHash("sha256");
    await pipeline(createReadStream(file), hash);
    return hash.digest("hex");
  } catch {
    return null;
  }
}

export async function diskInfo(): Promise<{ free: number; total: number } | null> {
  try {
    const s = await statfs(config.dataDir);
    return { free: s.bavail * s.bsize, total: s.blocks * s.bsize };
  } catch {
    return null;
  }
}

// ---------- Leitura ----------

/** Serve um arquivo de áudio com suporte a Range (o player toca enquanto baixa e consegue pular). */
export async function serveAudio(c: Context, file: string, downloadName?: string): Promise<Response> {
  let size: number;
  try {
    size = (await stat(file)).size;
  } catch {
    return c.json({ error: "arquivo não encontrado" }, 404);
  }

  const headers: Record<string, string> = {
    "content-type": MIME[path.extname(file).slice(1)] ?? "application/octet-stream",
    "accept-ranges": "bytes",
    "cache-control": "private, max-age=86400",
  };
  if (downloadName) {
    headers["content-disposition"] = `attachment; filename="${downloadName.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "'")}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`;
  }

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
