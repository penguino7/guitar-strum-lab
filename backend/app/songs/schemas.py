from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


def _to_camel(value: str) -> str:
    parts = value.split("_")
    return parts[0] + "".join(word.capitalize() for word in parts[1:])


class CamelModel(BaseModel):
    """Base Pydantic model tự động xuất JSON camelCase khớp 100% với frontend/src/types/song.ts."""

    model_config = ConfigDict(
        alias_generator=_to_camel,
        populate_by_name=True,
    )


TimeSignature = Literal["4/4", "3/4", "6/8"]
EnergyLevel = Literal["low", "medium", "high"]
SectionType = Literal["intro", "verse", "pre-chorus", "chorus", "bridge", "outro"]
LyricsSource = Literal["youtube", "lrclib", "whisper", "aligned", "custom"]
RhythmStyle = Literal[
    "ballad",
    "funk",
    "slow-rock",
    "blue",
    "disco",
    "bolero",
    "bossa-nova",
    "valse",
]


class LyricWordSchema(CamelModel):
    start: float = Field(..., ge=0.0, description="Thời điểm bắt đầu từ (giây)")
    end: float = Field(..., ge=0.0, description="Thời điểm kết thúc từ (giây)")
    text: str = Field(..., description="Từ đơn")


class LyricLineSchema(CamelModel):
    start: float = Field(..., ge=0.0, description="Thời điểm bắt đầu câu hát (giây)")
    end: float = Field(..., ge=0.0, description="Thời điểm kết thúc câu hát (giây)")
    text: str = Field(..., description="Nội dung câu hát")
    words: list[LyricWordSchema] = Field(
        default_factory=list,
        description="Mốc thời gian chính xác tới từng từ (từ Whisper) để đặt hợp âm rơi đúng chữ",
    )


class ChordEventSchema(CamelModel):
    beat: int = Field(..., ge=1, description="Vị trí phách trong ô nhịp (1-indexed)")
    chord: str = Field(..., description="Tên hợp âm cơ bản, vd: Ab, Cm, G, Em")


class BarSchema(CamelModel):
    bar_index: int = Field(..., ge=0)
    start: float = Field(..., ge=0.0)
    end: float = Field(..., ge=0.0)
    energy: EnergyLevel
    section: SectionType | None = None
    chords: list[ChordEventSchema]


class RhythmPredictionSchema(CamelModel):
    style: RhythmStyle
    confidence: float = Field(..., ge=0.0, le=1.0)
    reason: str | None = None


class AudioUrlsSchema(CamelModel):
    original: str | None = None
    vocals: str | None = None
    accompaniment: str | None = None


class SongAnalysisSchema(CamelModel):
    video_id: str
    title: str
    artist: str | None = None
    bpm: float
    time_signature: TimeSignature
    beats_per_bar: int
    key: str
    suggested_capo: int
    play_key: str
    suggested_rhythm: RhythmStyle
    rhythm_predictions: list[RhythmPredictionSchema] = Field(default_factory=list)
    beats: list[float] = Field(default_factory=list)
    bars: list[BarSchema] = Field(default_factory=list)
    lyrics: list[LyricLineSchema] = Field(default_factory=list)
    lyrics_source: LyricsSource | None = None
    audio_urls: AudioUrlsSchema | None = None
    analyzed_at: str | None = None
    processing_seconds: float | None = None


class FetchLyricsRequest(CamelModel):
    query: str | None = Field(default=None, description="Từ khóa tìm kiếm tùy chỉnh trên LRCLIB")
    source: Literal["auto", "youtube", "lrclib"] = Field(default="auto")


class UpdateLyricsRequest(CamelModel):
    raw_lrc: str | None = Field(default=None, description="Chuỗi lời định dạng .lrc hoặc lời thuần")
    offset_seconds: float = Field(default=0.0, description="Dịch thời gian lời bài hát (+/- giây)")
    from_index: int = Field(
        default=0,
        ge=0,
        description="Chỉ dịch từ dòng thứ from_index trở về sau (giữ nguyên các câu đã khớp phía trước)",
    )


class SongSummarySchema(CamelModel):
    video_id: str
    title: str
    artist: str | None = None
    bpm: float
    time_signature: TimeSignature
    key: str
    suggested_capo: int
    play_key: str
    suggested_rhythm: RhythmStyle
    total_bars: int
    analyzed_at: str | None = None
