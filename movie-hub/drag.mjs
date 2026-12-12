const dragDistance = 8;
const holdDelay = 280;

export function bindFilmDrag(root, { source, locate, start, drop, scroller, horizontal, outerScroller }) {
    let drag;
    let cancelClick = false;
    let frame;

    function mark(target) {
        if (drag.target?.element === target?.element && drag.target?.edge === target?.edge) return;
        drag.target?.element.removeAttribute('data-drop-edge');
        drag.target = target;
        if (target) target.element.dataset.dropEdge = target.edge;
    }

    function scrollAtEdge(element, across, x, y) {
        if (!element) return false;
        const bounds = element.getBoundingClientRect();
        if (x < bounds.left - 12 || x > bounds.right + 12 || y < bounds.top - 12 || y > bounds.bottom + 12) return false;
        const nearStart = across ? x - bounds.left : y - bounds.top;
        const nearEnd = across ? bounds.right - x : bounds.bottom - y;
        const step = nearStart < 44 ? -(44 - nearStart) * .27 : nearEnd < 44 ? (44 - nearEnd) * .27 : 0;
        if (!step) return false;
        const axis = across ? 'scrollLeft' : 'scrollTop';
        const previous = element[axis];
        element[axis] += step;
        return previous !== element[axis];
    }

    function update() {
        frame = undefined;
        if (!drag?.ghost) return;
        const { x, y, data } = drag;
        drag.ghost.style.transform = `translate3d(${x + 13}px, ${y + 14}px, 0)`;
        mark(locate(document.elementFromPoint(x, y), x, y, data));
        if (drag.moved && (scrollAtEdge(scroller, horizontal?.(), x, y) || scrollAtEdge(outerScroller, false, x, y))) {
            frame = requestAnimationFrame(update);
        }
    }

    function begin(handle, point, id, touch) {
        cancelClick = false;
        if (!handle) return;
        const data = start(handle);
        if (!data) return;
        const { clientX: x, clientY: y } = point;
        drag = { handle, data, id, touch, x, y, originX: x, originY: y };
        if (touch) drag.timer = setTimeout(() => drag?.handle.isConnected ? lift() : finish(), holdDelay);
    }

    function lift() {
        const ghost = document.createElement('div');
        ghost.className = 'movie-drag-ghost';
        if (drag.data.poster) {
            ghost.classList.add('movie-drag-ghost--poster');
            const image = document.createElement('img');
            image.src = drag.data.poster;
            image.alt = '';
            const label = document.createElement('span');
            label.textContent = drag.data.title;
            ghost.append(image, label);
        } else ghost.textContent = drag.data.title;
        (root.closest('dialog') || document.body).append(ghost);
        drag.ghost = ghost;
        drag.handle.dataset.dragSource = '';
        update();
    }

    function move(point) {
        drag.x = point.clientX;
        drag.y = point.clientY;
        if (Math.hypot(drag.x - drag.originX, drag.y - drag.originY) >= dragDistance) drag.moved = true;
        if (!drag.ghost && drag.moved) {
            if (drag.touch) return finish();
            root.setPointerCapture(drag.id);
            lift();
        }
        if (drag?.ghost && frame === undefined) frame = requestAnimationFrame(update);
    }

    function finish(point) {
        if (!drag) return;
        const { ghost, handle, data, moved, timer } = drag;
        clearTimeout(timer);
        const target = point && ghost && moved
            ? locate(document.elementFromPoint(point.clientX, point.clientY), point.clientX, point.clientY, data)
            : null;
        mark(null);
        cancelAnimationFrame(frame);
        frame = undefined;
        drag = null;
        if (!ghost) return;
        cancelClick = true;
        delete handle.dataset.dragSource;
        ghost.remove();
        if (target) drop(data, target);
    }

    root.addEventListener('dragstart', event => {
        if (event.target.closest(source)) event.preventDefault();
    });
    root.addEventListener('contextmenu', event => {
        if (drag?.touch && event.target.closest(source)) event.preventDefault();
    });
    root.addEventListener('pointerdown', event => {
        if (!drag && event.isPrimary && event.button === 0 && event.pointerType !== 'touch') {
            begin(event.target.closest(source), event, event.pointerId, false);
        }
    });
    root.addEventListener('pointermove', event => {
        if (drag?.touch || drag?.id !== event.pointerId) return;
        if (!event.buttons) return finish();
        move(event);
    });
    root.addEventListener('pointerleave', () => { if (drag && !drag.touch && !drag.ghost) finish(); });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
        root.addEventListener(type, event => {
            if (drag && !drag.touch && drag.id === event.pointerId) finish(type === 'pointerup' ? event : undefined);
        });
    }

    root.addEventListener('touchstart', event => {
        if (event.touches.length !== 1) return finish();
        if (!event.cancelable) return;
        const touch = event.changedTouches[0];
        if (!drag && touch) begin(event.target.closest(source), touch, touch.identifier, true);
    }, { passive: false });
    // Cancel the first move only after a hold. A swipe before that can scroll natively.
    root.addEventListener('touchmove', event => {
        if (!drag?.touch) return;
        const touch = [...event.changedTouches].find(touch => touch.identifier === drag.id);
        if (!touch) return;
        if (!event.cancelable) return finish();
        if (drag.ghost) event.preventDefault();
        move(touch);
    }, { passive: false });
    for (const type of ['touchend', 'touchcancel']) {
        root.addEventListener(type, event => {
            if (!drag?.touch) return;
            const touch = [...event.changedTouches].find(touch => touch.identifier === drag.id);
            if (!touch) return;
            if (type === 'touchend' && drag.ghost && event.cancelable) event.preventDefault();
            finish(type === 'touchend' ? touch : undefined);
        });
    }
    root.addEventListener('click', event => {
        if (!cancelClick || event.detail === 0) return;
        cancelClick = false;
        event.preventDefault();
        event.stopImmediatePropagation();
    }, true);
}
