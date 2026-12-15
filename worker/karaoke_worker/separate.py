"""Separação de stems com a audio-separator.

Modo "karaoke": modelo RoFormer -> vocals + instrumental.
Modo "full":    RoFormer tira a voz (melhor qualidade de voz disponível) e o htdemucs_6s
                divide o instrumental em drums, bass, guitar, piano e other.
Nos dois modos, se houver modelo de coro (BACKING_MODEL), a voz ainda é dividida em
voz principal ("vocals") e coro ("backing").
"""

import logging
import re
import shutil
import subprocess
import tempfile
from collections.abc import Callable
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
    "lead vocals": "vocals",
    "backing vocals": "other",
    "karaoke": "instrumental",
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

    def separate(
        self,
        audio: Path,
        mode: str,
        work_dir: Path,
        models: dict[str, str] | None = None,
        on_stage: Callable[[str], None] = lambda _s: None,
    ) -> dict[str, Path]:
        """Retorna {nome_do_stem: arquivo_mp3}. models: escolhas do site ("" = padrão do .env)."""
        models = models or {}
        vocal_model = models.get("vocal") or self.cfg.vocal_model
        multi_model = models.get("multi") or self.cfg.multi_model
        backing_model = models.get("backing") or self.cfg.backing_model

        on_stage("voice")
        audio = to_readable(audio, work_dir)
        vocal = self._run(vocal_model, audio, work_dir / "vocal")
        if "vocals" not in vocal or "instrumental" not in vocal:
            # Alguns RoFormers chamam o instrumental de "other".
            if "other" in vocal:
                vocal["instrumental"] = vocal.pop("other")
            if "vocals" not in vocal or "instrumental" not in vocal:
                raise RuntimeError(f"O modelo de voz não gerou voz + instrumental: {sorted(vocal)}")

        if mode == "full":
            on_stage("instruments")
            instrumental = vocal["instrumental"].rename(work_dir / "instrumental.wav")
            multi = self._run(multi_model, instrumental, work_dir / "multi")
            # A voz que sobrar no instrumental é resíduo; a voz boa vem do RoFormer.
            multi.pop("vocals", None)
            stems = {"vocals": vocal["vocals"], **multi}
        else:
            stems = vocal

        if backing_model and backing_model.lower() != "off":
            on_stage("backing")
            try:
                stems.update(self._split_backing(backing_model, stems["vocals"], work_dir / "backing"))
            except Exception as e:  # noqa: BLE001 — sem coro separado a música continua boa
                log.warning("Não consegui separar o coro (%s): %s", backing_model, e)

        on_stage("encode")
        return {name: to_mp3(path, self.cfg.mp3_bitrate) for name, path in stems.items()}

    def _split_backing(self, model: str, vocals: Path, out_dir: Path) -> dict[str, Path]:
        """Modelo "karaoke": da faixa de voz tira a voz principal; o que sobra é o coro."""
        # Cópia: se o modelo falhar, a faixa de voz original continua no lugar.
        vocals = Path(shutil.copy(vocals, vocals.with_name("voz.wav")))
        parts = self._run(model, vocals, out_dir)
        # Nos modelos de karaokê, "Vocals" = voz principal e "Instrumental"/"other" = coro.
        lead = parts.get("vocals")
        backing = parts.get("instrumental") or parts.get("other")
        if not lead or not backing:
            raise RuntimeError(f"saída inesperada: {sorted(parts)}")
        return {"vocals": lead, "backing": backing}


# Formatos que o libsndfile (usado pela audio-separator via librosa) abre direto.
SOUNDFILE_FORMATS = {".wav", ".flac", ".mp3", ".ogg", ".aiff", ".aif"}


def to_readable(audio: Path, work_dir: Path) -> Path:
    """m4a/aac/opus/webm (YouTube, celular) não abrem no libsndfile: decodifica para WAV com o ffmpeg."""
    if audio.suffix.lower() in SOUNDFILE_FORMATS:
        return audio
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("ffmpeg não encontrado no PATH")
    out = work_dir / "entrada.wav"
    subprocess.run(
        [ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-i", str(audio), "-vn", "-ar", "44100", "-ac", "2", str(out)],
        check=True,
    )
    return out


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
