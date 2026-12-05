import fs from 'node:fs';
import vm from 'node:vm';

const fail = (message) => { console.error('QUALITY GATE FAILED:', message); process.exitCode = 1; };
const read = (path) => {
  if (!fs.existsSync(path)) throw new Error('Required file missing: ' + path);
  return fs.readFileSync(path, 'utf8');
};

try {
  const html = read('index.html');
  const sw = read('sw.js');
  const release = JSON.parse(read('release.json'));
  JSON.parse(read('release-history.json'));

  const htmlVersion = html.match(/const APP_VERSION\s*=\s*['"]([^'"]+)['"]/);
  const swVersion = sw.match(/const APP_VERSION\s*=\s*['"]([^'"]+)['"]/);
  const cacheName = sw.match(/const CACHE_NAME\s*=\s*['"]([^'"]+)['"]/);
  if (!htmlVersion || !swVersion || !cacheName) throw new Error('Cannot detect app/SW/cache versions');
  if (htmlVersion[1] !== swVersion[1]) throw new Error('index.html and sw.js versions differ');
  if (release.version !== htmlVersion[1]) throw new Error('release.json version does not match app');
  if (!cacheName[1].startsWith('moy-zikr-pro-')) throw new Error('Unexpected cache namespace');
  if (!Array.isArray(release.changes)) throw new Error('release.json changes must be an array');

  const assets = [...sw.matchAll(/const CORE_ASSETS\s*=\s*\[([\s\S]*?)\]/g)][0]?.[1];
  if (!assets) throw new Error('Cannot read CORE_ASSETS');
  for (const match of assets.matchAll(/['"]\.\/?([^'"]+)['"]/g)) {
    const path = match[1];
    if (path && !fs.existsSync(path)) throw new Error('CORE_ASSETS file missing: ' + path);
  }

  let scriptCount = 0;
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attrs = match[1], source = match[2];
    if (/\bsrc\s*=/.test(attrs) || /\btype\s*=\s*['"]application\/(?:ld\+)?json['"]/i.test(attrs) || !source.trim()) continue;
    scriptCount++;
    new vm.Script(source, { filename: 'index.html:inline-script-' + scriptCount });
  }
  new vm.Script(sw, { filename: 'sw.js' });
  if (scriptCount === 0) throw new Error('No inline application scripts were checked');

  console.log('QUALITY GATE PASSED');
  console.log('App version:', htmlVersion[1]);
  console.log('Service Worker cache:', cacheName[1]);
  console.log('Inline scripts checked:', scriptCount);
  console.log('Release metadata and required assets: OK');
} catch (error) {
  fail(error.stack || String(error));
}
