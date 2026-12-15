/* net.js - every network call in the app goes through here.
 *
 * Three rules hold everywhere:
 *   - a Cloudflare challenge, the site's own block page, a 403 or a dead
 *     connection never reaches the UI as a blank screen: it comes back as an
 *     error the app can show;
 *   - a blocked or dead call is retried twice, 1.2 s and then 3 s later, and
 *     the caller hears about every retry so the screen can say so;
 *   - on Android the request is made by the shell, not by the WebView: one
 *     cookie jar for the home page, the search and every episode page, and a
 *     browser's own headers, with no "Origin: null" - the marker a page loaded
 *     from a file:// origin puts on every XHR, and the one the site's search
 *     route answers with its block page while the home page loads fine;
 *   - and since 15 Dec 2026 the shell's first route is the bridge: the hidden
 *     WebView loaded at the site's own address asks for the page from inside
 *     the site, so the challenge Cloudflare serves to app traffic is answered
 *     by the browser engine that can answer it (js/origin.js). Only when that
 *     bridge cannot start or cannot answer does a page go out the old native
 *     way. Every fetch says which path served it: `fetch via bridge 200 145233`,
 *     `challenge solving`, `fallback native 403`.
 *
 * Why the site blocks search (read 15 Dec 2026): https://anime3rb.com/search?q=
 * naruto answers 200 with 20 real results to an ordinary page fetch, so the
 * route itself is open; what differs in the app is the shape of the request -
 * no Referer, no Accept-Language, and Origin: null. The shell's fetch removes
 * those three differences and keeps the cookies the home page was given, and
 * it carried the home page while search still came back refused (his
 * diagnostics, 15 Dec: home 200, search blocked through the same bridge).
 *
 * So search is never asked for as a script's request at all. It goes out as a
 * document (options.mode = 'doc'): the shell's bridge WebView navigates to the
 * form's own URL - exactly what a typed address or a submitted form does - and
 * hands back the finished document (js/origin.js requestNav). A shell without
 * that route uses a hidden iframe inside the site's own page instead, and a
 * page that is refused all the same opens the site's own search page. */

(function (global) {
    'use strict';

    var SITE = 'https://anime3rb.com';
    var RETRY_DELAYS = [1200, 3000];
    var TIMEOUT = 15000;
    var BRIDGE = 'AndroidPlayer';

    /* One line per fetch for the on-screen debug line, so a single photo says
     * whether the bridge carried the page or the fallback did. app.js or a
     * test sets it; with none set, note() writes the debug line itself. */
    var trace = null;

    var MSG = {
        blocked: 'الموقع حجب الطلب — جرب مرة أخرى',
        network: 'ما قدرناش نوصلو للموقع — تحقق من الاتصال',
        http: 'الموقع رد بخطأ — جرب مرة أخرى',
        empty: 'الصفحة رجعت خاوية — جرب مرة أخرى'
    };

    /* A Cloudflare interstitial, a "checking your browser" page or the site's
     * own bot wall: all of them must read as "blocked", not as "no content".
     * The site's own wall is the page carrying 'الموقع حجب الطلب', which is
     * exactly what his screenshot showed on the search route. */
    function isChallenge(html) {
        if (!html) { return false; }
        var marks = [
            'الموقع حجب الطلب',
            'حجب الطلب',
            'Just a moment',
            'cf-challenge',
            'challenge-platform',
            'cf-browser-verification',
            'cf_chl_opt',
            'cf-mitigated',
            '__cf_chl',
            'Attention Required',
            'Checking your browser'
        ];
        for (var i = 0; i < marks.length; i++) {
            if (html.indexOf(marks[i]) !== -1) { return true; }
        }
        /* A real page of this site is large; a tiny body with a script tag is
         * the shape of an anti-bot wall. */
        if (html.length < 1200 && html.indexOf('<script') !== -1 && html.indexOf('</html>') !== -1) {
            return true;
        }
        return false;
    }

    /* ---------- the shell's own fetch (Android) ---------- */

    var seq = 0;
    var pending = {};

    function bridge() {
        if (typeof AndroidPlayer === 'undefined' || !AndroidPlayer) { return null; }
        return (typeof AndroidPlayer.netFetch === 'function') ? AndroidPlayer : null;
    }

    /* The shell answers here, once per request, with the status and the body.
     * A late answer for a request the page already gave up on is dropped. */
    function onNative(id, status, body) {
        var finish = pending[id];
        if (!finish) { return; }
        delete pending[id];
        finish(status, body);
    }

    function viaNative(shell, url, timeout, cb) {
        seq += 1;
        var id = 'nf' + seq;
        var done = false;
        var timer = setTimeout(function () { finish(0, ''); }, timeout);

        function finish(status, text) {
            if (done) { return; }
            done = true;
            try { clearTimeout(timer); } catch (e) { /* older engines */ }
            delete pending[id];
            cb(status, text || '');
        }

        pending[id] = finish;
        try {
            shell.netFetch(url, id);
        } catch (e2) {
            delete pending[id];
            try { clearTimeout(timer); } catch (e3) { /* older engines */ }
            return false;
        }
        return true;
    }

    /* ---------- the page's own XHR (the TV) ---------- */

    function viaXhr(url, timeout, cb) {
        var xhr = new XMLHttpRequest();
        var done = false;

        function finish(status, text) {
            if (done) { return; }
            done = true;
            cb(status, text || '');
        }

        try {
            xhr.open('GET', url, true);
            try { xhr.withCredentials = true; } catch (e0) { /* older engines */ }
            try { xhr.overrideMimeType('text/html; charset=utf-8'); } catch (e1) { /* older engines */ }
            /* The three headers a browser sends and a bare XHR does not; the
             * ones an engine refuses to set are skipped, never thrown. */
            try { xhr.setRequestHeader('Accept', 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'); } catch (e2) { /* refused header */ }
            try { xhr.setRequestHeader('Accept-Language', 'ar,en;q=0.8'); } catch (e3) { /* refused header */ }
            try { xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest'); } catch (e4) { /* refused header */ }
            try {
                xhr.timeout = (typeof timeout === 'number' && timeout > 0) ? timeout : TIMEOUT;
            } catch (e5) { /* older engines */ }
            xhr.onreadystatechange = function () {
                if (xhr.readyState !== 4) { return; }
                var status = 0;
                var text = '';
                try { status = xhr.status; } catch (e6) { status = 0; }
                try { text = xhr.responseText || ''; } catch (e7) { text = ''; }
                finish(status, text);
            };
            xhr.ontimeout = function () { finish(0, ''); };
            xhr.onerror = function () { finish(0, ''); };
            xhr.send();
        } catch (e8) {
            finish(0, '');
        }
    }

    /* ---------- one attempt, classified ---------- */

    function classify(status, text) {
        if (status >= 200 && status < 300) {
            if (isChallenge(text)) { return 'blocked'; }
            if (!text || text.length < 40) { return 'empty'; }
            return null;
        }
        if (status === 0 || status === 403 || status === 429 || status === 503) { return 'blocked'; }
        return 'http';
    }

    /* window in the browser, the test's own globals in node: one lookup. */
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

    /* The bridge, when this build has one and the URL is on the site's own
     * host. Read at call time: origin.js loads before net.js, but a test or
     * the TV build may have no bridge at all. */
    function origin() {
        var O = shared('Origin');
        if (!O || typeof O.request !== 'function' || typeof O.available !== 'function') { return null; }
        try { return O.available() ? O : null; } catch (e) { return null; }
    }

    function note(line) {
        if (typeof trace === 'function') {
            try { trace(line); return; } catch (e) { /* fall through and write it */ }
        }
        /* Nobody registered a sink (app.js does on boot, the tests do their
         * own): write the page's debug line itself, in the two places app.js
         * writes it - the line on screen and the TextView the shell draws
         * over the video - so a photo of the phone still says which path
         * carried the page. */
        try {
            if (typeof document !== 'undefined' && document.getElementById) {
                var line2 = document.getElementById('dbg');
                if (line2) { line2.textContent = line; }
            }
            if (typeof AndroidPlayer !== 'undefined' && AndroidPlayer && AndroidPlayer.debug) {
                AndroidPlayer.debug(line);
            }
        } catch (e2) { /* nothing to write to */ }
    }

    function attempt(url, opts, cb) {
        var timeout = (typeof opts.timeout === 'number' && opts.timeout > 0) ? opts.timeout : TIMEOUT;
        var shell = bridge();
        var O = (opts.viaBridge === false) ? null : origin();

        function answer(status, text, path, stages) {
            cb({
                kind: classify(status, text),
                text: text,
                status: status,
                path: path || '',
                stages: stages || []
            });
        }

        /* The stages a document request went through, for the debug line: an
         * interstitial it waited out, the second it resolved at. */
        function tellStages(path, stages) {
            for (var i = 0; i < (stages || []).length; i++) {
                note('<challenge> ' + path + ' ' + stages[i]);
            }
        }

        /* The old route: the shell's own HTTP client, then the page's XHR. */
        function native() {
            if (shell) {
                var started = viaNative(shell, url, timeout, function (status, text) {
                    note('fallback native ' + status);
                    answer(status, text, 'native');
                });
                if (started) { return; }
            }
            viaXhr(url, timeout, function (status, text) { answer(status, text, 'xhr'); });
        }

        /* mode:'doc' asks for the page the way a browser asks for it, never
         * the way a script does: no fetch, no XHR. Search goes this way
         * because that is the shape the site's wall answers (his diagnostics:
         * home 200 through the bridge, search blocked).
         *
         *   nav  the bridge WebView itself navigates to the URL - what a typed
         *        address or a submitted form does - and the finished document
         *        is read back whole;
         *   doc  a hidden iframe inside the site's own page, for a shell that
         *        has no navigation route.
         *
         * A shell that has neither, or refuses, still falls back to the
         * native path so an older APK keeps working. */
        var docRoute = '';
        if (opts.mode === 'doc' && O && typeof O.takeable === 'function' && O.takeable(url)) {
            if (typeof O.requestNav === 'function' && (!O.canNav || O.canNav())) {
                docRoute = 'nav';
            } else if (typeof O.requestDoc === 'function') {
                docRoute = 'doc';
            }
        }

        if (docRoute) {
            var ask = (docRoute === 'nav') ? O.requestNav : O.requestDoc;
            ask.call(O, url, { timeout: timeout, trace: note }, function (res) {
                if (res && res.ok) {
                    var body = res.text || '';
                    var stages = res.stages || [];
                    tellStages(docRoute, stages);
                    note('fetch via ' + (docRoute === 'nav' ? 'navigation' : 'document') +
                        ' ' + res.status + ' ' + body.length);
                    return answer(res.status, body, docRoute, stages);
                }
                var why = (res && res.reason) || '';
                /* The navigation RAN and did not land: that is the answer, and
                 * asking again as a script's fetch would be the very shape the
                 * wall refuses. Only a shell that would not take the
                 * navigation at all falls back to the old path. */
                if (docRoute === 'nav' && (why === 'nav' || why === 'timeout')) {
                    tellStages('nav', res.stages);
                    return answer(res.status || 0, '', 'nav', res.stages);
                }
                native();
            });
            return;
        }

        if (O && typeof O.takeable === 'function' && O.takeable(url)) {
            O.request(url, { timeout: timeout, trace: note }, function (res) {
                if (res && res.ok) {
                    var body = res.text || '';
                    note('fetch via bridge ' + res.status + ' ' + body.length);
                    return answer(res.status, body, 'bridge');
                }
                native();
            });
            return;
        }
        native();
    }

    /* get(url, cb, options)
     *   cb(err, html, status) where err is null or { kind: 'blocked'|'network'|'http'|'empty', message }
     *   options.retry       - false stops after the first attempt (default: 2 retries)
     *   options.retries     - how many retries (default 2, the most the site's
     *                         wall has ever needed to clear)
     *   options.retryDelays - ms between attempts; the tests pass tiny ones
     *   options.timeout     - ms for one attempt (default 15 s; the diagnostics
     *                         screen asks for less so it stays inside 30 s)
     *   options.mode        - 'doc' asks for the page as a DOCUMENT, never as
     *                         a fetch: the bridge navigates to it (a typed
     *                         address / a submitted form) and the finished
     *                         page is read back. This is the search route.
     *   options.onRetry     - function (kind, attempt) called before each retry,
     *                         1-based, so the screen can say 'محاولة 2' */
    function get(url, cb, options) {
        var opts = options || {};
        var delays = (opts.retryDelays && opts.retryDelays.length) ? opts.retryDelays : RETRY_DELAYS;
        var tries = (opts.retry === false) ? 0
            : (typeof opts.retries === 'number' ? opts.retries : delays.length);
        var made = 0;

        function run(left) {
            attempt(url, opts, function (res) {
                if (!res.kind) { return cb(null, res.text, res.status, res.path || '', res); }
                if (left <= 0) {
                    return cb({
                        kind: res.kind,
                        message: MSG[res.kind] || MSG.http,
                        status: res.status,
                        path: res.path || '',
                        stages: res.stages || []
                    });
                }
                made += 1;
                var delay = delays[Math.min(made - 1, delays.length - 1)];
                if (typeof opts.onRetry === 'function') {
                    try { opts.onRetry(res.kind, made); } catch (e) { /* the caller's */ }
                }
                setTimeout(function () { run(left - 1); }, delay);
            });
        }

        run(tries);
    }

    /* One line naming what a page fetch went through, in the words a photo of
     * the screen can carry:
     *
     *   nav 200 145233           the bridge navigated and read the page
     *   bridge 200 145233        the bridge fetched it from inside the site
     *   nav challenge            it landed on the site's wall and never left it
     *   nav blocked 503          the wall answered the navigation
     *   nav timeout              nothing landed before the clock ran out
     *
     * app.js's search screen and the diagnostics screen both print this, so
     * the report and the app cannot tell different stories about the same
     * route. */
    function stageLine(path, status, size, stages) {
        var p = String(path || 'plain');
        var s = parseInt(status, 10);
        if (isNaN(s)) { s = 0; }
        var bytes = (typeof size === 'number') ? size : 0;
        var line;
        if (s >= 200 && s < 300) {
            line = p + ' ' + s + ' ' + bytes;
        } else if (s === 503) {
            /* the wall answered and never cleared: the stage, not a number */
            line = p + ' challenge';
        } else if (!s) {
            line = p + ' timeout';
        } else {
            line = p + ' blocked ' + s;
        }
        if (stages && stages.length) {
            line += ' · <challenge> ' + stages.join(' ');
        }
        return line;
    }

    /* A page the app has to have right - search, a series page with its
     * seasons - asked for in two steps, never the other way round:
     *
     *   1. PLAINLY, which is the normal path and the only one every other
     *      page in the app takes: the bridge's own fetch from inside the
     *      site, then the shell's client, then a plain XHR;
     *   2. only when that was REFUSED, once more as a DOCUMENT - the bridge
     *      navigating, or an iframe inside the site's own page - which is the
     *      shape the site's own form has. A document request is the fallback
     *      for a wall, never the route the app leans on.
     *
     * cb(err, html, status, path, info). path is the route that answered
     * ('bridge', 'native', 'xhr', 'nav', 'document'); info.plain names the
     * plain route's refusal when the document route then answered. */
    function getPage(url, cb, options) {
        var opts = options || {};
        var plainOpts = {
            retries: (typeof opts.retries === 'number') ? opts.retries : 1,
            timeout: opts.timeout,
            onRetry: opts.onRetry,
            viaBridge: opts.viaBridge
        };
        if (opts.retryDelays) { plainOpts.retryDelays = opts.retryDelays; }

        get(url, function (err, html, status, path, info) {
            if (!err) { return cb(null, html, status, path || 'plain', info || {}); }

            var docOpts = {
                mode: 'doc',
                retries: 0,
                timeout: (typeof opts.docTimeout === 'number') ? opts.docTimeout
                    : (typeof opts.timeout === 'number' ? opts.timeout : TIMEOUT),
                trace: opts.trace
            };

            get(url, function (err2, html2, status2, path2, info2) {
                if (!err2) {
                    var ok = info2 || {};
                    ok.plain = (err && err.path) || (info && info.path) || path || '';
                    ok.plainKind = err.kind;
                    return cb(null, html2, status2, path2 || 'document', ok);
                }
                var stages = (err.stages || []).concat(err2.stages || []);
                cb({
                    kind: err2.kind,
                    message: err2.message,
                    status: status2 || err.status,
                    path: path2 || (info2 && info2.path) || '',
                    stages: stages,
                    plain: err.kind
                }, '', status2 || err.status, path2 || '', info2 || {});
            }, docOpts);
        }, plainOpts);
    }

    /* Absolute URL for a path or a relative href found in the site's HTML. */
    function absolute(href) {
        if (!href) { return ''; }
        var h = String(href).replace(/&amp;/g, '&');
        if (h.indexOf('//') === 0) { return 'https:' + h; }
        if (h.indexOf('http://') === 0) { return 'https://' + h.substring(7); }
        if (h.indexOf('https://') === 0) { return h; }
        if (h.charAt(0) !== '/') { h = '/' + h; }
        return SITE + h;
    }

    var api = {
        site: SITE,
        get: get,
        getPage: getPage,
        stageLine: stageLine,
        /* app.js sets this to write the fetch line to the debug line. */
        setTrace: function (fn) { trace = (typeof fn === 'function') ? fn : null; },
        absolute: absolute,
        isChallenge: isChallenge,
        classify: classify,
        onNative: onNative,
        hasShell: function () { return !!bridge(); },
        /* true when this build can ask for a page as a document (see
         * attempt's mode:'doc'): the navigation route first, the iframe
         * second. */
        canDoc: function () {
            var O = origin();
            if (!O) { return false; }
            if (typeof O.requestNav === 'function' && (!O.canNav || O.canNav())) { return true; }
            return typeof O.requestDoc === 'function';
        },
        messages: MSG,
        retryDelays: RETRY_DELAYS
    };

    global.Net = api;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
}(typeof window !== 'undefined' ? window : this));
