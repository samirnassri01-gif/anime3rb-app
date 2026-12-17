'use strict';
const fs = require('fs');
const path = require('path');
let s = fs.readFileSync(path.join(__dirname, 'harness3.html'), 'utf8');
const lines = s.split('\n');
let fix1 = 0, fix2 = 0, fix3 = 0, fix4 = 0;
for (let i = 0; i < lines.length; i++) {
  if (/var m = \//.test(lines[i])) {
    lines[i] = "    var m = /:\\s*(\\d+)(?:\\s*-\\s*(\\d+))?/.exec(name);";
    fix1++;
  }
  if (/var tries = \[url\.replace/.test(lines[i])) {
    lines[i] = "          var tries = [url, url.split('\\\\').join('%5C'), url.replace(/\\\\/g, '/')];";
    fix2++;
  }
  if (/try \{ var u = new URL\(url\.replace/.test(lines[i])) {
    lines[i] = "          try { var u = new URL(url.split('\\\\').join('%5C')); if (u.hostname !== 'anslayer.com') { tries.push('https://anslayer.com/anime/public/api/f' + u.search); tries.push('https://anslayer.com/anime/public/api/f?n=' + encodeURIComponent(decodeURIComponent(u.search.split('n=')[1] || ''))); } } catch (e) {}";
    fix3++;
  }
  if (/var gr = await tf\(API \+ 'google\.php'/.test(lines[i])) {
    lines[i] = "      var gr = await tf(API + 'google.php', { headers: { 'Accept': '*/*' }, referrerPolicy: 'no-referrer', cache: 'no-store' }, 10000);";
    fix4++;
  }
}
s = lines.join('\n');
s = s.replace("var cr = await tf(vu.href, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'f=' + encodeURIComponent(f) + '&e=' + encodeURIComponent(e2) + '&inf=' + encodeURIComponent(inf) }, 15000);",
  "var cr; try { cr = await tf(vu.href, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'f=' + encodeURIComponent(f) + '&e=' + encodeURIComponent(e2) + '&inf=' + encodeURIComponent(inf), referrerPolicy: 'no-referrer' }, 15000); } catch (pe) { item.cdnPostErr = String(pe); cr = await tf(vu.href + '?f=' + encodeURIComponent(f) + '&e=' + encodeURIComponent(e2) + '&inf=' + encodeURIComponent(inf), { referrerPolicy: 'no-referrer' }, 15000); }");
fs.writeFileSync(path.join(__dirname, 'harness4.html'), s);
console.log('patch4 fixes', fix1, fix2, fix3, fix4, 'size', s.length);
