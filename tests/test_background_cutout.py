import base64
import hashlib
import json
from io import BytesIO

from fastapi.testclient import TestClient
from PIL import Image, ImageChops, ImageDraw

from services import background_cutout, catalog_photo, rembg_service


def studio_photo():
    image = Image.new("RGB", (120, 120), "white")
    draw = ImageDraw.Draw(image)
    draw.rectangle((41, 14, 78, 105), fill="darkgreen")
    draw.rectangle((47, 49, 72, 75), fill="white")
    output = BytesIO()
    image.save(output, "PNG")
    return output.getvalue()


def test_light_background_keeps_white_label(monkeypatch):
    def unexpected_model():
        raise AssertionError("Uniform studio shot should not load a model")

    monkeypatch.setattr(rembg_service, "get_session", unexpected_model)
    client = TestClient(rembg_service.app)
    response = client.post("/remove-bg", json={"image_base64": base64.b64encode(studio_photo()).decode()})
    assert response.is_success
    image = Image.open(BytesIO(base64.b64decode(response.json()["result_base64"])))
    assert image.getpixel((1, 1))[3] == 0
    assert image.getpixel((60, 60))[3] == 255


def test_studio_cutout_recovers_diagonal_edges_at_source_resolution():
    size = 1024
    supersampled = Image.new("L", (size * 4, size * 4), 0)
    vertices = [(0.20, 0.82), (0.41, 0.22), (0.60, 0.13), (0.72, 0.76)]
    ImageDraw.Draw(supersampled).polygon(
        [(round(x * size * 4), round(y * size * 4)) for x, y in vertices], fill=255
    )
    reference = supersampled.resize((size, size), Image.Resampling.LANCZOS)
    object_colour = Image.new("RGBA", reference.size, "#182c24")
    backdrop = Image.new("RGBA", reference.size, "white")
    photo = Image.composite(object_colour, backdrop, reference)

    def unexpected_model():
        raise AssertionError("Uniform studio shot should not load a model")

    alpha = background_cutout.cutout(photo, unexpected_model).getchannel("A")
    error = ImageChops.difference(alpha, reference).histogram()
    assert sum(value * count for value, count in enumerate(error)) < 300_000
    assert alpha.getpixel((size // 2, size // 2)) == 255


def test_catalogue_cutout_is_cached_by_published_image_url(tmp_path, monkeypatch):
    url = "https://cdn.insales-shop.ru/images/этикетка.jpg"
    key = hashlib.sha256(url.encode()).hexdigest()
    data = tmp_path / "catalogue.json"
    data.write_text(json.dumps({"beers": [{"imageUrl": url}]}))
    monkeypatch.setattr(catalog_photo, "DATA_PATH", data)
    monkeypatch.setattr(catalog_photo, "CACHE_DIR", tmp_path / "cache")
    monkeypatch.setattr(catalog_photo, "_cache_size", None)
    calls = []
    monkeypatch.setattr(catalog_photo, "fetch_photo", lambda value: calls.append(value) or studio_photo())

    client = TestClient(rembg_service.app)
    path = f"/beer-catalog-photo/{key}.webp"
    first = client.get(path)
    assert first.is_success
    assert first.headers["content-type"] == "image/webp"
    assert Image.open(BytesIO(first.content)).mode == "RGBA"
    assert client.get(path).content == first.content
    assert calls == [url]
    assert client.get("/beer-catalog-photo/" + "0" * 64 + ".webp").status_code == 404


def test_upload_removes_background_and_returns_a_persistent_photo(tmp_path, monkeypatch):
    monkeypatch.setattr(rembg_service, "BEER_PHOTO_DIR", tmp_path / "saved")
    monkeypatch.setattr(rembg_service, "_saved_photo_bytes", None)
    client = TestClient(rembg_service.app)
    headers = {"Content-Type": "application/octet-stream"}
    source = studio_photo()
    legacy_key = hashlib.sha256(source).hexdigest()
    legacy = rembg_service.BEER_PHOTO_DIR / f"{legacy_key}.webp"
    legacy.parent.mkdir()
    Image.new("RGB", (1, 1), "white").save(legacy, "WEBP")
    first = client.post("/beer-photo-cutout", content=source, headers=headers)
    assert first.status_code == 200
    path = first.json()["path"]
    photo = client.get(path)
    assert photo.status_code == 200
    assert photo.headers["Content-Type"] == "image/webp"
    assert Image.open(BytesIO(photo.content)).getchannel("A").getextrema() == (0, 255)
    assert path != f"/beer-photos/{legacy.name}"
    assert client.get(f"/beer-photos/{legacy.name}").content == legacy.read_bytes()
    assert client.post("/beer-photo-cutout", content=source, headers=headers).json()["path"] == path
    assert client.post("/beer-photo-cutout", content=b"x" * (256 * 1024 + 1), headers=headers).status_code == 413
    assert client.post("/beer-photo-cutout", content=source).status_code == 415
