import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { chromium } from 'playwright';

const root = resolve(process.cwd());
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.css': 'text/css; charset=utf-8'
};

const server = createServer(async (request, response) => {
  try {
    const pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
    const relative = pathname === '/' ? 'index.html' : pathname.slice(1);
    const file = resolve(root, relative);
    if (file !== root && !file.startsWith(root + sep)) {
      response.writeHead(403).end('Forbidden');
      return;
    }
    const body = await readFile(file);
    response.writeHead(200, {
      'content-type': mime[extname(file)] || 'application/octet-stream',
      'cache-control': 'no-store',
      'service-worker-allowed': '/'
    });
    response.end(body);
  } catch {
    response.writeHead(404).end('Not found');
  }
});

await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
const address = server.address();
const origin = `http://127.0.0.1:${address.port}/`;
const browser = await chromium.launch({ headless: true });

async function blockExternalRequests(context) {
  await context.route('**/*', route => {
    const url = route.request().url();
    if (url.startsWith(origin)) return route.continue();
    return route.abort();
  });
}

async function activateZikrPage(page) {
  await page.waitForFunction(() => {
    const loader = document.getElementById('startupLoader');
    return !loader || loader.classList.contains('is-hidden') || !loader.isConnected;
  }, { timeout: 20000 });
  await page.locator('.bottomTabs [data-page="home"]').click();
  await page.locator('#page-home.page.active').waitFor({ state: 'visible', timeout: 15000 });
  await page.locator('#page-home .zikrCard').first().waitFor({ state: 'visible', timeout: 15000 });
}

async function openCleanProfile() {
  const context = await browser.newContext({ serviceWorkers: 'allow' });
  await blockExternalRequests(context);
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => {
    const loader = document.getElementById('startupLoader');
    return !loader || loader.classList.contains('is-hidden') || !loader.isConnected;
  }, { timeout: 20000 });
  // The app intentionally opens on the Adhkar page; counters live on Home.
  await activateZikrPage(page);
  return { context, page, pageErrors };
}

try {
  // Two isolated browser profiles must not share local browser storage.
  const first = await openCleanProfile();
  const second = await openCleanProfile();

  const readFirstCount = page => page.locator('#page-home .zikrCard:visible').first().locator('.count').innerText();
  assert.equal((await readFirstCount(first.page)).trim(), '0', 'fresh profile should start at zero');
  assert.equal((await readFirstCount(second.page)).trim(), '0', 'second profile must be independent');

  await first.page.locator('#page-home .zikrCard:visible').first().locator('.zikrPlus').click();
  await first.page.waitForFunction(() => {
    const count = document.querySelector('#page-home .zikrCard .count');
    return count && count.textContent.trim() === '1';
  });
  assert.equal((await readFirstCount(second.page)).trim(), '0', 'first profile changes must not leak into second profile');

  // Persist a second change so the rotating recovery snapshot contains the latest count=2.
  await first.page.locator('#page-home .zikrCard:visible').first().locator('.zikrPlus').click();
  await first.page.waitForFunction(() => {
    const count = document.querySelector('#page-home .zikrCard .count');
    return count && count.textContent.trim() === '2';
  });

  const storageBeforeRestart = await first.page.evaluate(() => ({
    primary: JSON.parse(localStorage.getItem('moyZikrPro') || 'null'),
    backup: JSON.parse(localStorage.getItem('mzp_data_backup_v1') || 'null'),
    backupPrevious: JSON.parse(localStorage.getItem('mzp_data_backup_previous_v1') || 'null')
  }));
  assert.ok(storageBeforeRestart.primary?.items?.length, 'primary personal data must be persisted');
  assert.ok(storageBeforeRestart.backup || storageBeforeRestart.backupPrevious, 'a recovery snapshot must exist');

  // Simulate a process restart while offline. The active Service Worker must return the shell,
  // and the local personal counter must survive navigation/reload without any backend.
  await first.page.evaluate(() => new Promise((resolve, reject) => {
    if (!('serviceWorker' in navigator)) return reject(new Error('Service Worker unsupported'));
    navigator.serviceWorker.ready.then(registration => {
      if (!registration.active) return reject(new Error('Service Worker did not activate'));
      resolve();
    }).catch(reject);
  }));
  await first.context.setOffline(true);
  await first.page.reload({ waitUntil: 'domcontentloaded', timeout: 20000 });
  await activateZikrPage(first.page);
  await first.page.waitForFunction(() => {
    const count = document.querySelector('#page-home .zikrCard .count');
    return count && count.textContent.trim() === '2';
  }, { timeout: 15000 });
  assert.equal((await readFirstCount(first.page)).trim(), '2', 'counter must survive offline restart');

  // Simulate a damaged primary storage record. Startup must recover the latest valid backup.
  await first.page.evaluate(() => localStorage.setItem('moyZikrPro', '{broken-json'));
  await first.page.reload({ waitUntil: 'domcontentloaded', timeout: 20000 });
  await activateZikrPage(first.page);
  await first.page.waitForFunction(() => {
    const count = document.querySelector('#page-home .zikrCard .count');
    return count && count.textContent.trim() === '2';
  }, { timeout: 15000 });
  assert.equal((await readFirstCount(first.page)).trim(), '2', 'corrupt primary record must recover the latest valid snapshot');

  assert.deepEqual(first.pageErrors, [], 'first profile must not emit uncaught JavaScript errors');
  assert.deepEqual(second.pageErrors, [], 'second profile must not emit uncaught JavaScript errors');

  console.log('BROWSER LOCAL RECOVERY TEST PASSED');
  console.log(JSON.stringify({
    origin,
    isolatedProfiles: true,
    offlineRestartCounter: 2,
    corruptPrimaryRecoveredCounter: 2,
    externalNetworkBlocked: true,
    productionAndSupabaseTouched: false
  }, null, 2));

  await second.context.close();
  await first.context.close();
} finally {
  await browser.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
