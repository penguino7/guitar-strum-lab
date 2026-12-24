from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, HTTPException, Query

from app.analysis.lyrics import (
    align_whisper_with_clean_lyrics,
    extract_clean_lines_from_text,
    fetch_lyrics_for_song,
    parse_lrc,
    shift_lyrics,
)
from app.songs.schemas import (
    FetchLyricsRequest,
    SongAnalysisSchema,
    SongSummarySchema,
    UpdateLyricsRequest,
)
from app.songs.service import song_cache_service

router = APIRouter(prefix="/songs", tags=["Songs"])


@router.get("", response_model=list[SongSummarySchema])
def list_songs(
    q: str | None = Query(default=None, description="Tìm theo tên bài, ca sĩ, tông hoặc điệu"),
    sort: Literal["newest", "title", "key", "rhythm"] = Query(default="newest"),
) -> list[SongSummarySchema]:
    return song_cache_service.list_songs(query=q, sort_by=sort)


@router.get("/{video_id}", response_model=SongAnalysisSchema)
def get_song(video_id: str) -> SongAnalysisSchema:
    song = song_cache_service.get_song(video_id)
    if song is None:
        raise HTTPException(status_code=404, detail="Không tìm thấy bài hát trong bộ nhớ đệm.")
    return song


@router.post("/{video_id}/lyrics/fetch", response_model=SongAnalysisSchema)
def fetch_song_lyrics(video_id: str, payload: FetchLyricsRequest) -> SongAnalysisSchema:
    """Tải (hoặc tìm lại) lời bài hát đồng bộ cho bài đã phân tích mà không cần chạy lại MIR."""
    song = song_cache_service.get_song(video_id)
    if song is None:
        raise HTTPException(status_code=404, detail="Không tìm thấy bài hát trong bộ nhớ đệm.")

    duration = song.bars[-1].end if song.bars else None
    lyrics, source = fetch_lyrics_for_song(
        video_id=song.video_id,
        title=song.title,
        artist=song.artist,
        duration=duration,
        custom_query=payload.query,
        source=payload.source,
    )
    if not lyrics:
        raise HTTPException(
            status_code=404,
            detail="Chưa tìm thấy lời đồng bộ trên YouTube hoặc LRCLIB. Bạn có thể thử gõ tên bài gọn hơn hoặc dán lời .lrc.",
        )

    updated = song.model_copy(update={"lyrics": lyrics, "lyrics_source": source})
    song_cache_service.save_song(updated)
    return updated


@router.put("/{video_id}/lyrics", response_model=SongAnalysisSchema)
def update_song_lyrics(video_id: str, payload: UpdateLyricsRequest) -> SongAnalysisSchema:
    """Dán lời .lrc tùy chỉnh hoặc dịch mốc thời gian (+/- giây) cho lời hiện tại."""
    song = song_cache_service.get_song(video_id)
    if song is None:
        raise HTTPException(status_code=404, detail="Không tìm thấy bài hát trong bộ nhớ đệm.")

    duration = song.bars[-1].end if song.bars else None
    if payload.raw_lrc is not None:
        parsed = parse_lrc(payload.raw_lrc, duration=duration)
        if parsed:
            next_lyrics = shift_lyrics(parsed, payload.offset_seconds, from_index=payload.from_index)
            next_source = "custom"
        elif song.lyrics:
            # Người dùng dán lời thuần (không cần mốc [mm:ss]) -> tự ghép lên mốc thời gian hiện tại (vd Whisper)
            plain_lines = extract_clean_lines_from_text(payload.raw_lrc)
            if not plain_lines:
                raise HTTPException(status_code=400, detail="Nội dung lời bài hát đang trống.")
            aligned, matched_n = align_whisper_with_clean_lyrics(song.lyrics, plain_lines)
            if matched_n == 0:
                raise HTTPException(
                    status_code=400,
                    detail="Lời thuần bạn dán không khớp với lời đang có. Hãy kiểm tra đúng tên bài hoặc dán định dạng .lrc.",
                )
            next_lyrics = shift_lyrics(aligned, payload.offset_seconds, from_index=payload.from_index)
            next_source = song.lyrics_source or "custom"
        else:
            raise HTTPException(
                status_code=400,
                detail="Bài hát chưa có mốc thời gian từ Whisper. Hãy chạy AI GPU trước hoặc dán lời định dạng .lrc (vd: [00:15.20] Câu hát...).",
            )
    else:
        next_lyrics = shift_lyrics(song.lyrics, payload.offset_seconds, from_index=payload.from_index)
        next_source = song.lyrics_source

    updated = song.model_copy(update={"lyrics": next_lyrics, "lyrics_source": next_source})
    song_cache_service.save_song(updated)
    return updated
