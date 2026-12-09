import { legacyCatalog } from './legacy-catalog.mjs';

const collator = new Intl.Collator('ru', { sensitivity: 'base', numeric: true });
const watchedNames = new Set(['просмотрены', 'просмотренные', 'просмотрено', 'посмотрели']);
const queueNames = new Set(['к просмотру', 'выбраны', 'запланированы', 'запланировано', 'следующий просмотр']);
const interruptedNames = new Set(['не досмотрели', 'недосмотренные']);

export const normalize = value => String(value ?? '').trim().toLocaleLowerCase('ru').replaceAll('ё', 'е').replace(/\s+/g, ' ');
const entries = value => Object.entries(value || {});
const records = value => entries(value).filter(([, record]) => record && typeof record === 'object');
export const dailyFilmLimit = 3;
export const planVersion = plan => plan ? `${plan.date || ''}|${plan.updatedAt || ''}|${plan.updatedBy || ''}` : '';

export function movePriority(ids, id, anchorId, after) {
    if (id === anchorId || !ids.includes(id) || !ids.includes(anchorId)) return ids;
    const ordered = ids.filter(item => item !== id);
    ordered.splice(ordered.indexOf(anchorId) + Number(after), 0, id);
    return ordered;
}
export const score = value => {
    const number = Number(value);
    return number >= 1 && number <= 10 ? number : null;
};
export const average = ratings => {
    const values = Object.values(ratings || {}).map(entry => score(entry?.score ?? entry)).filter(value => value !== null);
    return values.length ? values.reduce((total, value) => total + value, 0) / values.length : null;
};

export function dateKey(value = new Date()) {
    if (typeof value === 'string') {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
        const parsed = new Date(value + 'T12:00:00Z');
        return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === value ? value : '';
    }
    const date = new Date(value);
    if (!Number.isFinite(+date)) return '';
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, '0')).join('-');
}

export function profilesFrom(raw) {
    return records(raw)
        .map(([id, user]) => ({ id, name: String(user.name || '').trim(), avatarUrl: user.avatarUrl || '' }))
        .filter(user => user.name)
        .sort((a, b) => collator.compare(a.name, b.name));
}

export function suggestedGroup(profiles, events) {
    const attendance = new Map();
    for (const [, event] of records(events)) {
        for (const name of Object.keys(event.attendees || {})) {
            attendance.set(normalize(name), (attendance.get(normalize(name)) || 0) + 1);
        }
    }
    return profiles.filter(user => attendance.has(normalize(user.name)))
        .sort((a, b) => attendance.get(normalize(b.name)) - attendance.get(normalize(a.name)))
        .slice(0, 3).map(user => user.id);
}

function legacyRatings(card, profiles) {
    const ratings = Object.fromEntries(entries(card.ratings).filter(([, value]) => score(value) !== null));
    if (!Object.keys(ratings).length && card.author && score(card.rating) !== null) ratings[card.author] = card.rating;

    const names = new Set([...Object.keys(ratings), ...Object.keys(card.reviews || {})]);
    return Object.fromEntries([...names].map(name => {
        const matches = profiles.filter(user => normalize(name) === normalize(user.name));
        return [matches.length === 1 ? matches[0].id : name, {
            name, score: score(ratings[name]), comment: card.reviews?.[name]?.text || '',
            timestamp: card.reviews?.[name]?.timestamp || null
        }];
    }));
}

function screeningsFor(movie, profiles) {
    const { card, id, legacyWatched } = movie;
    const oldDates = Object.values(card.watchHistory || {}).map(Number).filter(value => value > 0 && dateKey(value)).sort((a, b) => b - a);
    const legacy = oldDates.map((timestamp, index) => ({
        id: index ? `legacy-${timestamp}-${index}` : 'legacy', movieId: id, date: dateKey(timestamp), timestamp
    }));
    if (!legacy.length && (legacyWatched || Number(card.watchCount) > records(card.hub?.screenings).length)) {
        legacy.push({ id: 'legacy', movieId: id, date: '', timestamp: 0 });
    }
    if (legacy.length) {
        legacy[0].ratings = { ...legacyRatings(card, profiles), ...card.hub?.legacyRatings };
        legacy[0].participants = Object.fromEntries(entries(legacy[0].ratings).map(([key, rating]) => [key, rating.name]));
    }
    return [...records(card.hub?.screenings).map(([key, session]) => ({ ...session, id: key, movieId: id })), ...legacy];
}

export function project(raw = {}, profiles = []) {
    const columns = new Map(records(raw.columns).map(([key, column]) => [String(column.id ?? key), column.name]));
    const movies = records(raw.cards).map(([key, card]) => {
        const column = columns.get(String(card.columnId)) || '';
        const state = normalize(column);
        const legacyWatched = watchedNames.has(state);
        const interrupted = interruptedNames.has(state);
        const seed = legacyCatalog[String(card.id ?? key)];
        const cachedInfo = seed && (seed.title === card.title || seed.info.externalId === card.hub?.info?.externalId) ? seed.info : {};
        const info = { ...cachedInfo, ...card.hub?.info };
        return {
            id: String(card.id ?? key), key, card, column, legacyWatched, interrupted,
            legacyQueued: queueNames.has(state),
            status: card.hub?.status || (legacyWatched ? 'watched' : 'backlog'),
            candidate: card.hub?.candidate ?? queueNames.has(state),
            info: {
                ...info, title: info.title || card.title || 'Без названия',
                description: card.hub?.info?.description ?? (card.description || info.description || ''),
                originalCardTitle: card.title || '',
                localPoster: cachedInfo.poster && info.poster === cachedInfo.poster ? `movie-hub/posters/${cachedInfo.externalId}.webp` : ''
            }
        };
    });

    const queued = movies.filter(movie => movie.legacyQueued && movie.status === 'backlog')
        .sort((a, b) => (a.card.order ?? Infinity) - (b.card.order ?? Infinity)
            || (a.card.timestamp || 0) - (b.card.timestamp || 0) || collator.compare(a.id, b.id));
    const legacyNext = raw.hub?.scheduleInitialized ? raw.hub.next : queued.length ? { movieId: queued[0].id } : null;
    const storedPlans = raw.hub?.plansInitialized
        ? raw.hub.plans
        : legacyNext?.movieId ? { [legacyNext.movieId]: legacyNext } : {};
    const byId = new Map(movies.map(movie => [movie.id, movie]));
    const plans = records(storedPlans)
        .filter(([id]) => byId.get(id)?.status === 'backlog')
        .map(([id, plan]) => ({ ...plan, movieId: id, date: dateKey(plan.date || '') }))
        .sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999')
            || (a.updatedAt || 0) - (b.updatedAt || 0) || collator.compare(a.movieId, b.movieId));
    const next = plans[0] || null;
    const plannedIds = new Set(plans.map(plan => plan.movieId));
    const priorOrder = new Map(Object.values(raw.hub?.priority || {}).map((id, index) => [id, index]));
    const priority = movies.filter(movie => movie.status === 'backlog')
        .sort((a, b) => (priorOrder.get(a.id) ?? Infinity) - (priorOrder.get(b.id) ?? Infinity)
            || Number(b.candidate) - Number(a.candidate) || (b.card.timestamp || 0) - (a.card.timestamp || 0)
            || collator.compare(a.info.title, b.info.title)).map(movie => movie.id);
    const history = movies.flatMap(movie => screeningsFor(movie, profiles).map(session => ({ ...session, movie })));
    return {
        movies, featured: byId.get(next?.movieId), next, plans, history, priority,
        backlog: priority.filter(id => !plannedIds.has(id)).map(id => byId.get(id)),
        group: Object.values(raw.hub?.group || {})
    };
}

export function duplicate(movies, info, exclude = '') {
    const externalId = String(info.externalId || '');
    const names = [info.title, info.original].map(normalize).filter(Boolean);
    return movies.find(movie => {
        if (movie.id === exclude) return false;
        const other = movie.info;
        if (other.externalId && externalId) return String(other.externalId) === externalId;
        if (info.year && other.year && Number(info.year) !== Number(other.year)) return false;
        return [other.title, other.original, other.originalCardTitle].map(normalize).some(name => names.includes(name));
    });
}

export function createBacklogStore(ref, options = {}) {
    const pushKey = options.pushKey || (() => ref.push().key);
    const now = options.now || Date.now;

    async function write(change) {
        let outcome;
        const result = await ref.transaction(current => {
            const raw = current || {};
            const state = project(raw);
            outcome = change(raw, state);
            return outcome?.write ? raw : undefined;
        }, undefined, false);
        if (result.committed) return { ...outcome, saved: true };
        if (outcome?.write) throw new Error('Firebase did not commit the update');
        return outcome || {};
    }

    function setPlans(raw, plans) {
        raw.hub = {
            ...raw.hub, plansInitialized: true, scheduleInitialized: true, next: null,
            plans: Object.fromEntries(plans.map(plan => [plan.movieId, plan]))
        };
    }

    function updateCard(raw, movie, patch) {
        raw.cards[movie.key] = { ...movie.card, hub: { ...movie.card.hub, ...patch } };
    }

    return {
        add(info, user) {
            const id = pushKey();
            const timestamp = now();
            return write((raw, state) => {
                const active = duplicate(state.movies.filter(movie => movie.status !== 'removed'), info);
                if (active) return { duplicate: active.id };
                const existing = duplicate(state.movies, info);
                if (existing?.status === 'removed') {
                    const { localPoster, originalCardTitle, ...restored } = existing.info;
                    updateCard(raw, existing, { status: 'backlog', info: { ...restored, ...info } });
                    raw.hub = { ...raw.hub, priority: [...state.priority, existing.id] };
                    return { write: true, id: existing.id };
                }
                const card = {
                    id, title: info.title, description: info.description || '', author: user.name, authorId: user.id,
                    timestamp, watchCount: 0, rating: 0, hub: { info }
                };
                raw.cards = { ...raw.cards, [id]: card };
                return { write: true, id };
            });
        },

        edit(id, patch) {
            return write((raw, state) => {
                const movie = state.movies.find(item => item.id === id);
                if (!movie) return {};
                const { localPoster, originalCardTitle, ...info } = { ...movie.info, ...patch };
                const existing = duplicate(state.movies.filter(item => item.status !== 'removed'), info, id);
                if (existing) return { duplicate: existing.id };
                updateCard(raw, movie, { info });
                raw.cards[movie.key].title = info.title;
                raw.cards[movie.key].description = info.description || '';
                return { write: true, id };
            });
        },

        candidate(id, candidate) {
            return write((raw, state) => {
                const movie = state.backlog.find(item => item.id === id);
                if (!movie) return {};
                updateCard(raw, movie, { candidate });
                return { write: true };
            });
        },

        reorder(id, anchorId, after) {
            return write((raw, state) => {
                if (id === anchorId || !state.backlog.some(movie => movie.id === id) ||
                    !state.backlog.some(movie => movie.id === anchorId)) return { conflict: true };
                const priority = movePriority(state.priority, id, anchorId, after);
                raw.hub = { ...raw.hub, priority };
                return { write: true, priority };
            });
        },

        remove(id, user) {
            return write((raw, state) => {
                const movie = state.backlog.find(item => item.id === id);
                if (!movie) return { conflict: true };
                updateCard(raw, movie, { status: 'removed', candidate: false, removedBy: user.id, removedAt: now() });
                raw.hub = { ...raw.hub, priority: state.priority.filter(movieId => movieId !== id) };
                return { write: true };
            });
        },

        unschedule(id, expected) {
            return write((raw, state) => {
                const plan = state.plans.find(item => item.movieId === id);
                if (!plan || planVersion(plan) !== expected) return { conflict: true };
                const movie = state.movies.find(item => item.id === id);
                updateCard(raw, movie, { candidate: false });
                setPlans(raw, state.plans.filter(item => item.movieId !== id));
                return { write: true };
            });
        },

        schedule(id, value, user, { expected, replacement } = {}) {
            const date = dateKey(value || '');
            if (value && !date) return Promise.resolve({ invalidDate: true });
            const timestamp = now();
            return write((raw, state) => {
                const movie = state.movies.find(item => item.id === id);
                if (!movie || movie.status === 'removed') return { conflict: true };
                const current = state.plans.find(plan => plan.movieId === id);
                if (expected !== undefined && planVersion(current) !== expected) return { conflict: true };
                const replaced = replacement && state.plans.find(plan => plan.movieId === replacement.id);
                if (replacement && (!replaced || planVersion(replaced) !== replacement.version)) return { conflict: true };
                const remaining = state.plans.filter(plan => plan.movieId !== id && plan.movieId !== replacement?.id);
                if (date && remaining.filter(plan => plan.date === date).length >= dailyFilmLimit) return { full: true };
                if (movie.status === 'watched') updateCard(raw, movie, { status: 'backlog' });
                setPlans(raw, [...remaining, { movieId: id, date, updatedAt: timestamp, updatedBy: user.id }]);
                return { write: true };
            });
        },

        watch(id, date, participants, user, expected) {
            const sessionId = pushKey();
            const timestamp = now();
            return write((raw, state) => {
                const plan = state.plans.find(item => item.movieId === id);
                if (!plan || (expected !== undefined && planVersion(plan) !== expected)) return { conflict: true };
                const movie = state.movies.find(item => item.id === id);
                const previous = Object.values(movie.card.watchHistory || {}).length;
                const session = {
                    date: dateKey(date), timestamp, participants, markedBy: user.id,
                    plannedDate: plan.date, plannedAt: plan.updatedAt || null, plannedBy: plan.updatedBy || ''
                };
                updateCard(raw, movie, {
                    status: 'watched', candidate: false,
                    screenings: { ...movie.card.hub?.screenings, [sessionId]: session }
                });
                raw.cards[movie.key].watchCount = Math.max(previous, Number(movie.card.watchCount) || 0) + 1;
                setPlans(raw, state.plans.filter(item => item.movieId !== id));
                return { write: true, sessionId };
            });
        },

        rate(id, sessionId, user, value, comment) {
            if (!user.id || !Number.isInteger(value) || score(value) === null) return Promise.resolve({});
            const timestamp = now();
            return write((raw, state) => {
                const movie = state.movies.find(item => item.id === id);
                if (!movie) return {};
                const rating = { name: user.name, score: value, comment, timestamp };
                if (sessionId === 'legacy' && state.history.some(session => session.movieId === id && session.id === 'legacy')) {
                    updateCard(raw, movie, { legacyRatings: { ...movie.card.hub?.legacyRatings, [user.id]: rating } });
                    return { write: true };
                }
                const session = movie.card.hub?.screenings?.[sessionId];
                if (!session || !Object.hasOwn(session.participants || {}, user.id)) return {};
                const updated = { ...session, ratings: { ...session.ratings, [user.id]: rating } };
                updateCard(raw, movie, { screenings: { ...movie.card.hub.screenings, [sessionId]: updated } });
                return { write: true };
            });
        },

        group(ids) {
            return write(raw => {
                raw.hub = { ...raw.hub, group: [...new Set(ids)].slice(0, 3) };
                return { write: true };
            });
        }
    };
}
