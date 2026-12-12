import { trailerUrlsFor } from './trailer-sources.mjs';

const host = 'https://realtime.xn--80ahcljthqi.xn--p1ai';
const local = ['localhost', '127.0.0.1', '0.0.0.0', '[::1]'].includes(location.hostname);
const base = (window.KINOSREDA_MOVIE_PROXY_BASE || (local ? location.origin : host)).replace(/\/$/, '') + '/ytm/kinopoisk';
const cache = new Map();
let retryAfter = 0;

function request(path, params = {}, fresh = false) {
    const url = new URL(base + path);
    for (const [key, value] of Object.entries(params)) {
        for (const item of [value].flat()) url.searchParams.append(key, item);
    }
    const old = cache.get(url.href);
    if (!fresh && old && old.expires > Date.now()) return old.promise;
    const trailerLookup = path.endsWith('/trailer');
    if (!trailerLookup && Date.now() < retryAfter) return Promise.reject(Object.assign(new Error('rate_limit'), { limited: true }));

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), trailerLookup ? 5800 : 8500);
    const promise = fetch(url, { signal: controller.signal, credentials: 'omit' }).then(async response => {
        if (response.ok && response.headers.get('content-type')?.includes('application/json')) return response.json();
        const error = await response.json().catch(() => ({}));
        if (!trailerLookup && (response.status === 429 || /limit_exhausted|rate_limit/.test(error.error || ''))) {
            const seconds = Number(response.headers.get('Retry-After'));
            retryAfter = Date.now() + (seconds > 0 ? seconds * 1000 : 30_000);
            throw Object.assign(new Error('rate_limit'), { limited: true });
        }
        throw new Error('catalog_unavailable');
    }).catch(error => {
        if (cache.get(url.href)?.promise === promise) cache.delete(url.href);
        throw error;
    }).finally(() => clearTimeout(timer));
    const ttl = trailerLookup || path.endsWith('/random') ? 120_000 : path.endsWith('search-by-keyword') ? 600_000 : 3_600_000;
    cache.set(url.href, { promise, expires: Date.now() + ttl });
    if (cache.size > 80) cache.delete(cache.keys().next().value);
    return promise;
}

const number = value => Number(value) > 0 ? Number(value) : null;
const names = (items, key) => Array.isArray(items) ? [...new Set(items.map(item => item?.[key]).filter(Boolean))] : [];
const duration = value => {
    if (/^\d+:\d{2}$/.test(value)) {
        const [hours, minutes] = value.split(':').map(Number);
        return number(hours * 60 + minutes);
    }
    return number(value);
};

function format(film) {
    return {
        title: film.nameRu || film.nameOriginal || film.nameEn || '',
        original: film.nameOriginal || film.nameEn || '',
        year: number(film.year),
        description: film.description || film.shortDescription || '',
        poster: film.posterUrl || '',
        thumbnail: film.posterUrlPreview || '',
        cover: film.coverUrl || '',
        genres: names(film.genres, 'genre'),
        countries: names(film.countries, 'country'),
        duration: duration(film.filmLength),
        kinopoisk: number(film.ratingKinopoisk ?? film.rating),
        externalId: String(film.kinopoiskId || film.filmId || ''),
        url: film.webUrl || ''
    };
}

export function randomizerOptions() {
    return request('/catalog/filters');
}

export async function withTrailer(info) {
    if (info.trailerUrl || !info.title) return info;
    const [known] = trailerUrlsFor(info);
    if (known) return { ...info, trailerUrl: known };
    const params = { title: info.title.trim(), original: info.original?.trim() || '', year: info.year || '' };
    const data = await request('/catalog/trailer', params).catch(() => null);
    return /^https:\/\/www\.film\.ru\/sites\/default\/files\/trailers\/\d+\/[^\s]+\.mp4$/.test(data?.trailerUrl || '')
        ? { ...info, trailerUrl: data.trailerUrl } : info;
}

export async function randomFilms(params, fresh = false) {
    const response = await request('/catalog/random', params, fresh);
    return (response.items || []).map(film => ({ ...format(film), imdb: number(film.ratingImdb) }))
        .filter(film => /^\d+$/.test(film.externalId) && film.title);
}

export async function search(query) {
    const response = await request('/films/search-by-keyword', { keyword: query });
    return (response.films || response.items || []).map(format).filter(film => /^\d+$/.test(film.externalId) && film.title).slice(0, 12);
}

export async function staff(id) {
    if (!/^\d+$/.test(id)) throw new Error('invalid_movie_id');
    const response = await request('/staff', { filmId: id });
    const people = response.items || response;
    const groups = { directors: new Map(), cast: new Map() };
    for (const person of Array.isArray(people) ? people : []) {
        const name = person?.nameRu || person?.nameEn;
        if (!name) continue;
        if (person.professionKey === 'DIRECTOR' && !groups.directors.has(name)) {
            groups.directors.set(name, { name, photo: person.posterUrl, role: 'Режиссёр' });
        }
        if (person.professionKey === 'ACTOR' && !groups.cast.has(name)) {
            groups.cast.set(name, { name, photo: person.posterUrl, role: person.description || 'Актёр' });
        }
    }
    return { directors: [...groups.directors.values()], cast: [...groups.cast.values()].slice(0, 12) };
}

export async function details(id) {
    if (!/^\d+$/.test(id)) throw new Error('invalid_movie_id');
    const [film, credits] = await Promise.allSettled([
        request(`/films/${id}`),
        staff(id)
    ]);
    if (film.status === 'rejected') throw film.reason;
    return {
        ...format(film.value),
        externalId: id,
        directors: credits.value?.directors.map(person => person.name) || [],
        cast: credits.value?.cast.map(person => person.name) || [],
        catalogStatus: credits.status === 'fulfilled' ? 'complete' : 'partial',
        fetchedAt: Date.now()
    };
}
