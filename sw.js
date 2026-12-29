// Keep shell, worker and release metadata synchronized. A worker can activate
// automatically when tabs close. Only a persisted user decision may switch an
// existing installation to the new shell or retire the previous release.
const APP_VERSION='1.2.181';
const CACHE_NAME='moy-zikr-pro-v332';
const CONSENT_DB = 'mzp-update-control';
// Historic variants stay on their reviewed migration path.
const canonicalMigrations=new Set();
const CORE_ASSETS = ['./','./index.html','./release-history.json','./release.json'];
function isNewerVersion(version){
 const parts=String(version).split('.').map(Number);
 const current=APP_VERSION.split('.').map(Number);
 for(let i=0;i<current.length;i++){
  if(parts[i]!==current[i])return parts[i]>current[i];
 }
 return false;
}
function approvalTransaction({version,digest,readDigest=false}={}){
 return new Promise((resolve,reject)=>{
  if(!self.indexedDB)throw Error('Persistent approval storage unavailable');
  const request=indexedDB.open(CONSENT_DB,1);
  // A blocked request can still succeed after a client reports failure.
  // Never perform a delayed approval when another tab releases the lock.
  let blocked=false;
  request.onblocked=()=>{blocked=true;reject(Error('Approval database blocked'));};
  request.onupgradeneeded=()=>{
   if(blocked){request.transaction.abort();return;}
   const db=request.result;
   if(!db.objectStoreNames.contains('meta'))db.createObjectStore('meta');
  };
  request.onerror=()=>reject(request.error);
  request.onsuccess=()=>{
   const db=request.result;
   if(blocked){db.close();return;}
   try{
    // Serialise compare-and-write across tabs and worker generations.
    const tx=db.transaction('meta',version?'readwrite':'readonly');
    const store=tx.objectStore('meta');
    const previous=store.get('approvedVersion');
    const fingerprint=readDigest&&store.get('approvedShellSHA256');
    tx.onabort=()=>reject(tx.error||Error('Approval transaction aborted'));
    tx.oncomplete=()=>resolve(readDigest?
      (previous.result===APP_VERSION?fingerprint.result:null):version||previous.result||null);
    if(version)previous.onsuccess=()=>{
     if(previous.result&&isNewerVersion(previous.result)){tx.abort();return;}
     store.put(digest,'approvedShellSHA256');
     store.put(version,'approvedVersion');
    };
   }catch(error){reject(error);}
   finally{db.close();}
  };
 });
}
function readApprovedVersion(){return approvalTransaction();}
async function shellDigest(response){
 const bytes=await crypto.subtle.digest('SHA-256',await response.arrayBuffer());
 return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
}
async function writeApprovedVersion(version){
 const shell=await cachedShell(CACHE_NAME);
 if(!shell)throw Error('Missing update shell');
 const digest=await shellDigest(shell);
 return approvalTransaction({version,digest});
}
// Exact replacements for previously shipped double snapshot calls. Never write user storage here.
const snapshotChanges=[
 [
  "// Snapshot the last valid stored database before startup migrations.\ncreateLocalDataBackup();",
  "// Startup without a write must not rotate either local recovery slot.\nif(db&&(!(Number(db.defaultZikrCatalogVersion)>=2)||!readValidDataBackup(DATA_BACKUP_KEY)))createLocalDataBackup();"
 ],
 [
  "// Snapshot the last valid stored database before any startup migration mutates it.\ncreateLocalDataBackup();",
  "// The startup snapshot was handled before migration."
 ]
];
function protectSnapshots(html,reverse=false){
 if(!html.includes('function readValidDataBackup('))return html;
 for(const [old,fixed] of snapshotChanges)html=reverse?html.replace(fixed,old):html.replace(old,fixed);
 return html;
}
async function installLegacyConsentBridge(){
 const keys=await previousCaches();
 const bridge="<script id=\"mzp-legacy-consent-bridge-v2\">\n(function(){\n const cmp=function(a,b){const x=String(a||\"0\").split(\".\").map(Number),y=String(b||\"0\").split(\".\").map(Number);for(let i=0;i<Math.max(x.length,y.length);i++){const d=(x[i]||0)-(y[i]||0);if(d)return d;}return 0;};\n const app=(document.documentElement.innerHTML.match(/const APP_VERSION='([^']+)'/)||[])[1]||\"0\";\n // Patched shells already handle both waiting and active workers.\n if(typeof refreshWorkerLabel===\"function\")return;\n let busy=false;\n const send=function(worker,type,version,timeoutMs){return new Promise(resolve=>{const ch=new MessageChannel();const timer=setTimeout(()=>{ch.port1.close();resolve(null);},timeoutMs||8000);ch.port1.onmessage=e=>{clearTimeout(timer);ch.port1.close();resolve(e.data||null);};try{worker.postMessage({type:type,version:version},[ch.port2]);}catch(_){clearTimeout(timer);ch.port1.close();resolve(null);}});};\n const makeFallback=function(release,installed){\n  let modal=document.getElementById(\"mzpLegacyUpdateModal\");\n  if(modal)return modal;\n  modal=document.createElement(\"div\");modal.id=\"mzpLegacyUpdateModal\";\n  modal.style.cssText=\"position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.72);display:flex;align-items:center;justify-content:center;padding:20px;font:16px -apple-system,BlinkMacSystemFont,sans-serif\";\n  const panel=document.createElement(\"div\");panel.style.cssText=\"width:min(100%,390px);background:#19231f;color:#f5f7f6;border:1px solid #43534c;border-radius:20px;padding:22px;box-shadow:0 20px 70px #0008\";\n  const title=document.createElement(\"h2\");title.textContent=release.title||\"Доступно обновление AZKAR\";title.style.cssText=\"font-size:20px;margin:0 0 10px\";\n  const version=document.createElement(\"p\");version.textContent=\"Версия \"+installed+\" → \"+release.version;version.style.cssText=\"margin:0 0 12px;color:#aab8b1;font-size:13px\";\n  const list=document.createElement(\"ul\");list.style.cssText=\"padding-left:20px;margin:0 0 18px;font-size:14px;line-height:1.5\";\n  (Array.isArray(release.changes)?release.changes:[]).forEach(function(item){const li=document.createElement(\"li\");li.textContent=typeof item===\"string\"?item:String(item.description||item.title||\"\");list.appendChild(li);});\n  const actions=document.createElement(\"div\");actions.style.cssText=\"display:flex;gap:10px\";\n  const later=document.createElement(\"button\");later.textContent=\"Позже\";later.style.cssText=\"flex:1;padding:13px;border:1px solid #59665f;border-radius:12px;background:transparent;color:inherit;font-weight:700\";\n  const now=document.createElement(\"button\");now.textContent=\"Обновить\";now.style.cssText=\"flex:1;padding:13px;border:0;border-radius:12px;background:#347fe8;color:white;font-weight:800\";\n  actions.append(later,now);panel.append(title,version,list,actions);modal.appendChild(panel);document.body.appendChild(modal);\n  return modal;\n };\n const check=async function(){\n  if(busy||!navigator.onLine||document.visibilityState!==\"visible\")return;\n  busy=true;\n  try{\n   const reg=await navigator.serviceWorker.getRegistration();if(!reg)return;\n   let worker=reg.waiting||(reg.installing&&reg.installing.state===\"installed\"?reg.installing:null);\n   if(!worker){try{await reg.update();}catch(_){}worker=reg.waiting||(reg.installing&&reg.installing.state===\"installed\"?reg.installing:null);}\n   worker=worker||reg.active;if(!worker)return;\n   const info=await send(worker,\"MZP_GET_VERSION\");if(!info||!info.version)return;\n   const response=await fetch(\"./release.json?legacy-bridge=\"+Date.now(),{cache:\"no-store\"});if(!response.ok)return;\n   const release=await response.json();if(release.version!==info.version)return;\n   try{if(sessionStorage.getItem(\"mzp_update_snoozed_version\")===release.version)return;}catch(_){}\n   const installed=app!==\"0\"?app:localStorage.getItem(\"mzp_installed_app_version\");\n   if(!installed)return;\n   if(cmp(release.version,installed)<=0)return;\n   const existing=document.getElementById(\"appUpdateModal\");\n   if(existing&&existing.classList.contains(\"visible\")&&\n      (document.getElementById(\"appUpdateNow\")?.disabled||document.getElementById(\"appUpdateTo\")?.textContent===release.version))return;\n   let modal=existing, later=document.getElementById(\"appUpdateLater\"), now=document.getElementById(\"appUpdateNow\");\n   if(!modal||!later||!now){modal=makeFallback(release,installed);later=modal.querySelector(\"button:first-of-type\");now=modal.querySelector(\"button:last-of-type\");}\n   if(existing){\n    const from=document.getElementById(\"appUpdateFrom\"),to=document.getElementById(\"appUpdateTo\"),title=document.getElementById(\"appUpdateTitle\"),desc=document.getElementById(\"appUpdateDescription\"),list=document.getElementById(\"appUpdateChanges\");\n    if(from)from.textContent=installed;if(to)to.textContent=release.version;if(title)title.textContent=release.title||\"Доступно новое обновление\";if(desc)desc.textContent=\"В новой версии:\";\n    if(list){list.replaceChildren();(Array.isArray(release.changes)?release.changes:[]).forEach(function(change){const li=document.createElement(\"li\");li.textContent=typeof change===\"string\"?change:String(change.description||change.title||\"\");list.appendChild(li);});}\n    modal.classList.add(\"visible\");modal.setAttribute(\"aria-hidden\",\"false\");\n   }else modal.style.display=\"flex\";\n   later.onclick=function(){if(now.disabled)return;try{sessionStorage.setItem(\"mzp_update_snoozed_version\",release.version);}catch(_){}if(existing){modal.classList.remove(\"visible\");modal.setAttribute(\"aria-hidden\",\"true\");}else modal.remove();};\n   now.onclick=async function(){\n    now.disabled=true;now.textContent=\"Устанавливаем…\";\n    if(worker!==(reg.waiting||reg.active)){now.disabled=false;now.textContent=\"Повторить проверку\";check();return;}\n    const result=await send(worker,worker===reg.active?\"MZP_APPROVE_UPDATE\":\"MZP_SKIP_WAITING\",release.version,12000);\n    if(result&&result.ok&&result.version===release.version){\n     now.textContent=\"Перезапускаем…\";\n     const deadline=Date.now()+20000;\n     while(Date.now()<deadline&&worker.state!==\"redundant\"){\n      if(worker.state===\"activated\"&&reg.active===worker&&navigator.serviceWorker.controller===worker){\n       location.reload();return;\n      }\n      await new Promise(resolve=>setTimeout(resolve,100));\n     }\n    }\n    now.disabled=false;now.textContent=\"Повторить обновление\";\n   };\n  }catch(e){console.warn(\"AZKAR legacy update bridge:\",e);}finally{busy=false;}\n };\n const manual=document.getElementById(\"manualAppUpdate\");if(manual)manual.addEventListener(\"click\",()=>{\n  try{sessionStorage.removeItem(\"mzp_update_snoozed_version\");}catch(_){}\n  check();\n });\n setTimeout(check,900);window.addEventListener(\"focus\",check);window.addEventListener(\"pageshow\",check);window.addEventListener(\"online\",check);document.addEventListener(\"visibilitychange\",check);setInterval(check,15000);\n})();\n</script>";
 for(const key of keys){
  const cache=await caches.open(key);
  const index=await cache.match('./index.html');
  const path=index?'./index.html':'./pending-shell';
  const response=index||await cache.match(path);
  if(!response)continue;
  let source=await response.text();
  // Modern shells already handle waiting and active workers. Leave them
  // byte-for-byte intact, including their cached response headers.
  if(source.includes('function refreshWorkerLabel('))continue;
  const bridgeStart=source.indexOf('<script id="mzp-legacy-consent-bridge');
  if(bridgeStart>=0){const bridgeEnd=source.indexOf('</script>',bridgeStart);if(bridgeEnd>=0)source=source.slice(0,bridgeStart)+source.slice(bridgeEnd+9);}
  if(source.includes('mzp-legacy-consent-bridge-v2'))continue;
  if(!source.includes('</body>'))continue;
  // Older shells record the active worker even while serving an earlier HTML release.
  source=source.replace("workerRelease(registration.active).then(version=>{if(version)recordInstalledAppVersion(version);});","workerRelease(registration.active).then(version=>{if(version)recordInstalledAppVersion(compareAppVersions(version,APP_VERSION)>0?APP_VERSION:version);});");
  const updated=protectSnapshots(source).replace('</body>',bridge+'</body>');
  const headers=new Headers(response.headers);
  for(const name of ['content-length','content-encoding','etag'])headers.delete(name);
  headers.set('content-type','text/html; charset=utf-8');
  await cache.put(path,new Response(updated,{status:200,headers}));
 }
}
// The pre-rollback branch had additional features. Preserve its exact non-update
// content only for verified historic documents. See tools/mz-update/historical.py.
const historicFingerprints=new Set([
 '8bee49b93ab778a0293a682972f6685dc51490312cc9572db95ccd63b3818816', // 369f927f1a
 '1205fcfaffeda378c2d590e053092a40d896921e17771fe427f1d275ef6120c8', // 28bdf5e094
 'd332cd0e001923bd34d452a04a7702501c35b0b62f771588d07a476b42b681ec', // e97c609d69
 'e371132af81746946bb4c85811a94436e94dd45d714f104fbbb03cef24aefbfb', // 82f8ff5110
 'ed9be98f204b1feb182679bd07cd0168ff0aa9e55a540ffec2f00179af7df8a4', // 2f64ddd575
 '7fb8d28ad4a9ec9399e76b96f1eb049131b1d4433109408274b2ef456cf1edec', // 86bcb3a117
 'ccaf32e5c5ae04f8bda32f002da6145a2bb12b85522cd26f2ab86a09ef30b5f9', // cc3961f30b
 '54984fb43cc8cfff725f92a091a47768a54ffac59cd46c4a2bd5645eb528a4e8', // 179f321711
 '4d47212a295d3b50f311ac38857d2f73682a0a3a17d7506a91f209472a14062b', // 13eb6cd412
 '4ccb8cd3ea23c5a1d04f2da085618ea893ed98504b92e32f8284015a1912c559', // 4bbcb7259c
 'b65787a04dc0e82bdaa50ca7d9dc500e7a43d47bf56bdb5dcb1db7221f68f0c5', // 74e7912607
 '448cf589e1850f5eaa35b84ea75f8414d2161ef1b22863648f746225930ee5ad', // 4e3f7982a1
 '085ccce7afdc7bad4b3498a01d9bf27a3a3fa86d04d994b49dd6eb51b4474f64', // 50100de553
 '10e78136f45002c00b101f2d83a21c99609c5981169f7af99c0e04f40a56cc1b', // 947791c0eb
 'e07bbc6249dd26696314406e749fe742de8bcd22ac15150e447bc9ae54e73678', // 2d9f28411e
 '4c8a29ace3caf9fc32fcfe7f8f74a6625a2a689fa176e2d14bfc892f0dac8c4c', // 9c909cc235
 '024346b6c241c550c16c7bdca4636dbfc83683c27ac0027454e48658f5f9c783', // 39fb56691d
 'f837b7a7b8cdde15ec0967c33264b9acd3ea35b1b8c7ce0d1513ef24544e3d4b', // 04b8c48bfb
 '2dd929c2197952c4f5bc0e80cb1e139795f180e7cec804d3642e1761aa247c25', // 110487d9f0
 '2f62a44eb8decb5f1e408ec113a96830c006f5af591396bc44a5cdaacfab50ae', // 45ed22f78d
 '41b6382e8f612e03efe195299d9a2beb96268366a4e3c61880be05ae099e5546', // ffe35a83fd
 '89789545a040bb312997b6c1aa0000fd499d912b7678d3b7edb64e0ea6d4cd7e', // ea99fa89bd
 'b4414656475c16a51ab549fcb0c2cd731955fead61cca393cb96cea3eded4894', // 2367a82954
 'f7e334ac2a413b309e1e3e127058a8eb6badca81a32f8db7e935a9cadd09418a', // cb14e09570
 'd94927b26e8aec5321bf73fe18252416c223ced35e6a42b6f11ebd85828c4231', // 4653674eff
 '6897508f3b4edf087840e46174a8cca7178965ab4b0db58dee1ab2d21e13c22c', // 08a9a01bb0
 '787815f2e5ce74d1e627f36f68ea5c3d810cf02c92b8eb348f2db6f5d3260ec3', // 786d4498db
 '1379768e7a6b8f5d351c4ba798b9ee08edfe08b29cdf74600b4354440a659c6f', // b40e249dda
 '76c1bf4532a12ed48502caf184c68158eb1f156afca7dbb710ae5a04f662b354', // a2d07f798e
 '47025b2ae9f59b660e6df28776403c823782a9e39041d77db046e5cb636fcdbc', // fbc8f871d1
 'f7b7f4f3f1dcacd6106c087a0e0cfc51a8b179f8d4b48098052bee474388f666', // 992b17c20b
 '8f7e1a5a07abf1ad1274726882a6199ff5ac0c7bc4db7ea57683e970a21ecfc7', // 2d85df4c71
 'ab9414ec606f4b2312416be5017bd062235a5d42c620f87b72d9b692495b897f', // e94ce77267
]);
function splitShell(source){
 const label=source.indexOf('id="appVersionLabel"');
 const start=source.lastIndexOf('<div class="mzpDataRow">',label);
 const last=source.indexOf('id="appLastUpdatedLabel"',label);
 const end=source.indexOf('</div>',last)+6;
 const code=source.indexOf('function workerRelease(');
 const manual=source.indexOf("$('manualAppUpdate').onclick",code);
 const tail=source.indexOf('\nrender();',manual);
 if(!(0<start&&start<label&&label<last&&last<end&&end<code&&code<manual&&manual<tail))throw Error('Unknown update boundaries');
 return {
  labels:source.slice(start,end),updates:source.slice(code,tail),
  join:(labels,updates)=>source.slice(0,start)+labels+source.slice(end,code)+updates+source.slice(tail)
 };
}
async function historicalShell(candidate){
 const keys=await previousCaches();
 const approved=await readApprovedVersion().catch(error=>{
  // A fresh install can work without IndexedDB. An existing installation
  // must retry later instead of assuming that it has never given consent.
  if(keys.length||self.registration?.active)throw error;
  return null;
 });
 if(approved&&isNewerVersion(approved))throw Error('Refusing to install an older release');
 for(const key of keys){
  const cache=await caches.open(key);
  const old=await cache.match('./index.html')||await cache.match('./pending-shell');
  if(!old)continue;
  const source=(await old.text()).replace(/<script id="mzp-legacy-consent-bridge[^>]*>[\s\S]*?<\/script>/,'');
  const version=source.match(/const APP_VERSION='([\d.]+)';/)?.[1];
  if(approved&&version!==approved)continue;
  if(!version||!/^1\.2\.\d+$/.test(version)||Number(version.split('.')[2])<96)return null;
  const parts=splitShell(source);
  const declaration="const APP_VERSION='"+version+"';";
  const fixed=protectSnapshots(parts.join('@labels@','@updates@'),true).replace(declaration,'@version@');
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(fixed));
  const digest=Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
  if(!historicFingerprints.has(digest)){
   if(Number(version.split('.')[2])<=123||old.headers.has('x-mzp-historical'))throw Error('Unverified historic shell');
   return null;
  }
  // One-way transition for the exact reviewed variant on this target release.
  if(canonicalMigrations.has(APP_VERSION+':'+digest))return null;
  const next=splitShell(await candidate.clone().text());
  const marker='id="appBuildVariant" class="mzpDataValue">Основная</strong>';
  if(!next.labels.includes(marker))throw Error('Missing build label');
  const labels=next.labels.replace(marker,marker.replace('Основная','Совместимость · '+digest.slice(0,12)));
  const html=protectSnapshots(parts.join(labels,next.updates)).replace(declaration,"const APP_VERSION='"+APP_VERSION+"';");
  const headers=new Headers(old.headers);
  for(const name of ['content-length','content-encoding','etag'])headers.delete(name);
  headers.set('content-type','text/html; charset=utf-8');
  headers.set('x-mzp-historical',digest);
  return new Response(html,{headers});
 }
 return null;
}
async function requestAsset(path){
 const url=new URL(path,self.registration.scope);
 url.searchParams.set('build',APP_VERSION);
 const response=await fetch(url.href,{cache:'no-store',redirect:'error'});
 if(response.status!==200||response.redirected)throw Error('Asset unavailable: '+path);
 return response;
}
async function downloadAsset(path){
 const response=await requestAsset(path);
 // Drain each body immediately. Chromium may queue the fourth install
 // request until an earlier, large response has been consumed.
 const body=path==='./'?response:response.clone();
 const data=path.endsWith('.json')?await body.json():await body.text();
 return {response,data};
}
async function stageRelease(){
 // Root and index must agree. Keep a single copy of the large document.
 const [root,index,historyAsset,releaseAsset]=await Promise.all(CORE_ASSETS.map(downloadAsset));
 const html=index.data,history=historyAsset.data,release=releaseAsset.data;
 if(root.data!==html)throw Error('Inconsistent HTML');
 if(!html.includes("const APP_VERSION='"+APP_VERSION+"';")||!html.includes('</html>'))throw Error('HTML version mismatch');
 if(release.version!==APP_VERSION||release.showChanges!==true||release.visibility==='internal'||
    !Array.isArray(release.changes)||!release.changes.length)throw Error('Release mismatch');
 if(!Array.isArray(history.releases))throw Error('Invalid release history');
 const [first,previous]=history.releases;
 if(first?.version!==APP_VERSION||first.date!==release.date||first.title!==release.title||
    first.visibility==='internal'||first.showChanges!==true||!release.previousVersion||
    first.previousVersion!==release.previousVersion||previous?.version!==release.previousVersion||
    JSON.stringify(first.changes)!==JSON.stringify(release.changes))throw Error('Release history mismatch');
 const shell=await historicalShell(index.response)||index.response;
 const cache=await caches.open(CACHE_NAME);
 // Published legacy workers scan every other cache for index.html. Hide
 // this candidate until activation so another tab cannot bypass consent.
 await Promise.all([
  cache.put('./release-history.json',historyAsset.response),
  cache.put('./release.json',releaseAsset.response)
 ]);
 await cache.put('./pending-shell',shell);
 await installLegacyConsentBridge();
}
self.addEventListener('install',event=>event.waitUntil(stageRelease()));
self.addEventListener('message',event=>{
 const type=event.data?.type;
 if(type==='MZP_GET_VERSION')event.ports[0]?.postMessage({version:APP_VERSION});
 if(type==='MZP_SKIP_WAITING'||type==='MZP_APPROVE_UPDATE'){
  const port=event.ports?.[0];
  event.waitUntil((async()=>{
   try{
    // Previously shipped waiting clients omit version. Active approvals never may.
    const expected=event.data.version;
    if((type==='MZP_APPROVE_UPDATE'||expected!==undefined)&&expected!==APP_VERSION)throw Error('Release version mismatch');
    if(type==='MZP_APPROVE_UPDATE'&&self.registration?.waiting)throw Error('A newer candidate is waiting');
    await writeApprovedVersion(APP_VERSION);
    if(type==='MZP_SKIP_WAITING')await self.skipWaiting();
    else await retireApprovedCaches().catch(error=>console.warn('Runtime cache cleanup deferred',error));
    port?.postMessage({ok:true,version:APP_VERSION});
   }catch(e){port?.postMessage({ok:false,error:String(e?.message||e)});}
  })());
 }
});
function generation(key){return Number(key.match(/^moy-zikr-pro-v(\d+)$/)?.[1]||0)}
async function retireApprovedCaches(){
 // Keep the last working shell until the approved replacement is active.
 // Another tab may already be downloading a later release.
 if(await readApprovedVersion()!==APP_VERSION||!await cachedShell(CACHE_NAME))return;
 const keys=await caches.keys();
 await Promise.all(keys.filter(k=>generation(k)>0&&generation(k)<generation(CACHE_NAME)).map(k=>caches.delete(k)));
}
self.addEventListener('activate',event=>event.waitUntil((async()=>{
 const cache=await caches.open(CACHE_NAME);
 const pending=await cache.match('./pending-shell');
 if(pending){
  try{await cache.put('./index.html',pending);await cache.delete('./pending-shell');}
  catch(error){console.warn('Retaining staged offline shell',error);}
 }
 await self.clients.claim();
 await retireApprovedCaches().catch(error=>console.warn('Runtime cache cleanup deferred',error));

})()));
async function previousCaches(){
 const current=generation(CACHE_NAME);
 return (await caches.keys()).filter(k=>generation(k)>0&&generation(k)<current)
  .sort((a,b)=>generation(a)-generation(b));
}
async function cachedShell(key){
 const cache=await caches.open(key);
 return await cache.match('./index.html')||cache.match('./pending-shell');
}
// Cache Storage can be evicted separately from IndexedDB. A version string
// alone cannot identify the approved bytes (including compatibility builds).
let recoveringShell=null;
async function restoreApprovedShell(){
 const digest=await approvalTransaction({readDigest:true});
 if(!digest)return null;
 const response=await requestAsset('./index.html');
 if(!/^text\/html(?:;|$)/i.test(response.headers.get('content-type')||'')||
    await shellDigest(response.clone())!==digest)return null;
 const cache=await caches.open(CACHE_NAME);
 if(await readApprovedVersion()!==APP_VERSION)return null;
 await cache.put('./index.html',response.clone()).catch(()=>{});
 return response;
}
async function approvedShell(){
 const cached=await cachedShell(CACHE_NAME);
 if(cached)return cached;
 if(!recoveringShell)recoveringShell=restoreApprovedShell().catch(()=>null).finally(()=>{recoveringShell=null});
 const response=await recoveringShell;
 if(!response||await readApprovedVersion()!==APP_VERSION)return Response.error();
 return response.clone();
}
async function navigationResponse(){
 // Keep the oldest working shell accessible during transient IndexedDB
 // failures. Fallback reads never grant approval or retire any caches.
 const approved=await readApprovedVersion().catch(()=>null);
 if(approved===APP_VERSION)return approvedShell();
 const keys=await previousCaches();
 // A stale worker finishing a navigation after a newer approval must
 // neither roll back nor serve an unrelated waiting candidate.
 if(approved&&isNewerVersion(approved)){
  for(const key of await caches.keys())if(generation(key)>generation(CACHE_NAME))keys.push(key);
 }
 for(const key of keys){
  const page=await cachedShell(key);
  if(!page)continue;
  // Legacy installations with no recorded approval retain their oldest
  // shell. Avoid decoding every cached page on each offline navigation.
  if(!approved)return page;
  const source=await page.clone().text();
  if(source.match(/const APP_VERSION='([^']+)'/)?.[1]===approved)return page;
 }
 // Recheck for a concurrent approval followed by cleanup of the old cache.
 if(approved&&await readApprovedVersion()!==APP_VERSION)return Response.error();
 return await cachedShell(CACHE_NAME)||Response.error();
}
async function staticResponse(request,immutable){
 const cache=await caches.open(CACHE_NAME).catch(()=>null);
 const cached=await cache?.match(request).catch(()=>null);
 if(immutable&&cached)return cached;
 let response;
 try{response=await fetch(request,{cache:'no-store',redirect:'error'});}
 catch(_){return cached||Response.error();}
 if(cache&&response.status===200&&!response.redirected&&response.type!=='opaque'&&
    !/\b(?:private|no-store)\b/i.test(response.headers.get('cache-control')||'')){
  await cache.put(request,response.clone()).catch(()=>{});
 }
 return response;
}
self.addEventListener('fetch',event=>{
 const request=event.request;
 const scope=self.registration.scope;
 if(request.method!=='GET'||!request.url.startsWith(scope))return;
 const path=new URL(request.url).pathname.slice(new URL(scope).pathname.length);
 if(/^release(?:-history)?\.json$/.test(path)){
  event.respondWith(fetch(request,{cache:'no-store',redirect:'error'}).catch(()=>Response.error()));
  return;
 }
 if(request.mode==='navigate'){
  event.respondWith(navigationResponse());
  return;
 }
 // Arbitrary fetches (notably fetch('./index.html')) must never overwrite
 // approved documents, consent metadata or staged releases.
 if(request.url.includes('?')||request.headers.has('authorization')||request.headers.has('range'))return;
 const immutable=/^icons\/azkar-v[12]-(16|32|180|192|512|maskable)\.png$/.test(path);
 if(immutable||path==='manifest.webmanifest'||path==='icons/icon-192.png'){
  event.respondWith(staticResponse(request,immutable));
 }
});
self.addEventListener('push',event=>{let payload={};try{payload=event.data?event.data.json():{};}catch(_){}const title=payload.title||'Azkar';const options={body:payload.body||'Время для поминания Аллаха.',icon:'./icons/icon-192.png',badge:'./icons/icon-192.png',tag:payload.tag||'moy-zikr-pro-push',renotify:true,data:{url:payload.url||'./'}};event.waitUntil(self.registration.showNotification(title,options));});
self.addEventListener('notificationclick',event=>{
 event.notification.close();
 const scope=self.registration.scope;
 let target=scope;
 try{
  const url=new URL(event.notification.data?.url||'./',scope);
  if(url.href.startsWith(scope))target=url.href;
 }catch(_){}
 event.waitUntil((async()=>{
  const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
  for(const client of windows){
   if(client.url.startsWith(scope)&&'focus'in client){
    await client.navigate(target);
    return client.focus();
   }
  }
  return self.clients.openWindow(target);
 })());
});
