from __future__ import annotations

import difflib
import html
import json
import re
import unicodedata
import urllib.parse
import urllib.request
from typing import Any, Literal

import yt_dlp

from app.songs.schemas import LyricLineSchema, LyricsSource, LyricWordSchema

LRCLIB_SEARCH_URL = "https://lrclib.net/api/search"
USER_AGENT = "GuitarStrumLab/1.0 (https://github.com/penguino7/guitar-strum-lab)"
YOUTUBE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")

# Regex bắt nhãn thời gian LRC: [01:23.45] hoặc [1:23.456] hoặc [01:23]
LRC_TAG_RE = re.compile(r"\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]")
# Regex bắt dòng thời gian WebVTT: 00:01:23.450 --> 00:01:26.000 hoặc 01:23.450 --> 01:26.000
VTT_TIME_RE = re.compile(
    r"(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{3})\s*-->\s*(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{3})"
)
HTML_TAG_RE = re.compile(r"<[^>]+>")
NOISE_BRACKETS_RE = re.compile(r"(\[[^\]]*\]|\([^)]*\)|【[^】]*】)")
NOISE_WORDS_RE = re.compile(
    r"\b(official\s*(music\s*)?video|official\s*mv|official\s*audio|m/v|mv|"
    r"lyric(s)?\s*video|audio\s*lyrics|guitar\s*acoustic\s*cover|acoustic\s*cover|"
    r"guitar\s*cover|cover|karaoke|instrumental|beat|live\s*version|live|remix|"
    r"hd|4k|full\s*hd|the\s*masked\s*singer\s*vietnam)\b",
    re.IGNORECASE,
)


def _clean_caption_text(raw: str) -> str:
    text = html.unescape(raw)
    text = HTML_TAG_RE.sub("", text)
    text = text.replace("\u200b", "").replace("\ufeff", "")
    # Bỏ các ký hiệu mô tả âm thanh kiểu [Âm nhạc], [Music], ♪
    text = re.sub(r"\[(?:âm nhạc|nhạc|music|applause|vỗ tay)[^\]]*\]", "", text, flags=re.I)
    text = re.sub(r"^[♪♫\s]+|[♪♫\s]+$", "", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def parse_lrc(lrc_text: str, duration: float | None = None) -> list[LyricLineSchema]:
    """Chuyển chuỗi lời định dạng .lrc có timestamp thành danh sách LyricLineSchema."""
    events: list[tuple[float, str]] = []
    offset_sec = 0.0

    for raw_line in lrc_text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        offset_match = re.match(r"^\[offset:\s*([+-]?\d+)\s*\]$", line, re.IGNORECASE)
        if offset_match:
            offset_sec = int(offset_match.group(1)) / 1000.0
            continue

        matches = list(LRC_TAG_RE.finditer(line))
        if not matches:
            continue

        text = LRC_TAG_RE.sub("", line).strip()
        text = _clean_caption_text(text)

        for m in matches:
            mins = int(m.group(1))
            secs = int(m.group(2))
            frac_raw = m.group(3) or "0"
            if len(frac_raw) == 1:
                frac = int(frac_raw) / 10.0
            elif len(frac_raw) == 2:
                frac = int(frac_raw) / 100.0
            else:
                frac = int(frac_raw[:3]) / 1000.0
            start_t = max(0.0, mins * 60.0 + secs + frac - offset_sec)
            events.append((start_t, text))

    if not events:
        return []

    events.sort(key=lambda item: item[0])
    lines: list[LyricLineSchema] = []
    for idx, (start_t, text) in enumerate(events):
        if not text:
            continue
        if idx + 1 < len(events):
            next_t = events[idx + 1][0]
            end_t = min(next_t, start_t + 10.0) if next_t > start_t else start_t + 4.0
        elif duration and duration > start_t:
            end_t = min(duration, start_t + 8.0)
        else:
            end_t = start_t + 4.5

        if end_t <= start_t:
            end_t = start_t + 0.5

        lines.append(
            LyricLineSchema(
                start=round(start_t, 3),
                end=round(end_t, 3),
                text=text,
            )
        )
    return lines


def parse_json3(payload: dict[str, Any]) -> list[LyricLineSchema]:
    """Đọc phụ đề định dạng json3 của YouTube (sạch, chính xác theo mili-giây)."""
    events = payload.get("events")
    if not isinstance(events, list):
        return []

    raw_items: list[tuple[float, float, str]] = []
    for ev in events:
        if not isinstance(ev, dict):
            continue
        segs = ev.get("segs")
        if not isinstance(segs, list):
            continue
        start_ms = ev.get("tStartMs")
        if start_ms is None:
            continue
        dur_ms = ev.get("dDurationMs") or 3000
        text = "".join(str(seg.get("utf8", "")) for seg in segs if isinstance(seg, dict))
        cleaned = _clean_caption_text(text)
        if not cleaned:
            continue
        start_s = max(0.0, float(start_ms) / 1000.0)
        end_s = max(start_s + 0.3, (float(start_ms) + float(dur_ms)) / 1000.0)
        raw_items.append((start_s, end_s, cleaned))

    return _deduplicate_caption_lines(raw_items)


def _vtt_to_seconds(h: str | None, m: str, s: str, ms: str) -> float:
    hours = int(h) if h else 0
    return hours * 3600.0 + int(m) * 60.0 + int(s) + int(ms) / 1000.0


def parse_vtt(vtt_text: str) -> list[LyricLineSchema]:
    """Đọc phụ đề WebVTT và khử trùng lặp kiểu cuộn 2 dòng của YouTube auto-caption."""
    blocks = re.split(r"\r?\n\r?\n+", vtt_text.strip())
    raw_items: list[tuple[float, float, str]] = []

    for block in blocks:
        lines = [ln.strip() for ln in block.splitlines() if ln.strip()]
        if not lines:
            continue
        time_idx = -1
        time_match = None
        for idx, ln in enumerate(lines):
            m = VTT_TIME_RE.search(ln)
            if m:
                time_idx = idx
                time_match = m
                break
        if time_match is None:
            continue

        start_s = _vtt_to_seconds(
            time_match.group(1), time_match.group(2), time_match.group(3), time_match.group(4)
        )
        end_s = _vtt_to_seconds(
            time_match.group(5), time_match.group(6), time_match.group(7), time_match.group(8)
        )
        if end_s <= start_s:
            end_s = start_s + 0.5

        body_lines = [_clean_caption_text(ln) for ln in lines[time_idx + 1 :]]
        body_lines = [ln for ln in body_lines if ln]
        if not body_lines:
            continue
        text = " ".join(body_lines)
        raw_items.append((start_s, end_s, text))

    return _deduplicate_caption_lines(raw_items)


def _deduplicate_caption_lines(raw_items: list[tuple[float, float, str]]) -> list[LyricLineSchema]:
    """Khử các đoạn phụ đề lặp lại liên tiếp (rất hay gặp ở YouTube rolling captions)."""
    if not raw_items:
        return []
    raw_items.sort(key=lambda x: x[0])

    cleaned: list[LyricLineSchema] = []
    for start_s, end_s, text in raw_items:
        if cleaned:
            prev = cleaned[-1]
            # Bỏ qua nếu trùng hệt câu ngay trước đó
            if text.lower() == prev.text.lower():
                continue
            # Nếu câu mới bắt đầu bằng đúng câu cũ (rolling caption), chỉ lấy phần mới thêm
            if text.lower().startswith(prev.text.lower() + " "):
                delta = text[len(prev.text) :].strip()
                if not delta:
                    continue
                text = delta
            # Cắt end của câu trước để không chồng lấn thời gian
            if prev.end > start_s and start_s > prev.start:
                prev.end = round(start_s, 3)

        cleaned.append(
            LyricLineSchema(
                start=round(start_s, 3),
                end=round(max(start_s + 0.4, end_s), 3),
                text=text,
            )
        )
    return cleaned


def clean_song_queries(title: str, artist: str | None = None) -> list[str]:
    """Rút gọn tiêu đề YouTube nhiều rác thành 1-3 từ khóa sạch để tìm chuẩn trên LRCLIB."""
    candidates: list[str] = []

    def add_candidate(val: str) -> None:
        norm = re.sub(r"\s+", " ", val).strip(" -|–—·:/\\")
        if len(norm) >= 2 and norm.lower() not in {c.lower() for c in candidates}:
            candidates.append(norm)

    # Tách theo dấu "|" trước vì YouTube hay để "Tên bài - Ca sĩ | Cover | Kênh..."
    pipe_parts = [p.strip() for p in re.split(r"\s*\|\s*", title) if p.strip()]
    primary = pipe_parts[0] if pipe_parts else title

    # Bỏ ngoặc [Audio Lyrics], (Official MV), từ khóa rác
    cleaned_primary = NOISE_BRACKETS_RE.sub(" ", primary)
    cleaned_primary = NOISE_WORDS_RE.sub(" ", cleaned_primary)
    cleaned_primary = re.sub(r"\s+", " ", cleaned_primary).strip(" -|–—·")

    # Tách theo dấu gạch ngang "Tên bài - Ca sĩ" hoặc "Ca sĩ - Tên bài"
    dash_parts = [p.strip() for p in re.split(r"\s+[-–—]\s+", cleaned_primary) if p.strip()]

    if len(dash_parts) >= 2:
        add_candidate(f"{dash_parts[0]} {dash_parts[1]}")
        add_candidate(dash_parts[0])
        add_candidate(dash_parts[1])
    else:
        add_candidate(cleaned_primary)
        if artist:
            clean_artist = NOISE_BRACKETS_RE.sub(" ", artist)
            clean_artist = NOISE_WORDS_RE.sub(" ", clean_artist).strip(" -|")
            if clean_artist and clean_artist.lower() not in cleaned_primary.lower():
                add_candidate(f"{cleaned_primary} {clean_artist}")

    # Fallback: bỏ "ft. / feat." nếu có
    no_feat = re.sub(r"\b(?:ft\.?|feat\.?|x)\s+.*$", "", cleaned_primary, flags=re.I).strip()
    if no_feat:
        add_candidate(no_feat)

    return candidates[:3]


def _pick_subtitle_track(
    tracks_by_lang: dict[str, Any] | None,
) -> tuple[str, str] | None:
    """Chọn track phụ đề ưu tiên tiếng Việt -> tiếng Anh -> ngôn ngữ gốc, định dạng json3 -> vtt."""
    if not isinstance(tracks_by_lang, dict) or not tracks_by_lang:
        return None

    lang_priority = ["vi", "vi-VN", "vi-orig", "en", "en-US", "en-orig"]
    ordered_langs: list[str] = []
    for lang in lang_priority:
        if lang in tracks_by_lang:
            ordered_langs.append(lang)
    for lang in tracks_by_lang:
        if lang not in ordered_langs and not lang.startswith("live_chat"):
            ordered_langs.append(lang)

    for lang in ordered_langs:
        formats = tracks_by_lang.get(lang)
        if not isinstance(formats, list):
            continue
        for preferred_ext in ("json3", "vtt"):
            for fmt in formats:
                if isinstance(fmt, dict) and fmt.get("ext") == preferred_ext and fmt.get("url"):
                    return str(fmt["url"]), preferred_ext
    return None


def _http_get_text(url: str, timeout: float = 8.0) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="replace")


def fetch_youtube_subtitles(
    video_id: str,
    *,
    allow_manual: bool = True,
    allow_auto: bool = True,
) -> list[LyricLineSchema]:
    """Tầng 1: Lấy phụ đề có timestamp trực tiếp từ YouTube qua yt-dlp metadata."""
    if not YOUTUBE_ID_RE.match(video_id):
        return []

    probe_opts: dict[str, Any] = {
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "skip_download": True,
        "writesubtitles": allow_manual,
        "writeautomaticsub": allow_auto,
        "subtitleslangs": ["vi", "vi-VN", "en", "en-US"],
        "js_runtimes": {"node": {}},
    }
    url = f"https://www.youtube.com/watch?v={video_id}"
    try:
        with yt_dlp.YoutubeDL(probe_opts) as ydl:
            info = ydl.extract_info(url, download=False)
    except Exception:
        return []

    if not isinstance(info, dict):
        return []

    selected: tuple[str, str] | None = None
    if allow_manual:
        selected = _pick_subtitle_track(info.get("subtitles"))
    if selected is None and allow_auto:
        selected = _pick_subtitle_track(info.get("automatic_captions"))
    if selected is None:
        return []

    sub_url, ext = selected
    try:
        body = _http_get_text(sub_url, timeout=8.0)
    except Exception:
        return []

    if ext == "json3":
        try:
            return parse_json3(json.loads(body))
        except json.JSONDecodeError:
            return []
    return parse_vtt(body)


def fetch_lrclib_lyrics(
    title: str,
    artist: str | None = None,
    duration: float | None = None,
    custom_query: str | None = None,
) -> list[LyricLineSchema]:
    """Tầng 2: Tìm lời bài hát đồng bộ (.lrc) từ kho mở miễn phí LRCLIB."""
    queries = [custom_query.strip()] if custom_query and custom_query.strip() else clean_song_queries(title, artist)
    if not queries:
        return []

    best_lrc: str | None = None
    best_score = -1e9

    for q_idx, query in enumerate(queries):
        params = urllib.parse.urlencode({"q": query})
        url = f"{LRCLIB_SEARCH_URL}?{params}"
        try:
            raw = _http_get_text(url, timeout=8.0)
            items = json.loads(raw)
        except Exception:
            continue

        if not isinstance(items, list):
            continue

        for item in items:
            if not isinstance(item, dict):
                continue
            synced = item.get("syncedLyrics")
            if not isinstance(synced, str) or not synced.strip():
                continue

            # Chấm điểm ứng viên theo độ gần thời lượng + thứ tự query sạch nhất
            score = 100.0 - q_idx * 12.0
            item_dur = item.get("duration")
            if duration and isinstance(item_dur, (int, float)) and item_dur > 0:
                diff = abs(float(item_dur) - duration)
                # Rất ưu tiên bản trùng độ dài (<= 15s)
                score -= min(diff, 120.0) * 0.8

            track_name = str(item.get("trackName") or "").lower()
            if track_name and track_name in title.lower():
                score += 25.0

            if score > best_score:
                best_score = score
                best_lrc = synced

        # Nếu query đầu đã tìm thấy bản rất khớp độ dài thì dừng sớm cho nhanh
        if best_lrc and best_score >= 85.0:
            break

    if not best_lrc:
        return []
    return parse_lrc(best_lrc, duration=duration)


def shift_lyrics(
    lines: list[LyricLineSchema],
    offset_seconds: float,
    from_index: int = 0,
) -> list[LyricLineSchema]:
    """Dịch mốc thời gian lời bài hát (+ trễ hơn / - sớm hơn) kể từ dòng from_index trở về sau."""
    if abs(offset_seconds) < 1e-4:
        return lines
    shifted: list[LyricLineSchema] = []
    for idx, line in enumerate(lines):
        if idx < from_index:
            shifted.append(line)
            continue
        new_start = max(0.0, round(line.start + offset_seconds, 3))
        new_end = max(new_start + 0.3, round(line.end + offset_seconds, 3))
        new_words = [
            LyricWordSchema(
                start=max(0.0, round(w.start + offset_seconds, 3)),
                end=max(round(w.start + offset_seconds, 3) + 0.05, round(w.end + offset_seconds, 3)),
                text=w.text,
            )
            for w in line.words
        ]
        shifted.append(LyricLineSchema(start=new_start, end=new_end, text=line.text, words=new_words))
    return shifted


def _strip_vn_accents(text: str) -> str:
    """Chuyển tiếng Việt về không dấu chữ thường để so khớp bền vững trước lỗi dấu của Whisper."""
    lowered = text.lower().replace("đ", "d")
    decomposed = unicodedata.normalize("NFKD", lowered)
    no_marks = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    no_punct = re.sub(r"[^a-z0-9\s]", " ", no_marks)
    return re.sub(r"\s+", " ", no_punct).strip()


def _phonetic_vn_key(text: str) -> str:
    """Rút gọn thêm các phụ âm đầu hay bị Whisper nghe nhầm khi hát tiếng Việt (d/gi/r, s/x, tr/ch...)."""
    base = _strip_vn_accents(text)
    if not base:
        return ""
    out_words: list[str] = []
    for w in base.split():
        if w.startswith("ngh"):
            w = "ng" + w[3:]
        elif w.startswith("gh"):
            w = "g" + w[2:]
        elif w.startswith("gi"):
            w = "z" + w[2:]
        elif w.startswith(("d", "r")):
            w = "z" + w[1:]
        elif w.startswith("tr"):
            w = "ch" + w[2:]
        elif w.startswith("x"):
            w = "s" + w[1:]
        elif w.startswith(("k", "q")):
            w = "c" + w[1:]
        w = w.replace("y", "i")
        out_words.append(w)
    return " ".join(out_words)


def _line_similarity(whisper_text: str, clean_text: str) -> float:
    """Độ tương đồng kết hợp giữa chữ không dấu (55%) và ngữ âm tiếng Việt (45%)."""
    w_plain = _strip_vn_accents(whisper_text)
    c_plain = _strip_vn_accents(clean_text)
    if not w_plain or not c_plain:
        return 0.0
    r_plain = difflib.SequenceMatcher(None, w_plain, c_plain).ratio()
    r_phon = difflib.SequenceMatcher(None, _phonetic_vn_key(whisper_text), _phonetic_vn_key(clean_text)).ratio()
    return 0.55 * r_plain + 0.45 * r_phon


def _best_subphrase_match(whisper_text: str, clean_text: str) -> tuple[float, str]:
    """
    Khi 1 câu Whisper chỉ nghe được nửa câu dài của LRCLIB, tìm đúng nửa câu khớp nhất
    (hoặc trả về cả câu clean nếu độ dài tương đương).
    """
    full_score = _line_similarity(whisper_text, clean_text)
    w_words = whisper_text.strip().split()
    c_words = clean_text.strip().split()
    if len(c_words) <= len(w_words) + 3 or len(w_words) < 2:
        return full_score, clean_text

    # Thử các đoạn con liên tiếp của câu clean có độ dài xấp xỉ câu Whisper
    best_score = full_score
    best_text = clean_text
    min_len = max(2, len(w_words) - 2)
    max_len = min(len(c_words), len(w_words) + 3)
    for win in range(min_len, max_len + 1):
        for start in range(0, len(c_words) - win + 1):
            sub = " ".join(c_words[start : start + win])
            sc = _line_similarity(whisper_text, sub)
            if sc > best_score + 0.06:
                best_score = sc
                best_text = sub
    return best_score, best_text


def extract_clean_lines_from_text(raw_text: str) -> list[str]:
    """Trích danh sách dòng lời sạch từ lời thuần hoặc chuỗi .lrc."""
    lines: list[str] = []
    for raw in raw_text.splitlines():
        cleaned = LRC_TAG_RE.sub("", raw).strip()
        if re.match(r"^\[[a-z]{2,8}:.*\]$", cleaned, re.IGNORECASE):
            continue
        cleaned = _clean_caption_text(cleaned)
        if cleaned:
            lines.append(cleaned)
    return lines


def fetch_lrclib_plain_lines(
    title: str,
    artist: str | None = None,
    custom_query: str | None = None,
) -> list[str]:
    """
    Lấy danh sách câu lời chuẩn chính tả từ LRCLIB (chấp nhận cả plainLyrics lẫn syncedLyrics)
    để ghép chính tả chuẩn lên mốc thời gian thực tế của Whisper.
    """
    queries = (
        [custom_query.strip()]
        if custom_query and custom_query.strip()
        else clean_song_queries(title, artist)
    )
    if not queries:
        return []

    best_lines: list[str] = []
    best_score = -1e9

    for q_idx, query in enumerate(queries):
        params = urllib.parse.urlencode({"q": query})
        url = f"{LRCLIB_SEARCH_URL}?{params}"
        try:
            raw = _http_get_text(url, timeout=8.0)
            items = json.loads(raw)
        except Exception:
            continue

        if not isinstance(items, list):
            continue

        for item in items:
            if not isinstance(item, dict):
                continue
            source_text = item.get("syncedLyrics") or item.get("plainLyrics")
            if not isinstance(source_text, str) or not source_text.strip():
                continue

            extracted = extract_clean_lines_from_text(source_text)
            if len(extracted) < 4:
                continue

            score = 100.0 - q_idx * 12.0
            track_name = str(item.get("trackName") or "").lower()
            if track_name and track_name in title.lower():
                score += 25.0
            if item.get("syncedLyrics"):
                score += 5.0

            if score > best_score:
                best_score = score
                best_lines = extracted

        if best_lines and best_score >= 100.0:
            break

    return best_lines


def _collect_source_words(source_lines: list[LyricLineSchema]) -> list[LyricWordSchema]:
    """Lấy danh sách từng từ có mốc giờ từ các dòng Whisper (giữ nguyên khoảng nghỉ giữa các dòng)."""
    out: list[LyricWordSchema] = []
    for ln in source_lines:
        if ln.words:
            out.extend(ln.words)
            continue
        tokens = ln.text.strip().split()
        if not tokens:
            continue
        dur = max(0.2, ln.end - ln.start)
        step = dur / len(tokens)
        for idx, tok in enumerate(tokens):
            ws = round(ln.start + idx * step, 3)
            we = round(max(ws + 0.05, ln.start + (idx + 1) * step), 3)
            out.append(LyricWordSchema(start=ws, end=we, text=tok))
    return out


def _project_word_timestamps(
    source_lines: list[LyricLineSchema],
    clean_text: str,
) -> list[LyricWordSchema]:
    """
    Ánh xạ mốc thời gian từng từ của Whisper sang các từ chuẩn chính tả của LRCLIB
    bằng so khớp ngữ âm tuần tự (giữ nguyên khoảng nghỉ giữa câu và độ ngân của từ cuối!).
    """
    clean_tokens = clean_text.strip().split()
    if not clean_tokens:
        return []

    src_words = _collect_source_words(source_lines)
    if not src_words:
        return []

    if len(src_words) == len(clean_tokens):
        return [
            LyricWordSchema(start=sw.start, end=sw.end, text=ct)
            for sw, ct in zip(src_words, clean_tokens)
        ]

    src_keys = [_phonetic_vn_key(w.text) for w in src_words]
    clean_keys = [_phonetic_vn_key(t) for t in clean_tokens]
    matcher = difflib.SequenceMatcher(None, src_keys, clean_keys)

    projected: list[LyricWordSchema] = []
    m = len(src_words)

    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if j1 == j2:
            continue
        seg_tokens = clean_tokens[j1:j2]
        if tag == "equal" and (i2 - i1) == (j2 - j1):
            for k, tok in enumerate(seg_tokens):
                sw = src_words[i1 + k]
                projected.append(LyricWordSchema(start=sw.start, end=sw.end, text=tok))
        else:
            # Xác định khoảng thời gian [span_s, span_e] tương ứng của đoạn từ Whisper bị thay thế/chèn
            if i1 < i2:
                span_s = src_words[i1].start
                span_e = src_words[i2 - 1].end
            elif i1 > 0 and i1 < m:
                span_s = src_words[i1 - 1].end
                span_e = src_words[i1].start
            elif i1 == 0:
                span_s = src_words[0].start
                span_e = src_words[0].end
            else:
                span_s = src_words[-1].start
                span_e = src_words[-1].end

            if span_e <= span_s:
                span_e = span_s + 0.25 * len(seg_tokens)
            step = (span_e - span_s) / len(seg_tokens)
            for k, tok in enumerate(seg_tokens):
                ws = round(span_s + k * step, 3)
                we = round(max(ws + 0.05, span_s + (k + 1) * step), 3)
                projected.append(LyricWordSchema(start=ws, end=we, text=tok))

    return projected


def align_whisper_with_clean_lyrics(
    timed_lines: list[LyricLineSchema],
    clean_lines: list[str],
    min_similarity: float = 0.52,
) -> tuple[list[LyricLineSchema], int]:
    """
    Ghép lai: giữ nguyên mốc thời gian thực tế [start, end] từ Whisper AI,
    nhưng thay phần chữ bị nghe nhầm dấu bằng câu lời chuẩn chính tả (từ LRCLIB / người dùng dán).
    Hỗ trợ gộp 2–3 dòng Whisper bị tách lẻ khớp vào 1 câu lời chuẩn duy nhất.
    Trả về: (danh sách LyricLineSchema đã làm sạch, số câu đã khớp được).
    """
    if not timed_lines or not clean_lines:
        return timed_lines, 0

    def find_best_clean(
        text: str,
        last_idx: int | None,
        allow_subphrase: bool = True,
    ) -> tuple[float, int, str]:
        best_sc = 0.0
        best_idx = -1
        best_txt = text

        for idx, c_line in enumerate(clean_lines):
            if allow_subphrase:
                raw_sc, matched_txt = _best_subphrase_match(text, c_line)
            else:
                raw_sc, matched_txt = _line_similarity(text, c_line), c_line

            # Ưu tiên nhẹ thứ tự câu kế tiếp để giữ đúng mạch bài hát (vẫn cho phép nhảy về điệp khúc)
            seq_bonus = 0.0
            if last_idx is not None:
                if idx == last_idx + 1:
                    seq_bonus = 0.07
                elif idx == last_idx + 2:
                    seq_bonus = 0.03

            total_sc = raw_sc + seq_bonus
            if total_sc > best_sc:
                best_sc = total_sc
                best_idx = idx
                best_txt = matched_txt

        # Trả về raw similarity thực tế (không cộng bonus ảo vượt ngưỡng)
        actual_sc = _line_similarity(text, best_txt) if best_idx >= 0 else 0.0
        return actual_sc, best_idx, best_txt

    # Lưu thêm chỉ số dòng clean khớp được (None nếu chưa khớp) để chạy Pass 2 sửa câu kẹp giữa & điền câu thiếu
    aligned_records: list[tuple[LyricLineSchema, int | None, list[LyricLineSchema]]] = []
    matched_count = 0
    last_clean_idx: int | None = None
    i = 0
    n = len(timed_lines)

    while i < n:
        cur = timed_lines[i]
        sc1_full, idx1_full, txt1_full = find_best_clean(
            cur.text, last_clean_idx, allow_subphrase=False
        )
        sc1, idx1, txt1 = find_best_clean(cur.text, last_clean_idx, allow_subphrase=True)

        # Thử gộp 2 câu Whisper liên tiếp nếu chúng bị tách giữa 1 câu hát chuẩn
        # Chống "nuốt câu": không gộp nếu bản thân cur đã đủ từ & khớp trọn 1 câu riêng
        merged2_win = False
        sc2, idx2, txt2 = 0.0, -1, ""
        cur_word_count = len(cur.text.split())
        clean1_word_count = len(txt1_full.split()) if txt1_full else 1
        cur_is_complete_line = (
            sc1_full >= 0.68 and cur_word_count >= clean1_word_count * 0.78
        )

        if i + 1 < n and (timed_lines[i + 1].start - cur.end) <= 1.6:
            pair_text = f"{cur.text} {timed_lines[i + 1].text}"
            sc2, idx2, txt2 = find_best_clean(pair_text, last_clean_idx, allow_subphrase=False)
            pair_words = len(pair_text.split())
            clean2_words = len(txt2.split()) if txt2 else 1
            next_words = len(timed_lines[i + 1].text.split())
            is_short_orphan = next_words <= 2
            length_ok = pair_words <= clean2_words * 1.3 + 2
            orphan_completes_same_line = (
                is_short_orphan and idx2 == idx1_full and sc2 > sc1_full + 0.005
            )

            if (
                length_ok
                and (not cur_is_complete_line or orphan_completes_same_line)
                and sc2 >= min_similarity
                and (sc2 > sc1_full + 0.08 or orphan_completes_same_line)
            ):
                merged2_win = True

        # Thử gộp 3 câu Whisper liên tiếp nếu là câu dài bị cắt thành 3 mảnh ngắn (vẫn chống nuốt câu!)
        merged3_win = False
        sc3, idx3, txt3 = 0.0, -1, ""
        if (
            i + 2 < n
            and not cur_is_complete_line
            and (timed_lines[i + 1].start - cur.end) <= 1.5
            and (timed_lines[i + 2].start - timed_lines[i + 1].end) <= 1.5
        ):
            triple_text = f"{cur.text} {timed_lines[i + 1].text} {timed_lines[i + 2].text}"
            sc3, idx3, txt3 = find_best_clean(triple_text, last_clean_idx, allow_subphrase=False)
            triple_words = len(triple_text.split())
            clean3_words = len(txt3.split()) if txt3 else 1
            if (
                triple_words <= clean3_words * 1.25 + 2
                and sc3 >= min_similarity + 0.04
                and sc3 > max(sc1_full, sc2) + 0.08
            ):
                merged3_win = True

        if merged3_win:
            src_slice = [cur, timed_lines[i + 1], timed_lines[i + 2]]
            aligned_records.append(
                (
                    LyricLineSchema(
                        start=cur.start,
                        end=timed_lines[i + 2].end,
                        text=txt3,
                        words=_project_word_timestamps(src_slice, txt3),
                    ),
                    idx3,
                    src_slice,
                )
            )
            last_clean_idx = idx3
            matched_count += 1
            i += 3
        elif merged2_win:
            src_slice = [cur, timed_lines[i + 1]]
            aligned_records.append(
                (
                    LyricLineSchema(
                        start=cur.start,
                        end=timed_lines[i + 1].end,
                        text=txt2,
                        words=_project_word_timestamps(src_slice, txt2),
                    ),
                    idx2,
                    src_slice,
                )
            )
            last_clean_idx = idx2
            matched_count += 1
            i += 2
        elif sc1_full >= min_similarity and sc1_full >= sc1 - 0.04 and idx1_full >= 0:
            aligned_records.append(
                (
                    LyricLineSchema(
                        start=cur.start,
                        end=cur.end,
                        text=txt1_full,
                        words=_project_word_timestamps([cur], txt1_full),
                    ),
                    idx1_full,
                    [cur],
                )
            )
            last_clean_idx = idx1_full
            matched_count += 1
            i += 1
        elif sc1 >= min_similarity and idx1 >= 0:
            aligned_records.append(
                (
                    LyricLineSchema(
                        start=cur.start,
                        end=cur.end,
                        text=txt1,
                        words=_project_word_timestamps([cur], txt1),
                    ),
                    idx1,
                    [cur],
                )
            )
            last_clean_idx = idx1
            matched_count += 1
            i += 1
        else:
            aligned_records.append((cur, None, [cur]))
            i += 1

    # Pass 2A — Sửa câu bị Whisper nghe sai nặng khi nằm kẹp giữa (hoặc sát cạnh) các câu đã khớp chắc chắn
    num_rec = len(aligned_records)
    for k in range(num_rec):
        line_obj, c_idx, src_slice = aligned_records[k]
        if c_idx is not None:
            continue

        # Trường hợp 1: Kẹp chặt giữa clean[prev_c] và clean[next_c] với đúng số dòng bị sai (1 hoặc 2 dòng)
        prev_c = aligned_records[k - 1][1] if k > 0 else None
        next_c = aligned_records[k + 1][1] if k + 1 < num_rec else None
        if prev_c is not None and next_c is not None and next_c - prev_c == 2:
            target_c = prev_c + 1
            if 0 <= target_c < len(clean_lines):
                fixed_text = clean_lines[target_c]
                aligned_records[k] = (
                    LyricLineSchema(
                        start=line_obj.start,
                        end=line_obj.end,
                        text=fixed_text,
                        words=_project_word_timestamps(src_slice, fixed_text),
                    ),
                    target_c,
                    src_slice,
                )
                matched_count += 1
                continue

        # Trường hợp 2: Nằm ngay trước hoặc sau 1 câu đã khớp và có độ tương đồng ngữ âm >= 0.34
        neighbor_candidates: list[int] = []
        if prev_c is not None and prev_c + 1 < len(clean_lines):
            neighbor_candidates.append(prev_c + 1)
        if next_c is not None and next_c - 1 >= 0:
            neighbor_candidates.append(next_c - 1)
        for cand_c in neighbor_candidates:
            cand_text = clean_lines[cand_c]
            if _line_similarity(line_obj.text, cand_text) >= 0.34:
                aligned_records[k] = (
                    LyricLineSchema(
                        start=line_obj.start,
                        end=line_obj.end,
                        text=cand_text,
                        words=_project_word_timestamps(src_slice, cand_text),
                    ),
                    cand_c,
                    src_slice,
                )
                matched_count += 1
                break

    # Pass 2B — Tự điền 1 câu bị Whisper bỏ sót khi 2 dòng liên tiếp khớp clean[c] và clean[c+2]
    final_lines: list[LyricLineSchema] = []
    for k, (line_obj, c_idx, _src) in enumerate(aligned_records):
        if k + 1 < num_rec and c_idx is not None:
            next_line, next_c, _ = aligned_records[k + 1]
            if next_c is not None and next_c == c_idx + 2:
                missing_text = clean_lines[c_idx + 1]
                gap_between = next_line.start - line_obj.end
                span_total = next_line.start - line_obj.start

                # Chỉ tự điền khi khoảng thời gian giữa 2 câu đủ hợp lý (không phải đoạn gian tấu > 14s)
                if 1.0 <= span_total <= 14.0:
                    if gap_between >= 1.25:
                        # Câu bị thiếu nằm gọn trong khoảng trống Whisper bỏ qua
                        m_start = round(line_obj.end + 0.1, 3)
                        m_end = round(max(m_start + 0.5, next_line.start - 0.1), 3)
                        final_lines.append(line_obj)
                        final_lines.append(
                            LyricLineSchema(
                                start=m_start,
                                end=m_end,
                                text=missing_text,
                                words=_project_word_timestamps(
                                    [LyricLineSchema(start=m_start, end=m_end, text=missing_text)],
                                    missing_text,
                                ),
                            )
                        )
                        matched_count += 1
                        continue
                    elif span_total >= 2.2:
                        # Câu trước và câu bị thiếu nằm liền nhau trong span [line_obj.start .. next_line.start]
                        w1 = max(1, len(line_obj.text.split()))
                        w2 = max(1, len(missing_text.split()))
                        split_t = round(
                            line_obj.start + span_total * (w1 / (w1 + w2)),
                            3,
                        )
                        first_trimmed = LyricLineSchema(
                            start=line_obj.start,
                            end=max(line_obj.start + 0.4, split_t),
                            text=line_obj.text,
                            words=_project_word_timestamps(
                                [LyricLineSchema(start=line_obj.start, end=max(line_obj.start + 0.4, split_t), text=line_obj.text)],
                                line_obj.text,
                            ),
                        )
                        m_start = first_trimmed.end
                        m_end = round(max(m_start + 0.4, next_line.start - 0.08), 3)
                        final_lines.append(first_trimmed)
                        final_lines.append(
                            LyricLineSchema(
                                start=m_start,
                                end=m_end,
                                text=missing_text,
                                words=_project_word_timestamps(
                                    [LyricLineSchema(start=m_start, end=m_end, text=missing_text)],
                                    missing_text,
                                ),
                            )
                        )
                        matched_count += 1
                        continue

        final_lines.append(line_obj)

    return final_lines, matched_count


def fetch_lyrics_for_song(
    *,
    video_id: str,
    title: str,
    artist: str | None = None,
    duration: float | None = None,
    custom_query: str | None = None,
    source: Literal["auto", "youtube", "lrclib"] = "auto",
) -> tuple[list[LyricLineSchema], LyricsSource | None]:
    """
    Lấy lời đồng bộ theo chiến lược 3 mức:
    1. Phụ đề thủ công YouTube (khớp tuyệt đối thời gian bản thu/cover)
    2. Kho lời LRCLIB (chính tả tiếng Việt/Anh chuẩn 100%)
    3. Phụ đề tự động YouTube (fallback khi không có 2 nguồn trên)
    """
    if source == "lrclib" or (custom_query and custom_query.strip()):
        lrc_lines = fetch_lrclib_lyrics(
            title=title,
            artist=artist,
            duration=duration,
            custom_query=custom_query,
        )
        return (lrc_lines, "lrclib") if lrc_lines else ([], None)

    if source == "youtube":
        yt_lines = fetch_youtube_subtitles(video_id, allow_manual=True, allow_auto=True)
        return (yt_lines, "youtube") if yt_lines else ([], None)

    # Auto mode:
    # 1) Phụ đề thủ công YouTube
    manual_yt = fetch_youtube_subtitles(video_id, allow_manual=True, allow_auto=False)
    if len(manual_yt) >= 3:
        return manual_yt, "youtube"

    # 2) Kho lời đồng bộ LRCLIB
    lrc_lines = fetch_lrclib_lyrics(title=title, artist=artist, duration=duration)
    if len(lrc_lines) >= 3:
        return lrc_lines, "lrclib"

    # 3) Phụ đề tự động YouTube
    auto_yt = fetch_youtube_subtitles(video_id, allow_manual=False, allow_auto=True)
    if auto_yt:
        return auto_yt, "youtube"

    return [], None
