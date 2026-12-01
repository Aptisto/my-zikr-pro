const APP_VERSION = '1.2.03';
const CACHE_NAME = 'moy-zikr-pro-v157';
const CONSENT_DB = 'mzp-update-control';
const CORE_ASSETS = ['./','./index.html','./release-history.json','./release.json'];
function readApprovedVersion(){return new Promise(resolve=>{if(!self.indexedDB){resolve(null);return;}const r=indexedDB.open(CONSENT_DB,1);r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains('meta'))r.result.createObjectStore('meta');};r.onerror=()=>resolve(null);r.onsuccess=()=>{const db=r.result;try{const q=db.transaction('meta','readonly').objectStore('meta').get('approvedVersion');q.onsuccess=()=>{resolve(q.result||null);db.close();};q.onerror=()=>{resolve(null);db.close();};}catch(_){db.close();resolve(null);}};});}
function writeApprovedVersion(v){return new Promise((resolve,reject)=>{if(!self.indexedDB){reject(new Error('Persistent approval storage unavailable'));return;}const r=indexedDB.open(CONSENT_DB,1);r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains('meta'))r.result.createObjectStore('meta');};r.onerror=()=>reject(r.error);r.onsuccess=()=>{const db=r.result;const tx=db.transaction('meta','readwrite');tx.objectStore('meta').put(v,'approvedVersion');tx.oncomplete=()=>{db.close();resolve(true);};tx.onerror=()=>{const e=tx.error;db.close();reject(e);};tx.onabort=()=>{db.close();reject(new Error('Approval transaction aborted'));};};});}
async function installLegacyConsentBridge(){
 const keys=(await caches.keys()).filter(k=>k.startsWith('moy-zikr-pro-')&&k!==CACHE_NAME);
 const bridge=`<script id="mzp-legacy-consent-bridge">
(function(){
 const cmp=function(a,b){const x=String(a||"0").split(".").map(Number),y=String(b||"0").split(".").map(Number);for(let i=0;i<Math.max(x.length,y.length);i++){const d=(x[i]||0)-(y[i]||0);if(d)return d;}return 0;};
 const app=(document.documentElement.innerHTML.match(/const APP_VERSION='([^']+)'/)||[])[1]||"0";
 let busy=false;
 const send=function(worker,type,version){return new Promise(resolve=>{const ch=new MessageChannel();const timer=setTimeout(()=>{ch.port1.close();resolve(null);},5000);ch.port1.onmessage=e=>{clearTimeout(timer);ch.port1.close();resolve(e.data||null);};try{worker.postMessage({type:type,version:version},[ch.port2]);}catch(_){clearTimeout(timer);ch.port1.close();resolve(null);}});};
 const check=async function(){
  if(busy||!navigator.onLine||document.visibilityState!=="visible")return;
  const modal=document.getElementById("appUpdateModal");
  if(!modal||modal.classList.contains("visible"))return;
  busy=true;
  try{
   const reg=await navigator.serviceWorker.getRegistration();
   const worker=reg&&reg.active;
   if(!worker)return;
   const info=await send(worker,"MZP_GET_VERSION");
   const installed=localStorage.getItem("mzp_installed_app_version")||app;
   if(!info||!info.version||cmp(info.version,installed)<=0)return;
   const response=await fetch("./release.json?bridge="+Date.now(),{cache:"no-store"});
   if(!response.ok)return;
   const release=await response.json();
   if(release.version!==info.version)return;
   const later=document.getElementById("appUpdateLater"),now=document.getElementById("appUpdateNow");
   if(!later||!now)return;
   try{if(sessionStorage.getItem("mzp_update_snoozed_version")===release.version)return;}catch(_){}
   const from=document.getElementById("appUpdateFrom"),to=document.getElementById("appUpdateTo"),title=document.getElementById("appUpdateTitle"),desc=document.getElementById("appUpdateDescription"),list=document.getElementById("appUpdateChanges");
   if(from)from.textContent=installed;if(to)to.textContent=release.version;
   if(title)title.textContent=release.title||"Доступно новое обновление";
   if(desc)desc.textContent="В новой версии:";
   if(list){list.replaceChildren();(Array.isArray(release.changes)?release.changes:[]).forEach(function(change){const li=document.createElement("li");li.textContent=typeof change==="string"?change:String(change.description||change.title||"");list.appendChild(li);});}
   later.onclick=function(){try{sessionStorage.setItem("mzp_update_snoozed_version",release.version);}catch(_){}modal.classList.remove("visible");modal.setAttribute("aria-hidden","true");};
   now.onclick=async function(){
    now.disabled=true;now.textContent="Устанавливаем…";
    const result=await send(worker,"MZP_APPROVE_UPDATE",release.version);
    if(result&&result.ok){now.textContent="Перезапускаем…";setTimeout(function(){location.reload();},250);}
    else{now.disabled=false;now.textContent="Повторить обновление";}
   };
   modal.classList.add("visible");modal.setAttribute("aria-hidden","false");
  }catch(e){console.warn("Update consent bridge:",e);}finally{busy=false;}
 };
 setTimeout(check,1200);window.addEventListener("focus",check);document.addEventListener("visibilitychange",check);setInterval(check,30000);
})();
</script>`;
 for(const key of keys){
  const cache=await caches.open(key);
  const response=await cache.match('./index.html');
  if(!response)continue;
  const source=await response.clone().text();
  if(source.includes('mzp-legacy-consent-bridge')||source.includes('MZP_APPROVE_UPDATE'))continue;
  if(!source.includes('id="appUpdateModal"'))continue;
  const updated=source.replace('</body>',bridge+'</body>');
  const headers=new Headers(response.headers);headers.set('content-type','text/html; charset=utf-8');
  await cache.put('./index.html',new Response(updated,{status:200,headers}));
 }
}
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
})()));
self.addEventListener('message',event=>{
 const type=event.data?.type;
 if(type==='MZP_GET_VERSION')event.ports[0]?.postMessage({version:APP_VERSION});
 if(type==='MZP_SKIP_WAITING')event.waitUntil((async()=>{await writeApprovedVersion(APP_VERSION);const keys=await caches.keys();await Promise.all(keys.filter(k=>k.startsWith('moy-zikr-pro-')&&k!==CACHE_NAME).map(k=>caches.delete(k)));await self.skipWaiting();})());
 if(type==='MZP_APPROVE_UPDATE'){const port=event.ports?.[0];event.waitUntil((async()=>{try{if(event.data?.version!==APP_VERSION)throw Error('Release version mismatch');await writeApprovedVersion(APP_VERSION);const keys=await caches.keys();await Promise.all(keys.filter(k=>k.startsWith('moy-zikr-pro-')&&k!==CACHE_NAME).map(k=>caches.delete(k)));port?.postMessage({ok:true,version:APP_VERSION});}catch(e){port?.postMessage({ok:false,error:String(e?.message||e)});}})());}
});
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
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
