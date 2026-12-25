from __future__ import annotations

"""
Klangio Guitar Strumming Transcription CRNN (ISMIR 2025, Apache-2.0).
Kiến trúc & trọng số gốc: Klangio/guitar-strumming-transcription (step=19000-f1=0.8225.ckpt).
Chạy 100% nội bộ bằng PyTorch + NumPy + Librosa (không cần pytorch-lightning / torchlibrosa),
tự động dùng CUDA (GTX 1650) nếu có và giải phóng VRAM ngay sau khi suy luận.
Nhận diện chính xác thời điểm + hướng quạt xuống ('D'), quạt lên ('U') và đập chát/tắt dây ('X').
"""

import gc
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

import librosa
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

KLANGIO_SR = 16000
KLANGIO_FPS = 100
KLANGIO_HOP = KLANGIO_SR // KLANGIO_FPS  # 160
KLANGIO_N_FFT = 2048
KLANGIO_MEL_BINS = 229
KLANGIO_SEG_SECONDS = 10.0
KLANGIO_SEG_SAMPLES = int(KLANGIO_SR * KLANGIO_SEG_SECONDS)  # 160000

StrumActionLabel = Literal["D", "U", "X"]
_IDX_TO_ACTION: tuple[StrumActionLabel, ...] = ("D", "U", "X")


@dataclass(frozen=True)
class KlangioStrumEvent:
    time: float
    action: StrumActionLabel  # 'D' (quạt xuống), 'U' (quạt lên), 'X' (tắt dây / chát)
    score: float              # Xác suất đỉnh regression [0..1]


class _TorchSTFT(nn.Module):
    """Tái tạo chính xác tuyệt đối torchlibrosa.stft.STFT từ trọng số conv_real / conv_imag đã đóng băng."""

    def __init__(self, n_fft: int = KLANGIO_N_FFT, hop_length: int = KLANGIO_HOP) -> None:
        super().__init__()
        self.pad_amount = n_fft // 2
        self.hop_length = hop_length
        n_bins = n_fft // 2 + 1
        self.conv_real = nn.Conv1d(1, n_bins, kernel_size=n_fft, stride=hop_length, padding=0, bias=False)
        self.conv_imag = nn.Conv1d(1, n_bins, kernel_size=n_fft, stride=hop_length, padding=0, bias=False)

    def forward(self, x: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
        # x: (B, L)
        x = x.unsqueeze(1)  # (B, 1, L)
        x = F.pad(x, (self.pad_amount, self.pad_amount), mode="reflect")
        real = self.conv_real(x).transpose(1, 2).unsqueeze(1)  # (B, 1, T, F)
        imag = self.conv_imag(x).transpose(1, 2).unsqueeze(1)
        return real, imag


class _SpectrogramExtractor(nn.Module):
    def __init__(self) -> None:
        super().__init__()
        self.stft = _TorchSTFT()

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        real, imag = self.stft(x)
        return real**2 + imag**2


class _LogmelExtractor(nn.Module):
    def __init__(self, n_bins: int = KLANGIO_N_FFT // 2 + 1, n_mels: int = KLANGIO_MEL_BINS) -> None:
        super().__init__()
        self.melW = nn.Parameter(torch.zeros(n_bins, n_mels), requires_grad=False)

    def forward(self, power_spec: torch.Tensor) -> torch.Tensor:
        mel = torch.matmul(power_spec, self.melW)
        return 10.0 * torch.log10(torch.clamp(mel, min=1e-10))


class _ConvBlock(nn.Module):
    def __init__(self, in_ch: int, out_ch: int, bn_eps: float = 0.01) -> None:
        super().__init__()
        self.conv1 = nn.Conv2d(in_ch, out_ch, kernel_size=(3, 3), stride=(1, 1), padding=(1, 1), bias=False)
        self.conv2 = nn.Conv2d(out_ch, out_ch, kernel_size=(3, 3), stride=(1, 1), padding=(1, 1), bias=False)
        # Lưu ý quan trọng: Klangio gốc gọi nn.BatchNorm2d(out_ch, 0.01) -> đối số vị trí thứ 2 của PyTorch là `eps=0.01`!
        self.bn1 = nn.BatchNorm2d(out_ch, eps=bn_eps)
        self.bn2 = nn.BatchNorm2d(out_ch, eps=bn_eps)

    def forward(self, x: torch.Tensor, pool_size: tuple[int, int] = (1, 2)) -> torch.Tensor:
        x = F.relu(self.bn1(self.conv1(x)))
        x = F.relu(self.bn2(self.conv2(x)))
        return F.avg_pool2d(x, kernel_size=pool_size)


class _AcousticModelCRnn8(nn.Module):
    def __init__(self, classes_num: int = 3, midfeat: int = 1792, bn_eps: float = 0.01) -> None:
        super().__init__()
        self.conv_block1 = _ConvBlock(1, 48, bn_eps)
        self.conv_block2 = _ConvBlock(48, 64, bn_eps)
        self.conv_block3 = _ConvBlock(64, 96, bn_eps)
        self.conv_block4 = _ConvBlock(96, 128, bn_eps)
        self.fc5 = nn.Linear(midfeat, 768, bias=False)
        self.bn5 = nn.BatchNorm1d(768, eps=bn_eps)
        self.gru = nn.GRU(
            input_size=768,
            hidden_size=256,
            num_layers=2,
            bias=True,
            batch_first=True,
            dropout=0.0,
            bidirectional=True,
        )
        self.fc = nn.Linear(512, classes_num, bias=True)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        x = self.conv_block1(x, pool_size=(1, 2))
        x = self.conv_block2(x, pool_size=(1, 2))
        x = self.conv_block3(x, pool_size=(1, 2))
        x = self.conv_block4(x, pool_size=(1, 2))
        x = x.transpose(1, 2).flatten(2)
        x = F.relu(self.bn5(self.fc5(x).transpose(1, 2)).transpose(1, 2))
        x, _ = self.gru(x)
        return torch.sigmoid(self.fc(x))


class _KlangioStrummingNet(nn.Module):
    """Chỉ nạp nhánh `reg_strums_model` của RegressionWithChordsCRNN (giảm một nửa VRAM & tăng tốc 2x)."""

    def __init__(self) -> None:
        super().__init__()
        self.spectrogram_extractor = _SpectrogramExtractor()
        self.logmel_extractor = _LogmelExtractor()
        self.bn0 = nn.BatchNorm2d(KLANGIO_MEL_BINS, eps=0.01)
        self.reg_strums_model = _AcousticModelCRnn8(classes_num=3, midfeat=1792, bn_eps=0.01)

    def forward(self, waveform: torch.Tensor) -> torch.Tensor:
        x = self.spectrogram_extractor(waveform)
        x = self.logmel_extractor(x)
        x = self.bn0(x.transpose(1, 3)).transpose(1, 3)
        return self.reg_strums_model(x)


_CACHED_CKPT_PATH: Path | None = None
_CKPT_SEARCHED = False


def resolve_klangio_checkpoint_path() -> Path | None:
    """Tìm checkpoint `step=19000-f1=0.8225.ckpt` trong thư mục cache cục bộ (không gọi mạng)."""
    global _CACHED_CKPT_PATH, _CKPT_SEARCHED
    if _CKPT_SEARCHED:
        return _CACHED_CKPT_PATH
    _CKPT_SEARCHED = True
    candidates = [
        Path.home() / ".cache" / "guitar-strum-lab" / "klangio_strum" / "step=19000-f1=0.8225.ckpt",
        Path(__file__).resolve().parents[2] / "storage" / "models" / "klangio_strumming.ckpt",
    ]
    for cand in candidates:
        if cand.is_file() and cand.stat().st_size > 1_000_000:
            _CACHED_CKPT_PATH = cand
            return cand
    return None


def _enframe(x: np.ndarray, segment_samples: int) -> np.ndarray:
    batch: list[np.ndarray] = []
    ptr = 0
    step = segment_samples // 2
    while ptr + segment_samples <= x.shape[1]:
        batch.append(x[:, ptr : ptr + segment_samples])
        ptr += step
    return np.concatenate(batch, axis=0)


def _deframe(x: np.ndarray) -> np.ndarray:
    if x.shape[0] == 1:
        return x[0]
    x = x[:, :-1, :]
    n_seg, seg_frames, _ = x.shape
    q1 = int(seg_frames * 0.25)
    q3 = int(seg_frames * 0.75)
    out = [x[0, :q3]]
    for i in range(1, n_seg - 1):
        out.append(x[i, q1:q3])
    out.append(x[-1, q1:])
    return np.concatenate(out, axis=0)


def _decode_strum_peaks(
    reg_output: np.ndarray,
    threshold: float = 0.32,
    neighbour: int = 2,
    min_gap_sec: float = 0.065,
) -> list[KlangioStrumEvent]:
    """Giải mã đỉnh cục bộ đúng công thức Klangio (Section III-D) + khử trùng đa lớp cùng thời điểm."""
    frames_num, classes_num = reg_output.shape
    raw_events: list[KlangioStrumEvent] = []

    for k in range(classes_num):
        col = reg_output[:, k]
        action = _IDX_TO_ACTION[k]
        for n in range(neighbour, frames_num - neighbour):
            val = float(col[n])
            if val <= threshold:
                continue
            monotonic = True
            for i in range(neighbour):
                if col[n - i] < col[n - i - 1] or col[n + i] < col[n + i + 1]:
                    monotonic = False
                    break
            if not monotonic:
                continue
            prev_v = float(col[n - 1])
            next_v = float(col[n + 1])
            denom = (val - next_v) if prev_v > next_v else (val - prev_v)
            shift = ((next_v - prev_v) / denom / 2.0) if abs(denom) > 1e-7 else 0.0
            shift = float(np.clip(shift, -0.5, 0.5))
            t = max(0.0, (n + shift) / float(KLANGIO_FPS))
            raw_events.append(KlangioStrumEvent(time=round(t, 4), action=action, score=round(val, 3)))

    if not raw_events:
        return []

    # Nếu cùng một thời điểm (< min_gap_sec) có cả D và U/X kích hoạt -> giữ lớp có điểm cao nhất
    raw_events.sort(key=lambda e: e.time)
    deduped: list[KlangioStrumEvent] = [raw_events[0]]
    for ev in raw_events[1:]:
        if ev.time - deduped[-1].time < min_gap_sec:
            if ev.score > deduped[-1].score:
                deduped[-1] = ev
        else:
            deduped.append(ev)
    return deduped


def predict_klangio_strums(
    audio_path: Path | str,
    *,
    onset_threshold: float = 0.32,
    batch_size: int = 4,
) -> list[KlangioStrumEvent] | None:
    """
    Chạy mạng Klangio Guitar Strumming CRNN (PyTorch CUDA/CPU) trên file `guitar.mp3`.
    Trả về danh sách `KlangioStrumEvent(time, action='D'|'U'|'X', score)` hoặc `None` nếu chưa có checkpoint.
    """
    ckpt_path = resolve_klangio_checkpoint_path()
    if ckpt_path is None:
        return None

    y, _ = librosa.load(str(audio_path), sr=KLANGIO_SR, mono=True)
    if len(y) < KLANGIO_SR * 2:
        return []

    orig_dur = float(len(y)) / float(KLANGIO_SR)
    peak = float(np.max(np.abs(y)))
    if peak < 1e-4:
        return []
    y = y.astype(np.float32)

    audio_len = len(y)
    pad_len = int(np.ceil(audio_len / KLANGIO_SEG_SAMPLES)) * KLANGIO_SEG_SAMPLES - audio_len
    padded = np.concatenate([y, np.zeros(pad_len, dtype=np.float32)], axis=0)[None, :]
    segments = _enframe(padded, KLANGIO_SEG_SAMPLES)  # (N, 160000)

    device = "cuda" if torch.cuda.is_available() else "cpu"
    model = None
    try:
        ckpt = torch.load(str(ckpt_path), map_location=device, weights_only=False)
        raw_sd = ckpt.get("state_dict", ckpt)
        filtered_sd: dict[str, torch.Tensor] = {}
        for k, v in raw_sd.items():
            clean_k = k[6:] if k.startswith("model.") else k
            if clean_k.startswith(("spectrogram_extractor.", "logmel_extractor.", "bn0.", "reg_strums_model.")):
                filtered_sd[clean_k] = v

        model = _KlangioStrummingNet().to(device)
        model.load_state_dict(filtered_sd, strict=True)
        model.eval()

        outs: list[np.ndarray] = []
        with torch.inference_mode():
            for i in range(0, len(segments), batch_size):
                batch_t = torch.from_numpy(segments[i : i + batch_size]).float().to(device)
                pred = model(batch_t)
                outs.append(pred.cpu().numpy())

        stacked = np.concatenate(outs, axis=0)
        full_frames = int(np.ceil(orig_dur * KLANGIO_FPS)) + 1
        deframed = _deframe(stacked)[:full_frames]
        return _decode_strum_peaks(deframed, threshold=onset_threshold)
    finally:
        del model
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
