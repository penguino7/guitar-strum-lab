from __future__ import annotations

from fastapi import APIRouter, BackgroundTasks, File, HTTPException, UploadFile

from app.analysis.schemas import AnalyzeYoutubeRequest, JobStatusSchema
from app.analysis.service import analysis_job_service

router = APIRouter(prefix="/analysis", tags=["Analysis"])


@router.post("/youtube", response_model=JobStatusSchema)
def analyze_youtube(
    payload: AnalyzeYoutubeRequest,
    background_tasks: BackgroundTasks,
) -> JobStatusSchema:
    return analysis_job_service.start_youtube_job(
        query=payload.query,
        force_reanalyze=payload.force_reanalyze,
        background_tasks=background_tasks,
    )


@router.post("/upload", response_model=JobStatusSchema)
async def analyze_upload(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
) -> JobStatusSchema:
    file_bytes = await file.read()
    try:
        return analysis_job_service.start_upload_job(
            file_bytes=file_bytes,
            filename=file.filename or "uploaded_song.mp3",
            background_tasks=background_tasks,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/jobs/{job_id}", response_model=JobStatusSchema)
def get_job_status(job_id: str) -> JobStatusSchema:
    job = analysis_job_service.get_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Không tìm thấy tiến trình phân tích.")
    return job
