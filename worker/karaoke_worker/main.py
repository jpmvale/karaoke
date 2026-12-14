"""Loop do worker: pega músicas na fila do servidor, separa na GPU e devolve os stems."""

import logging
import subprocess
import sys
import tempfile
import threading
import time
import traceback
from pathlib import Path

import requests

from .api import ServerApi
from .config import load_config
from .separate import StemSeparator, audio_duration
from .youtube import download_audio

log = logging.getLogger("karaoke_worker")


HEARTBEAT_SECONDS = 10
UPDATE_CHECK_SECONDS = 15 * 60
REPO_DIR = Path(__file__).resolve().parents[2]
# Código de saída que o start-worker.ps1 entende como "atualize o código e me reinicie".
EXIT_UPDATE = 3


class Cancelled(Exception):
    """A música foi apagada no site enquanto era separada."""


def gpu_name() -> str | None:
    try:
        import torch

        if torch.cuda.is_available():
            return torch.cuda.get_device_name(0)
    except Exception:  # noqa: BLE001
        pass
    return None


def git(*args: str) -> str | None:
    try:
        r = subprocess.run(["git", *args], cwd=REPO_DIR, capture_output=True, text=True, timeout=60)
        return r.stdout.strip() if r.returncode == 0 else None
    except (OSError, subprocess.SubprocessError):
        return None


class Heartbeat(threading.Thread):
    """Avisa o servidor a cada poucos segundos que o PC está ligado (inclusive no meio de uma separação)."""

    def __init__(self, api: ServerApi, gpu: str | None) -> None:
        super().__init__(daemon=True)
        self.api = api
        self.gpu = gpu
        self.current_song_id: str | None = None
        self.stage: str | None = None
        self.cancelled = False
        self._wake = threading.Event()

    def poke(self) -> None:
        self._wake.set()

    def set_stage(self, stage: str) -> None:
        if self.cancelled:
            raise Cancelled()
        self.stage = stage
        self.poke()

    def run(self) -> None:
        while True:
            song = self.current_song_id
            try:
                r = self.api.heartbeat(self.gpu, song, self.stage if song else None)
                if song and r.get("cancelled") and song == self.current_song_id:
                    self.cancelled = True
            except requests.RequestException as e:
                log.debug("heartbeat falhou: %s", e)
            self._wake.wait(HEARTBEAT_SECONDS)
            self._wake.clear()


class Updater(threading.Thread):
    """Confere de tempos em tempos se a main do repositório mudou; o loop principal sai entre músicas para atualizar."""

    def __init__(self) -> None:
        super().__init__(daemon=True)
        self.pending = False

    def run(self) -> None:
        while not self.pending:
            time.sleep(UPDATE_CHECK_SECONDS)
            if git("fetch", "--quiet", "origin", "main") is None:
                continue
            head, remote = git("rev-parse", "HEAD"), git("rev-parse", "origin/main")
            ahead = git("merge-base", "--is-ancestor", "HEAD", "origin/main") is not None
            if head and remote and head != remote and ahead:
                log.info("Há uma versão nova do worker (%s); atualizo depois da música atual.", remote[:7])
                self.pending = True


def process(api: ServerApi, separator: StemSeparator, job: dict, hb: Heartbeat) -> None:
    job_id = job["id"]
    log.info("▶ %s — %s (%s)", job.get("artist") or "?", job["title"], job["mode"])
    started = time.monotonic()
    with tempfile.TemporaryDirectory(prefix="karaoke-") as tmp:
        work = Path(tmp)
        hb.set_stage("download")
        duration: float | None = None
        if job.get("original_url"):
            original = work / f"original.{job.get('original_ext') or 'mp3'}"
            api.download(job["original_url"], original)
        elif job.get("source_url"):
            original, duration = download_audio(job["source_url"], work)
            api.upload_original(job_id, original, duration or audio_duration(original))
        else:
            raise RuntimeError("o servidor não tem o arquivo original dessa música")

        stems = separator.separate(original, job["mode"], work, job.get("models"), hb.set_stage)
        hb.set_stage("upload")
        for name, file in stems.items():
            if hb.cancelled:
                raise Cancelled()
            api.upload_stem(job_id, name, file)
        api.complete(job_id, sorted(stems), duration or audio_duration(original))
    log.info("✔ pronto em %.0fs: %s", time.monotonic() - started, ", ".join(sorted(stems)))


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s", datefmt="%H:%M:%S")
    cfg = load_config()
    version = git("rev-parse", "--short", "HEAD")
    api = ServerApi(cfg, version)
    separator = StemSeparator(cfg)
    gpu = gpu_name()
    if gpu is None:
        log.warning("CUDA não disponível: a separação vai rodar na CPU e ficar bem lenta.")
    heartbeat = Heartbeat(api, gpu)
    heartbeat.start()
    updater = Updater()
    if cfg.auto_update and version:
        updater.start()
    log.info(
        "Worker %s (versão %s) conectado a %s (%s). Aguardando músicas… (Ctrl+C para sair)",
        cfg.worker_id, version or "?", cfg.server_url, gpu or "CPU",
    )

    while True:
        if updater.pending:
            log.info("Saindo para atualizar o código.")
            sys.exit(EXIT_UPDATE)
        try:
            job = api.claim(gpu)
        except requests.RequestException as e:
            log.warning("Servidor indisponível (%s). Tentando de novo em %ss.", e.__class__.__name__, cfg.poll_seconds * 2)
            time.sleep(cfg.poll_seconds * 2)
            continue

        if job is None:
            time.sleep(cfg.poll_seconds)
            continue

        heartbeat.cancelled = False
        heartbeat.stage = None
        heartbeat.current_song_id = job["id"]
        try:
            process(api, separator, job, heartbeat)
        except KeyboardInterrupt:
            raise
        except Cancelled:
            log.info("✖ cancelada no site; seguindo para a próxima.")
        except requests.HTTPError as e:
            if e.response is not None and e.response.status_code == 404:
                log.info("✖ a música foi apagada no site enquanto era separada.")
            else:
                report_failure(api, job, e)
        except Exception as e:  # noqa: BLE001 — qualquer falha vira erro visível no site
            report_failure(api, job, e)
        finally:
            heartbeat.current_song_id = None
            heartbeat.stage = None
            heartbeat.poke()


def report_failure(api: ServerApi, job: dict, e: Exception) -> None:
    log.error("✖ falhou: %s", e)
    traceback.print_exc()
    try:
        api.fail(job["id"], f"{e.__class__.__name__}: {e}")
    except requests.RequestException:
        log.warning("Não consegui avisar o servidor da falha; o job volta para a fila em 2 min.")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
