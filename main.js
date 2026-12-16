import { DiscordSDK } from '@discord/embedded-app-sdk';

const $ = (id) => document.getElementById(id);
let ws, state = {}, myPage = null;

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

async function load(title) {
  myPage = title;
  const html = await (await fetch('/wiki/api/rest_v1/page/html/' + encodeURIComponent(title))).text();
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('img, style, link, script').forEach((e) => e.remove());
  for (const a of doc.querySelectorAll('a')) {
    const t = a.getAttribute('rel') === 'mw:WikiLink' && linkTitle(a);
    if (t && !t.includes(':')) a.dataset.title = t; // skip File:, Category:, etc.
    else a.className = 'dead';
  }
  $('page').innerHTML = `<h1>${title.replaceAll('_', ' ')}</h1>` + doc.body.innerHTML;
  $('page').scrollTop = 0;
}

const linkTitle = (a) => decodeURIComponent(a.getAttribute('href').replace(/^\.\//, '').split('#')[0]);

$('page').addEventListener('click', (e) => {
  const a = e.target.closest('a');
  if (!a) return;
  e.preventDefault();
  if (!a.dataset.title || state.winner) return;
  ws.send(JSON.stringify({ type: 'move', page: a.dataset.title }));
  load(a.dataset.title);
});

$('go').onclick = () => ws.send(JSON.stringify({ type: 'start' }));

function render() {
  $('info').innerHTML = state.start
    ? `<b>${state.start}</b> → <b>${state.target}</b>` +
      (state.winner ? `<p class="win">🏆 ${state.winner} wins!</p>` : '')
    : 'Press New race';
  $('players').innerHTML = (state.players ?? [])
    .map((p) => `<li>${p.name}: ${p.clicks} clicks<br><small>${p.page ?? ''}</small></li>`).join('');
}

const me = await identify();
ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
ws.onopen = () => ws.send(JSON.stringify({ type: 'join', ...me }));
ws.onmessage = (e) => {
  const prevStart = state.start;
  state = JSON.parse(e.data);
  if (state.start && state.start !== prevStart) load(state.start); // new race
  render();
};
