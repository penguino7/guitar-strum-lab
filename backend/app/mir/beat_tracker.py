from __future__ import annotations

from dataclasses import dataclass

import librosa
import numpy as np

from app.songs.schemas import EnergyLevel, SectionType, TimeSignature


@dataclass
class BarBeatInfo:
    bar_index: int
    start: float
    end: float
    beat_indices: list[int]
    rms_energy: float
    energy_level: EnergyLevel
    section: SectionType


@dataclass
class BeatTrackingResult:
    bpm: float
    time_signature: TimeSignature
    beats_per_bar: int
    beat_times: list[float]
    beat_frames: np.ndarray
    bars: list[BarBeatInfo]
    onset_density: float
    syncopation_score: float


def _estimate_meter(onset_env: np.ndarray, beat_frames: np.ndarray) -> tuple[TimeSignature, int]:
    """Ước lượng sơ bộ nhịp 4/4 hay 6/8 dựa trên chu kỳ nhấn mạnh của onset theo từng phách."""
    if len(beat_frames) < 12:
        return "4/4", 4

    beat_strength = librosa.util.sync(
        onset_env[np.newaxis, :],
        beat_frames,
        aggregate=np.mean,
    )[0]
    beat_strength = beat_strength - np.mean(beat_strength)
    norm = float(np.dot(beat_strength, beat_strength))
    if norm <= 1e-8:
        return "4/4", 4

    def autocorr(lag: int) -> float:
        if lag >= len(beat_strength):
            return 0.0
        return float(np.dot(beat_strength[:-lag], beat_strength[lag:]) / norm)

    score_4 = autocorr(4) + 0.5 * autocorr(8)
    score_6 = autocorr(6) + 0.65 * autocorr(3)

    # Chỉ chọn 6/8 khi tín hiệu chu kỳ 3/6 vượt trội rõ ràng so với 4/4
    if score_6 > score_4 + 0.14:
        return "6/8", 6
    return "4/4", 4


def _find_downbeat_offset(onset_env: np.ndarray, beat_frames: np.ndarray, beats_per_bar: int) -> int:
    """Tìm độ lệch phách 1 (0..beats_per_bar-1) tối ưu năng lượng đầu ô nhịp."""
    if len(beat_frames) < beats_per_bar * 2:
        return 0

    beat_strength = librosa.util.sync(
        onset_env[np.newaxis, :],
        beat_frames,
        aggregate=np.max,
    )[0]

    best_offset = 0
    best_score = -1.0
    for offset in range(beats_per_bar):
        score = float(np.mean(beat_strength[offset::beats_per_bar]))
        if score > best_score:
            best_score = score
            best_offset = offset
    return best_offset


def track_beats_and_bars(y: np.ndarray, sr: int, hop_length: int = 512) -> BeatTrackingResult:
    """Bắt BPM, mốc thời gian từng phách, chia ô nhịp và phân loại năng lượng từng ô."""
    duration = float(len(y)) / float(sr) if len(y) > 0 else 0.0
    onset_env = librosa.onset.onset_strength(y=y, sr=sr, hop_length=hop_length)

    tempo_raw, beat_frames = librosa.beat.beat_track(
        onset_envelope=onset_env,
        sr=sr,
        hop_length=hop_length,
        trim=False,
    )
    bpm = float(np.atleast_1d(tempo_raw)[0]) if tempo_raw is not None else 90.0
    if bpm <= 0 or np.isnan(bpm):
        bpm = 90.0

    # Chuẩn hóa BPM về dải đệm guitar tự nhiên (55..155 BPM)
    while bpm > 165.0:
        bpm /= 2.0
    while bpm < 52.0:
        bpm *= 2.0

    # Fallback tạo lưới phách đều nếu bài quá êm không bắt được beat
    if len(beat_frames) < 4 and duration > 1.0:
        sec_per_beat = 60.0 / bpm
        beat_times_arr = np.arange(0.0, duration, sec_per_beat)
        beat_frames = librosa.time_to_frames(beat_times_arr, sr=sr, hop_length=hop_length)
    else:
        beat_times_arr = librosa.frames_to_time(beat_frames, sr=sr, hop_length=hop_length)

    time_sig, beats_per_bar = _estimate_meter(onset_env, beat_frames)
    offset = _find_downbeat_offset(onset_env, beat_frames, beats_per_bar)

    # Căn lại mảng phách bắt đầu từ phách 1 đầu tiên
    aligned_frames = beat_frames[offset:]
    aligned_times = beat_times_arr[offset:]
    if len(aligned_frames) < beats_per_bar:
        aligned_frames = beat_frames
        aligned_times = beat_times_arr

    # Tính RMS energy theo khung để đánh giá cao trào từng ô nhịp
    rms = librosa.feature.rms(y=y, hop_length=hop_length)[0]
    raw_bars: list[tuple[int, float, float, list[int], float]] = []
    sec_per_beat = 60.0 / bpm

    num_full_bars = len(aligned_frames) // beats_per_bar
    for bar_idx in range(num_full_bars):
        b_start_idx = bar_idx * beats_per_bar
        b_end_idx = b_start_idx + beats_per_bar
        beat_indices = list(range(b_start_idx, b_end_idx))

        start_time = float(aligned_times[b_start_idx])
        if b_end_idx < len(aligned_times):
            end_time = float(aligned_times[b_end_idx])
        else:
            end_time = min(duration, start_time + beats_per_bar * sec_per_beat)

        f_start = int(aligned_frames[b_start_idx])
        f_end = (
            int(aligned_frames[b_end_idx])
            if b_end_idx < len(aligned_frames)
            else min(len(rms), f_start + int(beats_per_bar * sec_per_beat * sr / hop_length))
        )
        bar_rms = float(np.mean(rms[f_start:max(f_start + 1, f_end)])) if len(rms) > 0 else 0.0
        raw_bars.append((bar_idx, start_time, end_time, beat_indices, bar_rms))

    # Gán nhãn năng lượng (low / medium / high) theo phân vị của chính bài hát
    rms_values = np.array([b[4] for b in raw_bars], dtype=float)
    if len(rms_values) > 0:
        p33 = float(np.percentile(rms_values, 33))
        p66 = float(np.percentile(rms_values, 66))
    else:
        p33, p66 = 0.0, 0.0

    bars: list[BarBeatInfo] = []
    total_bars = len(raw_bars)
    for bar_idx, start_t, end_t, beat_indices, bar_rms in raw_bars:
        if bar_rms <= p33:
            energy: EnergyLevel = "low"
        elif bar_rms <= p66:
            energy = "medium"
        else:
            energy = "high"

        if bar_idx < min(2, total_bars) and energy == "low":
            section: SectionType = "intro"
        elif total_bars >= 8 and bar_idx >= total_bars - 2 and energy == "low":
            section = "outro"
        elif energy == "low":
            section = "verse"
        elif energy == "medium":
            section = "pre-chorus"
        else:
            section = "chorus"

        bars.append(
            BarBeatInfo(
                bar_index=bar_idx,
                start=round(start_t, 3),
                end=round(end_t, 3),
                beat_indices=beat_indices,
                rms_energy=bar_rms,
                energy_level=energy,
                section=section,
            )
        )

    # Tính mật độ onset & độ đảo phách (syncopation) phục vụ phân loại điệu đàn
    onset_frames = librosa.onset.onset_detect(
        onset_envelope=onset_env,
        sr=sr,
        hop_length=hop_length,
    )
    onset_density = (
        float(len(onset_frames)) / float(max(1, len(aligned_frames)))
    )

    # So sánh năng lượng ở giữa 2 phách (off-beat) với đúng đầu phách (on-beat)
    on_beat_vals: list[float] = []
    off_beat_vals: list[float] = []
    for i in range(len(aligned_frames) - 1):
        f1 = int(aligned_frames[i])
        f2 = int(aligned_frames[i + 1])
        mid = (f1 + f2) // 2
        if 0 <= f1 < len(onset_env):
            on_beat_vals.append(float(onset_env[f1]))
        if 0 <= mid < len(onset_env):
            off_beat_vals.append(float(onset_env[mid]))
    mean_on = float(np.mean(on_beat_vals)) if on_beat_vals else 1.0
    mean_off = float(np.mean(off_beat_vals)) if off_beat_vals else 0.0
    syncopation_score = float(np.clip(mean_off / max(mean_on, 1e-5), 0.0, 2.0))

    return BeatTrackingResult(
        bpm=round(bpm, 1),
        time_signature=time_sig,
        beats_per_bar=beats_per_bar,
        beat_times=[round(float(t), 3) for t in aligned_times],
        beat_frames=aligned_frames,
        bars=bars,
        onset_density=round(onset_density, 3),
        syncopation_score=round(syncopation_score, 3),
    )
