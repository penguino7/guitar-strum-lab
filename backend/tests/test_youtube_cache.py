import subprocess
from pathlib import Path
from unittest.mock import MagicMock, Mock

import pytest
from fastapi import BackgroundTasks
from yt_dlp.utils import DownloadError

from app.analysis import downloader
from app.analysis.service import AnalysisJobService
from app.songs.service import SongCacheService


VIDEO_ID = "testVideo01"
URL = f"https://www.youtube.com/watch?v={VIDEO_ID}"


@pytest.fixture
def youtube(monkeypatch: pytest.MonkeyPatch) -> Mock:
    # Không gửi yêu cầu ra mạng, kể cả khi kiểm tra lỗi 403.
    factory = MagicMock()
    factory.return_value.__enter__.return_value = factory.return_value
    monkeypatch.setattr(downloader.yt_dlp, "YoutubeDL", factory)
    return factory


def test_cached_mp3_skips_youtube_and_ffmpeg(tmp_path, youtube, monkeypatch):
    path = tmp_path / VIDEO_ID / "original.mp3"
    path.parent.mkdir()
    path.write_bytes(b"cached audio")
    monkeypatch.setattr(downloader.settings, "get_ffmpeg_path", lambda: None)

    result = downloader.download_youtube_audio(URL, tmp_path)

    assert result.audio_path == path
    assert result.video_id == VIDEO_ID
    youtube.assert_not_called()


@pytest.mark.parametrize("extension", ["webm", "m4a"])
def test_original_reused_before_network(tmp_path, youtube, monkeypatch, extension):
    source = tmp_path / VIDEO_ID / f"original.{extension}"
    source.parent.mkdir()
    source.write_bytes(b"cached webm")
    source.with_suffix(".mp3").touch()
    monkeypatch.setattr(downloader.settings, "get_ffmpeg_path", lambda: "ffmpeg")

    def convert(args, **kwargs):
        assert str(source) in args
        Path(args[-1]).write_bytes(b"converted")

    monkeypatch.setattr(downloader.subprocess, "run", convert)
    result = downloader.download_youtube_audio(VIDEO_ID, tmp_path)

    assert result.audio_path == source.with_suffix(".mp3")
    assert result.audio_path.read_bytes() == b"converted"
    assert source.read_bytes() == b"cached webm"
    youtube.assert_not_called()


def test_conversion_failure_preserves_source_without_caching_partial_mp3(tmp_path, youtube, monkeypatch):
    source = tmp_path / VIDEO_ID / "original.webm"
    source.parent.mkdir()
    source.write_bytes(b"cached webm")
    monkeypatch.setattr(downloader.settings, "get_ffmpeg_path", lambda: "ffmpeg")

    def fail_conversion(args, **kwargs):
        Path(args[-1]).write_bytes(b"partial")
        raise subprocess.CalledProcessError(1, args)

    monkeypatch.setattr(downloader.subprocess, "run", fail_conversion)
    with pytest.raises(RuntimeError, match="FFmpeg"):
        downloader.download_youtube_audio(URL, tmp_path)

    assert list(source.parent.iterdir()) == [source]
    youtube.assert_not_called()


@pytest.mark.parametrize(("name", "status"), [("source.webm.part", 0), ("source.mp3", 1)])
def test_failed_or_partial_download_never_enters_cache(tmp_path, youtube, name, status):
    client = youtube.return_value
    client.extract_info.return_value = {"id": VIDEO_ID}

    def partial_download(urls):
        path = Path(youtube.call_args.args[0]["outtmpl"]).with_name(name)
        path.write_bytes(b"partial")
        return status

    client.download.side_effect = partial_download
    with pytest.raises(RuntimeError, match="hoàn chỉnh"):
        downloader.download_youtube_audio(URL, tmp_path)

    assert not list((tmp_path / VIDEO_ID).iterdir())


@pytest.mark.parametrize("stage", ["metadata", "download"])
def test_forbidden_is_actionable_and_does_not_start_mir(tmp_path, youtube, stage, monkeypatch):
    monkeypatch.setattr(downloader.settings, "get_ffmpeg_path", lambda: "ffmpeg")
    client = youtube.return_value
    client.extract_info.return_value = {"id": VIDEO_ID, "title": "Example"}
    failed = client.extract_info if stage == "metadata" else client.download
    failed.side_effect = DownloadError("ERROR: HTTP Error 403: Forbidden (private diagnostic)")
    analyze = Mock()
    monkeypatch.setattr("app.analysis.service.analyze_audio_file", analyze)
    jobs = AnalysisJobService(SongCacheService(tmp_path))
    tasks = BackgroundTasks()

    job = jobs.start_youtube_job(URL, False, tasks)
    for task in tasks.tasks:
        task.func(*task.args, **task.kwargs)

    result = jobs.get_job(job.job_id)
    assert result.status == "error"
    assert "403" in result.error and "Tải file nhạc" in result.error
    assert "private diagnostic" not in result.error
    assert failed.call_count == 1
    assert not (tmp_path / VIDEO_ID / "original.mp3").exists()
    analyze.assert_not_called()
