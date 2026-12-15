'use strict';

/* Seasons and the complete episode list, on the app's own page and parsers.
 *
 * The site does not put seasons behind a parameter: a season is its own title
 * ("Shingeki no Kyojin Season 2"), on its own /titles/<slug>, and the series
 * page lists its siblings in the أعمال ذات صلة block. These fixtures are that
 * shape, cut down from the real pages (15 Dec 2026).
 *
 * Run: node tests/seasons.js <assets dir> */

var fs = require('fs');
var path = require('path');
var harness = require('./harness.js');

var assets = process.argv[2] || 'app/src/main/assets';
var fixtureDir = path.join(__dirname, 'fixtures');

function fixture(name) {
    return fs.readFileSync(path.join(fixtureDir, name), 'utf8');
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

/* ---------- the parser: what a family is, and what it is not ---------- */

console.log('the season model, read from the pages');

var multi = fixture('series-multi.html');
var seasons = season.parseSeasons(multi, 'shingeki-no-kyojin', 'Shingeki no Kyojin');

ok('a multi-season title yields five seasons', seasons.length === 5,
    seasons.map(function (s) { return s.label; }).join(' | '));
ok('they come in season order, the open one first',
    seasons.map(function (s) { return s.slug; }).join(',') ===
    'shingeki-no-kyojin,shingeki-no-kyojin-season-2,shingeki-no-kyojin-season-3,shingeki-no-kyojin-season-3-part-2,shingeki-no-kyojin-the-final-season',
    seasons.map(function (s) { return s.slug; }).join(','));
ok('each chip is named the way the site names the season',
    seasons[1].label === 'Season 2' && seasons[3].label === 'Season 3 Part 2' &&
    seasons[4].label === 'The Final Season',
    seasons.map(function (s) { return s.label; }).join(' | '));
ok('the season that is open is marked current',
    seasons[0].current === true && seasons[1].current === false);
ok('a movie of the same name is not a season',
    !/movie/.test(seasons.map(function (s) { return s.slug; }).join(',')),
    seasons.map(function (s) { return s.slug; }).join(','));
ok('an OVA of the same name is not a season',
    !/ova/.test(seasons.map(function (s) { return s.slug; }).join(',')));
ok('a spin-off with another name is not a season',
    !/chuugakkou/.test(seasons.map(function (s) { return s.slug; }).join(',')));

var fromSeason2 = season.parseSeasons(fixture('series-season-2.html'),
    'shingeki-no-kyojin-season-2', 'Shingeki no Kyojin Season 2');
ok('a season page opens the same family, with itself marked and season 1 found',
    fromSeason2.length === 3 && fromSeason2[0].slug === 'shingeki-no-kyojin' &&
    fromSeason2[1].current === true,
    fromSeason2.map(function (s) { return s.slug + (s.current ? '*' : ''); }).join(','));

var single = season.parseSeasons(fixture('series-single.html'),
    'koutetsujou-no-kabaneri', 'Koutetsujou no Kabaneri');
ok('a single-season title yields one entry, so no switcher', single.length === 1,
    String(single.length));

ok('a 2nd Season name is read as season 2',
    (function () { var i = season.seasonInfo('Berserk 2nd Season'); return i && i.season === 2 && i.root === 'Berserk'; })(),
    JSON.stringify(season.seasonInfo('Berserk 2nd Season')));
ok('an Arabic season name is read the same way',
    (function () { var i = season.seasonInfo('هجوم العمالقة الموسم الثاني'); return i && i.season === 2; })(),
    JSON.stringify(season.seasonInfo('هجوم العمالقة الموسم الثاني')));
ok('a plain title carries no season',
    season.seasonInfo('One Piece') === null);

ok('the episode list is complete from one page when it carries no more link',
    season.parseNextPage(multi) === '');
ok('a المزيد link is read as the next page',
    season.parseNextPage(fixture('series-paged.html')) === 'https://anime3rb.com/titles/one-piece?page=2',
    season.parseNextPage(fixture('series-paged.html')));

/* ---------- the screen: the bar, the switch, the grid ---------- */

function env(routes) {
    /* every env is a fresh app: the module keeps the network and the document
     * it was first given, so it is loaded again per case */
    delete require.cache[path.resolve(assets, 'js', 'app.js')];
    delete require.cache[path.resolve(assets, 'js', 'touch.js')];
    return harness.createEnv({
        assets: assets,
        parse: parse,
        routes: routes
    });
}

function chips(e) {
    return e.$('series-seasons').getElementsByClassName('season-chip');
}

function grid(e) {
    return e.$('series-rows').getElementsByClassName('ep-card');
}

console.log('a multi-season series on the screen');

var e1 = env({
    '/': fixture('home.html'),
    '/titles/shingeki-no-kyojin': multi,
    '/titles/shingeki-no-kyojin-season-2': fixture('series-season-2.html')
});
e1.App._test.openSeries({ slug: 'shingeki-no-kyojin', title: 'Shingeki no Kyojin' });

ok('the season bar appears with one chip per season', chips(e1).length === 5,
    'chips=' + chips(e1).length);
ok('the open season is the chip marked current',
    / current/.test(chips(e1)[0].className) && !/ current/.test(chips(e1)[1].className),
    chips(e1)[0].className);
ok('the first season\'s episodes are the grid',
    grid(e1).length === 3, 'eps=' + grid(e1).length);
ok('the debug line carries both counts',
    /series shingeki-no-kyojin seasons 5 \(related 4, search 0\) · episodes 3/.test(e1.$('dbg').textContent),
    e1.$('dbg').textContent);
ok('the status line names the episodes and the seasons',
    /3 حلقة/.test(e1.$('series-status').textContent) && /5 مواسم/.test(e1.$('series-status').textContent),
    e1.$('series-status').textContent);
ok('the ring starts on the episodes, not on the bar',
    e1.App.focus.el === grid(e1)[0], e1.App.focus.el && e1.App.focus.el.className);

console.log('picking another season');

var before = e1.net.calls.length;
e1.App._test.selectSeason(1);
ok('the site is asked for that season\'s own page',
    /\/titles\/shingeki-no-kyojin-season-2$/.test(e1.net.calls[e1.net.calls.length - 1]),
    e1.net.calls[e1.net.calls.length - 1]);
ok('the grid swaps to that season\'s episodes',
    grid(e1).length === 2 && /\/episode\/shingeki-no-kyojin-season-2\/1"/.test(grid(e1)[0].getAttribute('data-payload')),
    'eps=' + grid(e1).length);
ok('the header names the season that is open',
    e1.$('series-title').textContent === 'Shingeki no Kyojin Season 2',
    e1.$('series-title').textContent);
ok('the bar marks the season that is now open',
    / current/.test(chips(e1)[1].className) && !/ current/.test(chips(e1)[0].className),
    chips(e1)[1].className);
ok('the ring stays on the season bar after a switch',
    e1.App.focus.el === chips(e1)[1], e1.App.focus.el && e1.App.focus.el.className);
ok('the debug line says which season and how many episodes',
    /series shingeki-no-kyojin-season-2 seasons 3 \(related 2, search 0\) · episodes 2/.test(e1.$('dbg').textContent),
    e1.$('dbg').textContent);

console.log('going back to a season already seen');

var callsBefore = e1.net.calls.length;
e1.App._test.selectSeason(0);
ok('a season already fetched is not asked for again',
    e1.net.calls.length === callsBefore, (e1.net.calls.length - callsBefore) + ' calls');
ok('and its episodes are the ones shown',
    grid(e1).length === 3 && /\/episode\/shingeki-no-kyojin\/1"/.test(grid(e1)[0].getAttribute('data-payload')),
    'eps=' + grid(e1).length);

console.log('the remote: the bar is one arrow up from the grid');

e1.App._test.setFocusRows([[], chips(e1).slice(), grid(e1).slice()], 2);
e1.key(38);
ok('Up from the episodes lands on the season bar',
    e1.App.focus.el === chips(e1)[0], e1.App.focus.el && e1.App.focus.el.className);
e1.key(39);
ok('Right walks along the seasons',
    e1.App.focus.el === chips(e1)[1], e1.App.focus.el && e1.App.focus.el.className);
e1.key(13);
ok('Enter on a season opens it',
    grid(e1).length === 2 && /Season 2/.test(e1.$('series-title').textContent),
    'eps=' + grid(e1).length + ' title=' + e1.$('series-title').textContent);

console.log('a single-season series is unchanged');

var e2 = env({
    '/': fixture('home.html'),
    '/titles/koutetsujou-no-kabaneri': fixture('series-single.html')
});
e2.App._test.openSeries({ slug: 'koutetsujou-no-kabaneri', title: 'Koutetsujou no Kabaneri' });

ok('no season bar at all', chips(e2).length === 0, 'chips=' + chips(e2).length);
ok('the bar element is hidden', /hidden/.test(e2.$('series-seasons').className),
    e2.$('series-seasons').className);
ok('the episodes are the grid', grid(e2).length === 2, 'eps=' + grid(e2).length);
ok('the debug line says one season',
    /series koutetsujou-no-kabaneri seasons 1 \(related 0, search 0\) · episodes 2/.test(e2.$('dbg').textContent),
    e2.$('dbg').textContent);
ok('the ring is on the episodes', e2.App.focus.el === grid(e2)[0]);
ok('the focus rows hold no chip row',
    e2.App.focus.rows.every(function (row) {
        return !(row && row.length && /season-chip/.test(row[0].className || ''));
    }), 'rows=' + e2.App.focus.rows.length);

console.log('a list that hides its older episodes behind المزيد');

var e3 = env({
    '/': fixture('home.html'),
    '/titles/one-piece': fixture('series-paged.html'),
    '/titles/one-piece?page=2': fixture('series-paged-2.html')
});
e3.App._test.openSeries({ slug: 'one-piece', title: 'One Piece' });

ok('the second page was followed',
    e3.net.calls.indexOf('https://anime3rb.com/titles/one-piece?page=2') !== -1,
    e3.net.calls.join(' , '));
ok('the list is complete: 3 on the page plus 2 more',
    grid(e3).length === 5, 'eps=' + grid(e3).length);
ok('the episodes are numbered once each, in order',
    (function () {
        var nums = [];
        var cards = grid(e3);
        for (var i = 0; i < cards.length; i++) {
            var p = JSON.parse(cards[i].getAttribute('data-payload'));
            nums.push(p.num);
        }
        return nums.join(',') === '1,2,3,4,5';
    })(), 'nums=' + grid(e3).length);
ok('the debug line counts the complete list',
    /episodes 5/.test(e3.$('dbg').textContent), e3.$('dbg').textContent);

console.log('a series page that is blocked, with a working episode page');

var e4 = env({
    '/': fixture('home.html'),
    '/episode/one-piece/1': '<html><body>' + fixture('series-paged.html') + '</body></html>'
});
e4.App._test.openSeries({ slug: 'one-piece', title: 'One Piece' });
ok('the fallback still fills the grid from the first episode page',
    grid(e4).length === 3, 'eps=' + grid(e4).length);

/* A series page in the site's own shape, built to the numbers read from it:
 * the header, the info line with the episode count, one anchor per episode,
 * the أعمال ذات صلة block and the similar block. The six titles below are the
 * ones the owner named, each read live on 15 Dec 2026 - every one of them
 * listed its whole run on that one page, with no ?page= link and no المزيد. */
function relatedCards(list) {
    var out = '';
    for (var i = 0; i < (list || []).length; i++) {
        var r = list[i];
        var tail = r.count ? r.count + (r.count === 1 ? ' حلقة' : ' حلقات') : '';
        out += '<a href="/titles/' + r.slug + '"><img src="https://images.anime3rb.com/' + r.slug +
            '.jpg" alt="' + r.title + '"><span>' + r.title + '</span> أكشن ' + tail + '</a>\n';
    }
    return out;
}

function titlePage(t) {
    var eps = '';
    for (var n = 1; n <= t.episodes; n++) {
        var label = (n === t.episodes && !t.ongoing)
            ? 'الحلقة ' + n + ' الأخيرة'
            : 'الحلقة ' + n;
        eps += '<a href="/episode/' + t.slug + '/' + n + '"><img src="https://images.anime3rb.com/' +
            t.slug + '-' + n + '.jpg" alt=""><span>24:00</span><span>' + label +
            '</span><span>حلقة</span></a>\n';
    }
    return '<!DOCTYPE html>\n<html dir="rtl"><head><meta charset="utf-8"><title>' + t.title +
        ' - Anime3rb</title></head>\n<body>\n' +
        '<header><h1><span dir="ltr">' + t.title + '</span> ( مسلسل )</h1></header>\n' +
        '<div class="info">التقييم 9.2 الحلقات ' + (t.ongoing ? '\\-' : t.episodes) + '</div>\n' +
        '<div class="episodes">\n' + eps + '</div>\n' +
        '<h3>أعمال ذات صلة (' + t.related.length + ')</h3>\n' +
        '<div class="related">\n' + relatedCards(t.related) + '</div>\n' +
        '<h3>أنميات مشابهة مقترحة</h3>\n<div class="similar"></div>\n</body></html>\n';
}

function searchPage(items) {
    var out = '';
    for (var i = 0; i < items.length; i++) {
        var it = items[i];
        out += '<a href="/titles/' + it.slug + '"><img src="https://images.anime3rb.com/' +
            it.slug + '.jpg" alt="' + it.title + '"><span>' + it.title + '</span> ' +
            (it.tail || '') + '</a>\n';
    }
    return '<!DOCTYPE html>\n<html dir="rtl"><body>\n<h1>نتائج البحث</h1>\n<div class="results">\n' +
        out + '</div>\n</body></html>\n';
}

console.log('the six titles he named, each one read from its real page shape');

/* The episodes and seasons each of these pages carries, read live on
 * 15 Dec 2026: the site puts no episode behind another link on any of them. */
var OWNER_TITLES = [
    {
        slug: 'naruto', title: 'Naruto', episodes: 220, seasons: 1,
        related: [
            { slug: 'naruto-shippuuden', title: 'Naruto: Shippuuden', count: 500 },
            { slug: 'naruto-movie-1', title: 'Naruto Movie 1: Dai Katsugeki!! Yuki Hime Ninpouchou Dattebayo!', count: 1 },
            { slug: 'the-last-naruto-the-movie', title: 'The Last: Naruto the Movie', count: 1 },
            { slug: 'boruto-naruto-next-generations', title: 'Boruto: Naruto Next Generations', count: 293 }
        ]
    },
    {
        slug: 'naruto-shippuuden', title: 'Naruto: Shippuuden', episodes: 500, seasons: 1,
        related: [
            { slug: 'naruto', title: 'Naruto', count: 220 },
            { slug: 'naruto-shippuuden-movie-1', title: 'Naruto: Shippuuden Movie 1', count: 1 },
            { slug: 'boruto-naruto-next-generations', title: 'Boruto: Naruto Next Generations', count: 293 }
        ]
    },
    {
        slug: 'one-piece', title: 'One Piece', episodes: 1180, seasons: 1, ongoing: true,
        related: [
            { slug: 'one-piece-movie-01', title: 'One Piece Movie 01', count: 1 },
            { slug: 'one-piece-film-red', title: 'One Piece Film: Red', count: 1 },
            { slug: 'one-piece-recap', title: 'One Piece Recap', count: 1 }
        ]
    },
    {
        slug: 'bleach', title: 'Bleach', episodes: 366, seasons: 1,
        related: [
            { slug: 'bleach-sennen-kessen-hen', title: 'Bleach: Sennen Kessen-hen', count: 13 },
            { slug: 'bleach-sennen-kessen-hen-ketsubetsu-tan', title: 'Bleach: Sennen Kessen-hen - Ketsubetsu-tan', count: 13 },
            { slug: 'bleach-movie-1', title: 'Bleach Movie 1: Memories of Nobody', count: 1 }
        ]
    },
    {
        slug: 'black-clover', title: 'Black Clover', episodes: 170, seasons: 2,
        related: [
            { slug: 'black-clover-2nd-season', title: 'Black Clover 2nd Season', count: 0 },
            { slug: 'black-clover-mahou-tei-no-ken', title: 'Black Clover: Mahou Tei no Ken', count: 1 }
        ]
    },
    {
        slug: 'haikyuu', title: 'Haikyuu!!', episodes: 25, seasons: 2,
        related: [
            { slug: 'haikyuu-second-season', title: 'Haikyuu!! Second Season', count: 25 },
            { slug: 'haikyuu-to-the-top', title: 'Haikyuu!! To the Top', count: 13 },
            { slug: 'haikyuu-to-the-top-part-2', title: 'Haikyuu!! To the Top Part 2', count: 12 },
            { slug: 'haikyuu-movie-1', title: 'Haikyuu!! Movie 1: Owari to Hajimari', count: 1 },
            { slug: 'haikyuu-karasuno-koukou-vs-shiratorizawa', title: 'Haikyuu!! Karasuno Koukou vs. Shiratorizawa Gakuen Koukou', count: 10 }
        ]
    }
];

for (var o = 0; o < OWNER_TITLES.length; o++) {
    var t = OWNER_TITLES[o];
    var titleHtml = titlePage(t);
    var eps = parse.parseEpisodes(titleHtml, t.slug);
    ok(t.title + ': ' + t.episodes + ' episodes, numbered 1 to ' + t.episodes,
        eps.length === t.episodes && eps[0].num === 1 && eps[eps.length - 1].num === t.episodes,
        eps.length + ' eps, ' + (eps[0] && eps[0].num) + '..' + (eps[eps.length - 1] && eps[eps.length - 1].num));
    ok(t.title + ': the page hides no episode behind a more link',
        season.parseNextPage(titleHtml) === '', season.parseNextPage(titleHtml));
    var ts = season.parseSeasons(titleHtml, t.slug, t.title);
    ok(t.title + ': ' + t.seasons + ' season(s), the rest of the related block is movies and other series',
        ts.length === t.seasons, ts.map(function (s) { return s.label + '/' + s.slug; }).join(' | '));
    ok(t.title + ': nothing came from a search, the related block was enough',
        season.seasonCounts(ts).search === 0 && season.seasonCounts(ts).related === t.seasons - 1,
        JSON.stringify(season.seasonCounts(ts)));
}

console.log('the longest one on the screen: One Piece, all of it');

var e5 = env({
    '/': fixture('home.html'),
    '/titles/one-piece': titlePage(OWNER_TITLES[2])
});
e5.App._test.openSeries({ slug: 'one-piece', title: 'One Piece' });
ok('the grid holds every one of the 1180 episodes',
    grid(e5).length === 1180, 'eps=' + grid(e5).length);
ok('the first and the last are there',
    (function () {
        var cards = grid(e5);
        var a = JSON.parse(cards[0].getAttribute('data-payload'));
        var b = JSON.parse(cards[cards.length - 1].getAttribute('data-payload'));
        return a.num === 1 && b.num === 1180;
    })(), 'cards=' + grid(e5).length);
ok('the debug line counts them all',
    /series one-piece seasons 1 \(related 0, search 0\) · episodes 1180/.test(e5.$('dbg').textContent),
    e5.$('dbg').textContent);
ok('the page and one search of the base name, nothing more',
    e5.net.calls.length === 3 && /\/search\?q=One%20Piece$/.test(e5.net.calls[2]),
    e5.net.calls.join(' , '));

console.log('a related block that names no season: the base name is searched once');

var GINTAMA = {
    slug: 'gintama', title: 'Gintama', episodes: 3,
    related: [{ slug: 'gintama-movie-1', title: 'Gintama Movie 1: Benizakura-hen', count: 1 }]
};
var e6 = env({
    '/': fixture('home.html'),
    '/titles/gintama': titlePage(GINTAMA),
    '/search?q=Gintama': searchPage([
        { slug: 'gintama', title: 'Gintama', tail: '3 حلقات' },
        { slug: 'gintama-season-2', title: 'Gintama Season 2', tail: '51 حلقة' },
        { slug: 'gintama-dash', title: 'Gintama&#39;', tail: '51 حلقة' },
        { slug: 'gintama-movie-1', title: 'Gintama Movie 1: Benizakura-hen', tail: 'حلقة واحدة' },
        { slug: 'naruto', title: 'Naruto', tail: '220 حلقة' }
    ])
});
e6.App._test.openSeries({ slug: 'gintama', title: 'Gintama' });
ok('the search asked for the base name, not the whole title',
    e6.net.calls.indexOf('https://anime3rb.com/search?q=Gintama') !== -1, e6.net.calls.join(' , '));
ok('season 2 turned up as a chip',
    (function () {
        var list = Array.prototype.slice.call(chips(e6));
        return list.length === 3 && /gintama-season-2/.test(list[2].getAttribute('data-payload'));
    })(), Array.prototype.slice.call(chips(e6)).map(function (c) { return c.getAttribute('data-payload'); }).join(' , '));
ok('the sequel series spelled Gintama\' is the same family too',
    (function () {
        var list = Array.prototype.slice.call(chips(e6));
        return /gintama-dash/.test(list[1].getAttribute('data-payload'));
    })(), Array.prototype.slice.call(chips(e6)).map(function (c) { return c.getAttribute('data-payload'); }).join(' , '));
ok('the debug line says which block found them',
    /series gintama seasons 3 \(related 0, search 2\) · episodes 3/.test(e6.$('dbg').textContent),
    e6.$('dbg').textContent);
ok('the movie and the other anime are not seasons',
    (function () {
        var list = Array.prototype.slice.call(chips(e6));
        return list.every(function (c) {
            return !/movie|naruto/.test(c.getAttribute('data-payload'));
        });
    })(), Array.prototype.slice.call(chips(e6)).map(function (c) { return c.getAttribute('data-payload'); }).join(' , '));
ok('a season found by search opens its own page',
    (function () {
        e6.App._test.selectSeason(2);
        return /gintama-season-2/.test(e6.net.calls[e6.net.calls.length - 1]);
    })(), e6.net.calls[e6.net.calls.length - 1]);

console.log('no search when the related block already named the seasons');

ok('a five-season title costs one fetch and no search',
    e1.net.calls.every(function (u) { return !/\/search\?/.test(u); }), e1.net.calls.join(' , '));

console.log('a list split over many pages is followed to the last one');

/* The site has no such title today - every one of them lists the whole run on
 * one page - so this chain is the site's own more-link shape repeated. Nothing
 * caps it: eight pages, eight episodes. */
function pagedRoute(ep) {
    var next = ep < 8 ? '<a href="/titles/long-runner?page=' + (ep + 1) + '">المزيد من الحلقات</a>' : '';
    return '<html dir="rtl"><body>' +
        '<h1><span dir="ltr">Long Runner</span> ( مسلسل )</h1>' +
        '<a href="/episode/long-runner/' + ep + '"><span>24:00</span><span>الحلقة ' + ep + '</span></a>' +
        next + '</body></html>';
}

var routes = { '/': fixture('home.html') };
for (var q = 1; q <= 8; q++) {
    routes[q === 1 ? '/titles/long-runner' : '/titles/long-runner?page=' + q] = pagedRoute(q);
}
function pages(e) {
    return e.net.calls.filter(function (u) { return /\/titles\/long-runner/.test(u); });
}

var e7 = env(routes);
e7.App._test.openSeries({ slug: 'long-runner', title: 'Long Runner' });
ok('all eight pages were read',
    pages(e7).length === 8, e7.net.calls.join(' , '));
ok('the list holds all eight episodes',
    grid(e7).length === 8, 'eps=' + grid(e7).length);
ok('the last page was the last one asked for',
    /page=8$/.test(pages(e7)[7]), pages(e7)[7]);

console.log('');
console.log(failures + ' failed of ' + checks + ' checks');
process.exit(failures ? 1 : 0);
