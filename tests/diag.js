'use strict';

/* The diagnostics screen, run headless against the app's real files:
 *
 *   node tests/diag.js [assets dir]
 *
 * net.js, parse.js, player.js, app.js and diag.js are the ones in the APK;
 * the only stubs are the network (XHR answered from tests/fixtures), the
 * shell (AndroidPlayer: probe, ExoPlayer test, file write) and the clock.
 *
 * What is proven here is the report itself: one line per step, the home and
 * search counts, the episode and player fetches, one line per tier in the
 * ladder's own order, the ExoPlayer verdict, and the build and device lines.
 * The tier list comes from the same App.tierEntries the player uses, so a
 * report that names a different ladder than the one that plays fails here.
 *
 * Also proven: a blocked home page, a page that never answers, and a run
 * that outlives its 30 s budget all end with a report and a done line
 * instead of a hang or a crash. */

var fs = require('fs');
var path = require('path');
var dom = require('./dom.js');

var ASSETS = process.argv[2] || path.join(__dirname, '..', 'app', 'src', 'main', 'assets');
var FIX = path.join(__dirname, 'fixtures');

function fixture(name) {
    return fs.readFileSync(path.join(FIX, name), 'utf8');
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

function bytes(s) {
    var n = 0;
    var str = String(s || '');
    for (var i = 0; i < str.length; i++) {
        var c = str.charCodeAt(i);
        if (c < 0x80) { n += 1; }
        else if (c < 0x800) { n += 2; }
        else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i++; }
        else { n += 3; }
    }
    return n;
}

/* ---------- the world ---------- */

var HOME = fixture('home.html');
var EPISODE_PAGE = fixture('episode.html');
var NO_PLAYER_PAGE = fixture('episode-no-player.html');
var PLAYER_PAGE = fixture('player.html');

var routes = {};
var netMode = 'ok';   /* ok | fail | silent */

function createEnv() {
    var html = fs.readFileSync(path.join(ASSETS, 'index.html'), 'utf8');
    var document = dom.parse(html);

    global.document = document;
    global.window = global;
    global.__ANIME3RB_TV_TEST__ = true;
    global.__a3WatchdogMs = 60;

    function XMLHttpRequest() {
        this.readyState = 0;
        this.status = 0;
        this.responseText = '';
    }
    XMLHttpRequest.prototype.open = function (method, url) { this._url = url; };
    XMLHttpRequest.prototype.overrideMimeType = function () { };
    XMLHttpRequest.prototype.send = function () {
        var self = this;
        if (netMode === 'silent') { return; }
        setTimeout(function () {
            var body = null;
            var status = 0;
            if (netMode !== 'fail') {
                for (var key in routes) {
                    if (Object.prototype.hasOwnProperty.call(routes, key) &&
                        self._url.indexOf(key) !== -1) {
                        body = routes[key];
                        status = 200;
                        break;
                    }
                }
            }
            self.readyState = 4;
            self.status = body === null ? 0 : status;
            self.responseText = body === null ? '' : body;
            if (self.onreadystatechange) { self.onreadystatechange(); }
        }, 0);
    };
    global.XMLHttpRequest = XMLHttpRequest;

    global.AndroidPlayer = {
        play: function () { return 'ok'; },
        stop: function () { },
        toggle: function () { },
        seekBy: function () { },
        debug: function () { }
    };

    var files = ['net.js', 'parse.js', 'player.js', 'app.js', 'diag.js'].map(function (f) {
        return path.resolve(ASSETS, 'js', f);
    });
    Object.keys(require.cache).forEach(function (key) {
        if (files.indexOf(key) !== -1) { delete require.cache[key]; }
    });

    require(files[0]);
    require(files[1]);
    require(files[2]);
    var App = require(files[3]);
    global.App = App;
    var Diag = require(files[4]);
    global.Diag = Diag;

    App.boot();

    return { document: document, App: App, Diag: Diag, $: function (id) { return document.getElementById(id); } };
}

var env = createEnv();
var Parse = global.Parse;
var App = env.App;
var Diag = env.Diag;

/* ---------- what the report should say, from the fixtures ---------- */

var homeSections = Parse.parseHome(HOME);
var homeCards = 0;
for (var hs = 0; hs < homeSections.length; hs++) { homeCards += homeSections[hs].items.length; }

var firstSeries = null;
for (var s = 0; s < homeSections.length && !firstSeries; s++) {
    for (var i = 0; i < homeSections[s].items.length; i++) {
        if (homeSections[s].items[i].kind === 'series') { firstSeries = homeSections[s].items[i]; break; }
    }
}

var searchCount = (Parse.parseSearch(HOME, 'naruto').items || []).length;

var PLAYER_URL = Parse.parsePlayerUrl(EPISODE_PAGE);
var EXPECTED_SOURCES = Parse.parseSources(EPISODE_PAGE).concat(Parse.parseSources(PLAYER_PAGE));
var EXPECTED_DOWNLOADS = Parse.parseDownloads(EPISODE_PAGE);
var EXPECTED_ENTRIES = App.tierEntries(EXPECTED_SOURCES, EXPECTED_DOWNLOADS, PLAYER_URL);

/* ---------- one run ---------- */

function probeFor(url) {
    if (/video\.vid3rb\.com/.test(url) && !/player\//.test(url)) {
        return { status: 200, contentType: 'video/mp4', bytes: 4096, method: 'HEAD' };
    }
    if (/\/download\//.test(url)) {
        return { status: 200, contentType: 'application/octet-stream', bytes: 8192, method: 'HEAD' };
    }
    return { status: 200, contentType: 'text/html; charset=UTF-8', bytes: 2048, method: 'HEAD' };
}

function runDiag(over) {
    var o = over || {};
    var saved = { text: null, path: '/data/user/0/com.anime3rb.tv/files/anime3rb-diag.txt' };

    var options = {
        get: global.Net.get,
        parse: Parse,
        tiers: App.tierEntries,
        probe: function (url, cb) { cb(probeFor(url)); },
        exoTest: function (url, cb) { cb('READY 1920x1080'); },
        info: function () {
            return {
                ua: 'Mozilla/5.0 (Linux; Android 14; Test Phone) TestAgent/1.0',
                referer: 'https://anime3rb.com/',
                app: '1.0.0 (1)',
                build: 'anime-apk-11',
                device: 'Test Phone · Android 14 (sdk 34)'
            };
        },
        save: function (text, cb) { saved.text = text; cb(saved.path); },
        now: Date.now
    };

    for (var key in o) {
        if (Object.prototype.hasOwnProperty.call(o, key)) { options[key] = o[key]; }
    }

    return new Promise(function (resolve) {
        Diag.start(options, function (text) { resolve({ text: text, saved: saved }); });
    });
}

function linesOf(text) {
    return String(text || '').split('\n');
}

/* ---------- 1. a full run ---------- */

(async function main() {

    console.log('a run that reaches every step');
    {
        routes = {};
        routes['anime3rb.com/search'] = HOME;
        routes['anime3rb.com/titles/'] = HOME;
        routes['anime3rb.com/episode/'] = EPISODE_PAGE;
        routes['video.vid3rb.com/player/'] = PLAYER_PAGE;
        routes['anime3rb.com/'] = HOME;
        netMode = 'ok';

        var run = await runDiag();
        var lines = linesOf(run.text);

        ok('the report opens with its version and the time it ran',
            /^diag diag 1 · \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(lines[0]), lines[0]);
        ok('the home line carries the status, the bytes and the cards parsed',
            lines.indexOf('home: 200 ' + bytes(HOME) + ' ' + homeSections.length +
                ' rows / ' + homeCards + ' cards') !== -1,
            lines.join(' | ').substring(0, 200));
        ok('the report names the search status and how many results came back',
            lines.indexOf('search: 200 ' + searchCount + ' results') !== -1,
            lines.join(' | '));
        ok('the episode line names the status, the bytes and the episode it read',
            lines.some(function (l) {
                return new RegExp('^episode: 200 ' + bytes(EPISODE_PAGE) + ' · ' +
                    firstSeries.slug + '/\\d+$').test(l);
            }),
            lines.filter(function (l) { return /^episode:/.test(l); }).join(' | '));
        ok('the player line carries the player page status and bytes',
            lines.indexOf('player: 200 ' + bytes(PLAYER_PAGE)) !== -1,
            lines.filter(function (l) { return /^player:/.test(l); }).join(' | '));

        var tierCount = 0;
        lines.forEach(function (l) {
            if (/^tiers: \d+$/.test(l)) { tierCount = parseInt(l.substring(7), 10); }
        });
        ok('the tier count is the ladder the player would build',
            tierCount === EXPECTED_ENTRIES.length && tierCount > 0,
            'report=' + tierCount + ' expected=' + EXPECTED_ENTRIES.length);
        ok('the tier count line comes before the tier lines',
            lines.indexOf('tiers: ' + tierCount) < lines.findIndex(function (l) { return /^1 /.test(l); }),
            lines.join(' | '));

        var tierLines = lines.filter(function (l) { return /^\d+ /.test(l); });
        ok('there is one tier line per entry, in the ladder order',
            tierLines.length === EXPECTED_ENTRIES.length,
            'lines=' + tierLines.length + ' entries=' + EXPECTED_ENTRIES.length);

        var shape = /^(\d+) (exo|avplay|html5|iframe) (https?:\/\/\S+) -> HEAD 200 (video\/mp4|application\/octet-stream|text\/html)$/;
        var allMatch = tierLines.every(function (l) {
            var m = shape.exec(l);
            if (!m) { return false; }
            var entry = EXPECTED_ENTRIES[parseInt(m[1], 10) - 1];
            return entry && m[2] === entry.tier && m[3] === entry.url;
        });
        ok('every tier line is "<n> <tier> <url> -> HEAD <status> <content-type>", numbered from 1',
            allMatch, tierLines.slice(0, 3).join(' | '));

        var first = shape.exec(tierLines[0] || '');
        ok('the first tier is the exo tier on a vid3rb source',
            !!first && first[2] === 'exo' && /video\.vid3rb\.com\/video\//.test(first[3]),
            tierLines[0]);
        ok('the content type is reported without its charset',
            tierLines.every(function (l) { return l.indexOf(';') === -1; }),
            tierLines.filter(function (l) { return l.indexOf(';') !== -1; }).join(' | '));

        var last = tierLines[tierLines.length - 1] || '';
        ok('the last tier is the site player iframe on the player page',
            /iframe https?:\/\/\S+ -> HEAD 200 text\/html$/.test(last) &&
            last.indexOf(PLAYER_URL) !== -1, last);

        ok('the ExoPlayer attempt is announced with its 8 s window',
            lines.indexOf('probe: exo test on tier 1 (8 s)') !== -1, lines.join(' | '));
        ok('the ExoPlayer verdict is reported as READY with the frame size',
            lines.indexOf('exo: READY 1920x1080') !== -1, lines.join(' | '));

        ok('the request identity is in the report',
            lines.indexOf('ua: Mozilla/5.0 (Linux; Android 14; Test Phone) TestAgent/1.0') !== -1 &&
            lines.indexOf('referer: https://anime3rb.com/') !== -1, lines.join(' | '));
        ok('the app version and the build tag are in the report',
            lines.indexOf('app: 1.0.0 (1)') !== -1 &&
            lines.indexOf('build: anime-apk-11') !== -1, lines.join(' | '));
        ok('the device model and Android version are in the report',
            lines.indexOf('device: Test Phone · Android 14 (sdk 34)') !== -1, lines.join(' | '));

        ok('the file path the shell wrote is in the report',
            lines.indexOf('saved: /data/user/0/com.anime3rb.tv/files/anime3rb-diag.txt') !== -1,
            lines.join(' | '));
        ok('the file holds the report, without the done line',
            !!run.saved.text && run.saved.text.indexOf('tiers: ') !== -1 &&
            run.saved.text.indexOf('done:') === -1,
            String(run.saved.text).substring(0, 80));
        ok('the last line is the run time',
            /^done: \d+\.\ds$/.test(lines[lines.length - 1]), lines[lines.length - 1]);
        ok('there is exactly one start line and one done line',
            lines.filter(function (l) { return /^diag diag 1 · /.test(l); }).length === 1 &&
            lines.filter(function (l) { return /^done: /.test(l); }).length === 1,
            lines.join(' | '));
        ok('the whole report is what the copy button would take',
            Diag.lastText() === run.text, String(Diag.lastText()).substring(0, 40));
    }

    /* ---------- 2. an episode page with no player address ---------- */

    console.log('an episode page with no player address');
    {
        routes = {};
        routes['anime3rb.com/search'] = HOME;
        routes['anime3rb.com/titles/'] = HOME;
        routes['anime3rb.com/episode/'] = NO_PLAYER_PAGE;
        routes['anime3rb.com/'] = HOME;
        netMode = 'ok';

        var run2 = await runDiag({
            tiers: function (sources, downloads, iframeUrl) {
                /* what app.js builds when the page hands over no player url */
                return App.tierEntries(sources, downloads, iframeUrl || 'https://anime3rb.com/episode/x/1');
            }
        });
        var lines2 = linesOf(run2.text);
        var tiers2 = lines2.filter(function (l) { return /^\d+ /.test(l); });
        ok('it says there was no player address',
            lines2.indexOf('player: none') !== -1, lines2.join(' | '));
        ok('its last tier is the episode page itself',
            tiers2.length > 0 && /iframe .*\/episode\/.* -> HEAD 200 text\/html$/.test(tiers2[tiers2.length - 1]),
            tiers2[tiers2.length - 1]);
        ok('the run still ends with a done line',
            /^done: /.test(lines2[lines2.length - 1]), lines2[lines2.length - 1]);
    }

    /* ---------- 3. the home page refused ---------- */

    console.log('the home page refused');
    {
        netMode = 'fail';
        var run3 = await runDiag({
            exoTest: function (url, cb) { cb('skipped'); }
        });
        var lines3 = linesOf(run3.text);
        ok('a refused home page reads as blocked, not as an empty page',
            lines3.indexOf('home: blocked') !== -1, lines3.join(' | '));
        ok('with nothing to open it says so and keeps going',
            lines3.indexOf('episode: none') !== -1 &&
            lines3.indexOf('tiers: 0') !== -1, lines3.join(' | '));
        ok('with no playable tier it skips the ExoPlayer test',
            lines3.indexOf('exo: skipped (no playable tier)') !== -1, lines3.join(' | '));
        ok('a blocked run still ends with a done line',
            /^done: /.test(lines3[lines3.length - 1]), lines3[lines3.length - 1]);
        netMode = 'ok';
    }

    /* ---------- 4. a page that never answers ---------- */

    console.log('a page that never answers');
    {
        netMode = 'silent';
        var run4 = await runDiag({ fetchTimeout: 25 });
        var lines4 = linesOf(run4.text);
        ok('a page that never answers times out at its own step',
            lines4.indexOf('home: timeout') !== -1, lines4.join(' | '));
        ok('and the run still reaches its done line',
            /^done: /.test(lines4[lines4.length - 1]), lines4[lines4.length - 1]);
        netMode = 'ok';
    }

    /* ---------- 5. a run that outlives the budget ---------- */

    console.log('a run that outlives the budget');
    {
        netMode = 'silent';
        var run5 = await runDiag({ budget: 40, fetchTimeout: 5000 });
        var lines5 = linesOf(run5.text);
        ok('the 30 s budget prints a timeout line instead of hanging',
            lines5.some(function (l) { return /^timeout: stopped after \d+\.\ds$/.test(l); }),
            lines5.join(' | '));
        ok('the budgeted run also ends with a done line',
            /^done: /.test(lines5[lines5.length - 1]), lines5[lines5.length - 1]);
        netMode = 'ok';
    }

    /* ---------- 6. the ExoPlayer verdicts ---------- */

    console.log('the ExoPlayer verdicts');
    {
        routes = {};
        routes['anime3rb.com/search'] = HOME;
        routes['anime3rb.com/titles/'] = HOME;
        routes['anime3rb.com/episode/'] = EPISODE_PAGE;
        routes['video.vid3rb.com/player/'] = PLAYER_PAGE;
        routes['anime3rb.com/'] = HOME;
        netMode = 'ok';

        var stall = await runDiag({ exoTest: function (url, cb) { cb('stall'); } });
        ok('a tier that never becomes ready reads as stall',
            linesOf(stall.text).indexOf('exo: stall') !== -1,
            linesOf(stall.text).join(' | '));

        var failed = await runDiag({
            exoTest: function (url, cb) { cb('error IO_BAD_HTTP_STATUS content-type text/html (not video)'); }
        });
        ok('a refused tier prints its code and reason',
            linesOf(failed.text).indexOf('exo: error IO_BAD_HTTP_STATUS content-type text/html (not video)') !== -1,
            linesOf(failed.text).join(' | '));

        var nothing = await runDiag({ exoTest: function (url, cb) { cb(null); } });
        ok('a shell that says nothing reads as "no answer", never as ready',
            linesOf(nothing.text).indexOf('exo: no answer') !== -1,
            linesOf(nothing.text).join(' | '));
    }

    /* ---------- 7. the button itself ---------- */

    console.log('the button on the home screen');
    {
        routes = {};
        routes['anime3rb.com/search'] = HOME;
        routes['anime3rb.com/titles/'] = HOME;
        routes['anime3rb.com/episode/'] = EPISODE_PAGE;
        routes['video.vid3rb.com/player/'] = PLAYER_PAGE;
        routes['anime3rb.com/'] = HOME;
        netMode = 'ok';

        ok('the home header carries the تشخيص button',
            env.$('screen-home').querySelectorAll('[data-action="diag"]').length === 1,
            String(env.$('screen-home').className));
        ok('the series header carries it too',
            env.$('screen-series').querySelectorAll('[data-action="diag"]').length === 1,
            String(env.$('screen-series').className));

        /* the real screen path: the button's action, the pane, and the report
         * arriving through the default wiring (page XHR, no shell) */
        App._test.openDiag();
        var pane = env.$('diag-out');
        for (var wait = 0; wait < 40 && String(pane.textContent).indexOf('done:') === -1; wait++) {
            await new Promise(function (r) { setTimeout(r, 10); });
        }
        var uiLines = linesOf(pane.textContent);
        ok('tapping it makes the diagnostics screen the active one',
            (' ' + env.$('screen-diag').className + ' ').indexOf(' active ') !== -1,
            env.$('screen-diag').className);
        ok('the pane fills with the same report, line by line',
            uiLines.some(function (l) { return /^home: 200 /.test(l); }) &&
            uiLines.some(function (l) { return /^tiers: \d+$/.test(l); }) &&
            /^done: /.test(uiLines[uiLines.length - 1]),
            uiLines.join(' | ').substring(0, 160));
        ok('without a shell the probe falls back to the page and the file line says so',
            uiLines.some(function (l) { return /^1 exo \S+ -> HEAD \d+ (-|video\/mp4)$/.test(l); }) &&
            uiLines.indexOf('saved: no shell') !== -1,
            uiLines.filter(function (l) { return /^saved:/.test(l); }).join(' | '));
        ok('the report stays on the copy button after the run',
            Diag.lastText() === pane.textContent, String(Diag.lastText()).substring(0, 40));
    }

    console.log('');
    console.log(failures + ' failed of ' + checks + ' checks');
    process.exit(failures ? 1 : 0);
}());
