"""Cliente HTTP da API do servidor (rotas /api/worker/*)."""

from pathlib import Path
from typing import Any

import requests

from .config import Config


class ServerApi:
    def __init__(self, cfg: Config, version: str | None) -> None:
        self.base = cfg.server_url
        self.worker_id = cfg.worker_id
        self.version = version
        self.session = requests.Session()
        self.session.headers["Authorization"] = f"Bearer {cfg.worker_token}"

    def heartbeat(self, gpu: str | None, current_song_id: str | None, stage: str | None) -> dict[str, Any]:
        r = self.session.post(
            f"{self.base}/api/worker/heartbeat",
            json={
                "worker_id": self.worker_id,
                "gpu": gpu,
                "current_song_id": current_song_id,
                "stage": stage,
                "version": self.version,
            },
            timeout=10,
        )
        r.raise_for_status()
        return r.json()

    def claim(self, gpu: str | None) -> dict[str, Any] | None:
        r = self.session.post(
            f"{self.base}/api/worker/claim",
            json={"worker_id": self.worker_id, "gpu": gpu, "version": self.version},
            timeout=30,
        )
        if r.status_code == 204:
            return None
        r.raise_for_status()
        return r.json()

    def download(self, url_path: str, dest: Path) -> None:
        with self.session.get(f"{self.base}{url_path}", stream=True, timeout=120) as r:
            r.raise_for_status()
            with dest.open("wb") as f:
                for chunk in r.iter_content(1 << 20):
                    f.write(chunk)

    def upload_original(self, job_id: str, file: Path, duration: float | None) -> None:
        params = {"ext": file.suffix.lstrip(".").lower()}
        if duration:
            params["duration"] = f"{duration:.2f}"
        with file.open("rb") as f:
            r = self.session.put(
                f"{self.base}/api/worker/jobs/{job_id}/original",
                params=params,
                data=f,
                headers={"Content-Type": "application/octet-stream"},
                timeout=600,
            )
        r.raise_for_status()

    def upload_stem(self, job_id: str, stem: str, file: Path) -> None:
        with file.open("rb") as f:
            r = self.session.put(
                f"{self.base}/api/worker/jobs/{job_id}/stems/{stem}",
                data=f,
                headers={"Content-Type": "audio/mpeg"},
                timeout=300,
            )
        r.raise_for_status()

    def complete(self, job_id: str, stems: list[str], duration: float | None) -> None:
        r = self.session.post(
            f"{self.base}/api/worker/jobs/{job_id}/complete",
            json={"stems": stems, "duration": duration, "worker_id": self.worker_id},
            timeout=30,
        )
        r.raise_for_status()

    def fail(self, job_id: str, error: str) -> None:
        r = self.session.post(
            f"{self.base}/api/worker/jobs/{job_id}/fail",
            json={"error": error, "worker_id": self.worker_id},
            timeout=30,
        )
        r.raise_for_status()
