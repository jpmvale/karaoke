"""Copia a biblioteca de uma instalação local (banco + arquivos) para outro servidor do karaokê.

Uso (no PC, com o venv do worker):
    python scripts/importar_biblioteca.py --dados ..\\app\\data --servidor https://karaoke.exemplo.com --token <WORKER_TOKEN do destino>

Envia cada música (dados, letra, original, capa e faixas separadas) pelas rotas /api/worker/import/*.
Músicas que já existem no destino são puladas; use --refazer para reenviar os arquivos delas.
O banco local é aberto só para leitura, então o servidor local pode continuar rodando.
"""

import argparse
import sqlite3
import sys
from pathlib import Path

import requests


def rows(con: sqlite3.Connection, sql: str, *args) -> list[dict]:
    cur = con.execute(sql, args)
    cols = [d[0] for d in cur.description]
    return [dict(zip(cols, r)) for r in cur.fetchall()]


def song_files(song_dir: Path) -> list[tuple[str, Path]]:
    files: list[tuple[str, Path]] = []
    for f in sorted(song_dir.glob("original.*")):
        if f.suffix != ".part":
            files.append((f.name, f))
    cover = song_dir / "cover.jpg"
    if cover.exists():
        files.append(("cover.jpg", cover))
    for f in sorted((song_dir / "stems").glob("*.mp3")):
        files.append((f"stems/{f.name}", f))
    return files


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dados", required=True, type=Path, help="pasta DATA_DIR da instalação de origem (com karaoke.db)")
    ap.add_argument("--servidor", required=True, help="URL do servidor de destino")
    ap.add_argument("--token", required=True, help="WORKER_TOKEN do servidor de destino")
    ap.add_argument("--refazer", action="store_true", help="reenvia os arquivos de músicas que já existem no destino")
    args = ap.parse_args()

    db_path = args.dados / "karaoke.db"
    if not db_path.exists():
        print(f"Banco não encontrado em {db_path}", file=sys.stderr)
        return 1
    con = sqlite3.connect(f"file:{db_path.resolve().as_posix()}?mode=ro", uri=True)
    has_lyrics = bool(rows(con, "SELECT name FROM sqlite_master WHERE type='table' AND name='lyrics'"))

    base = args.servidor.rstrip("/") + "/api/worker/import"
    s = requests.Session()
    s.headers["Authorization"] = f"Bearer {args.token}"

    songs = rows(con, "SELECT * FROM songs ORDER BY created_at")
    print(f"{len(songs)} músicas na origem.")
    ok = skipped = failed = 0
    total_bytes = 0
    for i, song in enumerate(songs, 1):
        label = f"[{i}/{len(songs)}] {song['title']} — {song.get('artist') or '?'}"
        try:
            lyr = rows(con, "SELECT * FROM lyrics WHERE song_id = ?", song["id"]) if has_lyrics else []
            r = s.post(f"{base}/songs", json={"song": song, "lyrics": lyr[0] if lyr else None}, timeout=60)
            r.raise_for_status()
            if not r.json().get("created") and not args.refazer:
                print(f"{label}: já existe, pulando")
                skipped += 1
                continue
            for name, path in song_files(args.dados / "songs" / song["id"]):
                with path.open("rb") as f:
                    r = s.put(f"{base}/songs/{song['id']}/files/{name}", data=f, timeout=600)
                r.raise_for_status()
                total_bytes += path.stat().st_size
            s.post(f"{base}/songs/{song['id']}/done", timeout=60).raise_for_status()
            print(f"{label}: ok")
            ok += 1
        except requests.RequestException as e:
            detail = getattr(e.response, "text", "") if getattr(e, "response", None) is not None else ""
            print(f"{label}: FALHOU ({e}) {detail[:200]}", file=sys.stderr)
            failed += 1

    print(f"\nImportadas: {ok} · já existiam: {skipped} · falhas: {failed} · {total_bytes / 1024 / 1024:.0f} MB enviados")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
