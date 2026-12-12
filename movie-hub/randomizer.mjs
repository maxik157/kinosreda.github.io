import { duplicate } from './model.mjs';
import { details, randomFilms, randomizerOptions, withTrailer } from './kinopoisk.mjs';
import { escape, facts, icon, image, kinopoiskBadge } from './views.mjs';

const bounds = (key, label, min, max, step, placeholder) =>
    `<label>${label}<input name="${key}" type="number" min="${min}" max="${max}" step="${step}" placeholder="${placeholder}"></label>`;

export const randomizerMarkup = `<div class="movie-randomizer">
    <div class="movie-randomizer-result" aria-live="polite"><div class="movie-randomizer-placeholder" aria-hidden="true"></div></div>
    <form class="movie-form movie-randomizer-controls">
        <details>
            <summary>Фильтры</summary>
            <div class="movie-form-grid">
                <label>Жанры<span class="custom-select movie-hub-select"><select id="movieRandomGenres" name="genres" multiple
                    aria-label="Жанры" data-placeholder="Любой жанр" disabled></select></span></label>
                <label>Страна<span class="custom-select movie-hub-select"><select id="movieRandomCountry" name="country" aria-label="Страна">
                    <option value="">Любая страна</option><option value="domestic">Отечественные</option>
                    <option value="foreign">Зарубежные</option></select></span></label>
                ${bounds('kpFrom', 'Кинопоиск от', 0, 10, .1, 'Любой')}
                ${bounds('kpTo', 'Кинопоиск до', 0, 10, .1, 'Любой')}
                ${bounds('yearFrom', 'Год от', 1888, 2100, 1, 1888)}
                ${bounds('yearTo', 'Год до', 1888, 2100, 1, new Date().getFullYear())}
            </div>
            <label class="movie-randomizer-check"><input name="excludeWatched" type="checkbox" checked> Исключить просмотренное</label>
        </details>
        <div class="movie-dialog-actions">
            <button type="submit" class="movie-hub-button">${icon('refresh')}<span>Подобрать фильм</span></button>
            <button type="button" class="movie-hub-button movie-hub-button--primary" data-random-add hidden>${icon('plus')}<span>В бэклог</span></button>
        </div>
    </form>
</div>`;

export function mountRandomizer(root, app, { status, save, close, notice }) {
    const form = root.querySelector('form');
    const shuffle = form.querySelector('[type="submit"]');
    const add = form.querySelector('[data-random-add]');
    const result = root.querySelector('.movie-randomizer-result');
    const genres = form.elements.genres;
    const country = form.elements.country;
    const filters = form.querySelector('details');
    filters.open = !matchMedia('(max-width: 700px)').matches;
    window.MovieSelect.init(root);
    for (const select of [genres, country]) select.movieSelect.menu.classList.add('movie-hub-select-menu');

    let sequence = 0;
    let poolKey;
    let pool = [];
    let selected;
    let selectedTrailer;
    let animation;
    const used = new Set();
    const active = request => request === sequence && root.isConnected && root.closest('dialog')?.open;

    function updateAdd() {
        const existing = selected && duplicate(app.state().movies.filter(movie => movie.status !== 'removed'), selected);
        add.hidden = !selected;
        add.disabled = shuffle.disabled || !!existing;
        add.querySelector('span').textContent = existing ? 'Уже в коллекции' : 'В бэклог';
    }

    async function pick() {
        if (!form.reportValidity()) return;
        const data = new FormData(form);
        const params = { types: ['movie'], genres: data.getAll('genres') };
        for (const key of ['yearFrom', 'yearTo', 'kpFrom', 'kpTo']) {
            if (data.get(key) !== '') params[key] = data.get(key);
        }
        if (params.yearFrom && params.yearTo && Number(params.yearFrom) > Number(params.yearTo)) {
            return status('Укажите год начала раньше года окончания.');
        }
        if (params.kpFrom && params.kpTo && Number(params.kpFrom) > Number(params.kpTo)) {
            return status('Проверьте границы рейтинга.');
        }
        const choice = country.value;
        if (choice === 'domestic' || choice === 'foreign') params.countryGroup = choice;
        else if (choice) params.countries = [choice];
        const request = ++sequence;
        shuffle.disabled = true;
        updateAdd();
        status('Подбираем фильм…');
        result.setAttribute('aria-busy', 'true');
        try {
            const watched = data.has('excludeWatched') ? await app.watchedMovies() : [];
            if (!active(request)) return;
            if (watched.length) {
                params.watchStatus = 'unwatched';
                params.watchedIds = watched.join(',');
            }
            const key = JSON.stringify(params);
            if (poolKey !== key) {
                poolKey = key;
                pool = [];
                used.clear();
            }
            const watchedSet = new Set(watched);
            let available = pool.filter(card => !used.has(card.externalId));
            if (!available.length) {
                const batch = await randomFilms(params, pool.length > 0);
                if (!active(request)) return;
                const cards = [...new Map([...pool, ...batch].filter(card => !watchedSet.has(card.externalId))
                    .map(card => [card.externalId, card])).values()].slice(-160);
                pool = cards;
                available = pool.filter(card => !used.has(card.externalId));
            }
            if (!available.length && pool.length) {
                used.clear();
                available = pool.filter(card => card.externalId !== selected?.externalId);
                if (!available.length) available = pool;
            }
            const winner = available[Math.floor(Math.random() * available.length)];
            if (!winner) {
                selected = undefined;
                result.textContent = 'По этим фильтрам фильмов не нашлось.';
                status('');
                return;
            }
            selected = winner;
            selectedTrailer = withTrailer(winner);
            used.add(winner.externalId);
            const others = matchMedia('(prefers-reduced-motion: reduce)').matches ? [] : available
                .filter(card => card !== winner).slice(0, 4);
            const ratings = `${kinopoiskBadge(winner.kinopoisk)}${winner.imdb ? `<span class="movie-kp-badge" aria-label="IMDb ${winner.imdb}"><img src="assets/ratings/imdb.ico" alt="">${winner.imdb}</span>` : ''}`;
            result.innerHTML = `<article class="movie-randomizer-card">
                <div class="movie-randomizer-frame"><div class="movie-randomizer-reel">
                    ${[...others, winner].map(card => `<div>${image(card, 'large')}</div>`).join('')}
                </div></div>
                <div class="movie-randomizer-copy"><h3>${escape(winner.title)}</h3>
                    <p class="movie-facts">${facts(winner)}</p><div class="movie-randomizer-ratings">${ratings}</div>
                    <a href="https://www.kinopoisk.ru/film/${winner.externalId}/" target="_blank" rel="noopener">Открыть фильм ${icon('link')}</a>
                </div>
            </article>`;
            const reel = result.querySelector('.movie-randomizer-reel');
            if (others.length) {
                const height = reel.firstElementChild.getBoundingClientRect().height;
                animation = reel.animate([{ transform: 'translateY(0)' }, { transform: `translateY(-${height * others.length}px)` }],
                    { duration: 520, easing: 'cubic-bezier(.12,.76,.18,1)', fill: 'forwards' });
                await animation.finished;
                if (!active(request)) return;
                reel.replaceChildren(reel.lastElementChild);
                animation.cancel();
                animation = undefined;
            }
            shuffle.querySelector('span').textContent = 'Ещё вариант';
            status('');
        } catch {
            if (active(request)) status('Не удалось загрузить фильмы. Попробуйте ещё раз.');
        } finally {
            if (active(request)) {
                result.setAttribute('aria-busy', 'false');
                shuffle.disabled = false;
                updateAdd();
            }
        }
    }

    form.addEventListener('submit', event => {
        event.preventDefault();
        pick();
    });
    form.addEventListener('change', () => {
        if (shuffle.disabled) {
            sequence++;
            if (animation) {
                const reel = result.querySelector('.movie-randomizer-reel');
                reel.replaceChildren(reel.lastElementChild);
                animation.cancel();
                animation = undefined;
            }
            shuffle.disabled = false;
            result.setAttribute('aria-busy', 'false');
            updateAdd();
        }
        shuffle.querySelector('span').textContent = 'Подобрать фильм';
        status('');
    });
    add.addEventListener('click', () => {
        const film = selected;
        if (!film || add.disabled) return;
        save(async () => {
            const [full, linked] = await Promise.all([details(film.externalId).catch(() => null), selectedTrailer]);
            const present = Object.fromEntries(Object.entries(full || {}).filter(([, value]) => value && (!Array.isArray(value) || value.length)));
            const info = { ...linked, ...present };
            const enriched = !info.trailerUrl && (info.original !== film.original || info.year !== film.year) ? await withTrailer(info) : info;
            return app.store.add(enriched, app.user());
        }, () => notice(`«${film.title}» добавлен в бэклог.`));
    });

    randomizerOptions().then(options => {
        if (!root.isConnected || !root.closest('dialog')?.open) return;
        const names = (entries, field) => [...new Set((entries || []).map(entry => entry[field]).filter(Boolean))]
            .sort((a, b) => a.localeCompare(b, 'ru'));
        const addOptions = (select, entries) => select.append(...entries.map(name => new Option(name, name)));
        addOptions(genres, names(options.genres, 'genre'));
        addOptions(country, names(options.countries, 'country'));
        genres.disabled = !genres.options.length;
    }).catch(() => {});
    pick();
    return {
        update: updateAdd,
        dispose() {
            sequence++;
            animation?.cancel();
        }
    };
}
