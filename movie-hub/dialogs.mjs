import { dateKey, duplicate, normalize, planVersion } from './model.mjs';
import { mountCalendar, mountDatePicker } from './calendar.mjs';
import { mountRandomizer, randomizerMarkup } from './randomizer.mjs';
import { staff, withTrailer } from './kinopoisk.mjs';
import { avatar, button, escape, facts, filmCredits, formatDate, icon, image, kinopoiskBadge, participantList, peopleFor, safeUrl, showImageFallback, values } from './views.mjs';

const field = (name, label, value, attrs = '') => `<label>${label}<input name="${name}" value="${escape(value)}" ${attrs}></label>`;
const textarea = (name, label, value, limit) => `<label>${label}<textarea name="${name}" maxlength="${limit}" rows="3">${escape(value)}</textarea></label>`;
const submit = (label, name = 'check') => `<button type="submit" class="movie-hub-button movie-hub-button--primary">${icon(name)}<span>${label}</span></button>`;
const errorMessage = error => error?.limited
    ? 'Кинопоиск ограничил число запросов. Попробуйте немного позже.'
    : 'Кинопоиск временно недоступен. Попробуйте ещё раз.';

export function createDialogs(root, app) {
    const dialog = document.createElement('dialog');
    dialog.className = 'movie-dialog';
    dialog.setAttribute('aria-labelledby', 'movieDialogTitle');
    document.body.append(dialog);
    dialog.addEventListener('error', showImageFallback, true);
    let revision = 0;
    let restore;
    let busy = false;
    let liveContent;
    let disposeContent;
    let leavePlayer;

    function clearContent() {
        disposeContent?.();
        disposeContent = undefined;
        liveContent = null;
        leavePlayer = undefined;
        window.MovieSelect.destroyWithin(dialog);
    }

    dialog.addEventListener('close', () => {
        if (dialog.open) return;
        revision++;
        clearContent();
        delete document.body.dataset.movieDialogOpen;
        const target = typeof restore === 'function' ? restore() : restore;
        (target?.isConnected ? target : root.querySelector('#movieHubAddButton'))?.focus({ preventScroll: true });
    });
    dialog.addEventListener('cancel', event => {
        if (busy) event.preventDefault();
        else if (leavePlayer) {
            event.preventDefault();
            leavePlayer();
        }
    });
    dialog.addEventListener('click', event => {
        if (event.target === dialog || event.target.closest('[data-close]')) {
            if (busy) return;
            if (leavePlayer) leavePlayer();
            else dialog.close();
        }
    });

    function open(title, content, variant = '') {
        if (!dialog.open) {
            const old = document.activeElement;
            const data = { ...old?.dataset };
            restore = () => old?.isConnected ? old : [...root.querySelectorAll('[data-action]')].find(element =>
                element.dataset.action === data.action && element.dataset.id === data.id && element.dataset.session === data.session);
        }
        const version = ++revision;
        busy = false;
        clearContent();
        dialog.classList.remove('movie-dialog--randomizer', 'movie-dialog--playback');
        dialog.classList.toggle('movie-dialog--calendar', variant === 'calendar');
        dialog.classList.toggle('movie-dialog--film', variant === 'film');
        dialog.innerHTML = `<div class="movie-dialog-card">
            <div class="movie-dialog-head"><h2 id="movieDialogTitle" tabindex="-1">${escape(title)}</h2>
                <button class="movie-hub-icon-button" type="button" data-close aria-label="Закрыть">${icon('close')}</button></div>
            <div class="movie-dialog-body">${content}<p class="movie-dialog-status" role="status"></p></div>
        </div>`;
        if (!dialog.open) dialog.showModal();
        document.body.dataset.movieDialogOpen = '';
        (dialog.querySelector('[autofocus]') || dialog.querySelector('h2')).focus({ preventScroll: true });
        return version;
    }

    function status(message) {
        dialog.querySelector('.movie-dialog-status').textContent = message;
    }

    function form(handler) {
        dialog.querySelector('form').addEventListener('submit', event => {
            event.preventDefault();
            const element = event.currentTarget;
            handler(new FormData(element), element, event.submitter);
        });
    }

    function lock(value) {
        busy = value;
        const card = dialog.querySelector('.movie-dialog-card');
        card.inert = value;
        card.toggleAttribute('aria-busy', value);
    }

    async function save(work, after) {
        if (busy) return;
        const version = revision;
        status('Сохраняем…');
        lock(true);
        let result;
        try {
            result = await work();
        } catch {
            if (version !== revision) return;
            lock(false);
            status('Не удалось сохранить. Повторите попытку.');
            return;
        }
        if (version !== revision) return;
        lock(false);
        if (result.saved) {
            dialog.close();
            after?.(result);
        } else if (result.duplicate) {
            const movie = app.state().movies.find(item => item.id === result.duplicate);
            status(movie ? `«${movie.info.title}» уже есть в коллекции.` : 'Этот фильм уже есть в коллекции.');
        } else if (result.conflict) {
            status('Данные изменились у другого участника. Закройте окно и откройте его снова.');
        } else if (result.full) {
            status('На эту дату уже назначено три фильма.');
        } else if (result.invalidDate) {
            status('Укажите корректную дату.');
        } else {
            status('Запись изменилась или недоступна.');
        }
    }

    async function enrich(base, candidate) {
        try {
            const source = await (await import('./kinopoisk.mjs')).details(candidate.externalId);
            const present = Object.fromEntries(Object.entries(source).filter(([, value]) => value && (!Array.isArray(value) || value.length)));
            return { info: { ...candidate, ...base, ...present }, message: source.catalogStatus === 'partial' ? 'Карточка найдена. Список актёров и режиссёров можно загрузить позже.' : '' };
        } catch (error) {
            return { info: { ...candidate, ...base, externalId: candidate.externalId, catalogStatus: 'partial' }, message: errorMessage(error) };
        }
    }

    function lookup(target = null, selectFilm) {
        const version = open(selectFilm ? 'Найти фильм для просмотра' : target ? 'Связать с Кинопоиском' : 'Добавить фильм', `
            <form class="movie-lookup"><label class="movie-search">${icon('search')}
                <input type="search" name="query" aria-label="Название фильма" placeholder="Название фильма" maxlength="120" value="${escape(target?.info.title || '')}" autocomplete="off" autofocus></label>
                ${submit('Найти', 'search')}</form>
            <div class="movie-results" aria-live="polite"></div>
            ${selectFilm ? '' : `<div class="movie-dialog-actions">${button(target ? 'Редактировать вручную' : 'Добавить вручную', 'edit', 'manual')}</div>`}
        `);
        const input = dialog.querySelector('input');
        const results = dialog.querySelector('.movie-results');
        let timer;
        let searchVersion = 0;
        let selectionInFlight = false;

        async function run() {
            clearTimeout(timer);
            const active = ++searchVersion;
            const query = input.value.trim();
            if (query.length < 2) {
                results.innerHTML = '';
                status(query ? 'Введите хотя бы два символа.' : '');
                return;
            }
            status('');
            results.innerHTML = '<p class="movie-result-placeholder" aria-busy="true">Ищем фильмы…</p>';
            try {
                const found = await (await import('./kinopoisk.mjs')).search(query);
                if (revision !== version || active !== searchVersion || selectionInFlight) return;
                results.innerHTML = found.length ? found.map(movie => {
                    const exists = duplicate(app.state().movies.filter(item => item.status !== 'removed'), movie, target?.id);
                    const linked = exists && (exists.info.externalId || exists.status === 'watched' || !target);
                    return `<button type="button" class="movie-result" data-result="${escape(movie.externalId)}">
                        ${image(movie, 'small')}<span><strong>${escape(movie.title)}</strong><small>${facts(movie) || escape(movie.original)}</small></span>
                        <span class="movie-result-extra">${linked ? 'В коллекции' : icon('arrow')}</span></button>`;
                }).join('') : '<p class="movie-result-placeholder">Фильмы не найдены.</p>';
                results.onclick = async event => {
                    const id = event.target.closest('[data-result]')?.dataset.result;
                    const candidate = found.find(movie => movie.externalId === id);
                    if (!candidate || selectionInFlight) return;
                    if (selectFilm) return selectFilm(candidate);
                    const existing = duplicate(app.state().movies.filter(item => item.status !== 'removed'), candidate, target?.id);
                    if (existing?.info.externalId && !target) return details(existing.id);
                    selectionInFlight = true;
                    results.setAttribute('aria-busy', 'true');
                    status('Загружаем карточку…');
                    const editTarget = target || existing;
                    const base = editTarget?.info || {};
                    if (!base.trailerUrl) void withTrailer(candidate);
                    const loaded = await enrich(base, candidate);
                    if (revision !== version) return;
                    if (base.description) loaded.info.description = base.description;
                    editor(editTarget, loaded.info, loaded.message);
                };
            } catch (error) {
                if (revision !== version || active !== searchVersion) return;
                results.replaceChildren();
                status(errorMessage(error));
            }
        }

        input.addEventListener('input', () => {
            searchVersion++;
            clearTimeout(timer);
            timer = setTimeout(run, 330);
        });
        form(run);
        const manual = dialog.querySelector('[data-action="manual"]');
        if (manual) manual.onclick = () => editor(target, target?.info || { title: input.value.trim() });
        if (target) run();
    }

    function editor(movie, info = movie?.info || {}, message = '') {
        const version = open(movie ? 'Редактировать фильм' : 'Добавить в бэклог', `<form class="movie-form">
            ${info.poster ? `<div class="movie-edit-preview">${image(info, 'small')}<strong>${escape(info.title)}</strong></div>` : ''}
            ${field('title', 'Название', info.title, 'required maxlength="160"')}
            ${field('original', 'Оригинальное название', info.original, 'maxlength="160"')}
            <div class="movie-form-grid">${field('year', 'Год выпуска', info.year, 'type="number" min="1870" max="2100"')}
                ${field('duration', 'Длительность, мин', info.duration, 'type="number" min="1" max="10000"')}</div>
            ${textarea('description', 'Описание', info.description, 8000)}
            <details class="movie-extra-fields"><summary>Дополнительные сведения</summary>
                ${field('genres', 'Жанры через запятую', values(info.genres).join(', '), 'maxlength="300"')}
                ${field('countries', 'Страны через запятую', values(info.countries).join(', '), 'maxlength="300"')}
                ${field('directors', 'Режиссёры через запятую', values(info.directors).join(', '), 'maxlength="500"')}
                ${field('cast', 'Актёры через запятую', values(info.cast).join(', '), 'maxlength="1000"')}
                ${field('kinopoisk', 'Оценка Кинопоиска', info.kinopoisk, 'type="number" min="1" max="10" step="0.1"')}
                ${field('poster', 'Ссылка на постер', info.poster, 'type="url" maxlength="2048"')}
                ${field('url', 'Страница фильма', info.url, 'type="url" maxlength="2048"')}
                ${field('trailerUrl', 'Прямая HTTPS-ссылка на трейлер', info.trailerUrl, 'type="url" maxlength="2048"')}
            </details>
            <div class="movie-dialog-actions">${submit(movie ? 'Сохранить' : 'Добавить фильм', movie ? 'check' : 'plus')}
                ${info.catalogStatus === 'partial' ? button('Повторить запрос', 'refresh', 'retry') : ''}
                ${button(movie ? 'Назад' : 'К поиску', 'back', 'back')}</div>
        </form>`);
        status(message);
        dialog.querySelector('[data-action="back"]').onclick = () => movie ? details(movie.id) : lookup();
        const retry = dialog.querySelector('[data-action="retry"]');
        if (retry) retry.onclick = async () => {
            retry.disabled = true;
            status('Загружаем карточку…');
            const loaded = await enrich(info, info);
            if (revision !== version) return;
            // Merge the new response with edits made while the form was open.
            const draft = new FormData(dialog.querySelector('form'));
            for (const [key, value] of draft) {
                const old = Array.isArray(info[key]) ? info[key].join(', ') : String(info[key] ?? '');
                if (value !== old) loaded.info[key] = value;
            }
            editor(movie, loaded.info, loaded.message);
        };
        form(data => {
            const read = key => String(data.get(key) || '').trim();
            const patch = { ...info };
            for (const key of ['title', 'original', 'description']) patch[key] = read(key);
            if (!patch.title) return status('Введите название фильма.');
            for (const key of ['year', 'duration', 'kinopoisk']) patch[key] = Number(read(key)) || null;
            for (const key of ['genres', 'countries', 'directors', 'cast']) patch[key] = values(read(key));
            for (const key of ['poster', 'url']) {
                if (read(key) && !safeUrl(read(key))) return status('Введите ссылку с http или https.');
                patch[key] = read(key);
            }
            const trailerUrl = read('trailerUrl');
            if (trailerUrl && !safeUrl(trailerUrl).startsWith('https://')) return status('Введите HTTPS-ссылку на трейлер.');
            if (trailerUrl || info.trailerUrl) patch.trailerUrl = trailerUrl;
            if (patch.poster !== (info.poster || '')) patch.thumbnail = patch.poster;
            save(async () => {
                const enriched = movie?.info.trailerUrl && !trailerUrl ? patch : await withTrailer(patch);
                return movie ? app.store.edit(movie.id, enriched) : app.store.add(enriched, app.user());
            },
                () => app.notice(movie ? 'Карточка обновлена.' : 'Фильм добавлен в бэклог.'));
        });
    }

    function details(id, sessionId) {
        const state = app.state();
        const movie = state.movies.find(item => item.id === id);
        if (!movie) return;
        const info = movie.info;
        const past = state.history.filter(session => session.movieId === id).sort((a, b) => b.date.localeCompare(a.date));
        const session = past.find(item => item.id === sessionId) || past[0];
        const url = safeUrl(info.url);
        const plan = state.plans.find(item => item.movieId === id);
        const inBacklog = state.backlog.some(item => item.id === id);
        const { author, authorId } = movie.card;
        const profiles = app.profiles();
        const authorProfile = profiles.find(person => person.id === authorId || person.id === author)
            || profiles.find(person => normalize(person.name) === normalize(author));
        const attributed = authorProfile || (author ? { name: author } : null);
        const definitions = [
            ['Страны', values(info.countries).join(', ')], ['Жанры', values(info.genres).join(', ')],
            ['Исходная колонка', movie.interrupted || (movie.column && !movie.legacyWatched && !movie.legacyQueued && !['новые', 'бэклог'].includes(normalize(movie.column))) ? movie.column : '']
        ];
        const canRate = session && (session.id === 'legacy' || Object.hasOwn(session.participants || {}, app.user()?.id));
        const legacyNote = !session && (movie.card.ratings || movie.card.reviews || movie.card.rating > 0);
        const version = open(info.title, `<div class="movie-detail-top">${image(info, 'large')}<div class="movie-detail-copy">
            ${info.original && info.original !== info.title ? `<p class="movie-detail-original">${escape(info.original)}</p>` : ''}
            ${facts(info) ? `<p class="movie-facts">${facts(info)}</p>` : ''}
            <div class="movie-detail-badges">
                ${info.kinopoisk ? (url ? `<a class="movie-detail-kp" href="${escape(url)}" target="_blank" rel="noopener noreferrer">${kinopoiskBadge(info.kinopoisk, true)}${icon('link')}</a>` : kinopoiskBadge(info.kinopoisk, true)) : ''}
                ${attributed ? `<div class="movie-detail-author">${avatar(attributed)}<span><small>Добавил</small><strong>${escape(attributed.name)}</strong></span></div>` : ''}
            </div>
            <div class="movie-dialog-actions movie-detail-primary">
                ${button('Смотреть', 'play', 'play', { primary: true })}
                ${movie.status !== 'removed' ? button(plan?.date ? 'Перенести' : movie.status === 'watched' ? 'Запланировать снова' : 'Назначить дату', 'calendar', 'schedule') : ''}
            </div>
            ${info.description ? `<p class="movie-detail-description">${escape(info.description)}</p>` : ''}
            <dl class="movie-detail-facts">${definitions.filter(([, value]) => value).map(([name, value]) => `<div><dt>${name}</dt><dd>${escape(value)}</dd></div>`).join('')}</dl>
            ${url && !info.kinopoisk ? `<a class="movie-source-link" href="${escape(url)}" target="_blank" rel="noopener noreferrer">Кинопоиск ${icon('link')}</a>` : ''}
        </div></div>
        <div class="movie-film-credits">${filmCredits(info)}</div>
        ${session ? `<section class="movie-dialog-section"><h3>Просмотр · ${formatDate(session.date)}</h3>
            ${session.plannedDate && session.plannedDate !== session.date ? `<p class="movie-muted">Изначально назначен на ${formatDate(session.plannedDate)}</p>` : ''}
            <div data-session-people></div>
            ${canRate ? button('Моя оценка', 'star', 'rate') : ''}
            ${past.length > 1 ? `<details class="movie-extra-fields"><summary>Другие просмотры</summary>${past.filter(item => item !== session).map(item => button(formatDate(item.date), 'calendar', 'other', { session: item.id })).join('')}</details>` : ''}
        </section>` : ''}
        ${legacyNote ? `<details class="movie-extra-fields"><summary>Оценки и отзывы из старой карточки</summary>
            ${participantList([...new Set([...Object.keys(movie.card.ratings || {}), ...Object.keys(movie.card.reviews || {}), ...(movie.card.rating > 0 && !Object.keys(movie.card.ratings || {}).length && movie.card.author ? [movie.card.author] : [])])].map(name => ({
                name, score: Number(movie.card.ratings?.[name] || (movie.card.author === name && !Object.keys(movie.card.ratings || {}).length ? movie.card.rating : 0)) || null,
                comment: movie.card.reviews?.[name]?.text
            })))}</details>` : ''}
        <details class="movie-extra-fields movie-detail-manage"><summary>Управление карточкой</summary>
        <div class="movie-dialog-actions">
            ${plan ? button('Вернуть в бэклог', 'back', 'unschedule') : inBacklog ? button(movie.candidate ? 'Убрать из кандидатов' : 'В кандидаты', 'bookmark', 'candidate') : ''}
            ${inBacklog ? button('Удалить из бэклога', 'trash', 'remove') : ''}
            ${button('Редактировать', 'edit', 'edit')}
            ${!info.externalId ? button('Найти в Кинопоиске', 'search', 'lookup') : info.catalogStatus === 'partial' ? button('Дозагрузить сведения', 'refresh', 'refresh') : ''}
        </div></details>`, 'film');
        const credits = dialog.querySelector('.movie-film-credits');
        credits.addEventListener('wheel', event => {
            const rail = event.target.closest('.movie-credit-rail');
            if (!rail || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
            const from = rail.scrollLeft;
            rail.scrollLeft += event.deltaY;
            if (rail.scrollLeft !== from) event.preventDefault();
        }, { passive: false });
        if (info.externalId) staff(info.externalId).then(people => {
            if (dialog.open && revision === version) {
                const markup = filmCredits(info, people);
                if (credits.innerHTML !== markup) credits.innerHTML = markup;
            }
        }).catch(() => {});
        if (session) liveContent = () => {
            const latest = app.state().history.find(item => item.movieId === id && item.id === session.id);
            const holder = dialog.querySelector('[data-session-people]');
            if (latest && holder) holder.innerHTML = participantList(peopleFor(latest, app.profiles(), app.group()));
        };
        liveContent?.();
        const actions = {
            play: () => play(id, session?.id, true),
            rate: () => rate(id, session?.id), edit: () => editor(movie), lookup: () => lookup(movie),
            schedule: () => schedule(id), other: event => details(id, event.currentTarget.dataset.session),
            candidate: () => save(() => app.store.candidate(id, !movie.candidate), () => app.notice(movie.candidate ? 'Фильм убран из кандидатов.' : 'Фильм в списке кандидатов.')),
            unschedule: () => save(() => app.store.unschedule(id, planVersion(plan)), () => app.notice('Фильм возвращён в бэклог.')),
            remove: () => remove(id),
            refresh: async () => {
                const version = revision;
                status('Загружаем карточку…');
                const loaded = await enrich(info, info);
                if (revision === version) editor(movie, loaded.info, loaded.message);
            }
        };
        dialog.querySelectorAll('[data-action]').forEach(element => {
            element.onclick = actions[element.dataset.action];
        });
    }

    function play(id, sessionId, fromDetail = false) {
        const movie = app.state().movies.find(item => item.id === id);
        if (!movie) return;
        const back = () => {
            if (fromDetail) {
                details(id, sessionId);
                dialog.querySelector('[data-action="play"]')?.focus();
            } else dialog.close();
        };
        const showPlayer = externalId => playCatalog(externalId, movie.info.title, back, fromDetail);
        const externalId = String(movie.info.externalId || '');
        if (/^\d+$/.test(externalId)) return showPlayer(externalId);
        const page = safeUrl(movie.info.url);
        const fromLink = page.match(/^https?:\/\/(?:www\.)?kinopoisk\.ru\/(?:film|series)\/(\d+)(?:[/?#]|$)/i)?.[1];
        if (fromLink) return showPlayer(fromLink);
        lookup(movie, candidate => showPlayer(candidate.externalId));
    }

    function playCatalog(id, title, back = () => dialog.close(), fromDetail = false) {
        const url = new URL(app.videoUrl?.() || 'video.html', location.href);
        url.searchParams.set('playerFilm', id);
        open(title || 'Просмотр фильма', `<iframe class="movie-playback-frame" title="Плеер Кино" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe>
            <div class="movie-playback-edge" aria-hidden="true"></div>`);
        dialog.classList.add('movie-dialog--playback');
        const close = dialog.querySelector('[data-close]');
        close.setAttribute('aria-label', fromDetail ? 'Вернуться к карточке' : 'Закрыть плеер');
        const frame = dialog.querySelector('iframe');
        const events = new AbortController();
        const { signal } = events;
        let timer;
        function showControls() {
            close.classList.add('is-visible');
            clearTimeout(timer);
            timer = setTimeout(() => close.classList.remove('is-visible'), 2300);
        }
        for (const name of ['pointermove', 'pointerenter', 'pointerdown']) {
            dialog.addEventListener(name, showControls, { passive: true, signal });
        }
        window.addEventListener('message', event => {
            if (event.origin !== location.origin || event.source !== frame.contentWindow) return;
            if (event.data?.type === 'video:close-backlog-player') back();
            if (event.data?.type === 'video:playback-activity') showControls();
        }, { signal });
        disposeContent = () => {
            clearTimeout(timer);
            events.abort();
            frame.remove();
        };
        leavePlayer = back;
        showControls();
        frame.src = url.href;
    }

    function schedule(id, { replacement, preferredDate } = {}) {
        const state = app.state();
        const movie = state.movies.find(item => item.id === id);
        if (!movie) return;
        const plan = state.plans.find(item => item.movieId === id);
        const initial = plan?.date || replacement?.date || preferredDate || '';
        open(replacement ? 'Заменить фильм' : plan?.date ? 'Перенести сеанс' : 'Назначить сеанс', `<form class="movie-form movie-schedule-form">
            <div class="movie-edit-preview">${image(movie.info, 'small')}<div><strong>${escape(movie.info.title)}</strong>
                ${replacement ? `<p class="movie-muted">«${escape(replacement.title)}» вернётся в бэклог.</p>` : ''}</div></div>
            <div data-date-picker></div>
            <div class="movie-dialog-actions">${submit('Сохранить', 'calendar')}${plan ? button('Вернуть в бэклог', 'back', 'unschedule') : ''}</div></form>`);
        liveContent = mountDatePicker(dialog.querySelector('[data-date-picker]'), app.state, { initial, movieId: id, replacementId: replacement?.id });
        form(data => save(() => app.store.schedule(id, data.get('date'), app.user(), { expected: planVersion(plan), replacement }),
            () => app.notice('Расписание обновлено.')));
        const unschedule = dialog.querySelector('[data-action="unschedule"]');
        if (unschedule) unschedule.onclick = () => save(() => app.store.unschedule(id, planVersion(plan)), () => app.notice('Фильм возвращён в бэклог.'));
    }

    function replace(id) {
        const state = app.state();
        const candidates = state.backlog;
        const plan = id ? state.plans.find(item => item.movieId === id) : state.next;
        if (id && !plan) return;
        const replacement = plan ? {
            id: plan.movieId, version: planVersion(plan), date: plan.date,
            title: state.movies.find(movie => movie.id === plan.movieId).info.title
        } : undefined;
        open(plan ? 'Заменить фильм' : 'Выбрать фильм', `
            <label class="movie-search">${icon('search')}<input type="search" aria-label="Найти в бэклоге" placeholder="Найти в бэклоге" autocomplete="off"></label>
            <div class="movie-results"></div>
            <div class="movie-dialog-actions">${button('Добавить новый фильм', 'plus', 'add')}</div>`);
        const results = dialog.querySelector('.movie-results');
        const input = dialog.querySelector('input');
        function render() {
            const query = normalize(input.value);
            const found = candidates.filter(item => normalize(item.info.title + ' ' + (item.info.original || '')).includes(query));
            results.innerHTML = found.length ? found.map(movie => `<button type="button" class="movie-result" data-id="${escape(movie.id)}">
                ${image(movie.info, 'small')}<span><strong>${escape(movie.info.title)}</strong><small>${facts(movie.info)}</small></span>
                <span class="movie-result-extra">${icon(movie.candidate ? 'bookmark' : 'arrow')}</span></button>`).join('')
                : '<p class="movie-result-placeholder">Подходящих фильмов нет.</p>';
        }
        input.addEventListener('input', render);
        results.onclick = event => {
            const id = event.target.closest('[data-id]')?.dataset.id;
            if (id) schedule(id, { replacement });
        };
        dialog.querySelector('[data-action="add"]').onclick = () => lookup();
        render();
    }

    function scheduleFromDrop(id) {
        const { backlog, next } = app.state();
        if (!backlog.some(movie => movie.id === id)) return;
        const date = new Date();
        date.setDate(date.getDate() + (3 - date.getDay() + 7) % 7);
        schedule(id, { preferredDate: next?.date >= dateKey() ? next.date : dateKey(date) });
    }

    function remove(id) {
        const movie = app.state().backlog.find(item => item.id === id);
        if (!movie) return;
        open('Удалить фильм из бэклога?', `<form class="movie-form">
            <div class="movie-edit-preview">${image(movie.info, 'small')}<strong>${escape(movie.info.title)}</strong></div>
            <div class="movie-dialog-actions"><button type="submit" class="movie-hub-button movie-danger">${icon('trash')}<span>Удалить фильм</span></button>
                ${button('Отмена', 'back', 'cancel')}</div></form>`);
        form(() => save(() => app.store.remove(id, app.user()), () => app.notice('Фильм удалён из бэклога.')));
        dialog.querySelector('[data-action="cancel"]').onclick = () => details(id);
    }


    function calendar() {
        open('Расписание фильмов', '<div data-calendar-root></div>', 'calendar');
        liveContent = mountCalendar(dialog.querySelector('[data-calendar-root]'), app, { status, watch });
    }

    function randomizer() {
        open('Случайный фильм', randomizerMarkup);
        dialog.classList.add('movie-dialog--randomizer');
        const content = mountRandomizer(dialog.querySelector('.movie-randomizer'), app, { status, save, notice: app.notice });
        liveContent = content.update;
        disposeContent = content.dispose;
    }

    function roster(selected) {
        return `<fieldset class="movie-roster"><legend>Участники</legend><div>
            ${app.profiles().map(person => `<label><input name="participants" type="checkbox" value="${escape(person.id)}"
                ${selected.includes(person.id) ? 'checked' : ''}><span>${escape(person.name)}</span></label>`).join('')}
        </div></fieldset>`;
    }

    function group() {
        const selected = app.group().map(person => person.id);
        open('Участники Киносреды', `<form class="movie-form"><p class="movie-muted">Выберите участников для новых сеансов.</p>
            ${roster(selected)}<div class="movie-dialog-actions">${submit('Сохранить состав', 'group')}</div></form>`);
        form(data => {
            const ids = data.getAll('participants');
            if (!ids.length) return status('Выберите участников.');
            save(() => app.store.group(ids), () => app.notice('Состав Киносреды сохранён.'));
        });
    }

    function watch(id) {
        const state = app.state();
        const plan = state.plans.find(item => item.movieId === id);
        const movie = state.movies.find(item => item.id === id);
        if (!plan || !movie) return;
        const date = plan.date && plan.date <= dateKey() ? plan.date : dateKey();
        const selected = app.screeningGroup(date).map(person => person.id);
        open('Отметить просмотренным', `<form class="movie-form">
            <div class="movie-edit-preview">${image(movie.info, 'small')}<strong>${escape(movie.info.title)}</strong></div>
            ${field('date', 'Дата просмотра', date, `type="date" required max="${dateKey()}"`)}
            ${roster(selected)}
            <div class="movie-dialog-actions">${submit('Сохранить просмотр')}</div></form>`);
        form(data => {
            const ids = data.getAll('participants');
            if (!ids.length) return status('Укажите участников просмотра.');
            const participants = Object.fromEntries(app.profiles().filter(person => ids.includes(person.id)).map(person => [person.id, person.name]));
            save(() => app.store.watch(id, data.get('date'), participants, app.user(), planVersion(plan)), result => {
                app.notice('Просмотр добавлен в историю.');
                if (Object.hasOwn(participants, app.user().id)) queueMicrotask(() => rate(id, result.sessionId));
            });
        });
    }

    function rate(id, sessionId) {
        const session = app.state().history.find(item => item.movieId === id && item.id === sessionId);
        const user = app.user();
        if (!session || !user || (session.id !== 'legacy' && !Object.hasOwn(session.participants || {}, user.id))) return;
        const own = session.ratings?.[user.id];
        open('Моя оценка', `<form class="movie-form">
            <div class="movie-edit-preview">${image(session.movie.info, 'small')}<div><strong>${escape(session.movie.info.title)}</strong><p class="movie-muted">${formatDate(session.date)}</p></div></div>
            <fieldset class="movie-score-picker"><legend>Оценка от 1 до 10</legend><div>
                ${Array.from({ length: 10 }, (_, i) => i + 1).map(value => `<label><input type="radio" name="score" value="${value}" required ${value === Math.round(own?.score) ? 'checked' : ''}><span>${value}</span></label>`).join('')}
            </div></fieldset>
            ${textarea('comment', 'Комментарий по желанию', own?.comment, Math.max(500, own?.comment?.length || 0))}
            <div data-session-people></div>
            <div class="movie-dialog-actions">${submit('Сохранить оценку', 'star')}</div></form>`);
        liveContent = () => {
            const latest = app.state().history.find(item => item.movieId === id && item.id === sessionId);
            if (!latest) return;
            const others = peopleFor(latest, app.profiles(), app.group()).filter(person => person.id !== user.id);
            dialog.querySelector('[data-session-people]').innerHTML = others.length ? participantList(others) : '';
        };
        liveContent();
        form(data => save(() => app.store.rate(id, sessionId, user, Number(data.get('score')), String(data.get('comment') || '').trim()),
            () => app.notice('Оценка сохранена.')));
    }

    return { lookup, details, play, playCatalog, schedule, scheduleFromDrop, replace, group, watch, rate, calendar, randomizer, updated: () => liveContent?.() };
}
