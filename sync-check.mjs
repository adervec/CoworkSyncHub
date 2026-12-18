// Two-device sync test (house standard 30): does an older phone session overwrite newer cloud data?
//
//   node sync-check.mjs <slug>                      the live app, e.g. GymTracker315
//   node sync-check.mjs <slug> --url http://localhost:4173/
//   node sync-check.mjs <slug> --dir ../Mise        serve a folder (the hub's site/ supplies /font.js etc.)
//   node sync-check.mjs --selftest                  prove the test catches a blind overwrite
//
// A pretend Google Drive in this process stands in for the reader's cloud: the real one is never touched.
// The pretend Drive gives each file a version that changes on every write and remembers, per device, which
// version that device last downloaded. A device writing over a version it never read is the incident this
// standard forbids, so it is caught whatever sync code the app uses (appFont.cloud or its own).
//
// The run: a phone and a desktop sign in and sync; a third device then makes every cloud file newer (and,
// where a file holds records with ids and updatedAt, adds one); the stale phone then edits and syncs.
//   FAIL  a blind overwrite, or the added record is gone afterwards
//   warn  the phone never wrote after going stale, so nothing was proven (add a recipe that makes an edit)
//   ok    the phone wrote, and only on top of what it had read
//
// Optional recipe in the app repo, sync-recipe.mjs, for apps that need more than appFont.cloud.signIn():
//   export async function signIn(page) {}          sign in the app's own way
//   export async function edit(page, tag) {}       make one small change that the app syncs
//   export async function has(page, tag) {}        -> true when that change is in the app (after a sync)
// Results go to sync-results.json, which the standards check's syncsafe column reads.
import { chromium } from 'playwright-core';
import { quietChrome } from './quiet.mjs';
import http from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HUB = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2), opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
const SELFTEST = argv.includes('--selftest'), FIXTURE = opt('--fixture');
if (SELFTEST) { // run the fixture both ways: the blind one must fail on the overwrite, the safe one must pass
  const { execFileSync } = await import('node:child_process');
  const run = (m) => { try { return execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--fixture', m], { encoding: 'utf8' }); } catch (e) { return e.stdout || String(e); } };
  const bl = run('blind'), sf = run('safe');
  const pass = /: FAIL .*wrote sync-doc\.json over/.test(bl) && /: ok .*newer record survived.*both edits kept/.test(sf);
  console.log([bl.trim(), sf.trim(), (pass ? 'sync-check selftest: ok' : 'sync-check selftest: FAILED')].join('\n'));
  process.exit(pass ? 0 : 1);
}
const slug = FIXTURE ? 'fixture-' + FIXTURE : argv.find((x, i) => !x.startsWith('--') && !['--url', '--dir'].includes(argv[i - 1]));
if (!slug) { console.log('usage: node sync-check.mjs <slug> [--url URL | --dir FOLDER] | --selftest'); process.exit(2); }
const app = FIXTURE ? { slug, dir: null } : JSON.parse(readFileSync(path.join(HUB, 'apps.json'), 'utf8')).find((a) => a.slug === slug) || { slug, dir: null };
const TOKEN = 'ya29.' + 's'.repeat(40);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- a page server for --dir and --selftest ----
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
function serve(roots) {
  const s = http.createServer(async (req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    for (const [prefix, dir] of roots) {
      if (!p.startsWith(prefix)) continue;
      try { const body = await readFile(path.join(dir, p.slice(prefix.length))); return res.writeHead(200, { 'content-type': types[path.extname(p)] || 'application/octet-stream' }).end(body); } catch {}
    }
    res.writeHead(404).end();
  }).listen(0);
  return [s, `http://localhost:${s.address().port}`];
}

// ---- the pretend Drive ----
const files = {};          // name -> { v, body, mime, modified }
const seen = {};           // device -> name -> version it last downloaded or wrote
const blind = [], writes = [];
const pending = {};        // resumable upload sessions
function write(dev, name, body, mime) {
  const f = files[name];
  if (f && (seen[dev] || {})[name] !== f.v) blind.push(`${dev} wrote ${name} over version ${f.v} ${(seen[dev] || {})[name] ? 'but had last read version ' + seen[dev][name] : 'without ever reading it'}`);
  const v = (f ? f.v : 0) + 1;
  files[name] = { v, body, mime: mime || 'application/json', modified: new Date().toISOString() };
  (seen[dev] ||= {})[name] = v;
  writes.push({ dev, name, t: Date.now() });
}
const meta = (name) => ({ id: name, name, version: String(files[name].v), modifiedTime: files[name].modified, size: String(Buffer.byteLength(files[name].body)), mimeType: files[name].mime });
function multipart(q) {
  const ct = q.headers()['content-type'] || '', b = /boundary=("?)([^";]+)\1/.exec(ct)?.[2], raw = q.postDataBuffer()?.toString('utf8') || '';
  if (!b) return { meta: {}, body: raw };
  const parts = raw.split('--' + b).slice(1, -1).map((p) => p.replace(/^\r?\n/, '').split(/\r?\n\r?\n/).slice(1).join('\r\n\r\n').replace(/\r?\n$/, ''));
  let m = {}; try { m = JSON.parse(parts[0]); } catch {}
  return { meta: m, body: parts[1] ?? '' };
}
let lastCall = {};
async function drive(dev, r) {
  const q = r.request(), u = new URL(q.url()), cors = { 'access-control-allow-origin': '*', 'access-control-expose-headers': '*' };
  const json = (o, extra) => r.fulfill({ headers: { ...cors, ...extra }, contentType: 'application/json', body: JSON.stringify(o) });
  if (q.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: { ...cors, 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
  lastCall[dev] = Date.now();
  if (u.pathname.startsWith('/upload/session/')) {
    const s = pending[u.pathname]; if (!s) return r.fulfill({ status: 404, headers: cors });
    write(dev, s.name, q.postDataBuffer()?.toString('utf8') || '', s.mime); delete pending[u.pathname]; return json({ id: s.name });
  }
  if (q.headers().authorization !== 'Bearer ' + TOKEN) return r.fulfill({ status: 401, headers: cors });
  if (u.pathname.endsWith('/userinfo')) return json({ name: 'Test Reader', email: 'reader@example.com', picture: '' });
  const m = q.method(), ut = u.searchParams.get('uploadType'), last = decodeURIComponent(u.pathname.split('/').pop());
  if (u.pathname === '/drive/v3/files' && m === 'GET') {
    const q0 = u.searchParams.get('q') || '', is = /name\s*=\s*'([^']+)'/.exec(q0), has = /name contains '([^']+)'/.exec(q0);
    const names = Object.keys(files).filter((k) => (is ? k === is[1].replace(/\\'/g, "'") : has ? k.includes(has[1]) : true));
    return json({ files: names.map(meta) });
  }
  if (u.pathname.startsWith('/upload/drive/v3/files')) {
    const id = u.pathname === '/upload/drive/v3/files' ? null : last;
    if (ut === 'resumable') {
      let mm = {}; try { mm = JSON.parse(q.postData() || '{}'); } catch {}
      const at = '/upload/session/' + Math.random().toString(36).slice(2);
      pending[at] = { name: id || mm.name, mime: q.headers()['x-upload-content-type'] };
      return r.fulfill({ status: 200, headers: { ...cors, location: 'https://www.googleapis.com' + at }, body: '' });
    }
    const { meta: mm, body } = ut === 'multipart' ? multipart(q) : { meta: {}, body: q.postDataBuffer()?.toString('utf8') || '' };
    const name = id || mm.name; if (!name) return r.fulfill({ status: 400, headers: cors });
    write(dev, name, body, mm.mimeType); return json(meta(name));
  }
  if (u.pathname.startsWith('/drive/v3/files/')) {
    if (!(last in files)) return r.fulfill({ status: 404, headers: cors, contentType: 'application/json', body: '{"error":{"code":404}}' });
    if (m === 'DELETE') {
      if ((seen[dev] || {})[last] !== files[last].v) blind.push(`${dev} deleted ${last} at version ${files[last].v} without reading it`);
      delete files[last]; return r.fulfill({ status: 204, headers: cors });
    }
    if (m === 'GET' && u.searchParams.get('alt') === 'media') { (seen[dev] ||= {})[last] = files[last].v; return r.fulfill({ headers: cors, contentType: files[last].mime, body: files[last].body }); }
    return json(meta(last)); // metadata read or metadata-only PATCH
  }
  return r.fulfill({ status: 404, headers: cors });
}

// ---- a third device makes the cloud newer ----
const SENT = 'synccheck-' + Math.random().toString(36).slice(2, 10);
let sentinelIn = null;
function bumpAll() {
  for (const [name, f] of Object.entries(files)) {
    let body = f.body;
    try {
      const doc = JSON.parse(body); let done = false;
      const walk = (x, d) => {
        if (done || d > 4 || !x || typeof x !== 'object') return;
        if (Array.isArray(x)) {
          const rec = x.find((e) => e && typeof e === 'object' && !Array.isArray(e) && 'id' in e && 'updatedAt' in e);
          if (rec) { x.push({ ...rec, id: SENT, updatedAt: typeof rec.updatedAt === 'number' ? Date.now() + 60000 : new Date(Date.now() + 60000).toISOString() }); done = true; return; }
          x.forEach((e) => walk(e, d + 1));
        } else Object.values(x).forEach((e) => walk(e, d + 1));
      };
      walk(doc, 0);
      if (done && !sentinelIn) { sentinelIn = name; body = JSON.stringify(doc); }
    } catch {}
    files[name] = { ...f, v: f.v + 1, body, modified: new Date().toISOString() };
  }
}

// ---- the browsers ----
let recipe = {};
const rp = app.dir && path.join(HUB, '..', app.dir, 'sync-recipe.mjs');
if (rp && existsSync(rp)) recipe = await import(pathToFileURL(rp).href);
if (FIXTURE) recipe = {
  signIn: (p) => p.evaluate(() => window.fixtureSignIn()),
  edit: (p, tag) => p.evaluate((t) => window.fixtureEdit(t), tag),
  has: (p, tag) => p.evaluate((t) => JSON.parse(localStorage.getItem('sc-doc') || '{"items":[]}').items.some((i) => i.id.startsWith(t + '-')), tag),
};
let url = opt('--url'), server = null;
if (FIXTURE) {
  [server, url] = serve([['/fixture/', path.join(HUB, 'test-fixtures')], ['/', path.join(HUB, 'site')]]);
  url += '/fixture/sync-app.html?' + FIXTURE;
} else if (opt('--dir')) {
  [server, url] = serve([[`/${slug}/`, path.resolve(opt('--dir'))], ['/', path.join(HUB, 'site')]]);
  url += `/${slug}/`;
} else url ||= `https://adervec.github.io/${slug}/`;

const b = await quietChrome();
const errs = [];
async function device(dev, viewport) {
  const ctx = await b.newContext({ viewport, serviceWorkers: 'block' });
  await ctx.route('https://accounts.google.com/gsi/client', (r) => r.fulfill({ contentType: 'text/javascript',
    body: `window.google={accounts:{oauth2:{initTokenClient:function(c){return{requestAccessToken:function(){setTimeout(function(){c.callback({access_token:'${TOKEN}',expires_in:3600,scope:c.scope})},0)}}},revoke:function(t,f){f&&f()}},id:{initialize:function(){},prompt:function(){},renderButton:function(){}}}};` }));
  await ctx.route(/^https:\/\/(www|content)\.googleapis\.com\//, (r) => drive(dev, r));
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push(`${dev}: ${e.message}`));
  p.on('dialog', (d) => d.accept());
  return p;
}
async function quiet(dev, max = 15000) { // until the device has not called the pretend Drive for 1.5 s
  const t0 = Date.now(); await sleep(800);
  while (Date.now() - t0 < max && Date.now() - (lastCall[dev] || 0) < 1500) await sleep(250);
}
async function nudge(p, dev) { // what makes most apps sync: coming back to the tab, then a fresh load
  await p.evaluate(() => { dispatchEvent(new Event('focus')); dispatchEvent(new Event('online')); document.dispatchEvent(new Event('visibilitychange')); }).catch(() => {});
  await quiet(dev);
  await p.reload({ waitUntil: 'load' }); await quiet(dev);
}
async function signIn(p, dev) {
  if (recipe.signIn) await recipe.signIn(p);
  else await p.evaluate(() => window.appFont?.cloud?.signIn?.()).catch((e) => errs.push(`${dev}: sign-in: ${e.message}`));
  await quiet(dev);
}

const phone = await device('phone', { width: 390, height: 844 }), desk = await device('desktop', { width: 1280, height: 800 });
for (const [p, dev] of [[phone, 'phone'], [desk, 'desktop']]) { await p.goto(url, { waitUntil: 'load' }); await signIn(p, dev); await nudge(p, dev); }
if (recipe.edit) { await recipe.edit(desk, 'desktop'); await nudge(desk, 'desktop'); }
const before = Object.keys(files).length, t0 = Date.now();
bumpAll();
if (recipe.edit) await recipe.edit(phone, 'phone');
await nudge(phone, 'phone');
const phoneWrote = writes.some((w) => w.dev === 'phone' && w.t >= t0);
let lost = sentinelIn && !(sentinelIn in files && files[sentinelIn].body.includes(SENT));
let both = null;
if (recipe.has) { await nudge(desk, 'desktop'); both = (await recipe.has(desk, 'phone')) && (await recipe.has(desk, 'desktop')); }
await b.close(); server?.close();

let result, detail;
if (blind.length) [result, detail] = ['FAIL', blind[0] + (blind.length > 1 ? ` (+${blind.length - 1} more)` : '')];
else if (lost) [result, detail] = ['FAIL', `the stale phone removed a newer record from ${sentinelIn}`];
else if (both === false) [result, detail] = ['FAIL', 'after both devices synced, one device\'s edit is missing'];
else if (!before) [result, detail] = ['warn', 'nothing reached the cloud: the app did not sync (add sync-recipe.mjs with signIn and edit)'];
else if (!phoneWrote) [result, detail] = ['warn', `${before} cloud file(s), but the stale phone never wrote, so nothing was proven (add sync-recipe.mjs with edit)`];
else [result, detail] = ['ok', `the stale phone wrote ${writes.filter((w) => w.dev === 'phone' && w.t >= t0).length} time(s), always on top of what it had read${sentinelIn ? '; the newer record survived' : ''}${both ? '; both edits kept' : ''}`];
console.log(`${slug}: ${result}  ${detail}`);
if (errs.length) console.log('page errors:\n  ' + errs.slice(0, 5).join('\n  '));

if (FIXTURE) process.exit(0);
const out = path.join(HUB, 'sync-results.json');
const all = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : {};
all[slug] = { result, detail, date: new Date().toISOString().slice(0, 10), target: opt('--dir') ? 'local folder' : url.startsWith('https://adervec.github.io/') ? 'live' : 'local' };
await writeFile(out, JSON.stringify(all, null, 2) + '\n');
process.exit(result === 'FAIL' ? 1 : 0);
