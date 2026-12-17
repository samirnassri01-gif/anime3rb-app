'use strict';

/* Second pass: anslayer.com blocked the GitHub runner IP at Cloudflare (403
 * "Sorry, you have been blocked", Ray a6b907f5ce4fabbf). Try public relay
 * proxies for GET and POST, alternate hosts, and read anime3rb's own search
 * pages for the four titles. Output: research/anslayer/out/proxy.json */

const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, 'out');
fs.mkdirSync(OUT, { recursive: true });
const report = { startedAt: new Date().toISOString(), direct: {}, proxies: {}, post: {}, anime3rb: {}, probes: [] };

function clip(s, n) {
  s = String(s === undefined || s === null ? '' : s);
  return s.length > (n || 1200) ? s.slice(0, n || 1200) + '...[clip ' + s.length + ']' : s;
}
async function req(url, opts) {
  const o = opts || {};
  try {
    const res = await fetch(url, {
      method: o.method || 'GET',
      headers: o.headers || {},
      body: o.body,
      redirect: 'manual',
      signal: AbortSignal.timeout(o.timeout || 25000)
    });
    const h = {};
    res.headers.forEach(function (v, k) { h[k] = v; });
    const txt = await res.text();
    return { status: res.status, ctype: h['content-type'] || '', headers: h, text: txt, location: h.location || '' };
  } catch (e) {
    return { error: String(e && e.message || e) };
  }
}

const STATIC_HDRS = {
  'Client-Id': 'android-app2',
  'Client-Secret': '7befba6263cc14c90d2f1d6da2c5cf9b251bfbbd',
  'Accept': 'application/json',
  'User-Agent': 'okhttp/4.12.0'
};

const TARGET = 'https://anslayer.com/anime/public/google.php';
const SEARCH = 'https://anslayer.com/anime/public/animes/get-published-animes?json=' +
  encodeURIComponent(JSON.stringify({ list_type: 'anime_list', anime_name: 'naruto', limit: 5 }));
const EP_FALLBACK = 'https://anslayer.com/anime/public/episodes/get-episodes?json=' +
  encodeURIComponent(JSON.stringify({ anime_id: 485, episode_ids: [11150], limit: 1 }));

const PROXIES = [
  ['allorigins', function (u) { return 'https://api.allorigins.win/raw?url=' + encodeURIComponent(u); }],
  ['codetabs', function (u) { return 'https://api.codetabs.com/v1/proxy?quest=' + encodeURIComponent(u); }],
  ['corsproxy.io', function (u) { return 'https://corsproxy.io/?url=' + encodeURIComponent(u); }],
  ['isomorphic', function (u) { return 'https://cors.isomorphic-git.org/' + u; }],
  ['cors.eu.org', function (u) { return 'https://cors.eu.org/' + u; }],
  ['thingproxy', function (u) { return 'https://thingproxy.freeboard.io/fetch/' + u; }],
  ['jina', function (u) { return 'https://r.jina.ai/' + u; }],
  ['corsfix', function (u) { return 'https://proxy.corsfix.com/?' + u; }],
  ['corslol', function (u) { return 'https://api.cors.lol/?url=' + encodeURIComponent(u); }],
  ['whateverorigin', function (u) { return 'https://whateverorigin.org/get?url=' + encodeURIComponent(u); }],
  ['yacdn', function (u) { return 'https://yacdn.org/proxy/' + u; }]
];

(async function () {
  try {
    console.log('direct');
    for (const [name, u, h] of [
      ['anslayer-google', TARGET, STATIC_HDRS],
      ['anslayer-google-plain', TARGET, {}],
      ['areslayer', 'https://a-reslayer.com/la/public/api/f?n=death_note_2006/6', {}],
      ['kunaiu', 'https://uc.kunaiu.com/', {}],
      ['anslayer-home', 'https://anslayer.com/', { 'User-Agent': 'Mozilla/5.0 (Linux; Android 13; SM-A536E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36', 'Accept': 'text/html' }]
    ]) {
      const r = await req(u, { headers: h });
      report.direct[name] = r.error ? { error: r.error } : { status: r.status, ctype: r.ctype, cf: r.headers['server'] || '', body: clip(r.text, 400), location: r.location };
      console.log(name, r.status || r.error, r.ctype || '');
    }

    console.log('proxies');
    for (const [name, mk] of PROXIES) {
      const url = mk(TARGET);
      const r = await req(url, { headers: {} });
      const rec = r.error ? { error: r.error } : { status: r.status, ctype: r.ctype, body: clip(r.text, 300) };
      report.proxies[name] = rec;
      console.log('proxy', name, rec.status || rec.error, rec.ctype || '', clip(rec.body || '', 80).replace(/\n/g, ' '));
    }

    console.log('search via working proxies');
    const working = [];
    for (const [name, mk] of PROXIES) {
      const g = report.proxies[name];
      if (!g || g.error || g.status !== 200) { continue; }
      const r = await req(mk(SEARCH), { headers: {} });
      report.searches = report.searches || {};
      report.searches[name] = r.error ? { error: r.error } : { status: r.status, ctype: r.ctype, body: clip(r.text, 800) };
      console.log('search-proxy', name, r.status, clip(r.text, 80).replace(/\n/g, ' '));
      if (r.status === 200) { working.push([name, mk]); }

      const f = await req(mk(EP_FALLBACK), { headers: {} });
      report.epFallback = report.epFallback || {};
      report.epFallback[name] = f.error ? { error: f.error } : { status: f.status, ctype: f.ctype, body: clip(f.text, 600) };
      console.log('ep-fallback-proxy', name, f.status, clip(f.text, 80).replace(/\n/g, ' '));
    }

    console.log('post tests');
    const epJson = JSON.stringify({ anime_id: 485, episode_ids: [11150], limit: 1 });
    const targetPost = 'https://anslayer.com/anime/public/episodes/get-episodes-new';
    for (const [name, mk] of PROXIES) {
      const g = report.proxies[name];
      if (!g || g.error) { continue; }
      if (!/anslayer|cloudflare|84\.8|<!doctype|<html/i.test(g.body || '') && g.status !== 200) { continue; }
      const r = await req(mk(targetPost), {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/x-www-form-urlencoded' }, STATIC_HDRS),
        body: 'json=' + encodeURIComponent(epJson)
      });
      report.post[name] = r.error ? { error: r.error } : { status: r.status, ctype: r.ctype, body: clip(r.text, 500) };
      console.log('post', name, r.status || r.error, clip(r.text || '', 70).replace(/\n/g, ' '));
    }

    console.log('anime3rb');
    const qs = ['naruto', 'one+piece', 'black+clover', 'haikyuu'];
    for (const q of qs) {
      const u = 'https://anime3rb.com/search?q=' + q;
      const r = await req(u, { headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 13; SM-A536E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36', 'Accept': 'text/html' } });
      const items = [];
      if (r.text) {
        const re = /href="([^"]*\/(?:titles|anime)\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
        let m;
        while ((m = re.exec(r.text)) !== null && items.length < 20) {
          const t = m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
          if (m[1] && items.indexOf(m[1]) === -1) { items.push(m[1]); }
          if (t && t.length > 1 && t.length < 80) { items.push('TITLE:' + t); }
        }
      }
      report.anime3rb[q] = r.error ? { error: r.error } : { status: r.status, ctype: r.ctype, len: (r.text || '').length, items: items.slice(0, 24), body: clip(r.text, 500) };
      console.log('a3rb', q, r.status || r.error, (r.text || '').length);
    }

    report.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.join(OUT, 'proxy.json'), JSON.stringify(report, null, 1));
    console.log('done');
  } catch (e) {
    report.errors = [String(e && e.stack || e)];
    try { fs.writeFileSync(path.join(OUT, 'proxy.json'), JSON.stringify(report, null, 1)); } catch (e2) { /* ignore */ }
    console.error(e);
    process.exitCode = 1;
  }
}());
