"""Separação de stems com a audio-separator.

Modo "karaoke": modelo RoFormer -> vocals + instrumental.
Modo "full":    RoFormer tira a voz (melhor qualidade de voz disponível) e o htdemucs_6s
                divide o instrumental em drums, bass, guitar, piano e other.
"""

import logging
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

from audio_separator.separator import Separator

from .config import Config

log = logging.getLogger(__name__)

# A audio-separator nomeia os arquivos como "<entrada>_(Vocals)_<modelo>.wav".
STEM_PATTERN = re.compile(r"_\(([^)]+)\)")

# Nomes que os modelos usam -> nomes do app.
STEM_ALIASES = {
    "vocals": "vocals",
    "instrumental": "instrumental",
    "no vocals": "instrumental",
    "drums": "drums",
    "bass": "bass",
    "guitar": "guitar",
    "piano": "piano",
    "other": "other",
}


class StemSeparator:
    def __init__(self, cfg: Config) -> None:
        self.cfg = cfg
        cfg.models_dir.mkdir(parents=True, exist_ok=True)
        self._separators: dict[str, tuple[Separator, Path]] = {}

    def _separator(self, model: str) -> tuple[Separator, Path]:
        # Mantém um Separator por modelo carregado na GPU para não recarregar a cada música.
        # Cada um escreve numa pasta fixa; depois movemos os arquivos para a pasta do job.
        cached = self._separators.get(model)
        if cached is None:
            out_dir = Path(tempfile.mkdtemp(prefix="karaoke-sep-"))
            sep = Separator(
                model_file_dir=str(self.cfg.models_dir),
                output_dir=str(out_dir),
                output_format="WAV",
                use_autocast=True,  # fp16 na RTX: mais rápido, sem perda audível
                log_level=logging.WARNING,
            )
            log.info("Carregando modelo %s (o primeiro uso baixa o arquivo)…", model)
            sep.load_model(model_filename=model)
            cached = (sep, out_dir)
            self._separators[model] = cached
        return cached

    def _run(self, model: str, audio: Path, output_dir: Path) -> dict[str, Path]:
        output_dir.mkdir(parents=True, exist_ok=True)
        sep, sep_dir = self._separator(model)
        files = sep.separate(str(audio))
        stems: dict[str, Path] = {}
        for name in files:
            src = Path(name)
            if not src.is_absolute():
                src = sep_dir / src
            path = Path(shutil.move(str(src), output_dir / src.name))
            # Usa a última marcação: a entrada pode já ter "(Instrumental)" no nome.
            found = STEM_PATTERN.findall(path.name)
            stem = STEM_ALIASES.get(found[-1].lower()) if found else None
            if stem:
                stems[stem] = path
            else:
                log.warning("Stem não reconhecido: %s", path.name)
        return stems

    def separate(self, audio: Path, mode: str, work_dir: Path) -> dict[str, Path]:
        """Retorna {nome_do_stem: arquivo_mp3}."""
        vocal = self._run(self.cfg.vocal_model, audio, work_dir / "vocal")
        if "vocals" not in vocal or "instrumental" not in vocal:
            # Alguns RoFormers chamam o instrumental de "other".
            if "other" in vocal:
                vocal["instrumental"] = vocal.pop("other")
            if "vocals" not in vocal or "instrumental" not in vocal:
                raise RuntimeError(f"O modelo de voz não gerou voz + instrumental: {sorted(vocal)}")

        if mode == "full":
            instrumental = vocal["instrumental"].rename(work_dir / "instrumental.wav")
            multi = self._run(self.cfg.multi_model, instrumental, work_dir / "multi")
            # A voz que sobrar no instrumental é resíduo; a voz boa vem do RoFormer.
            multi.pop("vocals", None)
            stems = {"vocals": vocal["vocals"], **multi}
        else:
            stems = vocal

        return {name: to_mp3(path, self.cfg.mp3_bitrate) for name, path in stems.items()}


def to_mp3(wav: Path, bitrate: str) -> Path:
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("ffmpeg não encontrado no PATH")
    out = wav.with_suffix(".mp3")
    subprocess.run(
        [ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-i", str(wav), "-codec:a", "libmp3lame", "-b:a", bitrate, str(out)],
        check=True,
    )
    return out


def audio_duration(path: Path) -> float | None:
    ffprobe = shutil.which("ffprobe")
    if not ffprobe:
        return None
    r = subprocess.run(
        [ffprobe, "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", str(path)],
        capture_output=True,
        text=True,
    )
    try:
        return float(r.stdout.strip())
    except ValueError:
        return None
