/* =====================================================================
 * 🔒 PROTECTED CORE — DO NOT EDIT THE UPDATE/DELIVERY SYSTEM
 * Owner approval required before ANY change to this file's update flow.
 * Keep version/cache constants synchronized with index.html and release.json.
 * Forbidden without explicit project-owner approval:
 * - changing cache naming, CORE_ASSETS, install/activate/fetch lifecycle;
 * - changing version checks, release metadata validation or waiting-worker selection;
 * - changing MZP_GET_VERSION / MZP_SKIP_WAITING / MZP_APPROVE_UPDATE protocol;
 * - changing persistent approval storage or the user's explicit consent gate;
 * - deleting old caches, migration/legacy bridge, fallback delivery or reload logic;
 * - automatic activation/reload that bypasses user confirmation.
 * Past regressions to guard against:
 * 1) querying active worker instead of waiting candidate;
 * 2) approval message not actually activating the waiting worker;
 * 3) old cached clients lacking an update prompt;
 * 4) broken legacy-bridge cleanup/installation syntax.
 * UI, content and styling changes must not alter this contract.
 * ===================================================================== */
const APP_VERSION='1.2.116';
const CACHE_NAME='moy-zikr-pro-v268';
const CONSENT_DB = 'mzp-update-control';
// One-time owner-authorized emergency recovery: install and activate 1.2.98 without a prompt.
const AUTO_APPROVE_VERSION='1.2.98';
const CORE_ASSETS = ['./','./index.html','./release-history.json','./release.json'];
function readApprovedVersion(){return new Promise(resolve=>{if(!self.indexedDB){resolve(null);return;}const r=indexedDB.open(CONSENT_DB,1);r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains('meta'))r.result.createObjectStore('meta');};r.onerror=()=>resolve(null);r.onsuccess=()=>{const db=r.result;try{const q=db.transaction('meta','readonly').objectStore('meta').get('approvedVersion');q.onsuccess=()=>{resolve(q.result||null);db.close();};q.onerror=()=>{resolve(null);db.close();};}catch(_){db.close();resolve(null);}};});}
function writeApprovedVersion(v){return new Promise((resolve,reject)=>{if(!self.indexedDB){reject(new Error('Persistent approval storage unavailable'));return;}const r=indexedDB.open(CONSENT_DB,1);r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains('meta'))r.result.createObjectStore('meta');};r.onerror=()=>reject(r.error);r.onsuccess=()=>{const db=r.result;const tx=db.transaction('meta','readwrite');tx.objectStore('meta').put(v,'approvedVersion');tx.oncomplete=()=>{db.close();resolve(true);};tx.onerror=()=>{const e=tx.error;db.close();reject(e);};tx.onabort=()=>{db.close();reject(new Error('Approval transaction aborted'));};};});}
/* 🔒 PROTECTED: legacy-client migration/update bridge. Do not remove or alter without owner approval. */
async function installLegacyConsentBridge(){
 const keys=(await caches.keys()).filter(k=>k.startsWith('moy-zikr-pro-')&&k!==CACHE_NAME);
 const bridge="<script id=\"mzp-legacy-consent-bridge-v2\">\n(function(){\n const cmp=function(a,b){const x=String(a||\"0\").split(\".\").map(Number),y=String(b||\"0\").split(\".\").map(Number);for(let i=0;i<Math.max(x.length,y.length);i++){const d=(x[i]||0)-(y[i]||0);if(d)return d;}return 0;};\n const app=(document.documentElement.innerHTML.match(/const APP_VERSION='([^']+)'/)||[])[1]||\"0\";\n let busy=false;\n const send=function(worker,type,version,timeoutMs){return new Promise(resolve=>{const ch=new MessageChannel();const timer=setTimeout(()=>{ch.port1.close();resolve(null);},timeoutMs||8000);ch.port1.onmessage=e=>{clearTimeout(timer);ch.port1.close();resolve(e.data||null);};try{worker.postMessage({type:type,version:version},[ch.port2]);}catch(_){clearTimeout(timer);ch.port1.close();resolve(null);}});};\n const makeFallback=function(release,installed){\n  let modal=document.getElementById(\"mzpLegacyUpdateModal\");\n  if(modal)return modal;\n  modal=document.createElement(\"div\");modal.id=\"mzpLegacyUpdateModal\";\n  modal.style.cssText=\"position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.72);display:flex;align-items:center;justify-content:center;padding:20px;font:16px -apple-system,BlinkMacSystemFont,sans-serif\";\n  const panel=document.createElement(\"div\");panel.style.cssText=\"width:min(100%,390px);background:#19231f;color:#f5f7f6;border:1px solid #43534c;border-radius:20px;padding:22px;box-shadow:0 20px 70px #0008\";\n  const title=document.createElement(\"h2\");title.textContent=release.title||\"Доступно обновление AZKAR\";title.style.cssText=\"font-size:20px;margin:0 0 10px\";\n  const version=document.createElement(\"p\");version.textContent=\"Версия \"+installed+\" → \"+release.version;version.style.cssText=\"margin:0 0 12px;color:#aab8b1;font-size:13px\";\n  const list=document.createElement(\"ul\");list.style.cssText=\"padding-left:20px;margin:0 0 18px;font-size:14px;line-height:1.5\";\n  (Array.isArray(release.changes)?release.changes:[]).forEach(function(item){const li=document.createElement(\"li\");li.textContent=typeof item===\"string\"?item:String(item.description||item.title||\"\");list.appendChild(li);});\n  const actions=document.createElement(\"div\");actions.style.cssText=\"display:flex;gap:10px\";\n  const later=document.createElement(\"button\");later.textContent=\"Позже\";later.style.cssText=\"flex:1;padding:13px;border:1px solid #59665f;border-radius:12px;background:transparent;color:inherit;font-weight:700\";\n  const now=document.createElement(\"button\");now.textContent=\"Обновить\";now.style.cssText=\"flex:1;padding:13px;border:0;border-radius:12px;background:#347fe8;color:white;font-weight:800\";\n  actions.append(later,now);panel.append(title,version,list,actions);modal.appendChild(panel);document.body.appendChild(modal);\n  return modal;\n };\n const check=async function(){\n  if(busy||!navigator.onLine||document.visibilityState!==\"visible\")return;\n  busy=true;\n  try{\n   const reg=await navigator.serviceWorker.getRegistration();if(!reg)return;\n   let worker=reg.waiting||(reg.installing&&reg.installing.state===\"installed\"?reg.installing:null);\n   if(!worker){try{await reg.update();}catch(_){}worker=reg.waiting||(reg.installing&&reg.installing.state===\"installed\"?reg.installing:null);}\n   if(!worker)return;\n   const info=await send(worker,\"MZP_GET_VERSION\");if(!info||!info.version)return;\n   const response=await fetch(\"./release.json?legacy-bridge=\"+Date.now(),{cache:\"no-store\"});if(!response.ok)return;\n   const release=await response.json();if(release.version!==info.version)return;\n   const installed=localStorage.getItem(\"mzp_installed_app_version\")||app;\n   if(cmp(release.version,installed)<=0)return;\n   const existing=document.getElementById(\"appUpdateModal\");\n   if(existing&&existing.classList.contains(\"visible\"))return;\n   let modal=existing, later=document.getElementById(\"appUpdateLater\"), now=document.getElementById(\"appUpdateNow\");\n   if(!modal||!later||!now){modal=makeFallback(release,installed);later=modal.querySelector(\"button:first-of-type\");now=modal.querySelector(\"button:last-of-type\");}\n   if(existing){\n    const from=document.getElementById(\"appUpdateFrom\"),to=document.getElementById(\"appUpdateTo\"),title=document.getElementById(\"appUpdateTitle\"),desc=document.getElementById(\"appUpdateDescription\"),list=document.getElementById(\"appUpdateChanges\");\n    if(from)from.textContent=installed;if(to)to.textContent=release.version;if(title)title.textContent=release.title||\"Доступно новое обновление\";if(desc)desc.textContent=\"В новой версии:\";\n    if(list){list.replaceChildren();(Array.isArray(release.changes)?release.changes:[]).forEach(function(change){const li=document.createElement(\"li\");li.textContent=typeof change===\"string\"?change:String(change.description||change.title||\"\");list.appendChild(li);});}\n    modal.classList.add(\"visible\");modal.setAttribute(\"aria-hidden\",\"false\");\n   }else modal.style.display=\"flex\";\n   later.onclick=function(){try{sessionStorage.setItem(\"mzp_update_snoozed_version\",release.version);}catch(_){}if(existing){modal.classList.remove(\"visible\");modal.setAttribute(\"aria-hidden\",\"true\");}else modal.remove();};\n   now.onclick=async function(){\n    now.disabled=true;now.textContent=\"Устанавливаем…\";\n    const result=await send(worker,\"MZP_SKIP_WAITING\",release.version,12000);\n    if(result&&result.ok){now.textContent=\"Перезапускаем…\";setTimeout(function(){location.reload();},700);}\n    else{now.disabled=false;now.textContent=\"Повторить обновление\";}\n   };\n  }catch(e){console.warn(\"AZKAR legacy update bridge:\",e);}finally{busy=false;}\n };\n setTimeout(check,900);window.addEventListener(\"focus\",check);window.addEventListener(\"pageshow\",check);window.addEventListener(\"online\",check);document.addEventListener(\"visibilitychange\",check);setInterval(check,15000);\n})();\n</script>";
 for(const key of keys){
  const cache=await caches.open(key);const response=await cache.match('./index.html');if(!response)continue;
  let source=await response.clone().text();
  const bridgeStart=source.indexOf('<script id="mzp-legacy-consent-bridge');
  if(bridgeStart>=0){const bridgeEnd=source.indexOf('</script>',bridgeStart);if(bridgeEnd>=0)source=source.slice(0,bridgeStart)+source.slice(bridgeEnd+9);}
  if(source.includes('mzp-legacy-consent-bridge-v2'))continue;
  if(!source.includes('</body>'))continue;
  const updated=source.replace('</body>',bridge+'</body>');
  const headers=new Headers(response.headers);headers.set('content-type','text/html; charset=utf-8');
  await cache.put('./index.html',new Response(updated,{status:200,headers}));
 }
}
/* 🔒 PROTECTED UPDATE LIFECYCLE: install, asset/version validation and cache migration. */
self.addEventListener('install',event=>event.waitUntil((async()=>{
 const cache=await caches.open(CACHE_NAME);
 const responses=await Promise.all(CORE_ASSETS.map(async path=>{
  const url=new URL(path,self.registration.scope);url.searchParams.set('build',APP_VERSION);
  const response=await fetch(url.href,{cache:'no-store'});if(!response.ok)throw Error('Asset unavailable: '+path);
  if(path==='.'||path==='./'||path==='./index.html'){const source=await response.clone().text();if(!source.includes("const APP_VERSION='"+APP_VERSION+"';"))throw Error('HTML version mismatch');}
  if(path==='./release.json'&&(await response.clone().json()).version!==APP_VERSION)throw Error('Release mismatch');
  // Internal releases are intentionally absent from the public changelog.
  // Service Worker installation must not depend on a public history entry.
  return response;
 }));
 await Promise.all(CORE_ASSETS.map((path,i)=>cache.put(path,responses[i])));
 await installLegacyConsentBridge();
 // One-time emergency recovery only; all later releases return to explicit approval.
 if(APP_VERSION===AUTO_APPROVE_VERSION){
  await writeApprovedVersion(APP_VERSION);
  const oldCaches=await caches.keys();
  await Promise.all(oldCaches.filter(k=>k.startsWith('moy-zikr-pro-')&&k!==CACHE_NAME).map(k=>caches.delete(k)));
  await self.skipWaiting();
 }
})()));
/* 🔒 PROTECTED UPDATE PROTOCOL: message names, ports, approval persistence and activation are contractual. */
self.addEventListener('message',event=>{
 const type=event.data?.type;
 if(type==='MZP_GET_VERSION')event.ports[0]?.postMessage({version:APP_VERSION});
 if(type==='MZP_SKIP_WAITING'){const port=event.ports?.[0];event.waitUntil((async()=>{try{await writeApprovedVersion(APP_VERSION);const keys=await caches.keys();await Promise.all(keys.filter(k=>k.startsWith('moy-zikr-pro-')&&k!==CACHE_NAME).map(k=>caches.delete(k)));await self.skipWaiting();port?.postMessage({ok:true,version:APP_VERSION});}catch(e){port?.postMessage({ok:false,error:String(e?.message||e)});}})());}
 if(type==='MZP_APPROVE_UPDATE'){const port=event.ports?.[0];event.waitUntil((async()=>{try{if(event.data?.version!==APP_VERSION)throw Error('Release version mismatch');await writeApprovedVersion(APP_VERSION);const keys=await caches.keys();await Promise.all(keys.filter(k=>k.startsWith('moy-zikr-pro-')&&k!==CACHE_NAME).map(k=>caches.delete(k)));port?.postMessage({ok:true,version:APP_VERSION});}catch(e){port?.postMessage({ok:false,error:String(e?.message||e)});}})());}
});
/* 🔒 PROTECTED UPDATE LIFECYCLE: activation/claim behavior. */
self.addEventListener('activate',event=>event.waitUntil((async()=>{
 await self.clients.claim();
 if(APP_VERSION===AUTO_APPROVE_VERSION){
  // Refresh open installed-app windows once so the newly approved shell is loaded.
  const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
  await Promise.all(windows.map(async client=>{try{await client.navigate(client.url);}catch(_){}}));
 }
})()));
/* 🔒 PROTECTED DELIVERY ROUTING: navigation/cache selection preserves the last user-approved release. */
self.addEventListener('fetch',event=>{
 const request=event.request;if(request.method!=='GET')return;const url=new URL(request.url);if(url.origin!==self.location.origin)return;
 if(/\/release(?:-history)?\.json$/.test(url.pathname)){event.respondWith(fetch(request,{cache:'no-store'}).catch(()=>Response.error()));return;}
 if(request.mode==='navigate'){event.respondWith((async()=>{
  const current=await caches.open(CACHE_NAME),currentHtml=await current.match('./index.html'),approved=await readApprovedVersion();
  if(approved===APP_VERSION)return currentHtml||Response.error();
  const keys=(await caches.keys()).filter(k=>k.startsWith('moy-zikr-pro-')&&k!==CACHE_NAME);
  const pages=[];
  for(const key of keys){
   const previous=await caches.open(key),page=await previous.match('./index.html');
   if(!page)continue;
   const source=await page.clone().text();
   const match=source.match(/const APP_VERSION='([^']+)'/);
   pages.push({key,page,version:match?.[1]||'0'});
  }
  const previouslyApproved=await readApprovedVersion();
  if(previouslyApproved){
   const approvedPage=pages.find(item=>item.version===previouslyApproved);
   if(approvedPage)return approvedPage.page;
  }
  // Without a saved approval (legacy installs), keep the oldest cached release.
  pages.sort((a,b)=>{
   const av=parseInt(a.key.match(/v(\d+)$/)?.[1]||'0',10),bv=parseInt(b.key.match(/v(\d+)$/)?.[1]||'0',10);
   return av-bv;
  });
  return pages[0]?.page||currentHtml||Response.error();
 })());return;}
 event.respondWith((async()=>{const cache=await caches.open(CACHE_NAME),cached=await cache.match(request);try{const response=await fetch(request,{cache:'no-store'});if(response.ok&&response.type!=='opaque'&&!url.search){const copy=response.clone();event.waitUntil(cache.put(request,copy).catch(()=>{}));}return response;}catch(_){return cached||Response.error();}})());
});
self.addEventListener('push',event=>{let payload={};try{payload=event.data?event.data.json():{};}catch(_){}const title=payload.title||'Azkar';const options={body:payload.body||'Время для поминания Аллаха.',icon:'./icons/icon-192.png',badge:'./icons/icon-192.png',tag:payload.tag||'moy-zikr-pro-push',renotify:true,data:{url:payload.url||'./'}};event.waitUntil(self.registration.showNotification(title,options));});
self.addEventListener('notificationclick',event=>{event.notification.close();const target=new URL(event.notification.data?.url||'./',self.location.origin).href;event.waitUntil((async()=>{const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});for(const client of windows){if(client.url.startsWith(self.location.origin)&&'focus'in client){await client.navigate(target);return client.focus();}}return self.clients.openWindow(target);})());});
