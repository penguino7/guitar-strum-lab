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
from app.mir.picking_discovery import discover_picking_patterns
from app.mir.pipeline import analyze_audio_file
from app.mir.right_hand_groove import extract_section_grooves
from app.mir.separator import separate_vocals_and_accompaniment
from app.mir.smart_rhythm_matcher import match_smart_guitar_patterns
from app.mir.tab_transcriber import build_right_hand_events, transcribe_guitar_tab
from app.songs.schemas import (
    AudioUrlsSchema,
    DiscoveredPatternSchema,
    PickingDiscoverySchema,
    SectionGrooveSchema,
    SongAnalysisSchema,
)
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
            and existing.audio_urls.guitar
            and existing.lyrics_source in {"whisper", "aligned"}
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
        run_tab: bool = True,
        force_separate: bool = False,
    ) -> SongAnalysisSchema:
        audio_urls = AudioUrlsSchema(original=f"/media/{video_id}/{audio_path.name}")
        mir_target = audio_path
        vocals_path = None
        guitar_path = None

        if use_ai_gpu and run_demucs:
            sep = separate_vocals_and_accompaniment(
                audio_path=audio_path,
                output_dir=audio_path.parent,
                force=force_separate,
                on_progress=lambda pct, msg: self._update_job(
                    job_id, status="running", progress=min(45, pct), message=msg
                ),
            )
            vocals_path = sep.vocals_path
            mir_target = sep.accompaniment_path
            guitar_path = sep.guitar_path
            audio_urls = AudioUrlsSchema(
                original=f"/media/{video_id}/{audio_path.name}",
                vocals=f"/media/{video_id}/{sep.vocals_path.name}",
                accompaniment=f"/media/{video_id}/{sep.accompaniment_path.name}",
                guitar=f"/media/{video_id}/{sep.guitar_path.name}" if sep.guitar_path else None,
            )
        elif use_ai_gpu:
            # Nếu tắt tách lại Demucs nhưng đã có file stem sẵn trong thư mục bài hát thì tận dụng lại
            song_dir = audio_path.parent
            cached_vocals = song_dir / "vocals.mp3"
            cached_accomp = song_dir / "no_vocals.mp3"
            cached_guitar = song_dir / "guitar.mp3"
            if cached_vocals.is_file() and cached_vocals.stat().st_size > 0:
                vocals_path = cached_vocals
            if cached_accomp.is_file() and cached_accomp.stat().st_size > 0:
                mir_target = cached_accomp
            if cached_guitar.is_file() and cached_guitar.stat().st_size > 0:
                guitar_path = cached_guitar
            audio_urls = AudioUrlsSchema(
                original=f"/media/{video_id}/{audio_path.name}",
                vocals=f"/media/{video_id}/vocals.mp3" if vocals_path else None,
                accompaniment=f"/media/{video_id}/no_vocals.mp3" if mir_target != audio_path else None,
                guitar=f"/media/{video_id}/guitar.mp3" if guitar_path else None,
            )

        def map_mir_progress(pct: int, msg: str) -> None:
            scaled = 46 + int(pct * 0.24) if use_ai_gpu else min(94, pct)
            self._update_job(job_id, status="running", progress=scaled, message=msg)

        analysis = analyze_audio_file(
            audio_path=mir_target,
            video_id=video_id,
            title=title,
            artist=artist,
            audio_urls=audio_urls,
            on_progress=map_mir_progress,
        )

        # Bóc tab 6 dây chi tiết bằng Basic Pitch ONNX + Viterbi trên track guitar.mp3 (không tốn VRAM GPU)
        if use_ai_gpu and run_tab:
            self._update_job(
                job_id,
                status="running",
                progress=73,
                message="Đang bóc tab 6 dây chi tiết (Intro / Đệm / Solo) bằng AI Basic Pitch + Viterbi...",
            )
            try:
                tab_notes, tab_source = transcribe_guitar_tab(
                    guitar_path=guitar_path,
                    accompaniment_path=mir_target,
                    bars=analysis.bars,
                    capo=0,
                    prefer_capo=analysis.suggested_capo,
                )
                if tab_notes:
                    update_fields: dict[str, object] = {
                        "tab_notes": tab_notes,
                        "tab_source": tab_source,
                    }
                    # Xây danh sách động tác tay phải gom gọn (kèm đập chát slap từ guitar.mp3) cho Follow Along 6 dây
                    rh_events = []
                    try:
                        rh_events = build_right_hand_events(
                            tab_notes,
                            analysis.bars,
                            guitar_path=guitar_path if tab_source == "guitar" else None,
                        )
                        if rh_events:
                            update_fields["right_hand_events"] = rh_events
                    except Exception:
                        pass

                    # Smart Rhythm Matcher (Hướng 1): khớp 1–3 mẫu đệm Guitar chuẩn nhạc lý (đủ nốt, chắc phách 1)
                    # theo đường bao nhịp điệu + cao trào thực tế + tín hiệu quạt từ Klangio CRNN
                    try:
                        rhythm_audio = guitar_path if (tab_source == "guitar" and guitar_path is not None) else mir_target
                        disc, matched_grooves = match_smart_guitar_patterns(
                            analysis.bars,
                            audio_path=rhythm_audio,
                            right_hand_events=rh_events,
                            tab_notes=tab_notes,
                            bpm=analysis.bpm,
                            time_signature=analysis.time_signature,
                            suggested_rhythm=analysis.suggested_rhythm,
                            has_guitar_klangio=(tab_source == "guitar" and guitar_path is not None),
                        )
                        if disc.patterns:
                            update_fields["picking_discovery"] = PickingDiscoverySchema(
                                patterns=[
                                    DiscoveredPatternSchema(
                                        id=p.id,
                                        name=p.name,
                                        coverage_pct=p.coverage_pct,
                                        bar_indices=p.bar_indices,
                                        example_bar_index=p.example_bar_index,
                                        common_sections=p.common_sections,
                                        core_steps=p.core_steps,
                                        variation_steps=p.variation_steps,
                                        full_steps=p.full_steps,
                                        step_frequencies=p.step_frequencies,
                                        variation_count=p.variation_count,
                                        avg_similarity=p.avg_similarity,
                                        step_strings=p.step_strings,
                                        variant_bar_indices=p.variant_bar_indices,
                                    )
                                    for p in disc.patterns
                                ],
                                free_bar_indices=disc.free_bar_indices,
                                free_pct=disc.free_pct,
                                bar_pattern_map={
                                    str(bi): label for bi, label in disc.bar_pattern_map.items()
                                },
                                grid_steps=disc.grid_steps,
                            )
                        if matched_grooves:
                            update_fields["section_grooves"] = [
                                SectionGrooveSchema(
                                    section=g.section,
                                    label=g.label,
                                    bar_count=g.bar_count,
                                    steps=g.steps,
                                    confidence=g.confidence,
                                )
                                for g in matched_grooves
                            ]
                    except Exception:
                        pass

                    # Nếu bài gốc là Piano/nhạc nền không có tiếng guitar rõ -> ẩn nút "Chỉ tiếng Guitar" rỗng tiếng
                    if tab_source == "arrangement" and analysis.audio_urls is not None:
                        update_fields["audio_urls"] = analysis.audio_urls.model_copy(
                            update={"guitar": None}
                        )
                    analysis = analysis.model_copy(update=update_fields)
                    src_label = (
                        "Guitar thật" if tab_source == "guitar" else "Chuyển soạn Piano/nhạc nền"
                    )
                    groove_note = (
                        f" + {len(analysis.section_grooves)} groove tay phải"
                        if analysis.section_grooves
                        else ""
                    )
                    self._update_job(
                        job_id,
                        status="running",
                        progress=81,
                        message=f"Đã bóc {len(tab_notes)} nốt tab 6 dây ({src_label}){groove_note}!",
                    )
            except Exception as exc:
                self._update_job(
                    job_id,
                    status="running",
                    progress=80,
                    message=f"Bóc tab 6 dây gặp lỗi nhẹ ({exc}), tiếp tục bước lời bài hát...",
                )

        # Ngay cả khi phân tích nhanh không bật AI GPU -> vẫn chạy Smart Rhythm Matcher trên sóng nhạc gốc!
        if analysis.picking_discovery is None and analysis.bars:
            try:
                disc, matched_grooves = match_smart_guitar_patterns(
                    analysis.bars,
                    audio_path=mir_target,
                    bpm=analysis.bpm,
                    time_signature=analysis.time_signature,
                    suggested_rhythm=analysis.suggested_rhythm,
                    has_guitar_klangio=False,
                )
                fast_updates: dict[str, object] = {}
                if disc.patterns:
                    fast_updates["picking_discovery"] = PickingDiscoverySchema(
                        patterns=[
                            DiscoveredPatternSchema(
                                id=p.id,
                                name=p.name,
                                coverage_pct=p.coverage_pct,
                                bar_indices=p.bar_indices,
                                example_bar_index=p.example_bar_index,
                                common_sections=p.common_sections,
                                core_steps=p.core_steps,
                                variation_steps=p.variation_steps,
                                full_steps=p.full_steps,
                                step_frequencies=p.step_frequencies,
                                variation_count=p.variation_count,
                                avg_similarity=p.avg_similarity,
                                step_strings=p.step_strings,
                                variant_bar_indices=p.variant_bar_indices,
                            )
                            for p in disc.patterns
                        ],
                        free_bar_indices=disc.free_bar_indices,
                        free_pct=disc.free_pct,
                        bar_pattern_map={
                            str(bi): label for bi, label in disc.bar_pattern_map.items()
                        },
                        grid_steps=disc.grid_steps,
                    )
                if matched_grooves:
                    fast_updates["section_grooves"] = [
                        SectionGrooveSchema(
                            section=g.section,
                            label=g.label,
                            bar_count=g.bar_count,
                            steps=g.steps,
                            confidence=g.confidence,
                        )
                        for g in matched_grooves
                    ]
                if fast_updates:
                    analysis = analysis.model_copy(update=fast_updates)
            except Exception:
                pass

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
        run_tab: bool = True,
    ) -> JobStatusSchema:
        """Nâng cấp 1 bài đã có sẵn trong cache bằng Demucs 6-stem GPU + Basic Pitch Tab + Forced Alignment GPU."""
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
            message="Chuẩn bị tách 6-stem Guitar/Vocals, bóc tab 6 dây & căn lời AI trên GPU...",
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
            run_tab,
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
        run_tab: bool,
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
                run_tab=run_tab,
                force_separate=force_separate,
            )
            # Nếu không chạy Whisper mà bài cũ đã có lời thì giữ lại lời cũ
            if not run_whisper and not updated.lyrics and song.lyrics:
                updated = updated.model_copy(
                    update={"lyrics": song.lyrics, "lyrics_source": song.lyrics_source}
                )
            # Nếu không chạy Tab mà bài cũ đã có tab thì giữ lại tab cũ
            if not run_tab and not updated.tab_notes and song.tab_notes:
                updated = updated.model_copy(
                    update={
                        "tab_notes": song.tab_notes,
                        "tab_source": song.tab_source,
                        "section_grooves": song.section_grooves,
                        "right_hand_events": song.right_hand_events,
                        "picking_discovery": song.picking_discovery,
                    }
                )
            self.cache.save_song(updated)
            self._update_job(
                job_id,
                status="done",
                progress=100,
                message="Tách 6-stem, bóc tab 6 dây & căn lời AI GPU hoàn tất!",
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
