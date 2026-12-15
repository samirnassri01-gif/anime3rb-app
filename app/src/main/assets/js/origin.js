/* origin.js - the shell's second, hidden WebView, used as a fetch tunnel.
 *
 * Why it exists (15 Dec 2026): after a day of testing, Cloudflare started
 * refusing the phone's IP on every route of anime3rb.com - search first, then
 * the home page - whatever headers the app sent. A challenge is answered by a
 * browser that runs the site's own JavaScript from the site's own origin, and
 * nothing the app can add to an HttpURLConnection or a file:// XHR passes it.
 *
 * So the shell (MainActivity) keeps one invisible WebView loaded at
 * https://anime3rb.com/ and this file asks it for every page:
 *
 *   page (file:///android_asset)        shell                    bridge WebView
 *   ------------------------------      ---------------------    ------------------
 *   Origin.request(url, cb)   ---->  originFetch(url, id)  --->  fetch(url, {credentials:'include'})
 *   Origin.onFetch(id, 200, html) <-- A3Origin.onFetch(id) <---  .then(r => r.text())
 *
 * The fetch runs inside the site's own page, so it carries the site's cookies
 * (including the Cloudflare clearance cookie), its origin, its TLS and JS
 * fingerprint, and the same user agent the WebView was loaded with. A request
 * a browser passes, this passes.
 *
 * And when even that is refused - his diagnostics, 15 Dec: home 200 through
 * the bridge, search blocked, same bridge, same cookies - a page is asked for
 * as a DOCUMENT instead, never as a script's request:
 *
 *   requestNav  the bridge WebView ITSELF navigates to the URL (originNav):
 *               a real document navigation, the same thing a typed address or
 *               a submitted form does, and the finished page's
 *               documentElement.outerHTML is read back. If a Cloudflare
 *               interstitial comes instead, the shell waits it out (the
 *               challenge's own JavaScript runs, the page may navigate again)
 *               and reads the results page that follows. This is what search
 *               uses now;
 *   requestDoc  a hidden iframe inside the site's own page, for a shell that
 *               has no navigation route.
 *
 * Rules this file keeps:
 *   - the site's own host only: a fetch from anime3rb.com to video.vid3rb.com
 *     would be answered by CORS, not by the site, so every other host keeps
 *     the old native path;
 *   - one request at a time, in order, so the bridge never looks like a burst;
 *   - a request waits while the bridge is loading, and is never reported to
 *     the screen as "blocked" during that wait;
 *   - one blocked answer reloads the bridge once and retries that page once,
 *     with `challenge solving` on the debug line; three reloads in all per run;
 *   - a bridge that cannot start, cannot answer, or stays refused hands the
 *     URL back to the caller, which falls back to the native path;
 *   - every path reports itself: `fetch via bridge 200 145233`,
 *     `fetch via document 200 145233`, `challenge solving`, `fallback native 403`.
 *
 * The TV build has no second WebView: origin.js is Android's alone, and on the
 * TV Net uses its XHR exactly as before. */

(function (global) {
    'use strict';

    var SITE_HOST = 'anime3rb.com';
    var MAX_RELOADS = 3;
    var MAX_BODY = 700000;
    var TIMEOUT = 15000;
    var WAIT_MS = 12000;

    /* off: no shell bridge (the TV, a test, an older APK).
     * loading: the bridge WebView is loading the site or reloading it.
     * ready: the site answered the probe; fetches are dispatched.
     * failed: it never got there; every request goes native. */
    var state = 'off';
    var inFlight = null;
    var queue = [];
    var seq = 0;
    var reloads = 0;
    var waitMs = WAIT_MS;
    var trace = null;
    var saidLoading = false;

    /* ---------- what else is loaded ---------- */

    /* window in the browser, the test's own globals in node: one lookup for
     * the shell's bridge and for Net's challenge check. */
    function shared(name) {
        try {
            if (typeof window !== 'undefined' && window && typeof window[name] !== 'undefined') {
                return window[name];
            }
        } catch (e) { /* not a window */ }
        try {
            if (typeof globalThis !== 'undefined' && typeof globalThis[name] !== 'undefined') {
                return globalThis[name];
            }
        } catch (e2) { /* nothing global */ }
        return null;
    }

    /* ---------- the shell ---------- */

    function shell() {
        var s = shared('AndroidPlayer');
        if (!s || typeof s.originFetch !== 'function') { return null; }
        return s;
    }

    function available() { return !!shell(); }

    function traceLine(line) {
        if (typeof trace === 'function') {
            try { trace(line); } catch (e) { /* the debug line is not the work */ }
        }
    }

    /* The site's own origin only. A different host would be a cross-origin
     * fetch inside the bridge, refused by CORS before it reaches the site. */
    function takeable(url) {
        var u = String(url || '');
        var m = /^https?:\/\/([^\/:?#]+)/i.exec(u);
        if (!m) { return false; }
        var host = m[1].toLowerCase();
        return host === SITE_HOST || host === 'www.' + SITE_HOST;
    }

    function looksBlocked(status, text) {
        if (status === 403 || status === 429 || status === 503) { return true; }
        var Net = shared('Net');
        if (Net && typeof Net.isChallenge === 'function') {
            try { return Net.isChallenge(text); } catch (e) { return false; }
        }
        return false;
    }

    /* ---------- the shell's answers ---------- */

    /* loading | ready | failed, pushed by the shell while the bridge loads,
     * reloads, gives up, or passes its probe. */
    function onState(next) {
        var name = String(next || '');
        if (name === 'ready') {
            state = 'ready';
        } else if (name === 'failed') {
            state = 'failed';
        } else if (name === 'loading') {
            state = 'loading';
        } else {
            return;
        }
        if (state === 'ready') { pump(); }
        if (state === 'failed') { flush('failed'); }
    }

    /**
     * The same page, asked for as a document: the bridge navigates a hidden
     * iframe to it inside the site's own page and hands back the document's
     * HTML. That is what the site's search form does when a browser submits
     * it, and what its wall answers; a script's fetch of the same URL is the
     * shape it refuses. Same cookies, same origin, same identity.
     */
    function requestDoc(url, opts, cb) {
        var o = opts || {};
        if (typeof o.trace === 'function') { trace = o.trace; }
        var sh = shell();
        if (!sh || typeof sh.originDoc !== 'function') { return cb({ ok: false, reason: 'off' }); }
        if (state === 'failed') { return cb({ ok: false, reason: 'failed' }); }
        if (state === 'off') {
            state = 'loading';
            try {
                var now = sh.originState ? String(sh.originState() || '') : '';
                if (now === 'ready') { state = 'ready'; }
                else if (now === 'failed') { state = 'failed'; return cb({ ok: false, reason: 'failed' }); }
            } catch (e) { /* stay loading */ }
        }

        var item = {
            url: url,
            cb: cb,
            doc: true,
            timeout: (typeof o.timeout === 'number' && o.timeout > 0) ? o.timeout : TIMEOUT,
            id: null,
            blocked: false,
            done: false,
            timer: null,
            waitTimer: null
        };
        queue.push(item);
        armWait(item);
        pump();
    }

    /**
     * One page as the ADDRESS BAR asks for it: the bridge WebView itself
     * navigates to the URL - a real document navigation, exactly what he does
     * when he types it or submits the site's form - and the shell hands back
     * the finished page's own outerHTML. A challenge the site puts in the way
     * is waited out there, inside the page, until the results appear or ten
     * seconds pass; the stages it went through come back with the answer so a
     * photo of the debug line says which one failed.
     */
    function requestNav(url, opts, cb) {
        var o = opts || {};
        if (typeof o.trace === 'function') { trace = o.trace; }
        var sh = shell();
        if (!sh || typeof sh.originNav !== 'function') { return cb({ ok: false, reason: 'off' }); }
        if (state === 'failed') { return cb({ ok: false, reason: 'failed' }); }
        if (state === 'off') {
            state = 'loading';
            try {
                var now = sh.originState ? String(sh.originState() || '') : '';
                if (now === 'ready') { state = 'ready'; }
                else if (now === 'failed') { state = 'failed'; return cb({ ok: false, reason: 'failed' }); }
            } catch (e) { /* stay loading */ }
        }

        var item = {
            url: url,
            cb: cb,
            nav: true,
            timeout: (typeof o.timeout === 'number' && o.timeout > 0) ? o.timeout : TIMEOUT,
            id: null,
            blocked: false,
            done: false,
            timer: null,
            waitTimer: null
        };
        queue.push(item);
        armWait(item);
        pump();
    }

    /* A3Origin.onNav(id, status, body, stages) arrives here: the bridge
     * navigated, and this is the document it ended on. 200 the page, 503 a
     * wall that never cleared, 0 nothing loaded at all (the timeout). */
    function onNav(id, status, body, stages) {
        var s = parseInt(status, 10);
        if (isNaN(s)) { s = 0; }
        var text = (body === undefined || body === null) ? '' : String(body);
        if (text.length > MAX_BODY) { text = text.substring(0, MAX_BODY); }
        var told = [];
        try { told = JSON.parse(String(stages || '[]')) || []; } catch (e) { told = []; }

        var item = inFlight;
        if (!item || item.id !== id) {
            /* a late answer for a navigation the page already gave up on */
            return;
        }
        if (s === 200 && text) {
            return settle(item, { ok: true, status: 200, text: text, stages: told });
        }
        if (s === 503) {
            return settle(item, { ok: true, status: 503, text: text, blocked: true, stages: told });
        }
        settle(item, { ok: false, reason: 'nav', status: s, stages: told });
    }

    /* A3Origin.onStage(text) arrives here while the bridge is navigating: one
     * stage of the wait, written to the debug line as it happens so a photo
     * taken mid-search already says which stage it is on. */
    function onStage(text) {
        var line = String(text || '').trim();
        if (!line) { return; }
        traceLine('<challenge> ' + line);
    }

    /* Is the navigation route there? A shell that has it is the shell this
     * build's search runs on. */
    function canNav() {
        var sh = shell();
        return !!(sh && typeof sh.originNav === 'function' && state !== 'failed');
    }

    /* A3Origin.onFetch(id, status, body) arrives here through the shell. */
    function onFetch(id, status, body) {
        var s = parseInt(status, 10);
        if (isNaN(s)) { s = 0; }
        var text = (body === undefined || body === null) ? '' : String(body);
        if (text.length > MAX_BODY) { text = text.substring(0, MAX_BODY); }

        var item = inFlight;
        if (!item || item.id !== id) {
            /* a late answer for a request the page already gave up on */
            return;
        }

        if (looksBlocked(s, text)) {
            /* A navigation that lands on an interstitial has already had its
             * wait, inside the bridge (the shell polls the DOM for the
             * challenge to clear). Reloading the bridge here would throw that
             * away and start again, so the refusal is reported as it is. */
            if (item.nav) {
                return settle(item, { ok: true, status: 503, text: text, blocked: true });
            }
            if (!item.blocked && reloads < MAX_RELOADS) {
                var sh = shell();
                var answer = 'reject';
                try { answer = sh ? sh.originReload() : 'reject'; } catch (e) { answer = 'reject'; }
                if (answer !== 'reject') {
                    reloads += 1;
                    item.blocked = true;
                    item.id = null;
                    clearTimer(item);
                    inFlight = null;
                    state = 'loading';
                    traceLine('challenge solving');
                    queue.unshift(item);
                    armWait(item);
                    return;
                }
            }
            return settle(item, { ok: true, status: s, text: text, blocked: true });
        }
        settle(item, { ok: true, status: s, text: text });
    }

    /* ---------- the queue ---------- */

    function clearTimer(item) {
        if (item.timer) {
            try { clearTimeout(item.timer); } catch (e) { /* older engines */ }
            item.timer = null;
        }
    }

    function clearWait(item) {
        if (item.waitTimer) {
            try { clearTimeout(item.waitTimer); } catch (e) { /* older engines */ }
            item.waitTimer = null;
        }
    }

    function settle(item, res) {
        if (!item || item.done) { return; }
        item.done = true;
        clearTimer(item);
        clearWait(item);
        if (inFlight === item) { inFlight = null; }
        try { item.cb(res); } catch (e) { /* the caller's trouble */ }
        pump();
    }

    function flush(reason) {
        var items = queue.slice();
        queue = [];
        for (var i = 0; i < items.length; i++) {
            settle(items[i], { ok: false, reason: reason });
        }
    }

    /* A request that waits too long for a bridge that never becomes ready is
     * handed back to the caller instead of hanging the screen. */
    function armWait(item) {
        clearWait(item);
        item.waitTimer = setTimeout(function () {
            item.waitTimer = null;
            if (item.done || item.id) { return; }
            var at = queue.indexOf(item);
            if (at !== -1) { queue.splice(at, 1); }
            settle(item, { ok: false, reason: 'wait' });
        }, waitMs);
    }

    function pump() {
        if (inFlight || !queue.length || state !== 'ready') { return; }
        var item = queue.shift();
        if (item.done) { return pump(); }
        clearWait(item);

        var sh = shell();
        if (!sh) { return settle(item, { ok: false, reason: 'off' }); }

        seq += 1;
        item.id = 'o' + seq;
        inFlight = item;
        item.timer = setTimeout(function () {
            item.timer = null;
            settle(item, { ok: false, reason: 'timeout' });
        }, item.timeout);

            var answer = 'reject';
        try {
            if (item.nav && typeof sh.originNav === 'function') {
                answer = sh.originNav(item.url, item.id);
            } else if (item.doc && typeof sh.originDoc === 'function') {
                answer = sh.originDoc(item.url, item.id);
            } else {
                answer = sh.originFetch(item.url, item.id);
            }
        } catch (e) { answer = 'reject'; }
        if (answer === 'reject') {
            settle(item, { ok: false, reason: 'reject' });
        }
    }

    /* request(url, opts, cb)
     *   cb gets { ok: true, status, text } when the bridge answered (a 403
     *   included: the caller decides what a refusal means), or
     *   { ok: false, reason } when the bridge could not serve it at all and
     *   the caller should use the native path.
     *   opts.timeout - ms for one dispatch (default 15 s)
     *   opts.trace   - function (line) for the debug line */
    function request(url, opts, cb) {
        var o = opts || {};
        if (typeof o.trace === 'function') { trace = o.trace; }

        var sh = shell();
        if (!sh) { return cb({ ok: false, reason: 'off' }); }
        if (state === 'failed') { return cb({ ok: false, reason: 'failed' }); }
        if (state === 'off') {
            /* the page loaded before the shell had a bridge: ask what it is */
            state = 'loading';
            try {
                var now = sh.originState ? String(sh.originState() || '') : '';
                if (now === 'ready') { state = 'ready'; }
                else if (now === 'failed') { state = 'failed'; return cb({ ok: false, reason: 'failed' }); }
            } catch (e) { /* stay loading */ }
        }

        if (state === 'loading' && !saidLoading) {
            saidLoading = true;
            traceLine('bridge loading');
        }

        var item = {
            url: url,
            cb: cb,
            timeout: (typeof o.timeout === 'number' && o.timeout > 0) ? o.timeout : TIMEOUT,
            id: null,
            blocked: false,
            done: false,
            timer: null,
            waitTimer: null
        };
        queue.push(item);
        armWait(item);
        pump();
    }

    var api = {
        site: SITE_HOST,
        request: request,
        requestDoc: requestDoc,
        requestNav: requestNav,
        onNav: onNav,
        onStage: onStage,
        canNav: canNav,
        onState: onState,
        onFetch: onFetch,
        available: available,
        takeable: takeable,
        state: function () { return state === 'off' && shell() ? 'loading' : state; },
        reloads: function () { return reloads; },
        maxReloads: MAX_RELOADS,
        queueLength: function () { return queue.length + (inFlight ? 1 : 0); },
        /* tests only: a shorter wait, and a clean slate */
        setWaitMs: function (ms) { waitMs = (typeof ms === 'number' && ms > 0) ? ms : WAIT_MS; },
        reset: function () {
            inFlight = null;
            queue = [];
            seq = 0;
            reloads = 0;
            state = 'off';
            saidLoading = false;
            waitMs = WAIT_MS;
        }
    };

    global.Origin = api;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
}(typeof window !== 'undefined' ? window : this));
