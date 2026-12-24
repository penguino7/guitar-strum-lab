from __future__ import annotations

import hashlib
import re
import subprocess
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory

import yt_dlp

from app.core.config import settings
from app.songs.service import SongCacheService, sanitize_video_id

YOUTUBE_ID_PATTERNS = [
    re.compile(r"(?:v=|/v/|/embed/|/shorts/|youtu\.be/)([A-Za-z0-9_-]{11})"),
]
ALLOWED_UPLOAD_EXTENSIONS = {".mp3", ".wav", ".m4a", ".ogg", ".flac", ".webm"}
SOURCE_EXTENSIONS = ALLOWED_UPLOAD_EXTENSIONS | {".mp4", ".opus", ".aac"}


@dataclass
class DownloadedAudio:
    video_id: str
    title: str
    artist: str | None
    audio_path: Path


def extract_youtube_id(query: str) -> str | None:
    cleaned = query.strip()
    if re.fullmatch(r"[A-Za-z0-9_-]{11}", cleaned):
        return cleaned
    for pattern in YOUTUBE_ID_PATTERNS:
        match = pattern.search(cleaned)
        if match:
            return match.group(1)
    return None


def _raise_if_forbidden(exc: Exception) -> None:
    if getattr(exc, "status", None) == 403 or re.search(
        r"\bHTTP(?: Error|/\d(?:\.\d)?)?\s+403\b|\b403:?\s+Forbidden\b", str(exc), re.I
    ):
        raise RuntimeError(
            "YouTube từ chối truy cập video này (HTTP 403). "
            "Nếu bạn có sẵn bản nhạc được phép sử dụng, hãy chọn “Tải file nhạc”."
        ) from exc


def _nonempty(path: Path) -> bool:
    return path.is_file() and path.stat().st_size > 0


def _convert_to_mp3(source: Path, destination: Path) -> None:
    ffmpeg_path = settings.get_ffmpeg_path()
    if not ffmpeg_path:
        raise RuntimeError("Không tìm thấy FFmpeg để chuyển đổi âm thanh.")

    # Chỉ đưa file hoàn chỉnh vào cache. Giữ nguyên bản gốc nếu chuyển đổi lỗi.
    with TemporaryDirectory(dir=destination.parent) as work:
        output = Path(work) / "converted.mp3"
        try:
            subprocess.run(
                [ffmpeg_path, "-nostdin", "-i", str(source), "-vn", "-b:a", "192k", str(output)],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        except (OSError, subprocess.CalledProcessError) as exc:
            raise RuntimeError("Không thể chuyển đổi âm thanh bằng FFmpeg.") from exc
        if not _nonempty(output):
            raise RuntimeError("FFmpeg không tạo được file âm thanh.")
        output.replace(destination)


def _cached_mp3(song_dir: Path) -> Path | None:
    mp3 = song_dir / "original.mp3"
    if _nonempty(mp3):
        return mp3
    for extension in (".webm", ".m4a"):
        source = mp3.with_suffix(extension)
        if _nonempty(source):
            _convert_to_mp3(source, mp3)
            return mp3
    return None


def download_youtube_audio(query: str, cache_root: Path | None = None) -> DownloadedAudio:
    """
    Tải audio từ link YouTube (hoặc tự động tìm theo tên bài bằng ytsearch1:)
    và chuẩn hóa ra storage/cache/{video_id}/original.mp3.
    """
    root = cache_root or settings.CACHE_DIR
    cleaned = query.strip()
    known_id = extract_youtube_id(cleaned)
    if known_id:
        # Kể cả khi phân tích lại, không cần gọi YouTube nếu đã có âm thanh.
        cached = _cached_mp3(root / known_id)
        if cached:
            song = SongCacheService(root).get_song(known_id)
            return DownloadedAudio(
                video_id=known_id,
                title=song.title if song else known_id,
                artist=song.artist if song else None,
                audio_path=cached,
            )

    is_url = cleaned.startswith("http://") or cleaned.startswith("https://")
    target = cleaned if is_url or known_id else f"ytsearch1:{cleaned}"

    # Bước 1: lấy metadata để biết video_id, title, uploader
    js_runtimes: dict[str, dict[str, object]] = {"node": {}}
    probe_opts: dict[str, object] = {
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "skip_download": True,
        "extract_flat": False,
        "js_runtimes": js_runtimes,
    }
    try:
        with yt_dlp.YoutubeDL(probe_opts) as ydl:
            info = ydl.extract_info(target, download=False)
    except yt_dlp.utils.DownloadError as exc:
        _raise_if_forbidden(exc)
        raise

    if info and "entries" in info:
        info = next((entry for entry in (info["entries"] or []) if entry), None)
    if not info:
        raise RuntimeError("Không tìm thấy video phù hợp trên YouTube.")

    raw_id = str(info.get("id") or "")
    video_id = sanitize_video_id(raw_id)
    title = str(info.get("title") or video_id)
    artist = info.get("artist") or info.get("uploader") or info.get("channel")
    webpage_url = str(info.get("webpage_url") or f"https://www.youtube.com/watch?v={video_id}")

    song_dir = root / video_id
    song_dir.mkdir(parents=True, exist_ok=True)
    mp3_path = song_dir / "original.mp3"

    # Tìm theo tên chỉ biết mã video sau bước lấy metadata.
    if not _cached_mp3(song_dir):
        with TemporaryDirectory(dir=song_dir) as work:
            dl_opts: dict[str, object] = {
                "format": "bestaudio[ext=m4a]/bestaudio/best",
                "outtmpl": str(Path(work) / "source.%(ext)s"),
                "noplaylist": True,
                "quiet": True,
                "no_warnings": True,
                "nocolor": True,
                "js_runtimes": js_runtimes,
            }
            try:
                with yt_dlp.YoutubeDL(dl_opts) as ydl:
                    status = ydl.download([webpage_url])
            except yt_dlp.utils.DownloadError as exc:
                _raise_if_forbidden(exc)
                raise RuntimeError(f"Tải audio YouTube thất bại: {exc}") from exc

            sources = [
                path for path in Path(work).glob("source.*")
                if path.suffix.lower() in SOURCE_EXTENSIONS and path.stem == "source" and _nonempty(path)
            ]
            if status or len(sources) != 1:
                raise RuntimeError("Tải audio YouTube thất bại — không nhận được file hoàn chỉnh.")
            raw_file = sources[0]
            if raw_file.suffix.lower() == ".mp3":
                raw_file.replace(mp3_path)
            else:
                _convert_to_mp3(raw_file, mp3_path)

    return DownloadedAudio(
        video_id=video_id,
        title=title,
        artist=str(artist) if artist else None,
        audio_path=mp3_path,
    )


def save_uploaded_audio(
    file_bytes: bytes,
    filename: str,
    cache_root: Path | None = None,
) -> DownloadedAudio:
    """Lưu file nhạc người dùng upload và chuẩn hóa thành original.mp3 (hoặc giữ nguyên wav/mp3)."""
    max_bytes = settings.MAX_UPLOAD_MB * 1024 * 1024
    if len(file_bytes) == 0:
        raise ValueError("File âm thanh trống.")
    if len(file_bytes) > max_bytes:
        raise ValueError(f"File vượt quá giới hạn {settings.MAX_UPLOAD_MB}MB.")

    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_UPLOAD_EXTENSIONS:
        raise ValueError(
            f"Định dạng {ext!r} chưa hỗ trợ. Hãy dùng: {', '.join(sorted(ALLOWED_UPLOAD_EXTENSIONS))}"
        )

    digest = hashlib.sha256(file_bytes).hexdigest()[:10]
    video_id = f"upload_{digest}"
    title = Path(filename).stem.replace("_", " ").strip() or video_id

    root = cache_root or settings.CACHE_DIR
    song_dir = root / video_id
    song_dir.mkdir(parents=True, exist_ok=True)

    mp3_path = song_dir / "original.mp3"
    if ext == ".mp3":
        mp3_path.write_bytes(file_bytes)
        return DownloadedAudio(video_id=video_id, title=title, artist="Tải lên từ máy", audio_path=mp3_path)

    raw_path = song_dir / f"source{ext}"
    raw_path.write_bytes(file_bytes)

    ffmpeg_path = settings.get_ffmpeg_path()
    if ffmpeg_path:
        try:
            subprocess.run(
                [ffmpeg_path, "-y", "-i", str(raw_path), "-b:a", "192k", str(mp3_path)],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            raw_path.unlink(missing_ok=True)
            return DownloadedAudio(
                video_id=video_id,
                title=title,
                artist="Tải lên từ máy",
                audio_path=mp3_path,
            )
        except Exception:
            pass

    return DownloadedAudio(
        video_id=video_id,
        title=title,
        artist="Tải lên từ máy",
        audio_path=raw_path,
    )
