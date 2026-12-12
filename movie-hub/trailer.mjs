function trailerSegments(duration) {
    const length = Math.min(1.6, duration * .11);
    return [.35, .52, .69].map(fraction => {
        const start = duration * fraction;
        return { start, end: start + length };
    });
}

export function mountTrailer(hero, urls) {
    const layer = document.createElement('div');
    layer.className = 'movie-hero-trailer';
    layer.setAttribute('aria-hidden', 'true');
    const video = document.createElement('video');
    video.setAttribute('muted', '');
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.disablePictureInPicture = true;
    video.disableRemotePlayback = true;
    video.tabIndex = -1;
    layer.append(video);
    hero.prepend(layer);

    const events = new AbortController();
    const { signal } = events;
    let segments;
    let index = 0;
    let seeking = false;
    let playing = false;
    let playRequest;
    let frame;
    let shown = false;
    let needsGesture = false;
    let sourceIndex = 0;
    let sourceTimer;

    function crop() {
        const { clientWidth: width, clientHeight: height } = layer;
        if (!width || !height || !video.videoWidth || !video.videoHeight) return;
        const fit = Math.max(width / video.videoWidth, height / video.videoHeight);
        // Allow for letterboxing or pillarboxing baked into a widescreen file.
        const zoom = Math.max(1, width / (video.videoWidth * fit * .76), height / (video.videoHeight * fit * .69));
        video.style.setProperty('--movie-trailer-zoom', String(zoom));
    }

    const size = new ResizeObserver(crop);
    size.observe(layer);

    function cancelFrame() {
        if (frame === undefined) return;
        video.cancelVideoFrameCallback(frame);
        frame = undefined;
    }

    function dispose() {
        if (signal.aborted) return;
        clearTimeout(sourceTimer);
        cancelFrame();
        events.abort();
        size.disconnect();
        hero.classList.remove('movie-hero--trailer');
        video.pause();
        video.removeAttribute('src');
        video.load();
        layer.remove();
    }

    function loadSource() {
        clearTimeout(sourceTimer);
        cancelFrame();
        segments = undefined;
        index = 0;
        seeking = false;
        shown = false;
        needsGesture = false;
        video.classList.remove('is-visible');
        hero.classList.remove('movie-hero--trailer');
        video.src = urls[sourceIndex];
        if (sourceIndex + 1 < urls.length) sourceTimer = setTimeout(useFallback, 4200);
    }

    function useFallback() {
        if (sourceIndex + 1 === urls.length) return dispose();
        sourceIndex++;
        loadSource();
    }

    function play() {
        if (!playing || signal.aborted || playRequest || needsGesture || !video.paused) return;
        video.muted = true;
        const source = sourceIndex;
        playRequest = video.play().catch(error => {
            if (source !== sourceIndex || signal.aborted) return;
            if (error.name === 'NotAllowedError') needsGesture = true;
            if (error.name === 'NotSupportedError') useFallback();
        }).finally(() => {
            playRequest = undefined;
            if (!playing) video.pause();
            else if (source !== sourceIndex) play();
        });
    }

    function showFrame(time) {
        if (shown || !playing || video.paused || !segments || seeking || video.seeking || video.readyState < 2 || time < segments[index].start - .08) return;
        shown = true;
        clearTimeout(sourceTimer);
        video.classList.add('is-visible');
        hero.classList.add('movie-hero--trailer');
    }

    function watchFrame() {
        if (shown || !playing || frame !== undefined || !video.requestVideoFrameCallback) return;
        frame = video.requestVideoFrameCallback((_, metadata) => {
            frame = undefined;
            showFrame(metadata.mediaTime);
            watchFrame();
        });
    }

    function seek() {
        seeking = true;
        video.currentTime = segments[index].start;
    }

    video.addEventListener('loadedmetadata', () => {
        if (!Number.isFinite(video.duration) || video.duration < 5) return useFallback();
        segments = trailerSegments(video.duration);
        crop();
        seek();
        play();
    }, { signal });
    video.addEventListener('error', () => { if (video.error) useFallback(); }, { signal });
    video.addEventListener('seeked', () => {
        clearTimeout(sourceTimer);
        seeking = false;
        play();
        watchFrame();
    }, { signal });
    video.addEventListener('playing', () => {
        if (video.requestVideoFrameCallback) watchFrame();
        else showFrame(video.currentTime);
    }, { signal });
    video.addEventListener('canplay', play, { signal });
    video.addEventListener('timeupdate', () => {
        if (!playing || !segments || seeking || video.seeking) return;
        if (!video.requestVideoFrameCallback) showFrame(video.currentTime);
        if (video.currentTime < segments[index].end) return;
        index = (index + 1) % segments.length;
        seek();
    }, { signal });
    function retryFromGesture() {
        if (!playing) return;
        needsGesture = false;
        play();
    }
    document.addEventListener('pointerup', retryFromGesture, { signal });
    document.addEventListener('touchend', retryFromGesture, { signal, passive: true });
    document.addEventListener('keydown', retryFromGesture, { signal });
    loadSource();

    return {
        setPlaying(value) {
            if (signal.aborted || value === playing) return;
            playing = value;
            if (playing) {
                needsGesture = false;
                play();
                watchFrame();
            } else {
                cancelFrame();
                video.pause();
            }
        },
        dispose
    };
}
