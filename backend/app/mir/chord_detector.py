from __future__ import annotations

from dataclasses import dataclass

import librosa
import numpy as np

from app.mir.beat_tracker import BeatTrackingResult
from app.mir.btc_chord_model import predict_btc_chord_probs
from app.songs.schemas import BarSchema, ChordEventSchema

# 24 hợp âm cơ bản: 0..11 là 12 hợp âm Trưởng, 12..23 là 12 hợp âm Thứ
PITCH_CLASSES_SHARP = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
PITCH_CLASSES_FLAT = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"]

CHORD_LABELS_SHARP: list[str] = [
    *PITCH_CLASSES_SHARP,
    *[f"{n}m" for n in PITCH_CLASSES_SHARP],
]
CHORD_LABELS_FLAT: list[str] = [
    *PITCH_CLASSES_FLAT,
    *[f"{n}m" for n in PITCH_CLASSES_FLAT],
]


def build_chord_templates() -> np.ndarray:
    """Tạo ma trận template (24 x 12) chuẩn hóa L2 cho 12 hợp âm Trưởng & 12 hợp âm Thứ."""
    templates = np.zeros((24, 12), dtype=np.float64)
    for root in range(12):
        # Major triad: root (1.0), major 3rd (+4, 0.85), perfect 5th (+7, 0.78)
        templates[root, root] = 1.0
        templates[root, (root + 4) % 12] = 0.85
        templates[root, (root + 7) % 12] = 0.78

        # Minor triad: root (1.0), minor 3rd (+3, 0.85), perfect 5th (+7, 0.78)
        templates[12 + root, root] = 1.0
        templates[12 + root, (root + 3) % 12] = 0.85
        templates[12 + root, (root + 7) % 12] = 0.78

    norms = np.linalg.norm(templates, axis=1, keepdims=True)
    return templates / np.maximum(norms, 1e-8)


CHORD_TEMPLATES = build_chord_templates()


def _build_harmonic_affinity_matrix() -> np.ndarray:
    """
    Điểm thưởng nhỏ cho các bước chuyển hòa âm tự nhiên (vòng bậc 5, song song Trưởng/Thứ, bậc IV/V)
    giúp thuật toán Viterbi hạn chế các cú nhảy vô lý.
    """
    affinity = np.zeros((24, 24), dtype=np.float64)
    for i in range(24):
        root_i = i % 12
        is_min_i = i >= 12
        for j in range(24):
            if i == j:
                continue
            root_j = j % 12
            is_min_j = j >= 12
            interval = (root_j - root_i) % 12
            # Vòng bậc 5 (Lên 5 hoặc lên 4 bán cung = 7 hoặc 5)
            if interval in (5, 7):
                affinity[i, j] += 0.08
            # Hợp âm song song (vd C <-> Am, G <-> Em)
            if (not is_min_i and is_min_j and interval == 9) or (
                is_min_i and not is_min_j and interval == 3
            ):
                affinity[i, j] += 0.10
            # Chuyển liền bậc (vd F -> G, Am -> G)
            if interval in (2, 10):
                affinity[i, j] += 0.04
    return affinity


HARMONIC_AFFINITY = _build_harmonic_affinity_matrix()


def _viterbi_from_emissions(
    emissions: np.ndarray,
    beats_per_bar: int = 4,
    *,
    change_penalties: tuple[float, float, float] = (0.22, 0.52, 1.35),
    affinity_scale: float = 1.0,
) -> list[int]:
    """Giải mã Viterbi toàn cục từ ma trận điểm emission (24, T)."""
    num_beats = emissions.shape[1]
    if num_beats == 0:
        return []

    dp = np.zeros((24, num_beats), dtype=np.float64)
    backptr = np.zeros((24, num_beats), dtype=np.int32)
    dp[:, 0] = emissions[:, 0]

    mid_beat_0based = 3 if beats_per_bar == 6 else (beats_per_bar // 2)
    p_bar, p_mid, p_weak = change_penalties
    aff = HARMONIC_AFFINITY * affinity_scale

    for t in range(1, num_beats):
        beat_pos = t % beats_per_bar
        if beat_pos == 0:
            change_penalty = p_bar
        elif beat_pos == mid_beat_0based:
            change_penalty = p_mid
        else:
            change_penalty = p_weak

        trans = np.full((24, 24), -change_penalty, dtype=np.float64) + aff
        np.fill_diagonal(trans, 0.0)

        scores = dp[:, t - 1 : t] + trans
        best_prev = np.argmax(scores, axis=0)
        backptr[:, t] = best_prev
        dp[:, t] = scores[best_prev, np.arange(24)] + emissions[:, t]

    path = [0] * num_beats
    path[-1] = int(np.argmax(dp[:, -1]))
    for t in range(num_beats - 2, -1, -1):
        path[t] = int(backptr[path[t + 1], t + 1])
    return path


def viterbi_decode_chords(
    beat_chroma: np.ndarray,
    beats_per_bar: int = 4,
) -> list[int]:
    """
    Thuật toán Viterbi nhận diện chuỗi hợp âm theo phách — ưu tiên chuyển hợp âm ở phách 1 / giữa ô.
    beat_chroma: ma trận (12, T) đã chuẩn hóa theo từng phách.
    Trả về danh sách chỉ số trạng thái 0..23 dài T.
    """
    if beat_chroma.shape[1] == 0:
        return []

    col_norms = np.linalg.norm(beat_chroma, axis=0, keepdims=True)
    norm_chroma = beat_chroma / np.maximum(col_norms, 1e-8)
    emissions = CHORD_TEMPLATES @ norm_chroma
    return _viterbi_from_emissions(emissions, beats_per_bar=beats_per_bar)


def _sync_btc_probs_to_beats(
    probs_24: np.ndarray,
    frame_times: np.ndarray,
    beat_times: list[float],
    total_duration: float,
) -> np.ndarray:
    """Gom xác suất 24 hợp âm từ khung 92ms của BTC Transformer về từng phách thực tế."""
    n_beats = len(beat_times)
    if n_beats == 0:
        return np.mean(probs_24, axis=1, keepdims=True)

    beat_probs = np.zeros((24, n_beats), dtype=np.float64)
    for b_idx, t0 in enumerate(beat_times):
        t1 = beat_times[b_idx + 1] if b_idx + 1 < n_beats else total_duration
        i0 = int(np.searchsorted(frame_times, t0))
        i1 = int(np.searchsorted(frame_times, max(t0 + 0.05, t1)))
        i0 = max(0, min(len(frame_times) - 1, i0))
        i1 = max(i0 + 1, min(len(frame_times), i1))
        # Dùng trung bình xác suất trên khoảng phách [t0, t1]
        beat_probs[:, b_idx] = np.mean(probs_24[:, i0:i1], axis=1)

    return beat_probs


@dataclass
class ChordDetectionResult:
    beat_chord_ids: list[int]
    global_chroma: np.ndarray
    bars: list[BarSchema]
    chord_change_rate: float
    minor_ratio: float


def format_bars_with_chords(
    beat_tracking: BeatTrackingResult,
    beat_chord_ids: list[int],
    prefer_flats: bool = False,
) -> tuple[list[BarSchema], float, float]:
    """Đóng gói chuỗi hợp âm theo phách thành BarSchema gọn sạch (chỉ giữ sự kiện đổi hợp âm)."""
    labels = CHORD_LABELS_FLAT if prefer_flats else CHORD_LABELS_SHARP
    bars_out: list[BarSchema] = []
    total_changes = 0
    minor_beats = 0
    total_beats_counted = 0

    for bar_info in beat_tracking.bars:
        bar_chords: list[ChordEventSchema] = []
        last_chord_in_bar: int | None = None

        for local_idx, global_beat_idx in enumerate(bar_info.beat_indices):
            if global_beat_idx >= len(beat_chord_ids):
                continue
            cid = beat_chord_ids[global_beat_idx]
            total_beats_counted += 1
            if cid >= 12:
                minor_beats += 1

            beat_num = local_idx + 1
            if beat_num == 1 or cid != last_chord_in_bar:
                bar_chords.append(ChordEventSchema(beat=beat_num, chord=labels[cid]))
                if last_chord_in_bar is not None and cid != last_chord_in_bar:
                    total_changes += 1
                last_chord_in_bar = cid

        if not bar_chords:
            bar_chords.append(ChordEventSchema(beat=1, chord="C"))

        bars_out.append(
            BarSchema(
                bar_index=bar_info.bar_index,
                start=bar_info.start,
                end=bar_info.end,
                energy=bar_info.energy_level,
                section=bar_info.section,
                chords=bar_chords,
            )
        )

    # Đếm thêm số lần đổi hợp âm giữa các ô liên tiếp
    for i in range(1, len(bars_out)):
        prev_last = bars_out[i - 1].chords[-1].chord
        curr_first = bars_out[i].chords[0].chord
        if curr_first != prev_last:
            total_changes += 1

    chord_change_rate = float(total_changes) / float(max(1, len(bars_out)))
    minor_ratio = float(minor_beats) / float(max(1, total_beats_counted))
    return bars_out, round(chord_change_rate, 3), round(minor_ratio, 3)


def detect_chords(
    y: np.ndarray,
    sr: int,
    beat_tracking: BeatTrackingResult,
    hop_length: int = 512,
    use_btc: bool = True,
) -> ChordDetectionResult:
    """
    Nhận diện hợp âm chuẩn phòng thu:
    - Ưu tiên 1: Mạng Deep Learning **BTC Bi-Directional Transformer** (PyTorch CUDA/CPU, 144-bin Log-CQT)
      kết hợp Beat-Sync Log-Probability Viterbi (chuẩn kiến trúc Moises / ChordMini).
    - Fallback tự động: HPSS Harmonic Chroma CQT + Viterbi (khi chưa tải trọng số BTC hoặc audio cực ngắn).
    """
    beat_chord_ids: list[int] | None = None
    global_chroma: np.ndarray | None = None
    total_dur = float(len(y)) / float(max(1, sr))

    # Thử chạy BTC Bi-Directional Transformer trên audio thực (>= 8s để có đủ ngữ cảnh Transformer)
    # Khi BTC chạy thành công, bỏ qua bước HPSS CPU nặng (~25s) và suy global_chroma sạch trực tiếp từ BTC!
    if use_btc and total_dur >= 8.0:
        try:
            btc_out = predict_btc_chord_probs(y, sr=sr)
            if btc_out is not None:
                probs_24, frame_times = btc_out
                beat_probs = _sync_btc_probs_to_beats(
                    probs_24,
                    frame_times,
                    beat_tracking.beat_times,
                    total_dur,
                )
                # Log-likelihood emission cho Viterbi (phạt nhẹ chuyển hợp âm ở phách 1, chặt ở phách phụ)
                log_emissions = np.log(np.clip(beat_probs, 1e-4, 1.0))
                beat_chord_ids = _viterbi_from_emissions(
                    log_emissions,
                    beats_per_bar=beat_tracking.beats_per_bar,
                    change_penalties=(0.55, 1.35, 3.20),
                    affinity_scale=2.2,
                )
                global_chroma = CHORD_TEMPLATES.T @ np.mean(probs_24, axis=1)
        except Exception:
            beat_chord_ids = None

    if beat_chord_ids is None or global_chroma is None:
        y_harmonic = librosa.effects.harmonic(y=y, margin=3.0)
        chroma = librosa.feature.chroma_cqt(
            y=y_harmonic,
            sr=sr,
            hop_length=hop_length,
            bins_per_octave=36,
        )
        global_chroma = np.mean(chroma, axis=1)

        beat_frames = beat_tracking.beat_frames
        if len(beat_frames) == 0:
            beat_chroma = global_chroma[:, np.newaxis]
        else:
            beat_chroma = librosa.util.sync(
                chroma,
                beat_frames,
                aggregate=np.median,
            )
            if beat_chroma.shape[1] > len(beat_frames):
                beat_chroma = beat_chroma[:, -len(beat_frames) :]

        beat_chord_ids = viterbi_decode_chords(beat_chroma, beats_per_bar=beat_tracking.beats_per_bar)

    bars, change_rate, minor_ratio = format_bars_with_chords(
        beat_tracking,
        beat_chord_ids,
        prefer_flats=False,
    )

    return ChordDetectionResult(
        beat_chord_ids=beat_chord_ids,
        global_chroma=global_chroma,
        bars=bars,
        chord_change_rate=change_rate,
        minor_ratio=minor_ratio,
    )
