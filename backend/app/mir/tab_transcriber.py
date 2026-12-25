from __future__ import annotations

import math
import subprocess
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory

import librosa
import numpy as np
import scipy.signal
import soundfile as sf

from app.core.config import settings
from app.mir.klangio_strumming import KlangioStrumEvent, predict_klangio_strums
from app.songs.schemas import (
    BarSchema,
    RightHandEventSchema,
    RightHandTechnique,
    TabNoteSchema,
    TabSource,
    TabTechnique,
)

# --- Hằng số Spotify Basic Pitch (ICASSP 2022 ONNX) ---
BP_SAMPLE_RATE = 22050
BP_FFT_HOP = 256
BP_AUDIO_WINDOW_LENGTH = 2
BP_ANNOTATIONS_FPS = BP_SAMPLE_RATE // BP_FFT_HOP  # 86
BP_ANNOT_N_FRAMES = BP_ANNOTATIONS_FPS * BP_AUDIO_WINDOW_LENGTH  # 172
BP_AUDIO_N_SAMPLES = BP_SAMPLE_RATE * BP_AUDIO_WINDOW_LENGTH - BP_FFT_HOP  # 43844
BP_MIDI_OFFSET = 21  # A0
BP_MAX_FREQ_IDX = 87  # C8
BP_OVERLAP_FRAMES = 30
BP_BATCH_SIZE = 16

# --- Dây đàn Guitar chuẩn (Standard Tuning E2-A2-D3-G3-B3-E4) ---
# Quy ước tab 6 dây: dây 1 = e cao nhất (64), dây 6 = E trầm nhất (40)
STANDARD_TUNING_MIDI: dict[int, int] = {
    1: 64,  # e4
    2: 59,  # B3
    3: 55,  # G3
    4: 50,  # D3
    5: 45,  # A2
    6: 40,  # E2
}
MIN_GUITAR_MIDI = 40  # E2
MAX_GUITAR_MIDI = 84  # C6 (ngăn 20 dây 1)
MAX_TAB_FRET = 20

# Thế bấm hợp âm mở phổ biến giúp Viterbi ưu tiên tay bấm tự nhiên đúng thế guitar
COMMON_CHORD_SHAPES: dict[str, frozenset[tuple[int, int]]] = {
    "C": frozenset({(5, 3), (4, 2), (3, 0), (2, 1), (1, 0)}),
    "Cmaj7": frozenset({(5, 3), (4, 2), (3, 0), (2, 0), (1, 0)}),
    "Cadd9": frozenset({(5, 3), (4, 2), (3, 0), (2, 3), (1, 3), (1, 0)}),
    "G": frozenset({(6, 3), (5, 2), (4, 0), (3, 0), (2, 0), (2, 3), (1, 3)}),
    "G7": frozenset({(6, 3), (5, 2), (4, 0), (3, 0), (2, 0), (1, 1)}),
    "Am": frozenset({(5, 0), (4, 2), (3, 2), (2, 1), (1, 0)}),
    "Am7": frozenset({(5, 0), (4, 2), (3, 0), (2, 1), (1, 0)}),
    "A": frozenset({(5, 0), (4, 2), (3, 2), (2, 2), (1, 0)}),
    "A7": frozenset({(5, 0), (4, 2), (3, 0), (2, 2), (1, 0)}),
    "Em": frozenset({(6, 0), (5, 2), (4, 2), (3, 0), (2, 0), (1, 0)}),
    "Em7": frozenset({(6, 0), (5, 2), (4, 2), (3, 0), (2, 3), (1, 0)}),
    "E": frozenset({(6, 0), (5, 2), (4, 2), (3, 1), (2, 0), (1, 0)}),
    "E7": frozenset({(6, 0), (5, 2), (4, 0), (3, 1), (2, 0), (1, 0)}),
    "D": frozenset({(4, 0), (3, 2), (2, 3), (1, 2)}),
    "D7": frozenset({(4, 0), (3, 2), (2, 1), (1, 2)}),
    "Dm": frozenset({(4, 0), (3, 2), (2, 3), (1, 1)}),
    "Dm7": frozenset({(4, 0), (3, 2), (2, 1), (1, 1)}),
    "F": frozenset({(6, 1), (5, 3), (4, 3), (3, 2), (2, 1), (1, 1)}),
    "Fmaj7": frozenset({(4, 3), (3, 2), (2, 1), (1, 0)}),
    "Bm": frozenset({(5, 2), (4, 4), (3, 4), (2, 3), (1, 2)}),
    "Bm7": frozenset({(5, 2), (4, 0), (3, 2), (2, 0), (2, 3), (1, 2)}),
    "B7": frozenset({(5, 2), (4, 1), (3, 2), (2, 0), (1, 2)}),
}

_NOTE_TO_SEMITONE: dict[str, int] = {
    "C": 0,
    "C#": 1,
    "Db": 1,
    "D": 2,
    "D#": 3,
    "Eb": 3,
    "E": 4,
    "F": 5,
    "F#": 6,
    "Gb": 6,
    "G": 7,
    "G#": 8,
    "Ab": 8,
    "A": 9,
    "A#": 10,
    "Bb": 10,
    "B": 11,
}
_SEMITONE_TO_SHARP = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]

_CACHED_ONNX_SESSION = None


@dataclass(frozen=True)
class RawNoteEvent:
    start: float
    end: float
    midi: int
    velocity: float
    onset_strength: float = 0.0


def _transpose_chord_name(chord: str, semitones: int) -> str:
    if not chord or semitones % 12 == 0:
        return chord
    if len(chord) >= 2 and chord[1] in ("#", "b"):
        root, suffix = chord[:2], chord[2:]
    else:
        root, suffix = chord[:1], chord[1:]
    idx = _NOTE_TO_SEMITONE.get(root)
    if idx is None:
        return chord
    new_root = _SEMITONE_TO_SHARP[(idx + semitones) % 12]
    return f"{new_root}{suffix}"


def _get_basic_pitch_onnx_path() -> Path:
    import importlib.util

    spec = importlib.util.find_spec("basic_pitch")
    if not spec or not spec.submodule_search_locations:
        raise FileNotFoundError("Chưa cài gói basic-pitch (cần file nmp.onnx).")
    pkg_dir = Path(next(iter(spec.submodule_search_locations)))
    onnx_path = pkg_dir / "saved_models" / "icassp_2022" / "nmp.onnx"
    if not onnx_path.is_file():
        raise FileNotFoundError(f"Không tìm thấy model Basic Pitch ONNX tại {onnx_path}")
    return onnx_path


def _get_onnx_session():
    global _CACHED_ONNX_SESSION
    if _CACHED_ONNX_SESSION is None:
        import onnxruntime as ort

        onnx_path = _get_basic_pitch_onnx_path()
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 0  # dùng tối ưu CPU mặc định
        _CACHED_ONNX_SESSION = ort.InferenceSession(
            str(onnx_path),
            sess_options=opts,
            providers=["CPUExecutionProvider"],
        )
    return _CACHED_ONNX_SESSION


def _load_mono_audio(audio_path: Path, target_sr: int = BP_SAMPLE_RATE) -> np.ndarray:
    """Giải mã mọi định dạng audio (mp3/wav/m4a) sang mono float32 bằng imageio-ffmpeg + soundfile."""
    if audio_path.suffix.lower() == ".wav":
        y, sr = sf.read(str(audio_path), dtype="float32", always_2d=False)
        if y.ndim > 1:
            y = np.mean(y, axis=1, dtype=np.float32)
        if sr != target_sr:
            y = librosa.resample(y, orig_sr=sr, target_sr=target_sr).astype(np.float32)
        return y

    ffmpeg = settings.get_ffmpeg_path()
    if not ffmpeg:
        raise RuntimeError("Không tìm thấy FFmpeg để giải mã âm thanh cho Basic Pitch.")

    with TemporaryDirectory(dir=audio_path.parent) as work:
        tmp_wav = Path(work) / "bp_mono.wav"
        subprocess.run(
            [
                ffmpeg,
                "-nostdin",
                "-y",
                "-i",
                str(audio_path),
                "-vn",
                "-ac",
                "1",
                "-ar",
                str(target_sr),
                "-f",
                "wav",
                str(tmp_wav),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        y, _ = sf.read(str(tmp_wav), dtype="float32", always_2d=False)
        if y.ndim > 1:
            y = np.mean(y, axis=1, dtype=np.float32)
        return y


def _unwrap_bp_output(
    output: np.ndarray,
    audio_original_length: int,
    n_overlapping_frames: int,
) -> np.ndarray:
    n_olap = n_overlapping_frames // 2
    if n_olap > 0:
        output = output[:, n_olap:-n_olap, :]
    n_output_frames = int(np.floor(audio_original_length * (BP_ANNOTATIONS_FPS / BP_SAMPLE_RATE)))
    unwrapped = output.reshape(output.shape[0] * output.shape[1], output.shape[2])
    return unwrapped[:n_output_frames, :]


def _model_frames_to_time(n_frames: int) -> np.ndarray:
    original_times = librosa.frames_to_time(
        np.arange(n_frames),
        sr=BP_SAMPLE_RATE,
        hop_length=BP_FFT_HOP,
    )
    window_numbers = np.floor(np.arange(n_frames) / BP_ANNOT_N_FRAMES)
    window_offset = (BP_FFT_HOP / BP_SAMPLE_RATE) * (
        BP_ANNOT_N_FRAMES - (BP_AUDIO_N_SAMPLES / BP_FFT_HOP)
    ) + 0.0018
    return original_times - (window_offset * window_numbers)


def _get_inferred_onsets(onsets: np.ndarray, frames: np.ndarray, n_diff: int = 2) -> np.ndarray:
    diffs = []
    for n in range(1, n_diff + 1):
        padded = np.concatenate([np.zeros((n, frames.shape[1]), dtype=frames.dtype), frames])
        diffs.append(padded[n:, :] - padded[:-n, :])
    frame_diff = np.min(diffs, axis=0)
    frame_diff[frame_diff < 0] = 0.0
    frame_diff[:n_diff, :] = 0.0

    max_diff = float(np.max(frame_diff))
    max_onset = float(np.max(onsets))
    if max_diff > 1e-8 and max_onset > 1e-8:
        frame_diff = max_onset * frame_diff / max_diff
        return np.maximum(onsets, frame_diff)
    return onsets


def _decode_polyphonic_notes(
    frames: np.ndarray,
    onsets: np.ndarray,
    *,
    onset_thresh: float = 0.50,
    frame_thresh: float = 0.33,
    min_note_len: int = 5,
    min_midi: int = MIN_GUITAR_MIDI,
    max_midi: int = MAX_GUITAR_MIDI,
    energy_tol: int = 10,
) -> list[RawNoteEvent]:
    """Giải mã ma trận (note, onset) của Basic Pitch thành danh sách nốt polyphonic."""
    if frames.size == 0 or onsets.size == 0:
        return []

    n_frames = frames.shape[0]
    frames = frames.copy()
    onsets = onsets.copy()

    # Giới hạn dải tần guitar [E2..C6]
    min_idx = max(0, min_midi - BP_MIDI_OFFSET)
    max_idx = min(frames.shape[1], max_midi - BP_MIDI_OFFSET + 1)
    if min_idx > 0:
        onsets[:, :min_idx] = 0.0
        frames[:, :min_idx] = 0.0
    if max_idx < frames.shape[1]:
        onsets[:, max_idx:] = 0.0
        frames[:, max_idx:] = 0.0

    # Giữ nguyên ma trận onset gốc từ mạng nơ-ron Basic Pitch (chưa cộng frame diff)
    # để phân biệt cú gảy mới thực thụ với đuôi nốt đang ngân (melodia_trick)
    raw_neural_onsets = onsets.copy()
    onsets = _get_inferred_onsets(onsets, frames)

    peak_thresh_mat = np.zeros_like(onsets)
    peaks = scipy.signal.argrelmax(onsets, axis=0)
    peak_thresh_mat[peaks] = onsets[peaks]

    onset_idx = np.where(peak_thresh_mat >= onset_thresh)
    onset_time_idx = onset_idx[0][::-1]
    onset_freq_idx = onset_idx[1][::-1]

    remaining_energy = frames.copy()
    raw_frame_notes: list[tuple[int, int, int, float, float]] = []

    for note_start_idx, freq_idx in zip(onset_time_idx, onset_freq_idx):
        if note_start_idx >= n_frames - 1:
            continue
        i = int(note_start_idx) + 1
        k = 0
        while i < n_frames - 1 and k < energy_tol:
            if remaining_energy[i, freq_idx] < frame_thresh:
                k += 1
            else:
                k = 0
            i += 1
        i -= k
        if i - note_start_idx < min_note_len:
            continue

        remaining_energy[note_start_idx:i, freq_idx] = 0.0
        if freq_idx < BP_MAX_FREQ_IDX:
            remaining_energy[note_start_idx:i, freq_idx + 1] = 0.0
        if freq_idx > 0:
            remaining_energy[note_start_idx:i, freq_idx - 1] = 0.0

        amp = float(np.mean(frames[note_start_idx:i, freq_idx]))
        s_w0 = max(0, int(note_start_idx) - 1)
        s_w1 = min(n_frames, int(note_start_idx) + 2)
        bp_onset = float(np.max(raw_neural_onsets[s_w0:s_w1, freq_idx]))
        raw_frame_notes.append((int(note_start_idx), int(i), int(freq_idx + BP_MIDI_OFFSET), amp, bp_onset))

    # Melodia trick: bắt thêm các nốt legato / hammer-on / slide không có onset sắc
    energy_shape = remaining_energy.shape
    while float(np.max(remaining_energy)) > max(frame_thresh, 0.38):
        i_mid, freq_idx = np.unravel_index(int(np.argmax(remaining_energy)), energy_shape)
        remaining_energy[i_mid, freq_idx] = 0.0

        i = int(i_mid) + 1
        k = 0
        while i < n_frames - 1 and k < energy_tol:
            if remaining_energy[i, freq_idx] < frame_thresh:
                k += 1
            else:
                k = 0
            remaining_energy[i, freq_idx] = 0.0
            if freq_idx < BP_MAX_FREQ_IDX:
                remaining_energy[i, freq_idx + 1] = 0.0
            if freq_idx > 0:
                remaining_energy[i, freq_idx - 1] = 0.0
            i += 1
        i_end = i - 1 - k

        i = int(i_mid) - 1
        k = 0
        while i > 0 and k < energy_tol:
            if remaining_energy[i, freq_idx] < frame_thresh:
                k += 1
            else:
                k = 0
            remaining_energy[i, freq_idx] = 0.0
            if freq_idx < BP_MAX_FREQ_IDX:
                remaining_energy[i, freq_idx + 1] = 0.0
            if freq_idx > 0:
                remaining_energy[i, freq_idx - 1] = 0.0
            i -= 1
        i_start = i + 1 + k

        if i_end - i_start < min_note_len or i_start < 0 or i_end >= n_frames:
            continue

        amp = float(np.mean(frames[i_start:i_end, freq_idx]))
        s_w0 = max(0, int(i_start) - 1)
        s_w1 = min(n_frames, int(i_start) + 2)
        bp_onset = float(np.max(raw_neural_onsets[s_w0:s_w1, freq_idx]))
        raw_frame_notes.append((int(i_start), int(i_end), int(freq_idx + BP_MIDI_OFFSET), amp, bp_onset))

    times_s = _model_frames_to_time(n_frames)
    events: list[RawNoteEvent] = []
    for s_idx, e_idx, midi, amp, bp_onset in raw_frame_notes:
        if not (min_midi <= midi <= max_midi):
            continue
        t_start = max(0.0, float(times_s[s_idx]))
        t_end = max(t_start + 0.04, float(times_s[min(e_idx, n_frames - 1)]))
        vel = float(np.clip(amp, 0.05, 1.0))
        onset_val = float(np.clip(bp_onset, 0.0, 1.0))
        events.append(
            RawNoteEvent(
                start=round(t_start, 3),
                end=round(t_end, 3),
                midi=midi,
                velocity=round(vel, 3),
                onset_strength=round(onset_val, 3),
            )
        )

    events.sort(key=lambda n: (n.start, n.midi))
    return events


def extract_polyphonic_notes_from_waveform(
    y: np.ndarray,
    *,
    onset_thresh: float = 0.50,
    frame_thresh: float = 0.33,
    min_note_len: int = 5,
) -> list[RawNoteEvent]:
    """Chạy Spotify Basic Pitch ONNX theo batch trên tín hiệu mono 22050 Hz."""
    if y.size < BP_FFT_HOP * 4:
        return []

    audio = np.asarray(y, dtype=np.float32)
    peak = float(np.max(np.abs(audio)))
    if peak < 1e-4:
        return []
    # Chuẩn hóa nhẹ biên độ cho stem guitar nhỏ tiếng
    if peak < 0.35 or peak > 1.0:
        audio = audio * (0.85 / peak)

    original_length = int(audio.shape[0])
    overlap_len = BP_OVERLAP_FRAMES * BP_FFT_HOP
    hop_size = BP_AUDIO_N_SAMPLES - overlap_len
    padded = np.concatenate([np.zeros(overlap_len // 2, dtype=np.float32), audio])

    windows: list[np.ndarray] = []
    for idx in range(0, padded.shape[0], hop_size):
        chunk = padded[idx : idx + BP_AUDIO_N_SAMPLES]
        if chunk.shape[0] < BP_AUDIO_N_SAMPLES:
            chunk = np.pad(chunk, (0, BP_AUDIO_N_SAMPLES - chunk.shape[0]))
        windows.append(chunk[:, np.newaxis])

    if not windows:
        return []

    sess = _get_onnx_session()
    note_batches: list[np.ndarray] = []
    onset_batches: list[np.ndarray] = []

    for start_i in range(0, len(windows), BP_BATCH_SIZE):
        batch = np.stack(windows[start_i : start_i + BP_BATCH_SIZE], axis=0).astype(np.float32)
        out_note, out_onset = sess.run(
            ["StatefulPartitionedCall:1", "StatefulPartitionedCall:2"],
            {"serving_default_input_2:0": batch},
        )
        note_batches.append(out_note)
        onset_batches.append(out_onset)

    notes_mat = _unwrap_bp_output(np.concatenate(note_batches, axis=0), original_length, BP_OVERLAP_FRAMES)
    onsets_mat = _unwrap_bp_output(np.concatenate(onset_batches, axis=0), original_length, BP_OVERLAP_FRAMES)

    return _decode_polyphonic_notes(
        notes_mat,
        onsets_mat,
        onset_thresh=onset_thresh,
        frame_thresh=frame_thresh,
        min_note_len=min_note_len,
    )


def _find_bar_for_time(t: float, bars: list[BarSchema]) -> BarSchema | None:
    if not bars:
        return None
    for bar in bars:
        if bar.start - 0.02 <= t < bar.end:
            return bar
    if t < bars[0].start:
        return bars[0]
    return bars[-1]


def _active_chord_for_time(t: float, bar: BarSchema | None) -> str | None:
    if bar is None or not bar.chords:
        return None
    if len(bar.chords) == 1:
        return bar.chords[0].chord
    bar_dur = max(0.01, bar.end - bar.start)
    rel = np.clip((t - bar.start) / bar_dur, 0.0, 0.999)
    max_beat = max(c.beat for c in bar.chords)
    beats_est = max(4, max_beat)
    current_beat = 1.0 + rel * beats_est
    chosen = bar.chords[0].chord
    for ev in sorted(bar.chords, key=lambda c: c.beat):
        if ev.beat <= current_beat + 0.15:
            chosen = ev.chord
    return chosen


def _cluster_notes(
    notes: list[RawNoteEvent],
    window_sec: float = 0.045,
    max_notes_per_cluster: int = 6,
) -> list[list[RawNoteEvent]]:
    """Gom các nốt vang gần như đồng thời (<= 45ms) thành 1 sự kiện hợp âm / chùm gảy."""
    if not notes:
        return []
    ordered = sorted(notes, key=lambda n: (n.start, n.midi))
    clusters: list[list[RawNoteEvent]] = [[ordered[0]]]
    for note in ordered[1:]:
        if note.start - clusters[-1][0].start <= window_sec:
            clusters[-1].append(note)
        else:
            clusters.append([note])

    cap = max(1, min(6, max_notes_per_cluster))
    cleaned: list[list[RawNoteEvent]] = []
    for cluster in clusters:
        # 1. Khử trùng cao độ MIDI trong cùng 1 thời điểm (giữ nốt mạnh hơn)
        by_midi: dict[int, RawNoteEvent] = {}
        for ev in cluster:
            prev = by_midi.get(ev.midi)
            if prev is None or ev.velocity > prev.velocity:
                by_midi[ev.midi] = ev

        uniq = list(by_midi.values())
        # 2. Lọc bóng họa âm bậc cao (+12/+19) và bóng hạ quãng tám (-12) yếu bám theo nốt thật mạnh
        if len(uniq) >= 2:
            filtered: list[RawNoteEvent] = []
            for ev in uniq:
                fund_oct = by_midi.get(ev.midi - 12)
                fund_12th = by_midi.get(ev.midi - 19)
                upper_oct = by_midi.get(ev.midi + 12)
                is_ghost = False
                if len(uniq) > 3 and fund_oct and fund_oct.velocity >= 0.45 and ev.velocity < 0.52 * fund_oct.velocity:
                    is_ghost = True
                if len(uniq) > 3 and fund_12th and fund_12th.velocity >= 0.45 and ev.velocity < 0.48 * fund_12th.velocity:
                    is_ghost = True
                # Bóng hạ quãng tám (sub-octave / bass bleed yếu): thấp hơn 1 quãng 8 so với nốt chính mạnh
                if upper_oct and upper_oct.velocity >= 0.48 and ev.velocity <= 0.38 and ev.velocity < 0.62 * upper_oct.velocity:
                    is_ghost = True
                if not is_ghost:
                    filtered.append(ev)
            uniq = filtered or uniq

        # 3. Giới hạn số nốt đồng thời (tối đa 6 dây với Guitar thật, hoặc 3 nốt bass + giai điệu với bài chuyển soạn Piano)
        if len(uniq) > cap:
            uniq_by_pitch = sorted(uniq, key=lambda n: n.midi)
            if cap == 1:
                uniq = [max(uniq_by_pitch, key=lambda n: n.velocity)]
            elif cap == 2:
                uniq = [uniq_by_pitch[0], uniq_by_pitch[-1]]
            else:
                keep = [uniq_by_pitch[0], uniq_by_pitch[-1]]
                middle = sorted(uniq_by_pitch[1:-1], key=lambda n: n.velocity, reverse=True)[: cap - 2]
                uniq = sorted(keep + middle, key=lambda n: n.midi)
        else:
            uniq.sort(key=lambda n: n.midi)

        cleaned.append(uniq)
    return cleaned


def _detect_cluster_technique(cluster: list[RawNoteEvent]) -> TabTechnique:
    """Suy luận kỹ thuật tay phải từ độ trải thời gian & chiều cao độ của chùm nốt."""
    n = len(cluster)
    if n <= 1:
        return "pluck"

    starts = [c.start for c in cluster]
    dt = max(starts) - min(starts)

    if n in (2, 3):
        if n == 3 and dt >= 0.015:
            by_time = sorted(cluster, key=lambda c: c.start)
            pitches = [c.midi for c in by_time]
            if pitches[0] < pitches[1] < pitches[2]:
                return "strum-down"
            if pitches[0] > pitches[1] > pitches[2]:
                return "strum-up"
        return "pinch"

    # n >= 4: quạt hợp âm — kiểm tra hệ số tương quan giữa thời gian và cao độ
    if dt >= 0.012:
        t_arr = np.array([c.start for c in cluster], dtype=np.float64)
        p_arr = np.array([c.midi for c in cluster], dtype=np.float64)
        t_centered = t_arr - np.mean(t_arr)
        p_centered = p_arr - np.mean(p_arr)
        denom = float(np.dot(t_centered, t_centered))
        if denom > 1e-9:
            slope = float(np.dot(t_centered, p_centered)) / denom
            if slope < -15.0:
                return "strum-up"
    return "strum-down"


def _candidate_positions_for_midi(midi: int, capo: int = 0) -> list[tuple[int, int]]:
    positions: list[tuple[int, int]] = []
    for string_num in range(1, 7):
        fret = midi - (STANDARD_TUNING_MIDI[string_num] + capo)
        if 0 <= fret <= MAX_TAB_FRET:
            positions.append((string_num, fret))
    return positions


def _emission_cost(
    assignment: tuple[tuple[int, int], ...],
    chord_shape: frozenset[tuple[int, int]] | None,
) -> float:
    cost = 0.0
    fretted: list[int] = []
    for s, f in assignment:
        if f == 0:
            cost -= 0.65  # Ưu tiên dây buông tự nhiên của guitar acoustic
        else:
            cost += 0.22 * f
            if f > 12:
                cost += 0.45 * (f - 12)
            fretted.append(f)
        if chord_shape and (s, f) in chord_shape:
            cost -= 0.80  # Kéo nốt về đúng thế hợp âm đang vang của ô nhịp

    if len(fretted) >= 2:
        span = max(fretted) - min(fretted)
        if span <= 3:
            cost += 0.15 * span
        elif span == 4:
            cost += 1.6
        else:
            cost += 4.5 * (span - 3)

    return cost


def _enumerate_cluster_assignments(
    cluster: list[RawNoteEvent],
    capo: int,
    chord_shape: frozenset[tuple[int, int]] | None,
    max_states: int = 24,
) -> tuple[list[RawNoteEvent], list[tuple[tuple[int, int], ...]]]:
    """
    Sinh các phương án xếp ngón hợp lệ cho 1 chùm nốt sao cho không có 2 nốt đồng thời
    nào nằm trên cùng 1 dây đàn.
    """
    playable: list[tuple[RawNoteEvent, list[tuple[int, int]]]] = []
    for ev in cluster:
        cands = _candidate_positions_for_midi(ev.midi, capo=capo)
        if cands:
            playable.append((ev, cands))

    if not playable:
        return [], []

    def _search(max_span: int) -> list[tuple[tuple[int, int], ...]]:
        results: list[tuple[tuple[int, int], ...]] = []
        used_strings: set[int] = set()
        current: list[tuple[int, int]] = []

        def dfs(idx: int, min_f: int, max_f: int) -> None:
            if idx == len(playable):
                results.append(tuple(current))
                return
            _, cands = playable[idx]
            for s, f in cands:
                if s in used_strings:
                    continue
                if f > 0:
                    new_min = min(min_f, f) if min_f > 0 else f
                    new_max = max(max_f, f)
                    if new_max - new_min > max_span:
                        continue
                else:
                    new_min, new_max = min_f, max_f

                used_strings.add(s)
                current.append((s, f))
                dfs(idx + 1, new_min, new_max)
                current.pop()
                used_strings.remove(s)

        dfs(0, 0, 0)
        return results

    assignments = _search(max_span=5)
    if not assignments:
        assignments = _search(max_span=10)

    # Nếu vẫn không xếp được (vd 2 nốt cùng cực trầm chỉ đánh được trên dây 6),
    # bỏ bớt nốt yếu nhất và xếp lại để không bao giờ rớt lỗi
    while not assignments and len(playable) > 1:
        weakest_idx = min(range(len(playable)), key=lambda i: playable[i][0].velocity)
        playable.pop(weakest_idx)
        assignments = _search(max_span=6) or _search(max_span=12)

    if not assignments:
        return [], []

    assignments.sort(key=lambda a: _emission_cost(a, chord_shape))
    kept_events = [ev for ev, _ in playable]
    return kept_events, assignments[:max_states]


def _hand_anchor(assignment: tuple[tuple[int, int], ...]) -> float:
    fretted = [f for _, f in assignment if f > 0]
    if not fretted:
        return 1.5  # Tay ở vị trí mở đầu cần đàn (ngăn 1-3)
    return float(sum(fretted) / len(fretted))


def _transition_cost(
    prev_assign: tuple[tuple[int, int], ...],
    curr_assign: tuple[tuple[int, int], ...],
    dt: float,
) -> float:
    p1 = _hand_anchor(prev_assign)
    p2 = _hand_anchor(curr_assign)
    jump = abs(p2 - p1)
    # Nếu có quãng nghỉ dài (> 1.2s, vd chuyển sang đoạn Solo), giảm phạt nhảy vị trí tay
    phrase_factor = 0.35 if dt > 1.2 else 1.0
    cost = phrase_factor * (0.85 * jump + 0.35 * max(0.0, jump - 4.0))

    # Thưởng nhẹ nếu giữ nguyên ít nhất 1 vị trí bấm giữa 2 nốt rải liên tiếp
    if dt <= 0.65 and set(prev_assign).intersection(curr_assign):
        cost -= 0.25
    return cost


def optimize_guitar_fingering(
    raw_notes: list[RawNoteEvent],
    bars: list[BarSchema],
    *,
    capo: int = 0,
    prefer_capo: int = 0,
    max_notes_per_cluster: int = 6,
) -> list[TabNoteSchema]:
    """
    Thuật toán Viterbi Dynamic Programming chọn cặp (dây 1..6, ngăn 0..20) tối ưu cho toàn bài:
    - Bảo đảm vật lý 6 dây: các nốt vang đồng thời bắt buộc nằm trên các dây khác nhau.
    - Tối thiểu hóa quãng di chuyển bàn tay trái & ưu tiên thế hợp âm mở đúng với từng ô nhịp.
    - Nếu `prefer_capo > 0` (và `capo == 0`), tự động tối ưu chọn dây theo thế bấm kẹp Capo
      (vd Capo 2 thế Am/Em) rồi cộng lại `prefer_capo` vào `fret` để vẫn giữ chuẩn concert pitch
      `midi == STANDARD_TUNING[string] + fret` (khi bật Capo 2 trên UI sẽ ra đúng ngăn 0-2-2-0-0-0!).
    """
    effective_capo = capo
    fret_output_offset = 0
    if capo == 0 and prefer_capo > 0 and raw_notes:
        # Chỉ áp dụng ưu tiên thế bấm Capo nếu đa số nốt guitar thật (>= 92%) nằm trong tầm Capo
        strong_notes = [n for n in raw_notes if n.velocity >= 0.36] or raw_notes
        in_capo_range = sum(1 for n in strong_notes if n.midi >= MIN_GUITAR_MIDI + prefer_capo)
        if in_capo_range / len(strong_notes) >= 0.92:
            effective_capo = prefer_capo
            fret_output_offset = prefer_capo

    clusters = _cluster_notes(raw_notes, max_notes_per_cluster=max_notes_per_cluster)
    if not clusters:
        return []

    steps: list[tuple[list[RawNoteEvent], list[tuple[tuple[int, int], ...]], list[float], TabTechnique, int]] = []
    for cluster in clusters:
        t_ref = cluster[0].start
        bar = _find_bar_for_time(t_ref, bars)
        bar_idx = bar.bar_index if bar is not None else 0
        active_chord = _active_chord_for_time(t_ref, bar)
        if active_chord and effective_capo > 0:
            active_chord = _transpose_chord_name(active_chord, -effective_capo)
        chord_shape = COMMON_CHORD_SHAPES.get(active_chord) if active_chord else None

        events, states = _enumerate_cluster_assignments(cluster, capo=effective_capo, chord_shape=chord_shape)
        if not events or not states:
            continue

        emissions = [_emission_cost(st, chord_shape) for st in states]
        technique = _detect_cluster_technique(events)
        steps.append((events, states, emissions, technique, bar_idx))

    if not steps:
        return []

    # --- Forward pass Viterbi ---
    dp_costs: list[list[float]] = [list(steps[0][2])]
    backpointers: list[list[int]] = [[-1] * len(steps[0][1])]

    for step_idx in range(1, len(steps)):
        prev_events, prev_states, _, _, _ = steps[step_idx - 1]
        curr_events, curr_states, curr_emissions, _, _ = steps[step_idx]
        dt = max(0.01, curr_events[0].start - prev_events[0].start)

        prev_dp = dp_costs[step_idx - 1]
        cur_dp = [math.inf] * len(curr_states)
        cur_bp = [0] * len(curr_states)

        for j, curr_st in enumerate(curr_states):
            best_val = math.inf
            best_prev = 0
            emit_j = curr_emissions[j]
            for i, prev_st in enumerate(prev_states):
                cand = prev_dp[i] + _transition_cost(prev_st, curr_st, dt) + emit_j
                if cand < best_val:
                    best_val = cand
                    best_prev = i
            cur_dp[j] = best_val
            cur_bp[j] = best_prev

        dp_costs.append(cur_dp)
        backpointers.append(cur_bp)

    # --- Backtrack ---
    chosen_state_indices = [0] * len(steps)
    last_dp = dp_costs[-1]
    chosen_state_indices[-1] = int(min(range(len(last_dp)), key=lambda idx: last_dp[idx]))
    for step_idx in range(len(steps) - 2, -1, -1):
        chosen_state_indices[step_idx] = backpointers[step_idx + 1][chosen_state_indices[step_idx + 1]]

    # --- Xuất danh sách TabNoteSchema ---
    tab_notes: list[TabNoteSchema] = []
    for step_idx, (events, states, _, technique, bar_idx) in enumerate(steps):
        assignment = states[chosen_state_indices[step_idx]]
        for ev, (string_num, fret_num) in zip(events, assignment):
            tab_notes.append(
                TabNoteSchema(
                    start=ev.start,
                    end=ev.end,
                    midi=ev.midi,
                    string=string_num,
                    fret=fret_num + fret_output_offset,
                    velocity=ev.velocity,
                    onset_strength=ev.onset_strength if ev.onset_strength > 0 else None,
                    bar_index=bar_idx,
                    technique=technique,
                )
            )

    tab_notes.sort(key=lambda n: (n.start, -n.string))
    return tab_notes


def _rms_energy(y: np.ndarray) -> float:
    if y.size == 0:
        return 0.0
    return float(np.sqrt(np.mean(np.square(y, dtype=np.float64))))


def transcribe_guitar_tab(
    *,
    guitar_path: Path | None,
    accompaniment_path: Path | None,
    bars: list[BarSchema],
    capo: int = 0,
    prefer_capo: int = 0,
) -> tuple[list[TabNoteSchema], TabSource | None]:
    """
    Bóc tab 6 dây từ track `guitar.mp3` (Demucs 6-stem).
    - Nếu bài có tiếng Guitar thật rõ (`guitar_rms >= 0.25 * accomp_rms`): dùng `guitar.mp3`
      và trả về `tab_source = "guitar"`.
    - Nếu bài gốc đánh Piano / Synth không có Guitar (`guitar.mp3` quá nhỏ/im lặng): tự chuyển
      sang `no_vocals.mp3`, siết ngưỡng lọc + rút gọn tối đa 3 nốt chính (bass + giai điệu)
      để tạo bản chuyển soạn dễ đọc (`tab_source = "arrangement"`).
    """
    selected_y: np.ndarray | None = None
    source_used: TabSource | None = None

    guitar_y: np.ndarray | None = None
    if guitar_path is not None and guitar_path.is_file() and guitar_path.stat().st_size > 0:
        guitar_y = _load_mono_audio(guitar_path, target_sr=BP_SAMPLE_RATE)

    accomp_y: np.ndarray | None = None
    if accompaniment_path is not None and accompaniment_path.is_file() and accompaniment_path.stat().st_size > 0:
        accomp_y = _load_mono_audio(accompaniment_path, target_sr=BP_SAMPLE_RATE)

    g_rms = _rms_energy(guitar_y) if guitar_y is not None else 0.0
    a_rms = _rms_energy(accomp_y) if accomp_y is not None else 0.0

    has_clear_guitar = guitar_y is not None and g_rms >= 0.012 and (a_rms <= 1e-4 or g_rms >= 0.25 * a_rms)

    if has_clear_guitar:
        selected_y = guitar_y
        source_used = "guitar"
    elif accomp_y is not None and a_rms > 1e-4:
        selected_y = accomp_y
        source_used = "arrangement"
    elif guitar_y is not None and g_rms > 1e-4:
        selected_y = guitar_y
        source_used = "guitar"
    else:
        return [], None

    if source_used == "arrangement":
        # Chế độ chuyển soạn từ Piano / Full-band: siết ngưỡng lọc pedal/pad & chỉ giữ 3 nốt chính (bass + giai điệu)
        raw_notes = extract_polyphonic_notes_from_waveform(
            selected_y,
            onset_thresh=0.58,
            frame_thresh=0.40,
            min_note_len=6,
        )
        tab_notes = optimize_guitar_fingering(
            raw_notes,
            bars,
            capo=capo,
            prefer_capo=prefer_capo,
            max_notes_per_cluster=3,
        )
    else:
        raw_notes = extract_polyphonic_notes_from_waveform(selected_y)
        tab_notes = optimize_guitar_fingering(
            raw_notes,
            bars,
            capo=capo,
            prefer_capo=prefer_capo,
            max_notes_per_cluster=6,
        )

    return tab_notes, source_used


def _detect_slap_times(y: np.ndarray, sr: int = BP_SAMPLE_RATE) -> list[tuple[float, float]]:
    """
    Phát hiện các cú đập dây / chát percussive (`slap`) trực tiếp từ sóng `guitar.mp3`
    (Basic Pitch vốn không bắt được âm gõ không có cao độ).
    Trả về danh sách `(time_sec, strength_01)`.
    """
    if y.size < 4096:
        return []

    hop = 256
    n_fft = 2048
    o_env = librosa.onset.onset_strength(y=y, sr=sr, hop_length=hop)
    if o_env.size < 16:
        return []
    max_o = float(np.max(o_env))
    if max_o < 0.5:
        return []

    S = np.abs(librosa.stft(y, n_fft=n_fft, hop_length=hop))
    rms = librosa.feature.rms(S=S, frame_length=n_fft, hop_length=hop)[0]
    cent = librosa.feature.spectral_centroid(S=S, sr=sr)[0]
    flat = librosa.feature.spectral_flatness(S=S)[0]
    times = librosa.frames_to_time(np.arange(len(o_env)), sr=sr, hop_length=hop)

    peak_frames = librosa.util.peak_pick(
        o_env,
        pre_max=3,
        post_max=3,
        pre_avg=4,
        post_avg=4,
        delta=max(0.8, 0.25 * max_o),
        wait=18,  # tối thiểu ~0.21s giữa 2 cú đập chát
    )

    slaps: list[tuple[float, float]] = []
    for pk in peak_frames:
        idx = int(pk)
        c_idx = min(len(cent) - 1, idx + 1)
        c_val = float(cent[c_idx])
        f_val = float(flat[c_idx])
        r_pk = max(1e-6, float(rms[idx : min(len(rms), idx + 3)].max()))
        if idx + 9 < len(rms):
            r_later = float(rms[idx + 9 : min(len(rms), idx + 13)].mean())
            decay = r_later / r_pk
        else:
            decay = 0.85

        # Tiêu chuẩn cú đập chát guitar: âm sắc sáng + độ phẳng phổ (nhiễu gõ) cao + ngắt nhanh
        if (f_val >= 0.0022 and c_val >= 1350.0 and decay <= 0.72) or (
            f_val >= 0.0050 and c_val >= 1200.0 and decay <= 0.76
        ):
            strength = float(np.clip(o_env[idx] / max_o, 0.45, 1.0))
            slaps.append((round(float(times[idx]), 3), round(strength, 3)))

    return slaps


_CQT_MIDI_MIN = 36  # C2
_CQT_N_BINS = 54    # C2..F6 (bao phủ toàn bộ dải guitar MIDI 40..84)
_CQT_HOP = 256


def _compute_cqt_db_matrix(y: np.ndarray, sr: int = BP_SAMPLE_RATE) -> np.ndarray | None:
    """Tính 1 lần ma trận CQT (dB) cho toàn bộ dải đàn guitar để đo ΔE trước/sau của từng nốt."""
    if y.size < 4096:
        return None
    cqt = np.abs(
        librosa.cqt(
            y=y,
            sr=sr,
            hop_length=_CQT_HOP,
            fmin=float(librosa.midi_to_hz(_CQT_MIDI_MIN)),
            n_bins=_CQT_N_BINS,
            bins_per_octave=12,
        )
    )
    return 20.0 * np.log10(np.maximum(cqt, 1e-6))


def _measure_note_delta_db(cqt_db: np.ndarray, start_sec: float, midi: int, sr: int = BP_SAMPLE_RATE) -> float:
    """
    Đo sự nhảy năng lượng ΔE (dB) tại đúng tần số của nốt `midi` quanh thời điểm `start_sec`:
    - Trước: trung bình cửa sổ [-80ms .. -20ms]
    - Sau: đỉnh cửa sổ [0ms .. +60ms]
    Bất biến theo âm lượng bài hát: dây vừa gảy mới luôn tăng mạnh (+dB), dây đang ngân luôn phẳng/giảm (<= 0 dB).
    """
    bin_idx = midi - _CQT_MIDI_MIN
    if not (0 <= bin_idx < cqt_db.shape[0]):
        return 0.0
    n_frames = cqt_db.shape[1]
    f0 = int(round(start_sec * sr / _CQT_HOP))
    if f0 < 2 or f0 >= n_frames:
        return 0.0

    # Lấy trung bình năng lượng trước cú gảy (-80ms .. -20ms ≈ 7..2 frame ở 22050/256)
    b0 = max(0, f0 - 7)
    b1 = max(b0 + 1, f0 - 1)
    # Lấy đỉnh năng lượng ngay sau cú gảy (0ms .. +60ms ≈ 0..5 frame)
    a0 = max(0, f0)
    a1 = min(n_frames, f0 + 6)
    if a0 >= a1:
        return 0.0

    e_before = float(np.mean(cqt_db[bin_idx, b0:b1]))
    e_after = float(np.max(cqt_db[bin_idx, a0:a1]))
    return e_after - e_before


def _classify_verified_cluster_technique(
    picked: list[TabNoteSchema],
) -> RightHandTechnique:
    """
    Tầng 4 — Phân loại động tác tay phải dựa trên các nốt ĐÃ KIỂM CHỨNG vừa được gảy mới:
    - 1 dây -> `pluck`
    - 2–3 dây đồng thời -> `pinch` (chỉ gán `strum-down`/`strum-up` khi có chuỗi trải thời gian >= 18ms rõ chiều)
    - >= 4 dây -> chỉ gán `strum-down`/`strum-up` khi trải thời gian >= 18ms VÀ tương quan chiều thời gian–cao độ rõ;
      nếu đánh đồng thời không rõ chiều -> `pinch` (chập hợp âm), KHÔNG bao giờ mặc định quạt xuống!
    """
    n = len(picked)
    if n <= 1:
        return "pluck"

    starts = [x.start for x in picked]
    dt = max(starts) - min(starts)

    if n in (2, 3):
        if n == 3 and dt >= 0.018:
            by_time = sorted(picked, key=lambda x: x.start)
            pitches = [x.midi for x in by_time]
            if pitches[0] < pitches[1] < pitches[2]:
                return "strum-down"
            if pitches[0] > pitches[1] > pitches[2]:
                return "strum-up"
        return "pinch"

    # n >= 4: yêu cầu trải thời gian >= 18ms và hệ số tương quan chiều rõ ràng
    if dt >= 0.018:
        t_arr = np.array([x.start for x in picked], dtype=np.float64)
        p_arr = np.array([x.midi for x in picked], dtype=np.float64)
        t_std = float(np.std(t_arr))
        p_std = float(np.std(p_arr))
        if t_std > 1e-6 and p_std > 1e-6:
            corr = float(np.corrcoef(t_arr, p_arr)[0, 1])
            if corr >= 0.45:
                return "strum-down"
            if corr <= -0.45:
                return "strum-up"

    return "pinch"


def _fuse_klangio_strums(
    events: list[RightHandEventSchema],
    klangio_events: list[KlangioStrumEvent],
    bars: list[BarSchema],
    match_window_sec: float = 0.06,
) -> list[RightHandEventSchema]:
    """
    Kết hợp kết quả mạng chuyên biệt Klangio Strumming CRNN (↓ / ↑ / X) với sự kiện Basic Pitch + CQT:
    - Ở các cú chập `pinch` khớp thời điểm: nâng cấp thành `strum-down` / `strum-up` khi Klangio tự tin (>= 0.50,
      hoặc >= 0.40 trong ô nhịp có >= 2 cú quạt mạnh >= 0.62).
    - Ở các nốt gảy đơn `pluck`: bảo vệ nghiêm ngặt đoạn rải ngón — chỉ nâng cấp khi Klangio cực chắc (>= 0.65)
      và ô nhịp đó thực sự là ô quạt (>= 2 cú quạt mạnh >= 0.62).
    - Chèn thêm các cú quạt lên/xuống bị Basic Pitch bỏ sót trong ô quạt.
    """
    if not klangio_events:
        return events

    # Đếm số cú quạt mạnh (>= 0.62) theo từng ô nhịp để tách rạch ròi ô quạt vs ô rải ngón
    strong_strums_per_bar: dict[int, int] = {}
    ke_bars: list[int] = []
    for ke in klangio_events:
        b = _find_bar_for_time(ke.time, bars)
        bi = b.bar_index if b is not None else 0
        ke_bars.append(bi)
        if ke.score >= 0.62:
            strong_strums_per_bar[bi] = strong_strums_per_bar.get(bi, 0) + 1

    action_to_tech: dict[str, RightHandTechnique] = {
        "D": "strum-down",
        "U": "strum-up",
        "X": "slap",
    }

    updated = list(events)
    for ke, bi in zip(klangio_events, ke_bars):
        tech = action_to_tech[ke.action]
        bar_strong = strong_strums_per_bar.get(bi, 0)
        is_strum_bar = bar_strong >= 2

        # Tìm sự kiện hiện có gần nhất trong ±60ms
        matched_idx: int | None = None
        best_dist = match_window_sec
        for idx, ev in enumerate(updated):
            dist = abs(ev.start - ke.time)
            if dist < best_dist:
                best_dist = dist
                matched_idx = idx

        if matched_idx is not None:
            ev = updated[matched_idx]
            if ev.technique == "slap":
                continue
            if ev.technique in ("pinch", "strum-down", "strum-up"):
                min_req = 0.40 if is_strum_bar else 0.50
                if ke.score >= min_req:
                    new_strings = ev.strings
                    if tech == "strum-down" and len(new_strings) < 4:
                        new_strings = [6, 5, 4, 3, 2, 1]
                    elif tech == "strum-up" and len(new_strings) < 2:
                        new_strings = [3, 2, 1]
                    updated[matched_idx] = ev.model_copy(
                        update={
                            "technique": tech,
                            "strings": new_strings,
                            "confidence": max(ev.confidence, round(float(min(0.98, ke.score)), 2)),
                        }
                    )
            elif ev.technique == "pluck":
                # Bảo vệ đoạn rải ngón: chỉ nâng cấp pluck -> strum khi ô đó chắc chắn đang quạt và Klangio >= 0.65
                if is_strum_bar and ke.score >= 0.65:
                    new_strings = [6, 5, 4, 3, 2, 1] if tech != "strum-up" else [3, 2, 1]
                    updated[matched_idx] = ev.model_copy(
                        update={
                            "technique": tech,
                            "strings": new_strings,
                            "confidence": max(ev.confidence, round(float(min(0.96, ke.score)), 2)),
                        }
                    )
        else:
            # Cú quạt (thường là quạt lên ↑) bị Basic Pitch bỏ sót hoàn toàn -> bổ sung khi đủ tin cậy
            if ke.score >= 0.62 or (is_strum_bar and ke.score >= 0.45):
                strings = [3, 2, 1] if tech == "strum-up" else [6, 5, 4, 3, 2, 1]
                vel = round(float(np.clip(0.45 + 0.5 * ke.score, 0.55, 0.95)), 3)
                updated.append(
                    RightHandEventSchema(
                        start=round(float(ke.time), 3),
                        end=round(float(ke.time + 0.16), 3),
                        bar_index=bi,
                        technique=tech,
                        strings=strings,
                        frets=[],
                        velocity=vel,
                        confidence=round(float(min(0.96, ke.score)), 2),
                    )
                )

    updated.sort(key=lambda e: e.start)
    return updated


def build_right_hand_events(
    tab_notes: list[TabNoteSchema],
    bars: list[BarSchema],
    *,
    guitar_y: np.ndarray | None = None,
    guitar_path: Path | None = None,
    sr: int = BP_SAMPLE_RATE,
    merge_window_sec: float = 0.055,
    use_klangio: bool = True,
) -> list[RightHandEventSchema]:
    """
    Pipeline 5 tầng độc lập theo bài hát (tổng quát cho mọi thể loại & âm lượng) để sinh `RightHandEvent`:
    1. Kiểm chứng cú gảy mới theo từng nốt bằng CQT ΔE (dB) + `onset_strength` gốc của Basic Pitch.
    2. Phân biệt nốt đang ngân (sustain) vs gảy lại (re-pluck) -> loại bỏ nốt đang ngân bị tách đôi.
    3. Lọc họa âm thông minh dựa trên bằng chứng độc lập (giữ nguyên quãng tám nếu có cú gảy riêng).
    4. Phân loại kỹ thuật chính xác (`pluck` / `pinch` / `strum-down` / `strum-up` / `slap`), bỏ mặc định quạt xuống giả.
    5. Tính `confidence` (0..1) để người dùng chọn 3 mức hiển thị (Dễ tập / Cân bằng / Chi tiết) mà không mất dữ liệu.
    """
    if not tab_notes and guitar_y is None and guitar_path is None:
        return []

    wave = guitar_y
    if wave is None and guitar_path is not None and guitar_path.is_file() and guitar_path.stat().st_size > 0:
        wave = _load_mono_audio(guitar_path, target_sr=sr)

    cqt_db = _compute_cqt_db_matrix(wave, sr=sr) if wave is not None else None

    # --- Tầng 1 & Tầng 2: Chấm điểm ΔE (dB) + loại bỏ nốt ngân bị tách đôi (sustain) ---
    ordered = sorted(tab_notes, key=lambda n: (n.start, -n.string))
    last_end_by_midi: dict[int, float] = {}
    last_end_by_string: dict[int, float] = {}

    verified_notes: list[tuple[TabNoteSchema, float, float]] = []  # (note, delta_db, bp_onset)
    for note in ordered:
        bp_onset = float(note.onset_strength) if note.onset_strength is not None else float(note.velocity)
        delta_db = _measure_note_delta_db(cqt_db, note.start, note.midi, sr=sr) if cqt_db is not None else 6.0

        prev_midi_end = last_end_by_midi.get(note.midi)
        prev_str_end = last_end_by_string.get(note.string)
        is_split_midi = prev_midi_end is not None and (note.start - prev_midi_end) <= 0.14
        is_split_str = prev_str_end is not None and (note.start - prev_str_end) <= 0.08

        # Tầng 2A: Nốt cùng cao độ nối đuôi sát nốt trước nhưng năng lượng không nhảy (+dB) và onset yếu -> đang ngân!
        if cqt_db is not None and is_split_midi and delta_db < 3.0 and bp_onset < 0.45:
            last_end_by_midi[note.midi] = max(prev_midi_end, note.end)
            last_end_by_string[note.string] = max(prev_str_end or 0.0, note.end)
            continue

        # Nốt cùng dây sát đuôi với năng lượng tụt âm rõ rệt -> đuôi ngân
        if cqt_db is not None and is_split_str and delta_db < 0.5 and bp_onset < 0.35:
            last_end_by_string[note.string] = max(prev_str_end, note.end)
            continue

        last_end_by_midi[note.midi] = max(prev_midi_end or 0.0, note.end)
        last_end_by_string[note.string] = max(prev_str_end or 0.0, note.end)
        verified_notes.append((note, delta_db, bp_onset))

    # Gom các nốt đã lọc sustain thành cụm động tác tay phải (<= 55ms)
    raw_groups: list[list[tuple[TabNoteSchema, float, float]]] = []
    for item in verified_notes:
        if raw_groups and item[0].start - raw_groups[-1][0][0].start <= merge_window_sec:
            raw_groups[-1].append(item)
        else:
            raw_groups.append([item])

    events: list[RightHandEventSchema] = []
    for grp in raw_groups:
        # Khử trùng dây trong cùng cụm (ưu tiên nốt có ΔE + onset rõ hơn)
        by_string: dict[int, tuple[TabNoteSchema, float, float]] = {}
        for item in grp:
            n, d_db, bp_o = item
            prev = by_string.get(n.string)
            score = d_db * 0.12 + bp_o + n.velocity
            if prev is None or score > (prev[1] * 0.12 + prev[2] + prev[0].velocity):
                by_string[n.string] = item

        items = sorted(by_string.values(), key=lambda x: -x[0].string)

        # Tầng 2B: Trong cụm nhiều dây, khi có dây vừa gảy mới rất rõ theo vật lý CQT (ΔE >= +6 dB),
        # chỉ giữ những dây cũng có bước nhảy năng lượng dương thực thụ (>= max(2.5 dB, 20% đỉnh cụm))
        # -> loại sạch các dây đang ngân phẳng/tụt dB (kể cả khi Basic Pitch bị bleed onset cao!).
        if cqt_db is not None and len(items) >= 2:
            max_cluster_db = max(d_db for _, d_db, _ in items)
            if max_cluster_db >= 6.0:
                min_fresh_db = max(2.5, 0.20 * max_cluster_db)
                fresh = [it for it in items if it[1] >= min_fresh_db]
                if fresh:
                    items = fresh

        # Tầng 3: Lọc họa âm thông minh dựa trên bằng chứng độc lập (+12 / +19 của nốt gốc mạnh vừa gảy mới)
        if len(items) >= 2:
            by_midi_item = {it[0].midi: it for it in items}
            non_ghost: list[tuple[TabNoteSchema, float, float]] = []
            for it in items:
                n, d_db, bp_o = it
                is_ghost = False
                for interval in (12, 19):
                    fund = by_midi_item.get(n.midi - interval)
                    if fund is None:
                        continue
                    f_note, f_db, f_bp = fund
                    fund_is_fresh = (f_db >= 4.0) or (f_bp >= 0.42)
                    simultaneous = abs(n.start - f_note.start) <= 0.035
                    no_independent_attack = (
                        bp_o < 0.36
                        and n.velocity < 0.72 * f_note.velocity
                        and (cqt_db is None or d_db < f_db + 1.5)
                    )
                    if fund_is_fresh and simultaneous and no_independent_attack:
                        is_ghost = True
                        break
                if not is_ghost:
                    non_ghost.append(it)
            if non_ghost:
                items = non_ghost

        picked = [it[0] for it in items]
        t_start = round(float(min(n.start for n in picked)), 3)
        t_end = round(float(max(n.end for n in picked)), 3)
        bar_idx = picked[0].bar_index

        # Tầng 4: Phân loại kỹ thuật tay phải dựa trên bằng chứng thực tế
        tech = _classify_verified_cluster_technique(picked)
        avg_vel = round(float(sum(n.velocity for n in picked) / len(picked)), 3)

        # Tầng 5: Tính điểm tin cậy (Confidence Score 0..1) tổng hợp
        max_db = max(it[1] for it in items)
        max_bp = max(it[2] for it in items)
        vel_score = float(np.clip((avg_vel - 0.18) / 0.52, 0.0, 1.0))
        bp_score = float(np.clip(max_bp / 0.60, 0.0, 1.0))
        if cqt_db is not None:
            cqt_score = float(np.clip((max_db + 1.0) / 13.0, 0.0, 1.0))
            conf = 0.48 * cqt_score + 0.32 * bp_score + 0.20 * vel_score
        else:
            conf = 0.55 * bp_score + 0.45 * vel_score
        conf = round(float(np.clip(conf, 0.05, 0.99)), 2)

        # Chỉ bỏ các bóng cực kỳ không đáng tin (< 0.20) và sát ngay sau cú đánh mạnh trên cùng dây
        if events:
            prev_ev = events[-1]
            same_strings = set(prev_ev.strings) == set(n.string for n in picked)
            if same_strings and (t_start - prev_ev.start) < 0.09 and conf < 0.45 and conf < prev_ev.confidence:
                continue

        events.append(
            RightHandEventSchema(
                start=t_start,
                end=t_end,
                bar_index=bar_idx,
                technique=tech,
                strings=[n.string for n in picked],
                frets=[n.fret for n in picked],
                velocity=avg_vel,
                confidence=conf,
            )
        )

    # Bổ sung các cú đập dây / chát (`slap`) trực tiếp từ sóng guitar.mp3
    if wave is not None:
        slaps = _detect_slap_times(wave, sr=sr)
        for slap_t, slap_vel in slaps:
            matched_idx: int | None = None
            best_dist = 0.06
            for idx, ev in enumerate(events):
                dist = abs(ev.start - slap_t)
                if dist < best_dist:
                    best_dist = dist
                    matched_idx = idx
            if matched_idx is not None:
                ev = events[matched_idx]
                events[matched_idx] = ev.model_copy(
                    update={
                        "technique": "slap",
                        "velocity": max(ev.velocity, slap_vel),
                        "confidence": max(ev.confidence, round(float(np.clip(slap_vel, 0.65, 0.96)), 2)),
                    }
                )
            else:
                bar = _find_bar_for_time(slap_t, bars)
                events.append(
                    RightHandEventSchema(
                        start=slap_t,
                        end=round(slap_t + 0.12, 3),
                        bar_index=bar.bar_index if bar is not None else 0,
                        technique="slap",
                        strings=[6, 5, 4, 3, 2, 1],
                        frets=[],
                        velocity=slap_vel,
                        confidence=round(float(np.clip(slap_vel, 0.65, 0.95)), 2),
                    )
                )

    # Tích hợp Klangio Guitar Strumming CRNN (ISMIR 2025) trên track guitar thật để bắt chính xác quạt xuống/lên (↓ / ↑)
    if use_klangio and guitar_path is not None and guitar_path.is_file() and guitar_path.stat().st_size > 0:
        try:
            klangio_evs = predict_klangio_strums(guitar_path, onset_threshold=0.35)
            if klangio_evs:
                events = _fuse_klangio_strums(events, klangio_evs, bars)
        except Exception:
            pass

    events.sort(key=lambda e: e.start)
    return events

