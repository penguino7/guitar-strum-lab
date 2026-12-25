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
TabTechnique = Literal["pluck", "pinch", "strum-down", "strum-up"]
RightHandTechnique = Literal["pluck", "pinch", "strum-down", "strum-up", "slap"]
TabSource = Literal["guitar", "arrangement"]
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
    guitar: str | None = None


class TabNoteSchema(CamelModel):
    start: float = Field(..., ge=0.0, description="Thời điểm gảy nốt (giây)")
    end: float = Field(..., ge=0.0, description="Thời điểm kết thúc nốt (giây)")
    midi: int = Field(..., ge=24, le=108, description="Cao độ MIDI chuẩn (vd E2=40, E4=64)")
    string: int = Field(..., ge=1, le=6, description="Số dây đàn (1=e cao nhất, 6=E trầm nhất)")
    fret: int = Field(..., ge=0, le=24, description="Ngăn bấm theo dây chuẩn (0=dây buông)")
    velocity: float = Field(..., ge=0.0, le=1.0, description="Lực gảy trung bình (0..1)")
    onset_strength: float | None = Field(
        default=None,
        ge=0.0,
        le=1.0,
        description="Đỉnh kích hoạt onset ban đầu từ Basic Pitch (giúp phân biệt gảy mới vs đang ngân)",
    )
    bar_index: int = Field(..., ge=0, description="Chỉ số ô nhịp chứa nốt này")
    technique: TabTechnique = Field(
        default="pluck",
        description="Kỹ thuật tay phải suy luận: pluck, pinch, strum-down, strum-up",
    )


class SectionGrooveSchema(CamelModel):
    section: SectionType
    label: str = Field(..., description="Mô tả phong cách tay phải của đoạn nhạc")
    bar_count: int = Field(..., ge=1, description="Số ô nhịp đã gom để trích xuất mẫu ổn định")
    steps: list[str] = Field(..., description="Chuỗi động tác tay phải 16 bước (4/4) hoặc 12 bước (3/4, 6/8)")
    confidence: float = Field(..., ge=0.0, le=1.0, description="Độ rõ của groove so với nền")


class RightHandEventSchema(CamelModel):
    start: float = Field(..., ge=0.0, description="Thời điểm thực hiện động tác tay phải (giây)")
    end: float = Field(..., ge=0.0, description="Thời điểm kết thúc động tác (giây)")
    bar_index: int = Field(..., ge=0, description="Chỉ số ô nhịp chứa động tác")
    technique: RightHandTechnique = Field(
        ...,
        description="Kỹ thuật tay phải: pluck, pinch, strum-down, strum-up hoặc slap (đập chát)",
    )
    strings: list[int] = Field(
        default_factory=list,
        description="Các dây đàn cần gảy đồng thời (1=e cao nhất .. 6=E trầm nhất)",
    )
    frets: list[int] = Field(
        default_factory=list,
        description="Ngăn bấm tương ứng từng dây theo tông gốc Capo 0",
    )
    velocity: float = Field(..., ge=0.0, le=1.0, description="Lực đánh (0..1)")
    confidence: float = Field(
        default=0.75,
        ge=0.0,
        le=1.0,
        description="Độ tin cậy tổng hợp (CQT ΔE + Basic Pitch onset + lực đánh) để lọc 3 mức trên UI",
    )


class DiscoveredPatternSchema(CamelModel):
    id: str = Field(..., description="Mã mẫu: A, B, C...")
    name: str = Field(..., description="Tên mô tả kiểu rải/quạt phát hiện được")
    coverage_pct: int = Field(..., ge=0, le=100, description="Tỷ lệ % số ô nhịp trong bài dùng mẫu này")
    bar_indices: list[int] = Field(default_factory=list, description="Danh sách ô nhịp thuộc mẫu này")
    example_bar_index: int = Field(..., ge=0, description="Chỉ số ô Medoid đại diện chuẩn nhất để nghe thử từ guitar.mp3")
    common_sections: list[str] = Field(default_factory=list, description="Các đoạn nhạc thường gặp (vd Verse, Chorus)")
    core_steps: list[str] = Field(default_factory=list, description="Động tác cốt lõi (>=60% ô trong cụm)")
    variation_steps: list[str] = Field(default_factory=list, description="Động tác biến thể (35–60% ô trong cụm)")
    full_steps: list[str] = Field(default_factory=list, description="Mẫu đầy đủ gồm Core + Variation")
    step_frequencies: list[float] = Field(default_factory=list, description="Tần suất xuất hiện thật (0..1) của đúng động tác tại từng bước")
    variation_count: int = Field(default=0, ge=0, description="Số điểm biến tấu trong ô đại diện")
    avg_similarity: float = Field(default=0.7, ge=0.0, le=1.0, description="Độ gắn kết nội cụm (0..1)")
    step_strings: list[list[int]] = Field(
        default_factory=list,
        description="Tổ hợp dây thật (1..6) tại từng bước của ô đại diện (giữ nguyên dây bass khi móc đôi)",
    )
    variant_bar_indices: list[int] = Field(
        default_factory=list,
        description="2–3 ô nhịp biến thể thực tế trong cùng nhóm để người học nghe so sánh",
    )


class PickingDiscoverySchema(CamelModel):
    patterns: list[DiscoveredPatternSchema] = Field(default_factory=list)
    free_bar_indices: list[int] = Field(default_factory=list)
    free_pct: int = Field(default=0, ge=0, le=100)
    bar_pattern_map: dict[str, str] = Field(
        default_factory=dict,
        description="Bản đồ barIndex (string) -> 'A' | 'B' | 'C' | 'free'",
    )
    grid_steps: int = Field(default=16, description="Số bước/ô nhịp của các mẫu phát hiện (12 hoặc 16)")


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
    tab_notes: list[TabNoteSchema] = Field(default_factory=list)
    tab_source: TabSource | None = None
    section_grooves: list[SectionGrooveSchema] = Field(default_factory=list)
    right_hand_events: list[RightHandEventSchema] = Field(default_factory=list)
    picking_discovery: PickingDiscoverySchema | None = None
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
