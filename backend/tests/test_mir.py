from __future__ import annotations

import numpy as np

from app.mir.chord_detector import (
    CHORD_LABELS_FLAT,
    CHORD_TEMPLATES,
    _sync_btc_probs_to_beats,
    _viterbi_from_emissions,
    viterbi_decode_chords,
)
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


def test_btc_prob_sync_and_log_viterbi_decodes_clean_ballad_progression() -> None:
    """
    Kiểm thử gom xác suất frame 92ms của BTC Transformer về từng phách
    và giải mã Log-Probability Viterbi: Am(21) -> G(7) -> Em(16) -> F(5).
    """
    n_frames = 160  # 16 giây ở 10 frame/giây
    frame_times = np.arange(n_frames, dtype=np.float64) * 0.1
    probs = np.full((24, n_frames), 0.002, dtype=np.float64)
    # 4 ô nhịp, mỗi ô 4 giây (4 phách x 1.0s)
    bar_cids = [21, 7, 16, 5]  # Am, G, Em, F
    for bar_i, cid in enumerate(bar_cids):
        probs[cid, bar_i * 40 : (bar_i + 1) * 40] = 0.85
    # Thêm 1 frame nhiễu ngắn ở giữa ô 1 (phách 2)
    probs[:, 14:16] = 0.002
    probs[1, 14:16] = 0.80  # nhiễu C# thoáng qua 0.2s
    probs /= probs.sum(axis=0, keepdims=True)

    beat_times = [float(i) for i in range(16)]
    beat_probs = _sync_btc_probs_to_beats(probs, frame_times, beat_times, total_duration=16.0)
    assert beat_probs.shape == (24, 16)

    log_em = np.log(np.clip(beat_probs, 1e-4, 1.0))
    decoded = _viterbi_from_emissions(
        log_em,
        beats_per_bar=4,
        change_penalties=(0.55, 1.35, 3.20),
        affinity_scale=2.2,
    )
    assert decoded[0:4] == [21, 21, 21, 21]
    assert decoded[4:8] == [7, 7, 7, 7]
    assert decoded[8:12] == [16, 16, 16, 16]
    assert decoded[12:16] == [5, 5, 5, 5]
