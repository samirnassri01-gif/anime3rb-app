'use strict';
/* Live research crawler for Arabic-subtitled anime sources.
 * Runs in GitHub Actions (has internet + Chromium). Saves raw HTML fixtures
 * and a report.json with every server/stream found and HTTP-probed. */
const fs = require('fs');
const path = require('path');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const OUT = path.join(__dirname, 'out');
fs.mkdirSync(OUT, { recursive: true });

const SITES = [
  { id: 'witanime', home: 'https://witanime.site/', search: 'https://witanime.site/search?q=naruto',
    series: ['https://witanime.site/anime/naruto'], episode: ['https://witanime.site/watch/naruto/1'] },
  { id: 'animelek', home: 'https://animelek.top/', search: 'https://animelek.top/?s=naruto',
    series: ['https://animelek.top/anime/one-piece/'],
    episode: ['https://animelek.top/episode/one-piece-1160/', 'https://animelek.top/episode/one-piece-1/',
              'https://animelek.top/one-piece-%D8%A7%D9%84%D8%AD%D9%84%D9%82%D8%A9-1160/'] },
  { id: 'animelekapp', home: 'https://animelek.app/', search: 'https://animelek.app/?s=naruto',
    series: ['https://animelek.app/anime/one-piece/'], episode: [] },
  { id: 'shahiid', home: 'https://shahiid-anime.net/', search: 'https://shahiid-anime.net/?s=naruto',
    series: [], episode: [] },
  { id: 'anime3rbonline', home: 'https://anime3rb.online/', search: 'https://anime3rb.online/search?q=naruto',
    series: [], episode: [] },
  { id: 'egyaflam', home: 'https://egyaflam.com-', search: 'https://egyaflam.com/?s=naruto',
    series: [], episode: [] },
  { id: 'animelekme', home: 'https://animelek.me/', search: 'https://animelek.me/?s=naruto',
    series: [], episode: [] },
  { id: 'animelekcc', home: 'https://animelek.cc/', search: 'https://animelek.cc/?s=naruto',
    series: [], episode: [] },
  { id: 'anime4up', home: 'https://anime4up.art/', search: '', series: [], episode: [] },
  { id: 'addanime', home: 'https://www.addanime.cc/', search: 'https://www.addanime.cc/?s=naruto',
    series: [], episode: [] }
];

async function plainFetch(url, referer) {
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                 'Accept-Language': 'ar,en;q=0.8', ...(referer ? { Referer: referer } : {}) },
      redirect: 'follow'
    });
    const ct = r.headers.get('content-type') || '';
    const text = await r.text();
    return { status: r.status, contentType: ct, length: text.length, head: text.slice(0, 300),
             challenge: /Just a moment|cf-challenge|__cf_chl|Attention Required|Checking your browser|الموقع حجب الطلب/i.test(text) };
  } catch (e) {
    return { error: String(e && e.message || e) };
  }
}

async function probeMedia(url, referer) {
  const out = { url, referer: referer || '' };
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': UA, 'Referer': referer || '', 'Accept': '*/*', 'Range': 'bytes=0-2047' },
      redirect: 'follow'
    });
    out.status = r.status;
    out.contentType = r.headers.get('content-type') || '';
    out.contentLength = r.headers.get('content-length') || '';
    const buf = Buffer.from(await r.arrayBuffer());
    const head = buf.slice(0, 400).toString('utf8');
    const isHls = /application\/(vnd\.apple\.mpegurl|x-mpegurl)/i.test(out.contentType) || /^#EXTM3U/.test(head);
    const isVideo = /^video\//i.test(out.contentType);
    out.isHls = isHls;
    out.sample = head.slice(0, 120);
    out.playable = (r.status === 200 || r.status === 206) && (isVideo || isHls);
    const med = (head.match(/https?:\/\/[^"'\s\\<>]+\.(?:mp4|m3u8)[^"'\s\\<>]*/gi) || [])
      .concat((head.match(/https?:\\\/\\\/[^"'\s<>]+\.(?:mp4|m3u8)[^"'\s<>]*/gi) || []).map(u => u.replace(/\\\//g, '/')));
    if (!out.playable && med.length) {
      out.foundInBody = Array.from(new Set(med)).slice(0, 6);
    }
  } catch (e) {
    out.error = String(e && e.message || e);
  }
  return out;
}

const SERVER_RE = /سيرفر|server|سيرفرات|مشاهدة|تحميل|جودة|quality|1080|720|480|360|auto|تلقائي|ok\.ru|mp4upload|dood|stream|vid|embed|filemoon|mega/i;

async function inspectPage(browser, site, label, url, saveAs) {
  const ctx = await browser.newContext({
    userAgent: UA, locale: 'ar', viewport: { width: 1366, height: 900 },
    extraHTTPHeaders: { 'Accept-Language': 'ar,en;q=0.8' }
  });
  await ctx.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    try { Object.defineProperty(navigator, 'languages', { get: () => ['ar','fr','en'] }); } catch (e) {}
    try { Object.defineProperty(navigator, 'plugins', { get: () => [1,2,3,4,5] }); } catch (e) {}
  });
  const page = await ctx.newPage();
  const media = [];
  const api = [];
  const responses = [];
  page.on('request', req => {
    const u = req.url();
    const t = req.resourceType();
    if (t === 'media' || /\.(m3u8|mp4)(\?|$)/i.test(u)) media.push(u);
  });
  page.on('response', async res => {
    try {
      const u = res.url();
      const ct = res.headers()['content-type'] || '';
      const t = res.request().resourceType();
      if (/\.(m3u8|mp4)(\?|$)/i.test(u) || /^video\//i.test(ct) || /mpegurl/i.test(ct)) {
        media.push(u);
      }
      if ((t === 'xhr' || t === 'fetch') && (/json/i.test(ct) || /api|server|stream|watch|episode|video/i.test(u))) {
        const body = await res.text().catch(() => '');
        if (body.length < 400000 && /m3u8|mp4|server|iframe|embed|source|stream/i.test(body)) {
          api.push({ url: u, status: res.status(), contentType: ct, body: body.slice(0, 60000) });
        }
      }
      if (/^https?:/.test(u)) {
        responses.push({ url: u, status: res.status(), contentType: ct, type: t });
      }
    } catch (e) { /* ignore */ }
  });
  const rec = { label, url, requests: {} };
  try {
    const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    rec.status = resp ? resp.status() : 0;
    await page.waitForTimeout(6000);
    rec.finalUrl = page.url();
    rec.title = await page.title();
    const dom = await page.evaluate(() => {
      const anchors = Array.from(document.querySelectorAll('a[href]')).map(a => ({
        href: a.href, text: (a.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 120)
      }));
      const iframes = Array.from(document.querySelectorAll('iframe[src]')).map(f => f.src);
      const videos = Array.from(document.querySelectorAll('video, video source')).map(v => v.src || v.getAttribute('src') || '');
      const forms = Array.from(document.querySelectorAll('form')).map(f => ({
        action: f.action, method: f.method || 'get',
        inputs: Array.from(f.querySelectorAll('input,select')).map(i => ({ name: i.name, type: i.type }))
      }));
      const bodyText = (document.body ? document.body.innerText : '').slice(0, 20000);
      return { anchors, iframes, videos: videos.filter(Boolean), forms, bodyText };
    });
    rec.anchors = dom.anchors.slice(0, 400);
    rec.iframes = dom.iframes;
    rec.videos = dom.videos;
    rec.forms = dom.forms;
    rec.bodySample = dom.bodyText.slice(0, 1500);
    /* Save the HTML before clicking servers */
    const html0 = await page.content();
    if (saveAs) { const fp=path.join(OUT, saveAs); fs.mkdirSync(path.dirname(fp), {recursive:true}); fs.writeFileSync(fp, html0); }
    rec.htmlBytes = html0.length;
    rec.mediaSeen = Array.from(new Set(media));

    /* click through candidate server/element buttons and collect what appears */
    if (label === 'episode') {
      const clicked = [];
      const cands = await page.$$('button, .server, [data-server], .server-btn, .servers li, .servers a, .server-item, .quality, .quality-btn, [class*="server"], [id*="server"] a, [id*="server"] li, select option, a[href*="server"], li[data-episode], [data-url], [data-src]');
      let count = 0;
      for (const el of cands) {
        if (count >= 30) break;
        try {
          const info = await el.evaluate(n => ({ tag: n.tagName, text: (n.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 80),
                                                 cls: n.className || '', attr: n.getAttribute('data-server') || n.getAttribute('data-url') || n.getAttribute('data-src') || n.getAttribute('date-index') || '',
                                                 visible: !!(n.offsetWidth || n.offsetHeight || n.getClientRects().length) }));
          if (!info.visible && info.tag !== 'OPTION') continue;
          if (!info.attr && !(info.text && info.text.length < 70 && SERVER_RE.test(info.text))) continue;
          if (clicked.some(c => c.text === info.text && c.cls === info.cls)) continue;
          await el.click({ timeout: 2500, force: true }).catch(() => {});
          await page.waitForTimeout(900);
          const now = await page.evaluate(() => ({
            iframes: Array.from(document.querySelectorAll('iframe[src]')).map(f => f.src),
            videos: Array.from(document.querySelectorAll('video, video source')).map(v => v.src || v.getAttribute('src') || '').filter(Boolean)
          }));
          clicked.push({ ...info, iframes: now.iframes, videos: now.videos });
          count++;
        } catch (e) { /* ignore */ }
      }
      rec.clicked = clicked;
      const html1 = await page.content();
      if (saveAs) { const fp=path.join(OUT, saveAs.replace(/\.html$/, '-after.html')); fs.mkdirSync(path.dirname(fp), {recursive:true}); fs.writeFileSync(fp, html1); }
      rec.htmlAfterBytes = html1.length;
      rec.iframesAfter = await page.evaluate(() => Array.from(document.querySelectorAll('iframe[src]')).map(f => f.src));
      rec.videosAfter = await page.evaluate(() => Array.from(document.querySelectorAll('video, video source')).map(v => v.src || v.getAttribute('src') || '').filter(Boolean));
    }
    rec.api = api.slice(0, 12);
    rec.mediaSeen = Array.from(new Set(media.concat(rec.iframes || [], rec.iframesAfter || [], rec.videos || [], rec.videosAfter || [])))
      .filter(u => /^https?:/i.test(u));
    rec.statusCounts = responses.reduce((m, r) => { const k = r.status + ' ' + (r.contentType || '').split(';')[0]; m[k] = (m[k] || 0) + 1; return m; }, {});
  } catch (e) {
    rec.error = String(e && e.message || e);
  }
  await ctx.close();
  return rec;
}

function findLinks(rec, re, base) {
  const out = [];
  for (const a of (rec.anchors || [])) {
    if (!a.href || !/^https?:/i.test(a.href)) continue;
    if (base && !a.href.startsWith(base)) continue;
    if (re.test(a.href) || re.test(a.text)) out.push(a);
  }
  return out;
}

(async () => {
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-blink-features=AutomationControlled'] });
  const report = { at: new Date().toISOString(), sites: {} };

  for (const site of SITES) {
    const entry = { id: site.id, plain: {}, pages: {} };
    console.log('=== ' + site.id + ' ===');
    /* plain fetch first: does Cloudflare block an ordinary HTTP client? */
    entry.plain.home = await plainFetch(site.home);
    console.log('plain home:', entry.plain.home.status, entry.plain.home.length, 'challenge=' + entry.plain.home.challenge);
    try {
      const home = await inspectPage(browser, site, 'home', site.home, site.id + '/home.html');
      entry.pages.home = home;
      console.log('browser home:', home.status, home.title, 'anchors=' + (home.anchors || []).length, 'html=' + home.htmlBytes);
      let seriesUrl = (site.series && site.series[0]) || '';
      if (!seriesUrl) {
        const cand = findLinks(home, /\/anime\/|\/series\/|\/titles\/|\/tv\/|\/watch\/|\/episode\//, site.home.replace(/\/$/, ''));
        const eps = cand.filter(a => /الحلقة|episode|\/watch\/|\/episode\//.test(a.text + ' ' + a.href));
        const sr = cand.filter(a => !eps.includes(a));
        seriesUrl = (sr[0] || cand[0] || {}).href || '';
        entry.discoveredSeries = seriesUrl ? seriesUrl.replace(site.home.replace(/\/$/, ''), '') : '';
      }
      if (seriesUrl) {
        const sr = await inspectPage(browser, site, 'series', seriesUrl, site.id + '/series.html');
        entry.pages.series = sr;
        console.log('browser series:', sr.status, sr.title, 'anchors=' + (sr.anchors || []).length);
        let epUrl = (site.episode && site.episode[0]) || '';
        if (!epUrl) {
          const eps = findLinks(sr, /الحلقة|\/episode\/|\/watch\/|\/ep-|\/episodes\//, seriesUrl.replace(/^(https?:\/\/[^\/]+).*$/, '$1'));
          const clean = eps.filter(a => !/\/anime\/[^\/]+\/?$/.test(a.href));
          epUrl = (clean[0] || eps[0] || {}).href || '';
          entry.discoveredEpisode = epUrl ? epUrl.replace(seriesUrl.replace(/^(https?:\/\/[^\/]+).*$/, '$1'), '') : '';
        }
        if (epUrl) {
          const ep = await inspectPage(browser, site, 'episode', epUrl, site.id + '/episode.html');
          entry.pages.episode = ep;
          console.log('browser episode:', ep.status, ep.title, 'media=' + (ep.mediaSeen || []).length, 'clicked=' + (ep.clicked || []).length);
          /* probe every candidate media/iframe URL */
          const probes = [];
          for (const u of (ep.mediaSeen || []).slice(0, 40)) {
            const p = await probeMedia(u, epUrl);
            probes.push(p);
            if (p.foundInBody) {
              for (const m of p.foundInBody.slice(0, 3)) probes.push(await probeMedia(m, epUrl));
            }
          }
          entry.probes = probes;
          entry.playable = probes.filter(p => p.playable).map(p => p.url);
          console.log('playable streams:', entry.playable.length);
        }
      }
      /* search page too */
      if (site.search) {
        entry.plain.search = await plainFetch(site.search);
        const se = await inspectPage(browser, site, 'search', site.search, site.id + '/search.html');
        entry.pages.search = se;
        console.log('browser search:', se.status, se.title, 'anchors=' + (se.anchors || []).length);
        if (!entry.pages.series || !entry.pages.episode) {
          const base = site.home.replace(/\/$/, '');
          const cand = findLinks(se, /\/(anime|series|titles|tv)\/|\/episode\/|\/watch\//, base)
            .filter(a => !/\/(anime|series|titles|category|tag|genre)\/?$/.test(a.href));
          let sUrl = (cand.find(a => /naruto|one-piece|one piece|الحلقة/i.test(a.text + ' ' + a.href)) || cand[0] || {}).href || '';
          if (sUrl) {
            entry.discoveredSeries = sUrl.replace(base, '');
            const sr2 = await inspectPage(browser, site, 'series', sUrl, site.id + '/series.html');
            entry.pages.series = sr2;
            console.log('browser series(from search):', sr2.status, sr2.title, 'anchors=' + (sr2.anchors || []).length);
            const eps = findLinks(sr2, /الحلقة|\/episode\/|\/watch\/|\/ep-|\/episodes\//, base)
              .filter(a => a.href !== sUrl);
            const eUrl = (eps[0] || {}).href || '';
            if (eUrl) {
              entry.discoveredEpisode = eUrl.replace(base, '');
              const ep = await inspectPage(browser, site, 'episode', eUrl, site.id + '/episode.html');
              entry.pages.episode = ep;
              console.log('browser episode(from search):', ep.status, ep.title, 'media=' + (ep.mediaSeen || []).length, 'clicked=' + (ep.clicked || []).length);
              const probes = [];
              for (const u of (ep.mediaSeen || []).slice(0, 40)) {
                const p = await probeMedia(u, eUrl);
                probes.push(p);
                if (p.foundInBody) for (const m of p.foundInBody.slice(0, 3)) probes.push(await probeMedia(m, eUrl));
              }
              entry.probes = probes;
              entry.playable = probes.filter(p => p.playable).map(p => p.url);
              console.log('playable streams:', entry.playable.length);
            }
          }
        }
      }
    } catch (e) {
      entry.error = String(e && e.stack || e);
      console.log('site error', site.id, entry.error);
    }
    report.sites[site.id] = entry;
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(path.join(__dirname, 'report.json'), JSON.stringify(report, null, 1));
  }
  await browser.close();
  console.log('DONE');
})();
