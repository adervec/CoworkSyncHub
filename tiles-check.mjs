// Self-check for font.js tiles (house standard 33): a <select data-tiles> opens a sheet of tiles on a phone,
// picking one sets the select and fires change, code setting .value updates the button, others are untouched.
//   node tiles-check.mjs
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { quietChrome } from './quiet.mjs';

const HUB = path.dirname(fileURLToPath(import.meta.url));
const server = http.createServer(async (req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  const f = p === '/font.js' ? path.join(HUB, 'font.js') : path.join(HUB, 'test-fixtures', path.basename(p));
  try { const body = await readFile(f); res.writeHead(200, { 'content-type': f.endsWith('.js') ? 'text/javascript' : 'text/html' }).end(body); } catch { res.writeHead(404).end(); }
}).listen(0);
const b = await quietChrome();
const p = await b.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const errs = []; p.on('pageerror', (e) => errs.push(e.message));
await p.goto(`http://localhost:${server.address().port}/tiles.html`);
const fails = [], ok = (n, c) => { if (!c) fails.push(n); };

ok('the opted-in select is hidden behind a button', await p.$eval('#unit', (s) => getComputedStyle(s).display === 'none' && s.nextElementSibling.className.includes('af-pick')));
ok('the button shows the chosen option', (await p.textContent('#unit + .af-pick')) === 'Pounds');
ok('a select without data-tiles is left alone', await p.$eval('#plain', (s) => getComputedStyle(s).display !== 'none' && !s._afTiles));
await p.tap('#unit + .af-pick');
ok('a sheet of tiles opens', await p.$eval('dialog.af-sheet', (d) => d.open && d.querySelectorAll('.af-tiles button').length === 3));
ok('the current choice is marked', (await p.textContent('dialog [aria-pressed=true]')) === 'Pounds');
ok('a disabled option is a disabled tile', await p.$eval('dialog .af-tiles button:nth-child(3)', (x) => x.disabled));
ok('tiles are big enough to tap', await p.$eval('dialog .af-tiles button', (x) => x.getBoundingClientRect().height >= 44));
await p.tap('dialog .af-tiles button >> text=Kilograms');
ok('picking a tile sets the select and fires change', (await p.$eval('#unit', (s) => s.value)) === 'kg' && (await p.textContent('#log')).includes('change:kg'));
await p.waitForTimeout(100);
ok('the sheet closes', (await p.$$('dialog.af-sheet')).length === 0);
await p.evaluate(() => { document.getElementById('unit').value = 'lb'; });
ok('setting .value from code updates the button', (await p.textContent('#unit + .af-pick')) === 'Pounds');
await p.tap('#many + .af-pick');
ok('a long list gets a search box and its groups', await p.$eval('dialog.af-sheet', (d) => !!d.querySelector('input[type=search]') && d.querySelectorAll('h4').length === 2 && d.querySelector('h3').textContent === 'Exercise'));
await p.fill('dialog input[type=search]', 'pu');
ok('search narrows the tiles', (await p.$$eval('dialog .af-tiles button', (l) => l.filter((x) => !x.hidden).map((x) => x.textContent).join())) === 'Pull-up,Push-up');
await p.keyboard.press('Escape'); await p.waitForTimeout(100);
ok('Escape closes without changing', (await p.$$('dialog.af-sheet')).length === 0 && (await p.$eval('#many', (s) => s.value)) === 'Squat');
await p.evaluate(() => { const s = document.createElement('select'); s.id = 'late'; s.dataset.tiles = ''; s.innerHTML = '<option>x</option>'; document.body.append(s); });
await p.waitForTimeout(50);
ok('a select added later is upgraded too', await p.$eval('#late', (s) => !!s._afTiles));
await p.tap('#wrapped + .af-pick');
ok('a select inside its label is titled by the label alone', (await p.textContent('dialog.af-sheet h3')) === 'Sport' && (await p.getAttribute('#wrapped + .af-pick', 'aria-label')) === 'Sport: Any');
await p.keyboard.press('Escape'); await p.waitForTimeout(100);
ok('no page errors', !errs.length);
await b.close(); server.close();
console.log(fails.length ? 'tiles-check: FAILED\n  ' + fails.join('\n  ') + (errs.length ? '\n  ' + errs.join('\n  ') : '') : 'tiles-check: ok (16 checks)');
process.exit(fails.length ? 1 : 0);
