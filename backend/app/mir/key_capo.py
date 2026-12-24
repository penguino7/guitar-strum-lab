from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from app.mir.chord_detector import PITCH_CLASSES_FLAT, PITCH_CLASSES_SHARP

# Krumhansl–Schmuckler key profiles (chuẩn MIR xác định Tông Trưởng / Thứ)
MAJOR_PROFILE = np.array(
    [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
    dtype=np.float64,
)
MINOR_PROFILE = np.array(
    [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17],
    dtype=np.float64,
)

# Các tông nên hiển thị dấu giáng (b) thay vì dấu thăng (#) cho chuẩn nhạc lý
FLAT_PREFERRED_MAJOR = {1, 3, 5, 8, 10}  # Db, Eb, F, Ab, Bb
FLAT_PREFERRED_MINOR = {0, 2, 5, 7, 10}  # Cm, Dm, Fm, Gm, Bbm

# Bảng độ dễ bấm trên Guitar Acoustic theo trạng thái 0..23 (0..11 Trưởng, 12..23 Thứ)
OPEN_EASY_IDS = {
    0,   # C
    2,   # D
    4,   # E
    7,   # G
    9,   # A
    14,  # Dm
    16,  # Em
    21,  # Am
}
SEMI_EASY_IDS = {
    5,   # F
    11,  # B
    23,  # Bm
    18,  # F#m
}


@dataclass
class KeyCapoResult:
    key: str
    is_minor: bool
    prefer_flats: bool
    suggested_capo: int
    play_key: str


def _format_key_name(root_idx: int, is_minor: bool) -> tuple[str, bool]:
    prefer_flats = (
        root_idx in FLAT_PREFERRED_MINOR if is_minor else root_idx in FLAT_PREFERRED_MAJOR
    )
    name = PITCH_CLASSES_FLAT[root_idx] if prefer_flats else PITCH_CLASSES_SHARP[root_idx]
    return (f"{name}m" if is_minor else name), prefer_flats


def detect_key_and_capo(
    global_chroma: np.ndarray,
    beat_chord_ids: list[int],
) -> KeyCapoResult:
    """Xác định Tông gốc bằng Krumhansl–Schmuckler (kết hợp phân bố hợp âm) và gợi ý ngăn Capo tối ưu."""
    chroma_vec = np.array(global_chroma, dtype=np.float64)

    # Cộng thêm trọng số từ chuỗi hợp âm đã giải mã để xác định Tông chắc hơn
    chord_chroma = np.zeros(12, dtype=np.float64)
    for cid in beat_chord_ids:
        root = cid % 12
        is_min = cid >= 12
        chord_chroma[root] += 1.0
        chord_chroma[(root + (3 if is_min else 4)) % 12] += 0.65
        chord_chroma[(root + 7) % 12] += 0.5

    if np.sum(chord_chroma) > 0:
        chord_chroma = chord_chroma / np.max(chord_chroma)
    if np.max(chroma_vec) > 0:
        chroma_vec = chroma_vec / np.max(chroma_vec)

    combined = 0.55 * chroma_vec + 0.45 * chord_chroma

    best_corr = -999.0
    best_root = 0
    best_is_minor = False

    for root in range(12):
        shifted = np.roll(combined, -root)

        corr_maj = float(np.corrcoef(shifted, MAJOR_PROFILE)[0, 1])
        if corr_maj > best_corr:
            best_corr = corr_maj
            best_root = root
            best_is_minor = False

        corr_min = float(np.corrcoef(shifted, MINOR_PROFILE)[0, 1])
        if corr_min > best_corr:
            best_corr = corr_min
            best_root = root
            best_is_minor = True

    key_name, prefer_flats = _format_key_name(best_root, best_is_minor)

    # Tìm ngăn Capo (0..7) tối ưu độ dễ bấm thế mở trên đàn Guitar
    best_capo = 0
    best_playability = -1e9

    sample_ids = beat_chord_ids if beat_chord_ids else [best_root + (12 if best_is_minor else 0)]
    for capo in range(8):
        score = 0.0
        for cid in sample_ids:
            is_min = cid >= 12
            transposed_root = (cid % 12 - capo) % 12
            transposed_id = transposed_root + (12 if is_min else 0)
            if transposed_id in OPEN_EASY_IDS:
                score += 3.0
            elif transposed_id in SEMI_EASY_IDS:
                score += 0.8
            else:
                score -= 2.2

        # Chuẩn hóa theo độ dài bài + ưu tiên nhẹ capo thấp (0..5) để tiếng đàn thoáng tự nhiên
        avg_score = score / float(len(sample_ids)) - capo * 0.09
        if capo > 5:
            avg_score -= 0.35

        if avg_score > best_playability:
            best_playability = avg_score
            best_capo = capo

    play_root = (best_root - best_capo) % 12
    play_key, _ = _format_key_name(play_root, best_is_minor)

    return KeyCapoResult(
        key=key_name,
        is_minor=best_is_minor,
        prefer_flats=prefer_flats,
        suggested_capo=best_capo,
        play_key=play_key,
    )
