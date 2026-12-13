"""Loop do worker: pega músicas na fila do servidor, separa na GPU e devolve os stems."""

import logging
import tempfile
import time
import traceback
from pathlib import Path

import requests

from .api import ServerApi
from .config import load_config
from .separate import StemSeparator, audio_duration

log = logging.getLogger("karaoke_worker")


def process(api: ServerApi, separator: StemSeparator, job: dict) -> None:
    job_id = job["id"]
    log.info("▶ %s — %s (%s)", job.get("artist") or "?", job["title"], job["mode"])
    started = time.monotonic()
    with tempfile.TemporaryDirectory(prefix="karaoke-") as tmp:
        work = Path(tmp)
        original = work / "original.mp3"
        api.download(job["original_url"], original)
        stems = separator.separate(original, job["mode"], work)
        for name, file in stems.items():
            api.upload_stem(job_id, name, file)
        api.complete(job_id, sorted(stems), audio_duration(original))
    log.info("✔ pronto em %.0fs: %s", time.monotonic() - started, ", ".join(sorted(stems)))


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s", datefmt="%H:%M:%S")
    cfg = load_config()
    api = ServerApi(cfg)
    separator = StemSeparator(cfg)
    log.info("Worker conectado a %s. Aguardando músicas… (Ctrl+C para sair)", cfg.server_url)

    while True:
        try:
            job = api.claim()
        except requests.RequestException as e:
            log.warning("Servidor indisponível (%s). Tentando de novo em %ss.", e.__class__.__name__, cfg.poll_seconds * 2)
            time.sleep(cfg.poll_seconds * 2)
            continue

        if job is None:
            time.sleep(cfg.poll_seconds)
            continue

        try:
            process(api, separator, job)
        except KeyboardInterrupt:
            raise
        except Exception as e:  # noqa: BLE001 — qualquer falha vira erro visível no site
            log.error("✖ falhou: %s", e)
            traceback.print_exc()
            try:
                api.fail(job["id"], f"{e.__class__.__name__}: {e}")
            except requests.RequestException:
                log.warning("Não consegui avisar o servidor da falha; o job volta para a fila em 30 min.")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
