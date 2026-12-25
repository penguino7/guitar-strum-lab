from __future__ import annotations

from typing import Literal

from pydantic import Field

from app.songs.schemas import CamelModel

JobStatus = Literal["queued", "running", "done", "error"]


class AnalyzeYoutubeRequest(CamelModel):
    query: str = Field(
        ...,
        min_length=2,
        max_length=300,
        description="Link YouTube hoặc tên bài hát cần tìm và phân tích",
    )
    force_reanalyze: bool = Field(default=False, description="Bỏ qua cache và phân tích lại")
    use_ai_gpu: bool = Field(
        default=False,
        description="Chạy tách giọng Demucs + nghe lời faster-whisper trên GPU",
    )


class AiEnhanceRequest(CamelModel):
    run_demucs: bool = Field(default=True, description="Tách giọng, nhạc nền & tiếng guitar bằng Demucs 6-stem GPU")
    run_whisper: bool = Field(default=True, description="Căn lời khớp từng chữ bằng Forced Alignment / Whisper GPU")
    run_tab: bool = Field(default=True, description="Bóc tab 6 dây chi tiết (Intro/Đệm/Solo) từ track guitar")
    force_separate: bool = Field(default=False, description="Bắt buộc tách lại các track vocals/no_vocals/guitar")


class AiCapabilitiesSchema(CamelModel):
    cuda_available: bool
    device_name: str
    demucs_available: bool
    whisper_available: bool
    basic_pitch_available: bool = False


class JobStatusSchema(CamelModel):
    job_id: str
    status: JobStatus
    progress: int = Field(default=0, ge=0, le=100)
    message: str = ""
    video_id: str | None = None
    error: str | None = None
