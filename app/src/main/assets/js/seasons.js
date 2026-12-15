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
 *       pagination and no seasons block (Naruto: Shippuuden is its own title).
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

    /* Every title the 'أعمال ذات صلة' block links, with its own name. */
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
            out.push({ slug: info.slug, url: info.url, title: cardTitle(m[2] || '') });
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

    /* Every candidate of this family in one list of cards, each entry marked
     * with the block it came from, so the debug line can say which found what.
     * A candidate that is not the same series is skipped - a movie, an OVA, a
     * spin-off or another anime entirely never becomes a season. */
    function sameFamily(list, source, root, seen) {
        var added = [];
        for (var i = 0; i < (list || []).length; i++) {
            var c = list[i] || {};
            var name = cleanName(c.name || c.title);
            if (!name || !c.slug || seen[c.slug]) { continue; }
            var ci = seasonInfo(name);
            var same = ci ? ci.key === root : normKey(name) === root;
            if (!same) { continue; }
            seen[c.slug] = true;
            added.push({
                slug: c.slug,
                url: c.url || P().absolute('/titles/' + c.slug),
                title: name,
                label: ci ? ci.label : 'الموسم 1',
                order: ci ? ci.order : 100,
                current: false,
                source: source
            });
        }
        return added;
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
            out.push({ slug: info.slug, url: info.url, title: altFrom(inner) || P().clean(inner) });
        }
        return out;
    }

    /* Every season of this series: the one that is open, the siblings the
     * related block names, and - when that block names none - the ones a
     * search of the base name turns up. */
    function parseSeasons(html, currentSlug, currentTitle, extra) {
        var me = String(currentTitle || '').trim();
        var info = seasonInfo(me);
        var root = info ? info.key : normKey(me);
        var seasons = [{
            slug: currentSlug || '',
            url: currentSlug ? P().absolute('/titles/' + currentSlug) : '',
            title: me,
            label: info ? info.label : 'الموسم 1',
            order: info ? info.order : 100,
            current: true,
            source: 'current'
        }];
        var seen = {};
        seen[currentSlug || ''] = true;

        seasons = seasons.concat(sameFamily(parseRelated(html), 'related', root, seen));
        if (extra && extra.length) {
            seasons = seasons.concat(sameFamily(extra, 'search', root, seen));
        }

        seasons.sort(function (a, b) {
            if (a.order !== b.order) { return a.order - b.order; }
            return String(a.title).localeCompare(String(b.title));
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
