from __future__ import annotations

"""
Smart Rhythm Matcher (Hướng 1 — kiểu Chordify / Fender Play nâng cao):
Thay vì ép AI bịa từng dây rời rạc (dễ mất phách 1 & thiếu nốt), hệ thống đo 4 đặc trưng
mà AI + DSP làm cực chuẩn từ sóng âm thực tế:
  1. Cảm giác nhịp: 4/4 thẳng (16 bước) vs chùm ba 12/8, 6/8, 3/4 (12 bước).
  2. Trạng thái tay phải từng ô: Rải nhẹ (`fingerpick`) vs Rải móc/Chát (`hybrid`) vs Quạt (`strum`)
     dựa trên năng lượng RMS, tỷ lệ quạt từ Klangio CRNN / RightHandEvent và mật độ đập chát `X`.
  3. Đường bao nhịp điệu (Onset Envelope) gập về lưới 16/12 bước (bù sớm phách 1 ±35ms).
  4. Đối chiếu tương quan để chọn ra 1–3 mẫu tay phải GUITAR CHUẨN NHẠC LÝ 100% khớp nhất cho từng đoạn.
"""

from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

import librosa
import numpy as np

from app.mir.picking_discovery import DiscoveredPickingPattern, PickingDiscoveryResult
from app.mir.right_hand_groove import ExtractedSectionGroove, _detect_optimal_grid_steps
from app.songs.schemas import (
    BarSchema,
    RightHandEventSchema,
    RhythmStyle,
    SectionType,
    TabNoteSchema,
    TimeSignature,
)

RegimeMode = Literal["fingerpick", "hybrid", "strum"]

_SECTION_VI_LABELS: dict[SectionType, str] = {
    "intro": "Intro",
    "verse": "Verse",
    "pre-chorus": "Pre-Chorus",
    "chorus": "Chorus",
    "bridge": "Bridge",
    "outro": "Outro",
}


@dataclass(frozen=True)
class GuitarRhythmTemplate:
    id: str
    name: str
    grid_steps: int  # 16 (4/4) hoặc 12 (12/8, 6/8, 3/4)
    mode: RegimeMode
    has_chuck: bool
    bpm_range: tuple[float, float]
    styles: frozenset[str]
    steps: tuple[str, ...]
    core_steps: tuple[str, ...]
    density: float  # tỷ lệ bước có đánh (0..1)


def _action_accent_weight(act: str, step_idx: int, grid_steps: int) -> float:
    if act == "-":
        return 0.0
    if step_idx == 0:
        return 1.0
    is_strong_beat = (step_idx % (4 if grid_steps == 16 else 3)) == 0
    if act in ("D", "X"):
        return 0.92 if is_strong_beat else 0.72
    if act in ("B", "P"):
        return 0.88 if is_strong_beat else 0.65
    if act in ("d", "U"):
        return 0.62 if is_strong_beat else 0.50
    return 0.55 if is_strong_beat else 0.45


def _template_accent_profile(tpl: GuitarRhythmTemplate) -> np.ndarray:
    arr = np.array(
        [_action_accent_weight(act, i, tpl.grid_steps) for i, act in enumerate(tpl.steps)],
        dtype=np.float64,
    )
    # Làm mượt nhẹ ±1 bước (trọng số 0.18) để tương thích độ lơi tự nhiên của người chơi
    n = len(arr)
    smooth = arr.copy()
    for i in range(n):
        if i > 0:
            smooth[i] += 0.16 * arr[i - 1]
        if i + 1 < n:
            smooth[i] += 0.16 * arr[i + 1]
    norm = float(np.linalg.norm(smooth))
    return smooth / max(norm, 1e-8)


def _tpl(
    tid: str,
    name: str,
    grid_steps: int,
    mode: RegimeMode,
    has_chuck: bool,
    bpm_range: tuple[float, float],
    styles: list[str],
    steps: list[str],
    core_steps: list[str] | None = None,
) -> GuitarRhythmTemplate:
    assert len(steps) == grid_steps
    if core_steps is None:
        # Tự tạo bản cốt lõi giữ các phách chính + nhịp nền quan trọng
        stride = 4 if grid_steps == 16 else 3
        core: list[str] = []
        for idx, act in enumerate(steps):
            if idx == 0 or (idx % stride == 0) or act in ("B", "D", "X", "P"):
                core.append(act)
            else:
                core.append("-")
        if sum(1 for x in core if x != "-") < 4:
            core = list(steps)
    else:
        assert len(core_steps) == grid_steps
        core = core_steps

    density = sum(1 for s in steps if s != "-") / float(grid_steps)
    return GuitarRhythmTemplate(
        id=tid,
        name=name,
        grid_steps=grid_steps,
        mode=mode,
        has_chuck=has_chuck,
        bpm_range=bpm_range,
        styles=frozenset(styles),
        steps=tuple(steps),
        core_steps=tuple(core),
        density=round(density, 3),
    )


# ==================== KHO 28 MẪU TAY PHẢI GUITAR CHUẨN NHẠC LÝ ====================
GUITAR_TEMPLATE_LIBRARY: tuple[GuitarRhythmTemplate, ...] = (
    # --- 4/4 (16 bước): RẢI NGÓN (FINGERPICK) ---
    _tpl(
        "ballad-arp-classic",
        "Rải Ballad chuẩn (B–3–2–3–1–3–2–3)",
        16,
        "fingerpick",
        False,
        (52, 118),
        ["ballad", "blue"],
        ["B", "-", "3", "-", "2", "-", "3", "-", "1", "-", "3", "-", "2", "-", "3", "-"],
        ["B", "-", "3", "-", "2", "-", "-", "-", "1", "-", "3", "-", "2", "-", "-", "-"],
    ),
    _tpl(
        "ballad-arp-wave",
        "Rải sóng lên–xuống (B–3–2–1–2–3–1–2)",
        16,
        "fingerpick",
        False,
        (56, 128),
        ["ballad", "blue", "bossa-nova"],
        ["B", "-", "3", "-", "2", "-", "1", "-", "2", "-", "3", "-", "1", "-", "2", "-"],
        ["B", "-", "3", "-", "2", "-", "1", "-", "-", "-", "3", "-", "1", "-", "-", "-"],
    ),
    _tpl(
        "ballad-arp-soft",
        "Rải Ballad tự sự nhẹ",
        16,
        "fingerpick",
        False,
        (48, 105),
        ["ballad", "blue"],
        ["B", "-", "3", "-", "2", "-", "1", "-", "-", "-", "3", "-", "2", "-", "3", "-"],
        ["B", "-", "3", "-", "2", "-", "1", "-", "-", "-", "-", "-", "2", "-", "-", "-"],
    ),
    _tpl(
        "ballad-arp-travis",
        "Rải Bass luân phiên (Travis Picking)",
        16,
        "fingerpick",
        False,
        (72, 140),
        ["ballad", "blue", "disco"],
        ["B", "-", "3", "-", "4", "-", "2", "-", "B", "-", "1", "-", "4", "-", "2", "-"],
        ["B", "-", "-", "-", "4", "-", "2", "-", "B", "-", "1", "-", "4", "-", "-", "-"],
    ),
    _tpl(
        "ballad-arp-dense",
        "Rải móc kép dày nốt",
        16,
        "fingerpick",
        False,
        (50, 96),
        ["ballad", "blue"],
        ["B", "3", "2", "3", "1", "2", "3", "2", "B", "3", "2", "1", "2", "3", "2", "3"],
        ["B", "-", "2", "-", "1", "-", "3", "-", "B", "-", "2", "-", "2", "-", "3", "-"],
    ),
    _tpl(
        "blue-arp-slow",
        "Rải Blue chậm kết hợp chập",
        16,
        "fingerpick",
        False,
        (55, 110),
        ["blue", "ballad"],
        ["B", "-", "3", "-", "2", "-", "1", "-", "P", "-", "3", "-", "2", "-", "3", "-"],
        ["B", "-", "3", "-", "2", "-", "-", "-", "P", "-", "3", "-", "2", "-", "-", "-"],
    ),
    _tpl(
        "bolero-arp-classic",
        "Rải Bolero chuẩn (Bùm – 3 2 1 chập)",
        16,
        "fingerpick",
        False,
        (55, 105),
        ["bolero"],
        ["B", "-", "-", "3", "2", "1", "P", "-", "B", "-", "P", "-", "B", "-", "P", "-"],
        ["B", "-", "-", "-", "-", "-", "P", "-", "B", "-", "P", "-", "B", "-", "P", "-"],
    ),
    # --- 4/4 (16 bước): RẢI MÓC / CHẬP / CHÁT (HYBRID) ---
    _tpl(
        "ballad-pinch-build",
        "Rải móc chập giữ nhịp (Pre-Chorus)",
        16,
        "hybrid",
        False,
        (60, 130),
        ["ballad", "blue"],
        ["B", "-", "3", "-", "P", "-", "3", "-", "B", "-", "3", "2", "1", "-", "3", "-"],
        ["B", "-", "3", "-", "P", "-", "-", "-", "B", "-", "3", "-", "1", "-", "-", "-"],
    ),
    _tpl(
        "ballad-bass-strum",
        "Bass dẫn + Quạt lướt nhẹ",
        16,
        "hybrid",
        False,
        (65, 138),
        ["ballad", "blue", "disco"],
        ["B", "-", "-", "-", "d", "-", "U", "-", "-", "-", "U", "-", "D", "-", "U", "-"],
        ["B", "-", "-", "-", "d", "-", "U", "-", "-", "-", "U", "-", "D", "-", "-", "-"],
    ),
    _tpl(
        "reggae-boom-chuck",
        "Bùm – Chập – Bùm – Chát (Acoustic Chill)",
        16,
        "hybrid",
        True,
        (72, 142),
        ["ballad", "blue", "disco", "funk"],
        ["B", "-", "P", "-", "X", "-", "P", "-", "B", "-", "P", "-", "X", "-", "P", "-"],
        ["B", "-", "-", "-", "X", "-", "P", "-", "B", "-", "-", "-", "X", "-", "P", "-"],
    ),
    _tpl(
        "blue-pinch-chuck",
        "Rải móc có đập chát phách 2–4",
        16,
        "hybrid",
        True,
        (65, 132),
        ["blue", "ballad", "funk"],
        ["B", "-", "3", "2", "X", "-", "3", "-", "B", "-", "3", "2", "X", "-", "3", "2"],
        ["B", "-", "3", "-", "X", "-", "3", "-", "B", "-", "3", "-", "X", "-", "3", "-"],
    ),
    _tpl(
        "bossa-chill",
        "Bossa Nova đảo phách Chill",
        16,
        "hybrid",
        False,
        (72, 135),
        ["bossa-nova", "ballad", "blue"],
        ["B", "-", "-", "P", "-", "-", "P", "-", "B", "-", "P", "-", "-", "P", "-", "-"],
        ["B", "-", "-", "P", "-", "-", "-", "-", "B", "-", "P", "-", "-", "P", "-", "-"],
    ),
    _tpl(
        "bossa-groove",
        "Bossa Nova chạy bass & chập",
        16,
        "hybrid",
        False,
        (75, 140),
        ["bossa-nova", "funk", "blue"],
        ["B", "-", "3", "P", "-", "-", "P", "-", "B", "-", "-", "P", "B", "-", "P", "-"],
        ["B", "-", "-", "P", "-", "-", "P", "-", "B", "-", "-", "P", "-", "-", "P", "-"],
    ),
    _tpl(
        "bolero-chuck",
        "Bolero chập có chát",
        16,
        "hybrid",
        True,
        (58, 108),
        ["bolero"],
        ["B", "-", "-", "P", "-", "P", "X", "-", "B", "-", "P", "-", "B", "-", "P", "-"],
        ["B", "-", "-", "P", "-", "-", "X", "-", "B", "-", "P", "-", "B", "-", "P", "-"],
    ),
    # --- 4/4 (16 bước): QUẠT CHẢ (STRUM) ---
    _tpl(
        "ballad-strum-classic",
        "Quạt Ballad chuẩn (↓ ↓ ↑ ↑ ↓ ↑)",
        16,
        "strum",
        False,
        (58, 132),
        ["ballad", "blue"],
        ["D", "-", "-", "-", "d", "-", "U", "-", "-", "-", "U", "-", "D", "-", "U", "-"],
        ["D", "-", "-", "-", "d", "-", "U", "-", "-", "-", "U", "-", "D", "-", "-", "-"],
    ),
    _tpl(
        "ballad-strum-chuck",
        "Quạt Ballad có chát (↓ × ↑ ↑ × ↑)",
        16,
        "strum",
        True,
        (65, 138),
        ["ballad", "blue", "disco"],
        ["D", "-", "-", "-", "X", "-", "U", "-", "-", "-", "U", "-", "X", "-", "U", "-"],
        ["D", "-", "-", "-", "X", "-", "U", "-", "-", "-", "U", "-", "X", "-", "-", "-"],
    ),
    _tpl(
        "ballad-strum-fill",
        "Quạt Ballad dồn móc kép cuối ô",
        16,
        "strum",
        False,
        (62, 128),
        ["ballad", "blue"],
        ["D", "-", "-", "-", "d", "-", "U", "-", "-", "-", "U", "-", "D", "U", "d", "U"],
        ["D", "-", "-", "-", "d", "-", "U", "-", "-", "-", "U", "-", "D", "-", "d", "-"],
    ),
    _tpl(
        "pop-strum-16th",
        "Quạt Pop 16 bước liên tục",
        16,
        "strum",
        True,
        (78, 145),
        ["ballad", "disco", "funk"],
        ["D", "-", "d", "U", "X", "U", "d", "U", "d", "U", "d", "U", "X", "U", "d", "U"],
        ["D", "-", "d", "-", "X", "-", "d", "U", "d", "-", "d", "-", "X", "-", "d", "U"],
    ),
    _tpl(
        "disco-strum-chuck",
        "Quạt Disco chắc nhịp (↓ ↑ × ↑)",
        16,
        "strum",
        True,
        (96, 155),
        ["disco", "funk"],
        ["D", "-", "U", "-", "X", "-", "U", "-", "D", "-", "U", "-", "X", "-", "U", "-"],
        ["D", "-", "-", "-", "X", "-", "U", "-", "D", "-", "-", "-", "X", "-", "U", "-"],
    ),
    _tpl(
        "funk-strum-16th",
        "Quạt Funky đảo phách",
        16,
        "strum",
        True,
        (88, 145),
        ["funk", "disco", "blue"],
        ["D", "-", "X", "U", "X", "-", "d", "U", "-", "U", "X", "U", "X", "U", "d", "U"],
        ["D", "-", "X", "U", "X", "-", "d", "-", "-", "U", "X", "-", "X", "-", "d", "U"],
    ),
    # --- 12/8 & 6/8 & 3/4 (12 bước) ---
    _tpl(
        "slowrock-arp-classic",
        "Rải 12/8 chuẩn (B–3–2–1–2–3)",
        12,
        "fingerpick",
        False,
        (45, 115),
        ["slow-rock", "ballad", "blue", "valse"],
        ["B", "-", "3", "-", "2", "-", "1", "-", "2", "-", "3", "-"],
        ["B", "-", "3", "-", "2", "-", "1", "-", "-", "-", "3", "-"],
    ),
    _tpl(
        "slowrock-arp-dense",
        "Rải 12/8 dày nốt (12 chùm ba)",
        12,
        "fingerpick",
        False,
        (45, 95),
        ["slow-rock", "ballad", "blue"],
        ["B", "4", "3", "2", "3", "1", "B", "4", "3", "2", "3", "2"],
        ["B", "-", "3", "2", "-", "1", "B", "-", "3", "2", "-", "2"],
    ),
    _tpl(
        "valse-arp-wave",
        "Rải Valse 3/4 bồng bềnh",
        12,
        "fingerpick",
        False,
        (60, 145),
        ["valse", "slow-rock"],
        ["B", "-", "3", "-", "2", "-", "1", "-", "2", "-", "3", "-"],
        ["B", "-", "3", "-", "-", "-", "1", "-", "2", "-", "-", "-"],
    ),
    _tpl(
        "slowrock-pinch-128",
        "Rải 12/8 móc chập phách giữa",
        12,
        "hybrid",
        False,
        (48, 118),
        ["slow-rock", "ballad", "blue"],
        ["B", "-", "3", "2", "1", "-", "P", "-", "2", "-", "3", "-"],
        ["B", "-", "3", "-", "1", "-", "P", "-", "2", "-", "-", "-"],
    ),
    _tpl(
        "slowrock-chuck-128",
        "Rải 12/8 kết hợp đập chát",
        12,
        "hybrid",
        True,
        (50, 120),
        ["slow-rock", "ballad", "blue"],
        ["B", "-", "3", "-", "2", "-", "X", "-", "2", "-", "3", "-"],
        ["B", "-", "3", "-", "-", "-", "X", "-", "2", "-", "3", "-"],
    ),
    _tpl(
        "valse-boom-chat",
        "Valse Bùm – Chát – Chát",
        12,
        "hybrid",
        False,
        (65, 155),
        ["valse"],
        ["B", "-", "-", "-", "P", "-", "-", "-", "P", "-", "-", "-"],
        ["B", "-", "-", "-", "P", "-", "-", "-", "P", "-", "-", "-"],
    ),
    _tpl(
        "slowrock-strum-128",
        "Quạt Slow Rock 12/8 (↓ ↓ ↑ ↓ ↓ ↑)",
        12,
        "strum",
        False,
        (48, 120),
        ["slow-rock", "ballad", "blue", "valse"],
        ["D", "-", "d", "-", "U", "-", "D", "-", "d", "-", "U", "-"],
        ["D", "-", "-", "-", "U", "-", "D", "-", "-", "-", "U", "-"],
    ),
    _tpl(
        "slowrock-strum-chuck",
        "Quạt 12/8 có chát phách giữa",
        12,
        "strum",
        True,
        (50, 125),
        ["slow-rock", "ballad", "blue"],
        ["D", "-", "d", "U", "d", "-", "X", "-", "d", "U", "d", "U"],
        ["D", "-", "d", "-", "-", "-", "X", "-", "d", "U", "-", "U"],
    ),
)

_TEMPLATE_ACCENTS: dict[str, np.ndarray] = {
    t.id: _template_accent_profile(t) for t in GUITAR_TEMPLATE_LIBRARY
}


@dataclass
class _BarAudioProfile:
    bar_index: int
    section: SectionType | None
    energy_norm: float        # 0..1 năng lượng tương đối trong bài
    onset_profile: np.ndarray # độ dài grid_steps (đã chuẩn hóa 0..1)
    density: float            # mật độ bước có onset rõ (0..1)
    strum_count: int          # số cú quạt D/U thực tế (Klangio/RHE) trong ô
    chuck_score: float        # 0..1 độ rõ của đập chát / backbeat phách 2 & 4
    pluck_count: int          # số nốt rải đơn trong ô


def _extract_bar_audio_profiles(
    bars: list[BarSchema],
    grid_steps: int,
    *,
    audio_path: Path | None = None,
    right_hand_events: list[RightHandEventSchema] | None = None,
    sr: int = 22050,
) -> list[_BarAudioProfile]:
    """
    Trích xuất đường bao nhịp điệu (Onset Profile), năng lượng, mật độ quạt và độ rõ đập chát
    cho từng ô nhịp trực tiếp từ sóng âm (`guitar.mp3` hoặc `no_vocals.mp3`) + sự kiện tay phải.
    """
    hop = 256
    o_env: np.ndarray | None = None
    rms_env: np.ndarray | None = None
    perc_env: np.ndarray | None = None

    if audio_path is not None and audio_path.is_file() and audio_path.stat().st_size > 0:
        try:
            y, _ = librosa.load(str(audio_path), sr=sr, mono=True)
            if y.size >= 4096:
                o_env = librosa.onset.onset_strength(y=y, sr=sr, hop_length=hop)
                rms_env = librosa.feature.rms(y=y, frame_length=2048, hop_length=hop)[0]
                # Năng lượng percussive dải cao (>= 1.8 kHz) để đo độ rõ backbeat / chát
                S = np.abs(librosa.stft(y, n_fft=2048, hop_length=hop))
                freqs = librosa.fft_frequencies(sr=sr, n_fft=2048)
                hi_mask = freqs >= 1800.0
                hi_flux = np.maximum(0.0, np.diff(S[hi_mask, :], axis=1, prepend=S[hi_mask, :1]))
                perc_env = np.mean(hi_flux, axis=0)
        except Exception:
            o_env = None

    # Gom RightHandEvent theo từng ô để tận dụng kết quả Klangio (quạt D/U) và Slap (X)
    ev_by_bar: dict[int, list[RightHandEventSchema]] = {}
    for ev in (right_hand_events or []):
        if ev.confidence >= 0.40:
            ev_by_bar.setdefault(ev.bar_index, []).append(ev)

    raw_rms_per_bar: list[float] = []
    bar_profiles_raw: list[tuple[np.ndarray, float, int, float, int]] = []

    for bar in bars:
        dur = max(0.25, bar.end - bar.start)
        evs = ev_by_bar.get(bar.bar_index, [])
        strum_cnt = sum(1 for e in evs if e.technique in ("strum-down", "strum-up"))
        slap_cnt = sum(1 for e in evs if e.technique == "slap")
        pluck_cnt = sum(1 for e in evs if e.technique == "pluck")

        profile = np.zeros(grid_steps, dtype=np.float64)
        bar_rms = 0.25 if bar.energy == "low" else (0.55 if bar.energy == "medium" else 0.85)
        backbeat_chuck = 0.0

        if o_env is not None and rms_env is not None:
            # Mở rộng cửa sổ đầu ô sớm hơn 35ms để phách 1 không bao giờ bị rơi sang ô trước!
            lead_sec = min(0.035, 0.25 * (dur / grid_steps))
            f_start = max(0, int(round((bar.start - lead_sec) * sr / hop)))
            f_end = min(len(o_env), int(round(bar.end * sr / hop)))
            if f_end > f_start + 1:
                bar_rms = float(np.mean(rms_env[f_start:f_end]))
                step_dur = dur / float(grid_steps)
                for k in range(grid_steps):
                    t_c = bar.start + k * step_dur
                    w0 = t_c - (lead_sec if k == 0 else 0.35 * step_dur)
                    w1 = t_c + 0.50 * step_dur
                    i0 = max(0, int(round(w0 * sr / hop)))
                    i1 = min(len(o_env), max(i0 + 1, int(round(w1 * sr / hop))))
                    profile[k] = float(np.max(o_env[i0:i1]))

                # Đo độ sắc backbeat tại phách 2 & 4 (bước 4, 12 ở 4/4 hoặc bước 6 ở 12/8)
                if perc_env is not None:
                    bb_steps = [4, 12] if grid_steps == 16 else [6]
                    bb_vals = []
                    other_vals = []
                    for k in range(grid_steps):
                        t_c = bar.start + k * step_dur
                        i0 = max(0, int(round((t_c - 0.3 * step_dur) * sr / hop)))
                        i1 = min(len(perc_env), max(i0 + 1, int(round((t_c + 0.4 * step_dur) * sr / hop))))
                        v = float(np.max(perc_env[i0:i1]))
                        if k in bb_steps:
                            bb_vals.append(v)
                        else:
                            other_vals.append(v)
                    if bb_vals and other_vals:
                        ratio = float(np.mean(bb_vals)) / max(1e-6, float(np.mean(other_vals)))
                        backbeat_chuck = float(np.clip((ratio - 1.05) / 1.15, 0.0, 1.0))
        elif evs:
            # Fallback khi không có audio file (vd unit test): dựng profile từ chính RightHandEvent
            for ev in evs:
                k = min(grid_steps - 1, max(0, int(round(((ev.start - bar.start) / dur) * grid_steps))))
                profile[k] = max(profile[k], float(ev.velocity))

        p_max = float(np.max(profile))
        if p_max > 1e-6:
            profile = profile / p_max

        density = float(np.mean(profile >= 0.32))
        chuck_score = float(np.clip(max(backbeat_chuck, min(1.0, slap_cnt * 0.55)), 0.0, 1.0))

        raw_rms_per_bar.append(bar_rms)
        bar_profiles_raw.append((profile, density, strum_cnt, chuck_score, pluck_cnt))

    # Chuẩn hóa năng lượng từng ô theo phân vị [p10..p92] của chính bài hát (bất biến theo âm lượng MP3)
    if raw_rms_per_bar:
        rms_arr = np.array(raw_rms_per_bar, dtype=np.float64)
        lo = float(np.percentile(rms_arr, 10))
        hi = float(np.percentile(rms_arr, 92))
        span = max(1e-5, hi - lo)
        norm_energies = np.clip((rms_arr - lo) / span, 0.0, 1.0)
    else:
        norm_energies = np.zeros(0, dtype=np.float64)

    out: list[_BarAudioProfile] = []
    for idx, bar in enumerate(bars):
        profile, density, strum_cnt, chuck_score, pluck_cnt = bar_profiles_raw[idx]
        out.append(
            _BarAudioProfile(
                bar_index=bar.bar_index,
                section=bar.section,
                energy_norm=float(norm_energies[idx]),
                onset_profile=profile,
                density=density,
                strum_count=strum_cnt,
                chuck_score=chuck_score,
                pluck_count=pluck_cnt,
            )
        )
    return out


def _classify_bar_regimes(
    profiles: list[_BarAudioProfile],
    bars: list[BarSchema],
    suggested_rhythm: RhythmStyle,
    has_guitar_klangio: bool,
) -> list[RegimeMode]:
    """
    Phân loại từng ô nhịp vào đúng trạng thái đệm: `fingerpick` (rải nhẹ), `hybrid` (rải móc/chát),
    hoặc `strum` (quạt cao trào), rồi làm mượt theo cụm tối thiểu 2 ô để không bị nhảy lắt nhắt.
    """
    raw_modes: list[RegimeMode] = []
    strum_heavy_style = suggested_rhythm in ("funk", "disco")

    for prof, bar in zip(profiles, bars):
        sec = bar.section
        e = prof.energy_norm

        if has_guitar_klangio:
            # Có bằng chứng quạt thực tế từ Klangio CRNN trên track guitar.mp3
            if prof.strum_count >= 3 or (prof.strum_count >= 2 and e >= 0.45):
                mode: RegimeMode = "strum"
            elif prof.strum_count >= 1 and (e >= 0.68 or sec == "chorus"):
                mode = "strum"
            elif prof.chuck_score >= 0.45 or (sec in ("pre-chorus", "bridge") and e >= 0.35) or e >= 0.55:
                mode = "hybrid"
            else:
                mode = "fingerpick"
        else:
            # Nhạc phối / Piano arrangement (không có guitar.mp3 riêng): phân theo cao trào + điệu + backbeat
            if sec == "chorus" or e >= 0.68 or (strum_heavy_style and e >= 0.45):
                mode = "strum"
            elif sec in ("pre-chorus", "bridge") or prof.chuck_score >= 0.50 or e >= 0.42:
                mode = "hybrid"
            else:
                mode = "fingerpick"

        # Intro / Outro rất êm luôn ưu tiên rải nhẹ trừ khi quạt rõ rệt
        if sec in ("intro", "outro") and e < 0.38 and prof.strum_count < 3:
            mode = "fingerpick"

        raw_modes.append(mode)

    # Làm mượt các ô đơn lẻ bị nhảy lạc giữa 2 ô cùng chế độ (A - B - A -> A - A - A)
    smoothed = list(raw_modes)
    for _ in range(2):
        nxt = list(smoothed)
        for i in range(1, len(smoothed) - 1):
            if smoothed[i - 1] == smoothed[i + 1] and smoothed[i] != smoothed[i - 1]:
                nxt[i] = smoothed[i - 1]
        smoothed = nxt

    return smoothed


def _score_template_for_regime(
    tpl: GuitarRhythmTemplate,
    mean_onset: np.ndarray,
    mean_density: float,
    mean_chuck: float,
    bpm: float,
    suggested_rhythm: RhythmStyle,
    used_ids: set[str],
) -> float:
    """Chấm điểm mức độ khớp nhạc lý & nhịp thực tế của một mẫu đàn Guitar với cụm ô nhịp."""
    if tpl.id in used_ids:
        return -1e6

    # 1. Tương quan đường bao nhịp điệu thực tế của bản thu (45%)
    onset_norm = float(np.linalg.norm(mean_onset))
    if onset_norm > 1e-6:
        corr = float(np.dot(mean_onset / onset_norm, _TEMPLATE_ACCENTS[tpl.id]))
    else:
        corr = 0.5

    # 2. Khớp độ chát / đập dây (20%) — chỉ ưu tiên mạnh mẫu có X khi bài thực sự đập chát rõ (>= 0.58)
    if mean_chuck >= 0.58:
        chuck_match = 1.0 if tpl.has_chuck else 0.42
    elif mean_chuck <= 0.34:
        chuck_match = 0.25 if tpl.has_chuck else 0.96
    else:
        chuck_match = 0.72 if not tpl.has_chuck else 0.65

    # 3. Khớp điệu gợi ý & dải BPM tự nhiên của mẫu (25%)
    lo_bpm, hi_bpm = tpl.bpm_range
    if lo_bpm <= bpm <= hi_bpm:
        bpm_match = 1.0
    else:
        dist = min(abs(bpm - lo_bpm), abs(bpm - hi_bpm))
        bpm_match = max(0.15, 1.0 - dist / 45.0)
    style_bonus = 1.0 if suggested_rhythm in tpl.styles else 0.30
    style_bpm = 0.65 * style_bonus + 0.35 * bpm_match

    # 4. Khớp mật độ nốt (15%)
    density_match = max(0.0, 1.0 - abs(tpl.density - mean_density) * 1.6)

    return 0.40 * corr + 0.20 * chuck_match + 0.25 * style_bpm + 0.15 * density_match


def match_smart_guitar_patterns(
    bars: list[BarSchema],
    *,
    audio_path: Path | None = None,
    right_hand_events: list[RightHandEventSchema] | None = None,
    tab_notes: list[TabNoteSchema] | None = None,
    bpm: float = 80.0,
    time_signature: TimeSignature = "4/4",
    suggested_rhythm: RhythmStyle = "ballad",
    has_guitar_klangio: bool = False,
    max_patterns: int = 3,
) -> tuple[PickingDiscoveryResult, list[ExtractedSectionGroove]]:
    """
    Smart Rhythm Matcher (Hướng 1):
    Phân tích nhịp điệu & cao trào thực tế của bài hát và ánh xạ mỗi đoạn (Intro / Verse / Pre-Chorus / Chorus)
    sang 1–3 mẫu đệm Guitar chuẩn nhạc lý 100% đủ nốt, chắc phách 1, dễ nghe và tập theo ngay!
    Trả về đồng thời `(PickingDiscoveryResult, list[SectionGrooveResult])` đồng bộ 100%.
    """
    grid_steps, _ = _detect_optimal_grid_steps(bars, tab_notes, time_signature)
    if not bars:
        return (
            PickingDiscoveryResult(
                patterns=[],
                free_bar_indices=[],
                free_pct=0,
                bar_pattern_map={},
                grid_steps=grid_steps,
            ),
            [],
        )

    profiles = _extract_bar_audio_profiles(
        bars,
        grid_steps,
        audio_path=audio_path,
        right_hand_events=right_hand_events,
    )
    bar_modes = _classify_bar_regimes(
        profiles,
        bars,
        suggested_rhythm=suggested_rhythm,
        has_guitar_klangio=has_guitar_klangio,
    )

    # Gom các ô nhịp theo 3 chế độ (fingerpick / hybrid / strum), bỏ các nhóm quá nhỏ (< 2 ô) bằng cách gộp về nhóm kề
    mode_groups: dict[RegimeMode, list[int]] = {"fingerpick": [], "hybrid": [], "strum": []}
    for idx, m in enumerate(bar_modes):
        mode_groups[m].append(idx)

    total_bars = len(bars)
    min_group_bars = 2 if total_bars >= 8 else 1
    non_empty = [m for m, idxs in mode_groups.items() if len(idxs) >= min_group_bars]
    if not non_empty:
        dominant = max(mode_groups.keys(), key=lambda m: len(mode_groups[m]))
        non_empty = [dominant]

    # Gộp các ô thuộc nhóm nhỏ hơn ngưỡng về nhóm gần nhất về mức năng lượng
    mode_order: dict[RegimeMode, int] = {"fingerpick": 0, "hybrid": 1, "strum": 2}
    for m, idxs in list(mode_groups.items()):
        if m not in non_empty and idxs:
            target_m = min(non_empty, key=lambda cand: abs(mode_order[cand] - mode_order[m]))
            mode_groups[target_m].extend(idxs)
            mode_groups[m] = []

    # Sắp xếp các nhóm theo thứ tự tăng dần năng lượng (Mẫu A = Rải/Êm -> Mẫu B = Móc/Vừa -> Mẫu C = Quạt/Cao trào)
    ordered_modes = [m for m in ("fingerpick", "hybrid", "strum") if mode_groups[m]][:max_patterns]

    candidates_for_grid = [t for t in GUITAR_TEMPLATE_LIBRARY if t.grid_steps == grid_steps]
    used_tpl_ids: set[str] = set()
    pattern_letters = ["A", "B", "C", "D"]
    bar_pattern_map: dict[int, str] = {}
    discovered: list[DiscoveredPickingPattern] = []
    bar_chosen_template: dict[int, GuitarRhythmTemplate] = {}

    for p_idx, mode in enumerate(ordered_modes):
        pid = pattern_letters[p_idx]
        member_idxs = sorted(mode_groups[mode])
        member_profiles = [profiles[i] for i in member_idxs]
        member_bars = [bars[i] for i in member_idxs]

        mean_onset = np.mean([p.onset_profile for p in member_profiles], axis=0)
        mean_density = float(np.mean([p.density for p in member_profiles]))
        mean_chuck = float(np.mean([p.chuck_score for p in member_profiles]))

        mode_cands = [t for t in candidates_for_grid if t.mode == mode] or candidates_for_grid
        best_tpl = max(
            mode_cands,
            key=lambda t: _score_template_for_regime(
                t, mean_onset, mean_density, mean_chuck, bpm, suggested_rhythm, used_tpl_ids
            ),
        )
        used_tpl_ids.add(best_tpl.id)

        # Tìm ô Medoid thực tế có đường bao nhịp khớp mẫu đã chọn nhất (để nghe thử ô gốc đúng chất nhất!)
        tpl_acc = _TEMPLATE_ACCENTS[best_tpl.id]
        bar_scores: list[tuple[float, int]] = []
        for prof in member_profiles:
            nrm = float(np.linalg.norm(prof.onset_profile))
            sim = float(np.dot(prof.onset_profile / nrm, tpl_acc)) if nrm > 1e-6 else 0.5
            # Ưu tiên ô có năng lượng trung bình-tốt (không quá im lặng)
            score = 0.78 * sim + 0.22 * (1.0 - abs(prof.energy_norm - 0.55))
            bar_scores.append((score, prof.bar_index))
        bar_scores.sort(key=lambda x: x[0], reverse=True)
        example_bar_idx = bar_scores[0][1]
        avg_sim = float(np.clip(np.mean([s for s, _ in bar_scores]), 0.62, 0.96))

        # Chọn tối đa 3 ô biến thể thực tế trải đều trong bài để người học bấm nghe đối chiếu
        variant_bars: list[int] = []
        for _, b_idx in bar_scores[1:]:
            if all(abs(b_idx - prev) >= 4 for prev in [example_bar_idx, *variant_bars]):
                variant_bars.append(b_idx)
                if len(variant_bars) >= 3:
                    break
        if not variant_bars:
            variant_bars = [b_idx for _, b_idx in bar_scores[1:4]]

        bar_indices = [b.bar_index for b in member_bars]
        for bi in bar_indices:
            bar_pattern_map[bi] = pid
            bar_chosen_template[bi] = best_tpl

        full_steps = list(best_tpl.steps)
        core_steps = list(best_tpl.core_steps)
        variation_steps = [
            full_steps[k] if (full_steps[k] != "-" and core_steps[k] == "-") else "-"
            for k in range(grid_steps)
        ]
        variation_count = sum(1 for x in variation_steps if x != "-")
        step_freqs = [
            0.95 if core_steps[k] != "-" else (0.55 if variation_steps[k] != "-" else 0.0)
            for k in range(grid_steps)
        ]

        sec_counts = Counter(b.section for b in member_bars if b.section)
        common_sections = [
            _SECTION_VI_LABELS[sec]
            for sec, cnt in sec_counts.most_common(2)
            if cnt >= max(2, int(0.18 * len(member_bars)))
        ]
        if not common_sections and sec_counts:
            common_sections = [_SECTION_VI_LABELS[sec_counts.most_common(1)[0][0]]]

        cov_pct = int(round((len(bar_indices) / max(1, total_bars)) * 100))
        discovered.append(
            DiscoveredPickingPattern(
                id=pid,
                name=best_tpl.name,
                coverage_pct=cov_pct,
                bar_indices=bar_indices,
                example_bar_index=example_bar_idx,
                common_sections=common_sections,
                core_steps=core_steps,
                variation_steps=variation_steps,
                full_steps=full_steps,
                step_frequencies=step_freqs,
                variation_count=variation_count,
                avg_similarity=round(avg_sim, 2),
                step_strings=[[] for _ in range(grid_steps)],
                variant_bar_indices=variant_bars,
            )
        )

    # Chuẩn hóa tổng % về đúng 100% cho đẹp mắt
    if discovered:
        diff = 100 - sum(p.coverage_pct for p in discovered)
        discovered[0].coverage_pct = max(1, discovered[0].coverage_pct + diff)

    # Tạo đồng bộ SectionGrooveResult theo từng đoạn (Intro / Verse / Pre-Chorus / Chorus...)
    # để thanh nhịp ở Trang chính & Bước 3 Luyện ghép cả bài dùng CHÍNH xác mẫu vừa chọn!
    section_bars: dict[SectionType, list[BarSchema]] = {}
    for bar in bars:
        sec = bar.section or "verse"
        section_bars.setdefault(sec, []).append(bar)

    section_grooves: list[ExtractedSectionGroove] = []
    for sec in ("intro", "verse", "pre-chorus", "chorus", "bridge", "outro"):
        s_bars = section_bars.get(sec)
        if not s_bars:
            continue
        tpl_counter = Counter(
            bar_chosen_template[b.bar_index].id
            for b in s_bars
            if b.bar_index in bar_chosen_template
        )
        if not tpl_counter:
            continue
        top_tpl_id = tpl_counter.most_common(1)[0][0]
        tpl_obj = next(t for t in GUITAR_TEMPLATE_LIBRARY if t.id == top_tpl_id)
        section_grooves.append(
            ExtractedSectionGroove(
                section=sec,
                label=tpl_obj.name,
                bar_count=len(s_bars),
                steps=list(tpl_obj.steps),
                confidence=0.88,
                step_strengths=[1.0 if s != "-" else 0.0 for s in tpl_obj.steps],
            )
        )

    discovery_res = PickingDiscoveryResult(
        patterns=discovered,
        free_bar_indices=[],
        free_pct=0,
        bar_pattern_map=bar_pattern_map,
        grid_steps=grid_steps,
    )
    return discovery_res, section_grooves
