import { bindFilmDrag } from './drag.mjs';
import { dailyFilmLimit, dateKey, normalize, planVersion } from './model.mjs';
import { button, escape, formatDate, icon, image } from './views.mjs';

const monthLabel = new Intl.DateTimeFormat('ru', { month: 'long', year: 'numeric' });
const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const renderedMonths = new WeakMap();

const parse = key => new Date(key + 'T12:00:00');
const firstOfMonth = value => new Date(value.getFullYear(), value.getMonth(), 1, 12);

function monthGrid(picker = false) {
    return `<div class="movie-calendar-nav">
        <div><button type="button" class="movie-hub-icon-button" data-month="-1" aria-label="Предыдущий месяц">${icon('left')}</button>
        <button type="button" class="movie-hub-icon-button" data-month="1" aria-label="Следующий месяц">${icon('right')}</button><h3 data-month-label></h3></div>
        <button type="button" class="movie-calendar-today" ${picker ? 'data-clear-date' : 'data-today'}>${picker ? 'Без даты' : 'Сегодня'}</button>
    </div>
    ${picker ? '' : '<p class="movie-calendar-hint" data-calendar-hint role="status"></p>'}
    <div class="movie-calendar-week">${weekdays.map(label => `<span>${label}</span>`).join('')}</div>
    <div class="movie-calendar-days"></div>`;
}

function filmsByDate({ plans, movies }) {
    const byId = new Map(movies.map(movie => [movie.id, movie]));
    const byDate = new Map();
    for (const plan of plans) {
        if (!byDate.has(plan.date)) byDate.set(plan.date, []);
        byDate.get(plan.date).push(byId.get(plan.movieId));
    }
    return byDate;
}

function renderMonth(grid, month, day, today, byDate, { chips, isFull } = {}) {
    const offset = (month.getDay() + 6) % 7;
    const count = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
    const length = Math.ceil((count + offset) / 7) * 7;
    const markup = Array.from({ length }, (_, index) => {
        const value = new Date(month.getFullYear(), month.getMonth(), 1 + index - offset, 12);
        const key = dateKey(value);
        const films = byDate.get(key) || [];
        const full = isFull?.(films);
        const description = [formatDate(key), ...films.map(movie => movie.info.title), ...(full ? ['Мест нет'] : [])].join(' · ');
        const classes = ['movie-calendar-day', value.getMonth() !== month.getMonth() && 'is-adjacent', key === day && 'is-selected', full && 'is-full'];
        return `<div class="${classes.filter(Boolean).join(' ')}" data-day-slot="${key}">
            <button type="button" class="movie-calendar-date" data-day="${key}" aria-label="${escape(description)}" aria-pressed="${key === day}" ${key === today ? 'aria-current="date"' : ''}>
                <span>${value.getDate()}</span><span class="movie-calendar-dots" aria-hidden="true">${'<i></i>'.repeat(films.length)}</span>
            </button>
            ${chips ? films.map(chips).join('') : ''}
        </div>`;
    }).join('');
    if (renderedMonths.get(grid) !== markup) {
        renderedMonths.set(grid, markup);
        grid.innerHTML = markup;
    }
}

export function mountDatePicker(root, state, { initial, movieId, replacementId }) {
    const today = dateKey();
    let selected = initial;
    let month = firstOfMonth(parse(selected || today));
    root.innerHTML = `<div class="movie-date-picker">${monthGrid(true)}
        <div class="movie-date-agenda" aria-live="polite"></div>
        <input name="date" type="hidden">
    </div>`;
    const grid = root.querySelector('.movie-calendar-days');
    const agenda = root.querySelector('.movie-date-agenda');
    const input = root.querySelector('input');
    const full = films => films.filter(movie => movie.id !== movieId && movie.id !== replacementId).length >= dailyFilmLimit;

    function render() {
        const focusedDay = root.contains(document.activeElement) && document.activeElement.dataset.day;
        const dates = filmsByDate(state());
        const films = dates.get(selected) || [];
        const occupied = selected && full(films);
        const heading = selected ? formatDate(selected) : 'Дата не выбрана';
        let summary = '';
        if (selected) summary = occupied ? 'Все три места заняты' : films.length ? `${films.length} / ${dailyFilmLimit}` : 'Сеансов пока нет';
        root.querySelector('[data-month-label]').textContent = monthLabel.format(month);
        renderMonth(grid, month, selected, today, dates, { isFull: full });
        agenda.innerHTML = `<div><strong>${heading}</strong>${summary ? `<span>${summary}</span>` : ''}</div>
            ${selected && films.length ? `<ul>${films.map(movie => `<li>${escape(movie.info.title)}</li>`).join('')}</ul>` : ''}`;
        input.value = selected;
        if (focusedDay) grid.querySelector(`[data-day="${focusedDay}"]`)?.focus({ preventScroll: true });
    }

    root.addEventListener('click', event => {
        const target = event.target.closest('button');
        if (!target) return;
        const { month: step, day } = target.dataset;
        if (step) month = new Date(month.getFullYear(), month.getMonth() + Number(step), 1, 12);
        else if (day) {
            selected = day;
            month = firstOfMonth(parse(day));
        } else if (target.hasAttribute('data-clear-date')) selected = '';
        render();
    });
    render();
    return render;
}

export function mountCalendar(root, app, { date, status, watch }) {
    const today = dateKey();
    let month = firstOfMonth(parse(date || app.state().next?.date || today));
    let day = date || (dateKey(month).slice(0, 7) === today.slice(0, 7) ? today : dateKey(month));
    let picked = null;
    let pending = false;

    root.innerHTML = `<div class="movie-calendar">
        <section class="movie-calendar-main" aria-label="Календарь">
            ${monthGrid()}
            <div class="movie-calendar-agenda"></div>
        </section>
        <section class="movie-calendar-library" aria-label="Бэклог" data-backlog-drop>
            <div class="movie-calendar-backlog-target">${icon('back')}<h3>Бэклог</h3>
                <span>Перетащите сюда фильм из расписания</span>
            </div>
            <label class="movie-search">${icon('search')}<input type="search" placeholder="Найти фильм" aria-label="Найти фильм для расписания"></label>
            <div class="movie-calendar-pool"></div>
        </section>
    </div>`;

    const find = selector => root.querySelector(selector);
    const grid = find('.movie-calendar-days');
    const pool = find('.movie-calendar-pool');
    const backlog = find('[data-backlog-drop]');
    const agenda = find('.movie-calendar-agenda');
    const hint = find('[data-calendar-hint]');
    const search = find('input[type="search"]');
    const dialogBody = root.closest('.movie-dialog-body');

    function source(id) {
        const movie = app.state().movies.find(item => item.id === id && item.status === 'backlog');
        if (!movie) return null;
        const plan = app.state().plans.find(item => item.movieId === id);
        return { id, title: movie.info.title, version: planVersion(plan), date: plan?.date || '' };
    }

    function render() {
        if (!root.isConnected) return;
        const state = app.state();
        const byDate = filmsByDate(state);

        function listFilm(movie, inAgenda) {
            const id = escape(movie.id);
            const title = escape(movie.info.title);
            return `<div class="movie-calendar-film">
                <button type="button" class="movie-calendar-select" data-pick="${id}" data-calendar-drag="${id}" aria-pressed="${picked?.id === movie.id}" ${inAgenda ? 'aria-keyshortcuts="Delete"' : ''}>
                    ${image(movie.info, 'small')}<strong>${title}</strong>${icon('grip')}
                </button>
                ${inAgenda ? `<div class="movie-calendar-film-actions">
                    ${button('Отметить просмотренным', 'check', 'watch', { iconOnly: true, id: movie.id })}
                </div>` : ''}
            </div>`;
        }

        const focus = document.activeElement;
        const focusData = root.contains(focus) ? { ...focus.dataset } : {};
        const scrollTop = pool.scrollTop;
        find('[data-month-label]').textContent = monthLabel.format(month);
        hint.textContent = picked ? `«${picked.title}» · выберите день` : '';
        renderMonth(grid, month, day, today, byDate, {
            chips: movie => `<button type="button" class="movie-calendar-chip" data-calendar-drag="${escape(movie.id)}" data-pick="${escape(movie.id)}"
                aria-label="Перенести фильм «${escape(movie.info.title)}»" title="${escape(movie.info.title)}" aria-pressed="${picked?.id === movie.id}" aria-keyshortcuts="Delete">${escape(movie.info.title)}</button>`
        });

        const films = byDate.get(day) || [];
        agenda.innerHTML = `<div class="movie-calendar-agenda-head"><h3>${formatDate(day)}</h3><span>${films.length} / ${dailyFilmLimit}</span></div>
            ${films.length ? films.map(movie => listFilm(movie, true)).join('') : '<p>На этот день ничего не запланировано.</p>'}`;

        const query = normalize(search.value);
        const openFilms = [...(byDate.get('') || []), ...state.backlog]
            .filter(movie => normalize(movie.info.title + ' ' + (movie.info.original || '')).includes(query));
        pool.innerHTML = openFilms.length ? openFilms.map(movie => listFilm(movie, false)).join('') : '<p>Фильмы не найдены.</p>';
        pool.scrollTop = scrollTop;
        const restored = [...root.querySelectorAll('[data-day],[data-pick]')].find(element =>
            (focusData.day || focusData.pick) && element.dataset.day === focusData.day && element.dataset.pick === focusData.pick);
        restored?.focus({ preventScroll: true });
    }

    async function write(work, message) {
        if (pending) return;
        pending = true;
        status('Сохраняем…');
        try {
            const result = await work();
            if (!root.isConnected) return;
            if (result.saved) {
                picked = null;
                render();
                status(message);
            } else {
                status(result.full ? 'На эту дату уже назначено три фильма.' : 'Расписание изменилось. Выберите фильм снова.');
                if (!result.full) picked = null;
                render();
            }
        } catch {
            if (root.isConnected) status('Не удалось сохранить расписание. Попробуйте ещё раз.');
        } finally {
            pending = false;
        }
    }

    function selectDay(value) {
        day = value;
        month = firstOfMonth(parse(day));
    }

    function assign(film, value) {
        if (pending) return;
        selectDay(value);
        render();
        write(() => app.store.schedule(film.id, value, app.user(), { expected: film.version }), 'Расписание обновлено.');
    }

    function returnToBacklog(film) {
        write(() => app.store.unschedule(film.id, film.version), 'Фильм возвращён в бэклог.');
    }

    search.addEventListener('input', render);
    root.addEventListener('click', event => {
        const target = event.target.closest('button');
        if (!target || pending) return;
        const { month: change, day: dateValue, pick, action, id } = target.dataset;
        if (change) {
            month = firstOfMonth(new Date(month.getFullYear(), month.getMonth() + Number(change), 1, 12));
            day = dateKey(month);
        } else if (target.hasAttribute('data-today')) {
            selectDay(today);
        } else if (dateValue) {
            if (picked) return assign(picked, dateValue);
            selectDay(dateValue);
        } else if (pick) {
            picked = picked?.id === pick ? null : source(pick);
            const slot = target.closest('[data-day-slot]');
            if (slot) selectDay(slot.dataset.daySlot);
            if (picked && !slot && matchMedia('(max-width: 700px)').matches) {
                dialogBody?.scrollTo({ top: 0 });
            }
        } else if (action === 'watch') {
            return watch(id);
        }
        status('');
        render();
    });

    root.addEventListener('keydown', event => {
        if (event.key !== 'Delete') return;
        const id = event.target.closest('[data-calendar-drag]')?.dataset.calendarDrag;
        const film = source(id);
        if (!film?.version) return;
        event.preventDefault();
        returnToBacklog(film);
    });

    bindFilmDrag(root, {
        source: '[data-calendar-drag]',
        scroller: pool,
        outerScroller: dialogBody,
        start: handle => !pending && source(handle.dataset.calendarDrag),
        locate: (hit, x, y, film) => {
            if (film.version && hit && backlog.contains(hit) && (film.date || hit.closest('.movie-calendar-backlog-target'))) {
                return { element: backlog, edge: 'backlog' };
            }
            const element = hit?.closest('[data-day-slot]');
            return element && root.contains(element) ? { element, edge: 'day' } : null;
        },
        drop(film, target) {
            if (target.edge === 'backlog') returnToBacklog(film);
            else assign(film, target.element.dataset.daySlot);
        }
    });

    render();
    return render;
}
