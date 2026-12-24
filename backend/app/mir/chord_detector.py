from __future__ import annotations

from dataclasses import dataclass

import librosa
import numpy as np

from app.mir.beat_tracker import BeatTrackingResult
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


def viterbi_decode_chords(
    beat_chroma: np.ndarray,
    beats_per_bar: int = 4,
) -> list[int]:
    """
    Thuật toán Viterbi nhận diện chuỗi hợp âm theo phách — ưu tiên chuyển hợp âm ở phách 1 / giữa ô.
    beat_chroma: ma trận (12, T) đã chuẩn hóa theo từng phách.
    Trả về danh sách chỉ số trạng thái 0..23 dài T.
    """
    num_beats = beat_chroma.shape[1]
    if num_beats == 0:
        return []

    # Chuẩn hóa từng cột chroma để tính cosine similarity với 24 template
    col_norms = np.linalg.norm(beat_chroma, axis=0, keepdims=True)
    norm_chroma = beat_chroma / np.maximum(col_norms, 1e-8)
    # Emission score (24, T) nằm trong [0, 1]
    emissions = CHORD_TEMPLATES @ norm_chroma

    dp = np.zeros((24, num_beats), dtype=np.float64)
    backptr = np.zeros((24, num_beats), dtype=np.int32)
    dp[:, 0] = emissions[:, 0]

    mid_beat_0based = 3 if beats_per_bar == 6 else (beats_per_bar // 2)

    for t in range(1, num_beats):
        beat_pos = t % beats_per_bar
        # Phạt chuyển hợp âm theo vị trí phách trong ô (Viterbi ưu tiên phách 1 / giữa ô)
        if beat_pos == 0:
            change_penalty = 0.22  # Phách 1: dễ đổi hợp âm nhất
        elif beat_pos == mid_beat_0based:
            change_penalty = 0.52  # Giữa ô (phách 3 ở 4/4, phách 4 ở 6/8): đổi khi chứng cứ rõ
        else:
            change_penalty = 1.35  # Phách phụ (2, 4): phạt nặng để tránh nhảy hợp âm do luyến láy

        # Transition matrix tại bước t: giữ nguyên = 0, đổi sang trạng thái khác = -change_penalty + affinity
        trans = np.full((24, 24), -change_penalty, dtype=np.float64) + HARMONIC_AFFINITY
        np.fill_diagonal(trans, 0.0)

        # scores[prev, curr] = dp[prev, t-1] + trans[prev, curr]
        scores = dp[:, t - 1 : t] + trans
        best_prev = np.argmax(scores, axis=0)
        backptr[:, t] = best_prev
        dp[:, t] = scores[best_prev, np.arange(24)] + emissions[:, t]

    # Truy vết ngược tìm chuỗi tối ưu toàn cục
    path = [0] * num_beats
    path[-1] = int(np.argmax(dp[:, -1]))
    for t in range(num_beats - 2, -1, -1):
        path[t] = int(backptr[path[t + 1], t + 1])
    return path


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
) -> ChordDetectionResult:
    """Tách thành phần hòa âm (HPSS) -> trích Chroma CQT theo phách -> giải mã bằng Viterbi."""
    # Lọc bỏ trống/percussive trước khi tính Chroma để hợp âm sạch hơn rõ rệt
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
        # librosa.util.sync trả về số cột = len(beat_frames) + 1 (thêm đoạn đầu 0..beat[0])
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
