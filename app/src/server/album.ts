/**
 * Dados do álbum de cada música (nome, ano e capa), buscados como as letras:
 * 1) MusicBrainz (base aberta, fonte original) + Cover Art Archive para a capa;
 * 2) iTunes Search API como reserva, quando o MusicBrainz não acha nada ou não tem capa.
 *
 * As buscas rodam em fila, uma por vez, respeitando o limite do MusicBrainz (1 req/s).
 */
import { writeFile } from "node:fs/promises";
import { songs } from "./db.ts";
import { coverPath } from "./storage.ts";

const UA = "karaoke-pessoal/0.1 (app de karaoke self-hosted)";
const TIMEOUT_MS = 15_000;

export interface AlbumInfo {
  album: string | null;
  year: number | null;
  coverUrl: string | null;
  source: "musicbrainz" | "itunes";
  /** O melhor lançamento achado não é um álbum de estúdio oficial: vale mais o do iTunes, se houver. */
  weak?: boolean;
}

// ---------------- utilidades ----------------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Normaliza para comparar: minúsculas, sem acento, sem "(Ao Vivo)", "- Remastered" etc. */
export function norm(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&|\band\b|\by\b/g, " e ") // "Chitãozinho & Xororó" = "Chitãozinho e Xororó"
    .replace(/\s*[([].*?[)\]]\s*/g, " ")
    .replace(/\s+-\s+.*$/, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function similar(a: string, b: string): boolean {
  const x = norm(a);
  const y = norm(b);
  return !!x && !!y && (x === y || x.includes(y) || y.includes(x));
}

async function getJson<T>(url: string): Promise<T | null> {
  const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${new URL(url).host} respondeu ${res.status}`);
  return (await res.json()) as T;
}

const yearOf = (date?: string | null) => (date && /^\d{4}/.test(date) ? Number(date.slice(0, 4)) : null);

// ---------------- MusicBrainz ----------------

export interface MbRelease {
  id: string;
  title: string;
  status?: string;
  date?: string;
  "release-group"?: { id: string; "primary-type"?: string; "secondary-types"?: string[] };
}
export interface MbRecording {
  id: string;
  title: string;
  score?: number;
  length?: number;
  "artist-credit"?: { name: string }[];
  releases?: MbRelease[];
}

let lastMbCall = 0;
async function mb<T>(url: string): Promise<T | null> {
  // O MusicBrainz responde 503 com frequência quando o servidor dele está cheio ("currently busy"):
  // tenta de novo algumas vezes, esperando cada vez mais.
  for (let attempt = 0; ; attempt++) {
    const wait = lastMbCall + 1100 - Date.now();
    if (wait > 0) await sleep(wait);
    lastMbCall = Date.now();
    try {
      return await getJson<T>(url);
    } catch (e) {
      if (attempt >= 4 || !/respondeu 503/.test((e as Error).message)) throw e;
      await sleep(1500 * (attempt + 1));
    }
  }
}

/** Pontua um lançamento: álbum oficial de estúdio, mais antigo, é o "original". */
function releaseScore(r: MbRelease): number {
  const rg = r["release-group"];
  let s = 0;
  if (r.status === "Official") s += 40;
  if (rg?.["primary-type"] === "Album") s += 30;
  else if (rg?.["primary-type"] === "EP") s += 15;
  else if (rg?.["primary-type"] === "Single") s += 10;
  const secondary = rg?.["secondary-types"] ?? [];
  if (secondary.includes("Compilation")) s -= 35;
  if (secondary.includes("Live")) s -= 20;
  if (secondary.length === 0) s += 5;
  const y = yearOf(r.date);
  if (y) s += Math.max(0, 20 - (y - 1950) / 4); // prefere o lançamento mais antigo
  return s;
}

/** Álbum de estúdio oficial: singles, EPs, ao vivo e coletâneas costumam ter outra capa. */
function isStudioAlbum(r: MbRelease): boolean {
  const rg = r["release-group"];
  return r.status === "Official" && rg?.["primary-type"] === "Album" && !(rg["secondary-types"] ?? []).length;
}

/** O álbum de estúdio com mais edições entre as gravações achadas (empate: o mais antigo), com o ano da primeira edição. */
export function pickStudioAlbum(recs: MbRecording[]): { rel: MbRelease; year: number | null } | null {
  const groups = new Map<string, { rel: MbRelease; year: number | null; editions: number }>();
  for (const rel of recs.flatMap((r) => r.releases ?? [])) {
    const id = rel["release-group"]?.id;
    if (!id || !isStudioAlbum(rel)) continue;
    const year = yearOf(rel.date);
    const g = groups.get(id);
    if (!g) groups.set(id, { rel, year, editions: 1 });
    else {
      g.editions++;
      if (year && (!g.year || year < g.year)) Object.assign(g, { rel, year });
    }
  }
  // Contar as edições descarta discos soltos que trazem a faixa como bônus ou por erro de cadastro.
  return [...groups.values()].sort((x, y) => y.editions - x.editions || (x.year ?? 9999) - (y.year ?? 9999))[0] ?? null;
}

async function searchRecordings(artist: string, title: string, duration: number | null, filter: string, limit: number): Promise<MbRecording[]> {
  const esc = (s: string) => s.replace(/["\\]/g, " ");
  const q = (artist ? `recording:"${esc(title)}" AND artist:"${esc(artist)}"` : `recording:"${esc(title)}"`) + filter;
  const data = await mb<{ recordings: MbRecording[] }>(
    `https://musicbrainz.org/ws/2/recording?fmt=json&limit=${limit}&query=${encodeURIComponent(q)}`,
  );
  return (data?.recordings ?? []).filter(
    (r) =>
      (r.score ?? 0) >= 70 &&
      similar(r.title, title) &&
      (!artist || (r["artist-credit"] ?? []).some((a) => similar(a.name, artist))) &&
      // Duração parecida (±15s) quando as duas são conhecidas: evita versões ao vivo/remix.
      (!duration || !r.length || Math.abs(r.length / 1000 - duration) <= 15),
  );
}

async function fromMusicBrainz(artist: string, title: string, duration: number | null): Promise<AlbumInfo | null> {
  // Primeiro só álbuns oficiais: em músicas famosas, centenas de gravações ao vivo empurram a de estúdio para fora da busca geral.
  const studio = pickStudioAlbum(
    await searchRecordings(artist, title, duration, " AND status:official AND primarytype:album AND NOT comment:live", 100),
  );
  if (studio) return { album: studio.rel.title, year: studio.year, coverUrl: await releaseCover(studio.rel), source: "musicbrainz" };

  // Sem álbum de estúdio: o melhor lançamento que houver (single, EP, ao vivo, coletânea), que perde para o do iTunes.
  let best: { rel: MbRelease; score: number } | null = null;
  for (const rec of await searchRecordings(artist, title, duration, "", 25)) {
    for (const rel of rec.releases ?? []) {
      const score = releaseScore(rel);
      if (!best || score > best.score) best = { rel, score };
    }
  }
  if (!best) return null;
  const { rel } = best;
  return { album: rel.title, year: yearOf(rel.date), coverUrl: await releaseCover(rel), source: "musicbrainz", weak: !isStudioAlbum(rel) };
}

/** A capa do release-group vale para qualquer edição do álbum; o release específico é a reserva. */
async function releaseCover(rel: MbRelease): Promise<string | null> {
  const rgId = rel["release-group"]?.id;
  return (rgId && (await coverArt(`release-group/${rgId}`))) || (await coverArt(`release/${rel.id}`));
}

async function coverArt(path: string): Promise<string | null> {
  const url = `https://coverartarchive.org/${path}/front-500`;
  try {
    const res = await fetch(url, { method: "HEAD", headers: { "User-Agent": UA }, redirect: "follow", signal: AbortSignal.timeout(TIMEOUT_MS) });
    return res.ok ? url : null;
  } catch {
    return null;
  }
}

// ---------------- iTunes ----------------

interface ItunesTrack {
  trackName: string;
  artistName: string;
  collectionName?: string;
  releaseDate?: string;
  artworkUrl100?: string;
  trackTimeMillis?: number;
}

async function fromItunes(artist: string, title: string, duration: number | null): Promise<AlbumInfo | null> {
  for (const country of ["BR", "US"]) {
    const term = encodeURIComponent(`${artist} ${title}`.trim());
    const data = await getJson<{ results: ItunesTrack[] }>(
      `https://itunes.apple.com/search?media=music&entity=song&limit=25&country=${country}&term=${term}`,
    );
    const hits = (data?.results ?? []).filter(
      (t) => similar(t.trackName, title) && (!artist || similar(t.artistName, artist)) && t.collectionName,
    );
    if (!hits.length) continue;
    const coll = (t: ItunesTrack) => t.collectionName ?? "";
    const score = (t: ItunesTrack) =>
      (/(ao vivo|live|ac[uú]stico|remix|karaoke)/i.test(coll(t)) ? 100 : 0) +
      // Coletâneas têm a mesma faixa e a mesma data do álbum original: precisam perder para ele.
      (/(greatest hits|best of|the essential|collection|album classics|selected works|anthology|grandes sucessos|obras[- ]primas|s[ée]rie|hits)/i.test(coll(t)) ? 50 : 0) +
      // Single e EP têm capa própria; trilha de filme e disco só com o nome do artista perdem para o álbum da música.
      (/\s-\ssingle$/i.test(coll(t)) ? 20 : /\s-\sep$/i.test(coll(t)) ? 3 : 0) +
      (/(soundtrack|trilha sonora)/i.test(coll(t)) || (artist && norm(coll(t)) === norm(t.artistName)) ? 10 : 0) +
      (/(deluxe|edition|edi[çc][ãa]o|anniversary|remaster)/i.test(coll(t)) ? 5 : 0) +
      // Diferença de duração só conta acima de 3s: masters diferentes variam frações de segundo.
      (duration && t.trackTimeMillis ? Math.max(0, Math.abs(t.trackTimeMillis / 1000 - duration) - 3) : 0) +
      (yearOf(t.releaseDate) ?? 2100) / 100; // empate: o mais antigo
    const t = hits.sort((a, b) => score(a) - score(b))[0];
    return {
      album: (t.collectionName ?? "").replace(/\s+-\s+(Single|EP)$/i, "") || null,
      year: yearOf(t.releaseDate),
      coverUrl: t.artworkUrl100?.replace(/\/\d+x\d+bb\./, "/600x600bb.") ?? null,
      source: "itunes",
    };
  }
  return null;
}

// ---------------- orquestração ----------------

export async function findAlbum(artist: string, title: string, duration: number | null): Promise<AlbumInfo | null> {
  let mbInfo: AlbumInfo | null = null;
  let mbError: Error | null = null;
  try {
    mbInfo = await fromMusicBrainz(artist, title, duration);
  } catch (e) {
    mbError = e as Error;
    console.warn("[álbum] MusicBrainz falhou:", mbError.message);
  }
  if (mbInfo?.coverUrl && !mbInfo.weak) return mbInfo;

  let itInfo: AlbumInfo | null = null;
  try {
    itInfo = await fromItunes(artist, title, duration);
  } catch (e) {
    console.warn("[álbum] iTunes falhou:", (e as Error).message);
    // As duas fontes falharam (rede fora?): sobe o erro para a música continuar pendente.
    if (mbError) throw e;
  }
  // MusicBrainz fora do ar e nada no iTunes não quer dizer que o álbum não existe: continua pendente.
  if (mbError && !itInfo) throw mbError;
  if (!mbInfo || (mbInfo.weak && itInfo)) return itInfo ?? mbInfo;
  // MusicBrainz achou o álbum mas sem capa: usa a capa do iTunes se for o mesmo álbum.
  if (itInfo?.coverUrl && mbInfo.album && itInfo.album && similar(itInfo.album, mbInfo.album)) {
    return { ...mbInfo, coverUrl: itInfo.coverUrl };
  }
  return mbInfo;
}

async function downloadCover(url: string, songId: string): Promise<boolean> {
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok || !res.headers.get("content-type")?.startsWith("image/")) return false;
    await writeFile(coverPath(songId), Buffer.from(await res.arrayBuffer()));
    return true;
  } catch {
    return false;
  }
}

const queue: string[] = [];
let running = false;

/** Coloca a música na fila de busca de álbum (idempotente). */
export function enqueueAlbumLookup(songId: string) {
  if (!queue.includes(songId)) queue.push(songId);
  void drain();
}

async function drain() {
  if (running) return;
  running = true;
  try {
    while (queue.length) {
      const id = queue.shift()!;
      const song = songs.get(id);
      if (!song) continue;
      try {
        const info = await findAlbum(song.artist, song.title, song.duration);
        const hasCover = info?.coverUrl ? await downloadCover(info.coverUrl, id) : false;
        songs.setAlbum(id, info ? { album: info.album, year: info.year, hasCover, source: info.source } : null);
        console.log(`[álbum] ${song.title}: ${info ? `${info.album ?? "?"} (${info.year ?? "?"}) via ${info.source}${hasCover ? " + capa" : ""}` : "não encontrado"}`);
      } catch (e) {
        // Falha de rede: deixa como pendente para tentar de novo na próxima subida.
        console.warn(`[álbum] ${song.title}: erro`, (e as Error).message);
      }
    }
  } finally {
    running = false;
  }
}

/** Na subida do servidor, busca o álbum das músicas que ainda não têm (músicas antigas, falhas de rede). */
export function backfillAlbums() {
  for (const id of songs.pendingAlbumLookups()) enqueueAlbumLookup(id);
}
