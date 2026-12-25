from __future__ import annotations

import time
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import Path

import librosa

from app.core.config import settings
from app.mir.beat_tracker import (
    halve_double_time_if_needed,
    realign_bars_to_chords,
    track_beats_and_bars,
)
from app.mir.chord_detector import detect_chords, format_bars_with_chords
from app.mir.key_capo import detect_key_and_capo
from app.mir.rhythm_classifier import classify_rhythm
from app.songs.schemas import AudioUrlsSchema, SongAnalysisSchema

ProgressCallback = Callable[[int, str], None]


def analyze_audio_file(
    audio_path: Path,
    video_id: str,
    title: str,
    artist: str | None = None,
    audio_urls: AudioUrlsSchema | None = None,
    on_progress: ProgressCallback | None = None,
) -> SongAnalysisSchema:
    """
    Chạy toàn bộ pipeline MIR trên 1 file audio (.wav/.mp3):
    1. Tải audio mono 22050Hz
    2. Bắt BPM, beat timestamps, nhịp & năng lượng từng ô
    3. Tách harmonic (HPSS) -> Chroma CQT -> giải mã hợp âm bằng Viterbi
    4. Xác định Tông (Krumhansl–Schmuckler) & gợi ý Capo dễ bấm
    5. Phân loại điệu đàn & giải thích lý do
    """
    t0 = time.perf_counter()

    def report(pct: int, msg: str) -> None:
        if on_progress:
            on_progress(pct, msg)

    report(20, "Đang nạp tín hiệu âm thanh...")
    y, sr = librosa.load(str(audio_path), sr=settings.MIR_SAMPLE_RATE, mono=True)

    report(40, "Đang phân tích BPM, nhịp và chia ô nhịp...")
    beat_res = track_beats_and_bars(y, int(sr))

    report(65, "Đang nhận diện hợp âm bằng AI Transformer (BTC + Viterbi)...")
    chord_res = detect_chords(y, int(sr), beat_res)

    report(76, "Đang chuẩn hóa nhịp (chống nhanh x2) và căn lại phách 1...")
    beat_res, aligned_chord_ids = halve_double_time_if_needed(beat_res, chord_res.beat_chord_ids)
    beat_res = realign_bars_to_chords(beat_res, aligned_chord_ids)

    report(82, "Đang xác định Tông bài hát và tính ngăn Capo tối ưu...")
    key_capo = detect_key_and_capo(chord_res.global_chroma, aligned_chord_ids)

    # Định dạng lại tên hợp âm theo dấu thăng/giáng đúng với Tông vừa tìm được
    bars, change_rate, minor_ratio = format_bars_with_chords(
        beat_res,
        aligned_chord_ids,
        prefer_flats=key_capo.prefer_flats,
    )

    report(92, "Đang phân loại điệu đàn nên đệm...")
    best_rhythm, rhythm_preds = classify_rhythm(
        bpm=beat_res.bpm,
        time_signature=beat_res.time_signature,
        onset_density=beat_res.onset_density,
        syncopation_score=beat_res.syncopation_score,
        chord_change_rate=change_rate,
        minor_ratio=minor_ratio,
    )

    elapsed = round(time.perf_counter() - t0, 2)
    report(100, "Phân tích hoàn tất!")

    return SongAnalysisSchema(
        video_id=video_id,
        title=title,
        artist=artist,
        bpm=beat_res.bpm,
        time_signature=beat_res.time_signature,
        beats_per_bar=beat_res.beats_per_bar,
        key=key_capo.key,
        suggested_capo=key_capo.suggested_capo,
        play_key=key_capo.play_key,
        suggested_rhythm=best_rhythm,
        rhythm_predictions=rhythm_preds,
        beats=beat_res.beat_times,
        bars=bars,
        audio_urls=audio_urls,
        analyzed_at=datetime.now(timezone.utc).isoformat(timespec="seconds"),
        processing_seconds=elapsed,
    )


if __name__ == "__main__":
    import sys

    if len(sys.argv) < 2:
        print("Cách dùng: python -m app.mir.pipeline <duong_dan_file_nhac>")
        raise SystemExit(1)

    target = Path(sys.argv[1])
    res = analyze_audio_file(
        audio_path=target,
        video_id=target.stem,
        title=target.stem,
        on_progress=lambda pct, msg: print(f"[{pct:3d}%] {msg}"),
    )
    print(f"\nKết quả: {res.title}")
    print(f"  Tông: {res.key} | Capo {res.suggested_capo} (thế {res.play_key})")
    print(f"  BPM: {res.bpm} | Nhịp: {res.time_signature} | Số ô: {len(res.bars)}")
    print(f"  Điệu gợi ý: {res.suggested_rhythm} ({res.processing_seconds}s)")
    print("  8 ô đầu:", [" ".join(c.chord for c in b.chords) for b in res.bars[:8]])
