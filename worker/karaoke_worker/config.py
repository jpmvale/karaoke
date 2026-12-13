import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv


@dataclass(frozen=True)
class Config:
    server_url: str
    worker_token: str
    models_dir: Path
    vocal_model: str
    multi_model: str
    mp3_bitrate: str
    poll_seconds: float


def load_config() -> Config:
    load_dotenv()
    token = os.getenv("WORKER_TOKEN", "").strip()
    if not token:
        raise SystemExit("WORKER_TOKEN não definido. Copie worker/.env.example para worker/.env e preencha.")
    return Config(
        server_url=os.getenv("SERVER_URL", "http://localhost:8787").rstrip("/"),
        worker_token=token,
        models_dir=Path(os.getenv("MODELS_DIR", "./models")).resolve(),
        vocal_model=os.getenv("VOCAL_MODEL", "model_bs_roformer_ep_317_sdr_12.9755.ckpt"),
        multi_model=os.getenv("MULTI_MODEL", "htdemucs_6s.yaml"),
        mp3_bitrate=os.getenv("MP3_BITRATE", "256k"),
        poll_seconds=float(os.getenv("POLL_SECONDS", "5")),
    )
