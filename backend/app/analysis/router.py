from __future__ import annotations

from fastapi import APIRouter, BackgroundTasks, File, Form, HTTPException, UploadFile

from app.analysis.schemas import (
    AiCapabilitiesSchema,
    AiEnhanceRequest,
    AnalyzeYoutubeRequest,
    JobStatusSchema,
)
from app.analysis.service import analysis_job_service
from app.mir.separator import get_ai_capabilities

router = APIRouter(prefix="/analysis", tags=["Analysis"])


@router.get("/ai-status", response_model=AiCapabilitiesSchema)
def get_ai_status() -> AiCapabilitiesSchema:
    caps = get_ai_capabilities()
    return AiCapabilitiesSchema(
        cuda_available=bool(caps["cudaAvailable"]),
        device_name=str(caps["deviceName"]),
        demucs_available=bool(caps["demucsAvailable"]),
        whisper_available=bool(caps["whisperAvailable"]),
        basic_pitch_available=bool(caps.get("basicPitchAvailable", False)),
    )


@router.post("/youtube", response_model=JobStatusSchema)
def analyze_youtube(
    payload: AnalyzeYoutubeRequest,
    background_tasks: BackgroundTasks,
) -> JobStatusSchema:
    return analysis_job_service.start_youtube_job(
        query=payload.query,
        force_reanalyze=payload.force_reanalyze,
        background_tasks=background_tasks,
        use_ai_gpu=payload.use_ai_gpu,
    )


@router.post("/upload", response_model=JobStatusSchema)
async def analyze_upload(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    use_ai_gpu: bool = Form(default=False),
) -> JobStatusSchema:
    file_bytes = await file.read()
    try:
        return analysis_job_service.start_upload_job(
            file_bytes=file_bytes,
            filename=file.filename or "uploaded_song.mp3",
            background_tasks=background_tasks,
            use_ai_gpu=use_ai_gpu,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/songs/{video_id}/ai-enhance", response_model=JobStatusSchema)
def enhance_song_with_ai(
    video_id: str,
    payload: AiEnhanceRequest,
    background_tasks: BackgroundTasks,
) -> JobStatusSchema:
    try:
        return analysis_job_service.start_ai_enhance_job(
            video_id=video_id,
            run_demucs=payload.run_demucs,
            run_whisper=payload.run_whisper,
            run_tab=payload.run_tab,
            force_separate=payload.force_separate,
            background_tasks=background_tasks,
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.get("/jobs/{job_id}", response_model=JobStatusSchema)
def get_job_status(job_id: str) -> JobStatusSchema:
    job = analysis_job_service.get_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Không tìm thấy tiến trình phân tích.")
    return job
