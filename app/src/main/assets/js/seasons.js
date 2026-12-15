/* seasons.js - what a "season" is on anime3rb, and where an episode list ends.
 *
 * The site does not model seasons as one page with a season selector. A season
 * is a title of its own, on its own /titles/<slug>, and the page links its
 * siblings in the 'أعمال ذات صلة' block. Read live on 15 Dec 2026:
 *
 *   /titles/shingeki-no-kyojin           25 episodes (season 1), and related
 *       works naming "Shingeki no Kyojin Season 2", "Season 3",
 *       "Season 3 Part 2", "The Final Season", "The Final Season Part 2"
 *       beside its movies, its OVAs and its spin-offs;
 *   /titles/shingeki-no-kyojin-season-2  that season's own 12 episodes;
 *   /titles/naruto                       all 220 episodes on one page, no
 *       pagination; Naruto: Shippuuden is its own title and its season 2.
 *
 * So a season is found by name inside the related block - or, when that block
 * names none, by one search of the title's base name - and never by a
 * parameter. A long episode list needs no paging today (naruto: 220 on one
 * page, One Piece: 1180), but a page that ever grows a 'المزيد' link is
 * followed to its end all the same.
 *
 * The HTML readers this shares with parse.js (clean, attr, classify,
 * absolute) are that file's, read from window.Parse when called, so the two
 * files stay one description of the site.
 */

(function (scope) {
    'use strict';

    /* window.Parse in the app; node's global under the headless tests, where
     * the two files are loaded as modules. */
    function P() {
        if (scope && scope.Parse) { return scope.Parse; }
        if (typeof global !== 'undefined' && global && global.Parse) { return global.Parse; }
        return null;
    }

    function escapeRe(s) {
        return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    /* The first heading that starts with this text: the related block's own
     * heading carries a count ('أعمال ذات صلة (17)'), so it is read as a
     * prefix, not as a whole. */
    function headingAt(html, text) {
        var m = new RegExp('>\\s*' + escapeRe(text)).exec(html || '');
        return m ? m.index : -1;
    }

    function sectionFrom(html, startText, endTexts) {
        var src = String(html || '');
        var at = headingAt(src, startText);
        if (at === -1) { return ''; }
        var end = src.length;
        for (var i = 0; i < (endTexts || []).length; i++) {
            var to = src.indexOf(endTexts[i], at + 1);
            if (to !== -1 && to < end) { end = to; }
        }
        return src.substring(at, end);
    }

    /* A poster's alt text, which on this site is the card's name. */
    function altFrom(chunk) {
        var tags = String(chunk || '').match(/<img\b[^>]*>/gi) || [];
        for (var i = 0; i < tags.length; i++) {
            var alt = P().attr(tags[i], 'alt');
            if (alt) { return alt; }
        }
        return '';
    }

    /* A card's own name. The related cards carry the poster, the genres, the
     * season, the rating and a synopsis in the same anchor, so the plain text
     * of the card is not a title; the poster's alt or the first heading is. */
    function cardTitle(inner) {
        var alt = altFrom(inner);
        if (alt) { return alt; }
        var m = /<(h1|h2|h3|h4|h5|strong|b)\b[^>]*>([\s\S]*?)<\/\1>/i.exec(inner || '');
        if (m) {
            var t = P().clean(m[2]);
            if (t) { return t; }
        }
        var text = P().clean(String(inner || '').replace(/<img\b[^>]*>/gi, ' '));
        var cut = text.search(/التقييم|حلقة|حلقات|شتاء|صيف|خريف|ربيع|إضافة للقائمة/);
        if (cut > 0) { text = text.substring(0, cut); }
        return text.replace(/[\s·|–—-]+$/, '').trim();
    }

    /* Every title the 'أعمال ذات صلة' block links, with its own name and the
     * text of its card: the card carries the release season ('شتاء 2007') and
     * the episode count ('500 حلقات'), which is what tells a season of a long
     * run from a one-off movie and what puts the seasons in order. */
    function parseRelated(html) {
        var chunk = sectionFrom(html, 'أعمال ذات صلة', ['أنميات مشابهة', 'حمل التعليقات']);
        var out = [];
        if (!chunk) { return out; }
        var seen = {};
        var re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
        var m;
        while ((m = re.exec(chunk)) !== null) {
            var info = P().classify(P().attr('<a' + m[1] + '>', 'href'));
            if (!info || info.kind !== 'series') { continue; }
            if (seen[info.slug]) { continue; }
            seen[info.slug] = true;
            out.push({
                slug: info.slug,
                url: info.url,
                title: cardTitle(m[2] || ''),
                info: P().clean(m[2] || '')
            });
        }
        return out;
    }

    var ARABIC_ORDINALS = {
        'الاول': 1, 'الأول': 1, 'الثاني': 2, 'الثانى': 2, 'الثالث': 3, 'الرابع': 4,
        'الخامس': 5, 'السادس': 6, 'السابع': 7, 'الثامن': 8, 'التاسع': 9, 'العاشر': 10
    };

    /* The site also names a season with a word: 'Haikyuu!! Second Season'. */
    var ENGLISH_ORDINALS = {
        'first': 1, 'second': 2, 'third': 3, 'fourth': 4, 'fifth': 5,
        'sixth': 6, 'seventh': 7, 'eighth': 8, 'ninth': 9, 'tenth': 10
    };

    /* The forms this site puts after a name, anchored at its end, so
     * "Shingeki no Kyojin Season 2 Movie: Kakusei no Houkou" is a movie and
     * not a season: */
    var SEASON_FORMS = [
        { re: /(?:^|[\s:·\-–—])season\s*(\d+)(?:\s*part\s*(\d+))?\s*$/i, season: 1, part: 2 },
        { re: /(?:^|[\s:·\-–—])(\d+)(?:st|nd|rd|th)\s+season\s*$/i, season: 1 },
        { re: /(?:^|[\s:·\-–—])(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\s+season\s*$/i, word: 1 },
        { re: /(?:^|[\s:·\-–—])(?:the\s+)?final\s+season(?:\s*part\s*(\d+))?\s*$/i, final: true, part: 1 },
        { re: /(?:^|[\s:·\-–—])part\s*(\d+)\s*$/i, part: 1 },
        { re: /(?:^|[\s:·\-–—])cour\s*(\d+)\s*$/i, season: 1 },
        { re: /(?:^|[\s:·\-–—])الموسم\s*([^\s]+)\s*$/, ar: 1 },
        { re: /(?:^|[\s:·\-–—])الجزء\s*([^\s]+)\s*$/, ar: 1 }
    ];

    function normKey(s) {
        return String(s || '').toLowerCase()
            .replace(/[^0-9a-z\u0600-\u06FF]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    /* Where a title sits in its own family: 'Shingeki no Kyojin Season 3
     * Part 2' -> root 'Shingeki no Kyojin', order 302. Null when the title
     * carries no season at all. */
    function seasonInfo(title) {
        var t = String(title || '').replace(/[\s.:·\-–—]+$/, '').trim();
        if (!t) { return null; }
        for (var i = 0; i < SEASON_FORMS.length; i++) {
            var form = SEASON_FORMS[i];
            var m = form.re.exec(t);
            if (!m) { continue; }
            var root = t.substring(0, m.index).replace(/[\s:·\-–—]+$/, '').trim();
            if (!root) { continue; }
            var season = 0;
            var part = 0;
            if (form.final) {
                season = 50;   /* after every numbered season */
                part = m[form.part] ? parseInt(m[form.part], 10) : 0;
            } else if (form.word) {
                season = ENGLISH_ORDINALS[String(m[form.word] || '').toLowerCase()] || 1;
            } else if (form.ar) {
                var word = m[form.ar] || '';
                season = ARABIC_ORDINALS[word] || parseInt(word, 10) || 1;
            } else {
                season = form.season ? parseInt(m[form.season], 10) : 0;
                part = form.part ? parseInt(m[form.part] || '0', 10) : 0;
                if (!season) { season = 1; }
            }
            return {
                key: normKey(root),
                root: root,
                label: P().clean(t.substring(m.index).replace(/^[\s:·\-–—]+/, '')),
                order: season * 100 + part,
                season: season,
                part: part
            };
        }
        return null;
    }

    /* A candidate card's own name, as a search result prints it: the genres,
     * the season tag, the rating and the synopsis come off the end. */
    function cleanName(text) {
        var t = P().clean(String(text || ''));
        var cut = t.search(/التقييم|حلقة|حلقات|شتاء|صيف|خريف|ربيع|إضافة للقائمة/);
        if (cut > 0) { t = t.substring(0, cut); }
        return t.replace(/[\s·|–—-]+$/, '').trim();
    }

    /* The base name to search for when the related block names no season: the
     * title with its season form taken off ('Naruto Season 2' -> 'Naruto'). */
    function searchName(title) {
        var info = seasonInfo(String(title || ''));
        return info ? info.root : String(title || '').trim();
    }

    /* What is NOT a season of anything: the site links a series' movies, OVAs,
     * specials and recaps beside its seasons, and the related block is a mix
     * of them. */
    var NOT_A_SEASON = /(?:\bmovie\b|\bova\b|\boad\b|\bfilm\b|\bspecial\b|\bspecials\b|\brecap\b|\bpicture drama\b|\bpilot\b|فيلم|أوفا|اوفا|خاصة|ملخص|مراجعة)/i;

    /* The year a card names ('شتاء 2007', '2016'), 0 when it names none. */
    function yearFrom(text) {
        var m = /(?:^|[^\d])((?:19|20)\d{2})(?!\d)/.exec(String(text || ''));
        return m ? parseInt(m[1], 10) : 0;
    }

    /* '500 حلقات', '13 حلقة', 'حلقة واحدة' -> 500, 13, 1; 0 when unnamed. */
    function countFrom(text) {
        var t = String(text || '');
        if (/حلقة\s*واحدة/.test(t)) { return 1; }
        var m = /(\d{1,4})\s*(?:حلقة|حلقات)/.exec(t);
        return m ? parseInt(m[1], 10) : 0;
    }

    /* The year on a series page's own info table ('إصدار: خريف 2002'). */
    function pageYear(html) {
        var m = /إصدار[\s\S]{0,160}?((?:19|20)\d{2})/.exec(String(html || ''));
        return m ? parseInt(m[1], 10) : 0;
    }

    /* Two names of one family: the same name, or one a word-for-word prefix of
     * the other - 'Naruto' and 'Naruto: Shippuuden', 'Haikyuu!!' and
     * 'Haikyuu!! To the Top Part 2'. 'Boruto: Naruto Next Generations' is
     * neither, which is why Boruto is not a season of Naruto. */
    function sameRoot(a, b) {
        if (!a || !b) { return false; }
        if (a === b) { return true; }
        return b.indexOf(a + ' ') === 0 || a.indexOf(b + ' ') === 0;
    }

    /* What is left of a title once the family's own name is taken off:
     * 'Naruto: Shippuuden' -> 'Shippuuden'. */
    function subtitle(title, baseTitle) {
        var t = String(title || '');
        var b = String(baseTitle || '');
        if (b && t.toLowerCase().indexOf(b.toLowerCase()) === 0) { t = t.substring(b.length); }
        return P().clean(t.replace(/^[\s:·\-–—,.!]+/, ''));
    }

    /* The series cards on a search results page, each with the name its
     * poster carries: the visible text of a card is the name plus its genres
     * and episode count, so 'Gintama Season 2' would not read as a season. */
    function parseSearchCards(html) {
        var out = [];
        var seen = {};
        var re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
        var m;
        while ((m = re.exec(html || '')) !== null) {
            var info = P().classify(P().attr('<a' + m[1] + '>', 'href'));
            if (!info || info.kind !== 'series') { continue; }
            if (seen[info.slug]) { continue; }
            seen[info.slug] = true;
            var inner = m[2] || '';
            out.push({
                slug: info.slug,
                url: info.url,
                title: altFrom(inner) || P().clean(inner),
                info: P().clean(inner)
            });
        }
        return out;
    }

    /* Every season of this series, in one family.
     *
     * The site does not model seasons as one page with a selector: a season is
     * a title of its own, named after the series (Naruto / Naruto: Shippuuden,
     * Haikyuu!! / Haikyuu!! To the Top), and the page links its siblings in the
     * 'أعمال ذات صلة' block. So the family is read from the names: the shortest
     * of them is the series itself, everything that names it and adds to it is
     * a season, and a movie, an OVA, a special, a recap, a one-episode short or
     * a spin-off with a name of its own never is.
     *
     * Order: the series first, then by the release year each card names - the
     * only chronological fact the site gives - and by its own season number.
     * A card that names no year keeps the order the block lists it in. */
    function parseSeasons(html, currentSlug, currentTitle, extra) {
        var me = String(currentTitle || '').trim();
        var myKey = normKey(me);
        var pool = [{
            slug: currentSlug || '',
            url: currentSlug ? P().absolute('/titles/' + currentSlug) : '',
            title: me,
            key: myKey,
            source: 'current',
            year: pageYear(html),
            count: P().parseEpisodeCount ? P().parseEpisodeCount(html) : 0
        }];

        function add(list, source) {
            for (var i = 0; i < (list || []).length; i++) {
                var c = list[i] || {};
                var name = cleanName(c.name || c.title);
                if (!name || !c.slug) { continue; }
                if (NOT_A_SEASON.test(name)) { continue; }
                var info = String(c.info || c.title || '');
                var count = countFrom(info);
                /* A movie or an OVA the site names without the word has one
                 * episode, and one episode is not a season of anything. Two
                 * episodes is the other shape of the same thing: Haikyuu!!
                 * Riku vs. Kuu is a two-part bonus that sits in the related
                 * block beside the four real seasons, so the family he asked
                 * for is five, not six. A title that names a season keeps its
                 * place whatever its count. */
                if (count && count < 3 && !seasonInfo(name)) { continue; }
                pool.push({
                    slug: c.slug,
                    url: c.url || P().absolute('/titles/' + c.slug),
                    title: name,
                    key: normKey(name),
                    source: source,
                    year: yearFrom(info),
                    count: count,
                    seen: i
                });
            }
        }

        add(parseRelated(html), 'related');
        add(extra, 'search');

        /* The series itself: the shortest name the family agrees on. */
        var baseKey = myKey;
        for (var b = 0; b < pool.length; b++) {
            var pk = pool[b].key;
            if (!pk || pk === baseKey) { continue; }
            if (pk.length < baseKey.length && myKey.indexOf(pk + ' ') === 0) { baseKey = pk; }
        }

        var base = null;
        for (var i = 0; i < pool.length; i++) {
            if (pool[i].key === baseKey) { base = pool[i]; break; }
        }
        if (!base) { base = pool[0]; }
        var baseTitle = base.title;

        var seasons = [];
        var seenSlug = {};
        for (var j = 0; j < pool.length; j++) {
            var c2 = pool[j];
            var key2 = c2.key;
            if (key2 !== baseKey && key2.indexOf(baseKey + ' ') !== 0) { continue; }
            if (c2.slug && seenSlug[c2.slug]) { continue; }
            if (c2.slug) { seenSlug[c2.slug] = true; }

            var isBase = key2 === baseKey;
            var info2 = isBase ? null : seasonInfo(c2.title);
            var label;
            if (isBase) {
                label = 'الموسم 1';
            } else if (info2 && normKey(info2.root) === baseKey) {
                label = info2.label;
            } else {
                label = subtitle(c2.title, baseTitle) || 'الموسم 1';
            }

            /* Years order the family when the cards name them - the only
             * chronological fact the site gives. Without one, the site's own
             * season number decides ('Second Season' before 'Season 3'), and a
             * title that names neither keeps the order its block lists it
             * in. */
            var order;
            var ownNumber = info2 && normKey(info2.root) === baseKey;
            if (isBase) {
                order = 0;
            } else if (c2.year) {
                order = c2.year * 100 + (info2 ? Math.min(info2.season, 90) : 50);
            } else if (ownNumber) {
                order = 1000 + Math.min(info2.season, 20) * 100 + 10 + (info2.part || 0);
            } else {
                order = 6000 + j;
            }

            seasons.push({
                slug: c2.slug || '',
                url: c2.url,
                title: isBase ? baseTitle : c2.title,
                label: label,
                order: order,
                year: c2.year || 0,
                count: c2.count || 0,
                current: (c2.slug || '') === (currentSlug || ''),
                source: c2.source
            });
        }

        seasons.sort(function (x, y) {
            if (x.order !== y.order) { return x.order - y.order; }
            return String(x.title).localeCompare(String(y.title));
        });
        return seasons;
    }

    /* A page that ever hides its older episodes behind 'المزيد' or a ?page=
     * link: the next page's URL, or ''. A long series today lists all of them
     * (naruto: 220 on one page). */
    function parseNextPage(html) {
        var re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
        var m;
        while ((m = re.exec(html || '')) !== null) {
            var href = P().attr('<a' + m[1] + '>', 'href');
            if (!href || !/[?&]page=\d+/.test(href)) { continue; }
            if (!/المزيد|مزيد|التالي|التالية|أقدم/.test(P().clean(m[2]))) { continue; }
            return P().absolute(href);
        }
        return '';
    }

    /* How many seasons each block found, for the debug line:
     * 'seasons 4 (related 2, search 1)'. */
    function seasonCounts(seasons) {
        var out = { related: 0, search: 0 };
        for (var i = 0; i < (seasons || []).length; i++) {
            var s = seasons[i];
            if (!s) { continue; }
            if (s.source === 'related') { out.related++; }
            if (s.source === 'search') { out.search++; }
        }
        return out;
    }

    var api = {
        parseRelated: parseRelated,
        parseSearchCards: parseSearchCards,
        parseSeasons: parseSeasons,
        seasonInfo: seasonInfo,
        seasonCounts: seasonCounts,
        searchName: searchName,
        cleanName: cleanName,
        parseNextPage: parseNextPage,
        cardTitle: cardTitle,
        normKey: normKey
    };

    scope.Season = api;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
}(typeof window !== 'undefined' ? window : this));
