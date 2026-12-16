import { DiscordSDK } from '@discord/embedded-app-sdk';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const pretty = (t) => String(t ?? '').replaceAll('_', ' ');
const COLORS = ['#5865f2', '#23a55a', '#f0b232', '#eb459e', '#ed4245', '#3ba5d6', '#9b59b6'];
const color = (id) => COLORS[[...String(id)].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];

let ws, me, state = {}, race = null, loading = false;

// Inside Discord the URL has frame_id; in a plain browser we run with a fake user for testing
async function identify() {
  if (!new URLSearchParams(location.search).has('frame_id')) {
    const id = crypto.randomUUID();
    return { room: 'local', id, name: 'player-' + id.slice(0, 4) };
  }
  const sdk = new DiscordSDK(import.meta.env.VITE_DISCORD_CLIENT_ID);
  await sdk.ready();
  const { code } = await sdk.commands.authorize({
    client_id: import.meta.env.VITE_DISCORD_CLIENT_ID,
    response_type: 'code', state: '', prompt: 'none', scope: ['identify'],
  });
  const { access_token } = await (await fetch('/api/token', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
  })).json();
  const { user } = await sdk.commands.authenticate({ access_token });
  return { room: sdk.instanceId, id: user.id, name: user.global_name ?? user.username };
}

// Loads an article and returns its canonical title (after redirects), or null on failure
async function load(title) {
  loading = true;
  $('page').classList.add('loading');
  try {
    const r = await fetch('/wiki/api/rest_v1/page/html/' + encodeURIComponent(title.replaceAll(' ', '_')));
    if (!r.ok) throw new Error(r.status);
    const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
    const canon = doc.querySelector('link[rel="dc:isVersionOf"]')?.getAttribute('href')?.split('/wiki/')[1];
    const real = canon ? pretty(decodeURIComponent(canon)) : pretty(title);
    doc.querySelectorAll('img, style, link, script, meta').forEach((e) => e.remove());
    for (const a of doc.querySelectorAll('a')) {
      const t = (a.getAttribute('rel') || '').split(' ').includes('mw:WikiLink') && linkTitle(a);
      if (t && !t.includes(':')) a.dataset.title = t; // skip File:, Category:, etc.
      else a.className = 'dead';
    }
    $('page').innerHTML = `<h1>${esc(real)}</h1>` + doc.body.innerHTML;
    $('page').scrollTop = 0;
    $('error').textContent = '';
    return real;
  } catch {
    $('error').textContent = "Couldn't load that page, try another link.";
    return null;
  } finally {
    loading = false;
    $('page').classList.remove('loading');
  }
}

const linkTitle = (a) => {
  try { return pretty(decodeURIComponent((a.getAttribute('href') || '').replace(/^\.\//, '').split('#')[0])); }
  catch { return null; }
};

$('page').addEventListener('click', async (e) => {
  const a = e.target.closest('a');
  if (!a) return;
  e.preventDefault();
  // ignore clicks with no race, after a win, mid-load (double clicks), or on the page we're on
  if (!a.dataset.title || !state.start || state.winner || loading) return;
  const real = await load(a.dataset.title);
  if (real) ws.send(JSON.stringify({ type: 'move', page: real }));
});

$('overlay').addEventListener('click', (e) => e.target.id === 'again' && $('go').click());
$('go').onclick = () => {
  $('go').disabled = true;
  $('error').textContent = '';
  ws.send(JSON.stringify({ type: 'start' }));
};

function render() {
  const mine = state.players?.find((p) => p.id === me.id);
  $('route').innerHTML = state.start
    ? `<div class="label">Route</div><b>${esc(pretty(state.start))}</b><div class="arrow">↓</div><b class="target">🎯 ${esc(pretty(state.target))}</b>`
    : `<div class="label">Route</div>Press <b style="display:inline">Start race</b> to get a start and target page.`;
  $('clicks').textContent = mine?.clicks ?? 0;
  $('go').textContent = state.start ? 'New race' : 'Start race';

  const players = [...(state.players ?? [])].sort((a, b) => a.clicks - b.clicks);
  $('players').innerHTML = players.map((p) => `
    <li>
      <div class="avatar" style="background:${color(p.id)}">${esc(p.name[0]?.toUpperCase())}</div>
      <div class="who">${esc(p.name)} ${p.id === me.id ? '<span class="you">(you)</span>' : ''}
        <small>${p.clicks} clicks · ${esc(pretty(p.page ?? 'waiting'))}</small></div>
    </li>`).join('');

  $('path').innerHTML = (mine?.path ?? []).map((t) => `<span>${esc(pretty(t))}</span>`).join('');

  const w = state.winner;
  $('overlay').hidden = !w;
  if (w) $('overlay').innerHTML = `<div>
    <div class="big">🏆</div><h2>${esc(w.name)} wins!</h2>
    <p>Reached <b>${esc(pretty(state.target))}</b> in ${w.clicks} click${w.clicks === 1 ? "" : "s"} and ${fmt(w.ms)}.</p>
    <button id="again">Play again</button></div>`;
}

const fmt = (ms) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
setInterval(() => {
  const end = state.winner ? state.startedAt + state.winner.ms : Date.now();
  $('timer').textContent = state.startedAt ? fmt(end - state.startedAt) : '0:00';
}, 500);

me = await identify();
ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
ws.onopen = () => ws.send(JSON.stringify({ type: 'join', ...me }));
ws.onmessage = (e) => {
  const msg = JSON.parse(e.data);
  if (msg.error) { $('error').textContent = msg.error; $('go').disabled = false; return; }
  state = msg;
  $('go').disabled = false;
  if (state.startedAt && state.startedAt !== race) { race = state.startedAt; load(state.start); } // new race
  render();
};
$('page').innerHTML = '<p class="empty">Get from the start page to the 🎯 target using only links.<br>Fewest clicks wins.</p>';
ws.onclose = () => { $('error').textContent = 'Disconnected, reopen the activity.'; };
render();
