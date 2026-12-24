from __future__ import annotations

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from app.analysis.router import router as analysis_router
from app.core.config import settings
from app.songs.router import router as songs_router


def create_app() -> FastAPI:
    settings.ensure_dirs()

    app = FastAPI(
        title=settings.APP_NAME,
        version=settings.APP_VERSION,
        description="MIR chord/rhythm detection & guitar backing studio backend",
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.CORS_ORIGINS,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    # Đăng ký các module API theo chuẩn FastAPI Modular
    app.include_router(songs_router, prefix=settings.API_V1_PREFIX)
    app.include_router(analysis_router, prefix=settings.API_V1_PREFIX)

    # Phục vụ các file audio đã tải/tách trong storage/cache/
    app.mount(
        "/media",
        StaticFiles(directory=str(settings.CACHE_DIR)),
        name="media",
    )

    @app.get("/health", tags=["System"])
    def health_check() -> dict[str, object]:
        ffmpeg_path = settings.get_ffmpeg_path()
        return {
            "status": "ok",
            "app": settings.APP_NAME,
            "version": settings.APP_VERSION,
            "ffmpeg_ready": ffmpeg_path is not None,
            "cache_dir": str(settings.CACHE_DIR),
        }

    return app


app = create_app()
