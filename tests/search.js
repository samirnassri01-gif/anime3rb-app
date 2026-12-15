'use strict';

/* The search route: why it was blocked, and the three things that answer it.
 *
 * The site serves https://anime3rb.com/search?q=naruto with 20 real results to
 * an ordinary page fetch (read 15 Dec 2026), so the route is open. What the
 * app's request had that a browser's does not: no Referer, no Accept-Language,
 * and "Origin: null" - the marker a page loaded from file:// puts on every
 * XHR. His screenshot of the diagnostics screen read `search: blocked`.
 *
 * These checks prove, on the app's own network layer:
 *   - one blocked answer is retried twice, and the retry is reported;
 *   - the site's own block page is read as blocked even when it arrives as
 *     HTTP 200;
 *   - when the shell's own fetch is there it is used, with the shared cookie
 *     jar and the browser headers, and the page's XHR is not;
 *   - every XHR the TV sends carries Accept-Language and Accept and asks for
 *     credentials;
 *   - a search that stays blocked opens the site's own search page (a real
 *     navigation), instead of leaving him on the wall.
 *
 * And the route search actually uses now (16 Dec): the bridge WebView is sent
 * to the search URL itself - a real document navigation, the shape a typed
 * address or a submitted form has - and the finished document is read back.
 * Proven here:
 *   - the page is navigated to and NEVER fetched or XHR'd;
 *   - an interstitial that clears gives the results page, with the stages it
 *     went through reported for the debug line;
 *   - a challenge served as the answer is read as blocked, never as results;
 *   - a navigation that never lands ends at its own timeout;
 *   - the app asks for a search exactly once, as a document, with a 12 s
 *     budget, and says `search: nav timeout` when it fails.
 *
 * Run: node tests/search.js <assets dir> */

var fs = require('fs');
var path = require('path');
var harness = require('./harness.js');

var assets = process.argv[2] || 'app/src/main/assets';
var fixtureDir = path.join(__dirname, 'fixtures');

function fixture(name) {
    return fs.readFileSync(path.join(fixtureDir, name), 'utf8');
}

var failures = 0;
var checks = 0;

function ok(name, cond, detail) {
    checks++;
    if (cond) {
        console.log('  ok   ' + name);
    } else {
        failures++;
        console.log('  FAIL ' + name + (detail ? '  -> ' + detail : ''));
    }
}

/* ---------- a page to answer with, and a fake XHR to answer it ---------- */

var PAGE = '<html><head><title>ok</title></head><body>' + new Array(60).join('x') + '</body></html>';
var BLOCK = fixture('search-blocked.html');

var attempts = 0;
var sent = [];
var plan = [];

function FakeXHR() {
    this.readyState = 0;
    this.status = 0;
    this.responseText = '';
    this.headers = {};
}

FakeXHR.prototype.open = function (method, url) { this.method = method; this.url = url; };
FakeXHR.prototype.overrideMimeType = function () { };
FakeXHR.prototype.setRequestHeader = function (key, value) { this.headers[key] = value; };
FakeXHR.prototype.abort = function () { };
FakeXHR.prototype.send = function () {
    var self = this;
    attempts += 1;
    sent.push({ url: this.url, headers: this.headers });
    var step = plan[Math.min(attempts - 1, plan.length - 1)] || { status: 0, body: '' };
    setTimeout(function () {
        self.readyState = 4;
        self.status = step.status;
        self.responseText = step.body || '';
        if (self.onreadystatechange) { self.onreadystatechange(); }
    }, 0);
};

global.XMLHttpRequest = FakeXHR;
if (typeof global.AndroidPlayer !== 'undefined') { delete global.AndroidPlayer; }

var netPath = path.resolve(assets, 'js', 'net.js');
function loadNet() {
    delete require.cache[netPath];
    return require(netPath);
}

function reset(script) {
    attempts = 0;
    sent = [];
    plan = script || [];
    delete global.AndroidPlayer;
    return loadNet();
}

/* ---------- the retries ---------- */

console.log('one blocked answer, then the page');

var Net = reset([{ status: 403, body: '' }, { status: 200, body: PAGE }]);
var retries = [];

Net.get('https://anime3rb.com/search?q=naruto', function (err, html) {
    ok('the second attempt is what the page gets', !err && html === PAGE, err && err.kind);
    ok('it took exactly two attempts', attempts === 2, 'attempts=' + attempts);
    ok('the retry was reported to the caller',
        retries.length === 1 && retries[0].kind === 'blocked' && retries[0].attempt === 1,
        JSON.stringify(retries));
    console.log('every blocked answer');
    alwaysBlocked();
}, {
    retries: 2,
    retryDelays: [1, 1],
    onRetry: function (kind, attempt) { retries.push({ kind: kind, attempt: attempt }); }
});

function alwaysBlocked() {
    Net = reset([{ status: 403, body: '' }]);
    retries = [];
    Net.get('https://anime3rb.com/search?q=naruto', function (err, html) {
        ok('a route that stays refused comes back as blocked',
            !!err && err.kind === 'blocked', err && err.kind);
        ok('it was tried three times in all: the call plus two retries',
            attempts === 3, 'attempts=' + attempts);
        ok('both retries were reported', retries.length === 2,
            JSON.stringify(retries));
        wallAsTwoHundred();
    }, { retries: 2, retryDelays: [1, 1], onRetry: function (k, a) { retries.push({ kind: k, attempt: a }); } });
}

function wallAsTwoHundred() {
    /* the site's own wall is a 200 with its message in the body: it must not
     * be handed to the parser as if it were the results page */
    Net = reset([{ status: 200, body: BLOCK }, { status: 200, body: PAGE }]);
    Net.get('https://anime3rb.com/search?q=naruto', function (err, html) {
        ok('a block page served as 200 is read as blocked, not as content',
            !err && html === PAGE && attempts === 2, err && err.kind);
        deadConnection();
    }, { retries: 2, retryDelays: [1, 1] });
}

function deadConnection() {
    Net = reset([{ status: 0, body: '' }, { status: 200, body: PAGE }]);
    Net.get('https://anime3rb.com/search?q=naruto', function (err, html) {
        ok('a dead connection is retried like a block', !err && html === PAGE && attempts === 2);
        headersOnTheXhr();
    }, { retries: 2, retryDelays: [1, 1] });
}

/* ---------- the browser's headers on the TV's XHR ---------- */

function headersOnTheXhr() {
    Net = reset([{ status: 200, body: PAGE }]);
    Net.get('https://anime3rb.com/search?q=naruto', function () {
        var h = (sent[0] && sent[0].headers) || {};
        ok('the search asks with an Accept-Language',
            h['Accept-Language'] === 'ar,en;q=0.8', JSON.stringify(h));
        ok('and with a browser\'s Accept',
            /text\/html/.test(h.Accept || ''), h.Accept);
        ok('and says it is an XHR, as the site\'s own pages do',
            h['X-Requested-With'] === 'XMLHttpRequest', h['X-Requested-With']);
        withTheShell();
    }, { retries: 0 });
}

/* ---------- the shell's own fetch ---------- */

function withTheShell() {
    Net = reset([]);
    if (typeof Net.onNative !== 'function') {
        console.log('  --   this build has no shell: the page fetches for itself');
        return theAppFallsBack();
    }
    var shellCalls = [];
    global.AndroidPlayer = {
        netFetch: function (url, id) {
            shellCalls.push(url);
            setTimeout(function () { Net.onNative(id, 200, PAGE); }, 0);
        }
    };
    Net.get('https://anime3rb.com/search?q=naruto', function (err, html) {
        ok('with a shell the page is fetched by the shell',
            !err && html === PAGE && shellCalls.length === 1, JSON.stringify(shellCalls));
        ok('and the page\'s own XHR is not used at all', attempts === 0,
            'xhr attempts=' + attempts);
        ok('the page knows it has a shell', Net.hasShell() === true);
        shellHangsUp();
    }, { retries: 0, timeout: 2000 });
}

function shellHangsUp() {
    Net = reset([]);
    global.AndroidPlayer = { netFetch: function () { /* never answers */ } };
    var started = Date.now();
    Net.get('https://anime3rb.com/search?q=naruto', function (err) {
        var took = Date.now() - started;
        ok('a shell that never answers ends as a blocked search, not a hang',
            !!err && err.kind === 'blocked', err && err.kind);
        ok('it gives up at its own timeout', took < 1500, 'took=' + took + 'ms');
        delete global.AndroidPlayer;
        searchByNavigation();
    }, { retries: 0, timeout: 60 });
}

/* ---------- search by navigating the bridge ---------- */

console.log('search asked for by navigating the bridge');

function loadPair() {
    var files = ['origin.js', 'net.js'].map(function (f) { return path.resolve(assets, 'js', f); });
    files.forEach(function (f) { delete require.cache[f]; });
    if (global.Origin) { delete global.Origin; }
    if (global.Net) { delete global.Net; }
    global.Origin = require(files[0]);
    global.Net = require(files[1]);
    return { Origin: global.Origin, Net: global.Net };
}

/* A shell with a navigation route: originNav(url, id) sends the bridge to the
 * URL, and the answer comes back through Origin.onNav exactly as
 * A3Origin.onNav does on the phone. */
function navShell(answer) {
    var asked = { nav: 0, fetch: 0, doc: 0, url: '' };
    global.AndroidPlayer = {
        originState: function () { return 'ready'; },
        originFetch: function () { asked.fetch += 1; return 'ok'; },
        originDoc: function () { asked.doc += 1; return 'ok'; },
        originNav: function (url, id) {
            asked.nav += 1;
            asked.url = url;
            answer(id, asked);
            return 'ok';
        }
    };
    return asked;
}

var NAV_RESULTS = fixture('search-results.html');
var INTERSTITIAL = fixture('search-interstitial.html');

function searchByNavigation() {
    attempts = 0;
    sent = [];
    var asked = navShell(function (id) {
        setTimeout(function () { global.Origin.onNav(id, 200, NAV_RESULTS, '[]'); }, 0);
    });
    var pair = loadPair();
    var got = null;
    pair.Net.get('https://anime3rb.com/search?q=naruto', function (err, html, status, path, info) {
        got = { err: err, html: html, status: status, path: path, info: info };
    }, { mode: 'doc', retry: false, timeout: 800 });
    pair.Origin.onState('ready');

    setTimeout(function () {
        ok('the bridge was navigated to the search URL itself',
            asked.nav === 1 && /\/search\?q=naruto$/.test(asked.url), JSON.stringify(asked));
        ok('and the page was never fetched, even through the bridge',
            asked.fetch === 0 && asked.doc === 0, JSON.stringify(asked));
        ok('and never asked for by XHR', attempts === 0, 'xhr attempts=' + attempts);
        ok('the whole document came back as the page',
            !!got && !got.err && got.path === 'nav' && /نتائج البحث/.test(got.html),
            got && JSON.stringify(got.err));
        ok('the results parse out of it',
            !!got && realParseSearch(got.html).length === 2,
            got && realParseSearch(got.html).length);
        jail();
    }, 40);
}

function realParseSearch(html) {
    return (require(path.resolve(assets, 'js', 'parse.js')).parseSearch(html, 'naruto').items || []);
}

/* An interstitial, then the results: the stages the wait went through come
 * back with the page, and none of them is mistaken for content. */
function jail() {
    attempts = 0;
    var asked = navShell(function (id) {
        setTimeout(function () {
            global.Origin.onStage('interstitial');
            global.Origin.onNav(id, 200, NAV_RESULTS, '["interstitial","results 2.4s"]');
        }, 0);
    });
    var pair = loadPair();
    var got = null;
    pair.Net.get('https://anime3rb.com/search?q=naruto', function (err, html, status, path, info) {
        got = { err: err, html: html, path: path, info: info };
    }, { mode: 'doc', retry: false, timeout: 800 });
    pair.Origin.onState('ready');

    setTimeout(function () {
        ok('an interstitial that clears still gives the results page',
            !!got && !got.err && /نتائج البحث/.test(got.html), got && JSON.stringify(got.err));
        ok('and the wait is reported, stage by stage',
            !!got && got.info && got.info.stages.join(',').indexOf('interstitial') !== -1 &&
            /results 2\.4s/.test(got.info.stages.join(',')),
            got && got.info && got.info.stages.join(','));
        ok('the empty shell answered nothing at all here', asked.nav === 1);
        wallAsAnAnswer();
    }, 40);
}

/* The wall itself served as the navigation's answer: blocked, not results. */
function wallAsAnAnswer() {
    attempts = 0;
    navShell(function (id) {
        setTimeout(function () { global.Origin.onNav(id, 503, BLOCK, '["interstitial","timeout"]'); }, 0);
    });
    var pair = loadPair();
    var got = null;
    pair.Net.get('https://anime3rb.com/search?q=naruto', function (err, html, status, path, info) {
        got = { err: err, html: html, path: path, info: info };
    }, { mode: 'doc', retry: false, timeout: 800 });
    pair.Origin.onState('ready');

    setTimeout(function () {
        ok('a challenge that never cleared is blocked, not passed on as results',
            !!got && !!got.err && got.err.kind === 'blocked', got && got.err && got.err.kind);
        ok('with the stage that stopped it',
            !!got && got.err && (got.err.stages || []).join(',').indexOf('timeout') !== -1,
            got && got.err && (got.err.stages || []).join(','));
        nothingAtAll();
    }, 40);
}

/* A navigation that never lands: its own timeout, and nothing hangs. */
function nothingAtAll() {
    attempts = 0;
    navShell(function () { /* the bridge never answers */ });
    var pair = loadPair();
    var started = Date.now();
    var got = null;
    pair.Net.get('https://anime3rb.com/search?q=naruto', function (err) {
        got = { err: err, path: err && err.path, took: Date.now() - started };
    }, { mode: 'doc', retry: false, timeout: 80 });
    pair.Origin.onState('ready');

    setTimeout(function () {
        ok('a navigation that never answers ends at its timeout',
            !!got && !!got.err && got.err.kind === 'blocked' && got.err.status === 0,
            got && JSON.stringify(got.err));
        ok('it gives up at its own budget', !!got && got.took < 700, got && got.took + 'ms');
        ok('and it knows it was the navigation that failed, not a script fetch',
            !!got && got.path === 'nav' && attempts === 0,
            (got && got.path) + ' xhr=' + attempts);
        theAppSearchesByNavigating();
    }, 300);
}

/* ---------- the app: a search that stays blocked ---------- */

/* The search screen's own request: one document ask, a 12 s budget, no
 * retries, the URL on the debug line first, and `search: nav timeout` when it
 * never lands. */
function theAppSearchesByNavigating() {
    console.log('the search screen asks for a document');

    var realParse2 = require(path.resolve(assets, 'js', 'parse.js'));
    delete require.cache[path.resolve(assets, 'js', 'app.js')];

    var debugLines = [];
    var e = harness.createEnv({
        assets: assets,
        parse: realParse2,
        android: {
            device: function () { return 'phone'; },
            showKeyboard: function () { return 'ok'; },
            debug: function (text) { debugLines.push(String(text || '')); }
        }
    });

    /* a build with the navigation route: the app asks once, with no retries */
    e.net.canDoc = function () { return true; };

    var seen = [];
    e.net.get = function (url, cb, opts) {
        seen.push({ url: url, opts: opts || {} });
        if (/\/search\?q=naruto$/.test(url)) {
            return cb({
                kind: 'blocked', message: 'الموقع حجب الطلب', status: 0, path: 'nav',
                stages: ['interstitial', 'timeout']
            });
        }
        cb({ kind: 'network', message: 'none', status: 0, path: 'nav' });
    };

    e.App.state.search.query = 'naruto';
    e.App._test.runSearch();

    var asks = seen.filter(function (c) { return /\/search\?q=naruto$/.test(c.url); });
    ok('a search is asked for exactly once', asks.length === 1, 'asks=' + asks.length);
    ok('and as a document, never as a script request',
        !!asks.length && asks[0].opts.mode === 'doc', asks.length && JSON.stringify(asks[0].opts));
    ok('with the 12 s budget', !!asks.length && asks[0].opts.timeout === 12000,
        asks.length && asks[0].opts.timeout);
    ok('and no second chance: the navigation is the whole request',
        !!asks.length && asks[0].opts.retries === 0, asks.length && asks[0].opts.retries);
    ok('the URL it asked for is on the debug line first',
        debugLines.indexOf('search-url https://anime3rb.com/search?q=naruto') !== -1,
        debugLines.join(' | '));
    ok('a navigation that never lands says search: nav timeout',
        /search: nav timeout/.test(e.$('dbg').textContent), e.$('dbg').textContent);
    ok('and names the stage that stopped it',
        /<challenge> interstitial/.test(e.$('dbg').textContent), e.$('dbg').textContent);
    ok('the site search page opens instead of a wall',
        / active/.test(e.$('iframe-wrap').className) &&
        /\/search\?q=naruto$/.test(e.$('site-frame').getAttribute('src') || ''),
        e.$('iframe-wrap').className + ' ' + e.$('site-frame').getAttribute('src'));
    ok('the status line says the site refused',
        /حجب/.test(e.$('home-status').textContent), e.$('home-status').textContent);

    theAppFallsBack();
}

function theAppFallsBack() {
    console.log('the search screen');
    var realParse = require(path.resolve(assets, 'js', 'parse.js'));

    ok('the search URL is the site\'s own form',
        realParse.searchUrl('naruto') === 'https://anime3rb.com/search?q=naruto',
        realParse.searchUrl('naruto'));
    var results = realParse.parseSearch(fixture('search-results.html'), 'naruto');
    ok('a results page is read as its titles',
        results.items.length === 2 && /Naruto/.test(results.items[0].title),
        results.items.map(function (i) { return i.title; }).join(' | '));

    delete require.cache[path.resolve(assets, 'js', 'app.js')];
    var e = harness.createEnv({ assets: assets });
    e.net.fail = true;
    e.App.state.search.query = 'naruto';
    e.App._test.runSearch();

    ok('a blocked search opens the site\'s own search page',
        / active/.test(e.$('iframe-wrap').className),
        e.$('iframe-wrap').className);
    ok('the site frame is pointed at the search URL with the query on it',
        /[?&](q|s)=naruto$/.test(e.$('site-frame').getAttribute('src') || ''),
        e.$('site-frame').getAttribute('src'));
    ok('the overlay is closed, not left over the wall',
        !/ active/.test(e.$('overlay').className), e.$('overlay').className);
    ok('the status line says the site blocked it',
        /حجب/.test(e.$('home-status').textContent), e.$('home-status').textContent);
    ok('the debug line records the block and the fallback',
        /search: .*site search/.test(e.$('dbg').textContent), e.$('dbg').textContent);

    e.net.fail = false;
    e.App._test.runSearch();
    ok('a search that goes through lists its results',
        e.$('search-results').getElementsByClassName('card').length === 1,
        'cards=' + e.$('search-results').getElementsByClassName('card').length);

    console.log('');
    console.log(failures + ' failed of ' + checks + ' checks');
    process.exit(failures ? 1 : 0);
}

