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
    /series shingeki-no-kyojin seasons 5 episodes 3/.test(e1.$('dbg').textContent),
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
    /series shingeki-no-kyojin-season-2 seasons 3 episodes 2/.test(e1.$('dbg').textContent),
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
    /series koutetsujou-no-kabaneri seasons 1 episodes 2/.test(e2.$('dbg').textContent),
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

console.log('');
console.log(failures + ' failed of ' + checks + ' checks');
process.exit(failures ? 1 : 0);
