from __future__ import annotations

import io
from pathlib import Path

import numpy as np
import soundfile as sf
from fastapi import BackgroundTasks

from app.analysis.downloader import extract_youtube_id
from app.analysis.service import AnalysisJobService
from app.songs.service import SongCacheService


def _synth_chord_wav_bytes(sr: int = 22050, bpm: float = 80.0) -> bytes:
    """Tổng hợp file WAV ngắn 4 ô nhịp 4/4 (C -> G -> Am -> F) để test end-to-end không cần mạng."""
    chord_freqs = [
        [261.63, 329.63, 392.00],  # C
        [196.00, 246.94, 293.66],  # G
        [220.00, 261.63, 329.63],  # Am
        [174.61, 220.00, 261.63],  # F
    ]
    sec_per_beat = 60.0 / bpm
    bar_sec = sec_per_beat * 4
    bar_samples = int(sr * bar_sec)
    t_bar = np.linspace(0.0, bar_sec, bar_samples, endpoint=False)

    segments: list[np.ndarray] = []
    for freqs in chord_freqs:
        # Tạo độ nảy rõ ở từng phách để beat_tracker bắt chuẩn nhịp
        beat_env = np.ones_like(t_bar)
        beat_len = bar_samples // 4
        for b in range(4):
            s = b * beat_len
            e = min(bar_samples, s + beat_len)
            local_t = np.linspace(0.0, sec_per_beat, e - s, endpoint=False)
            beat_env[s:e] = np.exp(-3.0 * local_t) * (1.2 if b == 0 else 0.8)

        sig = sum(np.sin(2.0 * np.pi * f * t_bar) for f in freqs) / len(freqs)
        segments.append((sig * beat_env * 0.5).astype(np.float32))

    audio = np.concatenate(segments)
    buf = io.BytesIO()
    sf.write(buf, audio, sr, format="WAV")
    return buf.getvalue()


def test_extract_youtube_id_variants() -> None:
    assert extract_youtube_id("https://www.youtube.com/watch?v=CMOMeBjSRaI&t=10s") == "CMOMeBjSRaI"
    assert extract_youtube_id("https://youtu.be/FjHGZj2IjBk?si=abc") == "FjHGZj2IjBk"
    assert extract_youtube_id("CMOMeBjSRaI") == "CMOMeBjSRaI"
    assert extract_youtube_id("Một nhà Da Lab") is None


def test_end_to_end_upload_analysis_and_cache(tmp_path: Path) -> None:
    cache = SongCacheService(cache_dir=tmp_path)
    jobs = AnalysisJobService(cache_service=cache)
    bg = BackgroundTasks()

    wav_bytes = _synth_chord_wav_bytes()
    job = jobs.start_upload_job(wav_bytes, "demo_pop_ballad.wav", bg)
    assert job.status == "queued"
    assert job.video_id is not None

    # Chạy đồng bộ background task trong test
    for task in bg.tasks:
        task.func(*task.args, **task.kwargs)

    done_job = jobs.get_job(job.job_id)
    assert done_job is not None
    assert done_job.status == "done"
    assert done_job.progress == 100

    saved = cache.get_song(job.video_id)
    assert saved is not None
    assert saved.title == "demo pop ballad"
    assert len(saved.bars) >= 2
    assert saved.key in {"C", "Am"}

    # Kiểm tra tìm kiếm & liệt kê từ cache
    listed = cache.list_songs(query="ballad")
    assert len(listed) == 1
    assert listed[0].video_id == job.video_id


def test_ai_enhance_job_updates_audio_urls_and_whisper_lyrics(tmp_path: Path, monkeypatch) -> None:
    from app.mir.separator import SeparationResult
    from app.songs.schemas import LyricLineSchema

    cache = SongCacheService(cache_dir=tmp_path)
    jobs = AnalysisJobService(cache_service=cache)
    bg1 = BackgroundTasks()

    wav_bytes = _synth_chord_wav_bytes()
    job1 = jobs.start_upload_job(wav_bytes, "cover_song.wav", bg1)
    for task in bg1.tasks:
        task.func(*task.args, **task.kwargs)
    assert job1.video_id is not None

    song_dir = cache.get_song_dir(job1.video_id)
    original = next(song_dir.glob("original.*"), None) or next(song_dir.glob("source.*"))

    def fake_separate(audio_path, output_dir, **kwargs):
        vocals = output_dir / "vocals.mp3"
        accomp = output_dir / "no_vocals.mp3"
        guitar = output_dir / "guitar.mp3"
        vocals.write_bytes(original.read_bytes())
        accomp.write_bytes(original.read_bytes())
        guitar.write_bytes(original.read_bytes())
        return SeparationResult(
            vocals_path=vocals,
            accompaniment_path=accomp,
            guitar_path=guitar,
            device_used="Mock GPU",
            model_name="htdemucs_6s",
        )

    monkeypatch.setattr("app.analysis.service.separate_vocals_and_accompaniment", fake_separate)
    monkeypatch.setattr(
        "app.analysis.service.transcribe_vocals_to_lyrics",
        lambda path, **kwargs: (
            [LyricLineSchema(start=0.5, end=3.2, text="Câu hát kiểm thử")],
            "Mock GPU",
        ),
    )

    bg2 = BackgroundTasks()
    job2 = jobs.start_ai_enhance_job(
        job1.video_id,
        run_demucs=True,
        run_whisper=True,
        force_separate=False,
        background_tasks=bg2,
    )
    for task in bg2.tasks:
        task.func(*task.args, **task.kwargs)

    done2 = jobs.get_job(job2.job_id)
    assert done2 is not None
    assert done2.status == "done"

    enhanced = cache.get_song(job1.video_id)
    assert enhanced is not None
    assert enhanced.audio_urls is not None
    assert enhanced.audio_urls.vocals == f"/media/{job1.video_id}/vocals.mp3"
    assert enhanced.audio_urls.accompaniment == f"/media/{job1.video_id}/no_vocals.mp3"
    assert enhanced.audio_urls.guitar == f"/media/{job1.video_id}/guitar.mp3"
    assert enhanced.lyrics_source == "whisper"
    assert len(enhanced.lyrics) == 1
    assert enhanced.lyrics[0].text == "Câu hát kiểm thử"
    assert len(enhanced.tab_notes) >= 1
