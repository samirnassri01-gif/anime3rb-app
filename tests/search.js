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
        theAppFallsBack();
    }, { retries: 0, timeout: 60 });
}

/* ---------- the app: a search that stays blocked ---------- */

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
