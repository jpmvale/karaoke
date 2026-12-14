"""Loop do worker: pega músicas na fila do servidor, separa na GPU e devolve os stems."""

import logging
import tempfile
import threading
import time
import traceback
from pathlib import Path

import requests

from .api import ServerApi
from .config import load_config
from .separate import StemSeparator, audio_duration

log = logging.getLogger("karaoke_worker")


HEARTBEAT_SECONDS = 10


def gpu_name() -> str | None:
    try:
        import torch

        if torch.cuda.is_available():
            return torch.cuda.get_device_name(0)
    except Exception:  # noqa: BLE001
        pass
    return None


class Heartbeat(threading.Thread):
    """Avisa o servidor a cada poucos segundos que o PC está ligado (inclusive no meio de uma separação)."""

    def __init__(self, api: ServerApi, gpu: str | None) -> None:
        super().__init__(daemon=True)
        self.api = api
        self.gpu = gpu
        self.current_song_id: str | None = None
        self._wake = threading.Event()

    def poke(self) -> None:
        self._wake.set()

    def run(self) -> None:
        while True:
            try:
                self.api.heartbeat(self.gpu, self.current_song_id)
            except requests.RequestException as e:
                log.debug("heartbeat falhou: %s", e)
            self._wake.wait(HEARTBEAT_SECONDS)
            self._wake.clear()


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
    gpu = gpu_name()
    if gpu is None:
        log.warning("CUDA não disponível: a separação vai rodar na CPU e ficar bem lenta.")
    heartbeat = Heartbeat(api, gpu)
    heartbeat.start()
    log.info("Worker conectado a %s (%s). Aguardando músicas… (Ctrl+C para sair)", cfg.server_url, gpu or "CPU")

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

        heartbeat.current_song_id = job["id"]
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
                log.warning("Não consegui avisar o servidor da falha; o job volta para a fila em 2 min.")
        finally:
            heartbeat.current_song_id = None
            heartbeat.poke()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
