"""HTTP service for removing image backgrounds."""

import base64
import binascii
import hashlib
import logging
import os
import threading
from collections import OrderedDict
from io import BytesIO
from pathlib import Path
import re
from typing import Any, Literal

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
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


@app.get("/beer-catalog-photo/{image_key}.webp")
def beer_catalog_photo(image_key: str) -> FileResponse:
    if not re.fullmatch(r"[a-f0-9]{64}", image_key):
        raise HTTPException(status_code=404, detail="catalog_photo_not_found")
    target = catalog_photo.cache_path(image_key)
    if not target.is_file():
        acquire_processing_slot()
        try:
            if not target.is_file():
                url = catalog_photo.find_url(image_key)
                if url is None:
                    raise HTTPException(status_code=404, detail="catalog_photo_not_found")
                image = load_image(catalog_photo.fetch_photo(url))
                result = background_cutout.cutout(image, get_session, catalog=True)
                catalog_photo.save_cutout(target, result)
        except HTTPException:
            raise
        except (ValueError, OSError) as exc:
            logger.warning("Catalogue photo %s failed: %s", image_key, exc)
            raise HTTPException(status_code=422, detail="catalog_photo_unavailable") from exc
        finally:
            _inference_semaphore.release()
    return FileResponse(target, media_type="image/webp",
                        headers={"Cache-Control": "public, max-age=604800, immutable"})
