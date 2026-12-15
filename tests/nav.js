'use strict';

/* What a card opens, where كل الحلقات goes back to, the season bar of the six
 * titles he named, قائمتي (his own strip at the bottom of the home screen),
 * the phone's own search box, and the two things his diagnostics proved: the
 * ladder started on unsigned sources, and the page asked for search the way a
 * script asks, not the way the form does.
 *
 * Run: node tests/nav.js <assets dir> */

var fs = require('fs');
var path = require('path');
var harness = require('./harness.js');

var assets = process.argv[2] || 'app/src/main/assets';
var fixtureDir = path.join(__dirname, 'fixtures');

function fixture(name) {
    return fs.readFileSync(path.join(fixtureDir, name), 'utf8');
}

/* A series page in the shape the site serves: the whole run as anchors to
 * /episode/<slug>/<n>, the count in the header, and the related block with the
 * seasons, the movies and the spin-offs it links. Built here, not read from a
 * file: the tests need the real counts (One Piece's 1180) and the repo should
 * not carry 400 KB of captured HTML. */
var TITLES = {
    'one-piece': {
        name: 'One Piece', episodes: 1180, ongoing: true,
        related: [
            { slug: 'one-piece-movie-01', title: 'One Piece Movie 01', count: 1 },
            { slug: 'one-piece-film-red', title: 'One Piece Film: Red', count: 1 },
            { slug: 'one-piece-recap', title: 'One Piece Recap', count: 1 }
        ]
    },
    'naruto': {
        name: 'Naruto', episodes: 220,
        related: [
            { slug: 'naruto-shippuuden', title: 'Naruto: Shippuuden', count: 500, year: 'شتاء 2007' },
            { slug: 'naruto-movie-1', title: 'Naruto Movie 1: Dai Katsugeki!! Yuki Hime', count: 1 },
            { slug: 'boruto-naruto-next-generations', title: 'Boruto: Naruto Next Generations', count: 293 }
        ]
    },
    'haikyuu': {
        name: 'Haikyuu!!', episodes: 25,
        related: [
            { slug: 'haikyuu-second-season', title: 'Haikyuu!! Second Season', count: 25 },
            { slug: 'haikyuu-to-the-top', title: 'Haikyuu!! To the Top', count: 13 },
            { slug: 'haikyuu-to-the-top-part-2', title: 'Haikyuu!! To the Top Part 2', count: 12 },
            { slug: 'haikyuu-movie-1', title: 'Haikyuu!! Movie 1: Owari to Hajimari', count: 1 },
            { slug: 'haikyuu-karasuno-koukou-vs-shiratorizawa', title: 'Haikyuu!! Karasuno Koukou vs. Shiratorizawa Gakuen Koukou', count: 10 }
        ]
    },
    'black-clover': {
        name: 'Black Clover', episodes: 170,
        related: [
            { slug: 'black-clover-2nd-season', title: 'Black Clover 2nd Season', count: 0 },
            { slug: 'black-clover-mahou-tei-no-ken', title: 'Black Clover: Mahou Tei no Ken', count: 1 }
        ]
    },
    'bleach': {
        name: 'Bleach', episodes: 366,
        related: [
            { slug: 'bleach-sennen-kessen-hen', title: 'Bleach: Sennen Kessen-hen', count: 13 },
            { slug: 'bleach-sennen-kessen-hen-ketsubetsu-tan', title: 'Bleach: Sennen Kessen-hen - Ketsubetsu-tan', count: 13 },
            { slug: 'bleach-movie-1', title: 'Bleach Movie 1: Memories of Nobody', count: 1 }
        ]
    }
};

function title(slug) {
    var t = TITLES[slug];
    var out = '<!DOCTYPE html>\n<html dir="rtl"><head><meta charset="utf-8">' +
        '<title>' + t.name + ' - Anime3rb</title></head>\n<body>\n' +
        '<h1><span dir="ltr">' + t.name + '</span> ( مسلسل )</h1>\n' +
        '<div class="info">التقييم 9.2 الحلقات ' + (t.ongoing ? '-' : t.episodes) + '</div>\n' +
        '<div class="episodes">\n';
    for (var n = 1; n <= t.episodes; n++) {
        var label = 'الحلقة ' + n + (n === t.episodes && !t.ongoing ? ' الأخيرة' : '');
        out += '<a href="/episode/' + slug + '/' + n + '"><img src="https://images.anime3rb.com/' +
            slug + '-' + n + '.jpg" alt=""><span>24:00</span><span>' + label + '</span></a>\n';
    }
    out += '</div>\n<h3>أعمال ذات صلة (' + t.related.length + ')</h3>\n<div class="related">\n';
    for (var i = 0; i < t.related.length; i++) {
        var r = t.related[i];
        out += '<a href="/titles/' + r.slug + '"><img src="https://images.anime3rb.com/' + r.slug +
            '.jpg" alt="' + r.title + '"><span>' + r.title + '</span> ' +
            (r.year ? r.year + ' ' : '') + (r.count === 1 ? 'حلقة واحدة' : (r.count ? r.count + ' حلقات' : 'أكشن')) +
            '</a>\n';
    }
    return out + '</div>\n</body></html>\n';
}

var parse = require(path.resolve(assets, 'js', 'parse.js'));
global.Parse = parse;
var season = require(path.resolve(assets, 'js', 'seasons.js'));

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

function env(routes, android) {
    delete require.cache[path.resolve(assets, 'js', 'app.js')];
    delete require.cache[path.resolve(assets, 'js', 'touch.js')];
    return harness.createEnv({
        assets: assets,
        parse: parse,
        routes: routes,
        touch: true,
        android: android
    });
}

/* The cards the site's own sections carry: قائمتي is his list, resolved
 * against the site, and is counted on its own. */
function siteCards(e) {
    var rows = e.$('home-rows').getElementsByClassName('row');
    var out = [];
    for (var i = 0; i < rows.length; i++) {
        if (/row-mine/.test(rows[i].className)) { continue; }
        var list = rows[i].getElementsByClassName('card');
        for (var c = 0; c < list.length; c++) { out.push(list[c]); }
    }
    return out;
}

function mineRow(e) {
    var rows = e.$('home-rows').getElementsByClassName('row-mine');
    return rows.length ? rows[0] : null;
}

function rowsOf(e) {
    return e.$('home-rows').getElementsByClassName('row');
}

function screenActive(e, name) {
    var node = e.$('screen-' + name);
    return !!node && (' ' + node.className + ' ').indexOf(' active ') !== -1;
}

function grid(e) {
    return e.$('series-rows').getElementsByClassName('ep-card');
}

function chips(e) {
    return e.$('series-seasons').getElementsByClassName('season-chip');
}

function payloadOf(node) {
    try { return JSON.parse(node.getAttribute('data-payload')); } catch (e) { return null; }
}

/* ---------- from a home card to the series ---------- */

console.log('a home card that links to ONE episode');

var HOME = fixture('home-episodes.html');
var routes = {
    '/': HOME,
    '/titles/one-piece': title('one-piece'),
    '/titles/naruto': title('naruto'),
    '/titles/bleach': title('bleach'),
    '/titles/haikyuu': title('haikyuu'),
    '/titles/black-clover': title('black-clover')
};

var e1 = env(routes);
var cards = siteCards(e1);
ok('the home rows carry the cards the site links, episode and series alike',
    cards.length === 5, 'cards=' + cards.length);
ok('the first card is the one episode of One Piece',
    payloadOf(cards[0]) && payloadOf(cards[0]).kind === 'episode' && payloadOf(cards[0]).num === 1180,
    cards[0].getAttribute('data-payload'));

e1.tap(cards[0]);
ok('a tap on it opens the SERIES, never a lone player', screenActive(e1, 'series'),
    'screen=' + e1.App.state.screen);
ok('the whole run is there: all 1180 episodes', grid(e1).length === 1180, 'eps=' + grid(e1).length);
ok('the screen counts them, in the words he asked for',
    /الحلقات 1180/.test(e1.$('series-status').textContent), e1.$('series-status').textContent);
ok('شاهد الآن offers the episode the card named',
    /شاهد الآن · الحلقة 1180/.test(e1.$('series-watch').textContent), e1.$('series-watch').textContent);
ok('that episode is marked in the grid',
    (function () {
        var marked = e1.$('series-rows').getElementsByClassName('current');
        return marked.length === 1 && payloadOf(marked[0]) && payloadOf(marked[0]).num === 1180;
    })(), 'marked=' + e1.$('series-rows').getElementsByClassName('current').length);
ok('and the ring is on it, in the grid',
    e1.App.focus.el && payloadOf(e1.App.focus.el) && payloadOf(e1.App.focus.el).num === 1180,
    e1.App.focus.el && e1.App.focus.el.className);

console.log('the same for a series card and a title with seasons');

e1.App._test.loadHome(false);
e1.tap(siteCards(e1)[2]);         /* Haikyuu!! - a /titles/ card */
ok('a series card opens the series too', screenActive(e1, 'series'));
ok('Haikyuu!! carries every season the site links: 5',
    chips(e1).length === 5, 'chips=' + chips(e1).length);
ok('the first chip is the series itself, the rest are named as the site names them',
    /الموسم 1/.test(chips(e1)[0].textContent) &&
    /Second Season/.test(chips(e1)[1].textContent) &&
    /To the Top/.test(chips(e1)[2].textContent),
    chips(e1)[0].textContent + ' | ' + chips(e1)[1].textContent + ' | ' + chips(e1)[2].textContent);
ok('the season bar shows the count each season carries',
    /Second Season · 25/.test(chips(e1)[1].textContent), chips(e1)[1].textContent);
ok('the open season is the one marked current',
    / current/.test(chips(e1)[0].className) && !/ current/.test(chips(e1)[1].className),
    chips(e1)[0].className);

/* ---------- قائمتي ---------- */

/* ---------- the player goes back to the grid ---------- */

console.log('كل الحلقات from the player');

var routeAll = {
    '/': HOME,
    '/titles/naruto': title('naruto'),
    '/episode/naruto/220': fixture('episode.html'),
    'video.vid3rb.com/player/': fixture('player.html')
};
var e2 = env(routeAll);
e2.App._test.openSeries({ slug: 'naruto', title: 'Naruto', num: 7 });
ok('Naruto opens with its 220 episodes and the Shippuuden season beside it',
    grid(e2).length === 220 && chips(e2).length === 2, 'eps=' + grid(e2).length + ' chips=' + chips(e2).length);
ok('the episode a card named is marked and in reach',
    (function () {
        var marked = e2.$('series-rows').getElementsByClassName('current');
        return marked.length === 1 && payloadOf(marked[0]).num === 7;
    })());
ok('the ring starts on that episode, not on the first',
    payloadOf(e2.App.focus.el) && payloadOf(e2.App.focus.el).num === 7,
    e2.App.focus.el && e2.App.focus.el.getAttribute('data-payload'));

e2.tap(e2.$('series-rows').getElementsByClassName('ep-card')[6]);
ok('a tile in the grid plays that episode', screenActive(e2, 'player'), e2.App.state.screen);
ok('the player offers كل الحلقات', !!e2.$('player-all') && /كل الحلقات/.test(e2.$('player-all').textContent));

e2.tap(e2.$('player-all'));
ok('كل الحلقات returns to the same series grid', screenActive(e2, 'series'));
ok('with all 220 episodes still there', grid(e2).length === 220, 'eps=' + grid(e2).length);
ok('and the episode just watched marked and under the ring',
    (function () {
        var marked = e2.$('series-rows').getElementsByClassName('current');
        return marked.length === 1 && payloadOf(marked[0]).num === 7 &&
            payloadOf(e2.App.focus.el) && payloadOf(e2.App.focus.el).num === 7;
    })(), 'marked=' + JSON.stringify(payloadOf(e2.$('series-rows').getElementsByClassName('current')[0])));

/* ---------- an episode page that only knows its own slug ---------- */

console.log('a series page that cannot be read: the episode page names the series');

var e3 = env({
    '/': HOME,
    '/episode/orig-slug/1': fixture('episode-only.html'),
    '/titles/naruto': title('naruto')
});
e3.App._test.openSeries({ slug: 'orig-slug', title: 'Naruto' });
ok('the series page failed, the episode page named naruto',
    /\/titles\/naruto$/.test(e3.net.calls.join(' ')), e3.net.calls.join(' , '));
ok('and the series opened with its whole list', grid(e3).length === 220, 'eps=' + grid(e3).length);

/* ---------- the phone's own search ---------- */

console.log('search on a phone');

var phoneLog = [];
var PHONE = {
    device: function () { return 'phone'; },
    showKeyboard: function (on) { phoneLog.push(on); return 'ok'; },
    debug: function () { }
};
var sr = {
    '/': HOME,
    '/search?q=naruto': fixture('search-results.html')
};

var p1 = env(sr, PHONE);
/* open the real search screen the way his tap does */
p1.tap(p1.$('screen-home').getElementsByClassName('btn')[1]);
ok('the search screen is open', screenActive(p1, 'search'));
ok('a real text field is on it', !/hidden/.test(p1.$('search-input').className),
    p1.$('search-input').className);
ok('the remote keypad is gone', /hidden/.test(p1.$('keyboard').className),
    p1.$('keyboard').className);
ok('the system keyboard was asked for', phoneLog.indexOf(true) !== -1, phoneLog.join(','));

p1.$('search-input').value = 'naruto';
p1.$('search-input').dispatchEvent({ type: 'input', bubbles: true });
ok('what he types is the query', p1.App.state.search.query === 'naruto', p1.App.state.search.query);

p1.tap(p1.$('screen-search').getElementsByClassName('btn')[0]);   /* بحث */
var rows = p1.$('search-results').getElementsByClassName('sr-row');
ok('the results are a vertical list of rows', rows.length === 2 && /sr-list/.test(p1.$('search-results').className),
    'rows=' + rows.length + ' class=' + p1.$('search-results').className);
ok('a row carries its series', payloadOf(rows[0]) && payloadOf(rows[0]).slug === 'naruto',
    rows[0].getAttribute('data-payload'));

p1.tap(rows[0]);
ok('a tap on a result opens that series', screenActive(p1, 'series'), p1.App.state.screen);
ok('and the keyboard is put away', phoneLog[phoneLog.length - 1] === false, phoneLog.join(','));

console.log('search on a TV box');

var t1 = env(sr);
t1.tap(t1.$('screen-home').getElementsByClassName('btn')[1]);
ok('the TV keeps its on-screen keypad', !/hidden/.test(t1.$('keyboard').className), t1.$('keyboard').className);
ok('and shows no text field', /hidden/.test(t1.$('search-input').className), t1.$('search-input').className);

/* ---------- search asked for as the form asks ---------- */

console.log('a blocked search is asked again as a document');

(function () {
    var asked = { fetch: 0, doc: 0 };
    global.AndroidPlayer = {
        originState: function () { return 'ready'; },
        originFetch: function (url, id) { asked.fetch++; return 'ok'; },
        originDoc: function (url, id) {
            asked.doc++;
            setTimeout(function () {
                global.Origin.onFetch(id, 200, '<html><body>' + new Array(80).join('x') + '</body></html>');
            }, 0);
            return 'ok';
        }
    };
    var files = ['origin.js', 'net.js'].map(function (f) { return path.resolve(assets, 'js', f); });
    files.forEach(function (f) { delete require.cache[f]; });
    require(files[0]);
    require(files[1]);
    global.Origin.reset();

    var got = null;
    global.Net.get('https://anime3rb.com/search?q=naruto', function (err, html) {
        got = { err: err, html: html };
    }, { mode: 'doc', retry: false });
    global.Origin.onState('ready');
    setTimeout(function () {
        ok('the document route was used, not a script fetch', asked.doc === 1 && asked.fetch === 0,
            'doc=' + asked.doc + ' fetch=' + asked.fetch);
        ok('and its body came back as the page', got && !got.err && /xxxx/.test(got.html),
            JSON.stringify(got && got.err));
    }, 20);
}());

/* ---------- the crash his diagnostics caught ---------- */

console.log('the media source that crashed');

var kt = fs.readFileSync(path.join(assets, '..', 'java', 'com', 'anime3rb', 'tv', 'MainActivity.kt'), 'utf8');
ok('it holds the spec it opened with', /@Volatile private var spec: DataSpec\? = null/.test(kt) &&
    /spec = dataSpec/.test(kt));
ok('it only closes a source that opened', /if \(!opened\)/.test(kt) &&
    /closeQuietly\(\)/.test(kt) && !/override fun close\(\) \{\s*try \{\s*inner\.close\(\)/.test(kt));
ok('a body that is not video fails the tier at once', /not video/.test(kt));

/* ---------- قائمتي: his own strip ---------- */

console.log('قائمتي: his own strip');

/* The strip is read after the home screen is drawn (it is the last row), so
 * this one block waits a tick for it - everything above is synchronous. */
console.log('قائمتي: his own strip');

/* A fresh screen, read once its last row has been resolved: the strip's own
 * debug line is the one nothing has walked over yet. */
var m1 = env(routes);

setTimeout(function () {

var rowsNow = rowsOf(m1);
var mineNode = mineRow(m1);

ok('the home screen has a قائمتي row', !!mineNode);
ok('and it is the LAST row on it',
    !!mineNode && rowsNow[rowsNow.length - 1] === mineNode,
    mineNode ? 'row ' + (Array.prototype.indexOf.call(rowsNow, mineNode) + 1) + ' of ' + rowsNow.length : 'none');
ok('the row is titled قائمتي',
    !!mineNode && /قائمتي/.test(mineNode.getElementsByClassName('row-title')[0].textContent),
    mineNode && mineNode.getElementsByClassName('row-title')[0].textContent);
ok('the row is on the screen once',
    Array.prototype.filter.call(rowsNow, function (r) { return /row-mine/.test(r.className); }).length === 1,
    Array.prototype.map.call(rowsNow, function (r) { return r.className; }).join(' | '));

var mineCards = mineNode ? mineNode.getElementsByClassName('card') : [];
ok('a card per slug the site answered, in the order he named them',
    mineCards.length === 5 &&
    /naruto/.test(mineCards[0].getAttribute('data-payload')) &&
    /one-piece/.test(mineCards[1].getAttribute('data-payload')) &&
    /bleach/.test(mineCards[2].getAttribute('data-payload')) &&
    /black-clover/.test(mineCards[3].getAttribute('data-payload')) &&
    /haikyuu/.test(mineCards[4].getAttribute('data-payload')),
    Array.prototype.map.call(mineCards, function (c) {
        return payloadOf(c) && payloadOf(c).slug;
    }).join(','));

ok('a card names the episode count and the season count from the real page',
    !!mineCards.length && /220 حلق/.test(mineCards[0].getElementsByClassName('card-sub')[0].textContent) &&
    /موسمين/.test(mineCards[0].getElementsByClassName('card-sub')[0].textContent),
    mineCards.length && mineCards[0].getElementsByClassName('card-sub')[0].textContent);

ok('a card carries the poster the page gave',
    !!mineCards.length && /images\.anime3rb\.com\/naruto-1\.jpg/.test(
        mineCards.length ? String(mineCards[0].getElementsByTagName('img')[0].getAttribute('data-src')) : ''),
    mineCards.length && String(mineCards[0].getElementsByTagName('img')[0].getAttribute('data-src')));

ok('a slug that resolved to nothing is named on the debug line, not drawn blank',
    /naruto-shippuuden/.test(m1.$('dbg').textContent) && /nothing/.test(m1.$('dbg').textContent),
    m1.$('dbg').textContent);
ok('and said on the status line too',
    /قائمتي/.test(m1.$('home-status').textContent) && /naruto-shippuuden/.test(m1.$('home-status').textContent),
    m1.$('home-status').textContent);

m1.tap(mineNode.getElementsByClassName('card')[0]);   /* Naruto */
ok('a tap on a قائمتي card opens that series', screenActive(m1, 'series'), m1.App.state.screen);
ok('with every episode of it', grid(m1).length === 220, 'eps=' + grid(m1).length);
ok('and its season chips', chips(m1).length === 2, 'chips=' + chips(m1).length);

m1.App._test.loadHome(false);
ok('coming home draws the strip again, once',
    Array.prototype.filter.call(rowsOf(m1), function (r) { return /row-mine/.test(r.className); }).length === 1,
    Array.prototype.map.call(rowsOf(m1), function (r) { return r.className; }).join(' | '));

    console.log('');
    console.log(failures + ' failed of ' + checks + ' checks');
    process.exit(failures ? 1 : 0);
}, 60);
