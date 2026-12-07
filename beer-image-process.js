(() => {
  const resultCache = new Map();
  const apiBase = ({ production = false } = {}) =>
    !production && ['localhost', '127.0.0.1'].includes(location.hostname)
      ? location.origin
      : 'https://realtime.xn--80ahcljthqi.xn--p1ai';
  const load = (url) => new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('invalid_image'));
    image.src = url;
  });
  const dataUrl = (blob) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
  const blob = (canvas, type = 'image/png', quality) => new Promise((resolve, reject) => {
    canvas.toBlob((value) => value ? resolve(value) : reject(new Error('image_encode_failed')), type, quality);
  });
  function pixels(image) {
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0);
    return { canvas, context, data: context.getImageData(0, 0, canvas.width, canvas.height).data };
  }
  async function hasTransparency(url) {
    const { data } = pixels(await load(url));
    let transparent = 0, foreground = 0;
    for (let index = 3; index < data.length; index += 4) {
      if (data[index] < 16) transparent++;
      if (data[index] > 128) foreground++;
    }
    return transparent > data.length / 4 * 0.01 && foreground > 16;
  }
  async function prepare(url) {
    const image = await load(url);
    const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
    if (scale === 1 && url.length < 12 * 1024 * 1024) return url;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(image.naturalWidth * scale);
    canvas.height = Math.round(image.naturalHeight * scale);
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    return dataUrl(await blob(canvas, /^data:image\/png/i.test(url) ? 'image/png' : 'image/jpeg', 0.94));
  }
  async function request(endpoint, body, signal) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, 65000);
    try {
      const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: controller.signal });
      const out = await response.json().catch(() => ({}));
      const raw = out.result_base64 || out.image_base64 || out.data;
      if (!response.ok || typeof raw !== 'string') {
        const error = new Error(out.detail || out.error || `remove_bg_${response.status}`);
        error.retryable = [429, 502, 503, 504].includes(response.status);
        throw error;
      }
      const result = raw.startsWith('data:image/') ? raw : `data:image/png;base64,${raw}`;
      if (!await hasTransparency(result)) throw new Error('empty_background_mask');
      return result;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
  }
  async function remove(url, { signal, base = apiBase() } = {}) {
    if (await hasTransparency(url)) return url;
    if (resultCache.has(url)) return resultCache.get(url);
    const endpoints = [`${base}/remove-bg`];
    const body = JSON.stringify({ image_base64: url.split(',')[1], output_format: 'webp' });
    let lastError;
    for (const endpoint of endpoints) {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        try {
          const result = await request(endpoint, body, signal);
          resultCache.set(url, result);
          while (resultCache.size > 3) resultCache.delete(resultCache.keys().next().value);
          return result;
        } catch (error) {
          if (signal?.aborted) throw error;
          lastError = error;
          if (!error.retryable || attempt) break;
          await new Promise((resolve) => setTimeout(resolve, 1200));
        }
      }
    }
    throw lastError || new Error('remove_bg_unavailable');
  }
  async function normalize(url) {
    const { canvas: source, data } = pixels(await load(url));
    let left = source.width, top = source.height, right = -1, bottom = -1;
    for (let y = 0; y < source.height; y++) for (let x = 0; x < source.width; x++) {
      if (data[(y * source.width + x) * 4 + 3] > 24) {
        left = Math.min(left, x); top = Math.min(top, y);
        right = Math.max(right, x); bottom = Math.max(bottom, y);
      }
    }
    if (right < left) throw new Error('empty_foreground');
    const padding = Math.max(2, Math.round((right - left + 1) * 0.02));
    left = Math.max(0, left - padding); right = Math.min(source.width - 1, right + padding);
    top = Math.max(0, top - 2);
    const width = right - left + 1, height = bottom - top + 1;
    const output = document.createElement('canvas');
    output.height = Math.min(2040, height);
    output.width = Math.round(output.height * 270 / 510);
    const scale = Math.min(1, output.width * 0.92 / width, output.height / height);
    const context = output.getContext('2d');
    context.imageSmoothingQuality = 'high';
    context.drawImage(source, left, top, width, height, (output.width - width * scale) / 2, output.height - height * scale, width * scale, height * scale);
    // WebP preserves alpha but is several times smaller than a PNG for product photos.
    return blob(output, 'image/webp', 0.92);
  }
  async function fetchImage(url, { signal, base = apiBase() } = {}) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, 35000);
    try {
      const response = await fetch(`${base}/fetch-image`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }), signal: controller.signal
      });
      const out = await response.json().catch(() => ({}));
      const raw = out.result_base64 || out.image_base64 || out.data;
      if (!response.ok || typeof raw !== 'string' || !raw) throw new Error(out.error || `fetch_image_${response.status}`);
      return raw.startsWith('data:image/') ? raw : `data:image/png;base64,${raw}`;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
  }
  async function prepareUpload(source) {
    const input = source instanceof Blob ? URL.createObjectURL(source) : source;
    try {
      const image = await load(input);
      const scale = Math.min(1, 1024 / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      let compact = await blob(canvas, 'image/webp', 0.83);
      if (compact.size > 220 * 1024) compact = await blob(canvas, 'image/webp', 0.65);
      if (compact.size > 220 * 1024) {
        const small = document.createElement('canvas');
        small.width = Math.max(1, Math.round(canvas.width * 0.65));
        small.height = Math.max(1, Math.round(canvas.height * 0.65));
        small.getContext('2d').drawImage(canvas, 0, 0, small.width, small.height);
        compact = await blob(small, 'image/webp', 0.62);
      }
      if (compact.size > 256 * 1024) throw new Error('image_too_large');
      return compact;
    } finally {
      if (source instanceof Blob) URL.revokeObjectURL(input);
    }
  }

  async function saveCutout(source, { base = apiBase({ production: true }), signal } = {}) {
    const photo = await prepareUpload(source);
    const timeout = AbortSignal.timeout(14000);
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await fetch(base + '/beer-photo-cutout', {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream' },
        body: photo, signal: requestSignal
      });
      const result = await response.json().catch(() => ({}));
      if (response.ok && /^\/beer-photos\/[a-f0-9]{64}\.webp$/.test(result.path)) {
        return new URL(result.path, base).href;
      }
      if (response.status !== 503 || attempt) throw new Error(result.detail || 'background_removal_failed');
      await new Promise((resolve) => setTimeout(resolve, 650));
    }
  }

  async function sourcePhoto(url, { base = apiBase({ production: true }), signal } = {}) {
    const timeout = AbortSignal.timeout(10000);
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const response = await fetch(base + '/fetch-image', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, format: 'beer-photo' }), signal: requestSignal
    });
    if (!response.ok) throw new Error('image_fetch_failed');
    return response.blob();
  }

  function bindCatalogPhoto({ base, getImage, preview, status, isBusy, signal }) {
    let displayed = '';
    let processing = null;

    function cancel() {
      if (!processing) return;
      processing.abort();
      processing = null;
      status('');
    }

    async function useImage(source) {
      if (isBusy() || (getImage() && getImage() !== displayed)) return;
      cancel();
      displayed = source || '';
      preview(displayed);
      if (!source) return;

      const controller = new AbortController();
      processing = controller;
      status('Удаляем фон фото из каталога…');
      try {
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source));
        const key = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
        const url = base + '/beer-catalog-photo/' + key + '.webp?v=2';
        let response;
        for (let attempt = 0; attempt < 2; attempt++) {
          response = await fetch(url, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]) });
          if (response.ok) {
            await response.blob();
            break;
          }
          await response.body?.cancel();
          if (response.status !== 503 || attempt) throw new Error('catalog_photo_unavailable');
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
        if (!controller.signal.aborted) {
          displayed = url;
          preview(url);
          status('');
        }
      } catch (_) {
        if (!controller.signal.aborted) status('Не удалось удалить фон. Оставлено фото из каталога.');
      } finally {
        if (processing === controller) processing = null;
      }
    }

    function clearImage() {
      cancel();
      if (displayed && getImage() === displayed) preview('');
      displayed = '';
    }

    signal?.addEventListener('abort', cancel, { once: true });
    return { useImage, clearImage, cancel, get pending() { return processing !== null; } };
  }
  window.BeerImageProcess = { apiBase, fetchImage, prepare, remove, normalize, hasTransparency, bindCatalogPhoto, sourcePhoto, saveCutout };
})();
