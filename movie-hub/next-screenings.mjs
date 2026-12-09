import { escape, groupAvatars, hero, icon } from './views.mjs';
import { trailerUrlFor } from './trailer-sources.mjs';
import { mountTrailer } from './trailer.mjs';

const interval = 5000;

export function mountNextScreenings(holder, reducedMotion) {
    holder.innerHTML = `<div class="movie-hero-reel" aria-label="Фильмы ближайшего сеанса" data-select-scroll-independent></div>
        <div class="movie-hero-topline">
            <p class="movie-kicker">Следующий сеанс</p>
            <div class="movie-hero-pagination" hidden></div>
            <button class="movie-hero-group" type="button" data-action="group" aria-label="Настроить участников" title="Участники"></button>
        </div>`;
    const reel = holder.querySelector('.movie-hero-reel');
    const pagination = holder.querySelector('.movie-hero-pagination');
    const members = holder.querySelector('.movie-hero-group');
    const listeners = new AbortController();
    const { signal } = listeners;
    const hover = matchMedia('(hover: hover)');
    const pointers = new Set();
    let active = 0;
    let paused = false;
    let progress;
    let previousMarkup;
    let previousNavigation;
    let previousMembers;
    let trailer;
    let trailerHero;
    let trailerVisible = false;

    function canRotate() {
        return reel.children.length > 1 && reel.clientWidth && !paused && !reducedMotion.matches && !document.hidden &&
            !(hover.matches && holder.matches(':hover')) && !holder.querySelector(':focus-visible') && !pointers.size &&
            !holder.hasAttribute('data-drop-edge') && !document.body.hasAttribute('data-movie-dialog-open');
    }

    function syncTrailer() {
        if (reducedMotion.matches) {
            trailer?.dispose();
            trailer = undefined;
            trailerHero = undefined;
            return;
        }
        const liveHero = reel.children[active]?.firstElementChild;
        if (trailerHero !== liveHero) {
            trailer?.dispose();
            trailer = undefined;
            trailerHero = undefined;
        }
        const playing = trailerVisible && reel.clientWidth > 0 && !document.hidden &&
            !document.body.hasAttribute('data-movie-dialog-open');
        if (playing && !trailerHero && liveHero?.parentElement.dataset.trailer) {
            trailerHero = liveHero;
            trailer = mountTrailer(liveHero, liveHero.parentElement.dataset.trailer);
        }
        trailer?.setPlaying(playing);
    }

    function syncTimer() {
        syncTrailer();
        if (reducedMotion.matches) {
            progress?.cancel();
            progress = undefined;
            return;
        }
        if (canRotate()) {
            if (!progress) startTimer();
            else if (progress.playState === 'paused') progress.play();
            else if (progress.playState === 'finished') show((active + 1) % reel.children.length);
        } else if (progress?.playState === 'running') {
            progress.pause();
        }
    }

    function startTimer() {
        const fill = pagination.querySelector('[aria-current="true"] .movie-hero-progress');
        if (!fill || !canRotate()) return;
        progress = fill.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], {
            duration: interval, easing: 'linear', fill: 'both'
        });
        progress.onfinish = syncTimer;
    }

    function resetTimer() {
        progress?.cancel();
        progress = undefined;
        syncTimer();
    }

    function renderPosition() {
        [...reel.children].forEach((slide, index) => { slide.inert = index !== active; });
        pagination.querySelectorAll('[data-hero-slide-to]').forEach((dot, index) => {
            if (index === active) dot.setAttribute('aria-current', 'true');
            else dot.removeAttribute('aria-current');
        });
    }

    function show(index, animate = true) {
        if (!reel.children[index]) return;
        const smooth = animate && !reducedMotion.matches;
        reel.scrollTo({ left: index * reel.clientWidth, behavior: smooth ? 'smooth' : 'instant' });
        if (!smooth || index === active) {
            active = index;
            renderPosition();
            resetTimer();
        }
    }

    reel.addEventListener('scroll', () => {
        if (!reel.clientWidth) return;
        const index = Math.round(reel.scrollLeft / reel.clientWidth);
        if (reel.children[index] && active !== index) {
            active = index;
            renderPosition();
            resetTimer();
        }
    }, { passive: true });
    reel.addEventListener('pointerdown', event => {
        pointers.add(event.pointerId);
        syncTimer();
    });
    function releasePointer(event) {
        if (pointers.delete(event.pointerId)) syncTimer();
    }
    window.addEventListener('pointerup', releasePointer, { signal });
    window.addEventListener('pointercancel', releasePointer, { signal });
    window.addEventListener('blur', () => { pointers.clear(); syncTimer(); }, { signal });
    for (const event of ['pointerenter', 'pointerleave', 'focusin', 'focusout']) {
        holder.addEventListener(event, () => queueMicrotask(syncTimer), { signal });
    }
    document.addEventListener('visibilitychange', syncTimer, { signal });
    const activity = new MutationObserver(syncTimer);
    activity.observe(holder, { attributeFilter: ['data-drop-edge'] });
    activity.observe(document.body, { attributeFilter: ['data-movie-dialog-open'] });
    const visibility = new IntersectionObserver(([entry]) => {
        trailerVisible = entry.isIntersecting;
        syncTrailer();
    }, { threshold: .15 });
    visibility.observe(reel);

    function updatePlayButton() {
        const play = pagination.querySelector('[data-hero-play]');
        if (!play) return;
        const label = paused ? 'Включить автопрокрутку' : 'Приостановить автопрокрутку';
        play.setAttribute('aria-label', label);
        play.title = label;
        play.innerHTML = icon(paused ? 'play' : 'pause');
        play.hidden = reducedMotion.matches;
        holder.classList.toggle('movie-hero-reduced-motion', reducedMotion.matches);
    }
    reducedMotion.addEventListener('change', () => { updatePlayButton(); syncTimer(); }, { signal });

    pagination.addEventListener('click', event => {
        const control = event.target.closest('button');
        if (!control) return;
        if (control.hasAttribute('data-hero-play')) {
            paused = !paused;
            updatePlayButton();
            syncTimer();
        } else {
            show(Number(control.dataset.heroSlideTo));
        }
    });

    let width;
    const resize = new ResizeObserver(() => {
        const measured = reel.clientWidth;
        if (measured && measured !== width) reel.scrollTo({ left: active * measured, behavior: 'instant' });
        width = measured;
        syncTimer();
    });
    resize.observe(reel);

    function render(state, group) {
        const avatars = groupAvatars(group);
        if (avatars !== previousMembers) {
            previousMembers = avatars;
            members.innerHTML = avatars;
        }
        const plans = state.next?.date ? state.plans.filter(plan => plan.date === state.next.date) : state.plans.slice(0, 1);
        const lineup = plans.length ? plans.map(plan => ({ plan, movie: state.movies.find(movie => movie.id === plan.movieId) }))
            : [{ movie: null, hasBacklog: state.backlog.length > 0 }];
        const markup = lineup.map((entry, index) => `<div class="movie-hero-slide" data-film="${escape(entry.movie?.id || '')}"
            data-trailer="${escape(trailerUrlFor(entry.movie?.info))}">${hero(entry, index === 0)}</div>`).join('');
        if (markup === previousMarkup) return;

        const previousId = reel.children[active]?.dataset.film;
        previousMarkup = markup;
        reel.innerHTML = markup;
        const navigation = lineup.length > 1 ? lineup.map(({ movie }, index) =>
            `<button class="movie-hero-dot" type="button" data-hero-slide-to="${index}" aria-label="${escape(movie.info.title)}" title="${escape(movie.info.title)}">
                <span class="movie-hero-track"><span class="movie-hero-progress"></span></span>
            </button>`).join('') + '<button class="movie-hero-play" type="button" data-hero-play></button>' : '';
        if (navigation !== previousNavigation) {
            previousNavigation = navigation;
            pagination.innerHTML = navigation;
            pagination.hidden = !navigation;
            updatePlayButton();
        }
        const currentIndex = lineup.findIndex(entry => entry.movie?.id === previousId);
        show(Math.max(0, currentIndex), false);
    }

    return { render, dispose() {
        trailer?.dispose();
        progress?.cancel();
        listeners.abort();
        activity.disconnect();
        visibility.disconnect();
        resize.disconnect();
    } };
}
