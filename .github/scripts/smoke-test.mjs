import { chromium } from 'playwright';
import { readFile } from 'node:fs/promises';

const base = process.env.AZKAR_URL || 'https://aptisto.github.io/my-zikr-pro/';
const expected = JSON.parse(await readFile(new URL('../../release.json', import.meta.url), 'utf8')).version;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

let html = '';
let ready = false;
let publishedRelease = null;
for (let attempt = 0; attempt < 36; attempt++) {
  try {
    const releaseResponse = await fetch(base + 'release.json?ci=' + Date.now(), { cache: 'no-store' });
    if (releaseResponse.ok) publishedRelease = (await releaseResponse.json()).version || null;
    const response = await fetch(base + '?ci=' + Date.now(), { cache: 'no-store' });
    if (response.ok) {
      html = await response.text();
      if (publishedRelease === expected && html.includes(`const APP_VERSION='${expected}';`)) { ready = true; break; }
    }
  } catch {}
  await sleep(5000);
}
if (!ready) throw new Error(`GitHub Pages is stale: source release ${expected}, published release ${publishedRelease || 'unavailable'}; page did not publish the matching version within 3 minutes: ${base}`);

const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({ serviceWorkers: 'allow' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });

  const response = await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 45000 });
  if (!response?.ok()) throw new Error('Production page did not return HTTP success');
  await page.waitForFunction(() => {
    const loader = document.getElementById('startupLoader');
    return !loader || loader.classList.contains('is-hidden') || !loader.isConnected;
  }, { timeout: 20000 });
  await page.waitForTimeout(1500);

  const actualVersion = await page.evaluate(() => {
    const match = document.documentElement.innerHTML.match(/const APP_VERSION='([^']+)'/);
    return match?.[1] || null;
  });
  if (actualVersion !== expected) throw new Error(`Unexpected app version: ${actualVersion}`);

  const sw = await page.evaluate(async () => {
    if (!('serviceWorker' in navigator)) return { supported: false };
    let registration = null;
    for (let attempt = 0; attempt < 30; attempt++) {
      registration = await navigator.serviceWorker.getRegistration();
      if (registration?.active) break;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    return { supported: true, active: !!registration?.active, scope: registration?.scope || null };
  });
  if (!sw.supported || !sw.active) throw new Error('Service Worker is not active on production');

  if (errors.length) throw new Error('Browser errors: ' + errors.slice(0, 10).join(' | '));

  await context.setOffline(true);
  const offlinePage = await context.newPage();
  await offlinePage.goto(base, { waitUntil: 'domcontentloaded', timeout: 30000 });
  const offlineVersion = await offlinePage.evaluate(() => {
    const match = document.documentElement.innerHTML.match(/const APP_VERSION='([^']+)'/);
    return match?.[1] || null;
  });
  if (offlineVersion !== expected) throw new Error('Offline shell did not serve expected version');
  await context.setOffline(false);
  await offlinePage.close();

  console.log('PRODUCTION PWA SMOKE TEST PASSED');
  console.log(JSON.stringify({ url: base, version: actualVersion, serviceWorker: sw, offlineShell: offlineVersion }, null, 2));
} finally {
  await browser.close();
}
