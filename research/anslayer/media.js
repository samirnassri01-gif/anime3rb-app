'use strict';
/* Probe the Anime Slayer backup CDN signed URLs from a clean network:
 * headers, redirects, status, content-type and the first bytes. */
const URLS = [
  'https://b3.ab-hunter.com:8443/naruto/1/s.mp4?token=aA1BNjGM8tBbTbl2IBvRbw&expires=1797550876&?',
  'https://b3.ab-hunter.com:8443/naruto/1/m.mp4?token=8uFLV_D7rnOr0lyG4yhAHA&expires=1797550876&?'
];
const UAS = {
  chrome: 'Mozilla/5.0 (Linux; Android 13; SM-A536E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
  okhttp: 'okhttp/4.12.0',
  vlc: 'VLC/3.0.20 LibVLC/3.0.20'
};
async function probe(url, label, headers) {
  const out = { label, url, headers };
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 20000);
    const res = await fetch(url, { headers, redirect: 'follow', signal: ctrl.signal });
    clearTimeout(t);
    out.status = res.status;
    out.finalUrl = res.url;
    out.respHeaders = {};
    res.headers.forEach((v, k) => { out.respHeaders[k] = v; });
    const buf = Buffer.from(await res.arrayBuffer());
    out.bytes = buf.length;
    out.hex = buf.slice(0, 64).toString('hex');
    out.head = buf.slice(0, 300).toString('utf8').replace(/[^\x20-\x7e]/g, '.');
  } catch (e) { out.error = String(e && e.message || e); }
  return out;
}
async function probeNoRedirect(url, headers) {
  try {
    const res = await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(20000) });
    return { status: res.status, location: res.headers.get('location'), headers: Object.fromEntries(res.headers) };
  } catch (e) { return { error: String(e && e.message || e) }; }
}
(async function () {
  const results = [];
  for (const url of URLS) {
    results.push({ stage: 'no-redirect', url, ...(await probeNoRedirect(url, { 'User-Agent': UAS.chrome, 'Range': 'bytes=0-127' })) });
    results.push(await probe(url, 'plain-range-chrome', { 'User-Agent': UAS.chrome, 'Range': 'bytes=0-127' }));
    results.push(await probe(url, 'range-referer-anslayer-okhttp', { 'User-Agent': UAS.okhttp, 'Range': 'bytes=0-127', 'Referer': 'https://anslayer.com/', 'Origin': 'https://anslayer.com' }));
    results.push(await probe(url, 'range-referer-app-okhttp', { 'User-Agent': UAS.okhttp, 'Range': 'bytes=0-127', 'Referer': 'https://anime-slayer.com/' }));
    results.push(await probe(url, 'plain-no-range-vlc', { 'User-Agent': UAS.vlc }));
    results.push(await probe(url, 'range-vlc-referer', { 'User-Agent': UAS.vlc, 'Range': 'bytes=0-127', 'Referer': 'https://anslayer.com/' }));
  }
  console.log(JSON.stringify(results, null, 1));
}());
