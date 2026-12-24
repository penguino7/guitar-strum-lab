from __future__ import annotations

import numpy as np

from app.mir.chord_detector import CHORD_LABELS_FLAT, CHORD_TEMPLATES, viterbi_decode_chords
from app.mir.key_capo import detect_key_and_capo
from app.mir.rhythm_classifier import classify_rhythm


def test_viterbi_decodes_clean_chord_progression_and_suppresses_flicker() -> None:
    """
    Giả lập 16 phách (4 ô nhịp 4/4): Ab -> Eb -> Fm -> Db
    có chèn 1 phách nhiễu ở phách 2 ô 1 — Viterbi phải giữ sạch chuỗi hợp âm chính.
    """
    # Chỉ số trong 24 hợp âm: Ab=8, Eb=3, Fm=12+5=17, Db=1
    expected_bar_chords = [8, 3, 17, 1]
    chroma = np.zeros((12, 16), dtype=np.float64)

    for bar_idx, cid in enumerate(expected_bar_chords):
        for beat_in_bar in range(4):
            t = bar_idx * 4 + beat_in_bar
            chroma[:, t] = CHORD_TEMPLATES[cid]

    # Chèn nhiễu mạnh vào phách 2 của ô 1 (t=1) để kiểm tra Viterbi chống giật hợp âm
    chroma[:, 1] = 0.55 * CHORD_TEMPLATES[8] + 0.65 * CHORD_TEMPLATES[0]

    decoded = viterbi_decode_chords(chroma, beats_per_bar=4)
    assert len(decoded) == 16
    # Ô 1 giữ nguyên Ab kể cả tại phách 2 bị nhiễu
    assert decoded[0:4] == [8, 8, 8, 8]
    assert decoded[4:8] == [3, 3, 3, 3]
    assert decoded[8:12] == [17, 17, 17, 17]
    assert decoded[12:16] == [1, 1, 1, 1]


def test_key_and_capo_suggests_capo_1_for_ab_major() -> None:
    """Bài ở tông Ab (Ab - Eb - Fm - Db) phải tự động gợi ý Capo 1 để bấm thế G (G - D - Em - C)."""
    beat_ids = [8] * 8 + [3] * 4 + [17] * 4 + [1] * 4  # Ab, Eb, Fm, Db
    global_chroma = np.mean([CHORD_TEMPLATES[cid] for cid in beat_ids], axis=0)

    res = detect_key_and_capo(global_chroma, beat_ids)
    assert res.key == "Ab"
    assert res.suggested_capo == 1
    assert res.play_key == "G"
    assert res.prefer_flats is True
    assert CHORD_LABELS_FLAT[8] == "Ab"


def test_rhythm_classifier_distinguishes_ballad_funk_and_slow_rock() -> None:
    best_ballad, preds_ballad = classify_rhythm(
        bpm=66.0,
        time_signature="4/4",
        onset_density=1.1,
        syncopation_score=0.4,
        chord_change_rate=1.0,
        minor_ratio=0.35,
    )
    assert best_ballad == "ballad"
    assert len(preds_ballad) == 3
    assert preds_ballad[0].reason

    best_funk, _ = classify_rhythm(
        bpm=104.0,
        time_signature="4/4",
        onset_density=2.1,
        syncopation_score=0.95,
        chord_change_rate=1.0,
        minor_ratio=0.4,
    )
    assert best_funk == "funk"

    best_68, _ = classify_rhythm(
        bpm=72.0,
        time_signature="6/8",
        onset_density=1.2,
        syncopation_score=0.5,
        chord_change_rate=1.0,
        minor_ratio=0.3,
    )
    assert best_68 == "slow-rock"
