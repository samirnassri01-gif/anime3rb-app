'use strict';
const fs=require('fs'),path=require('path');
const OUT=path.join(__dirname,'out2');fs.mkdirSync(OUT,{recursive:true});
const UA='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const report={at:new Date().toISOString(),routes:{},browser:{}};
async function get(url,headers,timeout){try{const r=await fetch(url,{headers:Object.assign({'User-Agent':UA,'Accept-Language':'ar,en;q=0.8'},headers||{}),redirect:'follow',signal:AbortSignal.timeout(timeout||30000)});const t=await r.text();return{status:r.status,len:t.length,ct:r.headers.get('content-type')||'',challenge:/Just a moment|Performing security verification|cf-chl|__cf_chl/i.test(t),head:t.slice(0,160),text:t};}catch(e){return{status:0,error:String(e&&e.message||e),len:0,text:''};}}
(async()=>{
 for(const [name,ua] of [['desktop',UA],['googlebot','Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'],['curl','curl/8.5.0']]){
  const r=await get('https://animerco.com/',{'User-Agent':ua});
  report.routes['plain_'+name]={status:r.status,len:r.len,challenge:r.challenge,ct:r.ct};
  if(!r.challenge&&r.status===200)fs.writeFileSync(path.join(OUT,'home-'+name+'.html'),r.text);
 }
 const enc=encodeURIComponent('https://animerco.com/');
 const proxies={allorigins:'https://api.allorigins.win/raw?url='+enc,codetabs:'https://api.codetabs.com/v1/proxy?quest='+enc,corsproxy:'https://corsproxy.io/?url='+enc};
 for(const k of Object.keys(proxies)){
  const r=await get(proxies[k]);
  report.routes['proxy_'+k]={status:r.status,len:r.len,challenge:r.challenge,ct:r.ct,head:r.head.slice(0,100)};
  if(!r.challenge&&r.status===200&&r.len>5000)fs.writeFileSync(path.join(OUT,'home-'+k+'.html'),r.text);
 }
 fs.writeFileSync(path.join(OUT,'report.json'),JSON.stringify(report,null,1));
 console.log('routes done');
 try{
  const {chromium}=require('playwright');
  const browser=await chromium.launch({headless:false,args:['--no-sandbox','--disable-blink-features=AutomationControlled','--disable-dev-shm-usage','--lang=ar']});
  const ctx=await browser.newContext({userAgent:UA,locale:'ar-MA',viewport:{width:1366,height:900},extraHTTPHeaders:{'Accept-Language':'ar,en;q=0.8'}});
  await ctx.addInitScript(()=>{Object.defineProperty(navigator,'webdriver',{get:()=>undefined});window.chrome={runtime:{}};Object.defineProperty(navigator,'languages',{get:()=>['ar','fr','en']});Object.defineProperty(navigator,'plugins',{get:()=>[1,2,3,4,5]});});
  const page=await ctx.newPage();
  const media=[];
  page.on('request',req=>{const u=req.url();if(req.resourceType()==='media'||/\.(m3u8|mp4)(\?|$)/i.test(u))media.push(u);});
  const resp=await page.goto('https://animerco.com/',{waitUntil:'domcontentloaded',timeout:60000});
  report.browser.homeStatus=resp?resp.status():0;
  let cleared=false;
  for(let i=0;i<45;i++){await page.waitForTimeout(1000);const title=await page.title().catch(()=>'');const bodylen=await page.evaluate(()=>document.body?document.body.innerHTML.length:0).catch(()=>0);if(i===0)report.browser.firstTitle=title;if(bodylen>20000&&!/لحظة|Just a moment|Performing security/i.test(title)){cleared=true;break;}}
  report.browser.cleared=cleared;
  report.browser.title=await page.title().catch(()=>'');
  report.browser.finalUrl=page.url();
  const html=await page.content();
  report.browser.htmlBytes=html.length;
  fs.writeFileSync(path.join(OUT,'home-browser.html'),html);
  const dom=await page.evaluate(()=>({anchors:Array.from(document.querySelectorAll('a[href]')).map(a=>({href:a.href,text:(a.textContent||'').trim().replace(/\s+/g,' ').slice(0,90)})),forms:Array.from(document.querySelectorAll('form')).map(f=>({action:f.action,inputs:Array.from(f.querySelectorAll('input,select')).map(i=>i.name+':'+i.type)}))})).catch(e=>({error:String(e)}));
  report.browser.anchors=dom.anchors?dom.anchors.slice(0,300):[];report.browser.forms=dom.forms||[];
  const cookies=await ctx.cookies();report.browser.cookieNames=cookies.map(c=>c.name);
  fs.writeFileSync(path.join(OUT,'cookies.json'),JSON.stringify(cookies,null,1));
  if(cleared){
   const all=dom.anchors||[];
   const seriesLinks=all.filter(a=>/animerco\.org\/tvshows\/|animerco\.org\/anime\/|animerco\.org\/series\//i.test(a.href));
   report.browser.seriesLinks=seriesLinks.slice(0,10);
   let sUrl=(seriesLinks.find(a=>/black.?clover/i.test(a.href+' '+a.text))||seriesLinks[0]||{}).href;
   if(!sUrl){const c=all.filter(a=>/black.?clover/i.test(decodeURIComponent(a.href+' '+a.text)));sUrl=(c[0]||{}).href;}
   report.browser.seriesUrl=sUrl||'';
   if(sUrl){
    const r2=await page.goto(sUrl,{waitUntil:'domcontentloaded',timeout:60000});
    await page.waitForTimeout(4000);
    report.browser.seriesStatus=r2?r2.status():0;
    fs.writeFileSync(path.join(OUT,'series-browser.html'),await page.content());
    const sd=await page.evaluate(()=>Array.from(document.querySelectorAll('a[href]')).map(a=>({href:a.href,text:(a.textContent||'').trim().replace(/\s+/g,' ').slice(0,90)})));
    const eps=sd.filter(a=>/episode|episodes|الحلقة/i.test(a.href+' '+a.text));
    report.browser.episodeLinks=eps.slice(0,30);
    const e1=eps.find(a=>/الحلقة\s*1(\D|$)/.test(a.text)||/-1\/?$|\/1\/?$/.test(a.href))||eps[0];
    report.browser.episodeUrl=e1?e1.href:'';
    if(e1){
     const r3=await page.goto(e1.href,{waitUntil:'domcontentloaded',timeout:60000});
     await page.waitForTimeout(6000);
     report.browser.episodeStatus=r3?r3.status():0;
     fs.writeFileSync(path.join(OUT,'episode-browser.html'),await page.content());
     report.browser.media=Array.from(new Set(media));
     report.browser.iframes=await page.evaluate(()=>Array.from(document.querySelectorAll('iframe')).map(f=>f.src||f.getAttribute('data-src')||''));
     report.browser.videos=await page.evaluate(()=>Array.from(document.querySelectorAll('video, video source')).map(v=>v.src||v.getAttribute('src')||'').filter(Boolean));
     report.browser.episodeAnchors=await page.evaluate(()=>Array.from(document.querySelectorAll('a[href]')).map(a=>({href:a.href,text:(a.textContent||'').trim().replace(/\s+/g,' ').slice(0,80)})).filter(a=>/server|سيرفر|تحميل|مشاهدة|quality|1080|720|480/i.test(a.href+' '+a.text)).slice(0,40));
     report.browser.bodyText=await page.evaluate(()=>document.body?document.body.innerText.slice(0,6000):'');
    }
   }
  }
  await browser.close();
 }catch(e){report.browser.error=String(e&&e.stack||e);}
 fs.writeFileSync(path.join(OUT,'report.json'),JSON.stringify(report,null,1));
 console.log('done',JSON.stringify({cleared:report.browser.cleared,err:report.browser.error||''}).slice(0,300));
})();
