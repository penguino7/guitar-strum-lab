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
from app.analysis.lyrics import (
    fetch_lrclib_plain_lines,
    fetch_lyrics_for_song,
)
from app.analysis.schemas import JobStatusSchema
from app.analysis.transcriber import (
    align_clean_lyrics_to_vocals,
    transcribe_vocals_to_lyrics,
)
from app.mir.pipeline import analyze_audio_file
from app.mir.separator import separate_vocals_and_accompaniment
from app.songs.schemas import AudioUrlsSchema, SongAnalysisSchema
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
        use_ai_gpu: bool = False,
    ) -> JobStatusSchema:
        job_id = uuid.uuid4().hex[:12]

        # Kiểm tra nhanh bộ nhớ đệm nếu dán thẳng link YouTube đã phân tích trước đó
        known_id = extract_youtube_id(query)
        existing = self.cache.get_song(known_id) if known_id else None
        has_ai_done = bool(
            existing
            and existing.audio_urls
            and existing.audio_urls.vocals
            and existing.lyrics_source == "whisper"
        )
        if existing is not None and not force_reanalyze and (not use_ai_gpu or has_ai_done):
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
        background_tasks.add_task(
            self._run_youtube_worker, job_id, query, force_reanalyze, use_ai_gpu
        )
        return job

    def _analyze_with_optional_gpu(
        self,
        job_id: str,
        *,
        audio_path,
        video_id: str,
        title: str,
        artist: str | None,
        use_ai_gpu: bool,
        run_demucs: bool = True,
        run_whisper: bool = True,
        force_separate: bool = False,
    ) -> SongAnalysisSchema:
        audio_urls = AudioUrlsSchema(original=f"/media/{video_id}/{audio_path.name}")
        mir_target = audio_path
        vocals_path = None

        if use_ai_gpu and run_demucs:
            sep = separate_vocals_and_accompaniment(
                audio_path=audio_path,
                output_dir=audio_path.parent,
                force=force_separate,
                on_progress=lambda pct, msg: self._update_job(
                    job_id, status="running", progress=min(48, pct), message=msg
                ),
            )
            vocals_path = sep.vocals_path
            mir_target = sep.accompaniment_path
            audio_urls = AudioUrlsSchema(
                original=f"/media/{video_id}/{audio_path.name}",
                vocals=f"/media/{video_id}/{sep.vocals_path.name}",
                accompaniment=f"/media/{video_id}/{sep.accompaniment_path.name}",
            )

        def map_mir_progress(pct: int, msg: str) -> None:
            scaled = 50 + int(pct * 0.30) if use_ai_gpu else min(94, pct)
            self._update_job(job_id, status="running", progress=scaled, message=msg)

        analysis = analyze_audio_file(
            audio_path=mir_target,
            video_id=video_id,
            title=title,
            artist=artist,
            audio_urls=audio_urls,
            on_progress=map_mir_progress,
        )

        # Lấy lời bài hát khi bật AI GPU:
        # Ưu tiên 1: AI Forced Alignment (stable-ts) ép thẳng lời chuẩn LRCLIB lên giọng hát vocals -> 0% sai chính tả!
        # Ưu tiên 2 (fallback khi bài không có trên LRCLIB hoặc cover khác cấu trúc): Whisper nghe trực tiếp + đối chiếu LRCLIB
        if use_ai_gpu and run_whisper:
            whisper_target = vocals_path or audio_path
            clean_ref: list[str] = []
            try:
                self._update_job(
                    job_id,
                    status="running",
                    progress=83,
                    message="Đang tìm lời chuẩn chính tả (LRCLIB) để căn khớp bằng AI GPU...",
                )
                clean_ref = fetch_lrclib_plain_lines(title=title, artist=artist)
            except Exception:
                clean_ref = []

            aligned_ok = False
            if clean_ref:
                self._update_job(
                    job_id,
                    status="running",
                    progress=87,
                    message=f"Đang chạy AI Forced Alignment ({len(clean_ref)} câu chuẩn) trên GPU...",
                )
                try:
                    fa_lines, fa_dev = align_clean_lyrics_to_vocals(
                        whisper_target,
                        clean_ref,
                        title=title,
                    )
                    if fa_lines:
                        analysis = analysis.model_copy(
                            update={"lyrics": fa_lines, "lyrics_source": "aligned"}
                        )
                        aligned_ok = True
                        self._update_job(
                            job_id,
                            status="running",
                            progress=96,
                            message=f"Đã căn khớp 100% chính tả ({len(fa_lines)} câu) bằng Forced Alignment ({fa_dev})!",
                        )
                except Exception:
                    aligned_ok = False

            if not aligned_ok:
                self._update_job(
                    job_id,
                    status="running",
                    progress=86,
                    message="Đang nghe giọng hát bằng AI Whisper trên GPU để khớp lời từng chữ...",
                )
                try:
                    whisper_lines, dev_label = transcribe_vocals_to_lyrics(
                        whisper_target,
                        title=title,
                    )
                    if whisper_lines:
                        analysis = analysis.model_copy(
                            update={"lyrics": whisper_lines, "lyrics_source": "whisper"}
                        )
                        self._update_job(
                            job_id,
                            status="running",
                            progress=96,
                            message=f"Đã khớp {len(whisper_lines)} câu lời bằng Whisper ({dev_label})!",
                        )
                except Exception as exc:
                    self._update_job(
                        job_id,
                        status="running",
                        progress=92,
                        message=f"Whisper lỗi nhẹ ({exc}), chuyển sang tìm YouTube/LRCLIB...",
                    )

        if not analysis.lyrics:
            self._update_job(
                job_id,
                status="running",
                progress=96,
                message="Đang tìm lời bài hát đồng bộ (YouTube / LRCLIB)...",
            )
            try:
                duration = analysis.bars[-1].end if analysis.bars else None
                lyrics, lyrics_source = fetch_lyrics_for_song(
                    video_id=video_id,
                    title=title,
                    artist=artist,
                    duration=duration,
                )
                if lyrics:
                    analysis = analysis.model_copy(
                        update={"lyrics": lyrics, "lyrics_source": lyrics_source}
                    )
            except Exception:
                pass

        return analysis

    def _run_youtube_worker(
        self, job_id: str, query: str, force_reanalyze: bool, use_ai_gpu: bool = False
    ) -> None:
        try:
            self._update_job(job_id, status="running", progress=10, message="Đang tìm & tải audio từ YouTube...")
            dl = download_youtube_audio(query, cache_root=self.cache.cache_dir)
            self._update_job(job_id, video_id=dl.video_id)

            existing = self.cache.get_song(dl.video_id)
            has_ai_done = bool(
                existing
                and existing.audio_urls
                and existing.audio_urls.vocals
                and existing.lyrics_source == "whisper"
            )
            if existing is not None and not force_reanalyze and (not use_ai_gpu or has_ai_done):
                self._update_job(
                    job_id,
                    status="done",
                    progress=100,
                    message="Bài hát đã có trong thư viện!",
                    video_id=dl.video_id,
                )
                return

            analysis = self._analyze_with_optional_gpu(
                job_id,
                audio_path=dl.audio_path,
                video_id=dl.video_id,
                title=dl.title,
                artist=dl.artist,
                use_ai_gpu=use_ai_gpu,
            )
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
        use_ai_gpu: bool = False,
    ) -> JobStatusSchema:
        dl = save_uploaded_audio(file_bytes, filename, cache_root=self.cache.cache_dir)
        job_id = uuid.uuid4().hex[:12]

        existing = self.cache.get_song(dl.video_id)
        if existing is not None and not use_ai_gpu:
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
        background_tasks.add_task(self._run_local_worker, job_id, dl, use_ai_gpu)
        return job

    def _run_local_worker(self, job_id: str, dl, use_ai_gpu: bool = False) -> None:
        try:
            analysis = self._analyze_with_optional_gpu(
                job_id,
                audio_path=dl.audio_path,
                video_id=dl.video_id,
                title=dl.title,
                artist=dl.artist,
                use_ai_gpu=use_ai_gpu,
            )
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
                message="Không thể phân tích file âm thanh này.",
                error=clean_err,
            )

    def start_ai_enhance_job(
        self,
        video_id: str,
        *,
        run_demucs: bool,
        run_whisper: bool,
        force_separate: bool,
        background_tasks: BackgroundTasks,
    ) -> JobStatusSchema:
        """Nâng cấp 1 bài đã có sẵn trong cache bằng Demucs GPU + MIR sạch + faster-whisper GPU."""
        song = self.cache.get_song(video_id)
        if song is None:
            raise ValueError("Không tìm thấy bài hát trong thư viện.")

        song_dir = self.cache.get_song_dir(video_id)
        original_path = song_dir / "original.mp3"
        if not original_path.is_file():
            # Fallback cho file upload chưa convert sang mp3
            candidates = [p for p in song_dir.glob("source.*") if p.is_file()]
            if not candidates:
                raise ValueError("Không tìm thấy file âm thanh gốc của bài hát để tách giọng.")
            original_path = candidates[0]

        job_id = uuid.uuid4().hex[:12]
        job = JobStatusSchema(
            job_id=job_id,
            status="queued",
            progress=5,
            message="Chuẩn bị chạy tách giọng Demucs & nhận lời Whisper trên GPU...",
            video_id=video_id,
        )
        self._set_job(job)
        background_tasks.add_task(
            self._run_ai_enhance_worker,
            job_id,
            song,
            original_path,
            run_demucs,
            run_whisper,
            force_separate,
        )
        return job

    def _run_ai_enhance_worker(
        self,
        job_id: str,
        song: SongAnalysisSchema,
        original_path,
        run_demucs: bool,
        run_whisper: bool,
        force_separate: bool,
    ) -> None:
        try:
            updated = self._analyze_with_optional_gpu(
                job_id,
                audio_path=original_path,
                video_id=song.video_id,
                title=song.title,
                artist=song.artist,
                use_ai_gpu=True,
                run_demucs=run_demucs,
                run_whisper=run_whisper,
                force_separate=force_separate,
            )
            # Nếu không chạy Whisper mà bài cũ đã có lời thì giữ lại lời cũ
            if not run_whisper and not updated.lyrics and song.lyrics:
                updated = updated.model_copy(
                    update={"lyrics": song.lyrics, "lyrics_source": song.lyrics_source}
                )
            self.cache.save_song(updated)
            self._update_job(
                job_id,
                status="done",
                progress=100,
                message="Tách giọng & khớp lời bằng AI GPU hoàn tất!",
                video_id=song.video_id,
            )
        except Exception as exc:
            clean_err = ANSI_RE.sub("", str(exc)).strip()
            self._update_job(
                job_id,
                status="error",
                progress=0,
                message="Phân tích AI GPU gặp lỗi.",
                error=clean_err,
            )


analysis_job_service = AnalysisJobService()
