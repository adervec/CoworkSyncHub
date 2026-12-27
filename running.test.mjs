// The shared running arithmetic (running.js). Run: node --test running.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as R from './running.js';

const day = (n, h = 7) => new Date(2026, 5, n, h);
const run = (n, km, min, hr = null, type = 'running') => ({ type, start: day(n), distance_m: km * 1000, moving_s: min * 60, elapsed_s: min * 60, avg_hr: hr });
const close = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} is not ${b}`);

test('load: an hour at threshold is 100, an easy hour less, no heart rate falls back to pace', () => {
  close(R.activityLoad(run(1, 12, 60, 170), 170, {}), 100);
  close(R.activityLoad(run(1, 10, 60, 136), 170, {}), 64);
  close(R.activityLoad(run(1, 10, 60), null, { running: 10 / 3.6 }), 100);
  close(R.activityLoad(run(1, 10, 60), null, {}), 56.25);
  assert.equal(R.activityLoad({ load: 42 }, 170, {}), 42);        // a lifting session brings its own
  assert.equal(R.activityLoad({ type: 'running' }, 170, {}), 0);
});

test('weeks run Monday to Sunday in local time, empty ones included', () => {
  const w = R.weeklyTotals([run(1, 10, 60), run(7, 5, 30), run(8, 8, 50), { type: 'yoga', start: day(8), moving_s: 3600 }], day(10), 3);
  assert.deepEqual(w.map(x => x[0]), ['2026-05-25', '2026-06-01', '2026-06-08']);
  assert.deepEqual(w.map(x => x[1]), [0, 15, 8]);
  assert.equal(R.weekStart('2026-11-01'), '2026-10-26');
  assert.equal(R.addDayKey('2026-03-07', 2), '2026-03-09');       // over a clock change
});

test('the curve: fitness builds slowly, fatigue fast, form is the difference', () => {
  const daily = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [R.addDayKey('2026-05-01', i), 60]));
  const [d, load, ctl, atl, tsb] = R.loadCurve(daily, '2026-05-30', 60).at(-1);
  assert.equal(d, '2026-05-30'); assert.equal(load, 60);
  assert.ok(atl > 55 && ctl > 25 && ctl < 35); close(tsb, ctl - atl);
});

test('a longer run than usual is measured against the last 30 days', () => {
  const base = [['2026-05-20', 10000], ['2026-05-25', 8000], ['2026-04-01', 30000]];
  assert.deepEqual(R.sessionSpike([...base, ['2026-06-01', 14000]]), [1.4, 14000, 10000]);
  assert.equal(R.sessionSpike([['2026-06-01', 14000]]), null);
  assert.equal(R.sessionSpike([]), null);
});

test('nothing in, nothing broken', () => {
  assert.deepEqual(R.thresholds([]), [null, {}]);
  assert.deepEqual(R.dailyLoads([], null, {}), {});
  assert.equal(R.weeklyTotals([], day(1), 4).length, 4);
});
