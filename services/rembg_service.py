"""HTTP service for removing image backgrounds."""

import asyncio
import base64
import binascii
import hashlib
import logging
import os
import threading
import tempfile
from collections import OrderedDict
from io import BytesIO
from pathlib import Path
import re
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from starlette.concurrency import run_in_threadpool
from starlette.requests import ClientDisconnect
from pydantic import BaseModel
from PIL import Image, ImageOps, UnidentifiedImageError

from services import background_cutout, catalog_photo


app = FastAPI()
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "https://kinosreda.github.io",
        "https://xn--80ahcljthqi.xn--p1ai",
        "https://www.xn--80ahcljthqi.xn--p1ai",
        "https://киносреда.рф",
        "https://www.киносреда.рф",
    ],
    allow_origin_regex=(
        r"^(?:https://(?:kinosreda\.github\.io|kinosreda\.(?:рф|xn--p1ai))"
        r"|http://(?:localhost|127\.0\.0\.1):\d+)$"
    ),
    allow_credentials=False,
    allow_methods=["POST"],
    allow_headers=["*"],
)

MAX_IMAGE_BYTES = 15 * 1024 * 1024
MAX_IMAGE_PIXELS = 20_000_000
REMBG_MODEL = "u2netp"
REMBG_QUEUE_TIMEOUT = max(0.0, float(os.environ.get("REMBG_QUEUE_TIMEOUT", "8")))
MAX_OUTPUT_SIDE = 1600
logger = logging.getLogger(__name__)


class RemoveBackgroundRequest(BaseModel):
    image_base64: str
    output_format: Literal["png", "webp"] = "png"


_session: Any | None = None
_session_lock = threading.Lock()
_inference_semaphore = threading.BoundedSemaphore(1)
_catalog_downloads = threading.BoundedSemaphore(2)
_catalog_in_progress = set()
_catalog_lock = threading.Lock()
BEER_UPLOAD_BYTES = 256 * 1024
BEER_PHOTO_STORAGE_BYTES = 192 * 1024 * 1024
BEER_PHOTO_DIR = Path(os.getenv("BEER_PHOTO_DIR", Path.home() / ".local/share/kinosreda/beer-photos"))
_saved_photo_bytes = None
_result_cache: OrderedDict[str, str] = OrderedDict()
_result_cache_lock = threading.Lock()
REMBG_RESULT_CACHE_SIZE = max(1, int(os.environ.get("REMBG_RESULT_CACHE_SIZE", "24")))
REMBG_RESULT_CACHE_BYTES = max(1, int(os.environ.get("REMBG_RESULT_CACHE_BYTES", str(4 * 1024 * 1024))))


class ImageTooLargeError(ValueError):
    """Raised when an image exceeds this service's resource limits."""


def get_cached_result(cache_key: str) -> str | None:
    with _result_cache_lock:
        value = _result_cache.get(cache_key)
        if value is not None:
            _result_cache.move_to_end(cache_key)
        return value


def cache_result(cache_key: str, value: str) -> None:
    with _result_cache_lock:
        _result_cache[cache_key] = value
        _result_cache.move_to_end(cache_key)
        while len(_result_cache) > REMBG_RESULT_CACHE_SIZE or sum(map(len, _result_cache.values())) > REMBG_RESULT_CACHE_BYTES:
            _result_cache.popitem(last=False)


def get_session() -> Any:
    """Create the rembg session only when the first image is processed."""
    global _session
    if _session is None:
        with _session_lock:
            if _session is None:
                _session = background_cutout.load_model()
    return _session


def remove_background(image: Image.Image) -> Image.Image:
    return background_cutout.cutout(image, get_session)


def load_image(raw: bytes) -> Image.Image:
    if len(raw) > MAX_IMAGE_BYTES:
        raise ImageTooLargeError
    with Image.open(BytesIO(raw)) as image:
        if image.width * image.height > MAX_IMAGE_PIXELS:
            raise ImageTooLargeError
        image.draft("RGB", (MAX_OUTPUT_SIDE, MAX_OUTPUT_SIDE))
        scaled = ImageOps.exif_transpose(image)
        scaled.thumbnail((MAX_OUTPUT_SIDE, MAX_OUTPUT_SIDE), Image.Resampling.LANCZOS)
        return scaled.convert("RGBA")


def decode_image(image_base64: str) -> Image.Image:
    """Decode and fully validate a base64-encoded image."""
    try:
        return load_image(base64.b64decode(image_base64, validate=True))
    except ImageTooLargeError:
        raise
    except Image.DecompressionBombError as exc:
        raise ImageTooLargeError from exc
    except (binascii.Error, SyntaxError, ValueError, OSError, UnidentifiedImageError) as exc:
        raise ValueError("invalid_image") from exc


@app.get("/health")
def health() -> dict[str, str | bool]:
    # Readiness means the locally provisioned model is available even before first inference.
    model = Path(os.getenv("REMBG_MODEL_PATH", str(Path.home() / ".u2net" / "u2netp.onnx")))
    if not model.is_file():
        raise HTTPException(status_code=503, detail="background_model_missing")
    return {"ok": True, "model": REMBG_MODEL, "ready": True}


def acquire_processing_slot():
    if not _inference_semaphore.acquire(timeout=REMBG_QUEUE_TIMEOUT):
        raise HTTPException(status_code=503, detail="background_removal_busy", headers={"Retry-After": "1"})


@app.post("/remove-bg")
def remove_bg(payload: RemoveBackgroundRequest) -> dict[str, str]:
    if len(payload.image_base64) > 4 * ((MAX_IMAGE_BYTES + 2) // 3):
        raise HTTPException(status_code=413, detail="image_too_large")
    cache_key = payload.output_format + hashlib.sha256(payload.image_base64.encode("utf-8")).hexdigest()
    cached = get_cached_result(cache_key)
    if cached:
        return {"result_base64": cached}

    acquire_processing_slot()
    try:
        cached = get_cached_result(cache_key)
        if cached:
            return {"result_base64": cached}
        image = decode_image(payload.image_base64)
        result = remove_background(image)
        buffer = BytesIO()
        if payload.output_format == "webp":
            result.save(buffer, format="WEBP", quality=92, method=0)
        else:
            result.save(buffer, format="PNG", compress_level=1)
        encoded = base64.b64encode(buffer.getvalue()).decode("ascii")
        if payload.output_format == "webp":
            encoded = "data:image/webp;base64," + encoded
        if image.width * image.height > 4096:
            cache_result(cache_key, encoded)
        return {"result_base64": encoded}
    except ImageTooLargeError as exc:
        raise HTTPException(status_code=413, detail="image_too_large") from exc
    except ValueError as exc:
        if str(exc) == "invalid_image":
            raise HTTPException(status_code=400, detail="invalid_image") from exc
        raise HTTPException(status_code=422, detail="foreground_not_detected") from exc
    except Exception as exc:
        logger.exception("Manual background removal failed")
        raise HTTPException(status_code=500, detail="background_removal_failed") from exc
    finally:
        _inference_semaphore.release()


def photo_response(target):
    return FileResponse(target, media_type="image/webp",
                        headers={"Cache-Control": "public, max-age=604800, immutable"})


def photo_path(image_key, directory):
    if not re.fullmatch(r"[a-f0-9]{64}", image_key):
        raise HTTPException(status_code=404, detail="photo_not_found")
    return directory / f"{image_key}.webp"


def photo_busy():
    return HTTPException(status_code=503, detail="background_removal_busy", headers={"Retry-After": "1"})


@app.get("/beer-catalog-photo/{image_key}.webp")
def beer_catalog_photo(image_key: str) -> FileResponse:
    target = photo_path(image_key, catalog_photo.CACHE_DIR)
    if target.is_file():
        return photo_response(target)

    with _catalog_lock:
        if image_key in _catalog_in_progress or not _catalog_downloads.acquire(blocking=False):
            raise photo_busy()
        _catalog_in_progress.add(image_key)
    try:
        url = catalog_photo.find_url(image_key)
        if url is None:
            raise HTTPException(status_code=404, detail="catalog_photo_not_found")
        source_image = catalog_photo.fetch_photo(url)
        acquire_processing_slot()
        try:
            image = load_image(source_image)
            result = background_cutout.cutout(image, get_session, catalog=True)
            catalog_photo.save_cutout(target, result)
        finally:
            _inference_semaphore.release()
    except (ValueError, OSError) as exc:
        logger.warning("Catalogue photo %s failed: %s", image_key, exc)
        raise HTTPException(status_code=422, detail="catalog_photo_unavailable") from exc
    finally:
        with _catalog_lock:
            _catalog_in_progress.discard(image_key)
            _catalog_downloads.release()
    return photo_response(target)


def store_beer_cutout(raw):
    global _saved_photo_bytes
    digest = hashlib.sha256(f"cutout-v{background_cutout.CUTOUT_VERSION}:".encode("ascii"))
    digest.update(raw)
    image_key = digest.hexdigest()
    target = photo_path(image_key, BEER_PHOTO_DIR)
    result_path = f"/beer-photos/{image_key}.webp"
    if target.is_file():
        return {"path": result_path}

    acquire_processing_slot()
    try:
        if target.is_file():
            return {"path": result_path}
        image = load_image(raw)
        result = catalog_photo.shelf_photo(remove_background(image))
        output = BytesIO()
        result.save(output, format="WEBP", quality=91, method=0)
        BEER_PHOTO_DIR.mkdir(parents=True, exist_ok=True)
        if _saved_photo_bytes is None:
            _saved_photo_bytes = sum(path.stat().st_size for path in BEER_PHOTO_DIR.glob("*.webp"))
        size = output.tell()
        if _saved_photo_bytes + size > BEER_PHOTO_STORAGE_BYTES:
            raise HTTPException(status_code=507, detail="beer_photo_storage_full")
        with tempfile.NamedTemporaryFile(dir=BEER_PHOTO_DIR, delete=False) as file:
            temporary = Path(file.name)
            try:
                file.write(output.getbuffer())
                file.close()
                temporary.replace(target)
            finally:
                temporary.unlink(missing_ok=True)
        _saved_photo_bytes += size
        return {"path": result_path}
    except ImageTooLargeError as exc:
        raise HTTPException(status_code=413, detail="image_too_large") from exc
    except (ValueError, UnidentifiedImageError) as exc:
        raise HTTPException(status_code=422, detail="foreground_not_detected") from exc
    finally:
        _inference_semaphore.release()


@app.post("/beer-photo-cutout")
async def beer_photo_cutout(request: Request) -> dict[str, str]:
    if request.headers.get("content-type") != "application/octet-stream":
        raise HTTPException(status_code=415, detail="invalid_image_type")
    raw = bytearray()
    try:
        async with asyncio.timeout(8):
            async for chunk in request.stream():
                if len(raw) + len(chunk) > BEER_UPLOAD_BYTES:
                    raise HTTPException(status_code=413, detail="image_too_large")
                raw.extend(chunk)
    except (TimeoutError, ClientDisconnect) as exc:
        raise HTTPException(status_code=408, detail="photo_upload_timeout") from exc
    if not raw:
        raise HTTPException(status_code=400, detail="invalid_image")
    return await run_in_threadpool(store_beer_cutout, raw)


@app.get("/beer-photos/{image_key}.webp")
def beer_photo(image_key: str) -> FileResponse:
    target = photo_path(image_key, BEER_PHOTO_DIR)
    if not target.is_file():
        raise HTTPException(status_code=404, detail="photo_not_found")
    return photo_response(target)
