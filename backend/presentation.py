"""Serve the viewer and reconstruction API from one presentation link."""

import os
import re
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse

from .reconstruction_api import app as engine
from .reconstruction_api import require_api_key


def create_app() -> FastAPI:
    token = os.environ.get("TRUVUE_PRESENTATION_TOKEN", "")
    if not re.fullmatch(r"[A-Za-z0-9_-]{32,128}", token):
        raise RuntimeError("Set TRUVUE_PRESENTATION_TOKEN to a random URL-safe token.")

    site_files = Path(__file__).resolve().parents[1]
    prefix = f"/demo/{token}"
    site = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    viewer = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    # The random mount path grants access to this single presentation session.
    engine.dependency_overrides[require_api_key] = lambda: None
    viewer.mount("/api", engine)

    @site.middleware("http")
    async def private_responses(request, call_next):
        response = await call_next(request)
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Robots-Tag"] = "noindex, nofollow"
        return response

    @viewer.get("/", response_class=HTMLResponse)
    async def index():
        html = (site_files / "index.html").read_text(encoding="utf-8")
        html = html.replace('id="manualEngineSettings"', 'id="manualEngineSettings" hidden', 1)
        return html.replace("<head>", '<head>\n  <meta name="truvue-engine" content="./api">', 1)

    @viewer.get("/app.js")
    async def javascript():
        return FileResponse(site_files / "app.js", media_type="text/javascript")

    @viewer.get("/style.css")
    async def stylesheet():
        return FileResponse(site_files / "style.css", media_type="text/css")

    @viewer.get("/truvue-mark.png")
    async def logo():
        return FileResponse(site_files / "truvue-mark.png", media_type="image/png")

    @viewer.get("/manifest.webmanifest")
    async def manifest():
        return FileResponse(site_files / "manifest.webmanifest", media_type="application/manifest+json")

    @viewer.get("/sw.js")
    async def service_worker():
        return FileResponse(site_files / "sw.js", media_type="text/javascript")

    @viewer.get("/icons/{name}")
    async def icon(name: str):
        if name not in {"icon-192.png", "icon-512.png", "icon-maskable-512.png"}:
            return HTMLResponse(status_code=404, content="Not found")
        return FileResponse(site_files / "icons" / name, media_type="image/png")

    @viewer.get("/vendor/three/{name}")
    async def three_asset(name: str):
        if name not in {"three.module.js", "three.core.js", "PLYLoader.js"}:
            return HTMLResponse(status_code=404, content="Not found")
        return FileResponse(site_files / "vendor" / "three" / name, media_type="text/javascript")

    @site.get(prefix)
    async def with_trailing_slash():
        return RedirectResponse(prefix + "/")

    site.mount(prefix, viewer)
    return site
