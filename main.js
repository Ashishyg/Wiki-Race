import { DiscordSDK } from '@discord/embedded-app-sdk';

// ---------- helpers ----------
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const pretty = (t) => String(t ?? '').replaceAll('_', ' ');
const norm = (t) => pretty(t).trim().toLowerCase();
const clicks = (n) => `${n} click${n === 1 ? '' : 's'}`;
const fmt = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const COLORS = ['#b0623f', '#3f7f8a', '#8a6a2f', '#6d5a99', '#4f7d4a', '#9a4f6b', '#456b9c'];
const color = (id) => COLORS[[...String(id)].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
const avatar = (p, size = '') => `<div class="av ${size}" style="background:${color(p.id)}">${esc(p.name?.[0]?.toUpperCase())}${
  p.avatar ? `<img class="av-img" alt="" src="/discord-cdn/avatars/${esc(p.id)}/${esc(p.avatar)}.png?size=128">` : ''}</div>`;
// broken avatar images (e.g. no mapping) fall back to the initial underneath
document.addEventListener('error', (e) => e.target.classList?.contains('av-img') && e.target.remove(), true);

let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').hidden = true), 4000);
}

const TERRAIN = {
  easy: { ico: '🧭', name: 'Well-trodden trails', desc: 'Famous start, famous destination.' },
  medium: { ico: '🌲', name: 'Uncharted wilds', desc: 'Random start, famous destination.' },
  hard: { ico: '🌋', name: 'Lost worlds', desc: 'Random start, random destination. Good luck.' },
};

// ---------- Discord sign-in ----------
// Inside Discord the URL has frame_id; in a plain browser we run with a fake user for testing
async function identify() {
  if (!new URLSearchParams(location.search).has('frame_id')) {
    const id = crypto.randomUUID();
    return { room: 'local', id, name: 'Explorer ' + id.slice(0, 4), avatar: null };
  }
  const sdk = new DiscordSDK(import.meta.env.VITE_DISCORD_CLIENT_ID);
  $('boot-status').textContent = 'Contacting Discord…';
  await sdk.ready();
  $('boot-status').textContent = 'Checking your papers…';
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
  :host { display: block; }
  #body { max-width: 980px; margin: 0 auto; padding: 22px 36px 80px; font: 16px/1.65 var(--serif); color: var(--paper-ink); }
  #body h1 { font: 600 34px/1.2 var(--serif); margin: 0 0 4px; border-bottom: 2px solid #c9b78f; padding-bottom: 6px; }
  #body h2, #body h3 { font-family: var(--serif); color: #3a2c1c; border-color: #c9b78f; }
  a { color: #7a7060; text-decoration: none; cursor: default; }
  a[data-title] { color: #1d4f73; cursor: pointer; border-bottom: 1px solid rgba(29,79,115,.25); }
  a[data-title]:hover { color: #b0472e; border-bottom-color: currentColor; background: rgba(201,87,60,.08); }
  img { max-width: 100%; height: auto; }
  .infobox, .sidebar, .navbox, .wikitable, table { background-color: rgba(255,255,255,.35) !important; color: inherit; }
  .navbox-title, .navbox-group, .navbox th, .infobox th, .wikitable th { background-color: rgba(201,183,143,.35) !important; }
  .mw-editsection, .mw-empty-elt { display: none !important; }
  figure, .thumbinner, .infobox { border-color: #c9b78f !important; }
  @media (max-width: 760px) { #body { padding: 14px 14px 60px; } .infobox { float: none !important; margin: 0 auto 12px !important; width: 100% !important; } }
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
  const raceId = state.raceId;
  const real = await load(a.dataset.title);
  if (real && state.raceId === raceId) send({ type: 'move', page: real });
});

// ---------- state ----------
let ws, me, state = { players: [] }, offset = 0, shownRace = null;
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
  `<span class="${norm(t) === norm(state.target?.title) ? 'goal' : ''}">${esc(t)}</span>`).join('<i>›</i>')}</div>`;

// ---------- rendering ----------
function show(id) {
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id;
}

function renderLobby() {
  show('lobby');
  $('party-count').textContent = `· ${state.players.length}`;
  $('party').innerHTML = state.players.map((p) => `
    <li>${avatar(p)}<div>${esc(p.name)} ${p.id === me.id ? '<span class="you">(you)</span>' : ''}</div>
      ${p.id === state.hostId ? '<span class="tag host">👑 Leader</span>' : ''}
      ${p.sitOut ? '<span class="tag">👁 Watching</span>' : ''}</li>`).join('');
  $('sitout').checked = !!mine()?.sitOut;
  $('terrain').innerHTML = Object.entries(TERRAIN).map(([k, t]) => `
    <button data-d="${k}" class="${state.difficulty === k ? 'on' : ''}" ${isHost() ? '' : 'disabled'}>
      <span class="ico">${t.ico}</span><b>${t.name}</b><span>${t.desc}</span></button>`).join('');
  const anyRacer = state.players.some((p) => !p.sitOut);
  $('start').hidden = !isHost();
  $('start').disabled = !anyRacer;
  const host = state.players.find((p) => p.id === state.hostId);
  $('host-note').textContent = isHost()
    ? (anyRacer ? 'You lead this expedition. Start whenever the party is ready.' : 'At least one explorer must take part.')
    : `Waiting for ${host?.name ?? 'the leader'} to start the expedition…`;
}

function renderRace() {
  show('race');
  const p = mine();
  const watching = p?.role !== 'racer' || p.finishedAt || p.gaveUp;
  $('r-start').textContent = state.start.title;
  $('r-target').textContent = state.target.title;
  $('r-clicks').textContent = p?.role === 'racer' ? p.clicks : '–';
  $('r-trail').textContent = p?.role === 'racer' && current && norm(current) !== norm(state.start.title) ? `you are at: ${current}` : '';
  $('d-title').textContent = state.target.title;
  $('d-desc').textContent = state.target.description;
  $('d-extract').textContent = state.target.extract;

  $('board').innerHTML = ranked().map((r) => `
    <li class="${r.finishedAt ? 'done' : ''} ${r.gaveUp ? 'out' : ''}">${avatar(r, 'sm')}
      <div class="who">${esc(r.name)} ${r.id === me.id ? '<span class="you">(you)</span>' : ''}
        <small>${r.finishedAt ? `📍 arrived in ${fmt(r.finishedAt - state.startedAt)}` : r.gaveUp ? 'abandoned' : 'at ' + esc(r.page)}</small></div>
      <span class="score">${r.clicks}</span></li>`).join('');

  $('giveup').hidden = watching;
  // finished / gave up / spectating -> watch the others
  $('article').hidden = !!watching;
  $('watch').hidden = !watching;
  $('banner').hidden = !(p?.role === 'racer' && watching);
  if (p?.finishedAt) {
    const place = ranked().filter((r) => r.finishedAt).findIndex((r) => r.id === me.id) + 1;
    $('banner').textContent = `📍 You reached ${state.target.title} in ${clicks(p.clicks)}, place #${place}! Watching the others…`;
  } else if (p?.gaveUp) $('banner').textContent = 'You abandoned this expedition. Watching the others…';
  if (watching) {
    $('watch').innerHTML = (p?.role !== 'racer' ? `<p class="watch-note dim">You're watching this round. You'll join the next expedition.</p>` : '') +
      ranked().map((r) => `
        <div class="panel"><div class="head">${avatar(r)}<div><b>${esc(r.name)}</b><br>
          <span class="dim small">${clicks(r.clicks)}${r.finishedAt ? ' · arrived' : r.gaveUp ? ' · abandoned' : ''}</span></div></div>
          <div class="now">${esc(r.page)}</div>${crumbs(r)}</div>`).join('');
  }
}

function renderResults() {
  show('results');
  const list = ranked();
  $('res-route').textContent = `${state.start.title} → ${state.target.title}`;
  const order = [list[1], list[0], list[2]]; // podium: 2nd, 1st, 3rd
  $('podium').innerHTML = order.map((p, i) => p && p.finishedAt ? `
    <div class="step p${[2, 1, 3][i]}">${avatar(p, 'lg')}<div class="nm">${esc(p.name)}</div>
      <small>${clicks(p.clicks)} · ${fmt(p.finishedAt - state.startedAt)}</small>
      <div class="block">${[2, 1, 3][i]}</div></div>` : '').join('') ||
    `<p class="dim">Nobody reached ${esc(state.target.title)} this time. The wilderness wins.</p>`;
  $('logs').innerHTML = list.map((p, i) => `
    <div class="panel"><div class="rank">${p.finishedAt ? i + 1 : '–'}</div>${avatar(p)}
      <div class="info"><div><b>${esc(p.name)}</b> <span class="dim small">${p.finishedAt
        ? `${clicks(p.clicks)} · ${fmt(p.finishedAt - state.startedAt)}` : p.gaveUp ? 'abandoned' : 'ran out of time'}</span></div>${crumbs(p)}</div></div>`).join('');
  $('rematch').hidden = $('tocamp').hidden = !isHost();
  const host = state.players.find((p) => p.id === state.hostId);
  $('res-note').textContent = isHost() ? '' : `Waiting for ${host?.name ?? 'the leader'} to pick the next expedition…`;
}

function renderOverlay() {
  const o = $('overlay');
  if (state.phase === 'picking') {
    o.hidden = false;
    o.innerHTML = `<div class="compass"><div class="needle"></div></div><h1 class="logo small">Charting the route…</h1><p class="dim">${TERRAIN[state.difficulty].name}</p>`;
  } else if (state.phase === 'racing' && now() < state.startedAt) {
    o.hidden = false;
    const n = Math.ceil((state.startedAt - now()) / 1000);
    if (o.dataset.n !== String(n) || o.dataset.race !== String(state.raceId)) {
      o.dataset.n = n;
      o.dataset.race = state.raceId;
      o.innerHTML = `<div class="cards">
          <div class="card"><small>Start</small><b>${esc(state.start.title)}</b><em>${esc(state.start.description)}</em></div>
          <div class="arrow">➜</div>
          <div class="card goal"><small>📍 Destination</small><b>${esc(state.target.title)}</b><em>${esc(state.target.description)}</em></div>
        </div><div class="num">${n}</div>`;
    }
  } else {
    o.hidden = true;
    o.dataset.n = '';
  }
}

function render() {
  if (!me) return;
  if (state.phase === 'racing') renderRace();
  else if (state.phase === 'results' || (state.phase === 'picking' && state.start)) renderResults();
  else renderLobby();
  renderOverlay();
}

// timer + countdown tick
setInterval(() => {
  if (state.phase === 'racing') {
    const p = mine();
    const end = p?.finishedAt ?? now();
    $('r-time').textContent = fmt(end - state.startedAt);
    const left = state.endsAt ? state.endsAt - now() : null;
    $('grace').hidden = left == null;
    if (left != null) $('grace').textContent = `⏳ Someone has arrived! The expedition ends in ${Math.ceil(Math.max(0, left) / 1000)}s.`;
  }
  renderOverlay();
}, 250);

// ---------- buttons ----------
$('terrain').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-d]');
  if (b && isHost()) send({ type: 'difficulty', value: b.dataset.d });
});
$('sitout').onchange = (e) => send({ type: 'sitOut', value: e.target.checked });
$('start').onclick = () => send({ type: 'start' });
$('rematch').onclick = () => send({ type: 'start' });
$('tocamp').onclick = () => send({ type: 'lobby' });
// two-step confirm (window.confirm is blocked inside Discord's iframe)
$('giveup').onclick = () => {
  const b = $('giveup');
  if (b.dataset.armed) return send({ type: 'giveUp' });
  b.dataset.armed = 1;
  b.textContent = 'Click again to abandon';
  setTimeout(() => { delete b.dataset.armed; b.textContent = 'Abandon expedition'; }, 3000);
};

// ---------- boot ----------
try {
  me = await identify();
} catch (e) {
  $('boot-status').textContent = 'Could not sign in with Discord. Close the activity and try again.';
  throw e;
}
$('boot-status').textContent = 'Joining base camp…';

function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => send({ type: 'join', ...me });
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.error) toast(msg.error);
    offset = msg.now - Date.now();
    state = msg;
    if (state.phase === 'racing' && state.raceId !== shownRace) { // a new race: load the start page during the countdown
      shownRace = state.raceId;
      current = null;
      shadow.getElementById('body').innerHTML = '';
      load(state.start.title);
    }
    render();
  };
  ws.onclose = () => { toast('Lost connection, reconnecting…'); setTimeout(connect, 2000); };
}
connect();
