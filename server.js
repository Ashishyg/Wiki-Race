import http from 'node:http';
import express from 'express';
import { WebSocketServer } from 'ws';
import { shortestRoute } from './shortest.js';

const WIKI = 'https://en.wikipedia.org';
// Wikimedia throttles vague user agents; a project link gets more slack
const UA = { 'User-Agent': 'WikiraceDiscordActivity/0.1 (https://github.com/Ashishyg/Wiki-Race)' };
const app = express();
app.use(express.json());

// Discord OAuth code -> access token
app.post('/api/token', async (req, res) => {
  try {
    const r = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: process.env.VITE_DISCORD_CLIENT_ID,
        client_secret: process.env.DISCORD_CLIENT_SECRET,
        grant_type: 'authorization_code',
        code: String(req.body?.code ?? ''),
      }),
    });
    const { access_token } = await r.json();
    res.json({ access_token });
  } catch {
    res.status(502).json({ error: 'token exchange failed' });
  }
});

// Fallbacks for Discord URL mappings. Inside Discord, /wiki, /img, /thumb and /discord-cdn are mapped
// straight to these hosts; if a mapping is missing (or running locally) the request lands here.
const proxy = (origin) => async (req, res) => {
  try {
    const r = await fetch(origin + req.url, { headers: UA });
    res.status(r.status)
      .set('Content-Type', r.headers.get('content-type') || 'application/octet-stream')
      .set('Cache-Control', 'public, max-age=3600')
      .send(Buffer.from(await r.arrayBuffer()));
  } catch {
    res.sendStatus(502);
  }
};
app.use('/wiki', proxy(WIKI));
app.use('/img', proxy('https://upload.wikimedia.org'));
app.use('/thumb', proxy('https://thumb.wikimedia.org'));
app.use('/discord-cdn', proxy('https://cdn.discordapp.com'));

if (process.env.NODE_ENV === 'production') {
  app.use(express.static('dist')); // built by `npm run build`
} else {
  const { createServer: createVite } = await import('vite');
  const vite = await createVite({ server: { middlewareMode: true, hmr: false, allowedHosts: true } });
  app.use(vite.middlewares);
}

// ---------- picking start / target pages ----------

async function wikiJson(url) {
  const r = await fetch(url, { headers: UA });
  if (!r.ok) throw new Error(`Wikipedia ${r.status}`);
  return r.json();
}

// Most-viewed articles of last month = pages everyone has heard of and lots of links point to
const SKIP = /^(Main Page|Special:|Wikipedia:|Portal:|File:|Help:|Template:|Category:|Talk:|User:|Deaths in|List of|\.|-)|porn|sex|xxx|nude|onlyfans|xvideos|xhamster|erotic|hentai/i;
let top = { list: [], at: 0 };
async function topPages() {
  if (top.list.length && Date.now() - top.at < 864e5) return top.list;
  for (const back of [1, 2]) {
    const d = new Date();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() - back);
    const ym = `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    try {
      const data = await wikiJson(`https://wikimedia.org/api/rest_v1/metrics/pageviews/top/en.wikipedia/all-access/${ym}/all-days`);
      const list = data.items[0].articles.map((a) => a.article.replaceAll('_', ' ')).filter((t) => !SKIP.test(t));
      if (list.length > 200) return (top = { list, at: Date.now() }).list;
    } catch (e) {
      console.error('top pages', ym, e.message);
    }
  }
  if (top.list.length) return top.list;
  throw new Error('no top pages');
}

async function randomArticle() {
  for (let i = 0; i < 5; i++) {
    const s = await wikiJson(`${WIKI}/api/rest_v1/page/random/summary`);
    if (s.type === 'standard') return s.title; // skip disambiguation pages
  }
  throw new Error('no random article');
}

const pick = (list, n) => list[Math.floor(Math.random() * Math.min(n, list.length))];
const DIFFICULTY = {
  easy: async () => { const t = await topPages(); return [pick(t, 400), pick(t, 120)]; },
  medium: async () => { const t = await topPages(); return [await randomArticle(), pick(t, 800)]; },
  hard: async () => [await randomArticle(), await randomArticle()],
  custom: null, // host types both pages, see pickRoute
};

const summary = async (title) => {
  const s = await wikiJson(`${WIKI}/api/rest_v1/page/summary/${encodeURIComponent(title.replaceAll(' ', '_'))}`);
  return { title: s.title, description: s.description ?? '', extract: s.extract ?? '' };
};

async function pickRoute(room) {
  if (room.difficulty === 'custom') {
    const { start: a = '', target: b = '' } = room.custom ?? {};
    if (!a.trim() || !b.trim()) throw Object.assign(new Error('custom'), { user: 'Type a start page and a target page first.' });
    const look = (t) => summary(t).catch(() => { throw Object.assign(new Error('custom'), { user: `Couldn't find "${t}" on Wikipedia.` }); });
    const [start, target] = await Promise.all([look(a), look(b)]);
    if (norm(start.title) === norm(target.title)) throw Object.assign(new Error('custom'), { user: 'Start and target are the same page.' });
    return { start, target };
  }
  const difficulty = room.difficulty;
  for (let i = 0; i < 3; i++) {
    const [a, b] = await DIFFICULTY[difficulty]();
    if (norm(a) === norm(b)) continue;
    const [start, target] = await Promise.all([summary(a), summary(b)]);
    if (norm(start.title) !== norm(target.title)) return { start, target };
  }
  throw new Error('could not pick a route');
}

// ---------- rooms: lobby -> picking -> racing -> results ----------
// ponytail: in-memory rooms, lost on restart; fine for one server process

const COUNTDOWN_MS = 4000;
const GRACE_MS = 60000; // after the first explorer arrives, others get this long to finish
const rooms = new Map();
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });
const norm = (t) => String(t).replaceAll('_', ' ').trim().toLowerCase();

function broadcast(room, extra) {
  const msg = JSON.stringify({
    phase: room.phase, hostId: room.hostId, difficulty: room.difficulty, raceId: room.raceId,
    start: room.start, target: room.target, custom: room.custom, startedAt: room.startedAt, endsAt: room.endsAt,
    best: room.phase === 'results' ? room.best : null, // hidden mid-race so nobody can peek
    now: Date.now(), players: [...room.players.values()], ...extra,
    scores: [...room.scores.values()].sort((a, b) => b.wins - a.wins || b.finished - a.finished || a.played - b.played),
  });
  for (const ws of room.sockets.keys()) ws.send(msg);
}

const racers = (room) => [...room.players.values()].filter((p) => p.role === 'racer');

function resetPlayer(p, room) {
  Object.assign(p, {
    role: p.sitOut ? 'spectator' : 'racer',
    page: room.start?.title ?? null, path: room.start ? [room.start.title] : [],
    trail: room.start ? [room.start.title] : [], // pages you can go Back through
    clicks: 0, finishedAt: null, gaveUp: false,
  });
}

async function startRace(room) {
  if (room.phase !== 'lobby' && room.phase !== 'results') return;
  const before = room.phase;
  room.phase = 'picking';
  broadcast(room);
  try {
    Object.assign(room, await pickRoute(room));
  } catch (e) {
    console.error('pick route', e.message);
    room.phase = before;
    return broadcast(room, { error: e.user ?? 'Wikipedia is busy right now, try again in a moment.' });
  }
  room.raceId++;
  findBest(room);
  room.startedAt = Date.now() + COUNTDOWN_MS;
  room.endsAt = null;
  room.players.forEach((p) => resetPlayer(p, room));
  room.phase = racers(room).length ? 'racing' : 'lobby';
  broadcast(room);
}

// search for the shortest route while people race, so it's ready on the results screen
function findBest(room) {
  const raceId = room.raceId;
  room.best = { searching: true };
  shortestRoute(room.start.title, room.target.title)
    .then((r) => r ?? { none: true })
    .catch((e) => { console.error('best route', e.message); return { failed: true }; })
    .then((best) => {
      if (room.raceId !== raceId) return;
      room.best = best;
      broadcast(room);
    });
}

// Tally across rounds, kept per room by player id so leaving and rejoining keeps your score.
// The first one to arrive wins; everyone who raced gets a round played.
function endRace(room) {
  room.phase = 'results';
  const raced = racers(room);
  const winner = raced.filter((p) => p.finishedAt).sort((a, b) => a.finishedAt - b.finishedAt)[0];
  for (const p of raced) {
    const s = room.scores.get(p.id) ?? { id: p.id, name: p.name, avatar: p.avatar, wins: 0, played: 0, finished: 0 };
    Object.assign(s, { name: p.name, avatar: p.avatar });
    s.played++;
    if (p.finishedAt) s.finished++;
    if (p === winner) s.wins++;
    room.scores.set(p.id, s);
  }
}

function maybeFinish(room) {
  if (room.phase === 'racing' && racers(room).every((p) => p.finishedAt || p.gaveUp)) endRace(room);
}

function toLobby(room) {
  room.phase = 'lobby';
  room.start = room.target = room.startedAt = room.endsAt = room.best = null;
  room.players.forEach((p) => resetPlayer(p, room));
}

wss.on('connection', (ws) => {
  let room, me;

  ws.on('message', async (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!room && msg.type !== 'join') return;
    const isHost = me && room.hostId === me.id;
    const now = Date.now();

    switch (msg.type) {
      case 'join': {
        if (room) return;
        const key = String(msg.room ?? 'local');
        room = rooms.get(key) ?? { phase: 'lobby', difficulty: 'easy', raceId: 0, players: new Map(), sockets: new Map(), scores: new Map() };
        rooms.set(key, room);
        const id = String(msg.id ?? '').slice(0, 40) || crypto.randomUUID();
        me = room.players.get(id); // reconnecting keeps your progress
        if (!me) {
          me = { id, name: String(msg.name ?? 'Explorer').slice(0, 32), avatar: msg.avatar ? String(msg.avatar).slice(0, 64) : null, sitOut: false };
          resetPlayer(me, room);
          if (room.phase !== 'lobby') me.role = 'spectator'; // joined mid-race: watch, play next round
          room.players.set(id, me);
        }
        room.discord = !key.startsWith('local');
        room.sockets.set(ws, id);
        room.hostId ??= id;
        break;
      }
      case 'difficulty':
        if (!isHost || !Object.hasOwn(DIFFICULTY, msg.value) || room.phase === 'racing' || room.phase === 'picking') return;
        room.difficulty = msg.value;
        break;
      case 'custom':
        if (!isHost || room.phase === 'racing' || room.phase === 'picking') return;
        room.custom = { start: String(msg.start ?? '').slice(0, 200), target: String(msg.target ?? '').slice(0, 200) };
        break;
      case 'rename': {
        const name = String(msg.name ?? '').trim().slice(0, 32);
        if (!name || room.discord) return; // Discord players keep their Discord name
        me.name = name;
        if (room.scores.has(me.id)) room.scores.get(me.id).name = name;
        break;
      }
      case 'sitOut':
        me.sitOut = !!msg.value;
        if (room.phase === 'lobby' || room.phase === 'results') me.role = me.sitOut ? 'spectator' : 'racer';
        break;
      case 'start':
        if (!isHost) return;
        return startRace(room);
      case 'lobby':
        if (!isHost || room.phase !== 'results') return;
        toLobby(room);
        break;
      case 'back':
      case 'move': {
        if (room.phase !== 'racing' || now < room.startedAt || me.role !== 'racer' || me.finishedAt || me.gaveUp) return;
        if (msg.type === 'move' && typeof msg.page !== 'string') return;
        // ponytail: trusts the client's link; verify via prop=links if cheating matters
        // msg.page is the canonical title after redirects, so "UK" -> "United Kingdom" still counts
        // back = return to the previous page on your trail; still costs a click
        const back = msg.type === 'back';
        if (back && me.trail.length < 2) return;
        if (back) me.trail.pop();
        const page = back ? me.trail.at(-1) : msg.page.slice(0, 300);
        if (!back) me.trail.push(page);
        me.page = page;
        me.clicks++;
        me.path.push(page);
        if (norm(page) === norm(room.target.title)) {
          me.finishedAt = now;
          if (!room.endsAt) {
            room.endsAt = now + GRACE_MS;
            const raceId = room.raceId;
            setTimeout(() => {
              if (room.raceId !== raceId || room.phase !== 'racing') return;
              endRace(room);
              broadcast(room);
            }, GRACE_MS);
          }
        }
        maybeFinish(room);
        break;
      }
      case 'giveUp':
        if (room.phase !== 'racing' || me.role !== 'racer' || me.finishedAt) return;
        me.gaveUp = true;
        maybeFinish(room);
        break;
      default:
        return;
    }
    broadcast(room);
  });

  ws.on('close', () => {
    if (!room) return;
    room.sockets.delete(ws);
    const stillHere = [...room.sockets.values()].includes(me.id);
    if (!stillHere) room.players.delete(me.id);
    if (!room.sockets.size) {
      rooms.forEach((r, k) => r === room && rooms.delete(k));
      return;
    }
    if (room.hostId === me.id && !stillHere) room.hostId = room.players.keys().next().value;
    maybeFinish(room);
    broadcast(room);
  });
});

const port = process.env.PORT || 3000;
server.listen(port, () => console.log('listening on ' + port));
