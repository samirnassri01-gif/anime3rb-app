'use strict';

/* Headless run of the Android build's own page: the real index.html and the
 * real js/app.js from the APK's assets, with only the network and the site's
 * parsers stubbed, because those are not what is under test. */

var fs = require('fs');
var path = require('path');
var dom = require('./dom.js');

function item(slug, title) {
    return { kind: 'series', slug: slug, num: null, url: null, title: title, poster: 'https://anime3rb.com/i/' + slug + '.jpg', sub: 'الحلقة 12' };
}

function createEnv(options) {
    var assets = options.assets;
    var html = fs.readFileSync(path.join(assets, 'index.html'), 'utf8');
    var document = dom.parse(html);

    global.document = document;
    global.window = global;
    if (options.touch) {
        Object.defineProperty(global, 'navigator', { value: { maxTouchPoints: 2 }, configurable: true });
    }
    global.__ANIME3RB_TV_TEST__ = true;
    global.setTimeout = setTimeout;

    var net = {
        site: 'https://anime3rb.com',
        calls: [],
        fail: false,
        absolute: function (p) { return 'https://anime3rb.com' + p; },
        get: function (url, cb) {
            net.calls.push(url);
            if (net.fail) { return cb({ kind: 'network', message: 'ما قدرناش نوصلو' }, null); }
            cb(null, '<html>' + url + '</html>');
        }
    };

    /* A series long enough to run off a phone screen: the grid has to scroll,
     * and a tile low down has to be tappable like the first one. */
    var episodes = [];
    for (var n = 1; n <= 12; n++) {
        episodes.push({
            slug: 'one-piece',
            num: n,
            url: 'https://anime3rb.com/episode/one-piece/' + n,
            title: 'الحلقة ' + n
        });
    }

    var parse = {
        parseHome: function () {
            return [
                { title: 'الأنميات المثبتة', items: [item('one-piece', 'One Piece'), item('naruto', 'Naruto')] },
                { title: 'أحدث الحلقات', items: [item('bleach', 'Bleach')] }
            ];
        },
        parseH1: function () { return 'One Piece'; },
        parseEpisodes: function () { return episodes.slice(); },
        parseSearch: function () { return { items: [item('naruto', 'Naruto')] }; },
        parsePlayerUrl: function (html) {
            return /\/episode\//.test(html) ? 'https://anime3rb.com/player/one-piece-1' : '';
        },
        parseDownloads: function () { return []; },
        parseSources: function () {
            return [{
                label: '1080p',
                url: 'https://video.vid3rb.com/video/one-piece-1?speed=371&token=abc123',
                height: 1080,
                quality: '1080p'
            }];
        },
        signedSource: function (url) { return /^https?:\/\/video\.vid3rb\.com\//i.test(String(url || '')); },
        hasToken: function (url) { return /[?&]token=/i.test(String(url || '')); },
        deriveSeriesSlug: function () { return ''; },
        parseEpisodeCount: function () { return 0; },
        pickSource: function (sources) { return sources && sources.length ? sources[0] : null; },
        searchUrl: function (q) { return 'https://anime3rb.com/?s=' + encodeURIComponent(q); }
    };

    var playerCalls = [];
    var player = {
        hasExo: function () { return true; },
        init: function () { },
        playList: function () { playerCalls.push('playList'); },
        stop: function () { playerCalls.push('stop'); },
        toggle: function () { playerCalls.push('toggle'); },
        seek: function () { playerCalls.push('seek'); }
    };

    /* A test that needs the real parsers or a page per URL passes its own:
     * routes maps a path ('/titles/x', '/') to the HTML the site would
     * answer, so a season switch is a page the app really has to ask for. */
    if (options.routes) {
        net.get = function (url, cb) {
            net.calls.push(url);
            var key = String(url).replace(/^https?:\/\/anime3rb\.com/, '');
            if (Object.prototype.hasOwnProperty.call(options.routes, key)) {
                return cb(null, options.routes[key]);
            }
            cb({ kind: 'http', message: 'no route ' + key }, null);
        };
    }
    if (options.parse) { parse = options.parse; }

    /* A phone shell answers device() = 'phone'; without one the app is the TV
     * build and types on its own keypad. */
    if (options.android) { global.AndroidPlayer = options.android; }
    else { try { delete global.AndroidPlayer; } catch (e0) { global.AndroidPlayer = undefined; } }

    global.Net = net;
    global.Parse = parse;
    /* the app's own season model, loaded before app.js asks for it. Only a
     * case that brings the real parsers can bring it too: the stub page
     * parsers know nothing about the site's markup. */
    global.Season = options.parse
        ? require(path.resolve(assets, 'js', 'seasons.js'))
        : {};
    global.Player = player;

    var App = require(path.resolve(assets, 'js', 'app.js'));
    global.App = App;

    if (options.touch) {
        require(path.resolve(assets, 'js', 'touch.js'));
    }

    App.boot();

    return {
        document: document,
        App: App,
        net: net,
        parse: parse,
        playerCalls: playerCalls,
        $: function (id) { return document.getElementById(id); },
        cards: function () { return document.getElementById('home-rows').getElementsByClassName('card'); },
        tap: function (node) {
            /* A real finger lands on the deepest thing under it, and the click
             * bubbles from there. */
            if (!node) { return null; }
            var deep = node;
            while (deep.children.length && deep.children[0].nodeType === 1) { deep = deep.children[0]; }
            deep.dispatchEvent({ type: 'click', bubbles: true });
            return deep;
        },
        key: function (code) {
            document.dispatchEvent({ type: 'keydown', keyCode: code, bubbles: true, preventDefault: function () { } });
        }
    };
}

module.exports = { createEnv: createEnv };
