from __future__ import annotations

import numpy as np

from app.mir.tab_transcriber import (
    BP_SAMPLE_RATE,
    STANDARD_TUNING_MIDI,
    RawNoteEvent,
    extract_polyphonic_notes_from_waveform,
    optimize_guitar_fingering,
)
from app.songs.schemas import BarSchema, ChordEventSchema


def _make_bar(index: int, start: float, end: float, chord: str) -> BarSchema:
    return BarSchema(
        bar_index=index,
        start=start,
        end=end,
        energy="medium",
        section="verse",
        chords=[ChordEventSchema(beat=1, chord=chord)],
    )


def test_viterbi_open_am_arpeggio_snaps_to_natural_shape() -> None:
    bars = [_make_bar(0, 0.0, 4.0, "Am")]
    # Rải Am chuẩn: A2(45) -> E3(52) -> A3(57) -> C4(60) -> E4(64)
    raw = [
        RawNoteEvent(start=0.10, end=0.55, midi=45, velocity=0.8),
        RawNoteEvent(start=0.50, end=0.95, midi=52, velocity=0.75),
        RawNoteEvent(start=0.90, end=1.35, midi=57, velocity=0.75),
        RawNoteEvent(start=1.30, end=1.75, midi=60, velocity=0.75),
        RawNoteEvent(start=1.70, end=2.15, midi=64, velocity=0.8),
    ]

    tab = optimize_guitar_fingering(raw, bars, capo=0)
    assert len(tab) == 5
    positions = [(n.string, n.fret) for n in tab]
    assert positions == [(5, 0), (4, 2), (3, 2), (2, 1), (1, 0)]
    assert all(n.technique == "pluck" for n in tab)
    assert all(n.bar_index == 0 for n in tab)


def test_simultaneous_six_string_chord_uses_distinct_strings() -> None:
    bars = [_make_bar(0, 0.0, 4.0, "Em")]
    # Quạt xuống Em 6 dây: E2(40), B2(47), E3(52), G3(55), B3(59), E4(64)
    raw = [
        RawNoteEvent(start=0.200, end=1.2, midi=40, velocity=0.85),
        RawNoteEvent(start=0.206, end=1.2, midi=47, velocity=0.80),
        RawNoteEvent(start=0.212, end=1.2, midi=52, velocity=0.80),
        RawNoteEvent(start=0.218, end=1.2, midi=55, velocity=0.78),
        RawNoteEvent(start=0.224, end=1.2, midi=59, velocity=0.78),
        RawNoteEvent(start=0.230, end=1.2, midi=64, velocity=0.82),
    ]

    tab = optimize_guitar_fingering(raw, bars, capo=0)
    assert len(tab) == 6
    assert len({n.string for n in tab}) == 6
    assert all(n.technique == "strum-down" for n in tab)
    # Kiểm tra đúng thế bấm Em mở: 0-2-2-0-0-0
    by_string = {n.string: n.fret for n in tab}
    assert by_string == {6: 0, 5: 2, 4: 2, 3: 0, 2: 0, 1: 0}


def test_capo_shifts_frets_and_preserves_concert_midi() -> None:
    bars = [_make_bar(0, 0.0, 4.0, "Bm")]
    # B2(47), F#3(54), B3(59), D4(62), F#4(66) với Capo 2 -> thế bấm Am mở (x 0 2 2 1 0)
    raw = [
        RawNoteEvent(start=0.10, end=0.50, midi=47, velocity=0.8),
        RawNoteEvent(start=0.45, end=0.85, midi=54, velocity=0.8),
        RawNoteEvent(start=0.80, end=1.20, midi=59, velocity=0.8),
        RawNoteEvent(start=1.15, end=1.55, midi=62, velocity=0.8),
        RawNoteEvent(start=1.50, end=1.90, midi=66, velocity=0.8),
    ]

    tab = optimize_guitar_fingering(raw, bars, capo=2)
    assert len(tab) == 5
    for note in tab:
        assert note.midi == STANDARD_TUNING_MIDI[note.string] + 2 + note.fret
        assert note.fret >= 0
    assert [(n.string, n.fret) for n in tab] == [(5, 0), (4, 2), (3, 2), (2, 1), (1, 0)]


def test_technique_detection_pinch_and_strum_up() -> None:
    bars = [_make_bar(0, 0.0, 4.0, "C")]
    raw = [
        # Pinch 2 dây (bass C3 + treble E4)
        RawNoteEvent(start=0.20, end=0.70, midi=48, velocity=0.8),
        RawNoteEvent(start=0.205, end=0.70, midi=64, velocity=0.8),
        # Quạt lên 4 dây (cao -> trầm trải theo thời gian)
        RawNoteEvent(start=1.000, end=1.50, midi=64, velocity=0.75),
        RawNoteEvent(start=1.010, end=1.50, midi=60, velocity=0.75),
        RawNoteEvent(start=1.020, end=1.50, midi=55, velocity=0.75),
        RawNoteEvent(start=1.030, end=1.50, midi=52, velocity=0.75),
    ]

    tab = optimize_guitar_fingering(raw, bars, capo=0)
    pinch_notes = [n for n in tab if n.start < 0.5]
    up_notes = [n for n in tab if n.start >= 0.9]
    assert len(pinch_notes) == 2
    assert all(n.technique == "pinch" for n in pinch_notes)
    assert len(up_notes) == 4
    assert all(n.technique == "strum-up" for n in up_notes)


def test_basic_pitch_onnx_extracts_synthesized_guitar_arpeggio() -> None:
    """Chạy thật Spotify Basic Pitch ONNX trên chuỗi nốt guitar tổng hợp (A2 -> E3 -> A3 -> C4)."""
    sr = BP_SAMPLE_RATE
    total_sec = 3.2
    y = np.zeros(int(sr * total_sec), dtype=np.float32)

    target_midis = [45, 52, 57, 60]  # A2, E3, A3, C4
    for idx, midi in enumerate(target_midis):
        freq = 440.0 * (2.0 ** ((midi - 69) / 12.0))
        start_s = 0.25 + idx * 0.65
        dur_s = 0.58
        n_samp = int(sr * dur_s)
        t = np.linspace(0.0, dur_s, n_samp, endpoint=False)
        # Sóng dây đàn có họa âm bậc 2 & 3 và suy giảm kiểu gảy
        env = np.minimum(1.0, t / 0.008) * np.exp(-3.5 * t)
        tone = (
            1.0 * np.sin(2.0 * np.pi * freq * t)
            + 0.45 * np.sin(2.0 * np.pi * 2 * freq * t)
            + 0.20 * np.sin(2.0 * np.pi * 3 * freq * t)
        ) * env * 0.35
        s_i = int(start_s * sr)
        y[s_i : s_i + n_samp] += tone.astype(np.float32)

    raw_notes = extract_polyphonic_notes_from_waveform(y)
    detected_midis = {n.midi for n in raw_notes}
    # Basic Pitch ONNX phải bắt được ít nhất 3/4 nốt chính xác
    matched = sum(1 for m in target_midis if m in detected_midis)
    assert matched >= 3, f"Expected >=3 of {target_midis}, got {sorted(detected_midis)}"

    bars = [_make_bar(0, 0.0, 4.0, "Am")]
    tab = optimize_guitar_fingering(raw_notes, bars, capo=0)
    assert len(tab) >= 3
    for note in tab:
        assert 1 <= note.string <= 6
        assert 0 <= note.fret <= 20
        assert note.midi == STANDARD_TUNING_MIDI[note.string] + note.fret


def test_piano_arrangement_mode_caps_dense_chord_to_bass_and_melody() -> None:
    """Chế độ chuyển soạn Piano/nhạc nền phải rút gọn hợp âm dày (6 nốt) xuống tối đa 3 nốt (bass + giai điệu)."""
    bars = [_make_bar(0, 0.0, 4.0, "C")]
    raw = [
        RawNoteEvent(start=0.50, end=1.5, midi=48, velocity=0.80),  # C3 bass
        RawNoteEvent(start=0.50, end=1.5, midi=52, velocity=0.55),  # E3
        RawNoteEvent(start=0.50, end=1.5, midi=55, velocity=0.90),  # G3 mạnh nhất ở giữa
        RawNoteEvent(start=0.50, end=1.5, midi=60, velocity=0.60),  # C4
        RawNoteEvent(start=0.50, end=1.5, midi=64, velocity=0.50),  # E4
        RawNoteEvent(start=0.50, end=1.5, midi=67, velocity=0.85),  # G4 giai điệu cao nhất
    ]

    tab = optimize_guitar_fingering(raw, bars, capo=0, max_notes_per_cluster=3)
    assert len(tab) == 3
    midis = {n.midi for n in tab}
    assert 48 in midis  # giữ bass thấp nhất
    assert 67 in midis  # giữ giai điệu cao nhất
    assert 55 in midis  # giữ nốt giữa mạnh nhất


def test_right_hand_groove_extractor_detects_boom_chick_pattern() -> None:
    """Kiểm tra Section Groove Folding nhận ra đúng điệu Bùm (Bass) - Chập/Chát (Sáng) lặp qua 4 ô."""
    from app.mir.right_hand_groove import GROOVE_SR, extract_section_grooves_from_waveform

    sr = GROOVE_SR
    bar_sec = 2.0
    n_bars = 4
    y = np.zeros(int(sr * bar_sec * n_bars), dtype=np.float32)
    bars = [_make_bar(i, i * bar_sec, (i + 1) * bar_sec, "Bm") for i in range(n_bars)]

    rng = np.random.default_rng(42)
    for i in range(n_bars):
        b0 = i * bar_sec
        # Phách 1 & 3 (0.0s, 1.0s): Bass trầm 110Hz
        for offset in (0.0, 1.0):
            s_i = int((b0 + offset) * sr)
            t = np.linspace(0.0, 0.35, int(sr * 0.35), endpoint=False)
            bass = (np.sin(2.0 * np.pi * 110.0 * t) + 0.3 * np.sin(2.0 * np.pi * 220.0 * t)) * np.exp(-6.0 * t) * 0.6
            y[s_i : s_i + len(bass)] += bass.astype(np.float32)

        # Phách 2 & 4 (0.5s, 1.5s): Chát/Chập sáng nhanh (tần số cao + nhiễu gõ ngắn 80ms)
        for offset in (0.5, 1.5):
            s_i = int((b0 + offset) * sr)
            t = np.linspace(0.0, 0.12, int(sr * 0.12), endpoint=False)
            chop = (
                0.35 * np.sin(2.0 * np.pi * 1650.0 * t)
                + 0.30 * np.sin(2.0 * np.pi * 2400.0 * t)
                + 0.35 * rng.normal(0.0, 1.0, size=len(t))
            ) * np.exp(-26.0 * t) * 0.55
            y[s_i : s_i + len(chop)] += chop.astype(np.float32)

    grooves = extract_section_grooves_from_waveform(y, bars, time_signature="4/4", sr=sr)
    assert len(grooves) == 1
    steps = grooves[0].steps
    assert steps[0] == "B"
    assert steps[8] == "B"
    assert steps[4] in {"P", "X"}
    assert steps[12] in {"P", "X"}


def test_build_right_hand_events_merges_pinch_and_detects_slap() -> None:
    """Kiểm tra gom nhiều TabNote đồng thời thành 1 RightHandEvent + bắt thêm cú đập chát slap từ sóng."""
    from app.mir.tab_transcriber import build_right_hand_events

    bars = [_make_bar(0, 0.0, 4.0, "Am")]
    raw = [
        # Móc đôi bass A2 (dây 5 ngăn 0) + C4 (dây 2 ngăn 1)
        RawNoteEvent(start=0.50, end=1.0, midi=45, velocity=0.80),
        RawNoteEvent(start=0.51, end=1.0, midi=60, velocity=0.75),
        # Nốt đơn G3 (dây 3 ngăn 0)
        RawNoteEvent(start=1.10, end=1.5, midi=55, velocity=0.70),
    ]
    tab = optimize_guitar_fingering(raw, bars, capo=0)

    # Tạo sóng có 1 cú đập chát rõ ở giây 2.00
    sr = BP_SAMPLE_RATE
    y = np.zeros(int(sr * 3.0), dtype=np.float32)
    rng = np.random.default_rng(7)
    s_i = int(2.00 * sr)
    t = np.linspace(0.0, 0.10, int(sr * 0.10), endpoint=False)
    slap = (0.4 * np.sin(2.0 * np.pi * 1900.0 * t) + 0.6 * rng.normal(0.0, 1.0, size=len(t))) * np.exp(-32.0 * t) * 0.8
    y[s_i : s_i + len(slap)] += slap.astype(np.float32)

    events = build_right_hand_events(tab, bars, guitar_y=y, sr=sr)
    assert len(events) >= 3
    assert events[0].technique == "pinch"
    assert events[0].strings == [5, 2]
    assert events[1].technique == "pluck"
    assert events[1].strings == [3]
    assert any(ev.technique == "slap" and abs(ev.start - 2.0) < 0.08 for ev in events)


def test_prefer_capo_snaps_bm_to_am_shape_and_drops_sub_octave_ghost() -> None:
    """Bài kẹp Capo 2 (thế Am cho Bm) phải xếp B3 lên dây 3 ngăn 4 (= ngăn 2 Capo 2) và lọc bóng hạ quãng tám yếu."""
    bars = [_make_bar(0, 0.0, 4.0, "Bm")]
    raw = [
        # B2(47) bass + B3(59) dây 3 ngăn 2 theo Capo 2
        RawNoteEvent(start=0.20, end=0.70, midi=47, velocity=0.75),
        RawNoteEvent(start=0.50, end=1.00, midi=59, velocity=0.65),
        # A3(57) mạnh kèm bóng hạ quãng tám A2(45) yếu (vel=0.30) -> phải lọc bỏ A2!
        RawNoteEvent(start=1.00, end=1.50, midi=45, velocity=0.30),
        RawNoteEvent(start=1.00, end=1.50, midi=57, velocity=0.68),
    ]

    tab = optimize_guitar_fingering(raw, bars, capo=0, prefer_capo=2)
    midis = [n.midi for n in tab]
    assert 45 not in midis  # bóng hạ quãng tám yếu bị loại
    b3_note = next(n for n in tab if n.midi == 59)
    # Với prefer_capo=2: B3 nằm trên dây 3 (G) ngăn 4 (tức ngăn 2 tính từ Capo 2), KHÔNG rơi vào dây 2 buông!
    assert (b3_note.string, b3_note.fret) == (3, 4)


def test_five_layer_cqt_separates_ringing_sustain_from_fresh_pluck_and_avoids_fake_strum() -> None:
    """
    Kiểm chứng Tầng 1, 2 và 4 trên sóng tổng hợp:
    - Dây 6 (E2=40) đang ngân từ giây 0.2 -> 1.6 (KHÔNG gảy lại ở giây 1.0)
    - Dây 4 (D3=50) vừa được gảy mới sắc nét ở đúng giây 1.0 (+dB mạnh!)
    => Nếu Basic Pitch tách đôi dây 6 tại giây 1.0 cùng lúc dây 4 gảy, Tầng 1+2 phải nhận ra
       dây 6 đang ngân và CHỈ giữ động tác `pluck` dây 4!
    - Ngoài ra, 4 dây đánh đồng thời trong <10ms KHÔNG được mặc định là `strum-down` mà phải là `pinch`.
    """
    from app.mir.tab_transcriber import build_right_hand_events
    from app.songs.schemas import TabNoteSchema

    sr = BP_SAMPLE_RATE
    y = np.zeros(int(sr * 2.5), dtype=np.float32)

    # Dây 6 (E2 = 82.41 Hz) gảy ở 0.20s rồi ngân dài êm qua 1.00s
    t_e2 = np.linspace(0.0, 1.5, int(sr * 1.5), endpoint=False)
    e2_sig = np.sin(2.0 * np.pi * 82.41 * t_e2) * np.minimum(1.0, t_e2 / 0.01) * np.exp(-1.1 * t_e2) * 0.45
    y[int(0.20 * sr) : int(0.20 * sr) + len(e2_sig)] += e2_sig.astype(np.float32)

    # Dây 4 (D3 = 146.83 Hz) vừa mới gảy sắc nét ở đúng 1.00s
    t_d3 = np.linspace(0.0, 0.8, int(sr * 0.8), endpoint=False)
    d3_sig = np.sin(2.0 * np.pi * 146.83 * t_d3) * np.minimum(1.0, t_d3 / 0.008) * np.exp(-3.0 * t_d3) * 0.50
    y[int(1.00 * sr) : int(1.00 * sr) + len(d3_sig)] += d3_sig.astype(np.float32)

    bars = [_make_bar(0, 0.0, 3.0, "Em")]
    notes = [
        TabNoteSchema(start=0.20, end=0.98, midi=40, string=6, fret=0, velocity=0.75, onset_strength=0.72, bar_index=0, technique="pluck"),
        # Nốt giả do Basic Pitch cắt đôi dây 6 đang ngân tại 1.00s (onset thấp)
        TabNoteSchema(start=1.00, end=1.60, midi=40, string=6, fret=0, velocity=0.62, onset_strength=0.18, bar_index=0, technique="pinch"),
        # Nốt thật dây 4 vừa gảy mới ở 1.00s
        TabNoteSchema(start=1.00, end=1.65, midi=50, string=4, fret=0, velocity=0.58, onset_strength=0.68, bar_index=0, technique="pinch"),
    ]

    events = build_right_hand_events(notes, bars, guitar_y=y, sr=sr)
    ev_at_1s = [e for e in events if abs(e.start - 1.00) < 0.05]
    assert len(ev_at_1s) == 1
    assert ev_at_1s[0].technique == "pluck"
    assert ev_at_1s[0].strings == [4]  # Dây 6 đang ngân bị lọc bỏ, chỉ giữ dây 4 vừa gảy!

    # Kiểm tra Tầng 4: 4 dây gảy gần như đồng thời (<10ms) phải là `pinch`, KHÔNG mặc định `strum-down`
    simultaneous_4 = [
        TabNoteSchema(start=0.500, end=1.0, midi=40, string=6, fret=0, velocity=0.7, onset_strength=0.7, bar_index=0, technique="strum-down"),
        TabNoteSchema(start=0.502, end=1.0, midi=50, string=4, fret=0, velocity=0.7, onset_strength=0.7, bar_index=0, technique="strum-down"),
        TabNoteSchema(start=0.504, end=1.0, midi=55, string=3, fret=0, velocity=0.7, onset_strength=0.7, bar_index=0, technique="strum-down"),
        TabNoteSchema(start=0.506, end=1.0, midi=59, string=2, fret=0, velocity=0.7, onset_strength=0.7, bar_index=0, technique="strum-down"),
    ]
    ev_sim = build_right_hand_events(simultaneous_4, bars)
    assert len(ev_sim) == 1
    assert ev_sim[0].technique == "pinch"


def test_picking_discovery_separates_two_distinct_patterns_across_chords() -> None:
    """
    Kiểm chứng DTW + SSM + K-Medoids:
    - 6 ô đầu rải tỉa nhẹ (B -> 3 -> 2 -> 1) trên 2 hợp âm khác nhau (Am bass dây 5 & Em bass dây 6)
    - 6 ô sau quạt + đập chát (D -> X -> U -> D)
    => Thuật toán phải tự gom thành đúng 2 Mẫu A & B (không tách nhầm Am vs Em thành 2 mẫu khác nhau!).
    """
    from app.mir.picking_discovery import discover_picking_patterns
    from app.songs.schemas import RightHandEventSchema

    bars: list[BarSchema] = []
    events: list[RightHandEventSchema] = []

    # 6 ô đầu: Am (bass 5) và Em (bass 6) dùng CÙNG 1 kiểu rải 4 phách
    for i in range(6):
        b0 = i * 2.0
        chord = "Am" if i % 2 == 0 else "Em"
        bass_s = 5 if chord == "Am" else 6
        bars.append(_make_bar(i, b0, b0 + 2.0, chord))
        for offset, s in [(0.0, bass_s), (0.5, 3), (1.0, 2), (1.5, 1)]:
            events.append(
                RightHandEventSchema(
                    start=b0 + offset,
                    end=b0 + offset + 0.4,
                    bar_index=i,
                    technique="pluck",
                    strings=[s],
                    frets=[0],
                    velocity=0.75,
                    confidence=0.90,
                )
            )

    # 6 ô sau: kiểu quạt + đập chát X rõ rệt
    for i in range(6, 12):
        b0 = i * 2.0
        bars.append(_make_bar(i, b0, b0 + 2.0, "C"))
        for offset, tech in [(0.0, "strum-down"), (0.5, "slap"), (0.75, "strum-up"), (1.0, "strum-down"), (1.5, "slap")]:
            events.append(
                RightHandEventSchema(
                    start=b0 + offset,
                    end=b0 + offset + 0.25,
                    bar_index=i,
                    technique=tech,
                    strings=[5, 4, 3, 2, 1],
                    frets=[3, 2, 0, 1, 0],
                    velocity=0.82,
                    confidence=0.92,
                )
            )

    res = discover_picking_patterns(bars, events, time_signature="4/4", max_patterns=3)
    assert len(res.patterns) == 2
    sets = [set(p.bar_indices) for p in res.patterns]
    assert set(range(0, 6)) in sets
    assert set(range(6, 12)) in sets
    for pat in res.patterns:
        assert len(pat.step_strings) == res.grid_steps
        assert len(pat.full_steps) == res.grid_steps


def test_p0_picking_discovery_preserves_string5_no_wraparound_and_keeps_bass_on_pinch() -> None:
    """
    Kiểm chứng 3 lỗi P0:
    1. Trên hợp âm gốc dây 6 (G/Em), gảy dây 5 phải chuẩn hóa là 'B' chứ KHÔNG rơi thành '1'.
    2. Động tác gần cuối ô (phase=0.99) phải vào bước cuối (15), tuyệt đối KHÔNG quấn về bước 0 (% 16).
    3. Ô đại diện Medoid giữ nguyên tổ hợp dây thật (vd pinch [5, 3, 2]) trong `step_strings` để phát lại không mất bass.
    """
    from app.mir.picking_discovery import _event_to_simple_token, _phase_to_step, discover_picking_patterns
    from app.songs.schemas import RightHandEventSchema

    ev_s5 = RightHandEventSchema(
        start=0.0, end=0.4, bar_index=0, technique="pluck", strings=[5], frets=[2], velocity=0.75, confidence=0.9
    )
    tok5, is_bass5 = _event_to_simple_token(ev_s5, bass_string=6)
    assert tok5 == "B" and is_bass5 is True
    assert _phase_to_step(0.99, 16) == 15  # không quấn về 0!

    bars = [_make_bar(i, i * 2.0, (i + 1) * 2.0, "G") for i in range(4)]
    events: list[RightHandEventSchema] = []
    for i in range(4):
        b0 = i * 2.0
        # Phách 1: móc đôi Bass dây 6 + dây 3 + dây 2; cuối ô (phase=0.97): dây 1
        events.append(
            RightHandEventSchema(
                start=b0, end=b0 + 0.4, bar_index=i, technique="pinch", strings=[6, 3, 2], frets=[3, 0, 0], velocity=0.8, confidence=0.92
            )
        )
        events.append(
            RightHandEventSchema(
                start=b0 + 0.5, end=b0 + 0.9, bar_index=i, technique="pluck", strings=[5], frets=[2], velocity=0.72, confidence=0.88
            )
        )
        events.append(
            RightHandEventSchema(
                start=b0 + 1.94, end=b0 + 2.0, bar_index=i, technique="pluck", strings=[1], frets=[3], velocity=0.65, confidence=0.82
            )
        )

    res = discover_picking_patterns(bars, events, time_signature="4/4")
    assert len(res.patterns) == 1
    p = res.patterns[0]
    assert p.full_steps[0] == "P"
    assert p.step_strings[0] == [6, 3, 2]  # giữ trọn dây bass 6 khi phát lại!
    assert p.full_steps[4] == "B"          # dây 5 trên hợp âm G là B, không phải 1!
    assert p.full_steps[15] == "1"         # nốt cuối ô ở bước 15, không ghi đè phách 1!


def test_klangio_fusion_upgrades_strums_and_protects_fingerpicking_plucks() -> None:
    """
    Kiểm chứng bộ kết hợp Klangio CRNN + Basic Pitch:
    - Ô 0 (ô quạt thật, có >=2 cú Klangio >=0.62): `pinch` được nâng cấp thành `strum-down`/`strum-up` và chèn được `strum-up` bị sót.
    - Ô 1 (ô rải ngón, Klangio chỉ yếu 0.48 trên 1 nốt đơn): `pluck` được bảo vệ giữ nguyên!
    """
    from app.mir.klangio_strumming import KlangioStrumEvent
    from app.mir.tab_transcriber import _fuse_klangio_strums
    from app.songs.schemas import RightHandEventSchema

    bars = [_make_bar(0, 0.0, 2.0, "G"), _make_bar(1, 2.0, 4.0, "Em")]
    bp_events = [
        RightHandEventSchema(start=0.0, end=0.4, bar_index=0, technique="pinch", strings=[6, 4, 3], frets=[3, 0, 0], velocity=0.8, confidence=0.85),
        RightHandEventSchema(start=0.5, end=0.9, bar_index=0, technique="pinch", strings=[5, 3, 2], frets=[2, 0, 0], velocity=0.78, confidence=0.82),
        RightHandEventSchema(start=2.0, end=2.4, bar_index=1, technique="pluck", strings=[6], frets=[0], velocity=0.75, confidence=0.90),
    ]
    klangio_evs = [
        KlangioStrumEvent(time=0.01, action="D", score=0.76),
        KlangioStrumEvent(time=0.50, action="D", score=0.71),
        KlangioStrumEvent(time=0.75, action="U", score=0.52),  # quạt lên bị Basic Pitch bỏ sót
        KlangioStrumEvent(time=2.01, action="D", score=0.48),  # kích hoạt yếu trên ô rải ngón
    ]

    fused = _fuse_klangio_strums(bp_events, klangio_evs, bars)
    bar0 = [e for e in fused if e.bar_index == 0]
    bar1 = [e for e in fused if e.bar_index == 1]

    assert [e.technique for e in bar0] == ["strum-down", "strum-down", "strum-up"]
    assert len(bar1) == 1 and bar1[0].technique == "pluck"


def test_smart_rhythm_matcher_produces_clean_beat1_playable_patterns_across_sections() -> None:
    """
    Kiểm chứng Smart Rhythm Matcher (Hướng 1):
    - Verse rải nhẹ (low energy, pluck) -> chọn mẫu Rải chuẩn (bắt đầu bằng 'B' ở phách 1)
    - Chorus quạt sung (high energy, nhiều strum-down/up) -> chọn mẫu Quạt chuẩn (bắt đầu bằng 'D' ở phách 1)
    - Không bao giờ bỏ trống phách 1, tổng coverage = 100%, và đồng bộ hoàn toàn với section_grooves.
    """
    from app.mir.smart_rhythm_matcher import match_smart_guitar_patterns
    from app.songs.schemas import RightHandEventSchema

    bars: list[BarSchema] = []
    events: list[RightHandEventSchema] = []
    for i in range(4):
        b0 = i * 2.0
        bars.append(
            BarSchema(
                bar_index=i, start=b0, end=b0 + 2.0, energy="low", section="verse",
                chords=[ChordEventSchema(beat=1, chord="Am")],
            )
        )
        for off, s in [(0.0, 5), (0.5, 3), (1.0, 2), (1.5, 1)]:
            events.append(
                RightHandEventSchema(
                    start=b0 + off, end=b0 + off + 0.4, bar_index=i,
                    technique="pluck", strings=[s], frets=[0], velocity=0.65, confidence=0.88,
                )
            )

    for i in range(4, 8):
        b0 = i * 2.0
        bars.append(
            BarSchema(
                bar_index=i, start=b0, end=b0 + 2.0, energy="high", section="chorus",
                chords=[ChordEventSchema(beat=1, chord="F")],
            )
        )
        for off, tech in [(0.0, "strum-down"), (0.5, "strum-down"), (0.75, "strum-up"), (1.25, "strum-up"), (1.5, "strum-down")]:
            events.append(
                RightHandEventSchema(
                    start=b0 + off, end=b0 + off + 0.25, bar_index=i,
                    technique=tech, strings=[6, 5, 4, 3, 2, 1], frets=[1, 3, 3, 2, 1, 1], velocity=0.88, confidence=0.90,
                )
            )

    disc, grooves = match_smart_guitar_patterns(
        bars,
        right_hand_events=events,
        bpm=78.0,
        time_signature="4/4",
        suggested_rhythm="ballad",
        has_guitar_klangio=True,
    )
    assert len(disc.patterns) == 2
    assert sum(p.coverage_pct for p in disc.patterns) == 100
    assert disc.patterns[0].full_steps[0] == "B"  # Mẫu A (Verse): chắc phách 1 là Bass!
    assert disc.patterns[1].full_steps[0] == "D"  # Mẫu B (Chorus): chắc phách 1 là Quạt xuống!
    assert all(len(p.full_steps) == 16 for p in disc.patterns)
    assert len(grooves) == 2
    assert {g.section for g in grooves} == {"verse", "chorus"}






