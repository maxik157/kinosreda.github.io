"""Background removal for product photography and general images."""
import os
from pathlib import Path

from PIL import Image, ImageDraw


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
    return mask.resize(image.size, Image.Resampling.LANCZOS)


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
    return mask.resize(image.size, Image.Resampling.LANCZOS)


def cutout(image, get_session, *, catalog=False):
    if has_cutout(image.getchannel("A")):
        return image
    mask = flat_background(image, catalog=catalog)
    if mask is None:
        mask = model_mask(image, get_session())
    if not has_cutout(mask):
        raise ValueError("empty_background_mask")
    result = image.copy()
    result.putalpha(mask)
    return result
