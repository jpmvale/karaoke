import os
import socket
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv


@dataclass(frozen=True)
class Config:
    server_url: str
    worker_token: str
    worker_id: str
    models_dir: Path
    vocal_model: str
    multi_model: str
    backing_model: str
    mp3_bitrate: str
    poll_seconds: float
    auto_update: bool


def load_config() -> Config:
    load_dotenv()
    token = os.getenv("WORKER_TOKEN", "").strip()
    if not token:
        raise SystemExit("WORKER_TOKEN não definido. Copie worker/.env.example para worker/.env e preencha.")
    return Config(
        server_url=os.getenv("SERVER_URL", "http://localhost:8787").rstrip("/"),
        worker_token=token,
        worker_id=(os.getenv("WORKER_ID", "").strip() or socket.gethostname())[:64],
        models_dir=Path(os.getenv("MODELS_DIR", "./models")).resolve(),
        vocal_model=os.getenv("VOCAL_MODEL", "model_bs_roformer_ep_317_sdr_12.9755.ckpt"),
        multi_model=os.getenv("MULTI_MODEL", "htdemucs_6s.yaml"),
        # Separa a voz principal do coro (backing vocals). "off" desliga.
        backing_model=os.getenv("BACKING_MODEL", "mel_band_roformer_karaoke_aufr33_viperx_sdr_10.1956.ckpt"),
        mp3_bitrate=os.getenv("MP3_BITRATE", "256k"),
        poll_seconds=float(os.getenv("POLL_SECONDS", "5")),
        auto_update=os.getenv("AUTO_UPDATE", "1").strip() not in ("0", "false", "no", ""),
    )
