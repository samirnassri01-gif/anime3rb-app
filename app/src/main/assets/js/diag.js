/* diag.js - one button, one screenshot, every answer.
 *
 * A run does what the app does, in order, and writes one line per step into
 * a single scrollable pane. A photo of that pane says where the app stops:
 *
 *   diag diag 1 · 2026-12-15T15:20:33Z
 *   home: 200 145233 3 rows / 53 cards
 *   search: 200 12 results
 *   episode: 200 88121 · one-piece/12
 *   player: 200 12044
 *   tiers: 8
 *   1 exo https://video.vid3rb.com/video/a14c...?speed=... -> HEAD 200 video/mp4
 *   2 avplay https://video.vid3rb.com/video/a14c... -> HEAD 200 video/mp4
 *   ...
 *   probe: exo test on tier 1 (8 s)
 *   exo: READY 1920x1080
 *   ua: Mozilla/5.0 (Windows NT 10.0; Win64; x64) ...
 *   referer: https://anime3rb.com/
 *   app: 1.0.0 (1)
 *   build: anime-apk-11
 *   device: samsung SM-A515F · Android 13 (sdk 33)
 *   proxy: 192.168.11.242:8081 ready
 *   saved: /storage/emulated/0/Android/data/com.anime3rb.tv/files/anime3rb-diag.txt
 *   done: 7.3s
 *
 * Rules this file keeps:
 *   - nothing blocks: every fetch is an XHR, the shell's probe, ExoPlayer test
 *     and file write all answer through a callback;
 *   - every step is wrapped: a thrown error prints its message and the run
 *     moves on;
 *   - the whole run is on a 30 s budget: it prints a timeout line and stops
 *     rather than sitting there;
 *   - the page owns the report text, so the tests can run it headless in node
 *     against the same fixtures the player tests use.
 *
 * The UI (the button and the pane) lives in app.js; this file only builds the
 * report. */

(function (global) {
    'use strict';

    var VERSION = 'diag 1';
    var REFERER = 'https://anime3rb.com/';
    var SEARCH_TERM = 'naruto';

    var DEFAULTS = {
        budget: 30000,       /* the whole run */
        fetchTimeout: 6000,  /* one page */
        probeTimeout: 6000,  /* one HEAD */
        exoTimeout: 9500     /* the shell's 8 s ExoPlayer test + slack */
    };

    var last = '';        /* the last finished report, for the copy button */
    var waiting = {};     /* shell callbacks: id -> fn(value) */
    var seq = 0;
    var running = false;

    /* ---------- shell plumbing ---------- */

    function nextId() {
        seq += 1;
        return 'd' + seq;
    }

    function deliver(id, value) {
        var fn = waiting[id];
        if (!fn) { return; }
        delete waiting[id];
        try { fn(value); } catch (e) { /* never throw back into the shell */ }
    }

    function onProbe(id, json) { deliver(id, json); }
    function onExo(id, result) { deliver(id, result); }
    function onSaved(id, answer) { deliver(id, answer); }

    /* Call a method on the Android bridge and wait for its callback. The id
     * the shell is given comes back with the answer, so two runs (or two
     * probes) can never answer each other. */
    function callShell(method, args, timeoutMs, cb) {
        var bridge = global.AndroidPlayer;
        var finished = false;
        var timer = null;

        function done(value) {
            if (finished) { return; }
            finished = true;
            if (timer) { clearTimeout(timer); timer = null; }
            cb(value);
        }

        if (!bridge || typeof bridge[method] !== 'function') { return done(null); }

        var id = nextId();
        waiting[id] = done;
        timer = setTimeout(function () {
            delete waiting[id];
            done(null);
        }, timeoutMs || 6000);
        try {
            bridge[method].apply(bridge, args.concat([id]));
        } catch (e) {
            delete waiting[id];
            done(null);
        }
    }

    /* ---------- small helpers ---------- */

    function msg(e) {
        if (!e) { return 'error'; }
        return String(e.message || e);
    }

    function kindOf(err) {
        if (!err) { return ''; }
        return err.kind || 'error';
    }

    function oneLine(s) {
        return String(s === undefined || s === null ? '' : s).replace(/\s+/g, ' ').trim();
    }

    /* The pane says bytes, so count bytes: the Arabic pages are mostly
     * two-byte characters and String.length would understate them. */
    function utf8Length(s) {
        var str = String(s === undefined || s === null ? '' : s);
        var n = 0;
        for (var i = 0; i < str.length; i++) {
            var c = str.charCodeAt(i);
            if (c < 0x80) { n += 1; }
            else if (c < 0x800) { n += 2; }
            else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i++; }
            else { n += 3; }
        }
        return n;
    }

    function stamp(date) {
        try {
            return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
        } catch (e) {
            return '';
        }
    }

    function normalizeStatus(value) {
        var n = parseInt(value, 10);
        if (isNaN(n)) { return 0; }
        return n;
    }

    /* ---------- the shell's own facts ---------- */

    function shellInfo() {
        var bridge = global.AndroidPlayer;
        if (!bridge || typeof bridge.diagInfo !== 'function') { return {}; }
        try {
            var raw = String(bridge.diagInfo() || '');
            if (!raw) { return {}; }
            var parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch (e) {
            return {};
        }
    }

    function navigatorUa() {
        try {
            if (global.navigator && global.navigator.userAgent) { return global.navigator.userAgent; }
        } catch (e) { /* not a browser */ }
        return '';
    }

    /* ---------- probing one tier ---------- */

    function xhrProbe(url, cb) {
        var settled = false;

        function done(res) {
            if (settled) { return; }
            settled = true;
            cb(res);
        }

        try {
            var xhr = new XMLHttpRequest();
            xhr.open('HEAD', url, true);
            try { xhr.timeout = 5000; } catch (e0) { /* older engines */ }
            xhr.onreadystatechange = function () {
                if (xhr.readyState !== 4) { return; }
                var status = 0;
                var type = '';
                var bytes = -1;
                try { status = xhr.status; } catch (e) { status = 0; }
                try { type = xhr.getResponseHeader('Content-Type') || ''; } catch (e2) { type = ''; }
                try { bytes = parseInt(xhr.getResponseHeader('Content-Length'), 10); } catch (e3) { bytes = -1; }
                if (isNaN(bytes)) { bytes = -1; }
                done({ status: status, contentType: type, bytes: bytes, method: 'HEAD' });
            };
            xhr.ontimeout = function () {
                done({ status: 0, contentType: '', bytes: -1, method: 'HEAD', error: 'timeout' });
            };
            xhr.onerror = function () {
                done({ status: 0, contentType: '', bytes: -1, method: 'HEAD', error: 'network' });
            };
            xhr.send();
        } catch (e4) {
            done({ status: 0, contentType: '', bytes: -1, method: 'HEAD', error: msg(e4) });
        }
    }

    /* The shell's probe sends the same Referer and desktop UA as ExoPlayer's
     * media request, which is the only request in the app a page cannot
     * imitate. Without a shell, a plain HEAD from the page answers. */
    function shellProbe(url, timeoutMs, cb) {
        callShell('diagProbe', [url], timeoutMs, function (raw) {
            if (raw) {
                try {
                    var parsed = JSON.parse(raw);
                    if (parsed && typeof parsed === 'object') { return cb(parsed); }
                } catch (e) { /* fall through to the page's own probe */ }
            }
            xhrProbe(url, cb);
        });
    }

    /* ---------- report lines ---------- */

    function homeLine(status, bytes, rows, cards) {
        return 'home: ' + normalizeStatus(status) + ' ' + bytes + ' ' + rows +
            ' rows / ' + cards + ' cards';
    }

    function searchLine(status, results) {
        return 'search: ' + normalizeStatus(status) + ' ' + results + ' results';
    }

    function fetchLine(name, status, bytes, extra) {
        return name + ': ' + normalizeStatus(status) + ' ' + bytes +
            (extra ? ' · ' + extra : '');
    }

    function contentTypeOf(res) {
        var raw = res && res.contentType ? String(res.contentType) : '';
        raw = raw.split(';')[0].trim();
        return raw || '-';
    }

    function tierLine(index, entry, res) {
        var r = res || {};
        var method = r.method ? String(r.method) : 'HEAD';
        return index + ' ' + (entry && entry.tier ? entry.tier : '-') + ' ' +
            (entry && entry.url ? entry.url : '') + ' -> ' + method + ' ' +
            normalizeStatus(r.status) + ' ' + contentTypeOf(r);
    }

    function exoLine(result) {
        return 'exo: ' + (oneLine(result) || 'no answer');
    }

    function envLine(name, value) {
        return name + ': ' + (oneLine(value) || '-');
    }

    function savedLine(path) {
        return 'saved: ' + (path ? String(path) : 'no shell');
    }

    /* ---------- the run ---------- */

    function start(options, doneCb) {
        if (running) { return false; }
        running = true;

        var o = options || {};
        var budget = typeof o.budget === 'number' ? o.budget : DEFAULTS.budget;
        var fetchTimeout = typeof o.fetchTimeout === 'number' ? o.fetchTimeout : DEFAULTS.fetchTimeout;
        var probeTimeout = typeof o.probeTimeout === 'number' ? o.probeTimeout : DEFAULTS.probeTimeout;
        var exoTimeout = typeof o.exoTimeout === 'number' ? o.exoTimeout : DEFAULTS.exoTimeout;
        var now = typeof o.now === 'function' ? o.now : function () { return Date.now(); };

        var parse = o.parse || global.Parse;
        var get = o.get || (global.Net && global.Net.get) || null;
        var probe = o.probe || function (url, cb) { shellProbe(url, probeTimeout, cb); };
        var tiers = o.tiers || (global.App && global.App.tierEntries) || null;
        var exoTest = o.exoTest || function (url, cb) {
            callShell('diagExo', [url], exoTimeout, cb);
        };
        var info = o.info || function () {
            var shell = shellInfo();
            return {
                ua: shell.ua || navigatorUa(),
                referer: shell.referer || REFERER,
                app: shell.app || '',
                build: shell.build || '',
                device: shell.device || '',
                /* the phone that serves the pages this TV cannot fetch
                 * (Net.proxyHost is the TV's own setting; the shell's line
                 * wins on the phone, where the proxy is 8081 ready) */
                proxy: shell.proxy || (global.Net && global.Net.proxyHost
                    ? (global.Net.proxyHost() || 'off') : 'off')
            };
        };
        var save = o.save || function (report, cb) {
            callShell('diagSave', [report], probeTimeout, cb);
        };

        var lines = [];
        var t0 = now();
        var finished = false;
        var safety = null;
        var ctx = { home: null, sources: [], downloads: [], iframeUrl: '', entries: [] };

        function text() { return lines.join('\n'); }

        function emit(line) {
            lines.push(line);
            if (typeof o.onLine === 'function') {
                try { o.onLine(line, text()); } catch (e) { /* the pane is not the report */ }
            }
        }

        function seconds() { return ((now() - t0) / 1000).toFixed(1); }

        function finish(reason) {
            if (finished) { return; }
            finished = true;
            running = false;
            if (safety) { clearTimeout(safety); safety = null; }
            if (reason) { emit(reason); }
            emit('done: ' + seconds() + 's');
            last = text();
            if (typeof doneCb === 'function') {
                try { doneCb(last); } catch (e) { /* nothing left to tell */ }
            }
        }

        function timeout() {
            if (finished) { return; }
            emit('timeout: stopped after ' + seconds() + 's');
            finish();
        }

        function alive() {
            if (finished) { return false; }
            if (now() - t0 >= budget) { timeout(); return false; }
            return true;
        }

        /* One page, no retry, its own timeout, answering (err, text, status). */
        function page(url, cb) {
            var settled = false;
            var timer = setTimeout(function () {
                done({ kind: 'timeout' }, '', 0);
            }, fetchTimeout);

            function done(err, body, status) {
                if (settled) { return; }
                settled = true;
                clearTimeout(timer);
                cb(err || null, body || '', status);
            }

            if (!get) { return done({ kind: 'no-net' }, '', 0); }
            try {
                get(url, function (err, body, status) { done(err, body, status); },
                    { retry: false, timeout: fetchTimeout, quiet: true });
            } catch (e) {
                done({ kind: 'error', message: msg(e) }, '', 0);
            }
        }

        /* ---- step 1: the home page ---- */

        function stepHome(next) {
            if (!alive()) { return; }
            var base = (parse && parse.site) || 'https://anime3rb.com';
            var url = String(base).replace(/\/+$/, '') + '/';
            page(url, function (err, html, status) {
                if (!alive()) { return; }
                if (err) {
                    emit('home: ' + kindOf(err));
                    return next();
                }
                var sections = [];
                try {
                    sections = parse.parseHome(html) || [];
                } catch (e) {
                    emit(homeLine(status, utf8Length(html), 0, 0) + ' (parse error ' + msg(e) + ')');
                    return next();
                }
                var cards = 0;
                for (var i = 0; i < sections.length; i++) {
                    cards += (sections[i].items || []).length;
                }
                emit(homeLine(status, utf8Length(html), sections.length, cards));
                ctx.home = sections;
                next();
            });
        }

        /* ---- step 2: search ---- */

        function stepSearch(next) {
            if (!alive()) { return; }
            var url = parse && parse.searchUrl ? parse.searchUrl(SEARCH_TERM) : '';
            if (!url) {
                emit('search: no url');
                return next();
            }
            page(url, function (err, html, status) {
                if (!alive()) { return; }
                if (err) {
                    emit('search: ' + kindOf(err));
                    return next();
                }
                var found = 0;
                try {
                    var res = parse.parseSearch(html, SEARCH_TERM) || {};
                    found = (res.items || []).length;
                } catch (e) {
                    emit(searchLine(status, 0) + ' (parse error ' + msg(e) + ')');
                    return next();
                }
                emit(searchLine(status, found));
                next();
            });
        }

        /* ---- step 3: the first episode of the first series ---- */

        function firstSeries() {
            var sections = ctx.home || [];
            for (var s = 0; s < sections.length; s++) {
                var items = sections[s].items || [];
                for (var i = 0; i < items.length; i++) {
                    if (items[i] && items[i].kind === 'series' && items[i].slug) { return items[i]; }
                }
            }
            return null;
        }

        function firstEpisodeItem() {
            var sections = ctx.home || [];
            for (var s = 0; s < sections.length; s++) {
                var items = sections[s].items || [];
                for (var i = 0; i < items.length; i++) {
                    if (items[i] && items[i].kind === 'episode' && items[i].slug) { return items[i]; }
                }
            }
            return null;
        }

        function episodeOfSeries(series, cb) {
            var url = (parse.site || 'https://anime3rb.com').replace(/\/+$/, '') +
                '/titles/' + encodeURIComponent(series.slug);
            page(url, function (err, html) {
                if (!alive()) { return; }
                var eps = [];
                if (!err) {
                    try {
                        eps = parse.parseEpisodes(html, series.slug) || [];
                        if (!eps.length) { eps = parse.parseEpisodes(html, '') || []; }
                    } catch (e) { eps = []; }
                }
                if (eps.length && eps[0] && eps[0].url) { return cb(eps[0]); }
                /* the series page can sit behind a wall while its first
                 * episode answers: ask for it by name */
                cb({
                    kind: 'episode',
                    slug: series.slug,
                    num: 1,
                    url: (parse.site || 'https://anime3rb.com').replace(/\/+$/, '') +
                        '/episode/' + encodeURIComponent(series.slug) + '/1',
                    title: ''
                });
            });
        }

        function stepEpisode(next) {
            if (!alive()) { return; }
            var series = firstSeries();
            var direct = firstEpisodeItem();

            if (!series && !direct) {
                emit('episode: none');
                return next();
            }
            if (series) { return episodeOfSeries(series, readEpisode); }
            readEpisode(direct);

            function readEpisode(episode) {
                if (!alive()) { return; }
                var url = episode.url ||
                    (parse.absolute ? parse.absolute('/episode/' + episode.slug + '/' + episode.num) : '');
                if (!url) {
                    emit('episode: no url');
                    return next();
                }
                page(url, function (err, html, status) {
                    if (!alive()) { return; }
                    if (err) {
                        emit('episode: ' + kindOf(err));
                        return next();
                    }
                    var label = episode.slug + '/' + episode.num;
                    emit(fetchLine('episode', status, utf8Length(html), label));

                    var playerUrl = '';
                    try {
                        playerUrl = parse.parsePlayerUrl(html) || '';
                        ctx.sources = parse.parseSources(html) || [];
                        ctx.downloads = parse.parseDownloads(html) || [];
                    } catch (e) {
                        emit('parse: error ' + msg(e));
                        playerUrl = '';
                    }

                    if (!playerUrl) {
                        emit('player: none');
                        /* the episode page itself is the site's last tier */
                        ctx.iframeUrl = url;
                        return next();
                    }
                    page(playerUrl, function (err2, playerHtml, status2) {
                        if (!alive()) { return; }
                        if (err2) {
                            emit('player: ' + kindOf(err2));
                        } else {
                            emit(fetchLine('player', status2, utf8Length(playerHtml)));
                            try {
                                ctx.sources = ctx.sources.concat(parse.parseSources(playerHtml) || []);
                            } catch (e2) { /* the episode page's own sources stand */ }
                        }
                        ctx.iframeUrl = playerUrl;
                        next();
                    });
                });
            }
        }

        /* ---- step 4: every tier the player would try ---- */

        function stepTiers(next) {
            if (!alive()) { return; }
            if (!tiers) {
                emit('tiers: no builder');
                return next();
            }
            try {
                ctx.entries = tiers(ctx.sources, ctx.downloads, ctx.iframeUrl) || [];
            } catch (e) {
                emit('tiers: error ' + msg(e));
                ctx.entries = [];
                return next();
            }
            emit('tiers: ' + ctx.entries.length);
            if (!ctx.entries.length) { return next(); }

            /* probed side by side: the URLs are independent, and a run that
             * waits 6 s per tier would blow the budget on one dead host */
            var results = [];
            var left = ctx.entries.length;
            var flushed = false;

            function flush() {
                if (flushed || !alive()) { return; }
                flushed = true;
                for (var i = 0; i < ctx.entries.length; i++) {
                    emit(tierLine(i + 1, ctx.entries[i], results[i]));
                }
                next();
            }

            for (var i = 0; i < ctx.entries.length; i++) {
                (function (index) {
                    var entry = ctx.entries[index];
                    if (!entry || !entry.url) {
                        results[index] = { status: 0, contentType: '', method: 'HEAD', error: 'no url' };
                        left--;
                        if (!left) { flush(); }
                        return;
                    }
                    probe(entry.url, function (res) {
                        results[index] = res || null;
                        left--;
                        if (!left) { flush(); }
                    });
                }(i));
            }
        }

        /* ---- step 5: the top tier, in ExoPlayer, for 8 s ---- */

        function stepExo(next) {
            if (!alive()) { return; }
            var target = null;
            for (var i = 0; i < ctx.entries.length; i++) {
                var entry = ctx.entries[i];
                if (entry && entry.tier !== 'iframe' && entry.url) { target = entry; break; }
            }
            if (!target) {
                emit('exo: skipped (no playable tier)');
                return next();
            }
            emit('probe: exo test on tier ' + (ctx.entries.indexOf(target) + 1) + ' (8 s)');
            exoTest(target.url, function (result) {
                if (!alive()) { return; }
                emit(exoLine(result));
                next();
            });
        }

        /* ---- step 6: the build, the device, the request identity ---- */

        function stepEnv(next) {
            if (!alive()) { return; }
            var facts = {};
            try {
                facts = info() || {};
            } catch (e) {
                emit('info: error ' + msg(e));
                facts = {};
            }
            emit(envLine('ua', facts.ua || navigatorUa()));
            emit(envLine('referer', facts.referer || REFERER));
            emit(envLine('app', facts.app));
            emit(envLine('build', facts.build));
            emit(envLine('device', facts.device));
            emit(envLine('proxy', facts.proxy));
            next();
        }

        /* ---- step 7: the file, so it can be pulled with adb too ---- */

        function stepSave(next) {
            if (!alive()) { return; }
            var report = text();
            save(report, function (path) {
                if (!alive()) { return; }
                emit(savedLine(path));
                next();
            });
        }

        /* ---- go ---- */

        emit('diag ' + VERSION + ' · ' + stamp(new Date()));
        safety = setTimeout(function () { timeout(); }, Math.max(0, budget) + 50);

        try {
            stepHome(function () {
                stepSearch(function () {
                    stepEpisode(function () {
                        stepTiers(function () {
                            stepExo(function () {
                                stepEnv(function () {
                                    stepSave(function () {
                                        finish();
                                    });
                                });
                            });
                        });
                    });
                });
            });
        } catch (e) {
            emit('run: error ' + msg(e));
            finish();
        }

        return true;
    }

    function copy(text) {
        var body = text === undefined || text === null ? last : String(text);
        if (!body) { return false; }
        var bridge = global.AndroidPlayer;
        if (bridge && typeof bridge.diagCopy === 'function') {
            try { return String(bridge.diagCopy(body) || '') === 'ok'; } catch (e) { return false; }
        }
        return false;
    }

    function lastText() { return last; }

    var Diag = {
        start: start,
        copy: copy,
        lastText: lastText,
        referer: REFERER,
        searchTerm: SEARCH_TERM,
        version: VERSION,
        /* called by the Android shell */
        onProbe: onProbe,
        onExo: onExo,
        onSaved: onSaved,
        /* exported for the headless tests */
        _test: {
            utf8Length: utf8Length,
            homeLine: homeLine,
            searchLine: searchLine,
            tierLine: tierLine,
            exoLine: exoLine,
            fetchLine: fetchLine,
            contentTypeOf: contentTypeOf
        }
    };

    global.Diag = Diag;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = Diag;
    }
}(typeof window !== 'undefined' ? window : this));
