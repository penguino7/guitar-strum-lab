from __future__ import annotations

import math

from app.songs.schemas import RhythmPredictionSchema, RhythmStyle, TimeSignature


def classify_rhythm(
    bpm: float,
    time_signature: TimeSignature,
    onset_density: float,
    syncopation_score: float,
    chord_change_rate: float,
    minor_ratio: float,
) -> tuple[RhythmStyle, list[RhythmPredictionSchema]]:
    """
    Phân loại & gợi ý Top 3 điệu guitar kèm lý do giải thích tiếng Việt.
    (Giai đoạn 2: Rule-based chấm điểm 6 đặc trưng MIR; Giai đoạn 4 có thể thay bằng model XGBoost).
    """
    scores: dict[RhythmStyle, float] = {}
    reasons: dict[RhythmStyle, str] = {}

    if time_signature in ("6/8", "3/4"):
        # Nhóm nhịp 3 / 6
        slow_rock_score = 2.6 + (0.6 if 55 <= bpm <= 95 else 0.0) + (0.3 if onset_density >= 0.9 else 0.0)
        valse_score = 1.8 + (0.5 if 75 <= bpm <= 135 else 0.0) + (0.3 if onset_density < 1.1 else 0.0)
        scores["slow-rock"] = slow_rock_score
        scores["valse"] = valse_score
        reasons["slow-rock"] = (
            f"Nhịp {time_signature} (~{bpm:.0f} BPM), phù hợp rải 6 dây và nhấn phách 1 & 4."
        )
        reasons["valse"] = (
            f"Nhịp {time_signature} bồng bềnh (~{bpm:.0f} BPM), hợp kiểu đệm Bùm – Chát – Chát."
        )
    else:
        # Nhóm nhịp 4/4
        # 1. Ballad: 58..92 BPM, onset vừa phải, hợp âm đổi đều (~0.7..1.5 lần/ô)
        ballad_s = 2.2
        if 55 <= bpm <= 92:
            ballad_s += 1.4
        elif bpm <= 105:
            ballad_s += 0.5
        if onset_density <= 1.65:
            ballad_s += 0.5
        if 0.5 <= chord_change_rate <= 1.6:
            ballad_s += 0.3
        scores["ballad"] = ballad_s
        reasons["ballad"] = (
            f"Nhịp 4/4 chậm–vừa (~{bpm:.0f} BPM), mật độ nốt êm ({onset_density:.1f}/phách), "
            "rất hợp rải nhẹ ở Verse và quạt chả ở Chorus."
        )

        # 2. Blue: 65..105 BPM, nhiều hợp âm thứ, nhịp vừa
        blue_s = 1.4
        if 65 <= bpm <= 108:
            blue_s += 0.9
        if minor_ratio >= 0.4:
            blue_s += 0.65
        if 0.45 <= syncopation_score <= 1.1:
            blue_s += 0.35
        scores["blue"] = blue_s
        reasons["blue"] = (
            f"Tỷ lệ hợp âm thứ {int(minor_ratio * 100)}% ở {bpm:.0f} BPM — hợp đệm Blue nhấn phách 2–4 sâu lắng."
        )

        # 3. Funk / Groove: 90..122 BPM, onset dày + đảo phách cao
        funk_s = 1.0
        if 88 <= bpm <= 125:
            funk_s += 1.25
        if onset_density >= 1.55:
            funk_s += 0.9
        if syncopation_score >= 0.72:
            funk_s += 0.85
        scores["funk"] = funk_s
        reasons["funk"] = (
            f"Tempo {bpm:.0f} BPM kèm độ đảo phách cao ({syncopation_score:.2f}) — hợp quạt liên tục Funky có chát."
        )

        # 4. Disco: 108..145 BPM, đều nhịp, năng lượng sôi động
        disco_s = 0.9
        if 108 <= bpm <= 148:
            disco_s += 1.7
        if onset_density >= 1.4:
            disco_s += 0.6
        if syncopation_score < 0.85:
            disco_s += 0.4
        scores["disco"] = disco_s
        reasons["disco"] = (
            f"Nhịp 4/4 nhanh sôi động (~{bpm:.0f} BPM), tiết tấu đều chắc — rất hợp quạt Disco."
        )

        # 5. Bossa Nova: 75..115 BPM, syncopation trung bình-cao, mượt nhẹ
        bossa_s = 1.0
        if 72 <= bpm <= 115:
            bossa_s += 0.85
        if syncopation_score >= 0.65:
            bossa_s += 0.75
        if onset_density <= 1.7:
            bossa_s += 0.35
        scores["bossa-nova"] = bossa_s
        reasons["bossa-nova"] = (
            f"Có độ đảo phách mềm ({syncopation_score:.2f}) ở {bpm:.0f} BPM — đánh Bossa Nova cùng hợp âm màu sẽ rất chill."
        )

        # 6. Bolero: 68..96 BPM, nhiều hợp âm thứ, đổi hợp âm chậm hơn
        bolero_s = 0.8
        if 68 <= bpm <= 96:
            bolero_s += 0.9
        if minor_ratio >= 0.55:
            bolero_s += 0.75
        if chord_change_rate <= 0.9:
            bolero_s += 0.4
        scores["bolero"] = bolero_s
        reasons["bolero"] = (
            f"Hòa âm trữ tình ({int(minor_ratio * 100)}% hợp âm thứ) ở {bpm:.0f} BPM — có thể đệm kiểu Bolero."
        )

    # Softmax quy đổi điểm số thành xác suất tin cậy (0..1)
    max_s = max(scores.values())
    exp_map = {k: math.exp(v - max_s) for k, v in scores.items()}
    total_exp = sum(exp_map.values())

    ranked = sorted(
        ((style, exp_map[style] / total_exp) for style in scores),
        key=lambda item: item[1],
        reverse=True,
    )

    top_predictions = [
        RhythmPredictionSchema(
            style=style,
            confidence=round(conf, 3),
            reason=reasons.get(style),
        )
        for style, conf in ranked[:3]
    ]

    best_style = top_predictions[0].style
    return best_style, top_predictions
