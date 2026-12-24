from __future__ import annotations

import gc
import os
import re
from pathlib import Path

import librosa
import numpy as np

from app.songs.schemas import LyricLineSchema, LyricWordSchema

VIETNAMESE_DIACRITICS_RE = re.compile(
    r"[àáảãạăắằẳẵặâấầẩẫậđèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵ]",
    re.IGNORECASE,
)

# Lọc các câu ảo giác Whisper hay tự sinh ra trên đoạn nhạc dạo / im lặng
HALLUCINATION_PATTERNS = [
    re.compile(
        r"subscribe|đăng\s*ký\s*kênh|cảm\s*ơn.*theo\s*dõi|hẹn\s*gặp\s*lại|"
        r"ghiền\s*mì\s*gõ|video\s*hấp\s*dẫn|không\s*bỏ\s*lỡ|la\s*la\s*tv|ủng\s*hộ\s*kênh",
        re.I,
    ),
    re.compile(r"thank\s*you\s*for\s*watching|please\s*like\s*and\s*subscribe", re.I),
    re.compile(r"^[\s.,!?♪♫\-–—]+$"),
]

_DLL_DIRS_REGISTERED = False


def _register_cuda_dll_directories() -> None:
    """
    Trên Windows, CTranslate2 cần các DLL CUDA 12 (cublas64_12.dll, cudnn...).
    Đăng ký sẵn thư mục torch/lib và nvidia/*/bin để faster-whisper tự tìm thấy GPU.
    """
    global _DLL_DIRS_REGISTERED
    if _DLL_DIRS_REGISTERED or os.name != "nt":
        return
    _DLL_DIRS_REGISTERED = True

    candidate_dirs: list[Path] = []
    try:
        import torch

        torch_lib = Path(torch.__file__).resolve().parent / "lib"
        if torch_lib.is_dir():
            candidate_dirs.append(torch_lib)
        site_packages = Path(torch.__file__).resolve().parent.parent
        nvidia_root = site_packages / "nvidia"
        if nvidia_root.is_dir():
            for bin_dir in nvidia_root.glob("*/bin"):
                if bin_dir.is_dir():
                    candidate_dirs.append(bin_dir)
    except Exception:
        pass

    current_path = os.environ.get("PATH", "")
    for d in candidate_dirs:
        d_str = str(d)
        try:
            os.add_dll_directory(d_str)
        except Exception:
            pass
        if d_str not in current_path:
            current_path = f"{d_str};{current_path}"
    os.environ["PATH"] = current_path


def _is_hallucination(text: str) -> bool:
    cleaned = text.strip()
    if len(cleaned) < 2:
        return True
    return any(pat.search(cleaned) for pat in HALLUCINATION_PATTERNS)


def _guess_language_from_title(title: str | None) -> str | None:
    if title and VIETNAMESE_DIACRITICS_RE.search(title):
        return "vi"
    return None


def _split_words_into_lines(
    words: list[tuple[float, float, str]],
    max_words_per_line: int = 11,
    max_line_duration: float = 5.5,
    pause_split_sec: float = 0.65,
) -> list[LyricLineSchema]:
    """Tách chuỗi từ có word-level timestamps thành các câu hát gọn khớp đúng khoảng nghỉ."""
    if not words:
        return []

    lines: list[LyricLineSchema] = []
    buf: list[tuple[float, float, str]] = []

    def flush() -> None:
        if not buf:
            return
        text = re.sub(r"\s+", " ", " ".join(w[2] for w in buf)).strip()
        text = re.sub(r"\s+([,.!?;:])", r"\1", text)
        if not _is_hallucination(text):
            start_t = max(0.0, round(buf[0][0], 3))
            end_t = max(start_t + 0.35, round(buf[-1][1], 3))
            word_items = [
                LyricWordSchema(
                    start=max(0.0, round(ws, 3)),
                    end=max(round(ws, 3) + 0.05, round(we, 3)),
                    text=wt,
                )
                for ws, we, wt in buf
            ]
            lines.append(LyricLineSchema(start=start_t, end=end_t, text=text, words=word_items))
        buf.clear()

    for w_start, w_end, w_text in words:
        token = w_text.strip()
        if not token:
            continue
        if buf:
            prev_end = buf[-1][1]
            cur_dur = w_end - buf[0][0]
            has_long_pause = (w_start - prev_end) >= pause_split_sec
            ends_sentence = buf[-1][2].rstrip().endswith((".", "!", "?", ";"))
            if (
                has_long_pause
                or ends_sentence
                or len(buf) >= max_words_per_line
                or cur_dur >= max_line_duration
            ):
                flush()
        buf.append((w_start, w_end, token))

    flush()
    return lines


def _detect_vocal_regions(
    y: np.ndarray,
    sr: int = 16000,
    min_gap_sec: float = 1.6,
    pad_sec: float = 0.45,
    max_chunk_sec: float = 28.0,
) -> list[tuple[float, float]]:
    """
    Tìm các đoạn thực sự có giọng hát dựa trên năng lượng RMS của track vocals đã tách bằng Demucs.
    Ưu việt hơn Silero VAD (vốn chỉ huấn luyện cho giọng nói nên rất hay cắt nhầm giọng hát ballad/điệp khúc)
    và loại bỏ hoàn toàn các đoạn intro/gian tấu im giọng gây ảo giác Whisper.
    """
    if len(y) == 0:
        return []

    hop = 512
    rms = librosa.feature.rms(y=y, frame_length=2048, hop_length=hop)[0]
    if len(rms) == 0:
        return []

    peak = float(np.percentile(rms, 98))
    if peak <= 1e-4:
        return []

    # Ngưỡng nhạy (3.5% đỉnh) để bắt trọn cả câu hát thì thầm đầu bài (vd indie/ballad) mà vẫn bỏ đoạn im giọng
    thresh = max(0.003, peak * 0.035)
    active = rms >= thresh

    # Đổi sang danh sách khoảng (start_sec, end_sec)
    raw_regions: list[tuple[float, float]] = []
    in_seg = False
    seg_start = 0
    for idx, flag in enumerate(active):
        if flag and not in_seg:
            seg_start = idx
            in_seg = True
        elif not flag and in_seg:
            raw_regions.append((seg_start * hop / sr, idx * hop / sr))
            in_seg = False
    if in_seg:
        raw_regions.append((seg_start * hop / sr, len(active) * hop / sr))

    # Gộp các đoạn cách nhau dưới min_gap_sec và bỏ tiếng ồn lẻ < 0.35s
    total_dur = len(y) / sr
    merged: list[tuple[float, float]] = []
    for s, e in raw_regions:
        if e - s < 0.25:
            continue
        if merged and s - merged[-1][1] <= min_gap_sec:
            merged[-1] = (merged[-1][0], e)
        else:
            merged.append((s, e))

    # Đệm ±pad_sec và cắt các đoạn dài hơn max_chunk_sec tại điểm RMS nhỏ nhất để Whisper luôn nằm gọn trong 1 cửa sổ 30s
    final_regions: list[tuple[float, float]] = []
    for s, e in merged:
        s_pad = max(0.0, s - pad_sec)
        e_pad = min(total_dur, e + pad_sec)
        if e_pad - s_pad < 0.5:
            continue

        cur = s_pad
        while e_pad - cur > max_chunk_sec:
            # Tìm điểm yên tĩnh nhất trong khoảng [cur + 14s .. cur + max_chunk_sec]
            win_start_f = int((cur + 14.0) * sr / hop)
            win_end_f = min(len(rms) - 1, int((cur + max_chunk_sec) * sr / hop))
            if win_end_f > win_start_f:
                best_f = win_start_f + int(np.argmin(rms[win_start_f : win_end_f + 1]))
                cut_t = best_f * hop / sr
            else:
                cut_t = cur + max_chunk_sec
            final_regions.append((cur, cut_t))
            cur = max(cur + 1.0, cut_t - 0.15)
        if e_pad - cur >= 0.4:
            final_regions.append((cur, e_pad))

    return final_regions


def transcribe_vocals_to_lyrics(
    vocals_path: Path,
    *,
    title: str | None = None,
    model_size: str = "small",
    language: str | None = None,
) -> tuple[list[LyricLineSchema], str]:
    """
    Chạy faster-whisper trực tiếp trên các đoạn có giọng hát thực tế của track vocals.mp3
    (đã tách bởi Demucs) để lấy trọn vẹn lời bài hát kèm mốc thời gian chuẩn từng câu/chữ.
    """
    _register_cuda_dll_directories()

    import ctranslate2
    from faster_whisper import WhisperModel

    sr = 16000
    y_vocals, _ = librosa.load(str(vocals_path), sr=sr, mono=True)
    regions = _detect_vocal_regions(y_vocals, sr=sr)
    if not regions:
        return [], "No vocals detected"

    lang = language or _guess_language_from_title(title)
    use_cuda = ctranslate2.get_cuda_device_count() > 0

    model = None
    device_used = "CPU"
    try:
        if use_cuda:
            try:
                model = WhisperModel(model_size, device="cuda", compute_type="int8")
                device_used = "CUDA GPU"
            except Exception:
                model = WhisperModel(model_size, device="cpu", compute_type="int8")
                device_used = "CPU (fallback)"
        else:
            model = WhisperModel(model_size, device="cpu", compute_type="int8")
            device_used = "CPU"

        initial_prompt = f"Lời bài hát tiếng Việt: {title}" if lang == "vi" and title else None
        lines: list[LyricLineSchema] = []

        for region_start, region_end in regions:
            s_idx = int(region_start * sr)
            e_idx = min(len(y_vocals), int(region_end * sr))
            chunk = y_vocals[s_idx:e_idx].astype(np.float32, copy=False)
            if len(chunk) < int(0.4 * sr):
                continue

            segments, _info = model.transcribe(
                chunk,
                language=lang,
                initial_prompt=initial_prompt,
                beam_size=5,
                vad_filter=False,
                no_speech_threshold=0.80,
                log_prob_threshold=-1.3,
                word_timestamps=True,
                condition_on_previous_text=False,
            )

            for seg in segments:
                if getattr(seg, "no_speech_prob", 0.0) > 0.85:
                    continue
                seg_words = getattr(seg, "words", None)
                if seg_words:
                    word_tuples = [
                        (
                            region_start + float(w.start),
                            region_start + float(w.end),
                            str(w.word),
                        )
                        for w in seg_words
                        if w.word and str(w.word).strip()
                    ]
                    lines.extend(_split_words_into_lines(word_tuples))
                else:
                    text = re.sub(r"\s+", " ", str(seg.text or "")).strip()
                    if not _is_hallucination(text):
                        start_t = max(0.0, round(region_start + float(seg.start), 3))
                        end_t = max(start_t + 0.4, round(region_start + float(seg.end), 3))
                        lines.append(LyricLineSchema(start=start_t, end=end_t, text=text))

        lines.sort(key=lambda item: item.start)
        return lines, device_used
    finally:
        del model
        gc.collect()
        try:
            import torch

            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        except Exception:
            pass
