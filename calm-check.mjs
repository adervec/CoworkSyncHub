// Self-check for house standard 34 in font.js: appFont.busy shows a bar for slow work (not fast work), and
// appFont.cloud.hold keeps syncDoc from starting, or from applying what it pulled, until the activity ends,
// without losing anything typed meanwhile.   node calm-check.mjs
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { quietChrome } from './quiet.mjs';

const HUB = path.dirname(fileURLToPath(import.meta.url));
const server = http.createServer(async (req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  const f = p === '/font.js' ? path.join(HUB, 'font.js') : path.join(HUB, 'test-fixtures', 'tiles.html');
  try { const body = await readFile(f); res.writeHead(200, { 'content-type': f.endsWith('.js') ? 'text/javascript' : 'text/html' }).end(body); } catch { res.writeHead(404).end(); }
}).listen(0);
const b = await quietChrome();
const p = await b.newPage();
const errs = []; p.on('pageerror', (e) => errs.push(e.message));
await p.goto(`http://localhost:${server.address().port}/`);
const fails = [], ok = (n, c) => { if (!c) fails.push(n); };
const bar = () => p.evaluate(() => !!document.querySelector('.af-busy'));

// busy
await p.evaluate(() => { window.slow = appFont.busy(new Promise((r) => setTimeout(() => r(7), 500)), 'Saving'); });
await p.waitForTimeout(250);
ok('slow work shows the bar', await bar());
ok('the bar says what it is doing', await p.evaluate(() => document.querySelector('.af-busy').getAttribute('aria-label') === 'Saving'));
ok('busy returns the work\'s result', (await p.evaluate(() => window.slow)) === 7);
ok('the bar goes when the work is done', !(await bar()));
await p.evaluate(() => appFont.busy(new Promise((r) => setTimeout(r, 40))));
await p.waitForTimeout(250);
ok('fast work never flashes a bar', !(await bar()));
ok('a blocking function gets its bar painted first', await p.evaluate(() => appFont.busy(() => {
  const seen = !!document.querySelector('.af-busy'); const t = Date.now(); while (Date.now() - t < 200); return seen;
})));
ok('a failing job still clears the bar', await p.evaluate(() => appFont.busy(() => { throw new Error('x'); }).catch(() => !document.querySelector('.af-busy'))));

// hold: a pretend cloud holding one record from another device
await p.evaluate(() => {
  const c = appFont.cloud; let file = { v: 1, t: JSON.stringify([{ id: 'phone', updatedAt: 1 }]) };
  c.stat = async () => ({ version: file.v }); c.read = async () => file.t; c.write = async (n, t) => { file = { v: file.v + 1, t }; };
  window.cloudText = () => file.t;
  window.otherDevice = () => { file = { v: file.v + 1, t: JSON.stringify(JSON.parse(file.t).concat({ id: 'tablet', updatedAt: 1 })) }; };
  window.local = [{ id: 'desk', updatedAt: 1 }]; window.saves = 0;
  window.h = { load: async () => window.local, save: async (d) => { window.saves++; window.local = d; },
    merge: (a, r) => { if (window.onMerge) window.onMerge(); return c.mergeRecords(a, r); } };
});
await p.evaluate(() => { window.release = appFont.cloud.hold('typing run'); window.run = appFont.cloud.syncDoc('t.json', window.h); });
await p.waitForTimeout(100);
ok('held: sync does not touch local data', await p.evaluate(() => window.saves === 0 && window.local.length === 1));
ok('held() reports the hold', await p.evaluate(() => appFont.cloud.held()));
await p.evaluate(() => { window.release(); return window.run; });
ok('released: the sync runs and merges', await p.evaluate(() => window.local.length === 2 && JSON.parse(window.cloudText()).length === 2));
// an activity starting mid-sync: nothing is applied, and a record typed meanwhile survives the redo
await p.evaluate(() => {
  window.otherDevice(); window.local.push({ id: 'typed-before', updatedAt: 2 });
  window.onMerge = () => { window.onMerge = null; window.release = appFont.cloud.hold('typing run'); };
  window.saves = 0; window.run = appFont.cloud.syncDoc('t.json', window.h);
});
await p.waitForTimeout(100);
ok('an activity that starts mid-sync is not interrupted', await p.evaluate(() => window.saves === 0 && appFont.cloud.held()));
await p.evaluate(() => { window.local = window.local.concat({ id: 'typed-during', updatedAt: 3 }); window.release(); return window.run; });
ok('afterwards nothing typed during the activity is lost', await p.evaluate(() => {
  const ids = JSON.parse(window.cloudText()).map((r) => r.id).sort().join();
  return ids === 'desk,phone,tablet,typed-before,typed-during';
}));

// the runner watch: a late runner shows a bar, "Got it" hides it until the next stall, a fresh one shows none
const watch = (at, state) => p.evaluate(([at, state]) => {
  window.cowork = window.cowork || {}; appFont.getAccount = () => ({ name: 'x' }); appFont.cloud.signIn = async () => {};
  appFont.cloud.read = async (n) => n === 'hub-runner-status.json' ? JSON.stringify({ at, host: 'desk', every_minutes: 30, jobs: { replies: { state } } }) : null;
  return appFont.runnerWatch(true).then(() => !!document.getElementById('app-runner-late'));
}, [at, state]);
const ago = (h) => new Date(Date.now() - h * 3600e3).toISOString();
const threeDays = ago(72);
ok('a runner silent for 3 days shows the bar', await watch(threeDays, 'ok'));
ok('the bar names the computer and when', /desk.*3 days ago/.test(await p.textContent('#app-runner-late')));
await p.click('#app-runner-late button');
ok('"Got it" hides it, and it stays hidden for that stall', !(await watch(threeDays, 'ok')));
ok('a new stall shows it again', await watch(ago(5), 'ok'));
ok('a runner back on time clears it', !(await watch(ago(0.2), 'ok')));
ok('a runner that runs but fails shows it', await watch(ago(0.3), 'failed'));
// a hold keeps the screen awake (standard 37), and lets go when released
const lock = await p.evaluate(async () => {
  const log = [];
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async () => { log.push('on'); return { release: async () => log.push('off'), addEventListener() {} }; } } });
  const r = appFont.cloud.hold('workout'); await new Promise((z) => setTimeout(z, 20));
  const on = appFont.cloud.awake(); r(); await new Promise((z) => setTimeout(z, 20));
  const r2 = appFont.cloud.hold('reading', { awake: false }); r2();
  return { on, off: !appFont.cloud.awake(), log: log.join() };
});
ok('a hold keeps the screen awake', lock.on);
ok('release lets the screen sleep; awake:false never asks', lock.off && lock.log === 'on,off');
ok('no page errors', !errs.length);
await b.close(); server.close();
if (fails.length || errs.length) { console.log('calm-check: FAIL\n  ' + fails.concat(errs).join('\n  ')); process.exit(1); }
console.log('calm-check: ok (21 checks)');
