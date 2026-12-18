// Tests make no sound (HOUSE-STANDARDS, working habits): a Chrome for tests that never plays audio or speaks aloud.
//   import { quietChrome } from './quiet.mjs';  const b = await quietChrome();   (instead of chromium.launch)
// --mute-audio silences pages' sound; Windows speech goes around Chrome's audio, so every utterance is also
// spoken at volume 0. The speech still runs and its events still fire, so tests that wait on them still work.
import { chromium } from 'playwright-core';

export const HUSH = () => {
  const s = globalThis.speechSynthesis;
  if (!s) return;
  const say = s.speak.bind(s);
  s.speak = (u) => { try { u.volume = 0; } catch {} return say(u); };
};

export async function quietChrome(opts = {}) {
  const b = await chromium.launch({ channel: 'chrome', ...opts, args: [...(opts.args || []), '--mute-audio'] });
  const newContext = b.newContext.bind(b);
  b.newContext = async (o) => { const c = await newContext(o); await c.addInitScript(HUSH); return c; };
  b.newPage = async (o) => { const c = await b.newContext(o); const p = await c.newPage(); p.on('close', () => c.close().catch(() => {})); return p; };
  return b;
}
