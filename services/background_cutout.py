"""Background removal for product photography and general images."""
import os
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageOps


CUTOUT_VERSION = "2"


def has_cutout(alpha):
    histogram = alpha.histogram()
    return sum(histogram[:16]) >= alpha.width * alpha.height / 100 and sum(histogram[128:]) > 16


def flat_background(image, *, catalog=False):
    import numpy as np

    sample = image.copy()
    sample.thumbnail((256, 256), Image.Resampling.LANCZOS)
    rgb = np.asarray(sample.convert("RGB"), dtype=np.int16)
    height, width = rgb.shape[:2]
    if min(height, width) < 12:
        return None
    edges = np.concatenate((rgb[0], rgb[-1], rgb[:, 0], rgb[:, -1]))
    background = np.median(edges, axis=0)
    # Only use the colour mask on studio whites and similarly neutral backdrops.
    if background.min() < 205 or background.max() - background.min() > 18:
        return None
    corners = rgb[[0, 0, -1, -1], [0, -1, 0, -1]]
    if catalog and np.max(np.abs(corners - background)) > 14:
        return None
    if np.mean(np.max(np.abs(edges - background), axis=1) <= 14) < (0.6 if catalog else 0.97):
        return None
    distance = np.max(np.abs(rgb - background), axis=2)
    eligible = Image.fromarray(np.where(distance <= 26, 255, 0).astype(np.uint8)).copy()
    # Flood only from the edge. White printing enclosed by the bottle stays opaque.
    for x, y in [(x, y) for x in range(width) for y in (0, height - 1)] + [
        (x, y) for y in range(1, height - 1) for x in (0, width - 1)
    ]:
        if eligible.getpixel((x, y)) == 255:
            ImageDraw.floodfill(eligible, (x, y), 128)
    mask = Image.fromarray(np.where(np.asarray(eligible) == 128, 0, 255).astype(np.uint8))
    bounds = mask.getbbox()
    if not bounds:
        return None
    left, top, right, bottom = bounds
    ratio = mask.histogram()[255] / (width * height)
    if not (0.06 <= ratio <= (0.96 if catalog else 0.8) and mask.getpixel((width // 2, height // 2)) == 255):
        return None
    if not catalog and (left == 0 or right == width or top == 0 or bottom == height):
        return None
    return mask, tuple(round(value) for value in background)


def refine_studio_edges(image, mask, background):
    """Use source pixels to locate the edge of the low-resolution flood mask."""
    import numpy as np

    scale = max(image.width / mask.width, image.height / mask.height)
    soft = mask.resize(image.size, Image.Resampling.BILINEAR)
    hard = soft.point(lambda value: 255 if value >= 128 else 0)
    radius = max(2, min(5, round(scale)))
    contour = np.asarray(hard.filter(ImageFilter.GaussianBlur(radius * 0.64)))
    band_y, band_x = np.nonzero((contour > 2) & (contour < 253))
    rgb = np.asarray(image)[..., :3]
    bg = np.asarray(background, dtype=np.float32)
    observed = rgb[band_y, band_x].astype(np.float32)
    colour = np.max(np.abs(observed - bg), axis=1)
    contrast = colour.copy()
    for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (-1, 1), (1, -1), (1, 1)):
        y = (band_y + dy * radius).clip(0, image.height - 1)
        x = (band_x + dx * radius).clip(0, image.width - 1)
        neighbour = np.max(np.abs(rgb[y, x] - bg), axis=1)
        np.maximum(contrast, neighbour, out=contrast)
    alpha = np.array(hard)
    prior = np.asarray(soft)[band_y, band_x]
    # In near-white areas, keep the flood mask so pale details stay opaque.
    coverage = np.clip((colour - 7) / np.maximum(contrast * 0.82 - 7, 20), 0, 1)
    reliability = np.clip((contrast - 30) / 34, 0, 1)
    alpha[band_y, band_x] = np.rint(prior * (1 - reliability) + coverage * 255 * reliability).astype(np.uint8)
    matte = Image.fromarray(alpha).filter(ImageFilter.GaussianBlur(0.65))

    # Undo the white backdrop tint in partially covered pixels with a distinct edge.
    opacity = np.asarray(matte)[band_y, band_x].astype(np.float32) / 255
    edge = (opacity > 0.12) & (opacity < 0.96) & (reliability > 0.5)
    opacity = opacity[edge, None]
    foreground = (observed[edge] - bg * (1 - opacity)) / opacity
    corrected = observed[edge] + (foreground - observed[edge]) * 0.72
    result = np.array(image)
    result[band_y[edge], band_x[edge], :3] = np.rint(corrected).clip(0, 255).astype(np.uint8)
    result[..., 3] = np.asarray(matte)
    return Image.fromarray(result)


def refine_model_edges(image, mask):
    """Align the model's soft contour with edges in the full-size image."""
    import numpy as np

    scale = max(image.width / mask.width, image.height / mask.height)
    alpha = mask.resize(image.size, Image.Resampling.BICUBIC)
    prior = np.asarray(alpha)
    band = (prior > 20) & (prior < 235)
    if not band.any():
        return alpha
    gray = ImageOps.grayscale(image)
    inverse = ImageOps.invert(alpha)
    blur = ImageFilter.GaussianBlur(max(2.0, min(6.0, scale * 1.35)))
    foreground = np.asarray(ImageChops.multiply(gray, alpha).filter(blur))[band].astype(np.float32)
    background = np.asarray(ImageChops.multiply(gray, inverse).filter(blur))[band].astype(np.float32)
    weight = np.asarray(alpha.filter(blur))[band].astype(np.float32)
    foreground *= 255 / np.maximum(weight, 1)
    background *= 255 / np.maximum(255 - weight, 1)
    difference = foreground - background
    reliability = np.clip((np.abs(difference) - 18) / 45, 0, 0.85)
    pixels = np.asarray(gray)[band].astype(np.float32)
    projected = np.clip((pixels - background) * np.sign(difference) / np.maximum(np.abs(difference), 1), 0, 1)
    refined = np.array(alpha)
    refined[band] = np.rint(prior[band] * (1 - reliability) + projected * 255 * reliability).astype(np.uint8)
    return Image.fromarray(refined).filter(ImageFilter.GaussianBlur(0.65))


def load_model():
    import onnxruntime as ort

    configured = os.getenv("REMBG_MODEL_PATH")
    model = Path(configured) if configured else Path.home() / ".u2net" / "u2netp.onnx"
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    options.inter_op_num_threads = 1
    options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    options.enable_cpu_mem_arena = False
    return ort.InferenceSession(str(model), sess_options=options, providers=["CPUExecutionProvider"])


def model_mask(image, session):
    import numpy as np

    model_input = session.get_inputs()[0]
    height, width = model_input.shape[-2:]
    rgb = image.convert("RGB").resize((width, height), Image.Resampling.LANCZOS)
    array = np.asarray(rgb, dtype=np.float32)
    array /= max(float(array.max()), 1.0)
    array -= np.array([0.485, 0.456, 0.406], dtype=np.float32)
    array /= np.array([0.229, 0.224, 0.225], dtype=np.float32)
    prediction = session.run([session.get_outputs()[0].name],
                             {model_input.name: array.transpose(2, 0, 1)[None]})[0].squeeze()
    low, high = float(prediction.min()), float(prediction.max())
    if high - low < 0.01:
        raise ValueError("empty_background_mask")
    mask = Image.fromarray(((prediction - low) * (255 / (high - low))).clip(0, 255).astype(np.uint8))
    return refine_model_edges(image, mask)


def cutout(image, get_session, *, catalog=False):
    if has_cutout(image.getchannel("A")):
        return image
    studio = flat_background(image, catalog=catalog)
    if studio is not None:
        result = refine_studio_edges(image, *studio)
        if has_cutout(result.getchannel("A")):
            return result
    mask = model_mask(image, get_session())
    if not has_cutout(mask):
        raise ValueError("empty_background_mask")
    result = image.copy()
    result.putalpha(mask)
    return result
