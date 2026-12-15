/* parse.js - everything this app knows about anime3rb.com's HTML.
 *
 * The site is a server-rendered Laravel app: the pages it serves carry the
 * markup we need, so the parsers work on the raw HTML string (no DOM, no
 * JS engine on the TV needed, and the same code runs under node in tests).
 *
 * Page shapes, as read from the live site on 2026-12-15:
 *   home        https://anime3rb.com/
 *   search      https://anime3rb.com/search?q=<term>
 *   series      https://anime3rb.com/titles/<slug>
 *   episode     https://anime3rb.com/episode/<slug>/<number>
 *   player      iframe on https://video.vid3rb.com (MP4 sources, no m3u8)
 */

(function (global) {
    'use strict';

    var SITE = 'https://anime3rb.com';

    /* ---------- small helpers ---------- */

    function escapeRe(s) {
        return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    var ENTITIES = {
        '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'",
        '&apos;': "'", '&nbsp;': ' ', '&hellip;': '…', '&mdash;': '—', '&ndash;': '–'
    };

    function decode(s) {
        if (!s) { return ''; }
        var out = String(s).replace(/&(?:amp|lt|gt|quot|#39|apos|nbsp|hellip|mdash|ndash);/g, function (m) {
            return ENTITIES[m] || m;
        });
        out = out.replace(/&#x([0-9a-fA-F]+);/g, function (m, hex) {
            return String.fromCharCode(parseInt(hex, 16));
        });
        out = out.replace(/&#(\d+);/g, function (m, dec) {
            return String.fromCharCode(parseInt(dec, 10));
        });
        return out;
    }

    function stripTags(html) {
        return String(html || '').replace(/<[^>]*>/g, ' ');
    }

    function clean(html) {
        var text = decode(stripTags(html));
        text = text.replace(/\s+/g, ' ').replace(/^[\s\-–—|]+|[\s\-–—|]+$/g, '');
        return text;
    }

    function attr(tagHtml, name) {
        if (!tagHtml) { return ''; }
        var re = new RegExp('(?:^|\\s)' + escapeRe(name) + '\\s*=\\s*("([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i');
        var m = re.exec(tagHtml);
        if (!m) { return ''; }
        var value = m[2] || m[3] || m[4] || '';
        return decode(value);
    }

    function unescapeJs(s) {
        if (!s) { return ''; }
        return String(s)
            .replace(/\\\//g, '/')
            .replace(/\\u002[fF]/g, '/')
            .replace(/\\u0026/g, '&')
            .replace(/&amp;/g, '&');
    }

    function absolute(href) {
        var h = String(href || '').trim();
        if (!h) { return ''; }
        if (h.indexOf('//') === 0) { return 'https:' + h; }
        if (h.indexOf('http://') === 0) { return 'https://' + h.substring(7); }
        if (h.indexOf('https://') === 0) { return h; }
        if (h.charAt(0) === '#') { return ''; }
        if (h.charAt(0) !== '/') { h = '/' + h; }
        return SITE + h;
    }

    /* The best poster URL inside a card: lazy-loaded pages keep the real
     * picture in data-src / data-original, and a placeholder in src. */
    function imgFrom(chunk) {
        if (!chunk) { return ''; }
        var tags = String(chunk).match(/<img\b[^>]*>/gi) || [];
        for (var i = 0; i < tags.length; i++) {
            var t = tags[i];
            var candidates = [
                attr(t, 'data-src'), attr(t, 'data-original'), attr(t, 'data-lazy-src'),
                attr(t, 'data-lazy'), attr(t, 'src')
            ];
            for (var c = 0; c < candidates.length; c++) {
                var v = candidates[c];
                if (v && v.indexOf('data:') !== 0 && v !== '#') { return absolute(v); }
            }
            var srcset = attr(t, 'srcset') || attr(t, 'data-srcset');
            if (srcset) {
                var first = srcset.split(',')[0].trim().split(/\s+/)[0];
                if (first) { return absolute(first); }
            }
        }
        var bg = /background-image\s*:\s*url\(\s*['"]?([^'")]+)/i.exec(chunk);
        if (bg) { return absolute(bg[1]); }
        return '';
    }

    function altFrom(chunk) {
        var tags = String(chunk || '').match(/<img\b[^>]*>/gi) || [];
        for (var i = 0; i < tags.length; i++) {
            var alt = attr(tags[i], 'alt');
            if (alt) { return alt; }
        }
        return '';
    }

    /* ---------- cards ---------- */

    var EPISODE_RE = /\/episode\/([^\/"'?#]+)\/(\d+)/i;
    var SERIES_RE = /\/titles\/([^\/"'?#]+)/i;

    function classify(href) {
        var ep = EPISODE_RE.exec(href || '');
        if (ep) {
            return { kind: 'episode', slug: ep[1], num: parseInt(ep[2], 10), url: absolute('/episode/' + ep[1] + '/' + ep[2]) };
        }
        var se = SERIES_RE.exec(href || '');
        if (se) {
            return { kind: 'series', slug: se[1], num: 0, url: absolute('/titles/' + se[1]) };
        }
        return null;
    }

    /* Pull the poster + text of every card in a chunk of the page. */
    function cardsIn(chunk, opts) {
        var out = [];
        var seen = {};
        var re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
        var m;

        while ((m = re.exec(chunk)) !== null) {
            var tagHtml = '<a' + m[1] + '>';
            var inner = m[2] || '';
            var href = attr(tagHtml, 'href');
            var info = classify(href);
            if (!info) { continue; }
            if (opts && opts.kind && info.kind !== opts.kind) { continue; }
            if (seen[info.url]) { continue; }

            seen[info.url] = true;

            var text = clean(inner.replace(/<img\b[^>]*>/gi, ' '));
            if (!text || text.length < 2) { text = altFrom(inner); }

            var item = {
                kind: info.kind,
                slug: info.slug,
                num: info.num,
                url: info.url,
                title: text,
                label: text,
                poster: imgFrom(inner)
            };
            if (info.kind === 'episode') {
                item.title = episodeTitleFrom(text, info.num);
                item.sub = episodeSubFrom(text, info.num);
            }
            out.push(item);
        }
        return out;
    }

    function episodeTitleFrom(text, num) {
        var t = String(text || '');
        var stripped = t.replace(/^\s*\d{1,2}:\d{2}\s*/, '');
        var mN = new RegExp('الحلقة\\s*' + num + '\\s*(الأخيرة)?').exec(stripped);
        if (mN) {
            var after = stripped.substring(mN.index + mN[0].length).trim();
            if (after) { return after; }
        }
        return stripped;
    }

    function episodeSubFrom(text, num) {
        var t = String(text || '');
        var dur = /^\s*(\d{1,2}:\d{2})/.exec(t);
        var label = 'الحلقة ' + num;
        if (t.indexOf('الأخيرة') !== -1) { label += ' الأخيرة'; }
        return dur ? label + ' · ' + dur[1] : label;
    }

    /* ---------- home ---------- */

    var SECTIONS = ['الأنميات المثبتة', 'أحدث الحلقات', 'آخر الأنميات المضافة'];

    function headingIndex(html, text) {
        var re = new RegExp('>\\s*' + escapeRe(text) + '\\s*<');
        var m = re.exec(html);
        return m ? m.index : -1;
    }

    function parseHome(html) {
        var sections = [];
        var positions = [];
        var i;

        for (i = 0; i < SECTIONS.length; i++) {
            var at = headingIndex(html, SECTIONS[i]);
            if (at !== -1) { positions.push({ title: SECTIONS[i], at: at }); }
        }
        positions.sort(function (a, b) { return a.at - b.at; });

        if (positions.length === 0) { return sections; }

        for (i = 0; i < positions.length; i++) {
            var start = positions[i].at;
            var end = (i + 1 < positions.length) ? positions[i + 1].at : Math.min(html.length, start + 400000);
            var chunk = html.substring(start, end);
            var items = cardsIn(chunk);
            if (items.length) {
                sections.push({ title: positions[i].title, items: items });
            }
        }
        return sections;
    }

    /* ---------- series page ---------- */

    function parseH1(html) {
        var m = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html || '');
        var text = '';
        if (m) {
            /* the site's h1 is the name inside <span dir="ltr">, followed by a
             * ( مسلسل ) / ( فيلم ) tag that is not part of the name */
            var ltr = /<span[^>]*dir="ltr"[^>]*>([\s\S]*?)<\/span>/i.exec(m[1]);
            text = clean(ltr ? ltr[1] : m[1]);
            text = text.replace(/\s*\([^)]*\)\s*$/, '').trim();
        }
        if (text) { return text; }
        var t = /<title>([\s\S]*?)<\/title>/i.exec(html || '');
        if (t) {
            return clean(t[1]).split('|')[0].trim();
        }
        return '';
    }

    function parseEpisodes(html, slug) {
        var out = [];
        var seen = {};
        var re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
        var m;

        while ((m = re.exec(html)) !== null) {
            var href = attr('<a' + m[1] + '>', 'href');
            var ep = EPISODE_RE.exec(href || '');
            if (!ep) { continue; }
            if (slug && ep[1] !== slug) { continue; }
            var num = parseInt(ep[2], 10);
            if (seen[num]) { continue; }
            seen[num] = true;

            var inner = m[2] || '';
            var text = clean(inner.replace(/<img\b[^>]*>/gi, ' '));
            out.push({
                num: num,
                slug: ep[1],
                url: absolute('/episode/' + ep[1] + '/' + ep[2]),
                title: episodeTitleFrom(text, num),
                sub: episodeSubFrom(text, num),
                poster: imgFrom(inner)
            });
        }

        out.sort(function (a, b) { return a.num - b.num; });
        return out;
    }

    /* ---------- player ---------- */

    /* Everything in a page that came out of JSON: the site writes its URLs
     * with \/ and \u0026, so a scan reads the decoded copy. */
    function plainText(html) {
        return String(html || '')
            .replace(/\\\//g, '/')
            .replace(/\\u0026/gi, '&')
            .replace(/\\u002f/gi, '/')
            .replace(/&amp;/g, '&');
    }

    function trimUrl(url) {
        var u = String(url || '');
        u = u.replace(/[)"'\]},;]+$/, '');
        return u;
    }

    /* The site's own player sits on video.vid3rb.com. The episode page puts
     * its URL in an iframe src, in a JS field, or in a blob of JSON - and a
     * page whose player is built by JS carries only the uuid and token, so
     * every one of those shapes is read here. */
    function parsePlayerUrl(html) {
        var raw = String(html || '');
        var text = plainText(raw);
        var candidates = [];
        var i;

        var frames = raw.match(/<iframe\b[^>]*>/gi) || [];
        for (i = 0; i < frames.length; i++) {
            var src = unescapeJs(attr(frames[i], 'src'));
            if (src) { candidates.push(src); }
        }

        /* every vid3rb address in the page, whatever field holds it */
        var anywhere = text.match(/https?:\/\/video\.vid3rb\.com\/(?:player|video)\/[^\s"'<>]+/gi) || [];
        for (i = 0; i < anywhere.length; i++) { candidates.push(trimUrl(anywhere[i])); }

        var fieldRe = /["']?(?:currentVideoUrl|video_url|videoUrl|player_url|playerUrl|stream_url|streamUrl|embed_url|embedUrl)["']?\s*[:=]\s*["']([^"']+)["']/gi;
        var m;
        while ((m = fieldRe.exec(raw)) !== null) {
            candidates.push(unescapeJs(m[1]));
        }

        /* the player page first: it is the one that names the real MP4s */
        for (i = 0; i < candidates.length; i++) {
            if (/video\.vid3rb\.com\/player\//i.test(candidates[i])) { return absolute(candidates[i]); }
        }
        for (i = 0; i < candidates.length; i++) {
            var c = candidates[i];
            if (!c || c === '#' || c.indexOf('about:') === 0) { continue; }
            if (/vid3rb|\/player\//i.test(c)) { return absolute(c); }
        }
        if (candidates.length) { return absolute(candidates[0]); }
        return '';
    }

    /* Slice the [...] that starts at or after the given offset. */
    function bracketSlice(text, from) {
        var start = text.indexOf('[', from);
        if (start === -1) { return ''; }
        var depth = 0;
        for (var i = start; i < text.length; i++) {
            var ch = text.charAt(i);
            if (ch === '[') { depth++; }
            else if (ch === ']') {
                depth--;
                if (depth === 0) { return text.substring(start, i + 1); }
            }
        }
        return text.substring(start);
    }

    /* Split an array literal into its top-level {...} objects. */
    function objectChunks(arrText) {
        var out = [];
        var depth = 0;
        var start = -1;
        for (var i = 0; i < arrText.length; i++) {
            var ch = arrText.charAt(i);
            if (ch === '{') {
                if (depth === 0) { start = i; }
                depth++;
            } else if (ch === '}') {
                depth--;
                if (depth === 0 && start !== -1) {
                    out.push(arrText.substring(start, i + 1));
                    start = -1;
                }
            }
        }
        return out;
    }

    function fieldOf(obj, names) {
        for (var i = 0; i < names.length; i++) {
            var name = names[i];
            var dq = new RegExp('["\']?' + name + '["\']?\\s*:\\s*"([^"]*)"').exec(obj);
            if (dq && dq[1] !== undefined) { return unescapeJs(dq[1]); }
            var sq = new RegExp('["\']?' + name + '["\']?\\s*:\\s*\'([^\']*)\'', undefined, undefined).exec(obj);
            if (sq && sq[1] !== undefined) { return unescapeJs(sq[1]); }
        }
        return '';
    }

    function heightOf(label) {
        var m = /(\d{3,4})\s*p/i.exec(label || '');
        return m ? parseInt(m[1], 10) : 0;
    }

    /* The player page (video.vid3rb.com) declares
     *   var video_sources = [ { label: '1080p', src: '...mp4', type: 'video/mp4' }, ... ];
     * The 1080p Premium entry has an empty src for non-premium accounts, so an
     * empty src is dropped rather than preferred. */
    function parseSources(html) {
        var text = String(html || '');
        var out = [];
        var i;

        /* The player page declares the array twice: an empty
         * var video_sources = [] first, then the real one filled with
         * the signed sources. Take the longest array that actually holds
         * objects. */
        var assign = /video[\s_-]?sources\s*[:=]/gi;
        var best = '';
        var am;
        while ((am = assign.exec(text)) !== null) {
            var slice = bracketSlice(text, am.index);
            if (objectChunks(slice).length > objectChunks(best).length) { best = slice; }
        }
        var objs = best ? objectChunks(best) : [];
        var seen = {};
        for (i = 0; i < objs.length; i++) {
            var src = fieldOf(objs[i], ['src', 'file', 'url', 'source']);
            /* the premium entries carry no src for an account without the
             * membership: an empty one is a label, not a source */
            if (!src || seen[src]) { continue; }
            seen[src] = true;
            var label = fieldOf(objs[i], ['label', 'quality', 'res', 'name', 'title']);
            var type = fieldOf(objs[i], ['type', 'mime']);
            if (!label) { label = heightOf(src) ? heightOf(src) + 'p' : 'تلقائي'; }
            if (!type) {
                if (/\.m3u8(\?|$)/i.test(src)) { type = 'application/vnd.apple.mpegurl'; }
                else { type = 'video/mp4'; }
            }
            out.push({
                label: clean(label), url: src, type: type,
                height: heightOf(label + ' ' + src),
                premium: /["']?premium["']?\s*:\s*true/i.test(objs[i])
            });
        }

        /* Fallback: any media URL the page mentions at all. */
        if (!out.length) {
            var media = text.match(/https?:(?:\\\/|\/){2}[^"'\s<>\\]*(?:\.(?:mp4|m3u8)|\/video\/)[^"'\s<>\\]*/gi) || [];
            var seen2 = {};
            for (i = 0; i < media.length; i++) {
                var u = unescapeJs(media[i]);
                if (seen2[u]) { continue; }
                seen2[u] = true;
                out.push({
                    label: heightOf(u) ? heightOf(u) + 'p' : 'تلقائي',
                    url: u,
                    type: /\.m3u8(\?|$)/i.test(u) ? 'application/vnd.apple.mpegurl' : 'video/mp4',
                    height: heightOf(u)
                });
            }
        }

        out.sort(function (a, b) {
            if (b.height !== a.height) { return b.height - a.height; }
            return (a.premium ? 1 : 0) - (b.premium ? 1 : 0);
        });
        return out;
    }

    /* Best source first: the highest real quality that is not the premium
     * placeholder, mp4 and m3u8 both playable. */
    function pickSource(sources) {
        if (!sources || !sources.length) { return null; }
        for (var i = 0; i < sources.length; i++) {
            if (sources[i].url) { return sources[i]; }
        }
        return null;
    }

    /* The 'تحميل مباشر' links: the same episode as a plain file, on the
     * site's own domain. They are the second playback route. */
    function parseDownloads(html) {
        var out = [];
        var re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
        var m;
        var src = String(html || '');
        while ((m = re.exec(src)) !== null) {
            var href = attr('<a' + m[1] + '>', 'href');
            if (!href || !/\/download/i.test(href)) { continue; }
            var text = clean(m[2]);
            if (!text) { continue; }
            if (/كل الحلقات/.test(text)) { continue; }

            /* The quality sits just above the link, in the block that holds it:
             * 'جودة عالية [1080p]' then the anchor, so only that last block is
             * read - a wider window would carry the previous file's quality. */
            var window_ = src.substring(Math.max(0, m.index - 380), m.index);
            var qPos = window_.lastIndexOf('جودة');
            if (qPos > -1) { window_ = window_.substring(qPos); }
            var before = clean(window_);
            var quals = before.match(/(\d{3,4})\s*p/gi) || [];
            var height = 0;
            if (quals.length) { height = parseInt(quals[quals.length - 1], 10); }
            if (!height) { height = heightOf(text); }

            out.push({
                label: text,
                quality: height ? height + 'p' : '',
                hevc: /HEVC/i.test(before),
                url: absolute(href),
                height: height
            });
        }
        out.sort(function (a, b) { return b.height - a.height; });
        return out;
    }

    /* ---------- search ---------- */

    function parseSearch(html, query) {
        var items = [];
        var re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
        var m;
        var seen = {};
        while ((m = re.exec(html || '')) !== null) {
            var href = attr('<a' + m[1] + '>', 'href');
            var info = classify(href);
            if (!info || info.kind !== 'series') { continue; }
            if (seen[info.url]) { continue; }
            seen[info.url] = true;
            var inner = m[2] || '';
            var text = clean(inner.replace(/<img\b[^>]*>/gi, ' '));
            if (!text || text.length < 2) { text = altFrom(inner); }
            items.push({
                kind: 'series',
                slug: info.slug,
                url: info.url,
                title: text,
                label: text,
                poster: imgFrom(inner)
            });
        }
        return { query: query || '', items: items };
    }

    function searchUrl(query) {
        return SITE + '/search?q=' + encodeURIComponent(query || '');
    }

    /* ---------- from an episode page to its series ---------- */

    /* An episode page carries the whole episode list of its series, and every
     * one of those links names the series. So a page that is only an episode
     * still says which series it belongs to: the first /titles/ link, else the
     * slug its own episode list repeats most. '' when it names none. */
    function deriveSeriesSlug(html, fallback) {
        var src = String(html || '');
        var title = /<a\b[^>]*href="\/titles\/([^\/"'?#]+)[^"]*"/i.exec(src);
        if (title) { return title[1]; }

        var counts = {};
        var re = /\/episode\/([^\/"'?#]+)\/\d+/gi;
        var m;
        while ((m = re.exec(src)) !== null) {
            counts[m[1]] = (counts[m[1]] || 0) + 1;
        }
        var best = '';
        var most = 0;
        for (var key in counts) {
            if (Object.prototype.hasOwnProperty.call(counts, key) && counts[key] > most) {
                best = key;
                most = counts[key];
            }
        }
        if (best && best !== fallback) { return best; }
        return '';
    }

    /* 'الحلقات 1180' from a series header; 0 when the site prints '-' (an
     * ongoing series) or says nothing at all. */
    function parseEpisodeCount(html) {
        var m = /الحلقات\s*(?:<[^>]*>\s*){0,3}([\d\u0660-\u0669][\d,.\u0660-\u0669]*)/.exec(String(html || ''));
        if (!m) { return 0; }
        var digits = m[1].replace(/[^\d\u0660-\u0669]/g, '').replace(/[\u0660-\u0669]/g, function (ch) {
            return String(ch.charCodeAt(0) - 0x0660);
        });
        return parseInt(digits, 10) || 0;
    }

    /* Every source the site serves from its video host is signed: a URL
     * without token= answers an image, not a video, so it is never a rung of
     * the ladder (his diagnostics caught three of them at the top). */
    function signedSource(url) {
        return /^https?:\/\/video\.vid3rb\.com\//i.test(String(url || ''));
    }

    function hasToken(url) {
        return /[?&]token=/i.test(String(url || ''));
    }

    var api = {
        site: SITE,
        decode: decode,
        clean: clean,
        attr: attr,
        absolute: absolute,
        imgFrom: imgFrom,
        cardsIn: cardsIn,
        classify: classify,
        parseHome: parseHome,
        parseH1: parseH1,
        parseEpisodes: parseEpisodes,
        parsePlayerUrl: parsePlayerUrl,
        parseSources: parseSources,
        pickSource: pickSource,
        parseDownloads: parseDownloads,
        parseSearch: parseSearch,
        searchUrl: searchUrl,
        deriveSeriesSlug: deriveSeriesSlug,
        parseEpisodeCount: parseEpisodeCount,
        signedSource: signedSource,
        hasToken: hasToken,
        heightOf: heightOf,
        sections: SECTIONS
    };

    global.Parse = api;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
}(typeof window !== 'undefined' ? window : this));
