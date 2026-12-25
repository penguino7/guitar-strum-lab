from __future__ import annotations

import html
import json
import re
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
