from __future__ import annotations

import numpy as np

from app.analysis.lyrics import (
    clean_song_queries,
    parse_json3,
    parse_lrc,
    parse_vtt,
    shift_lyrics,
)
from app.mir.beat_tracker import BeatTrackingResult, realign_bars_to_chords, track_beats_and_bars


def test_parse_lrc_timestamps_and_multi_tags():
    raw = """
    [ti:Anh Chưa Thương Em Đến Vậy Đâu]
    [00:10.50] Nếu một ngày em không còn nữa
    [00:15.00][01:20.00] Anh có thấy lòng mình trống vắng
    [00:19.50]
    """
    lines = parse_lrc(raw, duration=150.0)
    assert len(lines) == 3
    assert lines[0].start == 10.5
    assert lines[0].end == 15.0
    assert lines[0].text == "Nếu một ngày em không còn nữa"
    assert lines[1].start == 15.0
    assert lines[1].end == 19.5
    assert lines[2].start == 80.0
    assert lines[2].text == "Anh có thấy lòng mình trống vắng"


def test_parse_vtt_deduplicates_rolling_youtube_captions():
    vtt = """WEBVTT

00:00:05.000 --> 00:00:08.000
<c>Từ ngày em đi</c>

00:00:08.000 --> 00:00:11.000
Từ ngày em đi lòng anh quặn đau

00:00:11.000 --> 00:00:14.000
[Âm nhạc]
"""
    lines = parse_vtt(vtt)
    assert len(lines) == 2
    assert lines[0].text == "Từ ngày em đi"
    assert lines[0].end == 8.0
    assert lines[1].text == "lòng anh quặn đau"


def test_parse_json3_subtitles():
    payload = {
        "events": [
            {"tStartMs": 12500, "dDurationMs": 3200, "segs": [{"utf8": "Người ơi "}, {"utf8": "đừng xa nhé"}]},
            {"tStartMs": 16000, "dDurationMs": 2500, "segs": [{"utf8": "♪"}]},
        ]
    }
    lines = parse_json3(payload)
    assert len(lines) == 1
    assert lines[0].start == 12.5
    assert lines[0].end == 15.7
    assert lines[0].text == "Người ơi đừng xa nhé"


def test_clean_song_queries_strips_youtube_cover_noise():
    q1 = clean_song_queries("Chân Tình | Guitar Acoustic Cover | thaiengg - Thắng Nguyễn |")
    assert q1[0] == "Chân Tình"

    q2 = clean_song_queries(
        "Anh Chưa Thương Em Đến Vậy Đâu - Lady Mây | The Masked Singer Vietnam [Audio Lyrics]"
    )
    assert "Anh Chưa Thương Em Đến Vậy Đâu" in q2


def test_shift_lyrics_clamps_to_zero_and_supports_partial_from_index():
    lines = parse_lrc("[00:02.00] Câu đầu\n[00:10.00] Câu hai\n[00:18.00] Câu ba")
    shifted = shift_lyrics(lines, -3.0)
    assert shifted[0].start == 0.0
    assert shifted[1].start == 7.0

    partial = shift_lyrics(lines, 2.5, from_index=1)
    assert partial[0].start == 2.0  # Câu 0 giữ nguyên
    assert partial[1].start == 12.5
    assert partial[2].start == 20.5


def test_realign_bars_to_chords_recovers_after_two_beat_fill():
    # 4 ô chuẩn (16 phách) + 1 ô tỉa nối 2 phách + 5 ô chuẩn (20 phách) = 38 phách
    chord_ids = (
        [0, 0, 0, 0]
        + [7, 7, 7, 7]
        + [21, 21, 21, 21]
        + [5, 5, 5, 5]
        + [5, 5]  # tỉa nối thêm 2 phách làm lệch pha 2 phách
        + [0, 0, 0, 0]
        + [7, 7, 7, 7]
        + [21, 21, 21, 21]
        + [5, 5, 5, 5]
        + [0, 0, 0, 0]
    )
    n = len(chord_ids)
    beat_times = [round(i * 0.5, 3) for i in range(n)]
    beat_res = BeatTrackingResult(
        bpm=120.0,
        time_signature="4/4",
        beats_per_bar=4,
        beat_times=beat_times,
        beat_frames=np.arange(n),
        bars=[],
        onset_density=1.0,
        syncopation_score=0.2,
        beat_strengths=[1.0 if i in {0, 4, 8, 12, 18, 22, 26, 30, 34} else 0.4 for i in range(n)],
        beat_rms=[0.2] * n,
        duration=n * 0.5,
    )

    realigned = realign_bars_to_chords(beat_res, chord_ids)
    starts = [b.beat_indices[0] for b in realigned.bars]
    # Nửa sau bài hát phải khóa lại đúng phách 1 tại beat 18, 22, 26, 30, 34!
    assert 18 in starts
    assert 22 in starts
    assert 26 in starts
    assert 30 in starts
    assert 34 in starts


def test_section_labels_are_smoothed_in_four_bar_phrases():
    sr = 22050
    bpm = 100.0
    beat_sec = 60.0 / bpm
    total_beats = 64  # 16 ô nhịp 4/4
    duration = total_beats * beat_sec
    t = np.linspace(0.0, duration, int(sr * duration), endpoint=False)
    y = np.zeros_like(t)

    # Tạo tiếng trống/phách 4/4 nhấn mạnh phách 1, đồng thời cố tình dao động biên độ từng ô lẻ trong cụm 4 ô
    for b in range(total_beats):
        bar_idx = b // 4
        beat_in_bar = b % 4
        downbeat_boost = 1.45 if beat_in_bar == 0 else 0.75
        base_amp = 0.2 if bar_idx < 4 else (0.75 if bar_idx >= 12 else (0.35 if bar_idx % 2 == 0 else 0.6))
        amp = base_amp * downbeat_boost
        s = int(b * beat_sec * sr)
        e = min(len(y), s + int(0.16 * sr))
        env = np.exp(-np.linspace(0, 6, e - s))
        y[s:e] += amp * env * np.sin(2 * np.pi * 220.0 * t[: e - s])

    res = track_beats_and_bars(y, sr)
    assert len(res.bars) >= 8
    # Kiểm tra cụm 4 ô giữa (4..7) có cùng 1 nhãn đoạn & năng lượng, không bị nhảy loạn từng ô lẻ
    mid_sections = {bar.section for bar in res.bars[4:8]}
    mid_energies = {bar.energy_level for bar in res.bars[4:8]}
    assert len(mid_sections) == 1
    assert len(mid_energies) == 1
