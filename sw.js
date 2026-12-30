// Final worker for the old Pages scope only. Never migrate, clear or replay data.
const scope=self.registration.scope;
const page=new URL('index.html',scope).href;
const integrity='sha256-EbIudk3qItdnKO8GFGT4tOmFk1mAYBo0XB3Ci5N/Rm4=';
const cacheName='azkar-notice-'+integrity;
const navigating=new Set();
function showNotice(tab){
 if(!tab?.url?.startsWith(scope)||navigating.has(tab.id))return;
 navigating.add(tab.id);
 return tab.navigate(scope).catch(()=>navigating.delete(tab.id));
}
let replacing=false;
self.addEventListener('install',event=>event.waitUntil((async()=>{
 replacing=!!self.registration.active;
 if(new URL(scope).pathname!=='/my-zikr-pro/')throw Error('Incorrect scope');
 // skipWaiting sets a flag. The install promise still gates activation on
 // successful integrity verification and durable cache storage.
 const skip=self.skipWaiting();
 const response=await fetch(page,{cache:'no-store',redirect:'error',integrity});
 if(!response.ok)throw Error('Missing notice');
 const cache=await caches.open(cacheName);
 await Promise.all([skip,cache.put(page,response)]);
})()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
 await self.clients.claim();
 if(!replacing)return;
 const tabs=await self.clients.matchAll({type:"window",includeUncontrolled:true});
 // A window can navigate once the new worker is fully active.
 self.registration.active.addEventListener("statechange",()=>{
  for(const tab of tabs)showNotice(tab);
 },{once:true});
})()));
// 1.2.184 also queries its new controller when it acquires a page.
self.addEventListener('message',event=>{
 if(event.data?.type!=='MZP_GET_VERSION'||!event.source?.url?.startsWith(scope))return;
 if(self.registration.waiting){
  event.waitUntil(self.skipWaiting());
 }else if(self.registration.active?.state==='activated'){
  event.waitUntil(Promise.resolve(showNotice(event.source)));
 }
});
self.addEventListener('fetch',event=>{
 if(event.request.mode==='navigate'&&event.request.url.startsWith(scope)){
  event.respondWith((async()=>{
   const cache=await caches.open(cacheName);
   return await cache.match(page)||fetch(page,{cache:'no-store',redirect:'error',integrity});
  })());
 }else if(event.request.method!=='GET'){
  event.respondWith(Response.error());
 }
});
