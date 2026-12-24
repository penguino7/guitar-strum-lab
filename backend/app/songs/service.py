from __future__ import annotations

import json
import re
from pathlib import Path

from app.core.config import settings
from app.songs.schemas import SongAnalysisSchema, SongSummarySchema

SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{3,64}$")


def sanitize_video_id(video_id: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_-]", "_", video_id.strip())[:64]
    if not cleaned or not SAFE_ID_RE.match(cleaned):
        raise ValueError(f"Mã bài hát không hợp lệ: {video_id!r}")
    return cleaned


class SongCacheService:
    """Quản lý lưu trữ và truy vấn kết quả phân tích bài hát trong storage/cache/{video_id}/."""

    def __init__(self, cache_dir: Path | None = None) -> None:
        self.cache_dir = cache_dir or settings.CACHE_DIR
        self.cache_dir.mkdir(parents=True, exist_ok=True)

    def get_song_dir(self, video_id: str) -> Path:
        safe_id = sanitize_video_id(video_id)
        song_dir = self.cache_dir / safe_id
        song_dir.mkdir(parents=True, exist_ok=True)
        return song_dir

    def get_analysis_path(self, video_id: str) -> Path:
        safe_id = sanitize_video_id(video_id)
        return self.cache_dir / safe_id / "analysis.json"

    def save_song(self, analysis: SongAnalysisSchema) -> Path:
        path = self.get_analysis_path(analysis.video_id)
        path.parent.mkdir(parents=True, exist_ok=True)
        payload = analysis.model_dump(by_alias=True, mode="json")
        path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        return path

    def get_song(self, video_id: str) -> SongAnalysisSchema | None:
        try:
            path = self.get_analysis_path(video_id)
        except ValueError:
            return None
        if not path.exists():
            return None
        raw = json.loads(path.read_text(encoding="utf-8"))
        return SongAnalysisSchema.model_validate(raw)

    def list_songs(
        self,
        query: str | None = None,
        sort_by: str = "newest",
    ) -> list[SongSummarySchema]:
        summaries: list[SongSummarySchema] = []
        if not self.cache_dir.exists():
            return summaries

        q_lower = query.strip().lower() if query else ""

        for analysis_file in self.cache_dir.glob("*/analysis.json"):
            try:
                raw = json.loads(analysis_file.read_text(encoding="utf-8"))
                song = SongAnalysisSchema.model_validate(raw)
            except Exception:
                continue

            if q_lower:
                haystack = f"{song.title} {song.artist or ''} {song.key} {song.suggested_rhythm}".lower()
                if q_lower not in haystack:
                    continue

            summaries.append(
                SongSummarySchema(
                    video_id=song.video_id,
                    title=song.title,
                    artist=song.artist,
                    bpm=song.bpm,
                    time_signature=song.time_signature,
                    key=song.key,
                    suggested_capo=song.suggested_capo,
                    play_key=song.play_key,
                    suggested_rhythm=song.suggested_rhythm,
                    total_bars=len(song.bars),
                    analyzed_at=song.analyzed_at,
                )
            )

        if sort_by == "title":
            summaries.sort(key=lambda s: s.title.lower())
        elif sort_by == "key":
            summaries.sort(key=lambda s: s.key)
        elif sort_by == "rhythm":
            summaries.sort(key=lambda s: s.suggested_rhythm)
        else:
            # Mặc định: mới phân tích nhất lên đầu
            summaries.sort(key=lambda s: s.analyzed_at or "", reverse=True)

        return summaries


song_cache_service = SongCacheService()
