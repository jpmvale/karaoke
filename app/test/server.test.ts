/**
 * Testes do servidor: rodam a API de verdade (Hono + SQLite) num diretório temporário.
 * npm test
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, test } from "node:test";

const dir = mkdtempSync(path.join(tmpdir(), "karaoke-test-"));
process.env.DATA_DIR = dir;
process.env.SESSION_SECRET = "segredo-de-teste-1234567890";
process.env.WORKER_TOKEN = "token-do-worker";
process.env.ADMIN_PASSWORD = "senha-do-admin";
process.env.LRCLIB_URL = "http://127.0.0.1:9/api"; // sem rede nos testes
process.env.GUEST_REQUESTS_PER_IP_PER_HOUR = "2";
process.env.GUESTS_PER_IP_PER_HOUR = "3";

const { app } = await import("../src/server/app.ts");
const { db } = await import("../src/server/db.ts");
const { ensureAdmin } = await import("../src/server/auth.ts");
const { pickStudioAlbum } = await import("../src/server/album.ts");
const { sniffAudio } = await import("../src/server/storage.ts");
const { normalizeYoutubeUrl, guessFromTitle } = await import("../src/server/youtube.ts");
const { parseLrc, buildLrc, textLines } = await import("../src/client/lib/lrc.ts");

// MP3 mínimo: cabeçalho ID3 + bytes; o servidor só olha o começo do arquivo.
const mp3 = (seed: number) => new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0, seed, seed + 1, seed + 2, 1, 2, 3, 4, 5]);
const W = { Authorization: "Bearer token-do-worker", "content-type": "application/json" };

class Client {
  cookie = "";
  async req(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const init: RequestInit = { method, headers: { ...headers, cookie: this.cookie } };
    if (body instanceof FormData) init.body = body;
    else if (body !== undefined) {
      init.body = JSON.stringify(body);
      (init.headers as Record<string, string>)["content-type"] = "application/json";
    }
    const res = await app.request(url, init);
    const set = res.headers.get("set-cookie");
    if (set) this.cookie = set.split(";")[0];
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* corpo vazio */
    }
    return { status: res.status, json };
  }
  login(username: string, password: string) {
    return this.req("POST", "/api/login", { username, password });
  }
  upload(title: string, bytes: Uint8Array, name = "musica.mp3") {
    const f = new FormData();
    f.set("file", new File([bytes], name));
    f.set("title", title);
    f.set("artist", "Teste");
    return this.req("POST", "/api/songs", f);
  }
}

const admin = new Client();
const maria = new Client();
let mariaId = "";

before(async () => {
  await ensureAdmin();
  assert.equal((await admin.login("admin", "senha-do-admin")).status, 200);
});

after(() => {
  // O SQLite fica aberto até o processo sair; a pasta temporária é descartável.
});

describe("contas", () => {
  test("login errado é recusado", async () => {
    assert.equal((await new Client().login("admin", "errada")).status, 401);
  });

  test("conta criada pelo admin exige trocar a senha", async () => {
    const r = await admin.req("POST", "/api/admin/users", { username: "maria", password: "temporaria-1", role: "user" });
    assert.equal(r.status, 201);
    assert.equal(r.json.must_change_password, true);
    mariaId = r.json.id;
    await maria.login("maria", "temporaria-1");
    const blocked = await maria.req("GET", "/api/songs");
    assert.equal(blocked.status, 403);
    assert.equal(blocked.json.code, "must_change_password");
    const changed = await maria.req("POST", "/api/me/password", { current: "temporaria-1", next: "senha-da-maria" });
    assert.equal(changed.status, 200);
    assert.equal(changed.json.user.must_change_password, false);
    assert.equal((await maria.req("GET", "/api/songs")).status, 200);
  });

  test("quem não é admin não acessa a área do admin", async () => {
    assert.equal((await maria.req("GET", "/api/admin/users")).status, 403);
    assert.equal((await maria.req("PUT", "/api/admin/settings", { max_pending_per_user: 0 })).status, 403);
  });

  test("convite cria a conta uma única vez", async () => {
    const inv = await admin.req("POST", "/api/admin/invites", { role: "user", days: 3 });
    assert.equal(inv.status, 201);
    const guest = new Client();
    assert.equal((await guest.req("GET", `/api/invites/${inv.json.token}`)).json.valid, true);
    const ok = await guest.req("POST", `/api/invites/${inv.json.token}`, { username: "joana", password: "senha-da-joana" });
    assert.equal(ok.status, 201);
    assert.equal((await guest.req("GET", "/api/songs")).status, 200);
    const again = await new Client().req("POST", `/api/invites/${inv.json.token}`, { username: "outra", password: "senha-da-outra" });
    assert.equal(again.status, 404);
  });
});

describe("envio e fila", () => {
  let first = "";
  let second = "";

  test("recusa arquivo que não é áudio", async () => {
    const r = await maria.upload("Texto", new TextEncoder().encode("isto não é um mp3, é só texto qualquer"));
    assert.equal(r.status, 415);
  });

  test("aceita MP3 e detecta repetido pelo conteúdo", async () => {
    const r = await maria.upload("Primeira", mp3(1));
    assert.equal(r.status, 201);
    assert.equal(r.json.status, "queued");
    assert.equal(r.json.queue_position, 1);
    first = r.json.id;
    const dup = await admin.upload("Outro nome", mp3(1));
    assert.equal(dup.status, 409);
    assert.equal(dup.json.song_id, first);
  });

  test("limite de pedidos por pessoa", async () => {
    await admin.req("PUT", "/api/admin/settings", { max_pending_per_user: 2 });
    const r2 = await maria.upload("Segunda", mp3(2));
    assert.equal(r2.status, 201);
    second = r2.json.id;
    assert.equal((await maria.upload("Terceira", mp3(3))).status, 429);
    // O admin não tem limite.
    assert.equal((await admin.upload("Do admin", mp3(4))).status, 201);
    await admin.req("PUT", "/api/admin/settings", { max_pending_per_user: 5 });
  });

  test("admin passa uma música para a frente da fila", async () => {
    assert.equal((await maria.req("POST", `/api/songs/${second}/queue`, { action: "top" })).status, 403);
    assert.equal((await admin.req("POST", `/api/songs/${second}/queue`, { action: "top" })).status, 200);
    const s = await admin.req("GET", `/api/songs/${second}`);
    assert.equal(s.json.queue_position, 1);
  });

  test("worker pega a primeira da fila, informa a etapa e conclui", async () => {
    const claim = await app.request("/api/worker/claim", { method: "POST", headers: W, body: JSON.stringify({ worker_id: "pc-teste", gpu: "RTX" }) });
    const job = await claim.json();
    assert.equal(job.id, second);
    assert.equal(job.original_ext, "mp3");
    await app.request("/api/worker/heartbeat", { method: "POST", headers: W, body: JSON.stringify({ worker_id: "pc-teste", current_song_id: second, stage: "voice" }) });
    const busy = await maria.req("GET", `/api/songs/${second}`);
    assert.equal(busy.json.status, "processing");
    assert.equal(busy.json.stage, "voice");
    assert.ok(busy.json.progress > 0);

    const original = await app.request(`/api/worker/jobs/${second}/original`, { headers: W });
    assert.deepEqual(new Uint8Array(await original.arrayBuffer()), mp3(2));
    for (const stem of ["vocals", "instrumental"]) {
      const r = await app.request(`/api/worker/jobs/${second}/stems/${stem}`, { method: "PUT", headers: { Authorization: W.Authorization }, body: mp3(9) });
      assert.equal(r.status, 200);
    }
    await app.request(`/api/worker/jobs/${second}/complete`, { method: "POST", headers: W, body: JSON.stringify({ stems: ["vocals", "instrumental"], duration: 200, worker_id: "pc-teste" }) });
    const done = await maria.req("GET", `/api/songs/${second}`);
    assert.equal(done.json.status, "done");
    assert.deepEqual(done.json.stems, ["vocals", "instrumental"]);
    assert.ok(done.json.bytes > 0);

    const status = await maria.req("GET", "/api/status");
    assert.equal(status.json.worker.online, true);
    assert.equal(status.json.worker.workers[0].id, "pc-teste");
  });

  test("token do worker errado é recusado", async () => {
    const r = await app.request("/api/worker/claim", { method: "POST", headers: { Authorization: "Bearer errado" } });
    assert.equal(r.status, 401);
  });

  test("download da faixa vem com nome de arquivo", async () => {
    const res = await app.request(`/api/songs/${second}/stems/instrumental?download=1`, { headers: { cookie: maria.cookie } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-disposition") ?? "", /Teste - Segunda \(Sem voz\)\.mp3/);
  });

  test("só quem pediu ou o admin apaga; música separando só o admin cancela", async () => {
    const other = new Client();
    await other.login("joana", "senha-da-joana");
    assert.equal((await other.req("DELETE", `/api/songs/${first}`)).status, 403);
    const claim = await app.request("/api/worker/claim", { method: "POST", headers: W, body: "{}" });
    const job = await claim.json();
    assert.equal(job.id, first);
    assert.equal((await maria.req("DELETE", `/api/songs/${first}`)).status, 409);
    assert.equal((await admin.req("DELETE", `/api/songs/${first}`)).status, 200);
    const hb = await app.request("/api/worker/heartbeat", { method: "POST", headers: W, body: JSON.stringify({ current_song_id: first }) });
    assert.equal((await hb.json()).cancelled, true);
  });
});

describe("letra, favoritos, festa", () => {
  let id = "";
  before(async () => {
    id = (await maria.req("GET", "/api/songs")).json.find((s: { status: string }) => s.status === "done").id;
  });

  test("letra colada com tempos fica sincronizada e o ajuste vale para todos", async () => {
    const r = await maria.req("PUT", `/api/songs/${id}/lyrics`, { text: "[00:01.00] Olá\n[00:03.50] Mundo" });
    assert.equal(r.status, 200);
    assert.equal(r.json.status, "manual");
    assert.ok(r.json.synced);
    await maria.req("PUT", `/api/songs/${id}/lyrics/offset`, { offset: 0.4 });
    const seen = await admin.req("GET", `/api/songs/${id}/lyrics`);
    assert.equal(seen.json.offset, 0.4);
    assert.equal(seen.json.plain, "Olá\nMundo");
  });

  test("favorito é por pessoa", async () => {
    await maria.req("PUT", `/api/songs/${id}/favorite`, { on: true });
    assert.equal((await maria.req("GET", `/api/songs/${id}`)).json.favorite, true);
    assert.equal((await admin.req("GET", `/api/songs/${id}`)).json.favorite, false);
  });

  test("histórico conta as vezes cantadas", async () => {
    await maria.req("POST", `/api/songs/${id}/play`, { singer: "Ana" });
    assert.equal((await admin.req("GET", `/api/songs/${id}`)).json.plays, 1);
    const h = await admin.req("GET", "/api/history");
    assert.equal(h.json[0].singer, "Ana");
  });

  test("fila da festa: adiciona, reordena e remove", async () => {
    await maria.req("POST", "/api/party", { song_id: id, singer: "Ana" });
    const list = (await admin.req("POST", "/api/party", { song_id: id, singer: "Bia" })).json;
    assert.deepEqual(list.map((e: { singer: string }) => e.singer), ["Ana", "Bia"]);
    const re = await admin.req("PUT", "/api/party/order", { ids: [list[1].id, list[0].id] });
    assert.deepEqual(re.json.map((e: { singer: string }) => e.singer), ["Bia", "Ana"]);
    const rm = await admin.req("DELETE", `/api/party/${list[1].id}`);
    assert.equal(rm.json.length, 1);
  });

  test("playlist só o dono muda", async () => {
    const p = await maria.req("POST", "/api/playlists", { name: "Minhas", song_id: id });
    assert.deepEqual(p.json.song_ids, [id]);
    const other = new Client();
    await other.login("joana", "senha-da-joana");
    assert.equal((await other.req("DELETE", `/api/playlists/${p.json.id}`)).status, 403);
    assert.equal((await maria.req("DELETE", `/api/playlists/${p.json.id}/songs/${id}`)).json.song_ids.length, 0);
  });

  test("lista de desejos é atendida pelo envio", async () => {
    const w = await maria.req("POST", "/api/wishes", { title: "Desejada", artist: "Alguém" });
    const f = new FormData();
    f.set("file", new File([mp3(7)], "x.mp3"));
    f.set("title", "Desejada");
    f.set("wish_id", w.json.id);
    const up = await admin.req("POST", "/api/songs", f);
    const list = (await maria.req("GET", "/api/wishes")).json;
    assert.equal(list.find((x: { id: string }) => x.id === w.json.id).song_id, up.json.id);
  });
});

describe("YouTube", () => {
  test("normaliza os formatos de link", () => {
    const id = "dQw4w9WgXcQ";
    for (const u of [`https://youtu.be/${id}`, `https://www.youtube.com/watch?v=${id}&t=10`, `https://m.youtube.com/watch?v=${id}`, `https://music.youtube.com/watch?v=${id}`, `https://youtube.com/shorts/${id}`]) {
      assert.equal(normalizeYoutubeUrl(u), `https://www.youtube.com/watch?v=${id}`);
    }
    assert.equal(normalizeYoutubeUrl("https://vimeo.com/123"), null);
    assert.equal(normalizeYoutubeUrl("não é link"), null);
  });

  test("adivinha artista e título", () => {
    assert.deepEqual(guessFromTitle("Legião Urbana - Tempo Perdido (Official Video)", "LegiaoVEVO"), { artist: "Legião Urbana", title: "Tempo Perdido" });
    assert.deepEqual(guessFromTitle("Tempo Perdido", "Legião Urbana - Topic"), { artist: "Legião Urbana", title: "Tempo Perdido" });
  });

  test("pedido por link entra na fila e o worker recebe o link", async () => {
    const r = await maria.req("POST", "/api/songs/youtube", { url: "https://youtu.be/dQw4w9WgXcQ", title: "Never", artist: "Rick", mode: "karaoke" });
    assert.equal(r.status, 201);
    const dup = await admin.req("POST", "/api/songs/youtube", { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", title: "x" });
    assert.equal(dup.status, 409);
    // Esvazia a fila até chegar no pedido do YouTube (há outros na frente).
    let job: { id: string; source_url: string | null; original_url: string };
    do job = await (await app.request("/api/worker/claim", { method: "POST", headers: W, body: "{}" })).json();
    while (job.id !== r.json.id);
    assert.equal(job.source_url, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    assert.equal(job.original_url, "");
  });
});

describe("álbum da música", () => {
  const rel = (id: string, group: string, date: string, type = "Album", secondary: string[] = [], status = "Official") => ({
    id, title: group, date, status, "release-group": { id: group, "primary-type": type, "secondary-types": secondary },
  });
  const recs = (...releases: ReturnType<typeof rel>[]) => [{ id: "r", title: "x", releases }];

  test("prefere o álbum de estúdio com mais edições e usa o ano da primeira", () => {
    const got = pickStudioAlbum(recs(rel("a", "Bônus", "1980"), rel("b", "Original", "2011"), rel("c", "Original", "1991"), rel("d", "Original", "")));
    assert.equal(got?.rel.title, "Original");
    assert.equal(got?.year, 1991);
  });

  test("ignora single, ao vivo, coletânea e não oficial", () => {
    assert.equal(
      pickStudioAlbum(recs(rel("a", "S", "1982", "Single"), rel("b", "L", "1985", "Album", ["Live"]), rel("c", "C", "1990", "Album", ["Compilation"]), rel("d", "B", "1983", "Album", [], "Bootleg"))),
      null,
    );
  });
});

describe("importação de biblioteca", () => {
  const id = "11111111-2222-3333-4444-555555555555";
  const imp = (method: string, url: string, body?: BodyInit, json = false) =>
    app.request(`/api/worker/import${url}`, {
      method,
      body,
      headers: { Authorization: "Bearer token-do-worker", ...(json ? { "content-type": "application/json" } : {}) },
    });

  test("exige o token do worker", async () => {
    const r = await app.request("/api/worker/import/songs", { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
    assert.equal(r.status, 401);
  });

  test("cria a música com letra e arquivos, e é idempotente", async () => {
    const song = { id, title: "Importada", artist: "Origem", mode: "karaoke", status: "done", stems: '["vocals","instrumental"]', requested_by: "id-de-outra-instalacao", coluna_que_nao_existe: 1 };
    const lyrics = { song_id: id, status: "manual", synced: "[00:01.00]oi", plain: "oi" };
    let r = await imp("POST", "/songs", JSON.stringify({ song, lyrics }), true);
    assert.equal(r.status, 200);
    assert.equal((await r.json()).created, true);
    for (const name of ["original.mp3", "stems/vocals.mp3", "stems/instrumental.mp3"]) {
      assert.equal((await imp("PUT", `/songs/${id}/files/${name}`, mp3(9))).status, 200, name);
    }
    assert.equal((await imp("PUT", `/songs/${id}/files/karaoke.db`, mp3(9))).status, 400);
    assert.equal((await imp("POST", `/songs/${id}/done`)).status, 200);
    r = await imp("POST", "/songs", JSON.stringify({ song, lyrics }), true);
    assert.equal((await r.json()).created, false);

    const got = await admin.req("GET", `/api/songs/${id}`);
    assert.equal(got.json.title, "Importada");
    assert.equal(got.json.requested_by, "admin");
    assert.ok(got.json.bytes > 0);
    assert.equal((await admin.req("GET", `/api/songs/${id}/lyrics`)).json.plain, "oi");
  });
});

describe("saúde e backup", () => {
  const worker = async () => {
    const r = await app.request("/api/health/worker");
    return { code: r.status, ...((await r.json()) as { status: string; worker: string; pending: number }) };
  };
  const beat = (current_song_id: string | null = null) =>
    app.request("/api/worker/heartbeat", { method: "POST", headers: W, body: JSON.stringify({ worker_id: "pc-teste", current_song_id }) });
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const clear = () => {
    db.exec("DELETE FROM songs; DELETE FROM workers;");
  };
  const song = (status: string, minutesAgo: number) => {
    const id = randomUUID();
    db.prepare(
      `INSERT INTO songs (id, title, mode, status, created_at, queue_order, started_at, finished_at) VALUES (?, 'x', 'karaoke', ?, ?, ?, ?, ?)`,
    ).run(
      id, status, ago(minutesAgo), Date.now() - minutesAgo * 60_000, status === "queued" ? null : ago(minutesAgo), status === "done" ? ago(minutesAgo) : null,
    );
    return id;
  };

  test("backup do banco sai íntegro com o servidor no ar e acusa arquivo faltando", async () => {
    const dest = path.join(dir, "copia.db");
    const run = () => spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "src/server/backup-db.ts", dest], { env: { ...process.env, DATA_DIR: dir }, encoding: "utf8" });
    const r = run();
    assert.equal(r.status, 0, r.stderr);
    const total = (db.prepare("SELECT COUNT(*) AS n FROM songs").get() as { n: number }).n;
    assert.match(r.stdout, new RegExp(`^banco copiado: ${total} músicas, \\d+ contas, 0 arquivos faltando`));
    const copy = new DatabaseSync(dest, { readOnly: true });
    assert.equal((copy.prepare("SELECT COUNT(*) AS n FROM songs").get() as { n: number }).n, total);
    copy.close();
    const { id } = db.prepare("SELECT id FROM songs WHERE status = 'done' LIMIT 1").get() as { id: string };
    rmSync(path.join(dir, "songs", id, "stems", "vocals.mp3"));
    assert.match(run().stdout, /1 arquivos faltando/);
  });

  test("site responde a saúde com a versão", async () => {
    const r = await app.request("/api/health");
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { status: "ok", problems: [], version: "dev" });
  });

  test("PC desligado é normal, mesmo com música esperando há dias", async () => {
    clear();
    song("queued", 3 * 24 * 60);
    assert.deepEqual(await worker(), { code: 200, status: "ok", worker: "desligado", pending: 1, last_seen: null });
  });

  test("PC que acabou de ligar tem tempo de pegar a fila; depois de 10 min sem pegar, alerta", async () => {
    clear();
    song("queued", 3 * 24 * 60);
    await beat();
    assert.equal((await worker()).worker, "livre");
    db.exec(`UPDATE workers SET online_since = '${ago(11)}'`);
    await beat(); // continua ligado: não reinicia a contagem
    assert.deepEqual([(await worker()).code, (await worker()).worker], [503, "parado"]);
    db.exec(`UPDATE workers SET last_seen = '${ago(5)}'`);
    assert.equal((await worker()).worker, "desligado");
    await beat(); // voltou: a contagem recomeça
    assert.equal((await worker()).worker, "livre");
  });

  test("separação que não termina e erros seguidos alertam; um acerto limpa", async () => {
    clear();
    await beat();
    db.exec(`UPDATE workers SET online_since = '${ago(300)}'`);
    const id = song("processing", 20);
    assert.deepEqual([(await worker()).code, (await worker()).worker], [200, "separando"]);
    db.prepare("UPDATE songs SET started_at = ? WHERE id = ?").run(ago(61), id);
    assert.deepEqual([(await worker()).code, (await worker()).worker], [503, "travado"]);
    clear();
    await beat();
    for (const m of [30, 20, 10]) song("error", m);
    assert.deepEqual([(await worker()).code, (await worker()).worker], [503, "falhando"]);
    song("done", 5);
    assert.equal((await worker()).worker, "livre");
  });
});

describe("utilitários", () => {
  test("reconhece formatos de áudio pelo conteúdo", () => {
    const b = (s: string, pad = 16) => {
      const u = new Uint8Array(pad);
      u.set(new TextEncoder().encode(s));
      return u;
    };
    assert.equal(sniffAudio(b("ID3")), "mp3");
    assert.equal(sniffAudio(b("fLaC")), "flac");
    assert.equal(sniffAudio(b("RIFF\0\0\0\0WAVE")), "wav");
    assert.equal(sniffAudio(b("\0\0\0\x20ftypM4A ")), "m4a");
    assert.equal(sniffAudio(b("OggS")), "ogg");
    assert.equal(sniffAudio(new Uint8Array([0xff, 0xfb, 0x90, 0x64, 0, 0, 0, 0, 0, 0, 0, 0])), "mp3");
    assert.equal(sniffAudio(b("<html>")), null);
  });

  test("LRC montado na sincronização volta igual", () => {
    const lines = textLines("[00:01.00] a\n\nb\n  c  ");
    assert.deepEqual(lines, ["a", "b", "c"]);
    const lrc = buildLrc(lines, [1.5, null, 75.25], 80);
    assert.deepEqual(parseLrc(lrc), [
      { time: 1.5, text: "a" },
      { time: 75.25, text: "c" },
      { time: 80, text: "" },
    ]);
  });

  test("README não ficou para trás nas variáveis do worker", () => {
    const env = readFileSync(new URL("../../worker/.env.example", import.meta.url), "utf8");
    for (const k of ["BACKING_MODEL", "AUTO_UPDATE", "WORKER_TOKEN"]) assert.ok(env.includes(k), k);
  });
});

describe("site aberto (visitantes)", () => {
  test("sem sessão dá para ver a biblioteca, mas não mudar nada", async () => {
    const anon = new Client();
    assert.equal((await anon.req("GET", "/api/songs")).status, 200);
    assert.equal((await anon.req("GET", "/api/status")).status, 200);
    assert.equal((await anon.upload("Sem sessão", mp3(200))).status, 401);
  });

  test("abrir o site cria um visitante que pede músicas, com limite por IP", async () => {
    const v = new Client();
    const me = await v.req("GET", "/api/me");
    assert.equal(me.json.user.guest, true);
    assert.match(me.json.user.username, /^visitante-/);
    assert.ok(v.cookie, "visitante ganha cookie de sessão");
    // Visitante não entra pelo login nem aparece na lista de contas.
    assert.equal((await new Client().login(me.json.user.username, "guest")).status, 401);
    assert.ok(!(await admin.req("GET", "/api/admin/users")).json.some((u: { guest: boolean }) => u.guest));
    assert.equal((await v.req("GET", "/api/admin/users")).status, 403);

    const a = await v.upload("Do visitante 1", mp3(210));
    assert.equal(a.status, 201);
    assert.equal(a.json.requested_by_id, me.json.user.id);
    assert.equal((await v.upload("Do visitante 2", mp3(211))).status, 201);
    // Outro navegador no mesmo IP divide o mesmo limite.
    const v2 = new Client();
    await v2.req("GET", "/api/me");
    const blocked = await v2.upload("Do visitante 3", mp3(212));
    assert.equal(blocked.status, 429);
    assert.match(blocked.json.error, /última hora/);
    // Conta com senha não entra nesse limite.
    assert.equal((await admin.upload("Do admin depois dos visitantes", mp3(213))).status, 201);

    // Letra das músicas dos outros fica fora do alcance do visitante.
    assert.equal((await v.req("PUT", `/api/songs/${a.json.id}/lyrics`, { text: "[00:01.00] Minha" })).status, 200);
    const adminSong = (await admin.req("GET", "/api/songs")).json.find((s: { title: string }) => s.title === "Do admin depois dos visitantes");
    assert.equal((await v.req("PUT", `/api/songs/${adminSong.id}/lyrics`, { text: "[00:01.00] Vandalismo" })).status, 403);
    assert.equal((await v.req("DELETE", `/api/songs/${adminSong.id}`)).status, 403);
    for (const id of [a.json.id, adminSong.id]) await admin.req("DELETE", `/api/songs/${id}`);
  });

  test("muitos visitantes novos do mesmo IP viram só leitura", async () => {
    // O teste anterior já criou 2 visitantes neste IP; o limite de teste é 3 por hora.
    assert.equal((await new Client().req("GET", "/api/me")).json.user.id !== "visitante", true);
    const c = new Client();
    const me = await c.req("GET", "/api/me");
    assert.equal(me.json.user.id, "visitante");
    assert.equal(c.cookie, "");
  });
});
