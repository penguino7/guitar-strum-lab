from __future__ import annotations

import numpy as np

from app.analysis.lyrics import (
    align_whisper_with_clean_lyrics,
    clean_song_queries,
    parse_json3,
    parse_lrc,
    parse_vtt,
    shift_lyrics,
)
from app.songs.schemas import LyricLineSchema
from app.analysis.transcriber import _detect_vocal_regions, _split_words_into_lines
from app.mir.beat_tracker import (
    BeatTrackingResult,
    halve_double_time_if_needed,
    realign_bars_to_chords,
    track_beats_and_bars,
)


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


def test_halve_double_time_fixes_acoustic_ballad_124_bpm_with_long_chords():
    # Ballad thực tế 62 BPM bị bắt nhầm thành 124 BPM: mỗi hợp âm kéo dài 8 phách (2 ô giả)
    chord_ids = [0] * 8 + [7] * 8 + [21] * 8 + [5] * 8
    n = len(chord_ids)
    beat_times = [round(i * (60.0 / 124.0), 3) for i in range(n)]
    beat_res = BeatTrackingResult(
        bpm=124.0,
        time_signature="4/4",
        beats_per_bar=4,
        beat_times=beat_times,
        beat_frames=np.arange(n),
        bars=[],
        onset_density=0.8,
        syncopation_score=0.2,
        beat_strengths=[1.0 if i % 2 == 0 else 0.4 for i in range(n)],
        beat_rms=[0.2] * n,
        duration=n * (60.0 / 124.0),
    )

    fixed_res, fixed_chords = halve_double_time_if_needed(beat_res, chord_ids)
    assert fixed_res.bpm == 62.0
    assert len(fixed_chords) == 16
    assert len(fixed_res.bars) == 4


def test_whisper_word_splitter_breaks_on_guitar_pauses():
    words = [
        (10.0, 10.3, "Nhìn"),
        (10.3, 10.7, "quanh"),
        (10.7, 11.2, "lần"),
        (11.2, 11.8, "cuối"),
        # Nghỉ tỉa đàn 2 giây
        (13.8, 14.2, "Rừng"),
        (14.2, 14.6, "thay"),
        (14.6, 15.1, "lá"),
    ]
    lines = _split_words_into_lines(words)
    assert len(lines) == 2
    assert lines[0].text == "Nhìn quanh lần cuối"
    assert lines[0].start == 10.0 and lines[0].end == 11.8
    assert lines[1].text == "Rừng thay lá"
    assert lines[1].start == 13.8 and lines[1].end == 15.1


def test_detect_vocal_regions_skips_silent_intro_and_guitar_solo():
    sr = 16000
    y = np.zeros(sr * 20, dtype=np.float32)
    # 0..4s: intro im lặng; 4..8s: hát đoạn 1; 8..13s: gian tấu guitar; 13..18s: hát đoạn 2
    t1 = np.linspace(0, 4.0, sr * 4, endpoint=False)
    t2 = np.linspace(0, 5.0, sr * 5, endpoint=False)
    y[sr * 4 : sr * 8] = 0.25 * np.sin(2 * np.pi * 330.0 * t1)
    y[sr * 13 : sr * 18] = 0.30 * np.sin(2 * np.pi * 440.0 * t2)

    regions = _detect_vocal_regions(y, sr=sr)
    assert len(regions) == 2
    assert 3.4 <= regions[0][0] <= 4.1 and 7.9 <= regions[0][1] <= 8.6
    assert 12.4 <= regions[1][0] <= 13.1 and 17.9 <= regions[1][1] <= 18.6


def test_align_whisper_with_clean_lyrics_fixes_vietnamese_typos_and_merges_split_lines():
    whisper_lines = [
        LyricLineSchema(start=33.8, end=36.5, text="Mùa xuân vừa đến,"),
        LyricLineSchema(start=37.4, end=40.4, text="hóa về trên những bàn tay"),
        LyricLineSchema(start=56.1, end=59.4, text="Những nhóm nhàn chớm quên,"),
        LyricLineSchema(start=109.0, end=113.8, text="Như chưa từng có những phút liều xa"),
        LyricLineSchema(start=117.6, end=123.0, text="Những con đường anh đi xôi cũng đưa anh về bên"),
        LyricLineSchema(start=123.0, end=123.7, text="em"),
        LyricLineSchema(start=124.3, end=129.2, text="Như anh được gióng dây phút đầu tiên"),
    ]
    clean_lines = [
        "Mùa xuân vừa đến hoa về trên những bàn tay",
        "Những nhọc nhằn chớm quen",
        "Như chưa từng có những phút lìa xa",
        "Những con đường anh đi rồi cũng đưa anh về bên em",
        "Như anh được sống giây phút đầu tiên",
    ]

    aligned, matched = align_whisper_with_clean_lyrics(whisper_lines, clean_lines)
    assert matched == 5
    assert len(aligned) == 5
    assert aligned[0].start == 33.8 and aligned[0].end == 40.4
    assert aligned[0].text == "Mùa xuân vừa đến hoa về trên những bàn tay"
    # Kiểm tra bảo toàn mốc từng từ (từ "hoa" phải nằm ở nửa sau >= 37.0s, giữ nguyên khoảng nghỉ thở 36.5 -> 37.4s)
    assert len(aligned[0].words) == 10
    assert aligned[0].words[4].text == "hoa"
    assert aligned[0].words[4].start >= 37.0
    assert aligned[1].text == "Những nhọc nhằn chớm quen"
    assert aligned[2].text == "Như chưa từng có những phút lìa xa"
    assert aligned[3].start == 117.6 and aligned[3].end == 123.7
    assert aligned[3].text == "Những con đường anh đi rồi cũng đưa anh về bên em"
    assert aligned[4].text == "Như anh được sống giây phút đầu tiên"


def test_align_does_not_swallow_complete_line_into_following_two_lines():
    whisper_lines = [
        LyricLineSchema(start=56.1, end=59.4, text="Những nhóm nhàn chớm quên,"),
        LyricLineSchema(start=60.5, end=63.0, text="vẫn trong ngân mặt em,"),
        LyricLineSchema(start=64.2, end=66.8, text="đang nhìn về anh"),
    ]
    clean_lines = [
        "Những nhọc nhằn chớm quen",
        "Vẫn trong ngần mắt em đang nhìn về anh",
    ]

    aligned, matched = align_whisper_with_clean_lyrics(whisper_lines, clean_lines)
    assert matched == 2
    assert len(aligned) == 2
    assert aligned[0].text == "Những nhọc nhằn chớm quen"
    assert aligned[1].text == "Vẫn trong ngần mắt em đang nhìn về anh"


def test_align_repairs_sandwiched_gibberish_and_infills_missing_line():
    whisper_lines = [
        LyricLineSchema(start=49.9, end=53.4, text="Tôi quên đi năm tháng"),
        LyricLineSchema(start=54.3, end=57.8, text="Cần thêm mùi rượu vang"),
        LyricLineSchema(start=58.7, end=62.4, text="Anh có nghe thấy"),
        LyricLineSchema(start=63.2, end=64.7, text="những đẻo hoạch tươi ngồi."),
        LyricLineSchema(start=65.3, end=66.8, text="Ngân vang đâu đây"),
    ]
    clean_lines = [
        "Tôi quên đi năm tháng",
        "Yêu thương không còn",
        "Cần thêm mùi rượu vang",
        "Anh có nghe thấy",
        "Tiếng réo gọi tâm hồn",
        "Ngân vang đâu đây",
    ]

    aligned, _matched = align_whisper_with_clean_lyrics(whisper_lines, clean_lines)
    texts = [line.text for line in aligned]
    assert texts == clean_lines
    # Câu bị điền "Yêu thương không còn" phải nằm gọn giữa 49.9s và 54.3s
    assert 50.5 <= aligned[1].start < aligned[1].end <= 54.3
    # Câu kẹp giữa bị nghe sai nặng phải được sửa thành "Tiếng réo gọi tâm hồn" giữ nguyên mốc 63.2..64.7
    assert aligned[4].start == 63.2 and aligned[4].end == 64.7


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
