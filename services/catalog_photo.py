"""Fetch current catalogue photos and store their transparent shelf images."""
import hashlib
import json
import os
import tempfile
from time import monotonic
from pathlib import Path
from urllib.parse import quote, urlsplit, urlunsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from PIL import Image

from services.background_cutout import CUTOUT_VERSION


DATA_PATH = Path(os.getenv("BEER_CATALOG_PATH", Path(__file__).resolve().parents[1] / "data/beer-catalog.json"))
CACHE_DIR = Path(os.getenv("BEER_PHOTO_CACHE_DIR", Path.home() / f".cache/kinosreda/beer-photos-v{CUTOUT_VERSION}"))
MAX_CACHE_BYTES = 128 * 1024 * 1024
MAX_DOWNLOAD_BYTES = 6 * 1024 * 1024
PHOTO_HOSTS = {"densvoboden.ru", "pintas.ru", "alco.moscow", "www.alco.moscow",
               "rusbeershop.ru", "cdn.insales-shop.ru"}
_index_stamp = None
_index = {}
_cache_size = None


def allowed_url(url):
    parsed = urlsplit(url)
    return (parsed.scheme == "https" and parsed.hostname in PHOTO_HOSTS and parsed.port in (None, 443)
            and not parsed.username and not parsed.password)


def find_url(image_key):
    global _index_stamp, _index
    stat = DATA_PATH.stat()
    stamp = stat.st_mtime_ns, stat.st_ino
    if stamp != _index_stamp:
        with DATA_PATH.open(encoding="utf-8") as catalog:
            rows = json.load(catalog)["beers"]
        urls = (row.get("imageUrl", "") for row in rows)
        _index = {hashlib.sha256(url.encode()).hexdigest(): url for url in urls if allowed_url(url)}
        _index_stamp = stamp
    return _index.get(image_key)


class CatalogueRedirects(HTTPRedirectHandler):
    max_redirections = 2

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not allowed_url(newurl):
            raise ValueError("unexpected_photo_host")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def fetch_photo(url):
    if not allowed_url(url):
        raise ValueError("unexpected_photo_host")
    parts = urlsplit(url)
    url = urlunsplit(parts._replace(path=quote(parts.path, safe="/%:@!$&'()*+,;=-._~"),
                                   query=quote(parts.query, safe="=&?%:@!$'()*+,;/-._~"), fragment=""))
    request = Request(url, headers={"Accept": "image/*", "User-Agent": "KinosredaCatalogue/1.0"})
    end = monotonic() + 5
    image = bytearray()
    with build_opener(CatalogueRedirects()).open(request, timeout=2.5) as response:
        while chunk := response.read1(64 * 1024):
            image.extend(chunk)
            if len(image) > MAX_DOWNLOAD_BYTES:
                raise ValueError("catalog_photo_too_large")
            if monotonic() >= end:
                raise TimeoutError("catalog_photo_download_timeout")
    return image


def cache_path(image_key):
    return CACHE_DIR / f"{image_key}.webp"


def shelf_photo(image):
    box = image.getchannel("A").point(lambda value: 255 if value >= 24 else 0).getbbox()
    if not box:
        raise ValueError("empty_foreground")
    product = image.crop(box)
    product.thumbnail((1152, 1152), Image.Resampling.LANCZOS)
    height = product.height
    width = max(1, round(height * 270 / 510))
    product.thumbnail((max(1, round(width * .92)), height), Image.Resampling.LANCZOS)
    canvas = Image.new("RGBA", (width, height))
    canvas.paste(product, ((width - product.width) // 2, height - product.height))
    return canvas


def save_cutout(target, image):
    global _cache_size
    canvas = shelf_photo(image)

    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    if _cache_size is None:
        _cache_size = sum(path.stat().st_size for path in CACHE_DIR.glob("*.webp"))
    with tempfile.NamedTemporaryFile(dir=CACHE_DIR, prefix=".photo-", suffix=".tmp", delete=False) as output:
        temporary = Path(output.name)
    try:
        canvas.save(temporary, "WEBP", quality=91, method=0)
        size = temporary.stat().st_size
        if _cache_size + size > MAX_CACHE_BYTES:
            for path in sorted(CACHE_DIR.glob("*.webp"), key=lambda file: file.stat().st_mtime):
                _cache_size -= path.stat().st_size
                path.unlink()
                if _cache_size + size <= MAX_CACHE_BYTES:
                    break
        temporary.replace(target)
        _cache_size += size
    finally:
        temporary.unlink(missing_ok=True)
