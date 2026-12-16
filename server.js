import http from 'node:http';
import express from 'express';
import { WebSocketServer } from 'ws';

const WIKI = 'https://en.wikipedia.org';
// Wikimedia throttles vague user agents; a project link gets more slack
const UA = { 'User-Agent': 'WikiraceDiscordActivity/0.1 (https://github.com/Ashishyg/Wiki-Race)' };
const app = express();
app.use(express.json());

// Discord OAuth code -> access token
app.post('/api/token', async (req, res) => {
  const r = await fetch('https://discord.com/api/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: process.env.VITE_DISCORD_CLIENT_ID,
      client_secret: process.env.DISCORD_CLIENT_SECRET,
      grant_type: 'authorization_code',
      code: req.body.code,
    }),
  });
  const { access_token } = await r.json();
  res.json({ access_token });
});

// Local stand-in for Discord's /wiki -> en.wikipedia.org URL mapping
app.use('/wiki', async (req, res) => {
  const r = await fetch(WIKI + req.url, { headers: UA });
  res.status(r.status).type(r.headers.get('content-type') || 'text/html').send(await r.text());
});

if (process.env.NODE_ENV === 'production') {
  app.use(express.static('dist')); // built by `npm run build`
} else {
  const { createServer: createVite } = await import('vite');
  const vite = await createVite({ server: { middlewareMode: true, hmr: false, allowedHosts: true } });
  app.use(vite.middlewares);
}

// --- game rooms, one per Discord activity instance ---
// ponytail: in-memory rooms, lost on restart; fine for one server process
const rooms = new Map();
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

async function randomTitle() {
  const r = await fetch(`${WIKI}/api/rest_v1/page/random/summary`, { headers: UA });
  if (!r.ok) throw new Error(`Wikipedia ${r.status}`);
  return (await r.json()).title;
}

function broadcast(room) {
  const state = JSON.stringify({
    start: room.start, target: room.target, winner: room.winner, startedAt: room.startedAt,
    players: [...room.players.values()],
  });
  for (const ws of room.sockets) ws.send(state);
}

wss.on('connection', (ws) => {
  let room, me;
  ws.on('message', async (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!room && msg.type !== 'join') return;
    if (msg.type === 'join') {
      room = rooms.get(msg.room) ?? { players: new Map(), sockets: new Set() };
      rooms.set(msg.room, room);
      me = { id: msg.id, name: msg.name, page: room.start ?? null, clicks: 0, path: room.start ? [room.start] : [] };
      room.players.set(me.id, me);
      room.sockets.add(ws);
    } else if (msg.type === 'start') {
      try {
        [room.start, room.target] = await Promise.all([randomTitle(), randomTitle()]);
      } catch (e) {
        console.error(e.message); // rate-limited etc. — keep the room alive, player can retry
        ws.send(JSON.stringify({ error: 'Wikipedia is busy, try again in a moment.' }));
        return;
      }
      room.winner = null;
      room.startedAt = Date.now();
      for (const p of room.players.values()) Object.assign(p, { page: room.start, clicks: 0, path: [room.start] });
    } else if (msg.type === 'move' && room.start && !room.winner && typeof msg.page === 'string') {
      // ponytail: trusts the client's link; verify via prop=links if cheating matters
      // msg.page is the canonical title after redirects, so "Wamsutter" -> "Wamsutter, Wyoming" still wins
      me.page = msg.page;
      me.clicks++;
      me.path.push(msg.page);
      if (norm(msg.page) === norm(room.target)) room.winner = { name: me.name, clicks: me.clicks, ms: Date.now() - room.startedAt };
    } else return;
    broadcast(room);
  });
  ws.on('close', () => {
    if (!room) return;
    room.sockets.delete(ws);
    room.players.delete(me.id);
    if (!room.sockets.size) rooms.forEach((r, k) => r === room && rooms.delete(k));
    else broadcast(room);
  });
});

const norm = (t) => t.replaceAll('_', ' ').toLowerCase();

const port = process.env.PORT || 3000;
server.listen(port, () => console.log('listening on ' + port));
