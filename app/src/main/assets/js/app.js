/* app.js - screens, focus, and the route from a home card to a picture.
 *
 * Remote only: arrows move a focus ring, Enter activates, Back (10009) goes
 * one screen up and leaves the app from home. Nothing on the page ever takes
 * text input focus, so the TV never opens its own keyboard.
 *
 * On Android the shell forwards its keys into __a3key, its back button into
 * __a3back, and playback to the AndroidPlayer bridge (see player.js). */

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
        series: { slug: '', title: '', episodes: [], seasons: [], seasonIndex: 0, from: 'home' },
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
        case 'search-run': return runSearch();
        case 'back-home': return goHome();
        default: return;
        }
    }

    function handlePayload(payload) {
        if (!payload) { return; }
        if (payload.kind === 'episode') { return openEpisode(payload); }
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
            dbg('home ' + sections.length + ' rows / ' + countItems(sections) + ' items');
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
        state.series = {
            slug: payload.slug,
            title: payload.title || payload.slug,
            episodes: [],
            seasons: [],
            seasonIndex: 0,
            from: state.screen
        };
        showScreen('series');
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
        setSeriesStatus(episodes.length + ' حلقة' +
            (state.series.seasons.length > 1 ? ' · ' + state.series.seasons.length + ' مواسم' : ''));

        var rows = buildSeriesFocusRows();
        var grid = rows.length - 1;
        var startRow = (rows[grid] && rows[grid].length) ? grid : 0;
        var chipRow = seasonRowIndex(rows);
        if (chipRow !== -1 && keepChip !== null && keepChip !== undefined) { startRow = chipRow; }
        setFocusRows(rows, startRow);
        if (startRow === chipRow && chipRow !== -1 && keepChip !== null && keepChip !== undefined) {
            focus.c = Math.min(keepChip, rows[chipRow].length - 1);
            paintFocus();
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
            var chip = el('button', 'season-chip' + (i === state.series.seasonIndex ? ' current' : ''),
                list[i].label || list[i].title || ('الموسم ' + (i + 1)));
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
            var card = el('div', 'ep-card');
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
        /* row 0 is the series header (where تشخيص sits), then the season bar
         * when there is more than one season, then the episode grid */
        var rows = [collectAll('#screen-series [data-action="diag"]')];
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

    function openSearch() {
        showScreen('search');
        els.searchEcho.textContent = state.search.query || '';
        renderSearchResults(state.search.items);
        setFocusRows(buildSearchFocusRows(), 1);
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
        els.searchEcho.textContent = '';
    }

    function runSearch() {
        var q = state.search.query;
        if (!q) { return; }
        setStatus('');
        showOverlay('جاري البحث…', null);
        dbg('search… ' + q);
        Net.get(P.searchUrl(q), function (err, html) {
            if (err) {
                /* The site refused its search route to this request while it
                 * still serves the same page to a browser navigation: open it
                 * the way a browser asks for it (a real page load, which also
                 * sets the cookies the next search asks with) instead of
                 * leaving him on the wall. */
                hideOverlay();
                openFrame(P.searchUrl(q));
                setStatus('الموقع حجب البحث — فتحنا بحث الموقع', true);
                dbg('search: ' + err.kind + ' → site search', true);
                return;
            }
            var res = P.parseSearch(html, q);
            state.search.items = res.items;
            hideOverlay();
            renderSearchResults(res.items);
            setFocusRows(buildSearchFocusRows(), 1);
            dbg('search ' + res.items.length + ' results for ' + q);
        }, {
            /* every blocked attempt says so while it is being retried, so a
             * photo of the screen shows the block was real and not imagined */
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
        var top = collectAll('#screen-search [data-action="site-search"]')
            .concat(collectAll('#screen-search [data-action="clear"]'));
        rows.push(top);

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
     *      it);
     *   2. the site's /download/ files, H.264 before HEVC at the same height;
     *   3. the site's own player in an iframe, unchanged.
     *
     * Nothing here is first-response-wins: the episode page and the player
     * page are both in hand before the list is built, so a slow player page
     * can no longer lose to a download link that was already on the page. */
    function tierEntries(sources, downloads, iframeUrl) {
        var useExo = Player.hasExo();
        var entries = [];
        var seen = {};
        var i;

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
        var entries = tierEntries(sources, downloads, iframeUrl);
        var summary = [];
        var count = {};
        var i;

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
        dbg('tiers ' + summary.join(' ') + (note ? ' · ' + note : ''));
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
            diagHint: $('diag-hint')
        };

        /* The episode grid of a long series is taller than the screen: it
         * scrolls inside its own box, for a finger and for a remote alike,
         * instead of being clipped by the rows container. */
        if (els.seriesRows && els.seriesRows.style) {
            els.seriesRows.style.overflowY = 'auto';
            els.seriesRows.style.webkitOverflowScrolling = 'touch';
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
