/* player.js - playback.
 *
 * Three tiers, tried in order, because the site hands out a signed MP4 on
 * video.vid3rb.com and the TV has to survive a codec or CORS surprise:
 *
 *   0. exo       - Android only: the shell's Media3 ExoPlayer takes the URL
 *                  through the AndroidPlayer bridge (see exoPlay below).
 *   1. avplay    - Samsung's native player. Not subject to CORS, decodes H.264
 *                  MP4 and HLS, so a token in the query string is all it needs.
 *   2. html5     - a plain <video> with the same URL.
 *   3. iframe    - the site's own player page, unchanged, if the URL itself
 *                  cannot be read cross-origin.
 *
 * A tier that is not there (no bridge, no avplay) is skipped, so the same
 * files drive the TV and the Android app.
 *
 * The debug line under the picture carries the tier, the avplay state and the
 * resolved URL, so a photo of the screen says where playback stopped. */

(function (global) {
    'use strict';

    var stage = null;
    var onState = function () {};
    var videoEl = null;
    var frameEl = null;
    var list = [];
    var at = 0;
    var current = null;
    var stateText = 'idle';
    var failAll = null;

    function hasAvplay() {
        return typeof webapis !== 'undefined' && webapis && webapis.avplay;
    }

    /* The Android shell injects AndroidPlayer. ExoPlayer gets the resolved
     * MP4, and the shell calls exoNote / exoError back on this object. */
    var exo = { url: '', onFail: null, advanced: true };

    function hasExo() {
        return typeof global.AndroidPlayer !== 'undefined' && global.AndroidPlayer &&
            typeof global.AndroidPlayer.play === 'function';
    }

    function exoPlay(url, onFail) {
        exo = { url: url, onFail: onFail, advanced: false };
        setState('exo opening');
        var answer = '';
        try {
            answer = String(global.AndroidPlayer.play(url) || '');
        } catch (e) {
            answer = 'reject';
        }
        if (answer === 'reject') {
            exo.advanced = true;
            setState('exo refused');
            setTimeout(onFail, 120);
        }
    }

    /* Called by the Android shell as playback moves on: playing, buffering,
     * ready, ended. Only the debug line changes. */
    function exoNote(text) {
        if (!exo.url || exo.advanced) { return; }
        setState('exo ' + text);
    }

    /* Called by the Android shell when ExoPlayer cannot play the URL: the
     * next tier (the page's own <video>, then the site player) takes over. */
    function exoError(text) {
        if (exo.advanced) { return; }
        exo.advanced = true;
        setState('exo fail' + (text ? ' ' + String(text).substring(0, 40) : ''));
        var cb = exo.onFail;
        setTimeout(function () { if (cb) { cb(); } }, 120);
    }

    function setState(text) {
        stateText = text;
        onState(text, current);
    }

    function clearElements() {
        if (videoEl && videoEl.parentNode) {
            try { videoEl.pause(); } catch (e) { /* not playing */ }
            videoEl.parentNode.removeChild(videoEl);
        }
        videoEl = null;
        if (frameEl && frameEl.parentNode) { frameEl.parentNode.removeChild(frameEl); }
        frameEl = null;
        if (stage) {
            while (stage.firstChild) { stage.removeChild(stage.firstChild); }
        }
        if (hasAvplay()) {
            try { webapis.avplay.stop(); } catch (e2) { /* not open */ }
            try { webapis.avplay.close(); } catch (e3) { /* not open */ }
        }
        exo.advanced = true;
        if (hasExo()) {
            try { global.AndroidPlayer.stop(); } catch (e4) { /* shell gone */ }
        }
    }

    function next() {
        at++;
        if (at >= list.length) {
            setState('failed');
            var cb = failAll;
            failAll = null;
            if (cb) { cb(current); }
            return;
        }
        start();
    }

    function start() {
        var entry = list[at];
        if (!entry) { return next(); }
        current = entry;
        clearElements();

        if (entry.tier === 'iframe') {
            setState('iframe');
            frameEl = document.createElement('iframe');
            frameEl.setAttribute('src', entry.url);
            frameEl.setAttribute('frameborder', '0');
            frameEl.setAttribute('allow', 'autoplay; encrypted-media; fullscreen');
            frameEl.setAttribute('allowfullscreen', 'true');
            stage.appendChild(frameEl);
            return;
        }

        if (entry.tier === 'exo') {
            if (!hasExo()) { return next(); }
            exoPlay(entry.url, next);
            return;
        }

        if (entry.tier === 'avplay') {
            if (!hasAvplay()) { return next(); }
            avplayPlay(entry.url, next);
            return;
        }

        html5Play(entry.url, next);
    }

    function avplayPlay(url, onFail) {
        var p = webapis.avplay;
        var settled = false;

        function fail(where, err) {
            if (settled) { return; }
            settled = true;
            setState('avplay fail ' + where + (err ? ' ' + String(err).substring(0, 40) : ''));
            setTimeout(onFail, 120);
        }

        setState('avplay open');

        try {
            p.open(url);
        } catch (e) {
            return fail('open', e);
        }

        try {
            p.setDisplayRect(0, 0, 1920, 1080);
            if (p.setDisplayMethod) { p.setDisplayMethod('PLAYER_DISPLAY_MODE_LETTER_BOX'); }
        } catch (e2) { /* older avplay has no display method setter */ }

        try {
            p.setListener({
                onbufferingstart: function () { setState('avplay buffering'); },
                onbufferingprogress: function () { /* keep the last state */ },
                onbufferingcomplete: function () { setState('avplay playing'); },
                oncurrentplaytime: function () { /* debug line stays on state + url */ },
                onstreamcompleted: function () { setState('avplay completed'); },
                onerror: function (err) { fail('error', err); },
                onsubtitlechange: function () { /* no subtitles in v1 */ },
                ondrmevent: function () { /* no DRM in v1 */ },
                onevent: function () { /* avplay event channel */ }
            });
        } catch (e3) { /* listener optional on some firmwares */ }

        setState('avplay preparing');

        try {
            p.prepareAsync(function () {
                if (settled) { return; }
                setState('avplay prepared');
                try {
                    p.play();
                    setState('avplay playing');
                } catch (e4) {
                    fail('play', e4);
                }
            }, function (err) {
                fail('prepare', err);
            });
        } catch (e5) {
            fail('prepare call', e5);
        }
    }

    function html5Play(url, onFail) {
        setState('html5 loading');
        videoEl = document.createElement('video');
        videoEl.setAttribute('src', url);
        videoEl.setAttribute('playsinline', 'true');
        videoEl.setAttribute('controls', 'controls');
        videoEl.style.width = '100%';
        videoEl.style.height = '100%';
        videoEl.style.background = '#000';

        var settled = false;
        videoEl.addEventListener('loadeddata', function () {
            setState('html5 ready');
            settled = true;
        }, false);
        videoEl.addEventListener('playing', function () {
            setState('html5 playing');
            settled = true;
        }, false);
        videoEl.addEventListener('error', function () {
            if (!settled) { setState('html5 error'); }
            onFail();
        }, false);

        stage.appendChild(videoEl);
        try { videoEl.play(); } catch (e) { /* autoplay policy */ }
    }

    var Player = {
        init: function (stageEl, stateCallback) {
            stage = stageEl;
            onState = stateCallback || function () {};
        },

        /* entries: [{ tier: 'exo'|'avplay'|'html5'|'iframe', url: '...', label: '...' }] */
        playList: function (entries, onAllFail) {
            list = entries || [];
            at = 0;
            failAll = onAllFail || null;
            if (!list.length) {
                setState('no source');
                if (failAll) { failAll(null); }
                return;
            }
            start();
        },

        stop: function () {
            list = [];
            at = 0;
            current = null;
            clearElements();
            setState('idle');
        },

        toggle: function () {
            if (!current) { return; }
            if (current.tier === 'exo' && hasExo()) {
                try { global.AndroidPlayer.toggle(); } catch (e0) { /* shell gone */ }
                return;
            }
            if (current.tier === 'avplay' && hasAvplay()) {
                try {
                    if (webapis.avplay.getState() === 'PLAYING') {
                        webapis.avplay.pause();
                        setState('avplay paused');
                    } else if (webapis.avplay.getState() === 'PAUSED') {
                        webapis.avplay.play();
                        setState('avplay playing');
                    }
                } catch (e) { /* ignore */ }
                return;
            }
            if (videoEl) {
                if (videoEl.paused) { videoEl.play(); setState('html5 playing'); }
                else { videoEl.pause(); setState('html5 paused'); }
            }
        },

        seek: function (seconds) {
            if (!current) { return; }
            if (current.tier === 'exo' && hasExo()) {
                try { global.AndroidPlayer.seekBy(seconds); } catch (e0) { /* shell gone */ }
                return;
            }
            if (current.tier === 'avplay' && hasAvplay()) {
                try {
                    var now = webapis.avplay.getCurrentTime();
                    var target = Math.max(0, now + seconds * 1000);
                    webapis.avplay.seekTo(target);
                } catch (e) { /* ignore */ }
                return;
            }
            if (videoEl) {
                videoEl.currentTime = Math.max(0, videoEl.currentTime + seconds);
            }
        },

        state: function () { return stateText; },
        current: function () { return current; },
        hasAvplay: hasAvplay,
        hasExo: hasExo,
        /* the Android shell reports playback here */
        exoNote: exoNote,
        exoError: exoError
    };

    global.Player = Player;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = Player;
    }
}(typeof window !== 'undefined' ? window : this));
