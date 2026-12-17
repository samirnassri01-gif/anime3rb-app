'use strict';
/* Recon for animerco.com: raw pages + URL shapes + where the stream lives. */
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, 'out');
fs.mkdirSync(OUT, { recursive: true });

const UA = 'Mozilla/5.0 (Linux; Android 14; SM-A536E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const HDRS = {
  'User-Agent': UA,
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'ar,en;q=0.8'
};

async function fetchPage(url, extra) {
  const t0 = Date.now();
  try {
    const res = await fetch(url, {
      headers: Object.assign({}, HDRS, extra || {}),
      redirect: 'follow',
      signal: AbortSignal.timeout(30000)
    });
    const buf = Buffer.from(await res.arrayBuffer());
    const text = buf.toString('utf8');
    return {
      ok: true, status: res.status, url, finalUrl: res.url,
      contentType: res.headers.get('content-type') || '',
      server: res.headers.get('server') || '',
      len: buf.length, ms: Date.now() - t0, text
    };
  } catch (e) {
    return { ok: false, status: 0, url, error: String(e && e.message || e), ms: Date.now() - t0, text: '' };
  }
}

function decode(s) {
  return String(s || '')
    .replace(/&amp;/g, '&').replace(/&#38;/g, '&').replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}
function clean(s) { return decode(String(s || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim(); }

function anchors(html) {
  const out = [];
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const hm = /href\s*=\s*["']([^"']*)["']/i.exec(m[1]);
    out.push({ href: hm ? decode(hm[1]) : '', text: clean(m[2]).slice(0, 90) });
  }
  return out;
}

function contexts(html, re, pad) {
  const out = [];
  let m;
  const g = new RegExp(re.source, re.flags.indexOf('g') === -1 ? re.flags + 'g' : re.flags);
  let n = 0;
  while ((m = g.exec(html)) !== null && n < 40) {
    out.push(html.slice(Math.max(0, m.index - (pad || 120)), Math.min(html.length, m.index + (pad || 120))).replace(/\s+/g, ' '));
    n++;
    if (g.lastIndex === m.index) { g.lastIndex++; }
  }
  return out;
}

function tagAttrs(html, tag) {
  const out = [];
  const re = new RegExp('<' + tag + '\\b[^>]*>', 'gi');
  let m;
  while ((m = re.exec(html)) !== null && out.length < 60) { out.push(m[0].slice(0, 500)); }
  return out;
}

function pathShapes(links) {
  const shapes = {};
  for (const l of links) {
    let u;
    try { u = new URL(l.href, 'https://animerco.com/'); } catch (e) { continue; }
    if (!/^https?:$/.test(u.protocol)) { continue; }
    const parts = u.pathname.split('/').filter(Boolean);
    const shape = u.host + ' /' + parts.map(function (p, i) {
      return (i === parts.length - 1 && /\d/.test(p)) ? '{last}' : p.replace(/\d+/g, '{n}').slice(0, 40);
    }).join('/') + (u.search ? '?' + u.search.replace(/=[^&]*/g, '={v}').slice(0, 60) : '');
    shapes[shape] = (shapes[shape] || 0) + 1;
  }
  return shapes;
}

(async function () {
  const report = { ranAt: new Date().toISOString(), hosts: {}, pages: {} };

  /* 1. mirrors: home status */
  const hosts = ['animerco.com', 'jet.animerco.org', 'det.animerco.org', 'eta.animerco.org', 'eva.animerco.org', 'gat.animerco.org'];
  for (const h of hosts) {
    const r = await fetchPage('https://' + h + '/');
    report.hosts[h] = { status: r.status, finalUrl: r.finalUrl || r.url, len: r.len, contentType: r.contentType, server: r.server, error: r.error || '', title: (/<title[^>]*>([^<]*)<\/title>/i.exec(r.text) || [])[1] || '' };
    if (h === 'animerco.com') { fs.writeFileSync(path.join(OUT, 'home.html'), r.text); }
  }

  const home = fs.readFileSync(path.join(OUT, 'home.html'), 'utf8');
  const homeLinks = anchors(home);
  report.home = {
    len: home.length,
    anchors: homeLinks.length,
    shapes: pathShapes(homeLinks),
    forms: tagAttrs(home, 'form'),
    inputTags: tagAttrs(home, 'input').slice(0, 10),
    scripts: tagAttrs(home, 'script'),
    sampleLinks: homeLinks.slice(0, 60)
  };

  /* 2. pick a series link: black clover preferred */
  let seriesHref = '';
  for (const l of homeLinks) {
    if (/black.?clover/i.test(l.href) && !/episode|ep\b/i.test(l.href)) { seriesHref = l.href; break; }
  }
  if (!seriesHref) {
    for (const l of homeLinks) {
      if (/series|anime|tv|show/i.test(l.href) && l.href.indexOf('animerco') !== -1) { seriesHref = l.href; break; }
    }
  }
  report.seriesPick = seriesHref;
  if (seriesHref) {
    const su = new URL(seriesHref, 'https://animerco.com/').toString();
    const r = await fetchPage(su);
    fs.writeFileSync(path.join(OUT, 'series.html'), r.text);
    const links = anchors(r.text);
    const eps = links.filter(function (l) { return /الحلقة|episode|ep[-_]?\d/i.test(l.text + ' ' + l.href); });
    report.series = {
      url: su, status: r.status, finalUrl: r.finalUrl, len: r.len,
      title: (/<title[^>]*>([^<]*)<\/title>/i.exec(r.text) || [])[1] || '',
      h1: clean((/<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(r.text) || [])[1] || ''),
      anchors: links.length,
      episodeLinks: eps.slice(0, 40),
      episodeCount: eps.length,
      shapes: pathShapes(links)
    };

    /* 3. episode page: episode 1 */
    let epHref = '';
    for (const e of eps) {
      if (/(^|[^\d])1([^\d]|$)/.test(e.text) || /(^|[^\d])1$/.test(e.href)) { epHref = e.href; break; }
    }
    if (!epHref && eps.length) { epHref = eps[0].href; }
    report.episodePick = epHref;
    if (epHref) {
      const eu = new URL(epHref, su).toString();
      const er = await fetchPage(eu);
      fs.writeFileSync(path.join(OUT, 'episode.html'), er.text);
      report.episode = {
        url: eu, status: er.status, finalUrl: er.finalUrl, len: er.len,
        title: (/<title[^>]*>([^<]*)<\/title>/i.exec(er.text) || [])[1] || '',
        h1: clean((/<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(er.text) || [])[1] || ''),
        iframes: tagAttrs(er.text, 'iframe'),
        scripts: tagAttrs(er.text, 'script'),
        sourcesCtx: contexts(er.text, /m3u8|\.mp4|sources|embed|player|watch|video|iframe/i, 160).slice(0, 40),
        dataAttrs: contexts(er.text, /\bdata-[a-z-]+\s*=\s*["'][^"']*(https?:|\/)[^"']*["']/i, 100).slice(0, 20),
        shapes: pathShapes(anchors(er.text))
      };
    }
  }

  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1));
  console.log('report written', fs.statSync(path.join(OUT, 'report.json')).size);
}());
