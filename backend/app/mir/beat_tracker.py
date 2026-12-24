from __future__ import annotations

from dataclasses import dataclass

import librosa
import numpy as np

from app.songs.schemas import EnergyLevel, SectionType, TimeSignature


@dataclass
class BarBeatInfo:
    bar_index: int
    start: float
    end: float
    beat_indices: list[int]
    rms_energy: float
    energy_level: EnergyLevel
    section: SectionType


@dataclass
class BeatTrackingResult:
    bpm: float
    time_signature: TimeSignature
    beats_per_bar: int
    beat_times: list[float]
    beat_frames: np.ndarray
    bars: list[BarBeatInfo]
    onset_density: float
    syncopation_score: float
    beat_strengths: list[float]
    beat_rms: list[float]
    duration: float


def _estimate_meter(onset_env: np.ndarray, beat_frames: np.ndarray) -> tuple[TimeSignature, int]:
    """Ước lượng sơ bộ nhịp 4/4 hay 6/8 dựa trên chu kỳ nhấn mạnh của onset theo từng phách."""
    if len(beat_frames) < 12:
        return "4/4", 4

    beat_strength = librosa.util.sync(
        onset_env[np.newaxis, :],
        beat_frames,
        aggregate=np.mean,
    )[0]
    beat_strength = beat_strength - np.mean(beat_strength)
    norm = float(np.dot(beat_strength, beat_strength))
    if norm <= 1e-8:
        return "4/4", 4

    def autocorr(lag: int) -> float:
        if lag >= len(beat_strength):
            return 0.0
        return float(np.dot(beat_strength[:-lag], beat_strength[lag:]) / norm)

    score_4 = autocorr(4) + 0.5 * autocorr(8)
    score_6 = autocorr(6) + 0.65 * autocorr(3)

    # Chỉ chọn 6/8 khi tín hiệu chu kỳ 3/6 vượt trội rõ ràng so với 4/4
    if score_6 > score_4 + 0.14:
        return "6/8", 6
    return "4/4", 4


def _find_downbeat_offset(onset_env: np.ndarray, beat_frames: np.ndarray, beats_per_bar: int) -> int:
    """Tìm độ lệch phách 1 (0..beats_per_bar-1) tối ưu năng lượng đầu ô nhịp."""
    if len(beat_frames) < beats_per_bar * 2:
        return 0

    beat_strength = librosa.util.sync(
        onset_env[np.newaxis, :],
        beat_frames,
        aggregate=np.max,
    )[0]

    best_offset = 0
    best_score = -1.0
    for offset in range(beats_per_bar):
        score = float(np.mean(beat_strength[offset::beats_per_bar]))
        if score > best_score:
            best_score = score
            best_offset = offset
    return best_offset


def _build_bars_from_ranges(
    ranges: list[tuple[int, int]],
    beat_times: list[float],
    beat_rms: list[float],
    bpm: float,
    duration: float,
) -> list[BarBeatInfo]:
    """Tạo danh sách BarBeatInfo kèm làm mượt năng lượng theo từng cụm 4 ô nhịp."""
    sec_per_beat = 60.0 / max(bpm, 30.0)
    raw_bars: list[tuple[int, float, float, list[int], float]] = []

    for bar_idx, (b_start_idx, b_end_idx) in enumerate(ranges):
        if b_start_idx >= len(beat_times) or b_end_idx <= b_start_idx:
            continue
        clamped_end = min(b_end_idx, len(beat_times))
        beat_indices = list(range(b_start_idx, clamped_end))
        start_time = float(beat_times[b_start_idx])
        if clamped_end < len(beat_times):
            end_time = float(beat_times[clamped_end])
        else:
            end_time = min(duration, start_time + len(beat_indices) * sec_per_beat)
            if end_time <= start_time:
                end_time = start_time + len(beat_indices) * sec_per_beat

        rms_slice = beat_rms[b_start_idx:clamped_end]
        bar_rms = float(np.mean(rms_slice)) if rms_slice else 0.0
        raw_bars.append((bar_idx, start_time, end_time, beat_indices, bar_rms))

    total_bars = len(raw_bars)
    if total_bars == 0:
        return []

    rms_values = np.array([b[4] for b in raw_bars], dtype=float)
    phrase_size = 4 if total_bars >= 8 else max(1, total_bars)
    phrase_rms = np.zeros(total_bars, dtype=float)
    for start_i in range(0, total_bars, phrase_size):
        end_i = min(total_bars, start_i + phrase_size)
        phrase_rms[start_i:end_i] = float(np.mean(rms_values[start_i:end_i]))

    p35 = float(np.percentile(phrase_rms, 35))
    p70 = float(np.percentile(phrase_rms, 70))
    median_rms = float(np.median(phrase_rms))

    bar_energies: list[EnergyLevel] = []
    for i in range(total_bars):
        val = float(phrase_rms[i])
        if val <= p35:
            bar_energies.append("low")
        elif val <= p70:
            bar_energies.append("medium")
        else:
            bar_energies.append("high")

    bars: list[BarBeatInfo] = []
    intro_limit = min(4, total_bars) if total_bars >= 12 else min(2, total_bars)
    outro_start = total_bars - min(4, total_bars) if total_bars >= 16 else total_bars - 2

    for bar_idx, start_t, end_t, beat_indices, bar_rms in raw_bars:
        energy = bar_energies[bar_idx]

        if bar_idx < intro_limit and float(phrase_rms[bar_idx]) <= median_rms * 1.05:
            section: SectionType = "intro"
        elif total_bars >= 8 and bar_idx >= outro_start and float(phrase_rms[bar_idx]) <= median_rms * 1.05:
            section = "outro"
        elif energy == "low":
            section = "verse"
        elif energy == "medium":
            section = "pre-chorus"
        else:
            section = "chorus"

        bars.append(
            BarBeatInfo(
                bar_index=bar_idx,
                start=round(start_t, 3),
                end=round(end_t, 3),
                beat_indices=beat_indices,
                rms_energy=bar_rms,
                energy_level=energy,
                section=section,
            )
        )
    return bars


def realign_bars_to_chords(
    beat_res: BeatTrackingResult,
    beat_chord_ids: list[int],
) -> BeatTrackingResult:
    """
    Tự căn lại mốc phách 1 cục bộ bằng Quy hoạch động (DP) dựa trên điểm đổi hợp âm & lực nhấn phách.
    Khi nghệ sĩ acoustic lơi nhịp hoặc tỉa thêm 2–3 phách nối câu, thuật toán tự chèn 1 ô nối ngắn
    (2 hoặc 3 phách) rồi khóa lại đúng phách 1 cho toàn bộ các ô phía sau, chống trôi nửa sau bài hát.
    """
    n_beats = min(len(beat_res.beat_times), len(beat_chord_ids))
    bpb = beat_res.beats_per_bar
    if n_beats < bpb * 4:
        return beat_res

    # Điểm "giống phách 1" tại mỗi phách: kết hợp mạnh đổi hợp âm (72%) + lực onset (28%)
    strengths = np.array(beat_res.beat_strengths[:n_beats], dtype=float)
    s_max = float(np.max(strengths)) if len(strengths) > 0 else 1.0
    norm_s = strengths / max(s_max, 1e-6)

    downbeat_score = np.zeros(n_beats + 1, dtype=float)
    for i in range(n_beats):
        is_change = 1.0 if (i == 0 or beat_chord_ids[i] != beat_chord_ids[i - 1]) else 0.0
        downbeat_score[i] = 0.72 * is_change + 0.28 * float(norm_s[i])

    # Cho phép ô nhịp chuẩn (bpb phách, không phạt) hoặc ô nối khi lơi nhịp/tỉa nốt (phạt nặng)
    fill_steps = (2, 3) if bpb == 4 else (3,)
    fill_penalty = 1.9

    dp = np.full(n_beats + 1, -1e9, dtype=float)
    prev = np.full(n_beats + 1, -1, dtype=int)

    # Cho phép bắt đầu phách 1 ở 0..bpb-1
    for start_i in range(min(bpb, n_beats)):
        dp[start_i] = downbeat_score[start_i]

    for i in range(n_beats):
        if dp[i] <= -1e8:
            continue
        # Bước ô nhịp chuẩn (bpb phách)
        j_norm = i + bpb
        if j_norm <= n_beats:
            cand = dp[i] + downbeat_score[j_norm]
            if cand > dp[j_norm]:
                dp[j_norm] = cand
                prev[j_norm] = i

        # Bước ô nối ngắn (chỉ kích hoạt khi nhiều ô sau đó đồng thuận đổi pha rõ rệt)
        for step in fill_steps:
            j_fill = i + step
            if j_fill <= n_beats:
                cand = dp[i] + downbeat_score[j_fill] - fill_penalty
                if cand > dp[j_fill]:
                    dp[j_fill] = cand
                    prev[j_fill] = i

    # Tìm điểm kết thúc tốt nhất trong bpb phách cuối bài
    best_end = max(range(max(0, n_beats - bpb + 1), n_beats + 1), key=lambda idx: dp[idx])
    if dp[best_end] <= -1e8:
        return beat_res

    boundaries: list[int] = []
    cur = best_end
    while cur >= 0:
        boundaries.append(cur)
        cur = int(prev[cur])
    boundaries.reverse()

    if len(boundaries) < 2:
        return beat_res

    ranges = [(boundaries[k], boundaries[k + 1]) for k in range(len(boundaries) - 1)]
    new_bars = _build_bars_from_ranges(
        ranges=ranges,
        beat_times=beat_res.beat_times,
        beat_rms=beat_res.beat_rms,
        bpm=beat_res.bpm,
        duration=beat_res.duration,
    )
    if not new_bars:
        return beat_res

    return BeatTrackingResult(
        bpm=beat_res.bpm,
        time_signature=beat_res.time_signature,
        beats_per_bar=beat_res.beats_per_bar,
        beat_times=beat_res.beat_times,
        beat_frames=beat_res.beat_frames,
        bars=new_bars,
        onset_density=beat_res.onset_density,
        syncopation_score=beat_res.syncopation_score,
        beat_strengths=beat_res.beat_strengths,
        beat_rms=beat_res.beat_rms,
        duration=beat_res.duration,
    )


def halve_double_time_if_needed(
    beat_res: BeatTrackingResult,
    beat_chord_ids: list[int],
) -> tuple[BeatTrackingResult, list[int]]:
    """
    Khắc phục lỗi bắt nhịp gấp đôi (double-time BPM) hay gặp ở bài guitar rải acoustic:
    vd ballad 62–76 BPM bị librosa bắt nhầm thành 124–152 BPM khiến ô nhịp & thanh nhịp chạy nhanh x2.
    """
    n_beats = min(len(beat_res.beat_times), len(beat_chord_ids))
    if beat_res.time_signature != "4/4" or beat_res.bpm < 118.0 or n_beats < 16:
        return beat_res, beat_chord_ids

    # Đếm độ dài giữ trung bình của mỗi hợp âm (theo số phách)
    chord_segments = 1
    for i in range(1, n_beats):
        if beat_chord_ids[i] != beat_chord_ids[i - 1]:
            chord_segments += 1
    avg_chord_beats = float(n_beats) / float(max(1, chord_segments))

    # Chia đôi khi BPM quá nhanh cho guitar acoustic (>= 138) hoặc >= 118 nhưng hợp âm giữ dài (>= 5.8 phách/hợp âm)
    should_halve = beat_res.bpm >= 138.0 or avg_chord_beats >= 5.8
    if not should_halve:
        return beat_res, beat_chord_ids

    # Chọn pha chẵn (0,2,4...) hay lẻ (1,3,5...) trùng nhiều điểm đổi hợp âm & lực nhấn hơn
    score_even = 0.0
    score_odd = 0.0
    for i in range(n_beats):
        change = 1.0 if (i == 0 or beat_chord_ids[i] != beat_chord_ids[i - 1]) else 0.0
        strength = beat_res.beat_strengths[i] if i < len(beat_res.beat_strengths) else 0.0
        val = 0.7 * change + 0.3 * strength
        if i % 2 == 0:
            score_even += val
        else:
            score_odd += val

    start_parity = 0 if score_even >= score_odd else 1
    new_beat_times = beat_res.beat_times[start_parity::2]
    new_beat_frames = beat_res.beat_frames[start_parity::2]
    new_strengths = beat_res.beat_strengths[start_parity::2]

    new_rms: list[float] = []
    new_chords: list[int] = []
    for idx in range(start_parity, n_beats, 2):
        pair_rms = beat_res.beat_rms[idx : min(n_beats, idx + 2)]
        new_rms.append(float(np.mean(pair_rms)) if pair_rms else 0.0)
        new_chords.append(beat_chord_ids[idx])

    new_bpm = round(beat_res.bpm / 2.0, 1)
    bpb = beat_res.beats_per_bar
    num_full_bars = len(new_beat_times) // bpb
    ranges = [(i * bpb, (i + 1) * bpb) for i in range(num_full_bars)]
    new_bars = _build_bars_from_ranges(
        ranges=ranges,
        beat_times=new_beat_times,
        beat_rms=new_rms,
        bpm=new_bpm,
        duration=beat_res.duration,
    )

    updated = BeatTrackingResult(
        bpm=new_bpm,
        time_signature=beat_res.time_signature,
        beats_per_bar=bpb,
        beat_times=new_beat_times,
        beat_frames=new_beat_frames,
        bars=new_bars,
        onset_density=round(beat_res.onset_density * 2.0, 3),
        syncopation_score=beat_res.syncopation_score,
        beat_strengths=new_strengths,
        beat_rms=new_rms,
        duration=beat_res.duration,
    )
    return updated, new_chords


def track_beats_and_bars(y: np.ndarray, sr: int, hop_length: int = 512) -> BeatTrackingResult:
    """Bắt BPM, mốc thời gian từng phách, chia ô nhịp và phân loại năng lượng từng ô."""
    duration = float(len(y)) / float(sr) if len(y) > 0 else 0.0
    onset_env = librosa.onset.onset_strength(y=y, sr=sr, hop_length=hop_length)

    # Dùng start_bpm=92 (dải guitar acoustic tự nhiên) và tightness=65 để bám mượt đoạn lơi nhịp
    tempo_raw, beat_frames = librosa.beat.beat_track(
        onset_envelope=onset_env,
        sr=sr,
        hop_length=hop_length,
        start_bpm=92.0,
        tightness=65,
        trim=False,
    )
    bpm = float(np.atleast_1d(tempo_raw)[0]) if tempo_raw is not None else 90.0
    if bpm <= 0 or np.isnan(bpm):
        bpm = 90.0

    # Chuẩn hóa BPM về dải đệm guitar tự nhiên (55..155 BPM)
    while bpm > 165.0:
        bpm /= 2.0
    while bpm < 52.0:
        bpm *= 2.0

    # Fallback tạo lưới phách đều nếu bài quá êm không bắt được beat
    if len(beat_frames) < 4 and duration > 1.0:
        sec_per_beat = 60.0 / bpm
        beat_times_arr = np.arange(0.0, duration, sec_per_beat)
        beat_frames = librosa.time_to_frames(beat_times_arr, sr=sr, hop_length=hop_length)
    else:
        beat_times_arr = librosa.frames_to_time(beat_frames, sr=sr, hop_length=hop_length)

    time_sig, beats_per_bar = _estimate_meter(onset_env, beat_frames)
    offset = _find_downbeat_offset(onset_env, beat_frames, beats_per_bar)

    # Căn lại mảng phách bắt đầu từ phách 1 đầu tiên
    aligned_frames = beat_frames[offset:]
    aligned_times = beat_times_arr[offset:]
    if len(aligned_frames) < beats_per_bar:
        aligned_frames = beat_frames
        aligned_times = beat_times_arr

    # Tính RMS & lực onset cho từng phách để phục vụ gom ô nhịp & tái căn phách 1 cục bộ
    rms = librosa.feature.rms(y=y, hop_length=hop_length)[0]
    sec_per_beat = 60.0 / bpm
    beat_times_list = [round(float(t), 3) for t in aligned_times]
    beat_rms: list[float] = []
    beat_strengths: list[float] = []
    for idx in range(len(aligned_frames)):
        f_start = int(aligned_frames[idx])
        f_end = (
            int(aligned_frames[idx + 1])
            if idx + 1 < len(aligned_frames)
            else min(len(rms), f_start + max(1, int(sec_per_beat * sr / hop_length)))
        )
        b_rms = float(np.mean(rms[f_start : max(f_start + 1, f_end)])) if len(rms) > 0 else 0.0
        b_str = float(onset_env[f_start]) if 0 <= f_start < len(onset_env) else 0.0
        beat_rms.append(b_rms)
        beat_strengths.append(b_str)

    num_full_bars = len(aligned_frames) // beats_per_bar
    initial_ranges = [(i * beats_per_bar, (i + 1) * beats_per_bar) for i in range(num_full_bars)]
    bars = _build_bars_from_ranges(
        ranges=initial_ranges,
        beat_times=beat_times_list,
        beat_rms=beat_rms,
        bpm=bpm,
        duration=duration,
    )

    # Tính mật độ onset & độ đảo phách (syncopation) phục vụ phân loại điệu đàn
    onset_frames = librosa.onset.onset_detect(
        onset_envelope=onset_env,
        sr=sr,
        hop_length=hop_length,
    )
    onset_density = (
        float(len(onset_frames)) / float(max(1, len(aligned_frames)))
    )

    # So sánh năng lượng ở giữa 2 phách (off-beat) với đúng đầu phách (on-beat)
    on_beat_vals: list[float] = []
    off_beat_vals: list[float] = []
    for i in range(len(aligned_frames) - 1):
        f1 = int(aligned_frames[i])
        f2 = int(aligned_frames[i + 1])
        mid = (f1 + f2) // 2
        if 0 <= f1 < len(onset_env):
            on_beat_vals.append(float(onset_env[f1]))
        if 0 <= mid < len(onset_env):
            off_beat_vals.append(float(onset_env[mid]))
    mean_on = float(np.mean(on_beat_vals)) if on_beat_vals else 1.0
    mean_off = float(np.mean(off_beat_vals)) if off_beat_vals else 0.0
    syncopation_score = float(np.clip(mean_off / max(mean_on, 1e-5), 0.0, 2.0))

    return BeatTrackingResult(
        bpm=round(bpm, 1),
        time_signature=time_sig,
        beats_per_bar=beats_per_bar,
        beat_times=beat_times_list,
        beat_frames=aligned_frames,
        bars=bars,
        onset_density=round(onset_density, 3),
        syncopation_score=round(syncopation_score, 3),
        beat_strengths=beat_strengths,
        beat_rms=beat_rms,
        duration=duration,
    )
