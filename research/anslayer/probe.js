'use strict';

/* Anime Slayer live probe: catalog API, episode server records, muilt/cdn
 * resolvers, and every candidate stream URL tested for a real video answer.
 * Output: research/anslayer/out/report.json */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const BASE = 'https://anslayer.com/anime/public/';
const STATIC_HDRS = {
  'Client-Id': 'android-app2',
  'Client-Secret': '7befba6263cc14c90d2f1d6da2c5cf9b251bfbbd',
  'Accept': 'application/json',
  'User-Agent': 'okhttp/4.12.0'
};
const OUT = path.join(__dirname, 'out');
fs.mkdirSync(OUT, { recursive: true });

const report = {
  startedAt: new Date().toISOString(),
  reachability: {},
  searches: {},
  details: {},
  episodes: {},
  resolvers: {},
  probes: [],
  errors: []
};

function clip(s, n) {
  s = String(s === undefined || s === null ? '' : s);
  return s.length > (n || 1500) ? s.slice(0, n || 1500) + '...[clip ' + s.length + ']' : s;
}
function log() { console.log.apply(console, arguments); }

async function raw(url, opts) {
  const o = opts || {};
  const headers = Object.assign({}, o.headers || {});
  const init = { method: o.method || 'GET', headers, redirect: 'manual', signal: AbortSignal.timeout(o.timeout || 25000) };
  if (o.body !== undefined) { init.body = o.body; }
  try {
    const res = await fetch(url, init);
    const h = {};
    res.headers.forEach(function (v, k) { h[k] = v; });
    const buf = Buffer.from(await res.arrayBuffer());
    return { ok: true, status: res.status, headers: h, ct: h['content-type'] || '', buf: buf, text: buf.toString('utf8'), location: h.location || '', url: url };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e), url: url };
  }
}

async function follow(url, opts, max) {
  let cur = url;
  const hops = [];
  for (let i = 0; i < (max || 6); i++) {
    const r = await raw(cur, opts);
    hops.push({ url: cur, status: r.status, ctype: r.ct, location: r.location, error: r.error });
    if (!r.ok) { return Object.assign({}, r, { hops: hops, finalUrl: cur }); }
    if (r.status >= 300 && r.status < 400 && r.location) {
      try { cur = new URL(r.location, cur).href; } catch (e) { return Object.assign({}, r, { hops: hops, finalUrl: cur }); }
      continue;
    }
    return Object.assign({}, r, { hops: hops, finalUrl: cur });
  }
  return { ok: false, error: 'too many redirects', hops: hops, finalUrl: cur };
}

function cors(headers) {
  const h = headers || {};
  return {
    acao: h['access-control-allow-origin'] || '',
    acah: h['access-control-allow-headers'] || '',
    acam: h['access-control-allow-methods'] || ''
  };
}

function aesEcbEncrypt(keyStr, plainStr) {
  const key = Buffer.from(keyStr, 'utf8').slice(0, 16);
  const c = crypto.createCipheriv('aes-128-ecb', key, null);
  c.setAutoPadding(true);
  return Buffer.concat([c.update(Buffer.from(plainStr, 'utf8')), c.final()]).toString('base64');
}

const INF_JSON = '{"uhy":"com.anslayer","dma":47,"mvd":"1.5.10","vko":"44D8B79265DDBB9C887320F64521A76D72F6D7D4"}';

function makeInf(googleSeed) {
  const g = String(googleSeed || '').trim();
  const keyStr = g.slice(0, 10) + '44D8B79265DDBB9C887320F64521A76D72F6D7D4'.slice(0, 22);
  const a = aesEcbEncrypt(keyStr, INF_JSON);
  return JSON.stringify({ a: a, b: g });
}

function rncryptorDecrypt(b64, password) {
  const env = Buffer.from(String(b64 || '').trim(), 'base64');
  if (env.length < 66) { throw new Error('rncryptor payload too short: ' + env.length); }
  const encSalt = env.subarray(2, 10);
  const hmacSalt = env.subarray(10, 18);
  const iv = env.subarray(18, 34);
  const ct = env.subarray(34, env.length - 32);
  const tag = env.subarray(env.length - 32);
  const encKey = crypto.pbkdf2Sync(password, encSalt, 10000, 32, 'sha1');
  const hmacKey = crypto.pbkdf2Sync(password, hmacSalt, 10000, 32, 'sha1');
  const hmac = crypto.createHmac('sha256', hmacKey).update(env.subarray(0, env.length - 32)).digest();
  let macOk = false;
  try { macOk = crypto.timingSafeEqual(hmac, tag); } catch (e) { macOk = false; }
  if (!macOk) { throw new Error('rncryptor hmac mismatch'); }
  const d = crypto.createDecipheriv('aes-256-cbc', encKey, iv);
  return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
}

function collectAnime(obj, out) {
  out = out || [];
  if (!obj || typeof obj !== 'object') { return out; }
  if (Array.isArray(obj)) { for (const x of obj) { collectAnime(x, out); } return out; }
  const keys = Object.keys(obj);
  const idKey = keys.find(function (k) { return /^(id|anime_id|mal_id)$/i.test(k) && typeof obj[k] !== 'object'; });
  const nameKey = keys.find(function (k) { return /(name|title)/i.test(k) && typeof obj[k] === 'string' && obj[k].trim(); });
  if (idKey && nameKey && keys.length < 40) {
    out.push(obj);
  }
  for (const k of keys) {
    if (obj[k] && typeof obj[k] === 'object') { collectAnime(obj[k], out); }
  }
  return out;
}

function firstNumericId(o) {
  if (!o) { return null; }
  for (const k of ['id', 'anime_id', 'mal_id']) {
    if (o[k] !== undefined && /^\d+$/.test(String(o[k]))) { return String(o[k]); }
  }
  return null;
}
function titleOf(o) {
  if (!o) { return ''; }
  for (const k of ['anime_name', 'name', 'title', 'en_name', 'english_name', 'arabic_name']) {
    if (typeof o[k] === 'string' && o[k].trim()) { return o[k].trim(); }
  }
  return '';
}

function prettyHeaders(h) {
  return {
    ct: h['content-type'] || '',
    len: h['content-length'] || '',
    server: h['server'] || '',
    cf: (h['cf-mitigated'] || h['cf-ray']) ? 'cf' : '',
    cors: cors(h)
  };
}

/* ---------- 1. reachability ---------- */

async function reach() {
  const r0 = await raw('https://anslayer.com/anime/public/google.php', { headers: Object.assign({}, STATIC_HDRS) });
  report.reachability.google = r0.ok ? {
    status: r0.status, headers: prettyHeaders(r0.headers), body: clip(r0.text, 200)
  } : { error: r0.error };
  const r1 = await raw('https://anslayer.com/anime/public/', { headers: STATIC_HDRS });
  report.reachability.root = r1.ok ? { status: r1.status, headers: prettyHeaders(r1.headers), body: clip(r1.text, 300) } : { error: r1.error };
  const r2 = await raw('https://anslayer.com/', { headers: Object.assign({ 'Accept': 'text/html' }, STATIC_HDRS) });
  report.reachability.home = r2.ok ? { status: r2.status, headers: prettyHeaders(r2.headers), body: clip(r2.text, 300) } : { error: r2.error };
  const r3 = await raw('https://anslayer.com/anime/public/configs/get-android-config', { headers: STATIC_HDRS });
  report.reachability.config = r3.ok ? { status: r3.status, headers: prettyHeaders(r3.headers), body: clip(r3.text, 3000) } : { error: r3.error };
  return r0.ok ? String(r0.text || '').trim() : '';
}

async function search(q) {
  const json = JSON.stringify({ list_type: 'anime_list', anime_name: q, limit: 30 });
  const url = BASE + 'animes/get-published-animes?json=' + encodeURIComponent(json);
  const r = await raw(url, { headers: STATIC_HDRS });
  if (!r.ok) { return { error: r.error }; }
  let parsed = null;
  try { parsed = JSON.parse(r.text); } catch (e) { parsed = null; }
  const items = parsed ? collectAnime(parsed) : [];
  const slim = items.slice(0, 40).map(function (o) {
    const s = {};
    for (const k of Object.keys(o)) {
      if (typeof o[k] !== 'object') { s[k] = o[k]; }
    }
    return s;
  });
  report.searches[q] = {
    status: r.status, headers: prettyHeaders(r.headers),
    rawKeys: parsed && typeof parsed === 'object' ? Object.keys(parsed) : [],
    rawPreview: clip(r.text, 2500),
    items: slim
  };
  return { status: r.status, items: items, raw: r.text };
}

async function details(animeId) {
  const url = BASE + 'anime/get-anime-details?anime_id=' + encodeURIComponent(animeId) + '&fetch_episodes=Yes&more_info=Yes';
  const r = await raw(url, { headers: STATIC_HDRS });
  if (!r.ok) { return { error: r.error }; }
  let parsed = null;
  try { parsed = JSON.parse(r.text); } catch (e) { parsed = null; }
  const epArrays = [];
  (function walk(o, pth) {
    if (!o || typeof o !== 'object') { return; }
    if (Array.isArray(o)) {
      if (o.length && typeof o[0] === 'object' && ('id' in o[0] || 'episode_id' in o[0] || 'episode_number' in o[0] || 'number' in o[0])) {
        epArrays.push({ path: pth, count: o.length, sample: o.slice(0, 3), keys: Object.keys(o[0]) });
      }
      for (let i = 0; i < o.length && i < 2; i++) { walk(o[i], pth + '[' + i + ']'); }
      return;
    }
    for (const k of Object.keys(o)) { walk(o[k], pth + '.' + k); }
  })(parsed, '');
  report.details[String(animeId)] = {
    status: r.status, headers: prettyHeaders(r.headers),
    rawPreview: clip(r.text, 4000),
    topKeys: parsed && typeof parsed === 'object' ? Object.keys(parsed) : [],
    episodeArrays: epArrays.map(function (a) { return { path: a.path, count: a.count, keys: a.keys, sample: a.sample }; })
  };
  return { raw: r.text, parsed: parsed, epArrays: epArrays };
}

async function episodeServers(animeId, episodeIds) {
  const json = JSON.stringify({ anime_id: Number(animeId), episode_ids: episodeIds.map(Number), limit: 1 });
  const r = await raw(BASE + 'episodes/get-episodes-new', {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/x-www-form-urlencoded' }, STATIC_HDRS),
    body: 'json=' + encodeURIComponent(json)
  });
  const key = animeId + ':' + episodeIds.join(',');
  if (!r.ok) { report.episodes[key] = { error: r.error }; return null; }
  let parsed = null;
  try { parsed = JSON.parse(r.text); } catch (e) { parsed = null; }
  report.episodes[key] = {
    status: r.status, headers: prettyHeaders(r.headers),
    rawPreview: clip(r.text, 6000),
    parsed: parsed && parsed
  };
  return parsed;
}

/* ---------- resolvers ---------- */

const MEDIA_UA = 'Mozilla/5.0 (Linux; Android 13; SM-A536E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';

function findStrings(obj, out) {
  out = out || [];
  if (typeof obj === 'string') { out.push(obj); return out; }
  if (obj && typeof obj === 'object') {
    for (const k of Object.keys(obj)) { findStrings(obj[k], out); }
  }
  return out;
}

function urlCandidates(text) {
  const out = [];
  const re = /https?:\/\/[^\s"'<>\\)]+/g;
  let m;
  while ((m = re.exec(String(text))) !== null) {
    const u = m[0].replace(/&amp;/g, '&');
    if (out.indexOf(u) === -1) { out.push(u); }
  }
  return out;
}

async function probeOne(url, label, source, depth, seen) {
  depth = depth || 0;
  seen = seen || {};
  if (!url || seen[url]) { return null; }
  seen[url] = true;
  const rec = { label: label || '', source: source || '', url: url, depth: depth, hops: [], status: 0, ctype: '', len: '', playable: false, kind: '', note: '' };
  let r = await follow(url, {
    headers: { 'User-Agent': MEDIA_UA, 'Accept': '*/*', 'Range': 'bytes=0-2047' }
  });
  if (!r.ok) { rec.note = 'error: ' + r.error; report.probes.push(rec); return rec; }
  /* a partial range answer for a text page (html, m3u8) would cut what we
   * need to read: ask again for the whole small body */
  if (r.status === 206 && (/html|mpegurl|text\//i.test(r.ct || '') || /#EXTM3U/.test((r.text || '').slice(0, 20)))) {
    r = await follow(url, { headers: { 'User-Agent': MEDIA_UA, 'Accept': '*/*' } });
    if (!r.ok) { rec.note = 'error: ' + r.error; report.probes.push(rec); return rec; }
  }
  rec.hops = r.hops.map(function (h) { return h.url + ' -> ' + (h.status || h.error); });
  rec.finalUrl = r.finalUrl;
  rec.status = r.status;
  rec.ctype = r.ct;
  rec.len = r.headers['content-length'] || '';
  rec.cors = cors(r.headers);
  const head = r.buf.subarray(0, 64);
  rec.bytesHex = head.slice(0, 16).toString('hex');
  const txt = r.text || '';

  if (/^#EXTM3U/.test(txt.trim())) {
    rec.kind = 'hls';
    rec.playable = r.status === 200 || r.status === 206;
    const lines = txt.split(/\r?\n/).map(function (x) { return x.trim(); }).filter(function (x) { return x && x.charAt(0) !== '#'; });
    rec.manifestLines = lines.length;
    if (lines.length) {
      let next = lines[0];
      try { next = new URL(next, r.finalUrl || url).href; } catch (e) { /* keep */ }
      rec.firstChild = next;
      const c = await probeOne(next, (label || '') + ' [hls child]', source + ':hls', depth + 1, seen);
      rec.child = c ? { url: c.url, status: c.status, ctype: c.ctype, kind: c.kind, playable: c.playable, note: c.note } : null;
    }
    report.probes.push(rec);
    return rec;
  }

  if (/video\//i.test(rec.ctype) || (head.toString('latin1').indexOf('ftyp') !== -1) || (head.toString('latin1').indexOf('moov') !== -1 && depth > 0)) {
    rec.kind = head.toString('latin1').indexOf('ftyp') !== -1 ? 'mp4' : 'video';
    rec.playable = (r.status === 200 || r.status === 206);
    report.probes.push(rec);
    return rec;
  }

  if (/mpegurl|m3u8/i.test(rec.ctype)) {
    rec.kind = 'hls-other';
    rec.playable = r.status === 200 || r.status === 206;
    report.probes.push(rec);
    return rec;
  }

  if (/html|text\//i.test(rec.ctype) || /<html|<!doctype/i.test(txt.slice(0, 200))) {
    rec.kind = 'html';
    rec.note = 'page, not media';
    const found = [];
    const reM = /https?:\\?\/\\?\/[^"'\\\s<>]+?\.(?:m3u8|mp4)(?:\?[^"'\\\s<>]*)?/gi;
    let mm;
    while ((mm = reM.exec(txt)) !== null) {
      const u = mm[0].replace(/\\\//g, '/').replace(/&amp;/g, '&');
      if (found.indexOf(u) === -1) { found.push(u); }
    }
    const ifr = [];
    const reI = /(?:src|data-src|href)\s*=\s*["']([^"']+)["']/gi;
    let mi;
    while ((mi = reI.exec(txt)) !== null && ifr.length < 25) {
      const h = mi[1];
      if (/\.(m3u8|mp4)(\?|$)/i.test(h) || /embed|player|stream|download|mediafire|streamtape|tapecontent|ok\.ru|okru|vk\.com|vidmoly|voe|dood|pixeldrain|vinovo|goodstream/i.test(h)) {
        if (ifr.indexOf(h) === -1) { ifr.push(h); }
      }
    }
    rec.linksFound = found.map(function (u) { return clip(u, 300); });
    rec.refsFound = ifr.slice(0, 10).map(function (u) { return clip(u, 300); });
    if (depth < 1) {
      for (const u of found.slice(0, 4)) {
        await probeOne(u, (label || '') + ' [page link]', source + ':page', depth + 1, seen);
      }
      for (const h of ifr.slice(0, 6)) {
        if (/^(javascript|mailto):/i.test(h)) { continue; }
        let abs = h;
        try { abs = new URL(h, r.finalUrl || url).href; } catch (e) { continue; }
        if (!/^https?:/i.test(abs)) { continue; }
        await probeOne(abs, (label || '') + ' [page ref]', source + ':page', depth + 1, seen);
      }
    }
    report.probes.push(rec);
    return rec;
  }

  rec.kind = 'binary-other';
  rec.playable = false;
  rec.note = 'not video: ' + rec.ctype + ' head=' + head.slice(0, 12).toString('hex');
  report.probes.push(rec);
  return rec;
}

async function resolveMuilt(url, googleSeed) {
  const key = 'muilt:' + clip(url, 160);
  const entry = { url: url, attempts: [] };
  report.resolvers[key] = entry;
  let norm = String(url || '').replace(/\\/g, '/');
  const variants = [];
  if (norm) { variants.push(norm); }
  try {
    const u = new URL(norm);
    if (/reslayer\.com$/i.test(u.hostname) || u.hostname !== 'anslayer.com') {
      const canon = 'https://anslayer.com/anime/public/api/f' + u.search;
      if (variants.indexOf(canon) === -1) { variants.push(canon); }
      const alt = 'https://anslayer.com/anime/public/f' + u.search;
      if (variants.indexOf(alt) === -1) { variants.push(alt); }
    }
  } catch (e) { /* keep raw */ }

  let urls = [];
  for (const v of variants) {
    const r = await raw(v, { headers: Object.assign({ 'Accept': 'application/json, text/plain, */*' }, STATIC_HDRS) });
    if (!r.ok) { entry.attempts.push({ url: v, error: r.error }); continue; }
    let parsed = null;
    try { parsed = JSON.parse(r.text); } catch (e) { parsed = null; }
    const list = parsed ? findStrings(parsed).filter(function (s) { return /^https?:\/\//i.test(s); }) : urlCandidates(r.text);
    entry.attempts.push({ url: v, status: r.status, headers: prettyHeaders(r.headers), ctype: r.ct, parsed: parsed ? true : false, count: list.length, bodyPreview: clip(r.text, 1500), urls: list.map(function (x) { return clip(x, 400); }) });
    for (const x of list) { if (urls.indexOf(x) === -1) { urls.push(x); } }
  }
  try {
    const u = new URL(norm);
    const n = u.searchParams.get('n') || (/\?n=([^&]+)/.exec(norm) || [])[1] || '';
    if (n && googleSeed) {
      const fw = norm.replace(/\/f2(\?|$)/, '/fw$1').replace(/\/f(\?|$)/, '/fw$1');
      const inf = makeInf(googleSeed);
      const body = 'n=' + encodeURIComponent(n) + '&inf=' + encodeURIComponent(inf);
      const r = await raw(fw, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/json, text/plain, */*' }, STATIC_HDRS), body: body });
      if (r.ok) {
        let dec = null; let decErr = '';
        try {
          const pw = Buffer.from('Z25zcmZhZy1naGgyPkU8Vg==', 'base64').toString('utf8') + 'Ba=L%;]3BJ~+N~K';
          dec = rncryptorDecrypt(r.text, pw);
        } catch (e) { decErr = String(e && e.message || e); }
        entry.fwAttempt = { url: fw, status: r.status, headers: prettyHeaders(r.headers), bodyPreview: clip(r.text, 800), decrypted: dec ? clip(dec, 3000) : null, decErr: decErr };
        if (dec) {
          const list = urlCandidates(dec);
          for (const x of list) { if (urls.indexOf(x) === -1) { urls.push(x); } }
        }
      }
    }
  } catch (e2) { entry.fwAttempt = { error: String(e2 && e2.message || e2) }; }
  entry.urls = urls;
  return urls;
}

async function resolveCdn(vqUrl, googleSeed) {
  const key = 'cdn:' + clip(vqUrl, 160);
  const entry = { url: vqUrl, attempts: [] };
  report.resolvers[key] = entry;
  let f = '', e = '';
  try {
    const u = new URL(vqUrl);
    f = u.searchParams.get('f') || '';
    e = u.searchParams.get('e') || '';
  } catch (err) { entry.parseError = String(err); }
  entry.f = f; entry.e = e;
  const direct = await raw(vqUrl, { headers: Object.assign({ 'Accept': '*/*' }, STATIC_HDRS) });
  entry.direct = direct.ok ? { status: direct.status, ctype: direct.ct, bodyPreview: clip(direct.text, 300) } : { error: direct.error };
  if (!googleSeed) { entry.note = 'no google seed'; return []; }
  const inf1 = makeInf(googleSeed);
  const r = await raw(BASE + 'v-qs.php', {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/x-www-form-urlencoded', 'Accept': '*/*' }, STATIC_HDRS),
    body: 'f=' + encodeURIComponent(f) + '&e=' + encodeURIComponent(e) + '&inf=' + encodeURIComponent(inf1)
  });
  let dec = null, decErr = '';
  if (r.ok) {
    try { dec = rncryptorDecrypt(r.text, 'android-app9>E>VBa=X%;[5BX~=Q~K'); }
    catch (err) { decErr = String(err && err.message || err); }
  }
  entry.vqs = r.ok ? {
    status: r.status, headers: prettyHeaders(r.headers), ctype: r.ct,
    bodyPreview: clip(r.text, 600), decrypted: dec ? clip(dec, 3000) : null, decErr: decErr
  } : { error: r.error };
  return dec ? urlCandidates(dec) : [];
}

/* ---------- run ---------- */

(async function () {
  try {
    log('reach');
    const seed = await reach();
    report.googleSeed = clip(seed, 100);
    log('seed=', seed);

    log('search');
    const queries = ['naruto', 'one piece', 'death note', 'bleach', 'black clover', 'haikyuu', 'fumetsu no anata e'];
    const found = {};
    for (const q of queries) {
      const res = await search(q);
      log('search', q, res.error || ('status ' + res.status + ' items ' + (res.items || []).length));
      if (res.items && res.items.length) { found[q] = res.items; }
    }

    const picks = [];
    function addPick(label, id, q) {
      if (!id) { return; }
      if (picks.some(function (p) { return p.id === String(id); })) { return; }
      picks.push({ label: label, id: String(id), q: q });
    }
    function bestFrom(q, re) {
      const list = found[q] || [];
      const hit = list.find(function (o) { return re.test(titleOf(o)); }) || list[0];
      return hit ? firstNumericId(hit) : null;
    }
    addPick('death note', '485', 'death note');
    addPick('naruto', bestFrom('naruto', /naruto/i), 'naruto');
    addPick('one piece', '2025', 'one piece');
    addPick('one piece (search)', bestFrom('one piece', /one piece/i), 'one piece');
    addPick('fumetsu', bestFrom('fumetsu no anata e', /fumetsu/i), 'fumetsu no anata e');
    addPick('bleach', bestFrom('bleach', /bleach/i), 'bleach');
    log('picks', JSON.stringify(picks));

    const probeJobs = [];
    for (const p of picks.slice(0, 5)) {
      log('details', p.label, p.id);
      const d = await details(p.id);
      let epId = null, epNum = null;
      if (d && d.parsed) {
        const eps = (function find(x) {
          if (!x || typeof x !== 'object') { return null; }
          if (Array.isArray(x) && x.length && typeof x[0] === 'object' && ('id' in x[0]) && (('episode_number' in x[0]) || ('number' in x[0]) || ('episode' in x[0]) || ('name' in x[0]))) { return x; }
          for (const k of Object.keys(x)) { const r = find(x[k]); if (r) { return r; } }
          return null;
        })(d.parsed);
        const list = eps || [];
        report.details[String(p.id)].episodeCount = list.length;
        report.details[String(p.id)].episodeSample = list.slice(0, 5);
        const wantNum = p.label === 'death note' ? 6 : 1;
        let target = list.find(function (x) { return String(x.episode_number || x.number || x.episode || '') === String(wantNum); }) || list[0];
        if (target && target.id) {
          epId = String(target.id); epNum = String(target.episode_number || target.number || target.episode || '');
        }
        report.details[String(p.id)].pickedEpisode = { id: epId, num: epNum, target: target ? clip(JSON.stringify(target), 500) : null };
      }
      if (!epId) { log('no episode id for', p.id); continue; }
      log('episode servers', p.label, p.id, epId);
      const serv = await episodeServers(p.id, [epId]);
      const records = [];
      (function walk(x) {
        if (!x || typeof x !== 'object') { return; }
        if (Array.isArray(x)) {
          for (const y of x) {
            if (y && typeof y === 'object' && (y.type || y.url) && /^https?:/i.test(String(y.url || ''))) { records.push(y); }
            walk(y);
          }
          return;
        }
        for (const k of Object.keys(x)) { walk(x[k]); }
      })(serv);
      report.episodes[p.id + ':' + epId].records = records.map(function (r) {
        const s = {}; for (const k of Object.keys(r)) { if (typeof r[k] !== 'object') { s[k] = r[k]; } } return s;
      });
      report.episodes[p.id + ':' + epId].label = p.label;
      const muiltUrls = [], cdnUrls = [];
      for (const rec of records) {
        const t = String(rec.type || rec.name || '').toLowerCase();
        const u = String(rec.url || '');
        if (t.indexOf('muilt') !== -1 || t.indexOf('multi') !== -1) { muiltUrls.push(u); }
        else if (t.indexOf('cdn') !== -1) { cdnUrls.push(u); }
        else if (/\.(mp4|m3u8)(\?|$)/i.test(u)) { probeJobs.push({ url: u, label: t || 'record', source: p.label + ':record' }); }
      }
      for (const u of muiltUrls) {
        log('muilt', u);
        const list = await resolveMuilt(u, seed);
        report.episodes[p.id + ':' + epId].muilt = (report.episodes[p.id + ':' + epId].muilt || []).concat([{ url: u, resolved: list.length }]);
        for (const x of list) { probeJobs.push({ url: x, label: p.label + ' ep' + epNum + ' muilt', source: p.label + ':muilt' }); }
      }
      for (const u of cdnUrls) {
        log('cdn', u);
        const list = await resolveCdn(u, seed);
        report.episodes[p.id + ':' + epId].cdn = (report.episodes[p.id + ':' + epId].cdn || []).concat([{ url: u, resolved: list.length }]);
        for (const x of list) { probeJobs.push({ url: x, label: p.label + ' ep' + epNum + ' cdn ' + (/\/m\.mp4/.test(x) ? 'low' : /\/s\.mp4/.test(x) ? 'medium' : /\/h\.mp4/.test(x) ? 'high' : /\/hh\.mp4/.test(x) ? 'veryhigh' : 'media'), source: p.label + ':cdn' }); }
      }
    }

    log('probing', probeJobs.length, 'candidates');
    const seen = {};
    for (const j of probeJobs.slice(0, 60)) {
      const rec = await probeOne(j.url, j.label, j.source, 0, seen);
      if (rec) { log('probe', rec.status, rec.playable ? 'PLAY' : '-', rec.kind, clip(rec.url, 110)); }
    }

    report.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1));
    log('done, probes=', report.probes.length);
  } catch (e) {
    report.errors.push(String(e && e.stack || e));
    try { fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1)); } catch (e2) { /* ignore */ }
    console.error(e);
    process.exitCode = 1;
  }
}());
