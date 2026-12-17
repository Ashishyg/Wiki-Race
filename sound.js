// Tiny synthesized sound effects (Web Audio). No files to download, nothing to cache.
let ctx = null;
let muted = false;
try { muted = localStorage.getItem('wr-muted') === '1'; } catch {}

// browsers only allow audio after a user gesture
const unlock = () => {
  ctx ??= new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === 'suspended') ctx.resume();
};
addEventListener('pointerdown', unlock, { capture: true });
addEventListener('keydown', unlock, { capture: true });

function tone(freq, { at = 0, dur = 0.12, type = 'triangle', vol = 0.18, slide = 0 } = {}) {
  if (muted || !ctx || ctx.state !== 'running') return;
  const t = ctx.currentTime + at;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  if (slide) osc.frequency.exponentialRampToValueAtTime(freq * slide, t + dur);
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(vol, t + 0.008);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(gain).connect(ctx.destination);
  osc.start(t);
  osc.stop(t + dur + 0.02);
}

export const sfx = {
  click: () => tone(520, { dur: 0.07, slide: 1.6, vol: 0.12 }),          // following a link
  tick: () => tone(660, { dur: 0.09, type: 'square', vol: 0.06 }),        // countdown 3, 2, 1
  go: () => { tone(880, { dur: 0.25, type: 'square', vol: 0.07 }); tone(1320, { at: 0.05, dur: 0.3, vol: 0.1 }); },
  join: () => { tone(440, { dur: 0.08 }); tone(660, { at: 0.07, dur: 0.1 }); },
  leave: () => { tone(500, { dur: 0.08 }); tone(330, { at: 0.07, dur: 0.12 }); },
  ding: () => { tone(1046, { dur: 0.3, type: 'sine', vol: 0.15 }); tone(1568, { at: 0.04, dur: 0.35, type: 'sine', vol: 0.08 }); }, // someone else finished
  win: () => [523, 659, 784, 1046].forEach((f, i) => tone(f, { at: i * 0.09, dur: i === 3 ? 0.45 : 0.14, type: 'square', vol: 0.07 })),
  lose: () => [392, 330, 262].forEach((f, i) => tone(f, { at: i * 0.12, dur: 0.18, vol: 0.12 })),
  error: () => tone(180, { dur: 0.18, type: 'sawtooth', vol: 0.06, slide: 0.7 }),
  pick: () => tone(740, { dur: 0.05, vol: 0.08 }),                          // ui select
  arrive: () => tone(330, { dur: 0.16, type: 'sine', vol: 0.1, slide: 1.5 }),   // a page finished loading
  armed: () => { tone(300, { dur: 0.1, type: 'square', vol: 0.05 }); tone(300, { at: 0.13, dur: 0.1, type: 'square', vol: 0.05 }); },
  giveUp: () => tone(400, { dur: 0.5, type: 'triangle', vol: 0.12, slide: 0.4 }),
  hurry: () => tone(990, { dur: 0.05, type: 'square', vol: 0.04 }),        // last 10s of the grace timer
  rival: () => tone(1200, { dur: 0.03, type: 'sine', vol: 0.03 }),         // someone else clicked a link
  start: () => [392, 523, 659].forEach((f, i) => tone(f, { at: i * 0.06, dur: 0.12, vol: 0.1 })), // host pressed start
  podium: () => [523, 523, 659, 784, 659, 784, 1046].forEach((f, i) => tone(f, { at: i * 0.11, dur: i === 6 ? 0.6 : 0.1, type: 'square', vol: 0.06 })),
  toggle: () => tone(600, { dur: 0.04, type: 'sine', vol: 0.1, slide: 1.3 }),
};

export const isMuted = () => muted;
export function setMuted(v) {
  muted = v;
  try { localStorage.setItem('wr-muted', v ? '1' : '0'); } catch {}
}
