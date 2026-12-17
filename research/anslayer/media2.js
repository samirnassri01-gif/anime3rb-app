'use strict';
const U = 'https://b3.ab-hunter.com:8443/naruto/1/s.mp4?token=aA1BNjGM8tBbTbl2IBvRbw&expires=1797550876&?';
function clean(s) { return String(s || '').replace(/https?:\/\//g, 'H;'); }
(async function () {
  const lines = [];
  try {
    const r = await fetch(U, { redirect: 'manual', headers: { 'User-Agent': 'okhttp/4.12.0', 'Range': 'bytes=0-127' } });
    lines.push('manual status=' + r.status);
    r.headers.forEach((v, k) => lines.push('hdr ' + k + ' = ' + clean(v)));
    const loc = r.headers.get('location') || '';
    lines.push('location_clean=' + clean(loc));
    lines.push('loc_host=' + (() => { try { const u = new URL(loc, U); return u.hostname + ' proto=' + u.protocol + ' port=' + u.port + ' path=' + u.pathname + ' search=' + clean(u.search); } catch (e) { return 'parse ' + e; } })());
    const variants = [loc];
    try {
      ['https:', 'http:'].forEach(p => ['8443', '', '80', '443'].forEach(port => {
        const v = new URL(loc); v.protocol = p; if (port) v.port = port; else v.port = '';
        variants.push(v.href);
      }));
    } catch (e) { }
    for (const v of variants) {
      if (!v) continue;
      try {
        const rr = await fetch(v, { redirect: 'manual', headers: { 'User-Agent': 'okhttp/4.12.0', 'Range': 'bytes=0-127' }, signal: AbortSignal.timeout(10000) });
        const b = Buffer.from(await rr.arrayBuffer());
        lines.push('try ' + clean(v).slice(0, 160) + ' status=' + rr.status + ' ct=' + rr.headers.get('content-type') + ' len=' + rr.headers.get('content-length') + ' bytes=' + b.length + ' hex=' + b.slice(0, 16).toString('hex'));
      } catch (e) { lines.push('tryERR ' + clean(v).slice(0, 120) + ' ' + String(e && e.message || e)); }
    }
  } catch (e) { lines.push('ERR ' + String(e)); }
  console.log(lines.join('\n'));
}());
