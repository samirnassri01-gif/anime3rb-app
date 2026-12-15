/* app.js - screens, focus, and the route from a home card to a picture.
 *
 * Remote first: arrows move a focus ring, Enter activates, Back (10009) goes
 * one screen up and leaves the app from home. A phone types in its search
 * field with its own keyboard; nothing else on the page takes text focus, so
 * the TV never opens its own keyboard.
 *
 * On Android the shell forwards its keys into __a3key, its back button into
 * __a3back, and playback to the AndroidPlayer bridge (see player.js).
 *
 * Two things here were his (15 Dec, voice note): search asks the site the way
 * its own form asks - a document, never a script's fetch - and قائمتي, a fixed
 * strip of the six titles he named, sits at the bottom of the home screen with
 * every episode and every season of each one behind it. */

(function (global) {
    'use strict';

    var P = global.Parse;
    var S = global.Season || {};
    var Net = global.Net;
    var Player = global.Player;

    var KEY = {
        LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, ENTER: 13, BACK: 10009, BACK2: 461,
        PLAY: 415, PAUSE: 19, STOP: 413, REWIND: 412, FORWARD: 417,
        MEDIA_PLAY_PAUSE: 10252
    };

    var ARABIC_ROWS = [
        ['ض', 'ص', 'ث', 'ق', 'ف', 'غ', 'ع', 'ه', 'خ', 'ح', 'ج', 'د'],
        ['ش', 'س', 'ي', 'ب', 'ل', 'ا', 'ت', 'ن', 'م', 'ك', 'ط'],
        ['ذ', 'ئ', 'ء', 'ؤ', 'ر', 'لا', 'ى', 'ة', 'و', 'ز', 'ظ'],
        ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', ' ']
    ];

    var state = {
        screen: 'home',
        home: { sections: [], loaded: false },
        series: {
            slug: '', title: '', episodes: [], seasons: [], seasonIndex: 0, from: 'home',
            /* the episode a card asked for, the one شاهد الآن plays, and the
             * one the grid marks as the episode being watched */
            wantNum: 0, watchNum: 0, markNum: 0
        },
        /* A phone types with its own keyboard; a TV box has a remote. */
        phone: false,
        search: { query: '', items: [] },
        player: { entry: null, title: '' },
        overlay: { open: false, retry: null }
    };

    /* One fetch per season: switching back to a season he already looked at
     * must not ask the site again. */
    var seasonCache = {};

    var focus = { rows: [], r: 0, c: 0, el: null };
    var closing = {};   /* ignores the second back key some remotes send */

    var els = {};

    /* ---------- dom helpers ---------- */

    function $(id) { return document.getElementById(id); }

    function el(tag, cls, text) {
        var node = document.createElement(tag);
        if (cls) { node.className = cls; }
        if (text !== undefined && text !== null) { node.appendChild(document.createTextNode(text)); }
        return node;
    }

    function clear(node) {
        while (node && node.firstChild) { node.removeChild(node.firstChild); }
    }

    function dbg(text, isError) {
        if (els.dbg) {
            els.dbg.textContent = text || '';
            els.dbg.className = isError ? 'dbg err' : 'dbg';
        }
        /* The Android shell draws the same line over the video it plays, so
         * a photo of the screen says where it stopped either way. */
        if (typeof AndroidPlayer !== 'undefined' && AndroidPlayer && AndroidPlayer.debug) {
            try { AndroidPlayer.debug(text || ''); } catch (e) { /* no shell */ }
        }
    }

    function setStatus(text, isError) {
        if (!els.homeStatus) { return; }
        els.homeStatus.textContent = text || '';
        els.homeStatus.className = isError ? 'status err' : 'status';
    }

    function setSeriesStatus(text, isError) {
        if (!els.seriesStatus) { return; }
        els.seriesStatus.textContent = text || '';
        els.seriesStatus.className = isError ? 'status err' : 'status';
    }

    /* ---------- focus ---------- */

    function paintFocus() {
        if (focus.el) { focus.el.className = focus.el.className.replace(/\s*focused/g, ''); }
        var row = focus.rows[focus.r] || [];
        var node = row[focus.c];
        focus.el = node || null;
        if (node) {
            node.className = (node.className + ' focused').replace(/\s+/g, ' ').replace(/^\s+/, '');
            try {
                node.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'instant' });
            } catch (e) {
                if (node.scrollIntoView) { node.scrollIntoView(false); }
            }
        }
    }

    function setFocusRows(rows, startRow) {
        focus.rows = rows || [];
        focus.r = startRow || 0;
        focus.c = 0;
        if (focus.rows[focus.r] && !focus.rows[focus.r].length && focus.rows.length > 1) { focus.r = findNextNonEmptyRow(0, 1); }
        paintFocus();
    }

    function findNextNonEmptyRow(from, dir) {
        for (var i = from; i >= 0 && i < focus.rows.length; i += dir) {
            if (focus.rows[i] && focus.rows[i].length) { return i; }
        }
        return from;
    }

    function move(dr, dc) {
        if (state.overlay.open) {
            return;
        }
        if (dr) {
            var r = findNextNonEmptyRow(focus.r + dr, dr);
            if (r === focus.r && (r + dr < 0 || r + dr >= focus.rows.length)) { return; }
            focus.r = r;
            var row = focus.rows[focus.r] || [];
            if (focus.c > row.length - 1) { focus.c = row.length ? row.length - 1 : 0; }
        }
        if (dc) {
            var rowNow = focus.rows[focus.r] || [];
            var c = focus.c + dc;
            if (c < 0) { c = 0; }
            if (c > rowNow.length - 1) { c = rowNow.length - 1; }
            if (c < 0) { c = 0; }
            focus.c = c;
        }
        paintFocus();
    }

    function activate() {
        var row = focus.rows[focus.r] || [];
        var node = row[focus.c];
        if (!node) { return; }
        var action = node.getAttribute('data-action');
        if (action) { return runAction(action, node); }
        var payload = node.getAttribute('data-payload');
        if (payload) {
            try { return handlePayload(JSON.parse(payload)); } catch (e) { return; }
        }
    }

    function runAction(action, node) {
        switch (action) {
        case 'diag': return openDiag();
        case 'diag-copy': return copyDiag();
        case 'diag-rerun': return openDiag();
        case 'diag-close': return closeDiag();
        case 'search': return openSearch();
        case 'reload': return loadHome(true);
        case 'site-search': return openSiteSearch();
        case 'clear': return clearSearchText();
        case 'overlay-retry': return closeOverlayAndRetry();
        case 'key': return pressKey(node.getAttribute('data-key'));
        case 'watch-now': return watchEpisode();
        case 'all-episodes': return backToEpisodes();
        case 'search-run': return runSearch();
        case 'back-home': return goHome();
        default: return;
        }
    }

    /* Where a card leads.
     *
     * A card on the home screen or in the search results is a link to ONE
     * episode of a series: tapping it opens the SERIES - every episode it has
     * and its season bar - with that episode marked and one شاهد الآن press
     * away. A sole player screen was the whole bug he reported: One Piece
     * opened on episode 1180 and nothing else.
     *
     * Only inside an open series grid does an episode card play that episode. */
    function handlePayload(payload) {
        if (!payload) { return; }
        if (payload.kind === 'episode') {
            if (state.screen === 'series' && state.series.slug &&
                (!payload.slug || payload.slug === state.series.slug)) {
                return openEpisode(payload);
            }
            return openSeries({
                slug: payload.slug,
                title: payload.title,
                num: payload.num,
                from: 'episode-card'
            });
        }
        if (payload.kind === 'series') { return openSeries(payload); }
        if (payload.kind === 'season') { return selectSeason(payload.index); }
    }

    /* ---------- overlay ---------- */

    function showOverlay(text, retry) {
        els.overlayText.textContent = text;
        els.overlay.className = retry ? 'overlay active' : 'overlay active nobtn';
        state.overlay.open = true;
        state.overlay.retry = retry || null;
        if (retry) {
            var savedRows = focus.rows;
            var savedR = focus.r;
            var savedC = focus.c;
            state.overlay.saved = { rows: savedRows, r: savedR, c: savedC };
            focus.rows = [[els.overlayBtn]];
            focus.r = 0;
            focus.c = 0;
            focus.el = null;
            paintFocus();
        } else {
            focus.el = null;
        }
    }

    function hideOverlay() {
        els.overlay.className = 'overlay';
        state.overlay.open = false;
        state.overlay.retry = null;
        if (state.overlay.saved) {
            focus.rows = state.overlay.saved.rows;
            focus.r = state.overlay.saved.r;
            focus.c = state.overlay.saved.c;
            state.overlay.saved = null;
            paintFocus();
        }
    }

    function closeOverlayAndRetry() {
        var retry = state.overlay.retry;
        hideOverlay();
        if (typeof retry === 'function') { retry(); }
    }

    /* ---------- screens ---------- */

    function showScreen(name) {
        var names = ['home', 'search', 'series', 'player', 'diag'];
        for (var i = 0; i < names.length; i++) {
            var node = $('screen-' + names[i]);
            if (node) { node.className = node.className.replace(/\s*active/g, '') + (names[i] === name ? ' active' : ''); }
        }
        state.screen = name;
        /* The phone's keyboard belongs to the search screen: leaving it puts
         * the keyboard away. */
        if (name !== 'search') { blurSearch(); }
        dbg('');
    }

    function goHome() {
        Player.stop();
        closeFrame();
        showScreen('home');
        setFocusRows(buildHomeFocusRows(), 1);
    }

    /* ---------- home ---------- */

    function posterNode(item) {
        var poster = el('div', 'poster');
        var ph = el('div', 'poster-ph', initialOf(item.title));
        poster.appendChild(ph);

        var img = document.createElement('img');
        img.setAttribute('alt', item.title || '');
        img.style.display = 'none';

        img.onload = function () {
            img.style.display = 'block';
            ph.style.display = 'none';
        };
        img.onerror = function () {
            if (img.getAttribute('data-retried') === '1') { return; }
            img.setAttribute('data-retried', '1');
            setTimeout(function () {
                if (item.poster) { img.src = item.poster + (item.poster.indexOf('?') === -1 ? '?r=1' : '&r=1'); }
            }, 900);
        };

        poster.appendChild(img);
        if (item.poster) {
            img.setAttribute('data-src', item.poster);
            queuePoster(img, item.poster);
        }
        return poster;
    }

    function initialOf(title) {
        var t = String(title || '').replace(/\s+/g, ' ').trim();
        return t ? t.charAt(0) : '؟';
    }

    /* Posters load in batches so a row of 40 cards does not fire 40 requests
     * at a TV's network stack the moment the home screen appears. */
    var posterQueue = [];
    var posterTimer = null;

    function queuePoster(img, url) {
        posterQueue.push({ img: img, url: url });
        if (!posterTimer) {
            flushSoon();
        }
    }

    function flushSoon() {
        posterTimer = setTimeout(flushPosters, 60);
    }

    function flushPosters() {
        posterTimer = null;
        for (var i = 0; i < 8 && posterQueue.length; i++) {
            var job = posterQueue.shift();
            try { job.img.src = job.url; } catch (e) { /* ignore */ }
        }
        if (posterQueue.length) { flushSoon(); }
    }

    function cardNode(item) {
        var card = el('div', 'card');
        card.setAttribute('data-payload', JSON.stringify({
            kind: item.kind,
            slug: item.slug,
            num: item.num,
            url: item.url,
            title: item.title
        }));
        card.appendChild(posterNode(item));

        var label = el('div', 'card-label');
        label.appendChild(el('div', '', item.title || ''));
        if (item.sub) { label.appendChild(el('div', 'card-sub', item.sub)); }
        card.appendChild(label);
        return card;
    }

    function renderHome() {
        var rows = els.homeRows;
        clear(rows);
        posterQueue = [];

        var sections = state.home.sections;
        for (var s = 0; s < sections.length; s++) {
            var rowNode = el('div', 'row');
            rowNode.appendChild(el('div', 'row-title', sections[s].title));
            var strip = el('div', 'strip');

            for (var i = 0; i < sections[s].items.length; i++) {
                strip.appendChild(cardNode(sections[s].items[i]));
            }
            rowNode.appendChild(strip);
            rows.appendChild(rowNode);
        }
        if (!sections.length) {
            setStatus('ما لقيناش شي فالصفحة الرئيسية — جرب تحديث', true);
        }
        renderMine();
    }

    /* ---------- قائمتي: the titles he named ---------- */

    /* A fixed list - the six he said on 15 Dec - resolved against the site
     * once: each card carries the series' own poster, how many episodes it
     * has and how many seasons its family runs to, and opens the series with
     * all of them and every season chip, exactly like a site card. The row is
     * the LAST one on the home screen, and renders from the cache on every
     * later open so the strip is there before the six pages are. */
    var MY_LIST = [
        { slug: 'naruto', name: 'Naruto' },
        { slug: 'naruto-shippuuden', name: 'Naruto: Shippuuden' },
        { slug: 'one-piece', name: 'One Piece' },
        { slug: 'bleach', name: 'Bleach' },
        { slug: 'black-clover', name: 'Black Clover' },
        { slug: 'haikyuu', name: 'Haikyuu!!' }
    ];
    var MINE_KEY = 'a3.mine.v1';
    var MINE_TTL = 7 * 24 * 60 * 60 * 1000;   /* a week, then ask the site again */

    var mine = { cards: [], at: 0, loading: false, tried: false, failed: [] };

    /* 1 حلقة, 2 حلقات... in the words the site itself uses on its cards. */
    function arabicCount(n, forms) {
        if (!n) { return ''; }
        if (n === 1) { return forms.one; }
        if (n === 2) { return forms.two; }
        if (n <= 10) { return n + ' ' + forms.few; }
        return n + ' ' + forms.many;
    }

    var EPISODE_WORDS = { one: 'حلقة واحدة', two: 'حلقتين', few: 'حلقات', many: 'حلقة' };
    var SEASON_WORDS = { one: 'موسم واحد', two: 'موسمين', few: 'مواسم', many: 'موسم' };

    function mineSub(episodes, seasons) {
        var parts = [];
        var eps = arabicCount(episodes, EPISODE_WORDS);
        if (eps) { parts.push(eps); }
        if (seasons > 1) {
            var sea = arabicCount(seasons, SEASON_WORDS);
            if (sea) { parts.push(sea); }
        }
        return parts.join(' · ');
    }

    function mineFromStore() {
        try {
            if (!global.localStorage) { return null; }
            var raw = global.localStorage.getItem(MINE_KEY);
            if (!raw) { return null; }
            var saved = JSON.parse(raw);
            if (!saved || !saved.cards || !saved.cards.length || !saved.at) { return null; }
            if (Date.now() - saved.at > MINE_TTL) { return null; }
            return saved;
        } catch (e) { return null; }
    }

    function mineToStore() {
        try {
            if (!global.localStorage) { return; }
            global.localStorage.setItem(MINE_KEY, JSON.stringify({ at: mine.at, cards: mine.cards }));
        } catch (e) { /* storage off: the memory cache still serves this run */ }
    }

    /* One slug against the site: its title, poster, episode count and how many
     * seasons the family runs to. A page that is not a series - a 404, a wall,
     * a title with no episodes - answers null, never a blank card. */
    function resolveMine(entry, cb) {
        var url = Net.absolute('/titles/' + entry.slug);
        Net.get(url, function (err, html) {
            if (err || !html) { return cb(null); }
            var title = (P.parseH1 ? P.parseH1(html) : '') || entry.name || entry.slug;
            var episodes = P.parseEpisodes ? (P.parseEpisodes(html, entry.slug) || []) : [];
            var count = episodes.length || (P.parseEpisodeCount ? P.parseEpisodeCount(html) : 0);
            var seasons = S.parseSeasons ? (S.parseSeasons(html, entry.slug, title) || []) : [];
            var poster = (episodes.length ? episodes[0].poster : '') ||
                (P.imgFrom ? P.imgFrom(html) : '');
            if (!count && !seasons.length) { return cb(null); }
            cb({
                kind: 'series',
                slug: entry.slug,
                num: 0,
                url: url,
                title: title,
                poster: poster,
                episodes: count,
                seasons: seasons.length,
                sub: mineSub(count, seasons.length)
            });
        });
    }

    /* The strip is the LAST row of the home screen: the site's own rows are
     * painted first and the six pages are read after the screen is up, so a
     * cold first open never waits on قائمتي to show the home page. With a
     * cache it is already drawn by renderHome before this runs. */
    function deferMine() {
        if (mine.tried || mine.loading) { return; }
        setTimeout(function () { loadMine(false); }, 0);
    }

    function loadMine(force) {
        /* A build that cannot work out a series' seasons (the headless tests'
         * stub page model) has nothing to resolve: no row, no requests. */
        if (typeof S.parseSeasons !== 'function') { return; }
        if (mine.loading) { return; }
        if (!force && mine.tried) { return; }
        mine.tried = true;
        mine.loading = true;

        var left = MY_LIST.length;
        var cards = [];
        var failed = [];

        function done() {
            mine.loading = false;
            mine.cards = cards;
            mine.failed = failed;
            mine.at = Date.now();
            if (cards.length) { mineToStore(); }
            renderMine();
            var line = 'mine ' + cards.length + '/' + MY_LIST.length;
            if (failed.length) {
                /* A slug the site did not answer: said out loud, here and on
                 * the status line, instead of a card with nothing behind it. */
                line += ' · ' + failed.join(', ') + ' → nothing';
                setStatus('قائمتي: ما لقيناش ' + failed.join(', '), true);
            }
            dbg(line, failed.length > 0);
        }

        for (var i = 0; i < MY_LIST.length; i++) {
            (function (entry) {
                resolveMine(entry, function (card) {
                    if (card) { cards.push(card); } else { failed.push(entry.slug); }
                    left -= 1;
                    if (!left) { done(); }
                });
            }(MY_LIST[i]));
        }
    }

    function mineRowNode() {
        var cards = mine.cards || [];
        if (!cards.length) { return null; }
        var rowNode = el('div', 'row row-mine');
        rowNode.appendChild(el('div', 'row-title', 'قائمتي'));
        var strip = el('div', 'strip');
        for (var i = 0; i < cards.length; i++) { strip.appendChild(cardNode(cards[i])); }
        rowNode.appendChild(strip);
        return rowNode;
    }

    /* Last on the home screen, and never twice: a re-render replaces it. */
    function renderMine() {
        var rows = els.homeRows;
        if (!rows) { return; }
        var old = rows.getElementsByClassName('row-mine');
        while (old.length) {
            if (old[0].parentNode) { old[0].parentNode.removeChild(old[0]); }
            else { break; }
        }
        var node = mineRowNode();
        if (!node) { return; }
        rows.appendChild(node);
        flushPosters();
        keepHomeFocus();
    }

    /* The row arrived after the screen was drawn: the ring stays where his
     * finger or the remote left it. */
    function keepHomeFocus() {
        if (state.screen !== 'home' || state.overlay.open) { return; }
        var r = focus.r;
        var c = focus.c;
        var rows = buildHomeFocusRows();
        focus.rows = rows;
        if (r >= rows.length) { r = rows.length ? rows.length - 1 : 0; }
        focus.r = r;
        var rowNow = rows[r] || [];
        focus.c = rowNow.length ? Math.min(c, rowNow.length - 1) : 0;
        paintFocus();
    }

    function buildHomeFocusRows() {
        /* row 0 is the top bar, then one row per section strip */
        var rows = [collectAll('#screen-home [data-action="diag"]')
            .concat(collectAll('#screen-home [data-action="search"]'))
            .concat(collectAll('#screen-home [data-action="reload"]'))];
        var rowNodes = els.homeRows ? els.homeRows.getElementsByClassName('row') : [];
        for (var r = 0; r < rowNodes.length; r++) {
            var cards = rowNodes[r].getElementsByClassName('card');
            var list = [];
            for (var c = 0; c < cards.length; c++) { list.push(cards[c]); }
            if (list.length) { rows.push(list); }
        }
        return rows;
    }

    function collectAll(selector) {
        var out = [];
        var nodes = document.querySelectorAll(selector);
        for (var i = 0; i < nodes.length; i++) { out.push(nodes[i]); }
        return out;
    }

    function loadHome(force) {
        if (state.home.loaded && !force) {
            showScreen('home');
            setFocusRows(buildHomeFocusRows(), 1);
            return;
        }
        showScreen('home');
        setStatus('جاري تحميل الصفحة الرئيسية…');
        showOverlay('جاري التحميل…', null);

        Net.get(Net.site + '/', function (err, html) {
            if (err) {
                setStatus(err.message, true);
                showOverlay(err.message, function () { loadHome(true); });
                dbg('home: ' + err.kind, true);
                return;
            }
            var sections = P.parseHome(html);
            if (!sections.length) {
                setStatus('ما لقيناش شي فالصفحة الرئيسية — جرب تحديث', true);
                showOverlay('الصفحة تبدلت — جرب مرة أخرى', function () { loadHome(true); });
                dbg('home: 0 sections', true);
                return;
            }
            state.home.sections = sections;
            state.home.loaded = true;
            hideOverlay();
            renderHome();
            setStatus(sections.length + ' أقسام · ' + countItems(sections) + ' بطاقة');
            setFocusRows(buildHomeFocusRows(), 1);
            dbg('home ' + sections.length + ' rows / ' + countItems(sections) + ' items' +
                (mine.cards.length ? ' · mine ' + mine.cards.length : ''));
            deferMine();
        });
    }

    function countItems(sections) {
        var n = 0;
        for (var i = 0; i < sections.length; i++) { n += sections[i].items.length; }
        return n;
    }

    /* ---------- series ---------- */

    function openSeries(payload) {
        seasonCache = {};
        blurSearch();
        state.series = {
            slug: payload.slug,
            title: payload.title || payload.slug,
            episodes: [],
            seasons: [],
            seasonIndex: 0,
            from: state.screen,
            wantNum: payload.num || 0,
            watchNum: payload.num || 0,
            markNum: payload.num || 0
        };
        showScreen('series');
        updateWatchButton();
        els.seriesTitle.textContent = state.series.title;
        renderSeasons();
        renderSeries([]);
        setSeriesStatus('جاري تحميل الحلقات…');
        showOverlay('جاري تحميل الحلقات…', null);
        loadSeason(payload.slug, payload.title || '', true);
    }

    /* A season is its own /titles/<slug> page: this loads one of them, and
     * with it the family's season list the first time round. */
    function loadSeason(slug, titleGuess, isFirst, keepChip) {
        if (seasonCache[slug]) {
            var hit = seasonCache[slug];
            return seasonReady(hit.episodes, hit.seasons, slug, hit.index, hit.name, keepChip);
        }

        Net.get(Net.absolute('/titles/' + slug), function (err, html) {
            if (err) {
                if (isFirst) { return seriesFallback(slug, err); }
                hideOverlay();
                setSeriesStatus(err.message, true);
                dbg('season ' + slug + ': ' + err.kind, true);
                return;
            }
            var name = P.parseH1(html) || titleGuess || slug;
            var seasons = S.parseSeasons ? (S.parseSeasons(html, slug, name) || []) : [];
            var index = 0;
            for (var i = 0; i < seasons.length; i++) {
                if (seasons[i].current || seasons[i].slug === slug) { index = i; }
            }
            collectEpisodes(html, slug, 1, function (episodes) {
                if (!episodes.length && isFirst) {
                    return seriesFallback(slug, { kind: 'empty', message: 'ما لقيناش الحلقات فهاد الصفحة' });
                }
                /* The related block names no other season: the site may still
                 * have one under a name it did not link here, so the base name
                 * is looked up once through the search route. */
                if (seasons.length < 2 && S.searchName) {
                    return searchSeasons(html, slug, name, episodes, keepChip);
                }
                seasonCache[slug] = { episodes: episodes, seasons: seasons, index: index, name: name };
                seasonReady(episodes, seasons, slug, index, name, keepChip);
            });
        });
    }

    /* One search of the title's base name, then the same family rule as the
     * related block: only a title that names itself a season of this series is
     * added, never a movie, an OVA, a spin-off or another anime. A search that
     * fails changes nothing. */
    function searchSeasons(html, slug, name, episodes, keepChip) {
        var q = S.searchName(name);
        setSeriesStatus('نقلبو على مواسم أخرى…');
        Net.get(P.searchUrl(q), function (err, res) {
            var items = [];
            if (!err && res && S.parseSearchCards) {
                items = S.parseSearchCards(res) || [];
            }
            var seasons = S.parseSeasons ? (S.parseSeasons(html, slug, name, items) || []) : [];
            var index = 0;
            for (var i = 0; i < seasons.length; i++) {
                if (seasons[i].current || seasons[i].slug === slug) { index = i; }
            }
            seasonCache[slug] = { episodes: episodes, seasons: seasons, index: index, name: name };
            seasonReady(episodes, seasons, slug, index, name, keepChip);
        });
    }

    /* The episode list of one season, complete: a page that hides older
     * episodes behind 'المزيد' is followed to the end, however many pages that
     * is, and the grid grows while the screen says how many are in hand. The
     * only way out early is a page that adds nothing (the list has ended) or a
     * link already followed (the same page again). */
    function collectEpisodes(html, slug, page, done) {
        var out = [];
        var seen = {};
        var visited = {};

        function merge(list) {
            var before = out.length;
            for (var i = 0; i < (list || []).length; i++) {
                var ep = list[i];
                if (!ep || seen[ep.num]) { continue; }
                seen[ep.num] = true;
                out.push(ep);
            }
            out.sort(function (a, b) { return a.num - b.num; });
            return out.length - before;
        }

        function read(pageHtml, nextUrl) {
            var list = P.parseEpisodes(pageHtml, slug);
            if (!list.length) { list = P.parseEpisodes(pageHtml, ''); }
            var added = merge(list);

            var next = nextUrl || (S.parseNextPage ? S.parseNextPage(pageHtml) : '');
            if (!next || visited[next] || !added) { return done(out); }
            visited[next] = true;
            if (out.length) { renderSeries(out); }
            setSeriesStatus('جاري تحميل باقي الحلقات… ' + out.length);
            Net.get(next, function (err, more) {
                if (err) { return done(out); }
                read(more, '');
            });
        }

        read(html, '');
    }

    /* The series page can sit behind a challenge while the episode page of
     * the same series does not: its first episode still carries the list. */
    function seriesFallback(slug, err) {
        Net.get(Net.absolute('/episode/' + slug + '/1'), function (err2, html2) {
            if (err2) {
                var message = (err && err.message) || err2.message;
                showOverlay(message, function () { openSeries({ slug: slug, title: state.series.title }); });
                setSeriesStatus(message, true);
                dbg('series: ' + (err ? err.kind : err2.kind), true);
                return;
            }
            /* An episode page carries the whole list of its series: if the
             * page we asked for is only an episode (the series page answered
             * nothing), the list names the real series and that page is tried
             * once. */
            var derived = P.deriveSeriesSlug ? P.deriveSeriesSlug(html2, slug) : '';
            if (derived && derived !== slug && !state.series.retried) {
                state.series.retried = derived;
                return loadSeason(derived, state.series.title, true);
            }
            var eps = P.parseEpisodes(html2, slug);
            if (!eps.length) { eps = P.parseEpisodes(html2, ''); }
            if (!eps.length) {
                showOverlay('ما لقيناش الحلقات فهاد الصفحة — جرب مرة أخرى', function () { openSeries({ slug: slug }); });
                setSeriesStatus('ما لقيناش الحلقات', true);
                dbg('series: 0 episodes', true);
                return;
            }
            seasonCache[slug] = { episodes: eps, seasons: state.series.seasons, index: 0, name: state.series.title };
            seasonReady(eps, state.series.seasons, slug, 0, state.series.title, null);
        });
    }

    function seasonReady(episodes, seasons, slug, index, name, keepChip) {
        state.series.slug = slug;
        state.series.episodes = episodes;
        if (seasons && seasons.length) { state.series.seasons = seasons; }
        state.series.seasonIndex = (typeof index === 'number') ? index : 0;
        if (name) {
            state.series.title = name;
            els.seriesTitle.textContent = name;
        }
        hideOverlay();
        renderSeasons();
        renderSeries(episodes);
        /* The whole run is in hand: say how many, in the way he asked to see
         * it, and keep the episode a card asked for in reach. */
        setSeriesStatus('الحلقات ' + episodes.length +
            (state.series.seasons.length > 1 ? ' · المواسم ' + state.series.seasons.length : ''));

        var want = state.series.wantNum || 0;
        var newest = episodes.length ? episodes[episodes.length - 1].num : 0;
        state.series.watchNum = hasEpisode(episodes, want) ? want : newest;
        if (!state.series.markNum) { state.series.markNum = state.series.watchNum; }
        updateWatchButton();
        renderSeries(episodes);

        var rows = buildSeriesFocusRows();
        var chipRow = seasonRowIndex(rows);
        if (keepChip !== null && keepChip !== undefined && chipRow !== -1) {
            setFocusRows(rows, chipRow);
            focus.c = Math.min(keepChip, rows[chipRow].length - 1);
            paintFocus();
        } else {
            /* A card that named its episode puts the ring on that tile;
             * anything else starts on شاهد الآن. */
            var at = episodeRowIndex(rows, state.series.wantNum);
            if (at === -1) { at = 0; }
            setFocusRows(rows, at);
            if (at > 0) {
                var col = episodeColumn(rows[at], state.series.markNum);
                if (col > -1) { focus.c = col; paintFocus(); }
            }
        }
        var counts = S.seasonCounts ? S.seasonCounts(state.series.seasons) : {};
        dbg('series ' + slug + ' seasons ' + state.series.seasons.length +
            ' (related ' + (counts.related || 0) + ', search ' + (counts.search || 0) + ')' +
            ' · episodes ' + episodes.length);
    }

    /* Left/right along the season bar, Enter picks one. A single-season title
     * shows no bar at all, exactly as before. */
    function renderSeasons() {
        var wrap = els.seriesSeasons;
        if (!wrap) { return; }
        clear(wrap);
        var list = state.series.seasons || [];
        if (list.length < 2) {
            wrap.className = 'season-bar hidden';
            return;
        }
        wrap.className = 'season-bar';
        for (var i = 0; i < list.length; i++) {
            /* The count the site's own card names comes with the label, so he
             * can see what a season holds before opening it. */
            var text = list[i].label || list[i].title || ('الموسم ' + (i + 1));
            if (list[i].count) { text += ' · ' + list[i].count; }
            var chip = el('button', 'season-chip' + (i === state.series.seasonIndex ? ' current' : ''), text);
            chip.setAttribute('data-payload', JSON.stringify({
                kind: 'season', index: i, slug: list[i].slug, title: list[i].title
            }));
            wrap.appendChild(chip);
        }
    }

    function selectSeason(i) {
        var list = state.series.seasons || [];
        if (typeof i !== 'number' || i < 0 || i >= list.length) { return; }
        var target = list[i];
        state.series.seasonIndex = i;
        renderSeasons();
        if (target.slug === state.series.slug && state.series.episodes.length) {
            paintFocus();
            return;
        }
        setSeriesStatus('جاري تحميل ' + (target.title || target.label) + '…');
        showOverlay('جاري تحميل الحلقات…', null);
        loadSeason(target.slug, target.title, false, i);
    }

    function hasEpisode(episodes, num) {
        if (!num) { return false; }
        for (var i = 0; i < (episodes || []).length; i++) {
            if (episodes[i].num === num) { return true; }
        }
        return false;
    }

    function updateWatchButton() {
        if (!els.seriesWatch) { return; }
        var num = state.series.watchNum || 0;
        els.seriesWatch.textContent = num ? 'شاهد الآن · الحلقة ' + num : 'شاهد الآن';
    }

    /* شاهد الآن: the episode the card asked for, else the newest one, always
     * from the grid he is looking at - never a bare player for the series. */
    function watchEpisode() {
        var eps = state.series.episodes || [];
        if (!eps.length) { return; }
        var num = state.series.watchNum || 0;
        var ep = null;
        for (var i = 0; i < eps.length; i++) {
            if (eps[i].num === num) { ep = eps[i]; }
        }
        if (!ep) { ep = eps[eps.length - 1]; }
        openEpisode({ slug: ep.slug, num: ep.num, url: ep.url, title: ep.title });
    }

    /* كل الحلقات from the player: back to this series' grid, the episode he
     * was watching marked and under the ring. */
    function backToEpisodes() {
        Player.stop();
        closeFrame();
        if (!state.series.episodes.length) { return goHome(); }
        showScreen('series');
        renderSeries(state.series.episodes);
        renderSeasons();
        var rows = buildSeriesFocusRows();
        var at = episodeRowIndex(rows, state.series.markNum);
        setFocusRows(rows, at === -1 ? 0 : at);
        if (at > 0) {
            var col = episodeColumn(rows[at], state.series.markNum);
            if (col > -1) { focus.c = col; paintFocus(); }
        }
        setSeriesStatus('الحلقات ' + state.series.episodes.length +
            (state.series.seasons.length > 1 ? ' · المواسم ' + state.series.seasons.length : ''));
    }

    /* The grid is one focus row, so a marked tile is a column in it. */
    function episodeRowIndex(rows, num) {
        if (!num) { return -1; }
        var last = rows.length - 1;
        if (last < 1 || !rows[last] || !rows[last].length) { return -1; }
        return episodeColumn(rows[last], num) === -1 ? -1 : last;
    }

    function episodeColumn(list, num) {
        for (var i = 0; i < (list || []).length; i++) {
            var payload = list[i].getAttribute('data-payload');
            if (!payload) { continue; }
            try {
                if (JSON.parse(payload).num === num) { return i; }
            } catch (e) { /* a tile without a payload */ }
        }
        return -1;
    }

    function renderSeries(episodes) {
        var rows = els.seriesRows;
        clear(rows);
        rows.className = 'rows grid';
        try { rows.scrollTop = 0; } catch (e0) { /* not laid out yet */ }
        var rowNode = el('div', 'row');
        var strip = el('div', 'strip ep-grid');
        strip.style.flexWrap = 'wrap';
        /* the grid grows downwards: it scrolls, it is never clipped */
        strip.style.overflowY = 'visible';
        strip.style.overflowX = 'hidden';

        for (var i = 0; i < episodes.length; i++) {
            var ep = episodes[i];
            var card = el('div', 'ep-card' + (ep.num === state.series.markNum ? ' current' : ''));
            card.setAttribute('data-payload', JSON.stringify({
                kind: 'episode', slug: ep.slug, num: ep.num, url: ep.url, title: ep.title
            }));
            card.appendChild(el('div', 'ep-num', String(ep.num)));
            card.appendChild(el('div', 'ep-name', ep.title || ''));
            strip.appendChild(card);
        }
        rowNode.appendChild(strip);
        rows.appendChild(rowNode);
    }

    /* Which focus row is the season bar, -1 when there is none. */
    function seasonRowIndex(rows) {
        for (var i = 0; i < rows.length - 1; i++) {
            var row = rows[i] || [];
            if (row.length && /season-chip/.test(row[0].className || '')) { return i; }
        }
        return -1;
    }

    function buildSeriesFocusRows() {
        /* row 0 is the series header: شاهد الآن first, then تشخيص - then the
         * season bar when there is more than one season, then the grid */
        var rows = [collectAll('#screen-series [data-action="watch-now"]')
            .concat(collectAll('#screen-series [data-action="diag"]'))];
        var chips = els.seriesSeasons ? els.seriesSeasons.getElementsByClassName('season-chip') : [];
        var chipList = [];
        for (var i = 0; i < chips.length; i++) { chipList.push(chips[i]); }
        if (chipList.length) { rows.push(chipList); }

        var cards = els.seriesRows ? els.seriesRows.getElementsByClassName('ep-card') : [];
        var list = [];
        for (var c = 0; c < cards.length; c++) { list.push(cards[c]); }
        rows.push(list);
        return rows;
    }

    /* ---------- search ---------- */

    /* A phone gets a real text field and its own keyboard; a TV box keeps the
     * remote keypad. Both end in the same runSearch. */
    function applySearchMode() {
        var phone = !!state.phone;
        if (els.searchInput) {
            els.searchInput.className = phone ? 'search-input' : 'search-input hidden';
            if (phone) { els.searchInput.value = state.search.query || ''; }
        }
        if (els.keyboard) { els.keyboard.className = phone ? 'keyboard hidden' : 'keyboard'; }
        if (els.searchEcho) { els.searchEcho.className = phone ? 'search-echo hidden' : 'search-echo'; }
        if (els.searchResults) {
            els.searchResults.className = phone ? 'rows sr-list' : 'rows rows-grid';
        }
    }

    function focusSearchInput() {
        var input = els.searchInput;
        if (!input || typeof input.focus !== 'function') { return; }
        try { input.focus(); } catch (e) { /* not focusable here */ }
        try {
            if (global.AndroidPlayer && typeof AndroidPlayer.showKeyboard === 'function') {
                AndroidPlayer.showKeyboard(true);
            }
        } catch (e2) { /* no shell */ }
    }

    function blurSearch() {
        try {
            if (global.AndroidPlayer && typeof AndroidPlayer.showKeyboard === 'function') {
                AndroidPlayer.showKeyboard(false);
            }
        } catch (e) { /* no shell */ }
        var input = els.searchInput;
        if (input && typeof input.blur === 'function') {
            try { input.blur(); } catch (e2) { /* already gone */ }
        }
    }

    function openSearch() {
        showScreen('search');
        applySearchMode();
        if (els.searchEcho) { els.searchEcho.textContent = state.search.query || ''; }
        renderSearchResults(state.search.items);
        setFocusRows(buildSearchFocusRows(), 1);
        if (state.phone) { focusSearchInput(); }
        dbg(state.phone ? 'search: keyboard' : 'search: keypad');
    }

    /* One result as a row of a vertical list: a thumb, the name, and nothing
     * to read twice. A finger taps the row; the remote rings it. */
    function searchRowNode(item) {
        var row = el('div', 'sr-row');
        row.setAttribute('data-payload', JSON.stringify({
            kind: 'series', slug: item.slug, url: item.url, title: item.title
        }));
        row.appendChild(posterNode(item));
        var label = el('div', 'sr-label');
        label.appendChild(el('div', 'sr-title', item.title || ''));
        if (item.sub) { label.appendChild(el('div', 'sr-sub', item.sub)); }
        row.appendChild(label);
        return row;
    }

    function showResults(html, q, info) {
        var res = P.parseSearch(html, q);
        state.search.items = res.items;
        hideOverlay();
        applySearchMode();
        renderSearchResults(res.items);
        setFocusRows(buildSearchFocusRows(), 1);
        if (!res.items.length) { setStatus('ما لقيناش نتائج — بدل الكتابة', true); }
        else { setStatus(''); }
        var line = 'search ' + res.items.length + ' results for ' + q;
        if (info && info.path) { line += ' · ' + info.path + ' ' + info.status; }
        if (info && info.stages && info.stages.length) {
            line += ' · <challenge> ' + info.stages.join(' ');
        }
        dbg(line);
    }

    function renderKeyboard() {
        var kb = els.keyboard;
        clear(kb);
        for (var r = 0; r < ARABIC_ROWS.length; r++) {
            for (var c = 0; c < ARABIC_ROWS[r].length; c++) {
                var ch = ARABIC_ROWS[r][c];
                var key = el('button', 'key', ch === ' ' ? '␣' : ch);
                key.setAttribute('data-action', 'key');
                key.setAttribute('data-key', ch);
                kb.appendChild(key);
            }
        }
        var back = el('button', 'key wide', '⌫');
        back.setAttribute('data-action', 'key');
        back.setAttribute('data-key', 'del');
        kb.appendChild(back);

        var go = el('button', 'key wide', 'بحث');
        go.setAttribute('data-action', 'search-run');
        kb.appendChild(go);
    }

    function pressKey(ch) {
        var q = state.search.query;
        if (ch === 'del') { q = q.substring(0, q.length - 1); }
        else if (ch) { q += ch; }
        state.search.query = q;
        els.searchEcho.textContent = q;
        paintFocus();
    }

    function clearSearchText() {
        state.search.query = '';
        if (els.searchEcho) { els.searchEcho.textContent = ''; }
        if (els.searchInput) { els.searchInput.value = ''; }
    }

    /* Search, the way the site's own form asks it.
     *
     * The query goes to the site's own search URL and the page comes back as a
     * DOCUMENT: on the phone the bridge WebView navigates there itself, which
     * is what a typed address or a submitted form does, and the finished page
     * is read back. It is never asked for as a script's request - that shape
     * is what the site's wall refuses on his IP (his diagnostics, 15 Dec: home
     * 200 through the same bridge, search blocked).
     *
     * The URL asked for is printed first (`search-url …`), then the stages the
     * request went through (`<challenge> …`), so one photo names both. A search
     * that still fails at 12 s says `search: nav timeout` and opens the site's
     * own search page rather than leaving him on a wall. */
    var SEARCH_TIMEOUT = 12000;

    function runSearch() {
        var q = state.search.query;
        if (!q) { return; }
        var url = P.searchUrl(q);
        var viaBridge = (typeof Net.canDoc === 'function') ? Net.canDoc() : false;
        setStatus('');
        showOverlay('جاري البحث…', null);
        dbg('search-url ' + url);

        Net.get(url, function (err, html, status, path, info) {
            if (!err) { return showResults(html, q, info); }

            /* Where it stopped, in the words a photo can carry. */
            var stages = (err.stages || []).concat((info && info.stages) || []);
            var line = (err.path === 'nav' || viaBridge)
                ? (err.status === 0 || !err.status ? 'search: nav timeout' : 'search: nav ' + err.kind)
                : 'search: ' + err.kind;
            if (stages.length) { line += ' · <challenge> ' + stages.join(' '); }

            /* Still refused: the site's own search page, whole, instead of a
             * wall. */
            hideOverlay();
            openFrame(url);
            setStatus('الموقع حجب الطلب — فتحنا بحث الموقع', true);
            dbg(line + ' → site search', true);
        }, {
            mode: 'doc',
            /* One ask on the phone: the navigation is the whole request, and a
             * second one would only be a second chance for the wall. A shell
             * with no bridge keeps its two retries. */
            retries: viaBridge ? 0 : 2,
            timeout: SEARCH_TIMEOUT,
            retryDelays: [800, 1600],
            onRetry: function (kind, attempt) {
                showOverlay('جاري البحث… محاولة ' + (attempt + 1), null);
                dbg('search: ' + kind + ' → retry ' + attempt, true);
            }
        });
    }

    function renderSearchResults(items) {
        var rows = els.searchResults;
        clear(rows);
        if (!items || !items.length) { return; }
        if (state.phone) {
            for (var n = 0; n < items.length; n++) { rows.appendChild(searchRowNode(items[n])); }
            flushPosters();
            return;
        }
        var rowNode = el('div', 'row');
        var strip = el('div', 'strip');
        for (var i = 0; i < items.length; i++) {
            strip.appendChild(cardNode(items[i]));
        }
        rowNode.appendChild(strip);
        rows.appendChild(rowNode);
        flushPosters();
    }

    function buildSearchFocusRows() {
        var rows = [];
        var top = collectAll('#screen-search [data-action="search-run"]')
            .concat(collectAll('#screen-search [data-action="site-search"]'))
            .concat(collectAll('#screen-search [data-action="clear"]'));
        rows.push(top);

        /* The phone's results are a list: up and down walks it, one row at a
         * time, so a D-pad still works when the phone is docked to a TV box. */
        if (state.phone) {
            var listed = els.searchResults ? els.searchResults.getElementsByClassName('sr-row') : [];
            for (var k = 0; k < listed.length; k++) { rows.push([listed[k]]); }
            return rows;
        }

        var kb = els.keyboard ? els.keyboard.getElementsByClassName('key') : [];
        var keys = [];
        for (var i = 0; i < kb.length; i++) { keys.push(kb[i]); }
        rows.push(keys);

        var results = els.searchResults ? els.searchResults.getElementsByClassName('card') : [];
        if (results.length) {
            var list = [];
            for (var j = 0; j < results.length; j++) { list.push(results[j]); }
            rows.push(list);
        }
        return rows;
    }

    function openSiteSearch() {
        var url = P.searchUrl(state.search.query || '');
        openFrame(url);
    }

    function openFrame(url) {
        els.siteFrame.setAttribute('src', url);
        els.iframeWrap.className = 'iframe-wrap active';
        dbg('site frame: ' + url);
    }

    function closeFrame() {
        if (!els.iframeWrap) { return; }
        els.iframeWrap.className = 'iframe-wrap';
        els.siteFrame.setAttribute('src', 'about:blank');
    }

    /* ---------- player ---------- */

    function openEpisode(payload) {
        if (state.screen !== 'player' && state.screen !== 'series') {
            state.series = { slug: payload.slug, title: '', episodes: [], from: state.screen };
        }
        state.player.title = payload.title || ('الحلقة ' + payload.num);
        if (payload.slug === state.series.slug) { state.series.markNum = payload.num; }
        showScreen('player');
        els.playerTitle.textContent = (state.series.title ? state.series.title + ' · ' : '') +
            (payload.title || ('الحلقة ' + payload.num));
        els.playerHint.textContent = 'جاري البحث على رابط المشاهدة…';

        var episodeUrl = payload.url || Net.absolute('/episode/' + payload.slug + '/' + payload.num);
        dbg('episode ' + payload.slug + ' ' + payload.num);

        Net.get(episodeUrl, function (err, html) {
            if (err) {
                playerFailed(err.message);
                dbg('episode: ' + err.kind, true);
                return;
            }

            var playerPage = P.parsePlayerUrl(html);
            var downloads = P.parseDownloads(html);
            var inline = P.parseSources(html);

            dbg('episode: player ' + (playerPage ? 'yes' : 'none') +
                ' | srcs ' + inline.length + ' | dl ' + downloads.length);

            if (!playerPage) {
                /* A page whose player is built by JS carries no address we can
                 * read. The site's own episode page is still a player, so it
                 * becomes the last tier instead of a dead end. */
                return buildTiers(inline, downloads, episodeUrl, 'no player url');
            }

            Net.get(playerPage, function (err2, playerHtml) {
                if (err2) {
                    dbg('player page: ' + err2.kind + ' — site player kept', true);
                    return buildTiers(inline, downloads, playerPage, 'player read ' + err2.kind);
                }
                buildTiers(inline.concat(P.parseSources(playerHtml)), downloads, playerPage, '');
            }, { retry: true, retryDelay: 1200 });
        });
    }

    /* The tiers, in one place and in a fixed order:
     *
     *   1. the episode player's own sources on video.vid3rb.com, best quality
     *      first (a premium entry with no src is a label, and the parser drops
     *      it; a source with no token= answers an image and is dropped too);
     *   2. the site's /download/ files, H.264 before HEVC at the same height;
     *   3. the site's own player in an iframe, unchanged.
     *
     * Nothing here is first-response-wins: the episode page and the player
     * page are both in hand before the list is built, so a slow player page
     * can no longer lose to a download link that was already on the page. */
    function tierEntries(sources, downloads, iframeUrl, skips) {
        var useExo = Player.hasExo();
        var entries = [];
        var seen = {};
        var i;

        function skip(reason) {
            if (skips) { skips.push(reason); }
        }

        function add(tier, url, label, kind) {
            if (!url) { return; }
            var key = tier + ' ' + url;
            if (seen[key]) { return; }
            seen[key] = true;
            entries.push({ tier: tier, url: url, label: label || '', kind: kind || '' });
        }

        for (i = 0; i < (sources || []).length; i++) {
            var s = sources[i];
            if (!s || !s.url) { continue; }
            /* video.vid3rb.com signs every real source: without token= the
             * host answers an image/jpeg, and Media3 sits on it forever. His
             * diagnostics caught three of those at the top of the ladder. */
            if (P.signedSource(s.url) && !P.hasToken(s.url)) {
                skip('no token');
                continue;
            }
            if (useExo) { add('exo', s.url, s.label, 'source'); }
            add('avplay', s.url, s.label, 'source');
            add('html5', s.url, s.label, 'source');
        }

        var ordered = (downloads || []).slice().sort(function (a, b) {
            if (b.height !== a.height) { return b.height - a.height; }
            return (a.hevc ? 1 : 0) - (b.hevc ? 1 : 0);
        }).slice(0, 3);

        for (i = 0; i < ordered.length; i++) {
            var d = ordered[i];
            if (useExo) { add('exo', d.url, d.quality || d.label, 'download'); }
            add('avplay', d.url, d.quality || d.label, 'download');
            add('html5', d.url, d.quality || d.label, 'download');
        }

        if (iframeUrl) { add('iframe', iframeUrl, 'site player', 'site'); }

        return entries;
    }

    function buildTiers(sources, downloads, iframeUrl, note) {
        var skips = [];
        var entries = tierEntries(sources, downloads, iframeUrl, skips);
        var summary = [];
        var count = {};
        var i;

        var skipped = '';
        if (skips.length) {
            var tally = {};
            var parts = [];
            for (i = 0; i < skips.length; i++) { tally[skips[i]] = (tally[skips[i]] || 0) + 1; }
            for (var reason in tally) {
                if (Object.prototype.hasOwnProperty.call(tally, reason)) {
                    parts.push('skip ' + reason + (tally[reason] > 1 ? ' ×' + tally[reason] : ''));
                    dbg('skip: ' + reason + (tally[reason] > 1 ? ' ×' + tally[reason] : ''));
                }
            }
            skipped = ' · ' + parts.join(' · ');
        }

        if (!entries.length) {
            playerFailed('ما لقيناش رابط نشغلو بيه هاد الحلقة');
            dbg('episode: no tier' + (note ? ' (' + note + ')' : ''), true);
            return;
        }

        for (i = 0; i < entries.length; i++) {
            count[entries[i].tier] = (count[entries[i].tier] || 0) + 1;
        }
        for (var k in count) {
            if (Object.prototype.hasOwnProperty.call(count, k)) { summary.push(k + '×' + count[k]); }
        }
        dbg('tiers ' + summary.join(' ') + skipped + (note ? ' · ' + note : ''));
        runPlayback(entries, entries[0].url);
    }

    function runPlayback(entries, mainUrl) {
        state.player.entries = entries.slice();
        if (!entries.length) {
            playerFailed('ما لقيناش رابط نشغلو بيه هاد الحلقة');
            return;
        }
        els.playerHint.textContent = 'اضغط OK للإيقاف والتشغيل · يمين/يسار تقديم';

        Player.init(els.playerStage, function (text, entry) {
            var url = entry ? entry.url : '';
            dbg('[' + text + '] ' + (entry ? entry.tier : '-') + ' ' + url);
            els.playerHint.textContent = 'الحالة: ' + text;
        });

        Player.playList(entries, function () {
            playerFailed('ما قدرناش نشغلو هاد الحلقة — جرب وحدة أخرى');
        });

        if (mainUrl) { dbg('resolved: ' + mainUrl); }
    }

    function playerFailed(message) {
        els.playerHint.textContent = message;
        showOverlay(message, function () {
            if (state.screen === 'player') { goBack(); }
        });
        dbg('player failed: ' + message, true);
    }

    /* ---------- diagnostics ---------- */

    /* One tap runs every check the app can run on its own and prints one line
     * per step into a pane he can photograph: the site pages, the player page,
     * every tier with its HEAD status, an ExoPlayer attempt, and the build and
     * device it all came from. The runner is js/diag.js; this is only the
     * screen around it. */
    function openDiag() {
        if (!global.Diag) { return; }
        Player.stop();
        closeFrame();
        showScreen('diag');
        if (els.diagOut) { els.diagOut.textContent = ''; }
        setDiagHint('جاري التشخيص…');
        setFocusRows([collectAll('#screen-diag [data-action]')], 0);
        dbg('diag running');

        global.Diag.start({
            onLine: function (line, text) {
                if (!els.diagOut) { return; }
                els.diagOut.textContent = text;
                try { els.diagOut.scrollTop = els.diagOut.scrollHeight; } catch (e) { /* not laid out */ }
            },
            onDone: function () {
                setDiagHint('خلص. اضغط نسخ وابعت الصورة، ولا خد الملف من الهاتف.');
                dbg('diag done');
            }
        });
    }

    function setDiagHint(text) {
        if (els.diagHint) { els.diagHint.textContent = text || ''; }
    }

    function copyDiag() {
        var text = (global.Diag && global.Diag.lastText()) ||
            (els.diagOut ? els.diagOut.textContent : '');
        if (!text) {
            setDiagHint('ما كاين والو باش يتنسخ — دير التشخيص أولا');
            return;
        }
        var ok = global.Diag ? global.Diag.copy(text) : false;
        setDiagHint(ok ? 'تنسخ. الصقه في المحادثة.' : 'ما قدرناش ننسخ — صورت الشاشة كافية');
    }

    function closeDiag() {
        goHome();
    }

    /* ---------- back ---------- */

    function goBack() {
        var now = Date.now();
        if (closing.last && now - closing.last < 350) { return; }
        closing.last = now;

        if (els.iframeWrap && els.iframeWrap.className.indexOf('active') !== -1) {
            closeFrame();
            return;
        }
        if (state.overlay.open) {
            hideOverlay();
            return;
        }
        if (state.screen === 'player') {
            Player.stop();
            if (state.series.episodes.length) {
                showScreen('series');
                setFocusRows(buildSeriesFocusRows(), 0);
            } else {
                goHome();
            }
            return;
        }
        if (state.screen === 'diag') { return goHome(); }
        if (state.screen === 'series') { return goHome(); }
        if (state.screen === 'search') { return goHome(); }
        if (state.screen === 'home') {
            if (typeof AndroidPlayer !== 'undefined' && AndroidPlayer && AndroidPlayer.exitApp) {
                try { AndroidPlayer.exitApp(); return; } catch (e) { /* not the Android shell */ }
            }
            if (typeof tizen !== 'undefined' && tizen.application) {
                try { tizen.application.getCurrentApplication().exit(); return; } catch (e2) { /* not a TV */ }
            }
            dbg('exit');
        }
    }

    /* ---------- keys ---------- */

    function onKeyDown(event) {
        var code = event.keyCode;

        /* A phone runs the search with the keyboard's own search key. */
        if (state.screen === 'search' && state.phone && code === KEY.ENTER) {
            runSearch();
            event.preventDefault();
            return;
        }

        if (state.screen === 'player' && !state.overlay.open) {
            if (code === KEY.ENTER || code === KEY.PLAY || code === KEY.MEDIA_PLAY_PAUSE) {
                Player.toggle();
                event.preventDefault();
                return;
            }
            if (code === KEY.LEFT) { Player.seek(-10); event.preventDefault(); return; }
            if (code === KEY.RIGHT) { Player.seek(10); event.preventDefault(); return; }
            if (code === KEY.PAUSE) { Player.toggle(); event.preventDefault(); return; }
            if (code === KEY.BACK || code === KEY.BACK2) { goBack(); event.preventDefault(); return; }
            if (code === KEY.UP || code === KEY.DOWN) { event.preventDefault(); return; }
        }

        switch (code) {
        case KEY.LEFT: move(0, -1); break;
        case KEY.RIGHT: move(0, 1); break;
        case KEY.UP: move(-1, 0); break;
        case KEY.DOWN: move(1, 0); break;
        case KEY.ENTER: activate(); break;
        case KEY.BACK:
        case KEY.BACK2: goBack(); break;
        default: return;
        }
        event.preventDefault();
    }

    function registerTvKeys() {
        if (typeof tizen === 'undefined' || !tizen.tvinputdevice) { return; }
        var keys = ['MediaPlayPause', 'MediaPlay', 'MediaPause', 'MediaStop', 'MediaRewind', 'MediaFastForward'];
        for (var i = 0; i < keys.length; i++) {
            try { tizen.tvinputdevice.registerKey(keys[i]); } catch (e) { /* already registered */ }
        }
    }

    /* ---------- boot ---------- */

    function boot() {
        els = {
            dbg: $('dbg'),
            homeRows: $('home-rows'),
            homeStatus: $('home-status'),
            seriesRows: $('series-rows'),
            seriesTitle: $('series-title'),
            searchEcho: $('search-echo'),
            keyboard: $('keyboard'),
            searchResults: $('search-results'),
            seriesSeasons: $('series-seasons'),
            seriesStatus: $('series-status'),
            playerStage: $('player-stage'),
            playerTitle: $('player-title'),
            playerHint: $('player-hint'),
            overlay: $('overlay'),
            overlayText: $('overlay-text'),
            overlayBtn: $('overlay-btn'),
            iframeWrap: $('iframe-wrap'),
            siteFrame: $('site-frame'),
            diagOut: $('diag-out'),
            diagHint: $('diag-hint'),
            seriesWatch: $('series-watch'),
            playerAll: $('player-all'),
            searchInput: $('search-input')
        };

        /* Which model this build runs on: the shell knows whether it is a
         * phone or a TV box, and answers device() = 'phone' | 'tv'. */
        try {
            if (global.AndroidPlayer && typeof AndroidPlayer.device === 'function') {
                state.phone = String(AndroidPlayer.device()).indexOf('phone') === 0;
            }
        } catch (e0) { state.phone = false; }

        /* The phone's own keyboard: every keystroke is the query, and the
         * keyboard's search key runs it. */
        if (els.searchInput && els.searchInput.addEventListener) {
            els.searchInput.addEventListener('input', function () {
                state.search.query = els.searchInput.value || '';
            }, false);
            els.searchInput.addEventListener('keydown', function (ev) {
                if (!ev) { return; }
                if (ev.keyCode === 13) {
                    if (ev.preventDefault) { ev.preventDefault(); }
                    runSearch();
                }
            }, false);
        }
        applySearchMode();

        /* The episode grid of a long series is taller than the screen: it
         * scrolls inside its own box, for a finger and for a remote alike,
         * instead of being clipped by the rows container. */
        if (els.seriesRows && els.seriesRows.style) {
            els.seriesRows.style.overflowY = 'auto';
            els.seriesRows.style.webkitOverflowScrolling = 'touch';
        }

        /* قائمتي from the cache: the row is drawn with the first render, not
         * after six pages of the site. */
        var savedMine = mineFromStore();
        if (savedMine) {
            mine.cards = savedMine.cards;
            mine.at = savedMine.at;
            mine.tried = true;
        }

        renderKeyboard();
        registerTvKeys();
        document.addEventListener('keydown', onKeyDown, false);

        /* The Android shell turns its D-pad and media keys into these two
         * calls: __a3key is one key press, __a3back is the hardware back
         * button and answers 'exit' when the page is already at home. */
        if (typeof AndroidPlayer !== 'undefined' && AndroidPlayer) {
            global.__a3key = function (code) {
                onKeyDown({ keyCode: code, preventDefault: function () { } });
                return 'ok';
            };
            global.__a3back = function () {
                var wasHome = state.screen === 'home' && !state.overlay.open &&
                    !(els.iframeWrap && els.iframeWrap.className.indexOf('active') !== -1);
                goBack();
                return wasHome ? 'exit' : 'handled';
            };
        }

        loadHome(false);
    }

    var App = {
        boot: boot,
        state: state,
        focus: focus,
        keys: KEY,
        /* the one tier builder, used by playback and by the diagnostics
         * screen, so the reported ladder is the ladder that plays */
        tierEntries: tierEntries,
        /* exported for the headless tests: nothing here touches the network */
        _test: {
            setElements: function (map) { els = map; },
            showScreen: showScreen,
            setFocusRows: setFocusRows,
            move: move,
            activate: activate,
            buildHomeFocusRows: buildHomeFocusRows,
            pressKey: pressKey,
            goBack: goBack,
            loadHome: loadHome,
            openSeries: openSeries,
            selectSeason: selectSeason,
            loadSeason: loadSeason,
            runSearch: runSearch,
            loadMine: loadMine,
            mine: mine,
            openEpisode: openEpisode,
            openDiag: openDiag,
            copyDiag: copyDiag,
            tierEntries: tierEntries
        }
    };

    global.App = App;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = App;
    }

    if (typeof document !== 'undefined' && document.addEventListener && !global.__ANIME3RB_TV_TEST__) {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', boot, false);
        } else {
            boot();
        }
    }
}(typeof window !== 'undefined' ? window : this));
