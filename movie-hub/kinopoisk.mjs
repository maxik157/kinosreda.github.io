const host = 'https://realtime.xn--80ahcljthqi.xn--p1ai';
const local = ['localhost', '127.0.0.1', '0.0.0.0', '[::1]'].includes(location.hostname);
const base = (window.KINOSREDA_MOVIE_PROXY_BASE || (local ? location.origin : host)).replace(/\/$/, '') + '/ytm/kinopoisk';
const cache = new Map();
let retryAfter = 0;

function request(path, params = {}) {
    const url = new URL(base + path);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const old = cache.get(url.href);
    if (old && old.expires > Date.now()) return old.promise;
    if (Date.now() < retryAfter) return Promise.reject(Object.assign(new Error('rate_limit'), { limited: true }));

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8500);
    const promise = fetch(url, { signal: controller.signal, credentials: 'omit' }).then(async response => {
        if (response.ok && response.headers.get('content-type')?.includes('application/json')) return response.json();
        const error = await response.json().catch(() => ({}));
        if (response.status === 429 || /limit_exhausted|rate_limit/.test(error.error || '')) {
            const seconds = Number(response.headers.get('Retry-After'));
            retryAfter = Date.now() + (seconds > 0 ? seconds * 1000 : 30_000);
            throw Object.assign(new Error('rate_limit'), { limited: true });
        }
        throw new Error('catalog_unavailable');
    }).catch(error => {
        cache.delete(url.href);
        throw error;
    }).finally(() => clearTimeout(timer));
    cache.set(url.href, { promise, expires: Date.now() + (path.endsWith('search-by-keyword') ? 600_000 : 3_600_000) });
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

export async function search(query) {
    const response = await request('/films/search-by-keyword', { keyword: query });
    return (response.films || response.items || []).map(format).filter(film => /^\d+$/.test(film.externalId) && film.title).slice(0, 12);
}

export async function details(id) {
    if (!/^\d+$/.test(id)) throw new Error('invalid_movie_id');
    const [film, staff] = await Promise.allSettled([
        request(`/films/${id}`),
        request('/staff', { filmId: id })
    ]);
    if (film.status === 'rejected') throw film.reason;
    const people = staff.status === 'fulfilled' ? staff.value.items || staff.value : [];
    const byProfession = (Array.isArray(people) ? people : []).reduce((groups, person) => {
        const name = person.nameRu || person.nameEn;
        if (name && ['DIRECTOR', 'ACTOR'].includes(person.professionKey)) groups[person.professionKey].add(name);
        return groups;
    }, { DIRECTOR: new Set(), ACTOR: new Set() });
    return {
        ...format(film.value),
        externalId: id,
        directors: [...byProfession.DIRECTOR],
        cast: [...byProfession.ACTOR].slice(0, 12),
        catalogStatus: staff.status === 'fulfilled' ? 'complete' : 'partial',
        fetchedAt: Date.now()
    };
}
