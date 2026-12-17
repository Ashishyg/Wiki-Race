import { DiscordSDK } from '@discord/embedded-app-sdk';
import { sfx, isMuted, setMuted } from './sound.js';

// ---------- theme (saved choice, else the system's) ----------
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
const setTheme = (t) => {
  document.documentElement.dataset.theme = t;
  document.querySelector('#theme-btn use')?.setAttribute('href', t === 'dark' ? '#i-sun' : '#i-moon');
};
setTheme(store.get('wr-theme') ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));

// ---------- helpers ----------
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const pretty = (t) => String(t ?? '').replaceAll('_', ' ');
const norm = (t) => pretty(t).trim().toLowerCase();
const clicks = (n) => `${n} click${n === 1 ? '' : 's'}`;
const fmt = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const ic = (name, cls = '') => `<svg class="i ${cls}"><use href="#i-${name}"/></svg>`;
// only touch the DOM when content actually changed: no flicker, no wasted layout on slow devices
const html = (el, s) => { if (el._h !== s) { el._h = s; el.innerHTML = s; } };
const text = (el, s) => { s = String(s ?? ''); if (el.textContent !== s) el.textContent = s; };
const COLORS = ['#ffd23f', '#ff8fb7', '#8fd6ff', '#b4f0a0', '#ffb36b', '#c9b5ff', '#7ee0c8'];
const color = (id) => COLORS[[...String(id)].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
const avatar = (p, size = '') => `<div class="av ${size}" style="background:${color(p.id)}">${esc(p.name?.[0]?.toUpperCase())}${
  p.avatar ? `<img class="av-img" alt="" src="/discord-cdn/avatars/${esc(p.id)}/${esc(p.avatar)}.png?size=128">` : ''}</div>`;
// broken avatar images (e.g. no mapping) fall back to the initial underneath
document.addEventListener('error', (e) => e.target.classList?.contains('av-img') && e.target.remove(), true);

let toastTimer;
function toast(text) {
  sfx.error();
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').hidden = true), 4000);
}

const TERRAIN = {
  easy: { level: 1, name: 'Easy', desc: 'Start and target are pages everyone has heard of.' },
  medium: { level: 2, name: 'Medium', desc: 'Start anywhere. The target is still famous.' },
  hard: { level: 3, name: 'Hard', desc: 'Two random pages. Could be a moth, could be a mayor.' },
  custom: { level: 0, name: 'Custom', desc: 'The host picks both pages. Settle that argument.' },
};

// ---------- starting loader ----------
const TIPS = [
  'Countries are the motorways of Wikipedia. Almost everything links to one.',
  'Lost? Go broad first, then narrow down.',
  'The boxes at the very bottom of an article are packed with shortcuts.',
  'Years are hubs too. The page for 1969 links to half of history.',
  'Redirects count. A link to "UK" lands you on United Kingdom.',
  'No search bar, no back button. Choose wisely.',
];
const bootStart = performance.now();
let tipIndex = Math.floor(Math.random() * TIPS.length);
const tipTimer = setInterval(() => { text($('boot-tip'), TIPS[++tipIndex % TIPS.length]); }, 3200);
text($('boot-tip'), TIPS[tipIndex]);
function bootStep(label, pct) {
  text($('boot-status'), label);
  $('boot-bar').style.transform = `scaleX(${pct / 100})`;
}
bootStep('Loading', 15);
async function bootDone() {
  bootStep('Ready', 100);
  // stay up long enough to read, so the screen never just flashes
  await new Promise((r) => setTimeout(r, Math.max(450, 1600 - (performance.now() - bootStart))));
  clearInterval(tipTimer);
  $('boot').classList.add('leaving');
  await new Promise((r) => setTimeout(r, 420));
  $('boot').remove();
}

// ---------- Discord sign-in ----------
// Inside Discord the URL has frame_id; in a plain browser we run with a fake user for testing
async function identify() {
  if (!new URLSearchParams(location.search).has('frame_id')) {
    const id = crypto.randomUUID();
    return { room: 'local', id, name: store.get('wr-name') || 'Player ' + id.slice(0, 4), avatar: null, local: true };
  }
  const sdk = new DiscordSDK(import.meta.env.VITE_DISCORD_CLIENT_ID);
  bootStep('Connecting to Discord', 35);
  await sdk.ready();
  bootStep('Signing you in', 60);
  const { code } = await sdk.commands.authorize({
    client_id: import.meta.env.VITE_DISCORD_CLIENT_ID,
    response_type: 'code', state: '', prompt: 'none', scope: ['identify'],
  });
  const { access_token } = await (await fetch('/api/token', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
  })).json();
  const { user } = await sdk.commands.authenticate({ access_token });
  return { room: sdk.instanceId, id: user.id, name: user.global_name ?? user.username, avatar: user.avatar };
}

// ---------- the article (full Wikipedia page in a shadow root so its CSS can't leak) ----------
const NAMESPACE = /^(File|Image|Media|Category|Template|Template talk|Help|Wikipedia|WP|Portal|Special|Talk|User|User talk|Draft|Module|MediaWiki|Book|TimedText|Wiktionary|Wikt|Wikisource|Wikiquote|Commons|Meta|Species):/i;
const ARTICLE_CSS = `
  :host { display: block; --ink: #14110f; --blue: #2f5bff; --yellow: #ffd23f; color-scheme: light; }
  #body { max-width: 900px; margin: 0 auto; padding: 26px 42px 90px; font: 400 17px/1.7 var(--read); color: var(--ink); }
  #body h1 { font: 800 40px/1.05 var(--font); letter-spacing: -.03em; margin: 0 0 10px; padding-bottom: 12px; border-bottom: 2.5px solid var(--ink); }
  #body h2 { font: 800 26px/1.2 var(--font); letter-spacing: -.02em; border-bottom: 2px solid var(--ink); }
  #body h3, #body h4 { font: 800 19px/1.3 var(--font); }
  .infobox, .navbox, .wikitable, .sidebar, table { font-family: var(--font); font-size: 13px; line-height: 1.45; }
  /* long articles: only lay out and paint the sections near the screen */
  section { content-visibility: auto; contain-intrinsic-size: auto 900px; }
  a { color: #8a8378; text-decoration: none; cursor: default; }
  a[data-title] { color: var(--blue); cursor: pointer; font-weight: 600; text-decoration: underline; text-decoration-thickness: 1.5px; text-underline-offset: 2px; text-decoration-color: rgba(47,91,255,.35); }
  a[data-title]:hover { color: var(--ink); background: var(--yellow); text-decoration-color: var(--ink); }
  img { max-width: 100%; height: auto; }
  .mw-editsection, .mw-empty-elt { display: none !important; }
  @media (max-width: 760px) { #body { padding: 16px 16px 60px; } #body h1 { font-size: 30px; } .infobox { float: none !important; margin: 0 auto 12px !important; width: 100% !important; } }
`;
const shadow = $('article').attachShadow({ mode: 'open' });
shadow.innerHTML = `<link id="wcss" rel="stylesheet"><style>${ARTICLE_CSS}</style><div id="body"></div>`;
let current = null, loadToken = 0, loading = false;

const linkTitle = (a) => {
  try { return pretty(decodeURIComponent((a.getAttribute('href') || '').replace(/^\.\//, '').split('#')[0])); }
  catch { return null; }
};

// Loads an article and returns its canonical title (after redirects), or null on failure
async function load(title) {
  const token = ++loadToken;
  loading = true;
  $('article').classList.add('loading');
  try {
    const r = await fetch('/wiki/api/rest_v1/page/html/' + encodeURIComponent(pretty(title).replaceAll(' ', '_')));
    if (!r.ok) throw new Error(r.status);
    const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
    if (token !== loadToken) return null; // a newer load (or a new race) superseded this one

    const canon = doc.querySelector('link[rel="dc:isVersionOf"]')?.getAttribute('href')?.split('/wiki/')[1];
    const real = canon ? pretty(decodeURIComponent(canon)) : pretty(title);
    const css = doc.querySelector('link[rel="stylesheet"]')?.getAttribute('href');
    if (css && !shadow.getElementById('wcss').getAttribute('href')) shadow.getElementById('wcss').setAttribute('href', '/wiki' + css.replace(/^(https?:)?\/\/[^/]+/, ''));

    for (const a of doc.body.querySelectorAll('a')) {
      const t = (a.getAttribute('rel') || '').split(/\s+/).includes('mw:WikiLink') && !a.classList.contains('new') && linkTitle(a);
      a.removeAttribute('href');
      if (t && !NAMESPACE.test(t) && norm(t) !== norm(real)) a.dataset.title = t;
    }
    for (const img of doc.body.querySelectorAll('img')) {
      const src = img.getAttribute('src') || '';
      const m = src.match(/^(?:https:)?\/\/(upload|thumb)\.wikimedia\.org(\/.*)$/);
      if (!m) { img.remove(); continue; }
      img.setAttribute('src', (m[1] === 'upload' ? '/img' : '/thumb') + m[2]);
      img.removeAttribute('srcset');
      img.setAttribute('loading', 'lazy');
      img.setAttribute('decoding', 'async');
    }
    doc.body.querySelectorAll('script, link, meta, audio, video, iframe').forEach((e) => e.remove());

    shadow.getElementById('body').innerHTML = `<h1>${esc(real)}</h1>` + doc.body.innerHTML;
    $('article').scrollTop = 0;
    current = real;
    return real;
  } catch {
    if (token === loadToken) toast("Couldn't reach that page, try another link.");
    return null;
  } finally {
    if (token === loadToken) { loading = false; $('article').classList.remove('loading'); }
  }
}

shadow.addEventListener('click', async (e) => {
  const a = e.target.closest('a');
  if (!a) return;
  e.preventDefault();
  if (!a.dataset.title || !canMove()) return;
  sfx.click();
  const raceId = state.raceId;
  const real = await load(a.dataset.title);
  if (real && state.raceId === raceId) { sfx.arrive(); send({ type: 'move', page: real }); }
});

// ---------- state ----------
let ws, me, state = { players: [] }, offset = 0, shownRace = null, goRace = null;
const send = (m) => ws?.readyState === 1 && ws.send(JSON.stringify(m));
const now = () => Date.now() + offset;
const mine = () => state.players.find((p) => p.id === me.id);
const isHost = () => state.hostId === me.id;
const canMove = () => {
  const p = mine();
  return state.phase === 'racing' && now() >= state.startedAt && p?.role === 'racer' && !p.finishedAt && !p.gaveUp && !loading;
};

function ranked() {
  const racers = state.players.filter((p) => p.role === 'racer');
  return racers.sort((a, b) =>
    (a.finishedAt ?? Infinity) - (b.finishedAt ?? Infinity) || (a.gaveUp - b.gaveUp) || (a.clicks - b.clicks));
}

const crumbs = (p) => `<div class="crumbs">${p.path.map((t) =>
  `<span class="${norm(t) === norm(state.target?.title) ? 'goal' : ''}">${esc(t)}</span>`).join(ic('chev'))}</div>`;

// ---------- rendering ----------
function show(id) {
  for (const s of document.querySelectorAll('.screen:not(#boot)')) s.hidden = s.id !== id;
}
const nameOf = (id) => state.players.find((p) => p.id === id)?.name ?? 'the host';
const you = (p) => (p.id === me.id ? '<span class="you">you</span>' : '');
const pips = (n) => !n ? `<span class="pips">${ic('flag')}</span>` : `<span class="pips">${[1, 2, 3].map((i) => `<i class="${i <= n ? 'on' : ''}"></i>`).join('')}</span>`;

// wins across rounds this session; hidden until the first race ends
function renderScores(el) {
  const list = state.scores ?? [];
  el.hidden = !list.length;
  if (!list.length) return;
  const top = list[0].wins;
  html(el, `<h2>${ic('crown')} Scoreboard<span class="count">${list.reduce((n, s) => Math.max(n, s.played), 0)}</span></h2>
    <ol class="tally">${list.map((s, i) => `
      <li class="${s.wins && s.wins === top ? 'lead' : ''}"><span class="rk">${i + 1}</span>${avatar(s, 'sm')}
        <div class="who">${esc(s.name)}${you(s)}<small>${s.finished} of ${s.played} finished</small></div>
        <span class="wins"><b>${s.wins}</b> ${s.wins === 1 ? 'win' : 'wins'}</span></li>`).join('')}</ol>`);
}

function renderLobby() {
  show('lobby');
  renderScores($('scores-lobby'));
  text($('party-count'), state.players.length);
  html($('party'), state.players.map((p) => `
    <li>${avatar(p)}<div>${esc(p.name)}${you(p)}</div>
      ${p.id === state.hostId ? `<span class="tag host">${ic('crown')} Host</span>` : ''}
      ${p.sitOut ? `<span class="tag watching">${ic('eye')} Watching</span>` : ''}</li>`).join(''));
  $('sitout').checked = !!mine()?.sitOut;
  html($('terrain'), Object.entries(TERRAIN).map(([k, t]) => `
    <button data-d="${k}" class="${state.difficulty === k ? 'on' : ''}" ${isHost() ? '' : 'disabled'}>
      <b>${t.name}</b><span class="desc">${t.desc}</span>${pips(t.level)}</button>`).join(''));
  $('rename').hidden = !me.local;
  if (me.local && document.activeElement !== $('my-name')) $('my-name').value = mine()?.name ?? '';
  const custom = state.difficulty === 'custom';
  $('custom').hidden = !custom;
  for (const [id, key] of [['c-start', 'start'], ['c-target', 'target']]) {
    const el = $(id);
    el.disabled = !isHost();
    if (document.activeElement !== el) el.value = state.custom?.[key] ?? ''; // don't fight the host's typing
  }
  const anyRacer = state.players.some((p) => !p.sitOut);
  $('start').hidden = !isHost();
  $('start').disabled = !anyRacer || (custom && !(state.custom?.start?.trim() && state.custom?.target?.trim()));
  text($('host-note'), isHost()
    ? (anyRacer ? (state.players.length > 1 ? "You're the host. Hit start when everyone's in." : 'Playing solo? Fine by us. Friends can join any time.') : 'Someone has to actually play.')
    : `${nameOf(state.hostId)} is the host and picks when to start.`);
}

function renderRace() {
  show('race');
  const p = mine();
  const watching = p?.role !== 'racer' || p.finishedAt || p.gaveUp;
  text($('r-start'), state.start.title);
  text($('r-target'), state.target.title);
  text($('r-clicks'), p?.role === 'racer' ? p.clicks : '–');
  text($('d-title'), state.target.title);
  text($('d-desc'), state.target.description);
  text($('d-extract'), state.target.extract);

  html($('board'), ranked().map((r, i) => `
    <li class="${r.finishedAt ? 'done' : ''} ${r.gaveUp ? 'out' : ''}"><span class="rk">${i + 1}</span>${avatar(r, 'sm')}
      <div class="who">${esc(r.name)}${you(r)}
        <small>${r.finishedAt ? `made it in ${fmt(r.finishedAt - state.startedAt)}` : r.gaveUp ? 'gave up' : esc(r.page)}</small></div>
      <span class="score">${r.clicks}</span></li>`).join(''));

  $('giveup').hidden = !!watching;
  $('back').hidden = !!watching;
  $('back').disabled = !(p?.trail?.length > 1);
  $('article').hidden = !!watching;
  $('watch').hidden = !watching;
  $('banner').hidden = !(p?.role === 'racer' && watching);
  $('banner').classList.toggle('out', !!p?.gaveUp);
  if (p?.finishedAt) {
    const place = ranked().filter((r) => r.finishedAt).findIndex((r) => r.id === me.id) + 1;
    html($('banner'), `${ic('checker')}<span>${['', 'First place!', 'Second!', 'Third!'][place] ?? `#${place}.`} You got there in ${clicks(p.clicks)}. Now watch the others sweat.</span>`);
  } else if (p?.gaveUp) html($('banner'), `${ic('eye')}<span>You gave up. No shame. Watch how the others do it.</span>`);
  if (watching) {
    html($('watch'), (p?.role !== 'racer' ? `<p class="watch-note">${ic('eye')} You're watching this one. You'll be in the next race.</p>` : '') +
      ranked().map((r) => `
        <div class="card"><div class="head2">${avatar(r)}<div>${esc(r.name)}${you(r)}
          <small>${clicks(r.clicks)}${r.finishedAt ? ', made it' : r.gaveUp ? ', gave up' : ''}</small></div></div>
          <div class="now">${esc(r.page)}</div>${crumbs(r)}</div>`).join(''));
  }
}

function renderResults() {
  show('results');
  const list = ranked();
  text($('res-route'), `${state.start.title} to ${state.target.title}`);
  const order = [list[1], list[0], list[2]]; // podium: 2nd, 1st, 3rd
  html($('podium'), order.map((p, i) => p && p.finishedAt ? `
    <div class="step p${[2, 1, 3][i]}">${avatar(p, 'lg')}<div class="nm">${esc(p.name)}</div>
      <small>${clicks(p.clicks)}, ${fmt(p.finishedAt - state.startedAt)}</small>
      <div class="block">${[2, 1, 3][i]}</div></div>` : '').join('') ||
    `<p class="nobody">Nobody made it to ${esc(state.target.title)}. Wikipedia wins this round.</p>`);
  html($('logs'), list.map((p, i) => `
    <div class="card"><div class="rank">${p.finishedAt ? i + 1 : '–'}</div>${avatar(p)}
      <div class="info"><div>${esc(p.name)}${you(p)} <span class="dim">${p.finishedAt
        ? `${clicks(p.clicks)}, ${fmt(p.finishedAt - state.startedAt)}` : p.gaveUp ? 'gave up' : 'ran out of time'}</span></div>${crumbs(p)}</div></div>`).join(''));
  renderBest(list);
  renderScores($('scores-res'));
  $('rematch').hidden = $('tocamp').hidden = !isHost();
  text($('res-note'), isHost() ? '' : `Waiting for ${nameOf(state.hostId)} to start the next one.`);
}

function renderBest(list) {
  const b = state.best, el = $('best');
  el.hidden = !b || b.failed;
  if (el.hidden) return;
  if (b.searching) return html(el, `<h2>${ic('bolt')} Shortest route</h2><p class="dim">Working it out…</p>`);
  if (b.none) return html(el, `<h2>${ic('bolt')} Shortest route</h2><p>4 clicks or more. These two pages are seriously far apart.</p>`);
  const best = list.find((p) => p.finishedAt);
  const verdict = !best ? 'Nobody got there this time.'
    : best.clicks <= b.clicks ? `${esc(best.name)} matched it. Perfect run!`
    : `${esc(best.name)} took ${best.clicks - b.clicks} extra click${best.clicks - b.clicks === 1 ? '' : 's'}.`;
  html(el, `<h2>${ic('bolt')} Shortest route: ${clicks(b.clicks)}</h2>${crumbs({ path: b.path })}
    <p class="dim">${verdict}${b.exact ? '' : ' (Shortest we found. There may be a 2-click trick nobody spotted.)'}</p>`);
}

function renderOverlay() {
  const o = $('overlay');
  if (state.phase === 'picking') {
    o.hidden = false;
    html(o, `<svg class="logo-tile bob" viewBox="0 0 64 64"><use href="#logo"/></svg><p class="status">Picking two pages…</p>`);
  } else if (state.phase === 'racing' && now() < state.startedAt) {
    o.hidden = false;
    const n = Math.ceil((state.startedAt - now()) / 1000);
    if (o.dataset.n !== String(n) || o.dataset.race !== String(state.raceId)) {
      if (n <= 3) sfx.tick();
      o.dataset.n = n;
      o.dataset.race = state.raceId;
      html(o, `<div class="cards">
          <div class="tk"><small>${ic('flag')} From</small><b>${esc(state.start.title)}</b><em>${esc(state.start.description)}</em></div>
          ${ic('arrow', 'arrow')}
          <div class="tk goal"><small>${ic('pin')} To</small><b>${esc(state.target.title)}</b><em>${esc(state.target.description)}</em></div>
        </div><div class="num">${n}</div>`);
    }
  } else if (!o.hidden) {
    o.hidden = true;
    o.dataset.n = '';
    o._h = null;
  }
}

function render() {
  if (!me) return;
  if (state.phase === 'racing') renderRace();
  else if (state.phase === 'results' || (state.phase === 'picking' && state.start)) renderResults();
  else renderLobby();
  renderOverlay();
}

function sounds(a, b) {
  if (a.players.length < b.players.length) sfx.join();
  else if (a.players.length > b.players.length) sfx.leave();
  if (a.phase !== 'picking' && b.phase === 'picking') sfx.start();
  if (a.phase !== 'results' && b.phase === 'results' && b.players.some((p) => p.finishedAt)) setTimeout(sfx.podium, 600);
  if (a.raceId === b.raceId && b.phase === 'racing') {
    const before = new Map(a.players.map((p) => [p.id, p.clicks]));
    if (b.players.some((p) => p.id !== me.id && p.clicks > (before.get(p.id) ?? p.clicks))) sfx.rival();
    const quit = b.players.find((p) => p.gaveUp && !a.players.find((q) => q.id === p.id)?.gaveUp);
    if (quit) sfx.giveUp();
  }
  if (a.raceId === b.raceId) {
    const was = new Set(a.players.filter((p) => p.finishedAt).map((p) => p.id));
    for (const p of b.players) if (p.finishedAt && !was.has(p.id)) (p.id === me.id ? sfx.win : sfx.ding)();
  }
  const mineNow = b.players.find((p) => p.id === me.id);
  if (a.phase === 'racing' && b.phase === 'results' && mineNow?.role === 'racer' && !mineNow.finishedAt) sfx.lose();
}

// timer + countdown tick
setInterval(() => {
  if (state.phase === 'racing' && goRace !== state.raceId && now() >= state.startedAt) {
    goRace = state.raceId;
    if (now() - state.startedAt < 1500) sfx.go(); // not for late joiners
  }
  if (state.phase === 'racing') {
    const p = mine();
    text($('r-time'), fmt((p?.finishedAt ?? now()) - state.startedAt));
    const left = state.endsAt ? state.endsAt - now() : null;
    $('grace').hidden = left == null;
    if (left == null) delete $('grace').dataset.s;
    if (left != null) {
      const first = ranked().find((r) => r.finishedAt);
      const secs = Math.ceil(Math.max(0, left) / 1000);
      if (secs <= 10 && secs > 0 && $('grace').dataset.s !== String(secs)) { $('grace').dataset.s = secs; sfx.hurry(); }
      html($('grace'), `${ic('timer')}<span>${esc(first?.name ?? 'Someone')} made it! ${Math.ceil(Math.max(0, left) / 1000)}s left.</span>`);
    }
  }
  renderOverlay();
}, 250);

// ---------- buttons ----------
$('terrain').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-d]');
  if (b && isHost()) { sfx.pick(); send({ type: 'difficulty', value: b.dataset.d }); }
});
$('theme-btn').onclick = () => {
  const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  setTheme(t);
  store.set('wr-theme', t);
  sfx.toggle();
};
const soundIcon = () => $('sound-btn').querySelector('use').setAttribute('href', isMuted() ? '#i-mute' : '#i-sound');
soundIcon();
$('sound-btn').onclick = () => { setMuted(!isMuted()); soundIcon(); sfx.toggle(); };
$('sitout').addEventListener('change', () => sfx.toggle());
$('sitout').onchange = (e) => send({ type: 'sitOut', value: e.target.checked });
$('start').onclick = () => send({ type: 'start' });
$('rematch').onclick = () => send({ type: 'start' });
$('tocamp').onclick = () => send({ type: 'lobby' });
// Back: reload the previous page on your trail, then tell the server (costs a click)
$('back').onclick = async () => {
  const trail = mine()?.trail;
  if (!canMove() || !(trail?.length > 1)) return;
  sfx.click();
  const raceId = state.raceId;
  if (await load(trail.at(-2)) && state.raceId === raceId) { sfx.arrive(); send({ type: 'back' }); }
};
// custom route: host's typing syncs to everyone; Wikipedia suggestions via a native datalist
let customTimer, suggestTimer;
for (const id of ['c-start', 'c-target']) {
  $(id).addEventListener('input', (e) => {
    clearTimeout(customTimer);
    customTimer = setTimeout(() => send({ type: 'custom', start: $('c-start').value, target: $('c-target').value }), 250);
    clearTimeout(suggestTimer);
    const q = e.target.value.trim();
    if (q.length < 2) return;
    suggestTimer = setTimeout(async () => {
      try {
        const [, names] = await (await fetch(`/wiki/w/api.php?action=opensearch&format=json&namespace=0&limit=8&search=${encodeURIComponent(q)}`)).json();
        html($('c-list'), names.map((n) => `<option value="${esc(n)}">`).join(''));
      } catch {}
    }, 200);
  });
}
// outside Discord you can pick your own name (saved for next time)
let nameTimer;
$('my-name').addEventListener('input', (e) => {
  clearTimeout(nameTimer);
  const name = e.target.value.trim();
  if (!name) return;
  nameTimer = setTimeout(() => { store.set('wr-name', name); me.name = name; send({ type: 'rename', name }); }, 300);
});
// two-step confirm (window.confirm is blocked inside Discord's iframe)
$('giveup').onclick = () => {
  const b = $('giveup');
  if (b.dataset.armed) return send({ type: 'giveUp' });
  b.dataset.armed = 1;
  sfx.armed();
  b.classList.add('armed');
  text(b.querySelector('span'), 'Sure? Click again');
  setTimeout(() => { delete b.dataset.armed; b.classList.remove('armed'); text(b.querySelector('span'), 'Give up'); }, 3000);
};

// ---------- boot ----------
try {
  me = await identify();
} catch (e) {
  text($('boot-status'), 'Could not sign in with Discord. Close the activity and try again.');
  throw e;
}
bootStep('Joining the lobby', 85);
let booted = false;

function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => send({ type: 'join', ...me });
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.error) toast(msg.error);
    offset = msg.now - Date.now();
    const prev = state;
    state = msg;
    if (booted) sounds(prev, msg);
    if (state.phase === 'racing' && state.raceId !== shownRace) { // a new race: load the start page during the countdown
      shownRace = state.raceId;
      current = null;
      shadow.getElementById('body').innerHTML = '';
      load(state.start.title);
    }
    render();
    if (!booted) { booted = true; bootDone(); }
  };
  ws.onclose = () => { toast('Lost connection, reconnecting…'); setTimeout(connect, 2000); };
}
connect();
