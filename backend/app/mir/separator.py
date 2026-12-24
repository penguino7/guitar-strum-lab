from __future__ import annotations

import gc
import subprocess
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import soundfile as sf

from app.core.config import settings

ProgressCallback = Callable[[int, str], None]


@dataclass
class SeparationResult:
    vocals_path: Path
    accompaniment_path: Path
    device_used: str
    model_name: str


def get_ai_capabilities() -> dict[str, object]:
    """Kiểm tra trạng thái GPU CUDA, Demucs và faster-whisper trên máy hiện tại."""
    cuda_available = False
    device_name = "CPU"
    demucs_available = False
    whisper_available = False

    try:
        import torch

        cuda_available = bool(torch.cuda.is_available())
        if cuda_available:
            device_name = str(torch.cuda.get_device_name(0))
    except Exception:
        pass

    try:
        import demucs.apply  # noqa: F401
        import demucs.pretrained  # noqa: F401

        demucs_available = True
    except Exception:
        pass

    try:
        import faster_whisper  # noqa: F401

        whisper_available = True
    except Exception:
        pass

    return {
        "cudaAvailable": cuda_available,
        "deviceName": device_name,
        "demucsAvailable": demucs_available,
        "whisperAvailable": whisper_available,
    }


def _nonempty(path: Path) -> bool:
    return path.is_file() and path.stat().st_size > 0


def _decode_to_stereo_wav(source: Path, dest_wav: Path, sample_rate: int) -> None:
    ffmpeg = settings.get_ffmpeg_path()
    if not ffmpeg:
        raise RuntimeError("Không tìm thấy FFmpeg để giải mã âm thanh cho Demucs.")
    subprocess.run(
        [
            ffmpeg,
            "-nostdin",
            "-y",
            "-i",
            str(source),
            "-vn",
            "-ac",
            "2",
            "-ar",
            str(sample_rate),
            "-f",
            "wav",
            str(dest_wav),
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def _encode_wav_to_mp3(source_wav: Path, dest_mp3: Path) -> None:
    ffmpeg = settings.get_ffmpeg_path()
    if not ffmpeg:
        raise RuntimeError("Không tìm thấy FFmpeg để nén file tách giọng sang MP3.")
    with TemporaryDirectory(dir=dest_mp3.parent) as work:
        tmp_mp3 = Path(work) / "out.mp3"
        subprocess.run(
            [
                ffmpeg,
                "-nostdin",
                "-y",
                "-i",
                str(source_wav),
                "-b:a",
                "192k",
                str(tmp_mp3),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        if not _nonempty(tmp_mp3):
            raise RuntimeError("FFmpeg không tạo được file MP3 sau khi tách giọng.")
        tmp_mp3.replace(dest_mp3)


def separate_vocals_and_accompaniment(
    audio_path: Path,
    output_dir: Path,
    *,
    model_name: str = "htdemucs",
    segment_seconds: int = 7,
    force: bool = False,
    on_progress: ProgressCallback | None = None,
) -> SeparationResult:
    """
    Tách bài nhạc thành 2 đường tiếng:
    - vocals.mp3 (chỉ giọng hát)
    - no_vocals.mp3 (chỉ nền nhạc cụ / guitar, sạch giọng hát)

    Chạy bằng PyTorch CUDA trên GPU (vd GTX 1650 4GB với segment=7 để không tràn VRAM),
    tự động giải phóng sạch VRAM ngay sau khi tách xong.
    """
    output_dir.mkdir(parents=True, exist_ok=True)
    vocals_mp3 = output_dir / "vocals.mp3"
    accompaniment_mp3 = output_dir / "no_vocals.mp3"

    import torch
    from demucs.apply import apply_model
    from demucs.pretrained import get_model

    use_cuda = bool(torch.cuda.is_available())
    device = "cuda" if use_cuda else "cpu"
    device_label = str(torch.cuda.get_device_name(0)) if use_cuda else "CPU"

    if not force and _nonempty(vocals_mp3) and _nonempty(accompaniment_mp3):
        if on_progress:
            on_progress(35, f"Đã dùng lại track tách giọng từ cache ({device_label})...")
        return SeparationResult(
            vocals_path=vocals_mp3,
            accompaniment_path=accompaniment_mp3,
            device_used=device_label,
            model_name=model_name,
        )

    if on_progress:
        on_progress(15, f"Đang nạp model Demucs ({model_name}) lên {device_label}...")

    model = None
    wav_tensor = None
    sources = None
    try:
        model = get_model(model_name)
        model.eval()
        model.to(device)
        sr = int(model.samplerate)

        with TemporaryDirectory(dir=output_dir) as work:
            work_dir = Path(work)
            decoded_wav = work_dir / "input.wav"
            _decode_to_stereo_wav(audio_path, decoded_wav, sr)

            audio_np, _ = sf.read(str(decoded_wav), dtype="float32", always_2d=True)
            # audio_np shape: (samples, 2) -> (1, 2, samples)
            wav_tensor = torch.from_numpy(audio_np.T.copy()).unsqueeze(0)

            # Chuẩn hóa nhẹ theo chuẩn của Demucs để giữ nguyên âm lượng đầu ra
            ref = wav_tensor.mean(dim=1)
            ref_mean = ref.mean()
            ref_std = ref.std().clamp_min(1e-6)
            wav_norm = (wav_tensor - ref_mean) / ref_std

            if on_progress:
                on_progress(24, f"Đang tách giọng hát & nhạc nền bằng {device_label} (Demucs)...")

            with torch.inference_mode():
                sources = apply_model(
                    model,
                    wav_norm,
                    device=device,
                    shifts=1,
                    split=True,
                    overlap=0.25,
                    segment=segment_seconds,
                    progress=False,
                )

            sources = sources * ref_std + ref_mean
            # sources shape: (1, num_sources, 2, samples)
            vocals_idx = list(model.sources).index("vocals")
            vocals_t = sources[0, vocals_idx].cpu().numpy()
            accompaniment_t = (sources[0].sum(dim=0) - sources[0, vocals_idx]).cpu().numpy()

            vocals_np = np.clip(vocals_t.T, -0.99, 0.99)
            accompaniment_np = np.clip(accompaniment_t.T, -0.99, 0.99)

            if on_progress:
                on_progress(42, "Đang lưu file vocals.mp3 và no_vocals.mp3...")

            vocals_wav = work_dir / "vocals.wav"
            accomp_wav = work_dir / "no_vocals.wav"
            sf.write(str(vocals_wav), vocals_np, sr, subtype="PCM_16")
            sf.write(str(accomp_wav), accompaniment_np, sr, subtype="PCM_16")

            _encode_wav_to_mp3(vocals_wav, vocals_mp3)
            _encode_wav_to_mp3(accomp_wav, accompaniment_mp3)

        return SeparationResult(
            vocals_path=vocals_mp3,
            accompaniment_path=accompaniment_mp3,
            device_used=device_label,
            model_name=model_name,
        )
    finally:
        # Giải phóng sạch VRAM 4GB của GTX 1650 trước khi chạy Whisper
        del model
        del wav_tensor
        del sources
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
