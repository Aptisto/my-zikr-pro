const APP_VERSION = '1.1.86';
const CACHE_NAME = 'moy-zikr-pro-v140';
const CONSENT_DB = 'mzp-update-control';
const CORE_ASSETS = ['./','./index.html','./release-history.json','./release.json'];

function readApprovedVersion(){
 return new Promise(resolve=>{
  if(!self.indexedDB){resolve(null);return;}
  const request=indexedDB.open(CONSENT_DB,1);
  request.onupgradeneeded=()=>{if(!request.result.objectStoreNames.contains('meta'))request.result.createObjectStore('meta');};
  request.onerror=()=>resolve(null);
  request.onsuccess=()=>{
   const db=request.result;
   try{
    const tx=db.transaction('meta','readonly');
    const get=tx.objectStore('meta').get('approvedVersion');
    get.onsuccess=()=>{resolve(get.result||null);db.close();};
    get.onerror=()=>{resolve(null);db.close();};
   }catch(_){db.close();resolve(null);}
  };
 });
}
function writeApprovedVersion(version){
 return new Promise((resolve,reject)=>{
  if(!self.indexedDB){reject(new Error('Persistent approval storage unavailable'));return;}
  const request=indexedDB.open(CONSENT_DB,1);
  request.onupgradeneeded=()=>{if(!request.result.objectStoreNames.contains('meta'))request.result.createObjectStore('meta');};
  request.onerror=()=>reject(request.error||new Error('Cannot open update storage'));
  request.onsuccess=()=>{
   const db=request.result;
   try{
    const tx=db.transaction('meta','readwrite');
    tx.objectStore('meta').put(version,'approvedVersion');
    tx.oncomplete=()=>{db.close();resolve(true);};
    tx.onerror=()=>{const error=tx.error;db.close();reject(error||new Error('Cannot save approval'));};
    tx.onabort=()=>{db.close();reject(new Error('Approval transaction aborted'));};
   }catch(error){db.close();reject(error);}
  };
 });
}
async function removePreviousCaches(){
 const keys=await caches.keys();
 await Promise.all(keys.filter(key=>key.startsWith('moy-zikr-pro-')&&key!==CACHE_NAME).map(key=>caches.delete(key)));
}
self.addEventListener('install',event=>{
 event.waitUntil((async()=>{
  const cache=await caches.open(CACHE_NAME);
  const responses=await Promise.all(CORE_ASSETS.map(async path=>{
   const url=new URL(path,self.registration.scope);url.searchParams.set('build',APP_VERSION);
   const response=await fetch(url.href,{cache:'no-store'});
   if(!response.ok)throw Error('Asset unavailable: '+path);
   if(path==='./'||path==='./index.html'){
    const source=await response.clone().text();
    if(!source.includes("const APP_VERSION='"+APP_VERSION+"';"))throw Error('HTML version mismatch');
   }
   if(path==='./release.json'&&(await response.clone().json()).version!==APP_VERSION)throw Error('Release mismatch');
   if(path==='./release-history.json'&&!(await response.clone().json()).releases.some(x=>x.version===APP_VERSION))throw Error('History mismatch');
   return response;
  }));
  await Promise.all(CORE_ASSETS.map((path,i)=>cache.put(path,responses[i])));
 })());
});
self.addEventListener('message',event=>{
 const type=event.data?.type;
 if(type==='MZP_GET_VERSION')event.ports[0]?.postMessage({version:APP_VERSION});
 if(type==='MZP_SKIP_WAITING')event.waitUntil(self.skipWaiting());
 if(type==='MZP_APPROVE_UPDATE'){
  const port=event.ports?.[0];
  event.waitUntil((async()=>{
   try{
    if(event.data?.version!==APP_VERSION)throw new Error('Release version mismatch');
    await writeApprovedVersion(APP_VERSION);
    await removePreviousCaches();
    port?.postMessage({ok:true,version:APP_VERSION});
   }catch(error){port?.postMessage({ok:false,error:String(error?.message||error)});}
  })());
 }
});
self.addEventListener('activate',event=>{
 // Keep the previous application cache until the user explicitly approves this release.
 event.waitUntil(self.clients.claim());
});
self.addEventListener('fetch',event=>{
 const request=event.request;
 if(request.method!=='GET')return;
 const url=new URL(request.url);
 if(url.origin!==self.location.origin)return;
 if(/\/release(?:-history)?\.json$/.test(url.pathname)){
  event.respondWith(fetch(request,{cache:'no-store'}).catch(()=>Response.error()));return;
 }
 if(request.mode==='navigate'){
  event.respondWith((async()=>{
   const current=await caches.open(CACHE_NAME);
   const currentHtml=await current.match('./index.html');
   const approved=await readApprovedVersion();
   if(approved===APP_VERSION)return currentHtml||Response.error();
   const keys=(await caches.keys()).filter(key=>key.startsWith('moy-zikr-pro-')&&key!==CACHE_NAME).sort((a,b)=>{
    const av=parseInt(a.match(/v(\d+)$/)?.[1]||'0',10),bv=parseInt(b.match(/v(\d+)$/)?.[1]||'0',10);return bv-av;
   });
   for(const key of keys){
    const previous=await caches.open(key);
    const previousHtml=await previous.match('./index.html');
    if(previousHtml)return previousHtml;
   }
   // First installation has no previous app to preserve.
   return currentHtml||Response.error();
  })());return;
 }
 event.respondWith((async()=>{
  const current=await caches.open(CACHE_NAME);
  const cached=await current.match(request);
  try{
   const response=await fetch(request,{cache:'no-store'});
   if(response.ok&&response.type!=='opaque'&&!url.search){
    const copy=response.clone();event.waitUntil(current.put(request,copy).catch(()=>{}));
   }
   return response;
  }catch(error){return cached||Response.error();}
 })());
});
self.addEventListener('push',event=>{
 let payload={};try{payload=event.data?event.data.json():{};}catch(_){}
 const title=payload.title||'Azkar';
 const options={body:payload.body||'Время для поминания Аллаха.',icon:'./icons/icon-192.png',badge:'./icons/icon-192.png',tag:payload.tag||'moy-zikr-pro-push',renotify:true,data:{url:payload.url||'./'}};
 event.waitUntil(self.registration.showNotification(title,options));
});
self.addEventListener('notificationclick',event=>{
 event.notification.close();
 const target=new URL(event.notification.data?.url||'./',self.location.origin).href;
 event.waitUntil((async()=>{
  const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
  for(const client of windows){if(client.url.startsWith(self.location.origin)&&'focus'in client){await client.navigate(target);return client.focus();}}
  return self.clients.openWindow(target);
 })());
});
