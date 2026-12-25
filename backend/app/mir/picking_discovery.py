from __future__ import annotations

from collections import Counter
from dataclasses import dataclass

import numpy as np

from app.mir.right_hand_groove import _detect_optimal_grid_steps
from app.songs.schemas import (
    BarSchema,
    RightHandEventSchema,
    SectionType,
    TabNoteSchema,
    TimeSignature,
)

# Ký hiệu đơn giản, quen thuộc với người chơi guitar:
# B = dây bass của hợp âm, 4/3/2/1 = các dây tỉa còn lại, P = móc/chập 2-3 dây, D/U = quạt xuống/lên, X = đập chát
_PLUCK_TOKENS = {"1", "2", "3", "4"}
_STRUM_TOKENS = {"D", "d", "U"}

_SECTION_VI_LABELS: dict[SectionType, str] = {
    "intro": "Intro",
    "verse": "Verse",
    "pre-chorus": "Pre-Chorus",
    "chorus": "Chorus",
    "bridge": "Bridge",
    "outro": "Outro",
}


@dataclass(frozen=True)
class _NormEvent:
    phase: float       # vị trí tương đối trong ô nhịp [0, 1)
    token: str         # 'B', '4', '3', '2', '1', 'P', 'D', 'U', 'X'
    velocity: float
    confidence: float
    has_bass: bool
    strings: tuple[int, ...] = ()


@dataclass
class DiscoveredPickingPattern:
    id: str                         # 'A', 'B', 'C'
    name: str                       # Vd: "Rải tỉa dây & móc đôi"
    coverage_pct: int               # % số ô nhịp trong bài dùng mẫu này
    bar_indices: list[int]          # Danh sách bar_index thuộc mẫu này
    example_bar_index: int          # Ô medoid đại diện giống nhất trong bản thu
    common_sections: list[str]      # Vd: ["Verse", "Intro"]
    core_steps: list[str]           # Động tác cốt lõi của ô đại diện (đúng token xuất hiện >= 55% ô)
    variation_steps: list[str]      # Động tác biến thể thực tế có trong ô đại diện
    full_steps: list[str]           # Toàn bộ động tác THỰC TẾ của ô đại diện (Medoid)
    step_frequencies: list[float]   # Tần suất xuất hiện THẬT của đúng động tác đó (0..1) tại từng bước
    variation_count: int            # Số điểm biến tấu trong ô đại diện
    avg_similarity: float           # Độ gắn kết nội cụm (0..1)
    step_strings: list[list[int]] = None  # type: ignore[assignment]  # Tổ hợp dây thật (1..6) của từng bước để không mất dây bass
    variant_bar_indices: list[int] = None  # type: ignore[assignment]  # 2–3 ô biến thể thực tế trong cùng cụm

    def __post_init__(self) -> None:
        if self.step_strings is None:
            self.step_strings = [[] for _ in self.full_steps]
        if self.variant_bar_indices is None:
            self.variant_bar_indices = []


@dataclass
class PickingDiscoveryResult:
    patterns: list[DiscoveredPickingPattern]
    free_bar_indices: list[int]
    free_pct: int
    bar_pattern_map: dict[int, str]  # bar_index -> 'A' | 'B' | 'C' | 'free'
    grid_steps: int                  # 12 (chùm ba 12/8, 6/8) hoặc 16 (4/4 thẳng)


def _infer_bar_bass_string(bar: BarSchema, raw_evs: list[RightHandEventSchema]) -> int:
    """
    Xác định dây bass chủ đạo của ô nhịp (6, 5 hoặc 4) ưu tiên theo hợp âm của ô:
    - Hợp âm gốc E / F / G (E, Em, F, F#, G, G#) -> dây 6
    - Hợp âm gốc A / B / C (A, Am, B, Bm, C, C#) -> dây 5
    - Hợp âm gốc D (D, Dm, D#) -> dây 4
    Nhờ đó trên Am/Em thì dây 4 giữ là dây tỉa '4', còn trên Dm thì dây 4 là 'B'!
    """
    if bar.chords:
        chord = bar.chords[0].chord.strip()
        root = chord[:1].upper()
        if root in {"E", "F", "G"}:
            return 6
        if root in {"A", "B", "C"}:
            return 5
        if root == "D":
            return 4

    all_strings = [s for ev in raw_evs for s in ev.strings if ev.technique != "slap"]
    if not all_strings:
        return 5
    return max(4, min(6, max(all_strings)))


def _event_to_simple_token(ev: RightHandEventSchema, bass_string: int) -> tuple[str, bool]:
    """Quy đổi RightHandEvent về ký hiệu guitar đơn giản, giữ đúng dây bass 5/6 (không làm rơi dây 5 thành dây 1)."""
    has_bass = any(s >= bass_string or s in (5, 6) for s in ev.strings)
    if ev.technique == "slap":
        return "X", False
    if ev.technique == "strum-down":
        return "D", True
    if ev.technique == "strum-up":
        return "U", False
    if ev.technique == "pinch":
        return "P", has_bass

    s = ev.strings[0] if ev.strings else 3
    if s >= bass_string or s in (5, 6):
        return "B", True
    if s == 4:
        return "4", False
    if s == 3:
        return "3", False
    if s == 2:
        return "2", False
    return "1", False


def _phase_to_step(phase: float, grid_steps: int) -> int:
    """Ánh xạ phase [0, 1) về bước [0, grid_steps - 1] — tuyệt đối KHÔNG dùng % grid_steps gây quấn cuối ô lên đầu ô."""
    return min(grid_steps - 1, max(0, int(round(phase * grid_steps))))


def _snap_bar_events_to_grid(
    seq: list[_NormEvent],
    grid_steps: int,
) -> tuple[list[str], list[list[int]]]:
    """
    Gắn các động tác THỰC TẾ của 1 ô nhịp lên lưới `grid_steps`,
    ưu tiên tránh đè bước (nếu trùng slot thì nhích sang ô kề còn trống nếu vẫn đúng thứ tự thời gian)
    và giữ nguyên tổ hợp dây thật (kể cả dây Bass khi móc đôi `P`).
    """
    steps = ["-"] * grid_steps
    step_strings: list[list[int]] = [[] for _ in range(grid_steps)]
    step_conf = [-1.0] * grid_steps

    for ev in seq:
        raw_pos = ev.phase * grid_steps
        k = _phase_to_step(ev.phase, grid_steps)
        target = k

        if steps[k] != "-":
            # Thử nhích nhẹ 1 bước về hướng gần thời điểm thật nhất nếu còn trống
            prefer_next = raw_pos >= float(k)
            candidates = (
                [k + 1, k - 1] if prefer_next else [k - 1, k + 1]
            )
            moved = False
            for cand in candidates:
                if 0 <= cand < grid_steps and steps[cand] == "-":
                    target = cand
                    moved = True
                    break
            if not moved and ev.confidence <= step_conf[k]:
                continue

        steps[target] = ev.token
        step_strings[target] = list(ev.strings)
        step_conf[target] = ev.confidence

    return steps, step_strings


def _token_distance(t1: str, t2: str) -> float:
    if t1 == t2:
        return 0.0
    if t1 in _PLUCK_TOKENS and t2 in _PLUCK_TOKENS:
        return 0.25
    if (t1 == "P" and t2 in _PLUCK_TOKENS) or (t2 == "P" and t1 in _PLUCK_TOKENS):
        return 0.45
    if (t1 == "P" and t2 == "B") or (t2 == "P" and t1 == "B"):
        return 0.50
    if t1 in _STRUM_TOKENS and t2 in _STRUM_TOKENS:
        return 0.35
    if (t1 == "X" and t2 in _STRUM_TOKENS) or (t2 == "X" and t1 in _STRUM_TOKENS):
        return 0.50
    return 0.95


def _event_sub_cost(a: _NormEvent, b: _NormEvent) -> float:
    phase_dist = min(1.0, abs(a.phase - b.phase) * 3.2)
    tok_dist = _token_distance(a.token, b.token)
    bass_diff = 0.7 if a.has_bass != b.has_bass else 0.0
    vel_diff = abs(a.velocity - b.velocity)
    return 0.35 * phase_dist + 0.45 * tok_dist + 0.15 * bass_diff + 0.05 * vel_diff


def _weighted_dtw_distance(seq_a: list[_NormEvent], seq_b: list[_NormEvent]) -> float:
    """
    Dynamic Time Warping kết hợp chi phí chèn/xóa có trọng số + phạt chênh lệch mật độ động tác
    (để tách rành mạch ô rải thưa 4 nốt với ô quạt/rải dày 8–10 nốt!).
    """
    n, m = len(seq_a), len(seq_b)
    if n == 0 and m == 0:
        return 0.0
    if n == 0 or m == 0:
        return 1.0

    dp = np.full((n + 1, m + 1), np.inf, dtype=np.float64)
    dp[0, 0] = 0.0

    for i in range(1, n + 1):
        ins_cost = 0.38 if seq_a[i - 1].velocity < 0.55 else 0.60
        dp[i, 0] = dp[i - 1, 0] + ins_cost
    for j in range(1, m + 1):
        ins_cost = 0.38 if seq_b[j - 1].velocity < 0.55 else 0.60
        dp[0, j] = dp[0, j - 1] + ins_cost

    for i in range(1, n + 1):
        ea = seq_a[i - 1]
        del_cost = 0.38 if ea.velocity < 0.55 else 0.60
        for j in range(1, m + 1):
            eb = seq_b[j - 1]
            ins_cost = 0.38 if eb.velocity < 0.55 else 0.60
            sub = _event_sub_cost(ea, eb)
            dp[i, j] = min(
                dp[i - 1, j - 1] + sub,
                dp[i - 1, j] + del_cost,
                dp[i, j - 1] + ins_cost,
            )

    base_dtw = dp[n, m] / max(1, max(n, m))
    # Phạt nhẹ chênh lệch mật độ & tỷ lệ kỹ thuật (rải đơn vs chập/quạt/chát) để cụm tách sắc nét hơn
    density_diff = abs(n - m) / max(n, m, 1)
    perc_a = sum(1 for e in seq_a if e.token in {"X", "D", "U"}) / n
    perc_b = sum(1 for e in seq_b if e.token in {"X", "D", "U"}) / m
    style_diff = abs(perc_a - perc_b)
    return float(min(1.5, 0.78 * base_dtw + 0.12 * density_diff + 0.10 * style_diff))


def _k_medoids_pam(dist_mat: np.ndarray, k: int, max_iter: int = 25) -> tuple[np.ndarray, list[int]]:
    """
    Thuật toán K-Medoids (PAM - Partitioning Around Medoids) khởi tạo kiểu K-Means++ (farthest-first)
    chạy trực tiếp trên ma trận khoảng cách DTW -> không bị dính chuỗi (chaining) như average linkage,
    và luôn chọn đúng ô nhịp thực tế làm đại diện (Medoid)!
    """
    n = dist_mat.shape[0]
    if k <= 1 or n <= 1:
        best = int(np.argmin(dist_mat.mean(axis=1)))
        return np.zeros(n, dtype=int), [best]

    # Khởi tạo medoid đầu tiên là tâm toàn bài, các medoid sau là điểm xa nhất với tập medoid đã chọn
    medoids: list[int] = [int(np.argmin(dist_mat.mean(axis=1)))]
    while len(medoids) < k:
        min_d_to_medoids = np.min(dist_mat[:, medoids], axis=1)
        min_d_to_medoids[medoids] = -1.0
        next_m = int(np.argmax(min_d_to_medoids))
        medoids.append(next_m)

    labels = np.argmin(dist_mat[:, medoids], axis=1)

    for _ in range(max_iter):
        new_medoids = list(medoids)
        for c in range(k):
            members = np.where(labels == c)[0]
            if len(members) == 0:
                continue
            sub_dist = dist_mat[np.ix_(members, members)]
            best_local = int(np.argmin(sub_dist.mean(axis=1)))
            new_medoids[c] = int(members[best_local])

        new_labels = np.argmin(dist_mat[:, new_medoids], axis=1)
        if np.array_equal(new_labels, labels) and new_medoids == medoids:
            break
        medoids = new_medoids
        labels = new_labels

    return labels, medoids


def _silhouette_score_precomputed(dist_matrix: np.ndarray, labels: np.ndarray) -> float:
    unique = [int(c) for c in np.unique(labels)]
    if len(unique) < 2:
        return -1.0
    n = len(labels)
    scores: list[float] = []
    for i in range(n):
        ci = labels[i]
        same = [j for j in range(n) if labels[j] == ci and j != i]
        a = float(np.mean([dist_matrix[i, j] for j in same])) if same else 0.0
        b = np.inf
        for other in unique:
            if other == ci:
                continue
            other_idx = [j for j in range(n) if labels[j] == other]
            if other_idx:
                b = min(b, float(np.mean([dist_matrix[i, j] for j in other_idx])))
        denom = max(a, b)
        scores.append((b - a) / denom if denom > 1e-9 else 0.0)
    return float(np.mean(scores))


def _describe_discovered_pattern(core_steps: list[str], full_steps: list[str], grid_steps: int) -> str:
    active = [s for s in core_steps if s != "-"]
    if not active:
        active = [s for s in full_steps if s != "-"]
    if not active:
        return "Đoạn ngân / nghỉ"

    has_bass = "B" in active
    has_pinch = "P" in active
    has_chuck = "X" in active
    has_strum = any(s in _STRUM_TOKENS for s in active)
    has_pluck = any(s in _PLUCK_TOKENS for s in active)
    triplet_tag = " (12/8)" if grid_steps == 12 else ""

    if has_chuck and has_strum:
        return f"Quạt kết hợp đập chát{triplet_tag}"
    if has_chuck and (has_pinch or has_pluck or has_bass):
        return f"Rải móc kết hợp đập chát{triplet_tag}"
    if has_strum and not has_pluck and not has_pinch:
        return f"Quạt chả đều nhịp{triplet_tag}"
    if has_strum and (has_pluck or has_pinch):
        return f"Quạt kết hợp tỉa dây{triplet_tag}"
    if has_bass and has_pinch and has_pluck:
        return f"Rải tỉa dây & móc đôi{triplet_tag}"
    if has_bass and has_pinch:
        return f"Rải bass & chập dây{triplet_tag}"
    if has_bass and has_pluck:
        return f"Rải tỉa dây cơ bản{triplet_tag}"
    if has_pinch and has_pluck:
        return f"Tỉa & chập dây theo nhịp{triplet_tag}"
    if has_pinch:
        return f"Chập dây theo nhịp{triplet_tag}"
    return f"Tỉa giai điệu{triplet_tag}"


def discover_picking_patterns(
    bars: list[BarSchema],
    right_hand_events: list[RightHandEventSchema],
    *,
    tab_notes: list[TabNoteSchema] | None = None,
    time_signature: TimeSignature = "4/4",
    max_patterns: int = 3,
) -> PickingDiscoveryResult:
    """
    Khai phá tự động 1–3 kiểu rải / quạt đặc trưng thực sự của nghệ sĩ trong bài hát:
    1. Chuẩn hóa từng ô nhịp về ký hiệu guitar đơn giản (`B, 4, 3, 2, 1, P, D, U, X`) theo đúng dây bass của hợp âm.
    2. Tính ma trận tương đồng (Self-Similarity Matrix) giữa mọi cặp ô nhịp bằng Weighted DTW.
    3. Tự gom cụm bằng K-Medoids (PAM) + tự chọn K (1..3) theo Silhouette + tách các ô ngoại lệ thành đoạn tự do.
    4. Tách rõ động tác Core (>= 60%), Variation (35–60%) và bỏ Ornament (< 35%).
    """
    grid_steps, _ = _detect_optimal_grid_steps(bars, tab_notes, time_signature)
    if not bars or not right_hand_events:
        return PickingDiscoveryResult(
            patterns=[],
            free_bar_indices=[b.bar_index for b in bars],
            free_pct=100 if bars else 0,
            bar_pattern_map={b.bar_index: "free" for b in bars},
            grid_steps=grid_steps,
        )

    ev_by_bar: dict[int, list[RightHandEventSchema]] = {}
    for ev in right_hand_events:
        if ev.confidence >= 0.35:
            ev_by_bar.setdefault(ev.bar_index, []).append(ev)

    active_bars: list[BarSchema] = []
    bar_seqs: list[list[_NormEvent]] = []
    free_bar_set: set[int] = set()

    for bar in bars:
        dur = bar.end - bar.start
        raw_evs = sorted(ev_by_bar.get(bar.bar_index, []), key=lambda e: e.start)
        if dur < 0.35 or len(raw_evs) < 2:
            free_bar_set.add(bar.bar_index)
            continue
        bass_str = _infer_bar_bass_string(bar, raw_evs)
        seq: list[_NormEvent] = []
        for ev in raw_evs:
            phase = float(np.clip((ev.start - bar.start) / dur, 0.0, 0.999))
            tok, has_bass = _event_to_simple_token(ev, bass_str)
            seq.append(
                _NormEvent(
                    phase=phase,
                    token=tok,
                    velocity=ev.velocity,
                    confidence=ev.confidence,
                    has_bass=has_bass,
                    strings=tuple(ev.strings),
                )
            )
        active_bars.append(bar)
        bar_seqs.append(seq)

    n_active = len(active_bars)
    if n_active < 3:
        return PickingDiscoveryResult(
            patterns=[],
            free_bar_indices=[b.bar_index for b in bars],
            free_pct=100,
            bar_pattern_map={b.bar_index: "free" for b in bars},
            grid_steps=grid_steps,
        )

    # 2. Ma trận khoảng cách DTW & Self-Similarity Matrix (SSM)
    dist_mat = np.zeros((n_active, n_active), dtype=np.float64)
    for i in range(n_active):
        for j in range(i + 1, n_active):
            d = _weighted_dtw_distance(bar_seqs[i], bar_seqs[j])
            dist_mat[i, j] = d
            dist_mat[j, i] = d

    sim_mat = np.exp(-2.2 * dist_mat)  # 0..1

    # 3. Chạy K-Medoids (PAM) cho K = 1..max_patterns và tự chọn K tốt nhất
    best_labels, best_medoids = _k_medoids_pam(dist_mat, 1)
    mean_all_sim = float(np.mean(sim_mat[np.triu_indices(n_active, k=1)]))

    if n_active >= 6:
        # Nếu toàn bài đã cực kỳ đồng nhất (mean_sim >= 0.68) thì cần silhouette rõ mới tách
        best_score = 0.14 if mean_all_sim >= 0.68 else 0.08
        for k in range(2, min(max_patterns + 1, n_active)):
            cand_labels, cand_medoids = _k_medoids_pam(dist_mat, k)
            counts = Counter(int(c) for c in cand_labels)
            min_sub = max(3, int(0.12 * n_active))
            substantial = [c for c, cnt in counts.items() if cnt >= min_sub]
            if len(substantial) < 2:
                continue
            sil = _silhouette_score_precomputed(dist_mat, cand_labels)
            adjusted = sil - 0.02 * (k - 2)
            if adjusted > best_score:
                best_score = adjusted
                best_labels = cand_labels
                best_medoids = cand_medoids

    # Tách ngoại lệ (ô có độ tương đồng với Medoid cụm < 0.44) vào đoạn tự do
    min_cluster_size = max(2, int(0.08 * len(bars)))
    kept_clusters: list[tuple[list[int], int, float]] = []

    for cid, medoid_local in enumerate(best_medoids):
        members = [i for i in range(n_active) if int(best_labels[i]) == cid]
        if len(members) < min_cluster_size:
            for m in members:
                free_bar_set.add(active_bars[m].bar_index)
            continue

        tight_members: list[int] = []
        for m in members:
            if m == medoid_local or sim_mat[m, medoid_local] >= 0.44:
                tight_members.append(m)
            else:
                free_bar_set.add(active_bars[m].bar_index)

        if len(tight_members) < min_cluster_size:
            for m in tight_members:
                free_bar_set.add(active_bars[m].bar_index)
            continue

        avg_sim = float(np.mean([sim_mat[m, medoid_local] for m in tight_members]))
        kept_clusters.append((tight_members, medoid_local, avg_sim))

    if not kept_clusters and n_active >= 3:
        members = list(range(n_active))
        med = int(np.argmin(dist_mat.mean(axis=1)))
        avg_sim = float(np.mean([sim_mat[m, med] for m in members]))
        kept_clusters = [(members, med, avg_sim)]
        for m in members:
            free_bar_set.discard(active_bars[m].bar_index)

    kept_clusters.sort(key=lambda item: len(item[0]), reverse=True)
    kept_clusters = kept_clusters[:max_patterns]

    # 4. Dùng CHÍNH ô đại diện thực tế (Medoid) làm mẫu đầy đủ, giữ nguyên tổ hợp dây thật
    #    và đo tần suất THẬT của từng động tác cụ thể trong cụm (không ghép mẫu ảo, không % grid_steps!)
    pattern_letters = ["A", "B", "C", "D"]
    total_bars = len(bars)
    bar_pattern_map: dict[int, str] = {b.bar_index: "free" for b in bars}
    discovered: list[DiscoveredPickingPattern] = []

    for p_idx, (members, medoid_local, avg_sim) in enumerate(kept_clusters):
        pid = pattern_letters[p_idx]
        member_bars = [active_bars[m] for m in members]
        bar_indices = sorted(b.bar_index for b in member_bars)
        for bi in bar_indices:
            bar_pattern_map[bi] = pid

        # Gắn từng ô trong cụm lên lưới nhịp không quấn đầu ô & tránh đè bước
        snapped_by_member: dict[int, tuple[list[str], list[list[int]]]] = {}
        step_token_votes: list[Counter[str]] = [Counter() for _ in range(grid_steps)]

        for m in members:
            m_steps, m_strings = _snap_bar_events_to_grid(bar_seqs[m], grid_steps)
            snapped_by_member[m] = (m_steps, m_strings)
            for k, tok in enumerate(m_steps):
                if tok != "-":
                    step_token_votes[k][tok] += 1

        # Lấy chính xác chuỗi động tác & dây thật của ô Medoid đại diện
        medoid_steps, medoid_strings = snapped_by_member[medoid_local]
        n_mem = len(members)
        full_steps = list(medoid_steps)
        core_steps = ["-"] * grid_steps
        variation_steps = ["-"] * grid_steps
        step_freqs: list[float] = []

        for k in range(grid_steps):
            tok = full_steps[k]
            if tok == "-":
                step_freqs.append(0.0)
                continue
            # Tần suất THẬT của đúng động tác `tok` tại bước `k` trong toàn cụm
            true_freq = step_token_votes[k][tok] / max(1, n_mem)
            step_freqs.append(round(true_freq, 2))
            if true_freq >= 0.55:
                core_steps[k] = tok
            else:
                variation_steps[k] = tok

        # Nếu cụm quá đa dạng khiến core_steps ít hơn 2 điểm -> giữ tối thiểu 2 điểm ổn định nhất của chính ô Medoid
        if sum(1 for s in core_steps if s != "-") < 2:
            active_k = [k for k in range(grid_steps) if full_steps[k] != "-"]
            active_k.sort(key=lambda k: (step_freqs[k], -k), reverse=True)
            for k in active_k[: min(3, len(active_k))]:
                if step_freqs[k] >= 0.30 or sum(1 for s in core_steps if s != "-") < 2:
                    core_steps[k] = full_steps[k]
                    variation_steps[k] = "-"

        variation_count = sum(1 for s in variation_steps if s != "-")

        # Chọn tối đa 3 ô biến thể thực tế (khác ô Medoid về lưới động tác, gần cụm nhất) để người học nghe so sánh
        variant_bar_indices: list[int] = []
        seen_sigs: set[tuple[str, ...]] = {tuple(medoid_steps)}
        candidate_variants = sorted(
            (m for m in members if m != medoid_local),
            key=lambda m: sim_mat[m, medoid_local],
            reverse=True,
        )
        for m in candidate_variants:
            sig = tuple(snapped_by_member[m][0])
            if sig not in seen_sigs:
                seen_sigs.add(sig)
                variant_bar_indices.append(active_bars[m].bar_index)
                if len(variant_bar_indices) >= 3:
                    break

        sec_counts = Counter(b.section for b in member_bars if b.section)
        common_sections = [
            _SECTION_VI_LABELS[sec]
            for sec, cnt in sec_counts.most_common(2)
            if cnt >= max(2, int(0.22 * n_mem))
        ]

        cov_pct = int(round((len(bar_indices) / max(1, total_bars)) * 100))
        discovered.append(
            DiscoveredPickingPattern(
                id=pid,
                name=_describe_discovered_pattern(core_steps, full_steps, grid_steps),
                coverage_pct=cov_pct,
                bar_indices=bar_indices,
                example_bar_index=active_bars[medoid_local].bar_index,
                common_sections=common_sections,
                core_steps=core_steps,
                variation_steps=variation_steps,
                full_steps=full_steps,
                step_frequencies=step_freqs,
                variation_count=variation_count,
                avg_similarity=round(avg_sim, 2),
                step_strings=medoid_strings,
                variant_bar_indices=variant_bar_indices,
            )
        )

    free_indices = sorted(bi for bi, label in bar_pattern_map.items() if label == "free")
    free_pct = max(0, 100 - sum(p.coverage_pct for p in discovered))

    return PickingDiscoveryResult(
        patterns=discovered,
        free_bar_indices=free_indices,
        free_pct=free_pct,
        bar_pattern_map=bar_pattern_map,
        grid_steps=grid_steps,
    )
