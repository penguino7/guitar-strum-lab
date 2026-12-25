from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import librosa
import numpy as np

from app.mir.tab_transcriber import _load_mono_audio
from app.songs.schemas import BarSchema, SectionType, TabNoteSchema, TimeSignature

GROOVE_SR = 22050
GROOVE_HOP = 256
GROOVE_NFFT = 2048


@dataclass
class ExtractedSectionGroove:
    section: SectionType
    label: str
    bar_count: int
    steps: list[str]
    confidence: float
    step_strengths: list[float]


def _classify_groove_label(steps: list[str], *, is_triplet_feel: bool = False) -> str:
    active = [s for s in steps if s != "-"]
    if not active:
        return "Nghỉ / Ngân"
    has_bass = "B" in active
    has_chop = "P" in active
    has_chuck = "X" in active
    strum_count = sum(1 for s in active if s in {"D", "d", "U"})
    pluck_count = sum(1 for s in active if s in {"1", "2", "3"})
    has_strum = strum_count > 0
    has_pluck = pluck_count > 0

    if is_triplet_feel and has_bass and (has_chop or has_pluck):
        if has_chuck:
            return "Rải móc & Chát nhịp chùm ba (12/8)"
        return "Rải & Móc đôi nhịp chùm ba (12/8)"
    if has_bass and (has_chop or has_chuck) and strum_count <= 1 and pluck_count == 0:
        return "Bùm - Chập / Chát (Reggae Chill)"
    if has_bass and has_pluck and (has_chop or has_chuck) and strum_count <= 1:
        return "Tỉa & Móc đôi kết hợp Chát"
    if has_chuck and has_strum:
        return "Quạt kết hợp Đập chát (X)"
    if has_pluck and not has_strum:
        return "Rải / Tỉa dây Acoustic"
    if has_strum and has_pluck:
        return "Quạt kết hợp Tỉa"
    if has_strum:
        return "Quạt chả theo nhịp"
    return "Đệm nhịp theo bản thu"


def _detect_optimal_grid_steps(
    bars: list[BarSchema],
    tab_notes: list[TabNoteSchema] | None,
    time_signature: TimeSignature,
) -> tuple[int, bool]:
    """
    Tự động chọn lưới chia ô nhịp sát bản thu nhất:
    - 3/4 hoặc 6/8 -> luôn dùng 12 bước.
    - 4/4 -> kiểm tra độ khít pha (phase error) của các nốt guitar thật trên lưới 12 bước (chùm ba 12/8,
      vd Blues / Slow Rock / Anh Đếch Cần Gì Nhiều Ngoài Em) so với lưới 16 bước (4/4 thẳng).
      Nếu nốt rơi khít hẳn vào lưới 12 bước (`err_12 < 0.20` và nhỏ hơn `err_16` ít nhất 0.04) -> chọn 12 bước!
    """
    if time_signature != "4/4":
        return 12, False

    if not tab_notes or len(tab_notes) < 24:
        return 16, False

    bar_map = {b.bar_index: b for b in bars}
    errs_12: list[float] = []
    errs_16: list[float] = []

    for note in tab_notes:
        bar = bar_map.get(note.bar_index)
        if not bar:
            continue
        dur = bar.end - bar.start
        if dur < 0.4:
            continue
        rel = (note.start - bar.start) / dur
        p12 = rel * 12.0
        p16 = rel * 16.0
        errs_12.append(abs(p12 - round(p12)))
        errs_16.append(abs(p16 - round(p16)))

    if len(errs_12) < 24:
        return 16, False

    mean_12 = float(np.mean(errs_12))
    mean_16 = float(np.mean(errs_16))
    if mean_12 < 0.20 and mean_12 < mean_16 - 0.04:
        return 12, True
    return 16, False


def extract_section_grooves_from_waveform(
    y: np.ndarray,
    bars: list[BarSchema],
    *,
    tab_notes: list[TabNoteSchema] | None = None,
    time_signature: TimeSignature = "4/4",
    sr: int = GROOVE_SR,
) -> list[ExtractedSectionGroove]:
    """
    Bóc mẫu tay phải lặp lại đặc trưng cho từng đoạn nhạc (Intro / Verse / Pre-Chorus / Chorus)
    bằng kỹ thuật Section Groove Folding + HPSS + Tab Note Hit-Rate Fusion trên sóng `guitar.mp3`.

    Kết hợp 2 nguồn tín hiệu:
    1. Sóng âm `guitar.mp3` (onset, spectral centroid, flatness, low/high, decay) -> bắt chuẩn
       nhấn mạnh, bass trầm, chập sáng và đập chát percussive (X).
    2. Tỷ lệ lặp lại của `tab_notes` trên từng bước trong ô nhịp -> không bỏ sót các nốt tỉa/móc
       nhẹ nhàng nằm giữa các phách nhấn mạnh, đồng thời tự nhận diện nhịp chùm ba (12/8).
    """
    if y.size < GROOVE_NFFT * 2 or not bars:
        return []

    total_steps, is_triplet_feel = _detect_optimal_grid_steps(bars, tab_notes, time_signature)
    beats_per_bar = 4 if time_signature == "4/4" else (3 if time_signature == "3/4" else 6)
    steps_per_beat = max(1, total_steps // beats_per_bar)

    # 1. Tính các đặc trưng vật lý tay phải trên toàn track guitar.mp3
    o_total = librosa.onset.onset_strength(y=y, sr=sr, hop_length=GROOVE_HOP)
    S = np.abs(librosa.stft(y, n_fft=GROOVE_NFFT, hop_length=GROOVE_HOP))
    S_pow = S ** 2
    freqs = librosa.fft_frequencies(sr=sr, n_fft=GROOVE_NFFT)

    low_mask = (freqs >= 75.0) & (freqs < 280.0)
    high_mask = (freqs >= 1200.0) & (freqs < 5500.0)
    e_low = S_pow[low_mask, :].mean(axis=0)
    e_high = S_pow[high_mask, :].mean(axis=0)

    rms = librosa.feature.rms(S=S, frame_length=GROOVE_NFFT, hop_length=GROOVE_HOP)[0]
    cent = librosa.feature.spectral_centroid(S=S, sr=sr)[0]
    flat = librosa.feature.spectral_flatness(S=S)[0]
    times = librosa.frames_to_time(np.arange(len(o_total)), sr=sr, hop_length=GROOVE_HOP)

    # Gom tab_notes theo ô nhịp
    tab_by_bar: dict[int, list[TabNoteSchema]] = {}
    for note in tab_notes or []:
        tab_by_bar.setdefault(note.bar_index, []).append(note)

    # 2. Nhóm các ô nhịp theo section giữ nguyên thứ tự xuất hiện
    section_order: list[SectionType] = []
    bars_by_section: dict[SectionType, list[BarSchema]] = {}
    for bar in bars:
        sec: SectionType = bar.section or "verse"
        if sec not in bars_by_section:
            section_order.append(sec)
            bars_by_section[sec] = []
        bars_by_section[sec].append(bar)

    results: list[ExtractedSectionGroove] = []
    n_frames = len(o_total)

    for sec in section_order:
        sec_bars = bars_by_section[sec]
        if len(sec_bars) < 2 and len(section_order) > 1:
            continue

        step_o = np.zeros(total_steps, dtype=np.float64)
        step_cent = np.zeros(total_steps, dtype=np.float64)
        step_flat = np.zeros(total_steps, dtype=np.float64)
        step_low = np.zeros(total_steps, dtype=np.float64)
        step_high = np.zeros(total_steps, dtype=np.float64)
        step_decay = np.zeros(total_steps, dtype=np.float64)

        step_tab_hits = np.zeros(total_steps, dtype=np.float64)
        step_tab_bars: list[set[int]] = [set() for _ in range(total_steps)]
        step_tab_str_sum = np.zeros(total_steps, dtype=np.float64)
        step_tab_pinch_cnt = np.zeros(total_steps, dtype=np.float64)
        step_tab_strum_cnt = np.zeros(total_steps, dtype=np.float64)
        valid_bars = 0

        for bar in sec_bars:
            dur = bar.end - bar.start
            if dur < 0.4:
                continue
            valid_bars += 1
            step_dur = dur / total_steps

            for k in range(total_steps):
                t_center = bar.start + k * step_dur
                i0 = int(np.searchsorted(times, t_center - 0.35 * step_dur))
                i1 = int(np.searchsorted(times, t_center + 0.50 * step_dur))
                i0 = max(0, min(n_frames - 1, i0))
                i1 = max(i0 + 1, min(n_frames, i1))

                pk = i0 + int(np.argmax(o_total[i0:i1]))
                step_o[k] += float(o_total[pk])

                pk_e = min(n_frames, pk + 4)
                step_low[k] += float(e_low[pk:pk_e].mean())
                step_high[k] += float(e_high[pk:pk_e].mean())

                c_idx = min(len(cent) - 1, pk + 1)
                step_cent[k] += float(cent[c_idx])
                step_flat[k] += float(flat[c_idx])

                r_pk = max(1e-6, float(rms[pk : min(len(rms), pk + 3)].max()))
                if pk + 10 < len(rms):
                    r_later = float(rms[pk + 10 : min(len(rms), pk + 14)].mean())
                    step_decay[k] += min(1.5, r_later / r_pk)
                else:
                    step_decay[k] += 0.85

            for note in tab_by_bar.get(bar.bar_index, []):
                rel = (note.start - bar.start) / dur
                k = int(round(rel * total_steps)) % total_steps
                step_tab_hits[k] += 1.0
                step_tab_bars[k].add(bar.bar_index)
                step_tab_str_sum[k] += float(note.string)
                if note.technique == "pinch":
                    step_tab_pinch_cnt[k] += 1.0
                elif note.technique in {"strum-down", "strum-up"}:
                    step_tab_strum_cnt[k] += 1.0

        if valid_bars == 0:
            continue

        step_o /= valid_bars
        step_cent /= valid_bars
        step_flat /= valid_bars
        step_low /= valid_bars
        step_high /= valid_bars
        step_decay /= valid_bars
        step_low_hi = step_low / (step_high + 1e-6)
        step_poly = step_tab_hits / valid_bars
        step_hit_rate = np.array([len(s) / valid_bars for s in step_tab_bars], dtype=np.float64)
        step_mean_str = np.where(step_tab_hits > 0, step_tab_str_sum / np.maximum(step_tab_hits, 1.0), 3.0)

        max_o = float(np.max(step_o))
        if max_o < 0.35:
            continue
        med_o = float(np.median(step_o))

        # 3. Chọn các bước tay phải thực sự xuất hiện đều đặn:
        #    Kết hợp sóng âm onset (bắt nhấn mạnh & chát X) + tỷ lệ lặp của tab_notes (bắt nốt tỉa/móc nhẹ!)
        base_thresh = max(0.32 * max_o, 1.45 * med_o)
        active_indices: list[int] = []
        active_by_tab_only: set[int] = set()

        for k in range(total_steps):
            is_on_beat = (k % steps_per_beat) == 0
            is_half_beat = steps_per_beat == 4 and (k % 4) == 2

            onset_ok = False
            if is_on_beat:
                onset_ok = step_o[k] >= max(0.28 * max_o, 1.25 * med_o)
            elif is_half_beat:
                onset_ok = step_o[k] >= max(0.30 * max_o, 1.35 * med_o)
            elif steps_per_beat == 3:
                # Nhịp chùm ba (12/8): mỗi bước đều rộng ~250-320ms, không bị bóng 1/16
                onset_ok = step_o[k] >= max(0.34 * max_o, 1.30 * med_o)
            else:
                prev_k = (k - 1) % total_steps
                if not (step_o[prev_k] > 1.7 * step_o[k] and step_o[k] < 0.55 * max_o):
                    onset_ok = step_o[k] >= max(0.48 * max_o, 1.95 * med_o)

            # Tỷ lệ lặp lại của nốt guitar thực tế tại bước k:
            # Nếu >= 68% số ô trong đoạn đều có nốt gảy tại bước k (vd nốt tỉa/móc giữa các phách nhấn),
            # giữ lại ngay cả khi âm lượng gảy êm hơn cú đập/chát!
            tab_rate_thresh = 0.68 if steps_per_beat == 3 else (0.58 if is_on_beat or is_half_beat else 0.72)
            tab_ok = valid_bars >= 3 and step_hit_rate[k] >= tab_rate_thresh

            if onset_ok or tab_ok:
                active_indices.append(k)
                if tab_ok and not onset_ok:
                    active_by_tab_only.add(k)

        if not active_indices:
            active_indices = [int(np.argmax(step_o))]

        active_cents = [float(step_cent[k]) for k in active_indices]
        active_flats = [float(step_flat[k]) for k in active_indices]
        active_lh = [float(step_low_hi[k]) for k in active_indices]
        active_polys = [float(step_poly[k]) for k in active_indices]

        max_act_cent = max(active_cents)
        min_act_lh = min(active_lh)
        max_act_lh = max(active_lh)
        max_act_flat = max(active_flats)
        max_act_poly = max(active_polys) if active_polys else 0.0

        has_boom_chick_contrast = max_act_cent >= 1380.0 and (max_act_lh / max(min_act_lh, 1e-3)) >= 8.0
        is_gentle_fingerpicking = (
            max_act_flat < 0.0007
            and max_act_cent < 1050.0
            and not has_boom_chick_contrast
        )

        # 4. Gán nhãn động tác tay phải chuẩn xác cho từng bước
        steps = ["-"] * total_steps
        pluck_cycle = ["B", "3", "2", "1"]
        pluck_idx = 0

        for k in active_indices:
            c = float(step_cent[k])
            f = float(step_flat[k])
            d = float(step_decay[k])
            lh = float(step_low_hi[k])
            o = float(step_o[k])
            is_on_beat = (k % steps_per_beat) == 0

            # Nếu bước này được giữ lại nhờ nốt tỉa/móc đều đặn trong tab_notes (êm hơn phách nhấn):
            # đọc trực tiếp kỹ thuật & dây đàn từ tab_notes!
            if k in active_by_tab_only:
                hits_k = max(1.0, float(step_tab_hits[k]))
                pinch_ratio = float(step_tab_pinch_cnt[k]) / hits_k
                avg_poly_when_hit = hits_k / max(1.0, float(len(step_tab_bars[k])))
                ms = float(step_mean_str[k])
                if pinch_ratio >= 0.48 or avg_poly_when_hit >= 1.65:
                    steps[k] = "P"
                elif ms >= 4.2:
                    steps[k] = "B"
                elif ms >= 2.7:
                    steps[k] = "3"
                elif ms >= 1.7:
                    steps[k] = "2"
                else:
                    steps[k] = "1"
                continue

            # Ưu tiên 1: Đập chát / Slap percussive (X)
            is_percussive_chuck = (
                (f >= 0.0018 and c >= 1300.0 and d <= 0.78)
                or (f >= 0.0040 and c >= 1200.0 and d <= 0.80)
            )
            if is_percussive_chuck:
                steps[k] = "X"
                continue

            # Ưu tiên 2: Phong cách Boom-Chick / Reggae / Blues 12/8 có tương phản Bass vs Chập sáng
            if has_boom_chick_contrast:
                if is_on_beat and lh >= 0.35 * max_act_lh and c < 1300.0:
                    steps[k] = "B"
                elif c >= 1380.0 and lh <= 0.25 * max_act_lh:
                    steps[k] = "P"
                elif not is_on_beat:
                    # Bước nối giữa các phách: phân biệt móc/tỉa nếu có tab_notes, ngược lại quạt nhẹ
                    if step_tab_hits[k] > 0:
                        hits_k = float(step_tab_hits[k])
                        pinch_ratio = float(step_tab_pinch_cnt[k]) / hits_k
                        ms = float(step_mean_str[k])
                        if pinch_ratio >= 0.48:
                            steps[k] = "P"
                        elif ms >= 4.2:
                            steps[k] = "B"
                        elif ms >= 2.7:
                            steps[k] = "3"
                        elif ms >= 1.7:
                            steps[k] = "2"
                        else:
                            steps[k] = "1"
                    else:
                        steps[k] = "d" if c < 1150.0 else "U"
                else:
                    steps[k] = "D" if o >= 0.60 * max_o else "d"
                continue

            # Ưu tiên 3: Phong cách Rải / Tỉa Acoustic êm
            if is_gentle_fingerpicking:
                if k == 0:
                    steps[k] = "B"
                    pluck_idx = 1
                elif step_tab_hits[k] > 0:
                    ms = float(step_mean_str[k])
                    if ms >= 4.1:
                        steps[k] = "B"
                    elif ms >= 2.7:
                        steps[k] = "3"
                    elif ms >= 1.7:
                        steps[k] = "2"
                    else:
                        steps[k] = "1"
                else:
                    steps[k] = pluck_cycle[pluck_idx % len(pluck_cycle)]
                    pluck_idx += 1
                continue

            # Ưu tiên 4: Quạt chả / Đệm tiết tấu theo nguyên lý lắc cổ tay phải
            if is_on_beat:
                if lh >= 2.2 * float(np.median(active_lh)) and c < 1050.0 and max_act_poly < 2.2:
                    steps[k] = "B"
                else:
                    steps[k] = "D" if o >= 0.45 * max_o else "d"
            else:
                steps[k] = "U"

        # Tính độ tự tin
        active_mean_o = float(np.mean([step_o[k] for k in active_indices]))
        inactive_vals = [float(step_o[k]) for k in range(total_steps) if k not in active_indices]
        bg_mean_o = float(np.mean(inactive_vals)) if inactive_vals else 0.1
        snr = active_mean_o / max(bg_mean_o, 0.1)
        tab_conf = float(np.mean([step_hit_rate[k] for k in active_indices])) if tab_notes else 0.0
        confidence = round(float(np.clip(max((snr - 1.2) / 3.5, tab_conf * 0.95), 0.40, 0.98)), 2)

        results.append(
            ExtractedSectionGroove(
                section=sec,
                label=_classify_groove_label(steps, is_triplet_feel=is_triplet_feel),
                bar_count=valid_bars,
                steps=steps,
                confidence=confidence,
                step_strengths=[round(float(v / max_o), 3) for v in step_o],
            )
        )

    return results


def extract_section_grooves(
    guitar_path: Path,
    bars: list[BarSchema],
    *,
    tab_notes: list[TabNoteSchema] | None = None,
    time_signature: TimeSignature = "4/4",
) -> list[ExtractedSectionGroove]:
    if not guitar_path.is_file() or guitar_path.stat().st_size == 0:
        return []
    y = _load_mono_audio(guitar_path, target_sr=GROOVE_SR)
    return extract_section_grooves_from_waveform(
        y,
        bars,
        tab_notes=tab_notes,
        time_signature=time_signature,
        sr=GROOVE_SR,
    )
