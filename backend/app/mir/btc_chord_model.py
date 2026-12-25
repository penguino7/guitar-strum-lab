from __future__ import annotations

"""
PyTorch Bi-Directional Transformer for Musical Chord Recognition (BTC-ISMIR19, MIT).
Kiến trúc & trọng số gốc từ jayg996/BTC-ISMIR19 (mirror trên HuggingFace: puar-playground/btc-chord).
Chạy 100% nội bộ bằng PyTorch + NumPy + Librosa (không cần transformers/yaml/mir_eval),
tự động dùng CUDA (GTX 1650) nếu có và tự giải phóng VRAM ngay sau khi suy luận.
"""

import gc
import math
from pathlib import Path

import librosa
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

BTC_SR = 22050
BTC_INST_LEN = 10.0
BTC_N_BINS = 144
BTC_BINS_PER_OCTAVE = 24
BTC_HOP_LENGTH = 2048
BTC_TIMESTEP = 108
BTC_TIME_UNIT = BTC_INST_LEN / BTC_TIMESTEP  # ~0.09259s / frame

_BTC_MODEL_CFG = dict(
    feature_size=144,
    timestep=108,
    input_dropout=0.2,
    layer_dropout=0.2,
    attention_dropout=0.2,
    relu_dropout=0.2,
    num_layers=8,
    num_heads=4,
    hidden_size=128,
    total_key_depth=128,
    total_value_depth=128,
    filter_size=128,
    num_chords=25,
    probs_out=True,
)


def _gen_bias_mask(max_length: int) -> torch.Tensor:
    np_mask = np.triu(np.full([max_length, max_length], -np.inf), 1)
    return torch.from_numpy(np_mask).float().unsqueeze(0).unsqueeze(1)


def _gen_timing_signal(length: int, channels: int, min_timescale: float = 1.0, max_timescale: float = 1.0e4) -> torch.Tensor:
    position = np.arange(length)
    num_timescales = channels // 2
    log_timescale_increment = math.log(max_timescale / min_timescale) / (float(num_timescales) - 1.0)
    inv_timescales = min_timescale * np.exp(np.arange(num_timescales, dtype=np.float64) * -log_timescale_increment)
    scaled_time = np.expand_dims(position, 1) * np.expand_dims(inv_timescales, 0)
    signal = np.concatenate([np.sin(scaled_time), np.cos(scaled_time)], axis=1)
    signal = np.pad(signal, [[0, 0], [0, channels % 2]], mode="constant", constant_values=0.0)
    return torch.from_numpy(signal.reshape([1, length, channels])).float()


class _LayerNorm(nn.Module):
    def __init__(self, features: int, eps: float = 1e-6) -> None:
        super().__init__()
        self.gamma = nn.Parameter(torch.ones(features))
        self.beta = nn.Parameter(torch.zeros(features))
        self.eps = eps

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        mean = x.mean(-1, keepdim=True)
        std = x.std(-1, keepdim=True)
        return self.gamma * (x - mean) / (std + self.eps) + self.beta


class _MultiHeadAttention(nn.Module):
    def __init__(
        self,
        input_depth: int,
        total_key_depth: int,
        total_value_depth: int,
        output_depth: int,
        num_heads: int,
        bias_mask: torch.Tensor | None = None,
        dropout: float = 0.0,
        attention_map: bool = False,
    ) -> None:
        super().__init__()
        self.attention_map = attention_map
        self.num_heads = num_heads
        self.query_scale = (total_key_depth // num_heads) ** -0.5
        self.bias_mask = bias_mask

        self.query_linear = nn.Linear(input_depth, total_key_depth, bias=False)
        self.key_linear = nn.Linear(input_depth, total_key_depth, bias=False)
        self.value_linear = nn.Linear(input_depth, total_value_depth, bias=False)
        self.output_linear = nn.Linear(total_value_depth, output_depth, bias=False)
        self.dropout = nn.Dropout(dropout)

    def _split_heads(self, x: torch.Tensor) -> torch.Tensor:
        b, t, d = x.shape
        return x.view(b, t, self.num_heads, d // self.num_heads).permute(0, 2, 1, 3)

    def _merge_heads(self, x: torch.Tensor) -> torch.Tensor:
        b, h, t, dh = x.shape
        return x.permute(0, 2, 1, 3).contiguous().view(b, t, h * dh)

    def forward(self, queries: torch.Tensor, keys: torch.Tensor, values: torch.Tensor):
        q = self._split_heads(self.query_linear(queries)) * self.query_scale
        k = self._split_heads(self.key_linear(keys))
        v = self._split_heads(self.value_linear(values))
        logits = torch.matmul(q, k.permute(0, 1, 3, 2))
        if self.bias_mask is not None:
            logits = logits + self.bias_mask[:, :, : logits.shape[-2], : logits.shape[-1]].to(logits.device, logits.dtype)
        weights = self.dropout(F.softmax(logits, dim=-1))
        out = self.output_linear(self._merge_heads(torch.matmul(weights, v)))
        if self.attention_map:
            return out, weights
        return out


class _Conv(nn.Module):
    def __init__(self, input_size: int, output_size: int, kernel_size: int, pad_type: str) -> None:
        super().__init__()
        padding = (kernel_size - 1, 0) if pad_type == "left" else (kernel_size // 2, (kernel_size - 1) // 2)
        self.pad = nn.ConstantPad1d(padding, 0)
        self.conv = nn.Conv1d(input_size, output_size, kernel_size=kernel_size, padding=0)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.conv(self.pad(x.permute(0, 2, 1))).permute(0, 2, 1)


class _PositionwiseFeedForward(nn.Module):
    def __init__(self, input_depth: int, filter_size: int, output_depth: int, dropout: float = 0.0) -> None:
        super().__init__()
        self.layers = nn.ModuleList(
            [
                _Conv(input_depth, filter_size, kernel_size=3, pad_type="both"),
                _Conv(filter_size, output_depth, kernel_size=3, pad_type="both"),
            ]
        )
        self.relu = nn.ReLU()
        self.dropout = nn.Dropout(dropout)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        for layer in self.layers:
            x = self.dropout(self.relu(layer(x)))
        return x


class _SelfAttentionBlock(nn.Module):
    def __init__(
        self,
        hidden_size: int,
        total_key_depth: int,
        total_value_depth: int,
        filter_size: int,
        num_heads: int,
        bias_mask: torch.Tensor,
        layer_dropout: float,
        attention_dropout: float,
        relu_dropout: float,
    ) -> None:
        super().__init__()
        self.multi_head_attention = _MultiHeadAttention(
            hidden_size, total_key_depth, total_value_depth, hidden_size, num_heads, bias_mask, attention_dropout, True
        )
        self.positionwise_convolution = _PositionwiseFeedForward(hidden_size, filter_size, hidden_size, relu_dropout)
        self.dropout = nn.Dropout(layer_dropout)
        self.layer_norm_mha = _LayerNorm(hidden_size)
        self.layer_norm_ffn = _LayerNorm(hidden_size)

    def forward(self, inputs: torch.Tensor):
        y, weights = self.multi_head_attention(self.layer_norm_mha(inputs), self.layer_norm_mha(inputs), self.layer_norm_mha(inputs))
        x = self.dropout(inputs + y)
        y2 = self.positionwise_convolution(self.layer_norm_ffn(x))
        return self.dropout(x + y2), weights


class _BiDirectionalSelfAttention(nn.Module):
    def __init__(
        self,
        hidden_size: int,
        total_key_depth: int,
        total_value_depth: int,
        filter_size: int,
        num_heads: int,
        max_length: int,
        layer_dropout: float,
        attention_dropout: float,
        relu_dropout: float,
    ) -> None:
        super().__init__()
        mask = _gen_bias_mask(max_length)
        self.attn_block = _SelfAttentionBlock(
            hidden_size, total_key_depth, total_value_depth, filter_size, num_heads, mask, layer_dropout, attention_dropout, relu_dropout
        )
        self.backward_attn_block = _SelfAttentionBlock(
            hidden_size, total_key_depth, total_value_depth, filter_size, num_heads, torch.transpose(mask, 2, 3), layer_dropout, attention_dropout, relu_dropout
        )
        self.linear = nn.Linear(hidden_size * 2, hidden_size)

    def forward(self, inputs):
        x, weights_list = inputs
        fwd, w1 = self.attn_block(x)
        bwd, w2 = self.backward_attn_block(x)
        out = self.linear(torch.cat((fwd, bwd), dim=2))
        weights_list.append(w1)
        weights_list.append(w2)
        return out, weights_list


class _BiDirectionalSelfAttentionLayers(nn.Module):
    def __init__(self, cfg: dict) -> None:
        super().__init__()
        self.timing_signal = _gen_timing_signal(cfg["timestep"], cfg["hidden_size"])
        self.embedding_proj = nn.Linear(cfg["feature_size"], cfg["hidden_size"], bias=False)
        self.self_attn_layers = nn.Sequential(
            *[
                _BiDirectionalSelfAttention(
                    cfg["hidden_size"],
                    cfg["total_key_depth"],
                    cfg["total_value_depth"],
                    cfg["filter_size"],
                    cfg["num_heads"],
                    cfg["timestep"],
                    cfg["layer_dropout"],
                    cfg["attention_dropout"],
                    cfg["relu_dropout"],
                )
                for _ in range(cfg["num_layers"])
            ]
        )
        self.layer_norm = _LayerNorm(cfg["hidden_size"])
        self.input_dropout = nn.Dropout(cfg["input_dropout"])

    def forward(self, inputs: torch.Tensor):
        x = self.embedding_proj(self.input_dropout(inputs))
        x = x + self.timing_signal[:, : inputs.shape[1], :].to(x.device, x.dtype)
        y, weights_list = self.self_attn_layers((x, []))
        return self.layer_norm(y), weights_list


class _SoftmaxOutputLayer(nn.Module):
    def __init__(self, hidden_size: int, output_size: int) -> None:
        super().__init__()
        self.output_projection = nn.Linear(hidden_size, output_size)
        # Giữ layer lstm đúng tên key state_dict của checkpoint BTC gốc
        self.lstm = nn.LSTM(input_size=hidden_size, hidden_size=hidden_size // 2, batch_first=True, bidirectional=True)

    def forward(self, hidden: torch.Tensor) -> torch.Tensor:
        return self.output_projection(hidden)


class _BTCModel(nn.Module):
    def __init__(self, cfg: dict) -> None:
        super().__init__()
        self.self_attn_layers = _BiDirectionalSelfAttentionLayers(cfg)
        self.output_layer = _SoftmaxOutputLayer(cfg["hidden_size"], cfg["num_chords"])


_CACHED_CKPT_PATH: Path | None = None
_CKPT_SEARCHED = False


def resolve_btc_checkpoint_path() -> Path | None:
    """Tìm trọng số `btc_model.pt` đã tải trong cache HuggingFace (không gọi mạng khi offline/test)."""
    global _CACHED_CKPT_PATH, _CKPT_SEARCHED
    if _CKPT_SEARCHED:
        return _CACHED_CKPT_PATH
    _CKPT_SEARCHED = True
    try:
        from huggingface_hub import hf_hub_download

        path = Path(
            hf_hub_download(
                "puar-playground/btc-chord",
                "btc_model.pt",
                local_files_only=True,
            )
        )
        if path.is_file() and path.stat().st_size > 0:
            _CACHED_CKPT_PATH = path
            return path
    except Exception:
        pass
    return None


def _extract_btc_log_cqt(y: np.ndarray, sr: int = BTC_SR) -> np.ndarray:
    """Trích log-CQT 144 bin (6 quãng tám x 24 bin) khớp tuyệt đối với cách huấn luyện BTC-ISMIR19."""
    if sr != BTC_SR:
        y = librosa.resample(y.astype(np.float32), orig_sr=sr, target_sr=BTC_SR)
    else:
        y = np.asarray(y, dtype=np.float32)

    # Bù lệch dây tự động cho các bản cover guitar bị lệch >15 cent so với chuẩn A=440Hz
    tuning_offset = 0.0
    if len(y) >= BTC_SR * 4:
        try:
            est = float(librosa.estimate_tuning(y=y[: min(len(y), BTC_SR * 60)], sr=BTC_SR))
            if abs(est) > 0.15:
                tuning_offset = est
        except Exception:
            tuning_offset = 0.0

    win = int(BTC_SR * BTC_INST_LEN)
    parts: list[np.ndarray] = []
    cur = 0
    while len(y) > cur + win:
        parts.append(
            librosa.cqt(
                y[cur : cur + win],
                sr=BTC_SR,
                n_bins=BTC_N_BINS,
                bins_per_octave=BTC_BINS_PER_OCTAVE,
                hop_length=BTC_HOP_LENGTH,
                tuning=tuning_offset,
            )
        )
        cur += win
    tail = y[cur:]
    if tail.size >= BTC_HOP_LENGTH:
        parts.append(
            librosa.cqt(
                tail,
                sr=BTC_SR,
                n_bins=BTC_N_BINS,
                bins_per_octave=BTC_BINS_PER_OCTAVE,
                hop_length=BTC_HOP_LENGTH,
                tuning=tuning_offset,
            )
        )
    if not parts:
        return np.zeros((0, BTC_N_BINS), dtype=np.float32)

    feat = np.concatenate(parts, axis=1)
    feat = np.log(np.abs(feat) + 1e-6).astype(np.float32)
    return feat.T  # [T, 144]


def predict_btc_chord_probs(
    y: np.ndarray,
    sr: int = BTC_SR,
) -> tuple[np.ndarray, np.ndarray] | None:
    """
    Chạy mạng BTC Bi-Directional Transformer (PyTorch CUDA/CPU) trên waveform `y`.
    Trả về `(probs_24_by_T, frame_times_sec)`:
    - `probs_24_by_T`: ma trận xác suất (24, T) theo thứ tự 0..11 Trưởng (C..B), 12..23 Thứ (Cm..Bm).
    - `frame_times_sec`: mốc thời gian (giây) của từng frame T.
    Trả về `None` nếu chưa có file checkpoint `btc_model.pt` trong cache.
    """
    ckpt_path = resolve_btc_checkpoint_path()
    if ckpt_path is None:
        return None

    feat = _extract_btc_log_cqt(y, sr=sr)
    n_orig = feat.shape[0]
    if n_orig < 4:
        return None

    use_cuda = bool(torch.cuda.is_available())
    device = "cuda" if use_cuda else "cpu"

    model = None
    x_tensor = None
    try:
        ckpt = torch.load(str(ckpt_path), map_location=device, weights_only=False)
        mean = float(ckpt["mean"])
        std = float(ckpt["std"])
        feat_norm = (feat - mean) / max(std, 1e-6)

        pad_len = (BTC_TIMESTEP - (n_orig % BTC_TIMESTEP)) % BTC_TIMESTEP
        if pad_len > 0:
            feat_norm = np.pad(feat_norm, ((0, pad_len), (0, 0)), mode="constant", constant_values=0.0)
        n_chunks = feat_norm.shape[0] // BTC_TIMESTEP
        # Batch toàn bộ các chunk 10s thành 1 lần forward cực nhanh (~0.3s trên GTX 1650!)
        batched = feat_norm.reshape(n_chunks, BTC_TIMESTEP, BTC_N_BINS)

        model = _BTCModel(_BTC_MODEL_CFG).to(device)
        model.load_state_dict(ckpt["model"])
        model.eval()

        x_tensor = torch.from_numpy(batched).float().to(device)
        with torch.inference_mode():
            attn_out, _ = model.self_attn_layers(x_tensor)
            logits = model.output_layer(attn_out)  # [n_chunks, 108, 25]
            probs_25 = F.softmax(logits, dim=-1).reshape(-1, 25)[:n_orig].cpu().numpy()

        # Đổi thứ tự 25 lớp của BTC (C, Cm, C#, C#m, ..., B, Bm, N) sang 24 lớp chuẩn của app (0..11 Maj, 12..23 Min)
        probs_24 = np.zeros((24, n_orig), dtype=np.float64)
        for root in range(12):
            probs_24[root, :] = probs_25[:, 2 * root]          # Major
            probs_24[12 + root, :] = probs_25[:, 2 * root + 1]  # Minor

        # Bỏ lớp 'N' (im lặng) bằng cách chuẩn hóa nhẹ nếu tổng xác suất hợp âm đủ lớn;
        # nếu là đoạn im lặng (N > 0.85), giữ phân bố phẳng để Viterbi giữ nguyên hợp âm hiện hành.
        chord_mass = np.sum(probs_24, axis=0, keepdims=True)
        probs_24 = np.where(chord_mass > 0.15, probs_24 / np.maximum(chord_mass, 1e-6), 1.0 / 24.0)

        frame_times = np.arange(n_orig, dtype=np.float64) * BTC_TIME_UNIT
        return probs_24, frame_times
    finally:
        del model
        del x_tensor
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
