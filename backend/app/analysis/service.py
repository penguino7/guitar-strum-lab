from __future__ import annotations

import re
import threading
import uuid

from fastapi import BackgroundTasks

ANSI_RE = re.compile(r"\x1b\[[0-9;]*m")

from app.analysis.downloader import (
    download_youtube_audio,
    extract_youtube_id,
    save_uploaded_audio,
)
from app.analysis.lyrics import fetch_lyrics_for_song
from app.analysis.schemas import JobStatusSchema
from app.mir.pipeline import analyze_audio_file
from app.songs.schemas import AudioUrlsSchema
from app.songs.service import SongCacheService, song_cache_service


class AnalysisJobService:
    """Điều phối job chạy nền (tải nhạc -> phân tích MIR -> lưu cache) và theo dõi tiến độ polling."""

    def __init__(self, cache_service: SongCacheService | None = None) -> None:
        self.cache = cache_service or song_cache_service
        self._jobs: dict[str, JobStatusSchema] = {}
        self._lock = threading.Lock()

    def _set_job(self, job: JobStatusSchema) -> None:
        with self._lock:
            self._jobs[job.job_id] = job

    def _update_job(
        self,
        job_id: str,
        *,
        status: str | None = None,
        progress: int | None = None,
        message: str | None = None,
        video_id: str | None = None,
        error: str | None = None,
    ) -> None:
        with self._lock:
            current = self._jobs.get(job_id)
            if not current:
                return
            data = current.model_dump()
            if status is not None:
                data["status"] = status
            if progress is not None:
                data["progress"] = progress
            if message is not None:
                data["message"] = message
            if video_id is not None:
                data["video_id"] = video_id
            if error is not None:
                data["error"] = error
            self._jobs[job_id] = JobStatusSchema(**data)

    def get_job(self, job_id: str) -> JobStatusSchema | None:
        with self._lock:
            return self._jobs.get(job_id)

    def start_youtube_job(
        self,
        query: str,
        force_reanalyze: bool,
        background_tasks: BackgroundTasks,
    ) -> JobStatusSchema:
        job_id = uuid.uuid4().hex[:12]

        # Kiểm tra nhanh bộ nhớ đệm nếu dán thẳng link YouTube đã phân tích trước đó
        known_id = extract_youtube_id(query)
        if known_id and not force_reanalyze and self.cache.get_song(known_id) is not None:
            done_job = JobStatusSchema(
                job_id=job_id,
                status="done",
                progress=100,
                message="Đã lấy kết quả từ bộ nhớ đệm!",
                video_id=known_id,
            )
            self._set_job(done_job)
            return done_job

        job = JobStatusSchema(
            job_id=job_id,
            status="queued",
            progress=5,
            message="Đã nhận yêu cầu, đang chuẩn bị tải âm thanh...",
            video_id=known_id,
        )
        self._set_job(job)
        background_tasks.add_task(self._run_youtube_worker, job_id, query, force_reanalyze)
        return job

    def _run_youtube_worker(self, job_id: str, query: str, force_reanalyze: bool) -> None:
        try:
            self._update_job(job_id, status="running", progress=10, message="Đang tìm & tải audio từ YouTube...")
            dl = download_youtube_audio(query, cache_root=self.cache.cache_dir)
            self._update_job(job_id, video_id=dl.video_id)

            if not force_reanalyze and self.cache.get_song(dl.video_id) is not None:
                self._update_job(
                    job_id,
                    status="done",
                    progress=100,
                    message="Bài hát đã có trong thư viện!",
                    video_id=dl.video_id,
                )
                return

            analysis = analyze_audio_file(
                audio_path=dl.audio_path,
                video_id=dl.video_id,
                title=dl.title,
                artist=dl.artist,
                audio_urls=AudioUrlsSchema(
                    original=f"/media/{dl.video_id}/{dl.audio_path.name}",
                ),
                on_progress=lambda pct, msg: self._update_job(
                    job_id, status="running", progress=min(94, pct), message=msg
                ),
            )
            self._update_job(
                job_id,
                status="running",
                progress=96,
                message="Đang tìm lời bài hát đồng bộ (YouTube / LRCLIB)...",
            )
            try:
                duration = analysis.bars[-1].end if analysis.bars else None
                lyrics, lyrics_source = fetch_lyrics_for_song(
                    video_id=dl.video_id,
                    title=dl.title,
                    artist=dl.artist,
                    duration=duration,
                )
                if lyrics:
                    analysis = analysis.model_copy(
                        update={"lyrics": lyrics, "lyrics_source": lyrics_source}
                    )
            except Exception:
                pass

            self.cache.save_song(analysis)
            self._update_job(
                job_id,
                status="done",
                progress=100,
                message="Phân tích hoàn tất!",
                video_id=dl.video_id,
            )
        except Exception as exc:
            clean_err = ANSI_RE.sub("", str(exc)).strip()
            self._update_job(
                job_id,
                status="error",
                progress=0,
                message="Có lỗi xảy ra khi phân tích bài hát.",
                error=clean_err,
            )

    def start_upload_job(
        self,
        file_bytes: bytes,
        filename: str,
        background_tasks: BackgroundTasks,
    ) -> JobStatusSchema:
        dl = save_uploaded_audio(file_bytes, filename, cache_root=self.cache.cache_dir)
        job_id = uuid.uuid4().hex[:12]

        if self.cache.get_song(dl.video_id) is not None:
            done_job = JobStatusSchema(
                job_id=job_id,
                status="done",
                progress=100,
                message="File nhạc này đã từng được phân tích!",
                video_id=dl.video_id,
            )
            self._set_job(done_job)
            return done_job

        job = JobStatusSchema(
            job_id=job_id,
            status="queued",
            progress=15,
            message="Đã nhận file nhạc, chuẩn bị phân tích...",
            video_id=dl.video_id,
        )
        self._set_job(job)
        background_tasks.add_task(self._run_local_worker, job_id, dl)
        return job

    def _run_local_worker(self, job_id: str, dl) -> None:
        try:
            analysis = analyze_audio_file(
                audio_path=dl.audio_path,
                video_id=dl.video_id,
                title=dl.title,
                artist=dl.artist,
                audio_urls=AudioUrlsSchema(
                    original=f"/media/{dl.video_id}/{dl.audio_path.name}",
                ),
                on_progress=lambda pct, msg: self._update_job(
                    job_id, status="running", progress=min(94, pct), message=msg
                ),
            )
            self._update_job(
                job_id,
                status="running",
                progress=96,
                message="Đang tìm lời bài hát đồng bộ (YouTube / LRCLIB)...",
            )
            try:
                duration = analysis.bars[-1].end if analysis.bars else None
                lyrics, lyrics_source = fetch_lyrics_for_song(
                    video_id=dl.video_id,
                    title=dl.title,
                    artist=dl.artist,
                    duration=duration,
                )
                if lyrics:
                    analysis = analysis.model_copy(
                        update={"lyrics": lyrics, "lyrics_source": lyrics_source}
                    )
            except Exception:
                pass

            self.cache.save_song(analysis)
            self._update_job(
                job_id,
                status="done",
                progress=100,
                message="Phân tích hoàn tất!",
                video_id=dl.video_id,
            )
        except Exception as exc:
            self._update_job(
                job_id,
                status="error",
                progress=0,
                message="Không thể phân tích file âm thanh này.",
                error=str(exc),
            )


analysis_job_service = AnalysisJobService()
