const base = 'https://www.film.ru';
const cache = new Map();
const titleKey = value => String(value || '').normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

async function read(path, signal) {
  const response = await fetch(base + path, { redirect: 'error', signal, headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('trailer_catalog_unavailable');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks, size).toString('utf8');
    size += value.byteLength;
    if (size > 2_000_000) {
      await reader.cancel();
      throw new Error('trailer_catalog_response_too_large');
    }
    chunks.push(value);
  }
}

async function searchTrailer(title, original, year) {
  const signal = AbortSignal.timeout(5000);
  const terms = [...new Map([title, original].filter(Boolean).map(term => [titleKey(term), term])).values()];
  const titles = new Set(terms.map(titleKey));
  const pages = await Promise.allSettled(terms.map(async term =>
    JSON.parse(await read('/search/autocomplete/' + encodeURIComponent(term.replaceAll('/', ' ')), signal))
  ));
  if (pages.every(page => page.status === 'rejected')) throw new Error('trailer_catalog_unavailable');
  const matches = new Map();
  for (const { value } of pages) {
    for (const item of [...(value?.movies?.data || []), ...(value?.maybe?.data || [])]) {
      if (!/^\/(?:movies|serials)\/[a-z0-9-]+$/.test(item?.href || '') || !/^\d+$/.test(item.nid)) continue;
      const release = String(item.year || '').match(/^\d{4}/)?.[0];
      if (year && release !== year) continue;
      if ([item.clean_title, item.field_text].some(name => titles.has(titleKey(name)))) matches.set(item.nid, item.href);
    }
  }
  if (matches.size !== 1) return '';
  const [[id, path]] = matches;
  const html = (await read(path, signal)).replaceAll('\\/', '/');
  const videos = [...html.matchAll(new RegExp(`https://www\\.film\\.ru/sites/default/files/trailers/${id}/[^\\s"'<>\\\\]+?\\.mp4`, 'gi'))];
  return videos[0]?.[0] || '';
}

function findMovieTrailer(title, original, year) {
  const key = JSON.stringify([titleKey(title), titleKey(original), year]);
  const entry = cache.get(key);
  if (entry?.expires > Date.now()) return entry.promise;
  const promise = searchTrailer(title, original, year).then(url => {
    if (!url && cache.get(key)?.promise === promise) cache.get(key).expires = Date.now() + 600_000;
    return url;
  }).catch(error => {
    if (cache.get(key)?.promise === promise) cache.delete(key);
    throw error;
  });
  cache.set(key, { promise, expires: Date.now() + 86_400_000 });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return promise;
}

module.exports = { findMovieTrailer };
