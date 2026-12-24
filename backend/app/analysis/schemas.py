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


class JobStatusSchema(CamelModel):
    job_id: str
    status: JobStatus
    progress: int = Field(default=0, ge=0, le=100)
    message: str = ""
    video_id: str | None = None
    error: str | None = None
