import { average, normalize } from './model.mjs';

const paths = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    group: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
    film: '<rect x="3.5" y="4" width="17" height="16" rx="2"/><path d="M7.5 4v16m9-16v16m-13-8h4m9 0h4"/>',
    play: '<path d="m9 5 11 7-11 7z"/>',
    pause: '<path d="M9 5v14m6-14v14"/>',
    calendar: '<rect x="3.5" y="5.5" width="17" height="15" rx="2"/><path d="M7.5 3.5v4m9-4v4m-13 2.5h17m-12 5 2 2 4-4"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    swap: '<path d="M4 7h15m-4-4 4 4-4 4m5 6H5m4-4-4 4 4 4"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
    star: '<path d="m12 3 2.8 5.65 6.2.9-4.5 4.4 1.06 6.2L12 17.2l-5.56 2.95 1.06-6.2L3 9.55l6.2-.9z"/>',
    filter: '<path d="M4 7h16M7 12h10m-7 5h4"/><circle cx="8" cy="7" r="1.5"/><circle cx="15" cy="12" r="1.5"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
    more: '<circle cx="5" cy="12" r=".8"/><circle cx="12" cy="12" r=".8"/><circle cx="19" cy="12" r=".8"/>',
    grip: '<path d="M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01" stroke-width="3"/>',
    trash: '<path d="M4 7h16m-10-3h4l1 3m3 0-.8 13H6.8L6 7m4 4v5m4-5v5"/>',
    left: '<path d="m14 6-6 6 6 6"/>',
    right: '<path d="m10 6 6 6-6 6"/>',
    edit: '<path d="m4 16 11-11 4 4L8 20H4zM13 7l4 4"/>',
    refresh: '<path d="M20 7v5h-5m5 0a8 8 0 1 0-2.3 5.7"/>',
    back: '<path d="M20 12H5m6-6-6 6 6 6"/>',
    link: '<path d="M13 5h6v6m0-6-9 9m7-1v5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h5"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    bookmark: '<path d="M6 4h12v16l-6-4-6 4z"/>'
};

export const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));
export const icon = name => `<svg class="movie-icon" viewBox="0 0 24 24" aria-hidden="true">${paths[name] || ''}</svg>`;
export const formatNumber = value => value == null ? '—' : new Intl.NumberFormat('ru', { maximumFractionDigits: 1 }).format(value);
export const formatDate = value => value ? new Intl.DateTimeFormat('ru', {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC'
}).format(new Date(value + 'T12:00:00Z')) : 'Дата не указана';
export const duration = minutes => minutes ? `${Math.floor(minutes / 60) ? Math.floor(minutes / 60) + ' ч ' : ''}${minutes % 60 ? minutes % 60 + ' мин' : ''}`.trim() : '';
export const values = field => typeof field === 'string' ? field.split(',').map(item => item.trim()).filter(Boolean) : Object.values(field || {});
export const facts = info => [info.year, ...values(info.genres).slice(0, 2), duration(info.duration)].filter(Boolean).map(escape).join(' <span aria-hidden="true">·</span> ');

export function safeUrl(value) {
    try {
        const url = new URL(value);
        return ['https:', 'http:'].includes(url.protocol) ? url.href : '';
    } catch {
        return '';
    }
}

export function image(info, variant = 'tile') {
    const sources = variant === 'large' ? [info.poster, info.thumbnail] : [info.thumbnail, info.poster];
    const [src, fallbackUrl] = [...new Set([info.localPoster, ...sources.map(safeUrl)].filter(Boolean))];
    const isCase = variant !== 'small';
    const initial = String(info.title || '').replace(/^[^\p{L}\p{N}]+/u, '').slice(0, 1).toUpperCase();
    const fallback = isCase && initial ? `<span class="movie-poster-letter">${escape(initial)}</span>` : icon('film');
    return `<span class="movie-poster movie-poster--${variant}${isCase ? ' movie-poster--case' : ''}" aria-hidden="true">
        ${fallback}${src ? `<img src="${escape(src)}" ${fallbackUrl ? `data-fallback="${escape(fallbackUrl)}"` : ''} alt="" draggable="false" loading="${variant === 'large' ? 'eager' : 'lazy'}" decoding="async">` : ''}
    </span>`;
}

export function showImageFallback(event) {
    const img = event.target;
    if (!(img instanceof HTMLImageElement)) return;
    if (img.dataset.fallback) {
        img.src = img.dataset.fallback;
        delete img.dataset.fallback;
    } else if (img.classList.contains('movie-hero-art') && !img.src.endsWith('/auditorium.webp')) {
        img.src = 'movie-hub/auditorium.webp';
        img.closest('.movie-hero')?.classList.remove('movie-hero--film', 'movie-hero--portrait');
    } else {
        img.hidden = true;
    }
}

export function button(label, name, action, options = {}) {
    return `<button type="button" class="movie-hub-button${options.primary ? ' movie-hub-button--primary' : ''}${options.iconOnly ? ' movie-hub-button--icon' : ''}" data-action="${action}"
        ${options.id ? `data-id="${escape(options.id)}"` : ''} ${options.session ? `data-session="${escape(options.session)}"` : ''}
        ${options.iconOnly ? `aria-label="${escape(label)}" title="${escape(label)}"` : ''}>
        ${name ? icon(name) : ''}${options.iconOnly ? '' : `<span>${escape(label)}</span>`}</button>`;
}

export function avatar(person) {
    const url = safeUrl(person.avatarUrl);
    const initial = String(person.name || '').trim().slice(0, 1).toUpperCase();
    return `<span class="movie-avatar" aria-hidden="true"><span>${escape(initial)}</span>${url ? `<img src="${escape(url)}" alt="" loading="lazy">` : ''}</span>`;
}

export function kinopoiskBadge(value, withLabel = false) {
    return `<span class="movie-kp-badge" title="Рейтинг Кинопоиска" aria-label="Рейтинг Кинопоиска: ${formatNumber(value)}">
        <img src="assets/ratings/kinopoisk.ico" alt="" width="16" height="16" draggable="false">
        ${withLabel ? '<span>Кинопоиск</span>' : ''}<strong>${formatNumber(value)}</strong>
    </span>`;
}

export function groupAvatars(profiles) {
    return profiles.length ? `<span class="movie-avatar-stack" title="${escape(profiles.map(person => person.name).join(', '))}" aria-hidden="true">${profiles.map(avatar).join('')}</span>` : icon('group');
}

export function peopleFor(session, profiles, fallback = []) {
    const roster = { ...session.participants };
    if (session.id === 'legacy') {
        for (const person of fallback) roster[person.id] ||= person.name;
    }
    return Object.entries(roster).map(([id, name]) => ({
        ...profiles.find(person => person.id === id), id, name, ...session.ratings?.[id]
    }));
}

export function participantList(people) {
    return `<ul class="movie-people-list">${people.map(person => `<li>
        ${avatar(person)}<span class="movie-person-text"><strong>${escape(person.name)}</strong>
        ${person.comment ? `<span class="movie-person-comment">${escape(person.comment)}</span>` : ''}</span>
        <span class="movie-person-score">${person.score == null ? 'Ждём оценку' : formatNumber(person.score)}</span>
    </li>`).join('')}</ul>`;
}

export function filmCredits(info, staff = {}) {
    const sections = [['directors', 'Режиссура', 'Режиссёр'], ['cast', 'В ролях', 'Актёр']];
    return sections.map(([key, heading, defaultRole]) => {
        const credits = staff[key] || [];
        const saved = values(info[key]).filter(name => typeof name === 'string' && name.trim());
        const byName = new Map(credits.map(person => [normalize(person.name), person]));
        const people = saved.length ? saved.map(name => byName.get(normalize(name)) || { name, role: defaultRole }) : credits;
        if (!people.length) return '';
        return `<section class="movie-credit-group" data-credits="${key}">
            <h3>${heading}</h3>
            <ul class="movie-credit-rail" tabindex="0" aria-label="${heading}">
            ${people.map(({ name, role, photo }) => {
                const src = safeUrl(photo);
                const initials = name.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join('');
                return `<li class="movie-credit">
                    <span class="movie-credit-photo" aria-hidden="true">${escape(initials)}
                        ${src ? `<img src="${escape(src)}" alt="" loading="lazy" decoding="async" draggable="false">` : ''}
                    </span>
                    <strong>${escape(name)}</strong>
                    <span class="movie-credit-role" title="${escape(role)}">${escape(role)}</span>
                </li>`;
            }).join('')}
            </ul>
        </section>`;
    }).join('');
}

export function hero({ movie, plan, hasBacklog }, eager = true) {
    const info = movie?.info;
    const hasPoster = info && (info.localPoster || safeUrl(info.poster || info.thumbnail));
    const cover = info && safeUrl(info.cover);
    const backdrop = cover || hasPoster || 'movie-hub/auditorium.webp';
    return `<div class="movie-hero${cover ? ' movie-hero--film' : hasPoster ? ' movie-hero--portrait' : ''}">
        <img class="movie-hero-art" src="${escape(backdrop)}" alt="" loading="${eager ? 'eager' : 'lazy'}"${eager ? ' fetchpriority="high"' : ''}>
        <div class="movie-hero-scrim"></div>
        ${hasPoster ? `<button class="movie-hero-poster" type="button" data-action="details" data-id="${escape(movie.id)}" aria-label="Подробнее о фильме ${escape(info.title)}">${image(info, 'large')}</button>` : ''}
        <div class="movie-hero-content">
            <h2>${movie ? escape(info.title) : 'Выберите фильм'}</h2>
            ${movie ? `
                ${facts(info) ? `<div class="movie-facts">${facts(info)}</div>` : ''}
                ${values(info.directors).length ? `<div class="movie-hero-director">${escape(values(info.directors).join(', '))} </div>` : ''}
                ${info.description ? `<p class="movie-hero-description">${escape(info.description)}</p>` : ''}
                <div class="movie-hero-session"><span>${icon('calendar')}${plan.date ? formatDate(plan.date) : 'Дата не назначена'}</span></div>
                <div class="movie-actions">${button('Смотреть', 'play', 'play', { primary: true, id: movie.id })}
                    ${button(plan.date ? 'Перенести' : 'Назначить дату', 'calendar', 'schedule', { id: movie.id })}
                    ${button('Заменить фильм', 'swap', 'replace', { iconOnly: true, id: movie.id })}
                    ${button('Отметить просмотренным', 'check', 'watch', { iconOnly: true, id: movie.id })}
                    ${button('Подробнее', 'info', 'details', { iconOnly: true, id: movie.id })}</div>
            ` : `<div class="movie-actions">${button(hasBacklog ? 'Выбрать фильм' : 'Добавить фильм', hasBacklog ? 'arrow' : 'plus', hasBacklog ? 'replace' : 'add', { primary: true })}</div>`}
        </div>
    </div>`;
}

export function galleryTile(movie) {
    const { id, info, candidate, interrupted } = movie;
    const metadata = facts(info);
    return `<article class="movie-tile" data-priority-slot="${escape(id)}">
        <button type="button" class="movie-tile-cover" data-action="details" data-id="${escape(id)}" data-film-drag="${escape(id)}" aria-label="Подробнее о фильме ${escape(info.title)}">
            ${image(info)}${candidate ? `<span class="movie-tile-flag" title="Кандидат" aria-label="Кандидат">${icon('bookmark')}</span>` : ''}
            ${info.kinopoisk ? `<span class="movie-tile-rating">${kinopoiskBadge(info.kinopoisk)}</span>` : ''}
        </button>
        <div class="movie-tile-info">
            <button class="movie-tile-title" type="button" data-action="details" data-id="${escape(id)}">${escape(info.title)}</button>
            ${metadata || interrupted ? `<div class="movie-tile-facts">${metadata}${interrupted ? ` ${metadata ? '· ' : ''}Не досмотрели` : ''}</div>` : ''}
            ${info.description ? `<p class="movie-tile-description">${escape(info.description)}</p>` : ''}
            ${button('Смотреть', 'play', 'play', { id })}
        </div>
        <div class="movie-tile-actions">
            ${button('Запланировать фильм', 'calendar', 'schedule', { iconOnly: true, id })}
        </div>
    </article>`;
}

export function historyRow(session, profiles, group, user) {
    const { movie } = session;
    const { info } = movie;
    const people = peopleFor(session, profiles, group);
    const canRate = user && (session.id === 'legacy' || Object.hasOwn(session.participants || {}, user.id));
    const actionLabel = canRate
        ? session.ratings?.[user.id]?.score != null ? 'Изменить оценку' : 'Оценить фильм'
        : 'Подробнее';
    const details = `data-action="details" data-id="${escape(movie.id)}" data-session="${escape(session.id)}"`;
    return `<article class="movie-history-row">
        <button class="movie-history-poster" type="button" ${details} aria-label="Подробнее о фильме ${escape(info.title)}">${image(info, 'history')}</button>
        <div class="movie-history-content">
            <div class="movie-history-title">
                <span class="movie-history-date">${icon('calendar')}${formatDate(session.date)}</span>
                <button type="button" ${details}>${escape(info.title)}</button>
                ${facts(info) ? `<span class="movie-history-facts">${facts(info)}</span>` : ''}
                ${info.kinopoisk ? `<span class="movie-history-source">${kinopoiskBadge(info.kinopoisk, true)}</span>` : ''}
            </div>
            <div class="movie-history-rating">
                <div class="movie-history-score" aria-label="Средняя оценка компании">${icon('star')}<strong>${formatNumber(average(session.ratings))}</strong></div>
                ${people.length ? `<ul class="movie-history-people">${people.map(person => `<li>
                    ${avatar(person)}<span class="movie-history-person-name">${escape(person.name)}</span>
                    <b aria-label="${person.score == null ? 'Ждём оценку' : formatNumber(person.score)}">${formatNumber(person.score)}</b>
                </li>`).join('')}</ul>` : ''}
            </div>
            <div class="movie-actions">
                ${button('Смотреть', 'play', 'play', { id: movie.id, session: session.id })}
                ${button(actionLabel, canRate ? 'star' : 'arrow', canRate ? 'rate' : 'details', { id: movie.id, session: session.id })}
            </div>
        </div>
    </article>`;
}
