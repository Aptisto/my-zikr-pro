import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const url='https://aptisto.github.io/my-zikr-pro/';
for(let n=0;n<32;n++){
 const res=await fetch(url+'?verify='+Date.now());
 if(res.ok&&(await res.text())===readFileSync('index.html','utf8'))break;
 assert(n<31,'Pages has not served the committed notice');
 await new Promise(resolve=>setTimeout(resolve,6000));
}
const browser=await chromium.launch();
try {
 const ctx=await browser.newContext({viewport:{width:390,height:844}});
 await ctx.route('**/*',r=>r.request().url().startsWith(url)&&r.request().method()==='GET'?r.continue():r.abort());
 const p=await ctx.newPage();
 await p.goto(url);
 await p.waitForFunction(()=>navigator.serviceWorker.controller!==null);
 await ctx.setOffline(true);
 assert.ok((await p.reload()).fromServiceWorker());
 assert.equal(await p.locator('a.action').getAttribute('href'),'https://readazkar.web.app/');
 assert.equal(await p.locator('time').getAttribute('datetime')!==null, !readFileSync('index.html','utf8').includes("const start = '';"));
}finally{await browser.close()}
