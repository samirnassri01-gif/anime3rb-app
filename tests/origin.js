'use strict';

/* The bridge: the app's pages fetched from inside the site's own page.
 *
 *   node tests/origin.js [assets dir]
 *
 * origin.js and net.js are the ones in the APK. The WebView pair is stubbed at
 * the two calls the shell really makes - originFetch(url, id) and
 * originReload() - and the answers come back through Origin.onFetch, exactly
 * as A3Origin.onFetch does on the phone. Nothing here needs a browser, which
 * is the point: the queue, the callback plumbing, the reload-and-retry, the
 * limits and the timeouts are the page's own logic, and they are what keeps a
 * challenge from hanging the screen.
 *
 * What is proven:
 *   - only the site's own host goes through the bridge (a cross-origin fetch
 *     would be answered by CORS);
 *   - requests wait while the bridge loads, are dispatched one at a time, and
 *     are never reported as blocked during that wait;
 *   - each answer reaches its own request, and a late answer is dropped;
 *   - a blocked fetch reloads the bridge once, says `challenge solving`, and
 *     retries that page once; three reloads in all; no more;
 *   - a bridge that cannot start, rejects, or times out hands the URL back,
 *     and Net falls back to the native path - the old shell fetch - with
 *     `fallback native <status>` on the debug line. */

var fs = require('fs');
var path = require('path');

var assets = process.argv[2] || path.join(__dirname, '..', 'app', 'src', 'main', 'assets');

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

var PAGE = '<html><head><title>ok</title></head><body>' + new Array(80).join('y') + '</body></html>';
var WALL = fs.readFileSync(path.join(__dirname, 'fixtures', 'search-blocked.html'), 'utf8');

/* ---------- the two files, fresh for each case ---------- */

var originPath = path.resolve(assets, 'js', 'origin.js');
var netPath = path.resolve(assets, 'js', 'net.js');

function load() {
    delete require.cache[originPath];
    delete require.cache[netPath];
    if (global.Origin) { delete global.Origin; }
    if (global.Net) { delete global.Net; }
    var Origin = require(originPath);
    global.Origin = Origin;
    var Net = require(netPath);
    global.Net = Net;
    return { Origin: Origin, Net: Net };
}

function unload() {
    delete global.AndroidPlayer;
    delete global.Origin;
    delete global.Net;
}

/* A shell with a bridge: originFetch answers from a list of statuses, one per
 * call, the last one repeating. null means the shell never answers. */
function shellWith(statuses, opts) {
    var o = opts || {};
    var shell = {
        calls: [],
        reloads: 0,
        reloadAnswer: o.reload === undefined ? 'ok' : o.reload,
        state: o.state || 'ready',
        originState: function () { return shell.state; },
        originFetch: function (url, id) {
            var index = shell.calls.length;
            shell.calls.push({ url: url, id: id });
            var status = statuses[Math.min(index, statuses.length - 1)];
            if (o.reject) { return 'reject'; }
            if (status === null || status === undefined) { return 'ok'; }
            setTimeout(function () {
                global.Origin.onFetch(id, status, status === 200 ? PAGE : WALL);
            }, o.delay || 1);
            return 'ok';
        },
        originReload: function () {
            shell.reloads += 1;
            if (shell.reloadAnswer === 'reject') { return 'reject'; }
            shell.state = 'loading';
            setTimeout(function () {
                shell.state = 'ready';
                global.Origin.onState('ready');
            }, o.reloadDelay || 4);
            return 'ok';
        }
    };
    global.AndroidPlayer = shell;
    return shell;
}

function traced() {
    var lines = [];
    return { lines: lines, fn: function (line) { lines.push(String(line)); } };
}

/* ---------- 1. which URL the bridge takes ---------- */

console.log('the bridge takes the site\'s own host, nothing else');

(function () {
    load();
    var O = global.Origin;
    ok('the site\'s own pages go through the bridge',
        O.takeable('https://anime3rb.com/search?q=naruto') &&
        O.takeable('https://www.anime3rb.com/titles/one-piece') &&
        O.takeable('http://anime3rb.com/'),
        'takeable returned false for the site');
    ok('the video host and a bare path do not',
        !O.takeable('https://video.vid3rb.com/player/abc') &&
        !O.takeable('/titles/one-piece') &&
        !O.takeable('https://images.anime3rb.com/i/x.jpg'),
        'a non-site URL was taken');
    ok('with no shell of its own, the bridge is off',
        O.available() === false && O.state() === 'off',
        'state=' + O.state());
    var answered = null;
    O.request('https://anime3rb.com/', {}, function (res) { answered = res; });
    ok('and a request is handed straight back to the caller',
        answered && answered.ok === false && answered.reason === 'off',
        JSON.stringify(answered));
    unload();
}());

/* ---------- 2. the queue ---------- */

console.log('the queue: waiting, one at a time, each answer to its own request');

(function () {
    load();
    var O = global.Origin;
    var shell = shellWith([200], { state: 'loading' });
    var trace = traced();
    var got = [];

    O.request('https://anime3rb.com/', { trace: trace.fn, timeout: 2000 }, function (res) { got.push(['home', res]); });
    O.request('https://anime3rb.com/search?q=naruto', { timeout: 2000 }, function (res) { got.push(['search', res]); });

    ok('nothing is dispatched while the bridge is still loading',
        shell.calls.length === 0, 'calls=' + JSON.stringify(shell.calls));
    ok('the debug line says the bridge is loading, once',
        trace.lines.length === 1 && trace.lines[0] === 'bridge loading',
        JSON.stringify(trace.lines));

    O.onState('ready');

    ok('the first request goes out when the bridge is ready, and only it',
        shell.calls.length === 1 && shell.calls[0].url === 'https://anime3rb.com/',
        JSON.stringify(shell.calls));

    setTimeout(function () {
        ok('both requests are answered, in order, each with its own page',
            got.length === 2 && got[0][0] === 'home' && got[1][0] === 'search' &&
            got[0][1].ok && got[1][1].ok && got[0][1].text === PAGE,
            JSON.stringify(got.map(function (g) { return g[0]; })));
        ok('they were dispatched one after the other, never together',
            shell.calls.length === 2 && shell.calls[0].id !== shell.calls[1].id,
            JSON.stringify(shell.calls));
        ok('the bridge client itself only reports the wait; the fetch line is Net\'s',
            trace.lines.length === 1 && trace.lines[0] === 'bridge loading',
            JSON.stringify(trace.lines));
        unload();
        blockedThenPage();
    }, 40);
}());

/* ---------- 3. a block: one reload, one retry ---------- */

function blockedThenPage() {
    console.log('a blocked fetch: one reload of the bridge, one retry');
    load();
    var O = global.Origin;
    var shell = shellWith([403, 200]);
    var trace = traced();
    var got = null;

    O.request('https://anime3rb.com/', { trace: trace.fn, timeout: 2000 }, function (res) { got = res; });

    setTimeout(function () {
        ok('the refusal is not passed to the caller yet',
            got === null, JSON.stringify(got));
        ok('the bridge was reloaded once', shell.reloads === 1, 'reloads=' + shell.reloads);
        ok('and the debug line says the challenge is being solved',
            trace.lines.indexOf('challenge solving') !== -1, JSON.stringify(trace.lines));
    }, 2);

    setTimeout(function () {
        ok('the same page is asked again after the reload',
            shell.calls.length === 2 && shell.calls[1].url === shell.calls[0].url,
            JSON.stringify(shell.calls));
        ok('and the page that comes back is the one delivered',
            got && got.ok === true && got.status === 200 && got.text === PAGE,
            JSON.stringify(got && { ok: got.ok, status: got.status }));
        unload();
        refusedTwice();
    }, 60);
}

function refusedTwice() {
    console.log('a page still refused after the reload');
    load();
    var O = global.Origin;
    var shell = shellWith([403, 403]);
    var trace = traced();
    var got = null;

    O.request('https://anime3rb.com/', { trace: trace.fn, timeout: 2000 }, function (res) { got = res; });

    setTimeout(function () {
        ok('it is delivered as a refusal, not as a hang',
            got && got.ok === true && got.status === 403, JSON.stringify(got && { status: got.status }));
        ok('only one reload was spent on it', shell.reloads === 1, 'reloads=' + shell.reloads);
        ok('and it was only asked twice', shell.calls.length === 2, 'calls=' + shell.calls.length);
        unload();
        reloadCap();
    }, 80);
}

function reloadCap() {
    console.log('the reload limit');
    load();
    var O = global.Origin;
    var shell = shellWith([403]);
    var done = 0;

    function one(n) {
        O.request('https://anime3rb.com/?p=' + n, { timeout: 2000 }, function () {
            done += 1;
        });
    }
    for (var i = 0; i < 5; i++) { one(i); }

    setTimeout(function () {
        ok('five refused pages never reload the bridge more than three times',
            shell.reloads === O.maxReloads && shell.reloads === 3,
            'reloads=' + shell.reloads);
        ok('and every one of them still came back to its caller',
            done === 5, 'answered=' + done);
        unload();
        waitsTooLong();
    }, 400);
}

/* ---------- 4. the ways the bridge can fail ---------- */

function waitsTooLong() {
    console.log('a bridge that never becomes ready');
    load();
    var O = global.Origin;
    var shell = shellWith([200], { state: 'loading' });
    O.setWaitMs(40);
    var got = null;

    O.request('https://anime3rb.com/', { timeout: 2000 }, function (res) { got = res; });

    setTimeout(function () {
        ok('the request is handed back instead of waiting for ever',
            got && got.ok === false && got.reason === 'wait', JSON.stringify(got));
        ok('and nothing was dispatched through a bridge that is not up',
            shell.calls.length === 0, 'calls=' + shell.calls.length);
        unload();
        shellRefuses();
    }, 90);
}

function shellRefuses() {
    console.log('a shell that will not take the URL, and one that never answers');
    load();
    var O = global.Origin;
    var shell = shellWith([200], { reject: true });
    var got = null;

    O.request('https://anime3rb.com/', { timeout: 2000 }, function (res) { got = res; });
    ok('a rejected dispatch comes back as not served',
        got && got.ok === false && got.reason === 'reject', JSON.stringify(got));

    var silent = shellWith([null]);
    var timedOut = null;
    O.request('https://anime3rb.com/', { timeout: 60 }, function (res) { timedOut = res; });

    setTimeout(function () {
        ok('a bridge that never answers gives up at its own timeout',
            timedOut && timedOut.ok === false && timedOut.reason === 'timeout',
            JSON.stringify(timedOut));
        ok('and the shell was asked for it exactly once',
            silent.calls.length === 1, 'calls=' + silent.calls.length);
        ok('a late answer for it changes nothing',
            (function () {
                var before = timedOut;
                global.Origin.onFetch(silent.calls[0].id, 200, PAGE);
                return timedOut === before && timedOut.ok === false;
            }()), 'a late answer was taken');
        unload();
        netOnTheBridge();
    }, 140);
}

/* ---------- 5. Net on the bridge ---------- */

function netOnTheBridge() {
    console.log('the app\'s network layer, on the bridge');
    load();
    var Origin = global.Origin;
    var Net = global.Net;
    var shell = shellWith([200]);
    var trace = traced();
    var nativeCalls = 0;
    shell.netFetch = function (url, id) {
        nativeCalls += 1;
        setTimeout(function () { Net.onNative(id, 200, PAGE); }, 0);
    };

    Net.setTrace(trace.fn);
    Net.get('https://anime3rb.com/', function (err, html, status, via) {
        ok('a page the bridge carries reaches the app', !err && html === PAGE,
            err && err.kind);
        ok('the path is reported as the bridge', via === 'bridge', 'path=' + via);
        ok('the old native fetch was not used at all', nativeCalls === 0,
            'native calls=' + nativeCalls);
        ok('and the debug line names the bridge, the status and the size',
            trace.lines.indexOf('fetch via bridge 200 ' + PAGE.length) !== -1,
            JSON.stringify(trace.lines));
        unload();
        videoHostIsNotTheBridge();
    }, { retries: 0, timeout: 2000 });
}

function videoHostIsNotTheBridge() {
    console.log('a URL outside the site keeps the old path');
    load();
    var Origin = global.Origin;
    var Net = global.Net;
    var shell = shellWith([200]);
    var nativeCalls = 0;
    shell.netFetch = function (url, id) {
        nativeCalls += 1;
        setTimeout(function () { Net.onNative(id, 200, PAGE); }, 0);
    };

    Net.get('https://video.vid3rb.com/player/abc', function (err, html, status, via) {
        ok('the player page on the video host never touches the bridge',
            shell.calls.length === 0, 'bridge calls=' + shell.calls.length);
        ok('it is fetched natively, and the path says so',
            !err && html === PAGE && via === 'native', 'path=' + via);
        unload();
        fencedFallback();
    }, { retries: 0, timeout: 2000 });
}

function fencedFallback() {
    console.log('a bridge that gave up: the native path answers');
    load();
    var Origin = global.Origin;
    var Net = global.Net;
    var shell = shellWith([200], { state: 'failed' });
    var trace = traced();
    var nativeCalls = 0;
    shell.netFetch = function (url, id) {
        nativeCalls += 1;
        setTimeout(function () { Net.onNative(id, 200, PAGE); }, 0);
    };

    Net.setTrace(trace.fn);
    Net.get('https://anime3rb.com/', function (err, html, status, via) {
        ok('the page still arrives', !err && html === PAGE, err && err.kind);
        ok('through the native fetch', nativeCalls === 1 && via === 'native',
            'native=' + nativeCalls + ' path=' + via);
        ok('and the debug line says the app fell back to it',
            trace.lines.indexOf('fallback native 200') !== -1, JSON.stringify(trace.lines));
        ok('the bridge was never asked for it', shell.calls.length === 0,
            'bridge calls=' + shell.calls.length);
        unload();
        bridgeBlockedInNet();
    }, { retries: 0, timeout: 2000 });
}

function bridgeBlockedInNet() {
    console.log('a refusal the bridge keeps giving');
    load();
    var Origin = global.Origin;
    var Net = global.Net;
    var shell = shellWith([403]);
    var retries = [];

    Net.get('https://anime3rb.com/search?q=naruto', function (err) {
        ok('the search that is refused everywhere ends as blocked',
            !!err && err.kind === 'blocked', err && err.kind);
        ok('and it was retried twice, as the app always does',
            retries.length === 2 && retries[1].attempt === 2,
            'retries=' + JSON.stringify(retries));
        ok('each attempt that was refused spent one reload and one retry',
            shell.calls.length === 6 && shell.reloads === 3,
            'calls=' + shell.calls.length + ' reloads=' + shell.reloads);
        unload();
        loadingIsNotABlock();
    }, {
        retries: 2,
        retryDelays: [1, 1],
        onRetry: function (kind, attempt) { retries.push({ kind: kind, attempt: attempt }); }
    });
}

function loadingIsNotABlock() {
    console.log('a bridge still loading is never shown as a block');
    load();
    var Origin = global.Origin;
    var Net = global.Net;
    var shell = shellWith([200], { state: 'loading' });
    var trace = traced();
    Origin.setWaitMs(30);
    var nativeCalls = 0;
    shell.netFetch = function (url, id) {
        nativeCalls += 1;
        setTimeout(function () { Net.onNative(id, 200, PAGE); }, 0);
    };

    Net.setTrace(trace.fn);
    Net.get('https://anime3rb.com/', function (err, html) {
        ok('while the bridge loads, a fetch that can is still served by the native path',
            !err && html === PAGE && nativeCalls === 1, err && err.kind);
        ok('nothing on the debug line claims a block',
            trace.lines.every(function (l) { return l.indexOf('blocked') === -1; }),
            JSON.stringify(trace.lines));
        unload();
        console.log('');
        console.log(failures + ' failed of ' + checks + ' checks');
        process.exit(failures ? 1 : 0);
    }, { retries: 0, timeout: 2000 });
}
