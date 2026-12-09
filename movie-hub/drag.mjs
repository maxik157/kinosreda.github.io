// Swipes along the poster strip scroll it, while a held or cross-axis gesture drags a film.
export function bindFilmDrag(root, { source, locate, start, drop, scroller, horizontal, touchPan = false }) {
    let drag;
    let cancelClick = false;
    let frame;

    function mark(target) {
        if (drag.target?.element === target?.element && drag.target?.edge === target?.edge) return;
        drag.target?.element.removeAttribute('data-drop-edge');
        drag.target = target;
        if (target) target.element.dataset.dropEdge = target.edge;
    }

    function update() {
        frame = undefined;
        if (!drag?.ghost) return;
        const { x, y, data } = drag;
        drag.ghost.style.transform = `translate3d(${x + 13}px, ${y + 14}px, 0)`;
        mark(locate(document.elementFromPoint(x, y), x, y, data));
        if (!scroller) return;
        const bounds = scroller.getBoundingClientRect();
        if (x < bounds.left - 12 || x > bounds.right + 12 || y < bounds.top - 12 || y > bounds.bottom + 12) return;
        const across = horizontal?.();
        const nearStart = across ? x - bounds.left : y - bounds.top;
        const nearEnd = across ? bounds.right - x : bounds.bottom - y;
        const step = nearStart < 44 ? -(44 - nearStart) * .27 : nearEnd < 44 ? (44 - nearEnd) * .27 : 0;
        if (!step) return;
        const previous = across ? scroller.scrollLeft : scroller.scrollTop;
        if (across) scroller.scrollLeft += step;
        else scroller.scrollTop += step;
        if (previous !== (across ? scroller.scrollLeft : scroller.scrollTop)) frame = requestAnimationFrame(update);
    }

    root.addEventListener('pointerdown', event => {
        if (drag || !event.isPrimary || event.button !== 0) return;
        cancelClick = false;
        const handle = event.target.closest(source);
        if (!handle) return;
        const data = start(handle);
        if (!data) return;
        drag = { handle, data, pointerId: event.pointerId, originX: event.clientX, originY: event.clientY,
            originTime: event.timeStamp, scrollStart: horizontal?.() ? scroller.scrollLeft : scroller?.scrollTop };
        handle.setPointerCapture(event.pointerId);
        handle.addEventListener('lostpointercapture', finish, { once: true });
    });

    root.addEventListener('pointermove', event => {
        if (drag?.pointerId !== event.pointerId) return;
        drag.x = event.clientX;
        drag.y = event.clientY;
        const dx = drag.x - drag.originX;
        const dy = drag.y - drag.originY;
        const across = horizontal?.();
        if (drag.panning) {
            if (across) scroller.scrollLeft = drag.scrollStart - dx;
            else scroller.scrollTop = drag.scrollStart - dy;
            return;
        }
        if (!drag.ghost) {
            if (Math.hypot(dx, dy) < 7) return;
            if (touchPan && event.pointerType === 'touch' && event.timeStamp - drag.originTime < 200 &&
                (across ? Math.abs(dx) > Math.abs(dy) : Math.abs(dy) >= Math.abs(dx))) {
                drag.panning = true;
                if (across) scroller.scrollLeft = drag.scrollStart - dx;
                else scroller.scrollTop = drag.scrollStart - dy;
                return;
            }
            const ghost = document.createElement('div');
            ghost.className = 'movie-drag-ghost';
            const poster = drag.data.poster;
            if (poster) {
                ghost.classList.add('movie-drag-ghost--poster');
                const image = document.createElement('img');
                image.src = poster;
                image.alt = '';
                const label = document.createElement('span');
                label.textContent = drag.data.title;
                ghost.append(image, label);
            } else ghost.textContent = drag.data.title;
            (root.closest('dialog') || document.body).append(ghost);
            drag.ghost = ghost;
            drag.handle.dataset.dragSource = '';
        }
        if (frame === undefined) frame = requestAnimationFrame(update);
    });

    function finish(event) {
        if (drag?.pointerId !== event.pointerId) return;
        const { ghost, handle, data, panning } = drag;
        const target = event.type === 'pointerup' && ghost
            ? locate(document.elementFromPoint(event.clientX, event.clientY), event.clientX, event.clientY, data)
            : null;
        drag.target?.element.removeAttribute('data-drop-edge');
        cancelAnimationFrame(frame);
        frame = undefined;
        drag = null;
        if (panning) {
            cancelClick = true;
            return;
        }
        if (!ghost) return;
        cancelClick = true;
        delete handle.dataset.dragSource;
        ghost.remove();
        if (target) drop(data, target);
    }

    root.addEventListener('pointerup', finish);
    root.addEventListener('pointercancel', finish);
    root.addEventListener('click', event => {
        if (!cancelClick || event.detail === 0) return;
        cancelClick = false;
        event.preventDefault();
        event.stopImmediatePropagation();
    }, true);
}
