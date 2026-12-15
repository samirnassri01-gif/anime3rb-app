'use strict';

/* The playback path, run headless against the real app files:
 *
 *   node tests/playback.js [assets dir]
 *
 * net.js, parse.js, player.js and app.js are the ones in the APK; only the
 * network (XHR answered from tests/fixtures) and the shell (AndroidPlayer)
 * are stubs. What is proven here is the tier order, the watchdog, the ?speed=
 * retry, and that a /download/ URL answering HTML can no longer strand the
 * player on a black screen. */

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

function tick(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms === undefined ? 15 : ms); });
}

/* ---------- the world ---------- */

function createEnv(opts) {
    var options = opts || {};
    var html = fs.readFileSync(path.join(ASSETS, 'index.html'), 'utf8');
    var document = dom.parse(html);

    global.document = document;
    global.window = global;
    global.__ANIME3RB_TV_TEST__ = true;
    global.__a3WatchdogMs = options.watchdog === undefined ? 80 : options.watchdog;

    var routes = options.routes || {};
    var log = { xhr: [], played: [], states: [] };

    function XMLHttpRequest() {
        this.readyState = 0;
        this.status = 0;
        this.responseText = '';
    }
    XMLHttpRequest.prototype.open = function (method, url) { this._url = url; };
    XMLHttpRequest.prototype.overrideMimeType = function () { };
    XMLHttpRequest.prototype.send = function () {
        var self = this;
        var url = this._url;
        log.xhr.push(url);
        var body = null;
        for (var key in routes) {
            if (Object.prototype.hasOwnProperty.call(routes, key) && url.indexOf(key) !== -1) {
                body = routes[key];
                break;
            }
        }
        setTimeout(function () {
            self.readyState = 4;
            self.status = body === null ? 0 : 200;
            self.responseText = body === null ? '' : body;
            if (self.onreadystatechange) { self.onreadystatechange(); }
        }, 0);
    };
    global.XMLHttpRequest = XMLHttpRequest;

    var mine = null;   /* this environment's Player, never a later one's */

    global.AndroidPlayer = {
        play: function (url) {
            log.played.push(url);
            if (options.failEvery) {
                setTimeout(function () {
                    if (!mine) { return; }
                    mine.exoError(/\/download\//.test(url) ? 'text/html (not video)' : 'IO_BAD_HTTP_STATUS');
                }, 5);
            }
            return 'ok';
        },
        stop: function () { },
        toggle: function () { },
        seekBy: function () { },
        debug: function (text) { log.states.push(text); }
    };

    var files = ['net.js', 'parse.js', 'player.js', 'app.js'].map(function (f) {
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
    mine = global.Player;

    App.boot();

    return {
        App: App,
        Player: global.Player,
        log: log,
        $: function (id) { return document.getElementById(id); },
        dbg: function () { return document.getElementById('dbg').textContent; },
        entries: function () { return (App.state.player && App.state.player.entries) || []; },
        play: function (payload) { App._test.openEpisode(payload); }
    };
}

var EPISODE = {
    kind: 'episode', slug: 'dragon-ball-super-beerus', num: 10,
    url: 'https://anime3rb.com/episode/dragon-ball-super-beerus/10', title: 'الحلقة 10'
};

var EPISODE_ROUTES = {
    '/episode/dragon-ball-super-beerus/10': fixture('episode.html'),
    'video.vid3rb.com/player/': fixture('player.html'),
    'anime3rb.com/': fixture('home.html')
};

(async function main() {

    /* ---------- 1. the order ---------- */

    console.log('the tiers, in order');
    {
        var env = createEnv({ routes: EPISODE_ROUTES });
        await tick(40);
        env.play(EPISODE);
        await tick(40);

        var entries = env.entries();
        var tiers = entries.map(function (e) { return e.tier; });
        var firstPlayer = -1;
        var firstDownload = -1;
        for (var i = 0; i < entries.length; i++) {
            if (firstPlayer === -1 && /video\.vid3rb\.com\/video\//.test(entries[i].url)) { firstPlayer = i; }
            if (firstDownload === -1 && /\/download\//.test(entries[i].url)) { firstDownload = i; }
        }

        ok('the episode page and the player page were both read',
            env.log.xhr.some(function (u) { return /\/episode\//.test(u); }) &&
            env.log.xhr.some(function (u) { return /video\.vid3rb\.com\/player\//.test(u); }),
            env.log.xhr.join(' '));
        ok('every source on video.vid3rb.com comes before any /download/ link',
            firstPlayer !== -1 && firstDownload !== -1 && firstPlayer < firstDownload,
            'player=' + firstPlayer + ' download=' + firstDownload);
        ok('the premium entry with no src is dropped, and 1080p leads',
            /a14c9871-1295/.test(entries[0].url), entries[0] && entries[0].url);
        ok('the first thing ExoPlayer is given is a vid3rb source',
            /video\.vid3rb\.com\/video\//.test(env.log.played[0] || ''), env.log.played[0]);
        ok('the site player is the last tier',
            tiers[tiers.length - 1] === 'iframe' &&
            /video\.vid3rb\.com\/player\//.test(entries[entries.length - 1].url),
            entries[entries.length - 1] && entries[entries.length - 1].url);
        ok('the debug line names the tier mix',
            env.log.states.some(function (s) { return /^tiers exo/.test(s); }),
            env.log.states.join(' | '));
        ok('the download URLs carry the signature form the site now uses',
            env.entries().some(function (e) { return /\/download\/a375cb32-.*signature=/.test(e.url); }),
            env.entries().map(function (e) { return e.url; }).join(' ').substring(0, 300));
    }

    env.Player.stop();

    /* ---------- 2. a tier that never becomes ready ---------- */

    console.log('a stall is not forever');
    {
        var env2 = createEnv({ watchdog: 40, routes: EPISODE_ROUTES });
        await tick(40);
        env2.play(EPISODE);
        await tick(30);

        var first = env2.log.played[0];
        await tick(150);

        ok('ExoPlayer was given a second tier after the watchdog fired',
            env2.log.played.length > 1, env2.log.played.length + ': ' + env2.log.played.slice(0, 3).join(' '));
        ok('the debug line says "exo stall"',
            env2.log.states.some(function (s) { return /exo stall/.test(s); }),
            env2.log.states.join(' | '));
        ok('the second attempt is the next source, not the same URL',
            env2.log.played[1] !== first, env2.log.played[1]);
    }

    env2.Player.stop();

    /* ---------- 3. HTML from /download/ ---------- */

    console.log('a /download/ URL that answers HTML');
    {
        var env3 = createEnv({ watchdog: 30, failEvery: true, routes: EPISODE_ROUTES });
        await tick(40);
        env3.play(EPISODE);
        await tick(1200);

        ok('a body that is not video fails its tier at once',
            env3.log.states.some(function (s) { return /exo fail/.test(s); }),
            env3.log.states.join(' | '));
        ok('several tiers were tried, none of them twice for nothing',
            env3.log.played.length >= 3, env3.log.played.length + ': ' + env3.log.played.slice(0, 3).join(' '));
        ok('it ends on the site player iframe, never on a black buffering screen',
            env3.Player.state() === 'iframe', env3.Player.state());
        ok('the last line on the debug line names the iframe and its URL',
            /\[iframe\]/.test(env3.dbg()) && /vid3rb\.com\/player\//.test(env3.dbg()), env3.dbg());
    }

    env3.Player.stop();

    /* ---------- 4. an episode page with no player address ---------- */

    console.log('an episode page with no player address');
    {
        var env4 = createEnv({
            routes: {
                '/episode/dragon-ball-super-beerus/10': fixture('episode-no-player.html'),
                'anime3rb.com/': fixture('home.html')
            }
        });
        await tick(40);
        env4.play(EPISODE);
        await tick(40);

        var e4 = env4.entries();
        ok('it still builds tiers from the download links',
            e4.length > 0, String(e4.length));
        ok('its last tier is the episode page itself: the site\'s own player',
            e4[e4.length - 1].tier === 'iframe' && e4[e4.length - 1].url === EPISODE.url,
            JSON.stringify(e4[e4.length - 1]));
        ok('the debug line says the player url was missing',
            env4.log.states.some(function (s) { return /no player url/.test(s); }),
            env4.log.states.join(' | '));
    }

    env4.Player.stop();

    /* ---------- 5. the ?speed= variant ---------- */

    console.log('a plain /video/ URL that 403s');
    {
        var env5 = createEnv({
            watchdog: 600,
            routes: {
                '/episode/dragon-ball-super-beerus/10': fixture('episode.html'),
                'video.vid3rb.com/player/': fixture('player-no-speed.html'),
                'anime3rb.com/': fixture('home.html')
            }
        });
        await tick(40);
        env5.play(EPISODE);
        await tick(40);

        var first5 = env5.log.played[0];
        ok('the plain source is tried first',
            /\/video\/b0b0b0b0/.test(first5) && !/speed=/.test(first5), first5);

        env5.Player.exoError('IO_BAD_HTTP_STATUS');
        await tick(200);

        ok('the same source is retried with ?speed= before the tier is dropped',
            env5.log.played[1] && /speed=/.test(env5.log.played[1]) &&
            /\/video\/b0b0b0b0/.test(env5.log.played[1]),
            String(env5.log.played[1]));
    }

    console.log('');
    console.log(failures + ' failed of ' + checks + ' checks');
    process.exit(failures ? 1 : 0);
}());
