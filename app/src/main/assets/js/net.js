/* net.js - every network call in the app goes through here.
 *
 * Two rules hold everywhere:
 *   - a Cloudflare challenge, a 403 or a dead connection never reaches the UI
 *     as a blank screen: it comes back as an error the app can show;
 *   - a failed call is retried once, 1.5 s later, before it gives up. */

(function (global) {
    'use strict';

    var SITE = 'https://anime3rb.com';
    var RETRY_DELAY = 1500;
    var TIMEOUT = 15000;

    var MSG = {
        blocked: 'الموقع حجب الطلب — جرب مرة أخرى',
        network: 'ما قدرناش نوصلو للموقع — تحقق من الاتصال',
        http: 'الموقع رد بخطأ — جرب مرة أخرى',
        empty: 'الصفحة رجعت خاوية — جرب مرة أخرى'
    };

    /* A Cloudflare interstitial, a "checking your browser" page or the site's
     * own bot wall: all of them must read as "blocked", not as "no content". */
    function isChallenge(html) {
        if (!html) { return false; }
        var marks = [
            'Just a moment',
            'cf-challenge',
            'challenge-platform',
            'cf-browser-verification',
            'cf_chl_opt',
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

    function once(url, cb, timeoutMs) {
        var finished = false;
        var xhr = new XMLHttpRequest();

        function done(kind, text, status) {
            if (finished) { return; }
            finished = true;
            cb(kind, text || '', status || 0);
        }

        try {
            xhr.open('GET', url, true);
            try { xhr.overrideMimeType('text/html; charset=utf-8'); } catch (e) { /* older engines */ }
            try {
                xhr.timeout = (typeof timeoutMs === 'number' && timeoutMs > 0) ? timeoutMs : TIMEOUT;
            } catch (e2) { /* older engines */ }
            xhr.onreadystatechange = function () {
                if (xhr.readyState !== 4) { return; }
                var status = 0;
                var text = '';
                try { status = xhr.status; } catch (e) { status = 0; }
                try { text = xhr.responseText || ''; } catch (e2) { text = ''; }

                if (status >= 200 && status < 300) {
                    if (isChallenge(text)) { return done('blocked', '', status); }
                    if (!text || text.length < 40) { return done('empty', '', status); }
                    return done(null, text, status);
                }
                if (status === 0 || status === 403 || status === 429 || status === 503) {
                    return done('blocked', '', status);
                }
                return done('http', '', status);
            };
            xhr.ontimeout = function () { done('http', '', 0); };
            xhr.onerror = function () { done('blocked', '', 0); };
            xhr.send();
        } catch (e3) {
            done('http', '', 0);
        }
    }

    /* get(url, cb, options)
     *   cb(err, html, status) where err is null or { kind: 'blocked'|'network'|'http'|'empty', message }
     *   options.retry   - retry once (default true)
     *   options.timeout - ms for this call (default 15 s; the diagnostics
     *                     screen asks for less so it stays inside 30 s)
     *   options.quiet   - no retry (used by the player probe) */
    function get(url, cb, options) {
        var opts = options || {};
        var delay = typeof opts.retryDelay === 'number' ? opts.retryDelay : RETRY_DELAY;
        var timeout = typeof opts.timeout === 'number' ? opts.timeout : TIMEOUT;

        once(url, function (kind, text, status) {
            if (!kind) { return cb(null, text, status); }
            if (opts.retry === false) {
                return cb({ kind: kind, message: MSG[kind] || MSG.http });
            }
            setTimeout(function () {
                once(url, function (kind2, text2, status2) {
                    if (!kind2) { return cb(null, text2, status2); }
                    cb({ kind: kind2, message: MSG[kind2] || MSG.http });
                }, timeout);
            }, delay);
        }, timeout);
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
        absolute: absolute,
        isChallenge: isChallenge,
        messages: MSG,
        retryDelay: RETRY_DELAY
    };

    global.Net = api;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
}(typeof window !== 'undefined' ? window : this));
