"""Baixa o áudio de um link do YouTube com o yt-dlp (só quando a música foi pedida por link)."""

import logging
from pathlib import Path

log = logging.getLogger(__name__)


def download_audio(url: str, work_dir: Path) -> tuple[Path, float | None]:
    """Baixa a melhor faixa de áudio (sem reconverter). Retorna (arquivo, duração em segundos)."""
    try:
        import yt_dlp
    except ImportError as e:  # pragma: no cover - depende da instalação
        raise RuntimeError("yt-dlp não está instalado no worker (pip install -e . de novo)") from e

    opts = {
        # m4a primeiro: o servidor e o ffmpeg leem sem problema; senão o melhor áudio que houver.
        "format": "bestaudio[ext=m4a]/bestaudio",
        "outtmpl": str(work_dir / "original.%(ext)s"),
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        "retries": 3,
    }
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=True)
        path = Path(ydl.prepare_filename(info))
    if not path.exists():
        # Alguns formatos mudam a extensão depois do download.
        found = sorted(work_dir.glob("original.*"))
        if not found:
            raise RuntimeError("o yt-dlp não gerou o arquivo de áudio")
        path = found[0]
    duration = info.get("duration")
    log.info("YouTube: %s (%s s)", info.get("title"), duration)
    return path, float(duration) if duration else None
