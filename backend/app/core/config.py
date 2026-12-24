from __future__ import annotations

import shutil
from pathlib import Path


class Settings:
    """Cấu hình tập trung cho Guitar Strum Lab Backend."""

    APP_NAME: str = "Guitar Strum Lab API"
    APP_VERSION: str = "0.1.0"
    API_V1_PREFIX: str = "/api/v1"

    BASE_DIR: Path = Path(__file__).resolve().parents[2]
    STORAGE_DIR: Path = BASE_DIR / "storage"
    CACHE_DIR: Path = STORAGE_DIR / "cache"

    CORS_ORIGINS: list[str] = [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    ]

    # Tần số lấy mẫu chuẩn khi phân tích MIR bằng librosa (cân bằng giữa tốc độ & độ nét)
    MIR_SAMPLE_RATE: int = 22050
    MAX_UPLOAD_MB: int = 40

    def ensure_dirs(self) -> None:
        self.CACHE_DIR.mkdir(parents=True, exist_ok=True)

    def get_ffmpeg_path(self) -> str | None:
        system_ffmpeg = shutil.which("ffmpeg")
        if system_ffmpeg:
            return system_ffmpeg
        try:
            import imageio_ffmpeg  # type: ignore[import-untyped]

            return imageio_ffmpeg.get_ffmpeg_exe()
        except Exception:
            return None


settings = Settings()
settings.ensure_dirs()
