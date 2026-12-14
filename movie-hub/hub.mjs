import '../movie-select.js?v=20261215cards';
import { bindFilmDrag } from './drag.mjs';
import { average, createBacklogStore, movePriority, normalize, profilesFrom, project, suggestedGroup } from './model.mjs';
import { mountNextScreenings } from './next-screenings.mjs';
import { button, escape, galleryTile, historyRow, showImageFallback, values } from './views.mjs';

const collator = new Intl.Collator('ru', { sensitivity: 'base', numeric: true });
const byTitle = (a, b) => collator.compare(a.info.title, b.info.title);
const viewPreference = 'kinosreda.backlog.view';

export function mountMovieHub(root, { db, user, events, subscribe, store, videoUrl, placeholders, tab: initialTab }) {
    const get = selector => root.querySelector(selector);
    const next = get('#movieNext');
    const library = get('#movieLibrary');
    const history = get('#movieHistory');
    const cinemaPanel = get('#movieCinemaPanel');
    const catalog = cinemaPanel.querySelector('iframe');
    const catalogMessages = new AbortController();
    const libraryControls = get('.movie-library-controls');
    const alert = get('#movieHubAlert');
    const filterGroups = get('#movieFilterGroups');
    const tabs = [...root.querySelectorAll('[data-tab]')];
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const pendingMoves = [];
    const cardMarkup = new WeakMap();
    const cardAnimations = new WeakMap();
    let priorityVersion;
    let acknowledgedPriority;
    let nextScreenings;
    let tab = 'library';
    let profiles = [];
    let state = project();
    let raw;
    let noticeTimer;
    let view = 'grid';
    try {
        if (localStorage.getItem(viewPreference) === 'list') view = 'list';
    } catch { /* Storage may be unavailable in a restricted browser session. */ }
    let needsRender = true;
    let dialogs;
    let errorText = '';
    let live = true;
    const rendered = new WeakMap();
    if (library.getAttribute('aria-busy') === 'true') {
        rendered.set(library, placeholders.library);
        rendered.set(next, placeholders.next);
    }
    const writers = Object.fromEntries(Object.entries(store || createBacklogStore(db.ref('backlog'))).map(([key, write]) => [key, (...args) =>
        live ? write(...args) : Promise.reject(new Error('offline'))
    ]));

    function update(element, content) {
        if (rendered.get(element) === content) return;
        rendered.set(element, content);
        element.innerHTML = content;
    }

    function group() {
        const ids = state.group.length ? state.group : suggestedGroup(profiles, events());
        return ids.map(id => profiles.find(person => person.id === id)).filter(Boolean);
    }

    function screeningGroup(date) {
        if (state.group.length) return group();
        const attendees = events()?.[date]?.attendees || {};
        const forDate = profiles.filter(person => Object.hasOwn(attendees, person.name));
        if (forDate.length) return forDate;
        const members = group();
        if (members.length) return members;
        return profiles.filter(person => person.id === user()?.id);
    }

    function notice(message) {
        clearTimeout(noticeTimer);
        alert.textContent = message;
        noticeTimer = setTimeout(() => { alert.textContent = ''; }, 4600);
    }

    function options(select, items, all) {
        const previous = select.value;
        const markup = `<option value="">${all}</option>` + items.map(item => `<option value="${escape(item)}">${escape(item)}</option>`).join('');
        if (rendered.get(select) === markup) return;
        update(select, markup);
        if (items.map(String).includes(previous)) select.value = previous;
    }

    function genres(movies) {
        return [...new Set(movies.flatMap(movie => values(movie.info.genres)))].sort(collator.compare);
    }

    for (const select of root.querySelectorAll('select')) {
        const wrapper = document.createElement('span');
        wrapper.className = 'custom-select movie-hub-select';
        select.before(wrapper);
        wrapper.append(select);
    }
    window.MovieSelect?.init();
    root.querySelectorAll('.movie-hub-select select').forEach(select => select.movieSelect?.menu.classList.add('movie-hub-select-menu'));

    function updateViewControls() {
        library.dataset.view = view;
        libraryControls.querySelectorAll('button[data-view]').forEach(element => {
            const selected = element.dataset.view === view;
            element.classList.toggle('is-active', selected);
            element.setAttribute('aria-pressed', String(selected));
        });
    }
    updateViewControls();

    function railButtons(rail) {
        const vertical = view === 'list';
        const offset = vertical ? rail.scrollTop : rail.scrollLeft;
        const max = vertical ? rail.scrollHeight - rail.clientHeight : rail.scrollWidth - rail.clientWidth;
        const [previous, next] = rail.parentElement.querySelectorAll('[data-scroll]');
        previous.disabled = offset < 2;
        next.disabled = offset >= max - 2;
    }

    function syncTabVisibility() {
        next.hidden = tab !== 'library';
        for (const item of tabs) {
            const active = item.dataset.tab === tab;
            item.setAttribute('aria-selected', String(active));
            item.tabIndex = active ? 0 : -1;
            get('#' + item.getAttribute('aria-controls')).hidden = !active;
        }
    }

    function setTab(selected, focus = false) {
        if (!tabs.some(item => item.dataset.tab === selected)) selected = 'library';
        if (selected !== 'cinema' && cinemaPanel.hasAttribute('data-detail-open')) {
            cinemaPanel.removeAttribute('data-detail-open');
            sendCatalog({ type: 'video:catalog-dismiss' });
        }
        tab = selected;
        root.dataset.tab = tab;
        syncTabVisibility();
        if (tab === 'cinema' && !catalog.hasAttribute('src')) {
            const url = new URL(videoUrl?.() || 'video.html', location.href);
            url.searchParams.set('catalogEmbed', '1');
            catalog.src = url.href;
        }
        const url = new URL(location.href);
        if (url.searchParams.get('page') === 'backlog') {
            if (tab === 'library') url.searchParams.delete('movieTab');
            else url.searchParams.set('movieTab', tab);
            if (url.href !== location.href) window.history.replaceState(window.history.state, '', url);
        }
        root.closest('.content-shell')?.scrollTo({ top: 0, behavior: 'instant' });
        window.MovieSelect?.closeAll();
        syncTabVisibility();
        if (focus) tabs.find(item => item.dataset.tab === tab)?.focus();
        render();
    }

    function reconcileTiles(movies) {
        const oldCards = new Map([...library.querySelectorAll(':scope > [data-priority-slot]')].map(card => [card.dataset.prioritySlot, card]));
        const content = movies.map(movie => {
            const markup = galleryTile(movie);
            const existing = oldCards.get(movie.id);
            if (cardMarkup.get(existing) === markup) return existing;
            const template = document.createElement('template');
            template.innerHTML = markup;
            const card = template.content.firstElementChild;
            cardMarkup.set(card, markup);
            return card;
        });
        if (content.length === library.children.length && content.every((card, index) => card === library.children[index])) return;
        const top = library.scrollTop;
        const left = library.scrollLeft;
        const focus = library.contains(document.activeElement) ? document.activeElement : null;
        const orderedCards = new Set(content);
        const bounds = library.getBoundingClientRect();
        const positions = new Map();
        for (const card of oldCards.values()) {
            if (!orderedCards.has(card) || reduced.matches) continue;
            const rect = card.getBoundingClientRect();
            if (rect.left < bounds.right && rect.right > bounds.left && rect.top < bounds.bottom && rect.bottom > bounds.top) {
                positions.set(card, rect);
            }
        }
        for (const card of oldCards.values()) cardAnimations.get(card)?.cancel();
        [...library.children].filter(card => !orderedCards.has(card)).forEach(card => card.remove());
        let cursor = library.firstElementChild;
        for (const card of content) {
            if (card === cursor) cursor = cursor.nextElementSibling;
            else if (library.moveBefore && card.parentNode === library) library.moveBefore(card, cursor);
            else library.insertBefore(card, cursor);
        }
        if (focus?.isConnected && document.activeElement !== focus) focus.focus({ preventScroll: true });
        if (library.scrollLeft !== left || library.scrollTop !== top) library.scrollTo(left, top);
        const offsets = [...positions].map(([card, previous]) => {
            const current = card.getBoundingClientRect();
            return { card, x: previous.left - current.left, y: previous.top - current.top };
        });
        for (const { card, x, y } of offsets) {
            if (Math.abs(x) + Math.abs(y) < 1) continue;
            cardAnimations.set(card, card.animate(
                [{ transform: `translate3d(${x}px,${y}px,0)` }, { transform: 'none' }],
                { duration: 245, easing: 'cubic-bezier(.2,.75,.25,1)' }
            ));
        }
    }

    function renderLibrary() {
        if (!raw || tab !== 'library') return;
        options(get('#movieHubGenre'), genres(state.backlog), 'Все жанры');
        options(get('#movieHubYear'), [...new Set(state.backlog.map(movie => movie.info.year).filter(Boolean))].sort((a, b) => b - a), 'Все годы');
        const query = normalize(get('#movieHubSearch').value);
        const genre = get('#movieHubGenre').value;
        const year = get('#movieHubYear').value;
        const minScore = Number(get('#movieHubRating').value);
        const candidates = get('#movieHubCandidates').checked;
        const by = get('#movieHubSort').value;
        const byId = new Map(state.backlog.map(movie => [movie.id, movie]));
        const ids = pendingMoves.reduce((order, { id, anchorId, after }) => movePriority(order, id, anchorId, after),
            acknowledgedPriority || state.priority);
        const movies = by === 'priority' ? ids.map(id => byId.get(id)).filter(Boolean) : state.backlog;
        const filtered = movies.filter(({ info, candidate }) =>
            normalize(`${info.title} ${info.original || ''}`).includes(query) &&
            (!genre || values(info.genres).includes(genre)) && (!year || String(info.year) === year) &&
            (!minScore || Number(info.kinopoisk) >= minScore) && (!candidates || candidate));
        const comparators = {
            added: (a, b) => (b.card.timestamp || 0) - (a.card.timestamp || 0),
            title: byTitle,
            rating: (a, b) => (b.info.kinopoisk || 0) - (a.info.kinopoisk || 0),
            year: (a, b) => (b.info.year || 0) - (a.info.year || 0)
        };
        if (by !== 'priority') filtered.sort((a, b) => comparators[by](a, b) || byTitle(a, b));
        if (filtered.length) {
            rendered.delete(library);
            reconcileTiles(filtered);
        } else {
            update(library, state.backlog.length ? '<p class="movie-empty">По этим фильтрам ничего не найдено.</p>' :
                `<div class="movie-empty"><p>Бэклог пока пуст.</p>${button('Добавить фильм', 'plus', 'add')}</div>`);
        }
        railButtons(library);
    }

    function renderHistory() {
        if (!raw || tab !== 'history') return;
        options(get('#movieHistoryGenre'), genres(state.history.map(session => session.movie)), 'Все жанры');
        const genre = get('#movieHistoryGenre').value;
        const since = get('#movieHistorySince').value;
        const until = get('#movieHistoryUntil').value;
        const min = Number(get('#movieHistoryScore').value);
        const by = get('#movieHistorySort').value;
        const filtered = state.history.filter(session =>
            (!genre || values(session.movie.info.genres).includes(genre)) && (!since || session.date >= since) &&
            (!until || session.date && session.date <= until) && (!min || average(session.ratings) >= min));
        const comparators = {
            latest: (a, b) => b.date.localeCompare(a.date) || b.timestamp - a.timestamp,
            oldest: (a, b) => Number(Boolean(b.date)) - Number(Boolean(a.date)) || a.date.localeCompare(b.date),
            rating: (a, b) => (average(b.ratings) || 0) - (average(a.ratings) || 0)
        };
        filtered.sort((a, b) => comparators[by](a, b) || b.date.localeCompare(a.date) || byTitle(a.movie, b.movie));
        const members = group();
        update(history, filtered.length ? filtered.map(session => historyRow(session, profiles, members, user())).join('') :
            `<p class="movie-empty">${state.history.length ? 'По этим фильтрам ничего не найдено.' : 'Здесь появятся просмотренные фильмы и оценки участников.'}</p>`);
    }

    function render() {
        syncTabVisibility();
        if (root.closest('[hidden]')) {
            needsRender = true;
            return;
        }
        needsRender = false;
        const busy = String(!raw && !errorText);
        library.setAttribute('aria-busy', busy);
        history.setAttribute('aria-busy', busy);
        if (!raw) {
            const error = errorText ? `<div class="movie-empty" role="alert"><p>${escape(errorText)}</p>${button('Повторить', 'refresh', 'retry')}</div>` : '';
            update(next, error || placeholders.next);
            update(history, error || placeholders.history);
            update(library, errorText ? '' : placeholders.library);
            return;
        }
        nextScreenings ||= mountNextScreenings(next, reduced);
        nextScreenings.render(state, group());
        renderLibrary();
        renderHistory();
        dialogs?.updated();
    }

    function apply(value) {
        raw = value || {};
        state = project(raw, profiles);
        const version = JSON.stringify(state.priority);
        if (version !== priorityVersion) {
            priorityVersion = version;
            acknowledgedPriority = undefined;
        }
        render();
        if (catalog.hasAttribute('src')) sendCatalogState();
    }

    const stopUsers = db.ref('users');
    stopUsers.on('value', snapshot => {
        profiles = profilesFrom(snapshot.val());
        const me = user();
        if (me?.id && me.name && !profiles.some(person => person.id === me.id)) profiles.push(me);
        if (raw) apply(raw);
    });
    const connected = db.ref('.info/connected');
    connected.on('value', snapshot => {
        live = !!snapshot.val();
        if (!live && raw) notice('Нет связи с Firebase. Сохранение возобновится после подключения.');
    });

    async function watchedMovies() {
        const username = String(user()?.id || '').trim().toLowerCase().replace(/[^a-z0-9а-яё_-]+/gi, '_').slice(0, 80);
        let personal = {};
        if (username && live) {
            let timer;
            try {
                const ref = db.ref(`movieLibrary/${username}/watched`);
                personal = await Promise.race([
                    ref.once('value').then(snapshot => snapshot.val() || {}),
                    new Promise(resolve => { timer = setTimeout(() => resolve({}), 450); })
                ]);
            } catch { /* The communal history is already available. */ }
            finally { clearTimeout(timer); }
        }
        return [...new Set([...state.history.map(item => item.movie.info.externalId),
            ...Object.values(personal).map(item => item?.id)].map(String).filter(id => /^\d+$/.test(id)))];
    }

    async function open(action, id, session) {
        if (action === 'retry') {
            try {
                errorText = '';
                render();
                apply((await db.ref('backlog').once('value')).val());
            } catch {
                errorText = 'Не удалось загрузить коллекцию.';
                render();
            }
            return;
        }
        if (!raw || !user()?.id) return;
        try {
            const controls = await getDialogs();
            const handler = action === 'add' ? controls.lookup : controls[action];
            if (typeof handler === 'function') handler(id || undefined, session);
        } catch {
            notice('Не удалось открыть окно. Попробуйте ещё раз.');
        }
    }

    async function getDialogs() {
        if (!dialogs) {
            const { createDialogs } = await import('./dialogs.mjs?v=20261215details');
            dialogs ||= createDialogs(root, {
                state: () => state, user, group, screeningGroup, profiles: () => profiles, notice,
                store: writers, watchedMovies, videoUrl
            });
        }
        return dialogs;
    }

    function sendCatalog(data) {
        catalog.contentWindow?.postMessage(data, location.origin);
    }

    function sendCatalogState() {
        sendCatalog({ type: 'video:catalog-backlog', ids: state.movies
            .filter(movie => movie.status !== 'removed' && movie.info.externalId)
            .map(movie => String(movie.info.externalId)) });
    }

    window.addEventListener('message', async event => {
        if (event.origin !== location.origin || event.source !== catalog.contentWindow) return;
        const { type, id, title, mediaType, open: detailOpen } = event.data || {};
        if (type === 'video:catalog-ready') return sendCatalogState();
        if (type === 'video:catalog-detail') {
            cinemaPanel.toggleAttribute('data-detail-open', detailOpen === true && tab === 'cinema' && !root.closest('[hidden]'));
            return;
        }
        if (tab !== 'cinema' || root.closest('[hidden]') || !/^[1-9]\d{0,11}$/.test(id)) return;
        if (type === 'video:catalog-play') {
            const controls = await getDialogs();
            if (tab === 'cinema' && !root.closest('[hidden]')) controls.playCatalog(id, String(title || '').slice(0, 160));
        }
        if (type !== 'video:catalog-add') return;
        let message = 'Не удалось добавить фильм. Повторите попытку.';
        try {
            const userInfo = user();
            if (!raw || !userInfo?.id || !live) throw new Error('offline');
            const { details, withTrailer } = await import('./kinopoisk.mjs');
            const info = await details(id).catch(() => ({
                title: typeof title === 'string' && title.trim().slice(0, 160),
                externalId: id,
                catalogStatus: 'partial'
            }));
            if (!info.title) throw new Error('missing_title');
            info.url ||= `https://www.kinopoisk.ru/${mediaType === 'tv' ? 'series' : 'film'}/${id}/`;
            const result = await writers.add(await withTrailer(info), userInfo);
            if (result.saved || result.duplicate) {
                sendCatalog({ type: 'video:catalog-added', id });
                notice(result.saved ? `«${info.title}» добавлен в бэклог.` : 'Фильм уже есть в коллекции.');
                return;
            }
        } catch {
            if (!raw || !live) message = 'Бэклог временно недоступен. Повторите попытку чуть позже.';
        }
        sendCatalog({ type: 'video:catalog-add-failed', id, message });
    }, { signal: catalogMessages.signal });

    get('#movieHubAddButton').addEventListener('click', () => open('add'));
    root.addEventListener('click', event => {
        const tabButton = event.target.closest('[data-tab]');
        if (tabButton) setTab(tabButton.dataset.tab);
        const scrollButton = event.target.closest('[data-scroll]');
        if (scrollButton) {
            const rail = get('#' + scrollButton.getAttribute('aria-controls'));
            const sign = scrollButton.dataset.scroll === 'next' ? 1 : -1;
            const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
            const vertical = view === 'list';
            rail.scrollBy(vertical ? { top: rail.clientHeight * sign, behavior } : { left: rail.clientWidth * .86 * sign, behavior });
        }
        const trigger = event.target.closest('[data-action]');
        if (trigger) open(trigger.dataset.action, trigger.dataset.id, trigger.dataset.session);
        const viewButton = event.target.closest('[data-view]');
        if (viewButton?.matches('button') && view !== viewButton.dataset.view) {
            view = viewButton.dataset.view;
            try {
                localStorage.setItem(viewPreference, view);
            } catch { /* Keep the selected view for the current session. */ }
            updateViewControls();
            library.scrollTo(0, 0);
            renderLibrary();
            if (!matchMedia('(prefers-reduced-motion: reduce)').matches) library.animate(
                [{ opacity: .58, transform: 'translateY(5px)' }, { opacity: 1, transform: 'translateY(0)' }],
                { duration: 210, easing: 'ease-out' }
            );
        }
    });
    root.addEventListener('error', showImageFallback, true);
    tabs.forEach((item, index) => item.addEventListener('keydown', event => {
        const targets = { ArrowLeft: (index + tabs.length - 1) % tabs.length, ArrowRight: (index + 1) % tabs.length, Home: 0, End: tabs.length - 1 };
        if (!Object.hasOwn(targets, event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        setTab(tabs[targets[event.key]].dataset.tab, true);
    }));
    get('#movieHubSearch').addEventListener('input', () => {
        library.scrollTo(0, 0);
        renderLibrary();
    });
    for (const control of [...filterGroups.querySelectorAll('input,select'), get('#movieHubSort')]) {
        control.addEventListener('change', () => {
            library.scrollTo(0, 0);
            renderLibrary();
        });
    }
    const historyChanged = () => {
        root.closest('.content-shell')?.scrollTo({ top: 0, behavior: 'instant' });
        renderHistory();
    };
    get('.movie-history-filters').addEventListener('change', historyChanged);
    get('#movieHistorySort').addEventListener('change', historyChanged);

    const railSizes = new ResizeObserver(entries => entries.forEach(({ target }) => railButtons(target)));
    railSizes.observe(library);
    library.addEventListener('scroll', () => railButtons(library), { passive: true });

    bindFilmDrag(library, {
        source: '[data-film-drag]',
        scroller: library,
        outerScroller: root.closest('.content-shell'),
        horizontal: () => view === 'grid',
        start(handle) {
            const movie = state.backlog.find(item => item.id === handle.dataset.filmDrag);
            const poster = handle.querySelector('.movie-poster img');
            return movie && { id: movie.id, title: movie.info.title, poster: poster?.naturalWidth ? poster.currentSrc : '' };
        },
        locate(hit, x, y, film) {
            if (hit && next.contains(hit)) return { element: next, edge: 'schedule' };
            if (get('#movieHubSort').value !== 'priority') return null;
            const element = hit?.closest('[data-priority-slot]');
            if (!element || !library.contains(element) || element.dataset.prioritySlot === film.id) return null;
            const bounds = element.getBoundingClientRect();
            const after = view === 'grid' ? x > bounds.left + bounds.width / 2 : y > bounds.top + bounds.height / 2;
            return { element, edge: after ? 'after' : 'before' };
        },
        drop(film, target) {
            if (target.edge === 'schedule') {
                open('scheduleFromDrop', film.id);
                return;
            }
            queuePriorityMove({ id: film.id, anchorId: target.element.dataset.prioritySlot, after: target.edge === 'after' });
        }
    });

    function queuePriorityMove(move) {
        pendingMoves.push(move);
        renderLibrary();
        if (pendingMoves.length === 1) savePriorityMoves();
    }

    async function savePriorityMoves() {
        while (pendingMoves.length) {
            const { id, anchorId, after } = pendingMoves[0];
            const version = priorityVersion;
            try {
                const result = await writers.reorder(id, anchorId, after);
                if (result.saved) {
                    if (version === priorityVersion) acknowledgedPriority = result.priority;
                } else notice('Список изменился. Перетащите фильм снова.');
            } catch {
                notice('Не удалось сохранить порядок. Попробуйте ещё раз.');
            }
            pendingMoves.shift();
            renderLibrary();
        }
    }

    const fine = matchMedia('(pointer: fine)');
    root.addEventListener('pointermove', event => {
        const trigger = event.target.closest('.movie-hero-poster, .movie-tile-cover, .movie-history-poster');
        const poster = trigger?.querySelector('.movie-poster--case');
        if (!poster || event.buttons || !fine.matches || reduced.matches) return;
        const bounds = trigger.getBoundingClientRect();
        poster.style.setProperty('--tilt-x', `${6 - (event.clientY - bounds.top) / bounds.height * 12}deg`);
        poster.style.setProperty('--tilt-y', `${(event.clientX - bounds.left) / bounds.width * 15 - 7.5}deg`);
    });
    root.addEventListener('pointerout', event => {
        const trigger = event.target.closest('.movie-hero-poster, .movie-tile-cover, .movie-history-poster');
        const poster = trigger?.querySelector('.movie-poster--case');
        if (poster && !trigger.contains(event.relatedTarget)) {
            poster.style.removeProperty('--tilt-x');
            poster.style.removeProperty('--tilt-y');
        }
    });
    setTab(initialTab || 'library');
    const stopBacklog = subscribe(apply, () => {
        errorText = 'Не удалось загрузить коллекцию.';
        if (raw) notice(errorText);
        else render();
    });
    return {
        show(selected = tab) {
            if (selected !== tab) setTab(selected);
            else if (needsRender) render();
        },
        eventsChanged() {
            if (!raw || needsRender) return;
            if (root.closest('[hidden]')) {
                needsRender = true;
                return;
            }
            nextScreenings?.render(state, group());
            renderHistory();
            dialogs?.updated();
        },
        dispose() {
            stopBacklog?.();
            stopUsers.off();
            connected.off();
            railSizes.disconnect();
            nextScreenings?.dispose();
            catalogMessages.abort();
            catalog.removeAttribute('src');
        }
    };
}
