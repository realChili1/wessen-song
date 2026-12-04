// Wessen Song? – Ratespiel mit gelikten Spotify-Songs
// Läuft mit reinem Node.js (ab Version 18), ohne zusätzliche Pakete.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const BASE_URL = (process.env.BASE_URL || process.env.RENDER_EXTERNAL_URL || `http://127.0.0.1:${PORT}`).replace(/\/$/, '');
const CLIENT_ID = process.env.SPOTIFY_CLIENT_ID || '';
const CLIENT_SECRET = process.env.SPOTIFY_CLIENT_SECRET || '';
const SPOTIFY_ENABLED = Boolean(CLIENT_ID && CLIENT_SECRET);
const REDIRECT_URI = `${BASE_URL}/callback`;
const MAX_LIKED = 300;          // so viele gelikte Songs werden pro Spieler geladen
const MAX_PLAYERS = 12;
const PUBLIC_DIR = path.join(__dirname, 'public');

// ---------------------------------------------------------------------------
// Hilfsfunktionen
// ---------------------------------------------------------------------------
const rand = (n) => crypto.randomInt(n);
const shuffle = (arr) => { for (let i = arr.length - 1; i > 0; i--) { const j = rand(i + 1); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; };
const newId = () => crypto.randomBytes(8).toString('hex');

function roomCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let code;
  do { code = Array.from({ length: 4 }, () => letters[rand(letters.length)]).join(''); } while (rooms.has(code));
  return code;
}

function cleanName(name) {
  return String(name || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 20);
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 100_000) { reject(new Error('zu groß')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new Error('ungültiges JSON')); } });
    req.on('error', reject);
  });
}

// ---------------------------------------------------------------------------
// Räume
// ---------------------------------------------------------------------------
/** @type {Map<string, any>} */
const rooms = new Map();
/** token -> { code, pid } */
const tokens = new Map();
/** OAuth state -> { code, token, created } */
const oauthStates = new Map();

function createRoom() {
  const room = {
    code: roomCode(),
    hostPid: null,
    players: new Map(), // pid -> player
    phase: 'lobby',     // lobby | guess | reveal | end
    settings: { rounds: 10, time: 30, musicOnlyHost: false },
    plan: [],
    roundIndex: -1,
    round: null,
    timer: null,
    lastActivity: Date.now(),
  };
  rooms.set(room.code, room);
  return room;
}

function addPlayer(room, token, name) {
  const pid = newId();
  const player = { pid, token, name, score: 0, tracks: [], source: null, loading: false, streams: new Set(), lastSeen: Date.now(), joinedAt: Date.now() };
  room.players.set(pid, player);
  tokens.set(token, { code: room.code, pid });
  if (!room.hostPid) room.hostPid = pid;
  return player;
}

function getPlayer(code, token) {
  const room = rooms.get(String(code || '').toUpperCase());
  if (!room) return {};
  const t = tokens.get(token);
  if (!t || t.code !== room.code) return { room };
  return { room, player: room.players.get(t.pid) };
}

function isConnected(p) { return p.streams.size > 0; }

// ---------------------------------------------------------------------------
// Zustand an die Handys schicken (jeder bekommt seine eigene Sicht)
// ---------------------------------------------------------------------------
function viewFor(room, me) {
  const r = room.round;
  const reveal = room.phase === 'reveal' || room.phase === 'end';
  const players = [...room.players.values()]
    .sort((a, b) => a.joinedAt - b.joinedAt)
    .map((p) => ({
      pid: p.pid,
      name: p.name,
      score: p.score,
      songs: p.tracks.length,
      source: p.source,
      loading: p.loading,
      connected: isConnected(p),
      isHost: p.pid === room.hostPid,
      guessed: r ? Boolean(r.guesses[p.pid]) : false,
    }));

  let round = null;
  if (r) {
    round = {
      number: room.roundIndex + 1,
      total: room.plan.length,
      track: r.track,
      endsAt: r.endsAt,
      youAreOwner: r.owners.includes(me.pid),
      yourGuess: r.guesses[me.pid]?.target || null,
      guessedCount: Object.keys(r.guesses).length,
    };
    if (reveal) {
      round.owners = r.owners;
      round.guesses = Object.fromEntries(Object.entries(r.guesses).map(([pid, g]) => [pid, g.target]));
      round.gains = r.gains || {};
    }
  }

  return {
    code: room.code,
    phase: room.phase,
    settings: room.settings,
    spotifyEnabled: SPOTIFY_ENABLED,
    you: { pid: me.pid, name: me.name, isHost: me.pid === room.hostPid, songs: me.tracks.length, source: me.source, loading: me.loading },
    players,
    round,
    serverNow: Date.now(),
  };
}

function broadcast(room) {
  room.lastActivity = Date.now();
  for (const p of room.players.values()) {
    if (!p.streams.size) continue;
    const data = `data: ${JSON.stringify(viewFor(room, p))}\n\n`;
    for (const res of p.streams) res.write(data);
  }
}

// ---------------------------------------------------------------------------
// Spiellogik
// ---------------------------------------------------------------------------
function readyPlayers(room) { return [...room.players.values()].filter((p) => p.tracks.length > 0); }

function buildPlan(room) {
  const used = new Set();
  const pools = new Map(readyPlayers(room).map((p) => [p.pid, shuffle([...p.tracks])]));
  const plan = [];
  let order = shuffle([...pools.keys()]);
  let guard = 0;
  while (plan.length < room.settings.rounds && guard++ < 10_000) {
    if (!order.length) break;
    const pid = order.shift();
    const pool = pools.get(pid);
    while (pool.length && used.has(pool[0].id)) pool.shift();
    if (!pool.length) { pools.delete(pid); if (!order.length) order = shuffle([...pools.keys()]); continue; }
    const track = pool.shift();
    used.add(track.id);
    plan.push(track);
    if (!order.length) order = shuffle([...pools.keys()]);
  }
  return plan;
}

function ownersOf(room, trackId) {
  return [...room.players.values()].filter((p) => p.tracks.some((t) => t.id === trackId)).map((p) => p.pid);
}

function startRound(room) {
  clearTimeout(room.timer);
  room.roundIndex += 1;
  const track = room.plan[room.roundIndex];
  const endsAt = Date.now() + room.settings.time * 1000;
  room.round = { track, owners: ownersOf(room, track.id), guesses: {}, startedAt: Date.now(), endsAt, gains: null };
  room.phase = 'guess';
  room.timer = setTimeout(() => revealRound(room), room.settings.time * 1000 + 300);
  broadcast(room);
}

function revealRound(room) {
  if (room.phase !== 'guess') return;
  clearTimeout(room.timer);
  const r = room.round;
  const gains = {};
  const total = room.settings.time * 1000;
  let fooled = 0;
  for (const [pid, g] of Object.entries(r.guesses)) {
    if (r.owners.includes(pid)) continue; // Besitzer tippen nur zur Tarnung
    if (r.owners.includes(g.target)) {
      const left = Math.max(0, r.endsAt - g.at);
      gains[pid] = 100 + Math.round(50 * (left / total));
    } else {
      fooled += 1;
    }
  }
  // Besitzer bekommen Punkte für jeden, der falsch lag
  for (const pid of r.owners) gains[pid] = (gains[pid] || 0) + fooled * 25;
  for (const [pid, pts] of Object.entries(gains)) {
    const p = room.players.get(pid);
    if (p) p.score += pts;
  }
  r.gains = gains;
  room.phase = room.roundIndex + 1 >= room.plan.length ? 'end' : 'reveal';
  broadcast(room);
}

function everyoneGuessed(room) {
  const active = [...room.players.values()].filter(isConnected);
  return active.length > 0 && active.every((p) => room.round.guesses[p.pid]);
}

function handleAction(room, player, body) {
  const isHost = player.pid === room.hostPid;
  switch (body.type) {
    case 'settings': {
      if (!isHost || room.phase !== 'lobby') return 'Nur der Host kann das ändern.';
      const s = body.settings || {};
      if ([5, 10, 15, 20, 30].includes(s.rounds)) room.settings.rounds = s.rounds;
      if ([15, 20, 30, 45, 60].includes(s.time)) room.settings.time = s.time;
      if (typeof s.musicOnlyHost === 'boolean') room.settings.musicOnlyHost = s.musicOnlyHost;
      break;
    }
    case 'start': {
      if (!isHost) return 'Nur der Host kann starten.';
      if (room.phase !== 'lobby') return 'Das Spiel läuft schon.';
      if (readyPlayers(room).length < 2) return 'Mindestens 2 Spieler brauchen Songs.';
      for (const p of room.players.values()) p.score = 0;
      room.plan = buildPlan(room);
      if (!room.plan.length) return 'Keine Songs gefunden.';
      room.roundIndex = -1;
      startRound(room);
      return null;
    }
    case 'guess': {
      if (room.phase !== 'guess') return 'Gerade wird nicht geraten.';
      if (room.round.guesses[player.pid]) return 'Du hast schon getippt.';
      const target = room.players.get(body.target);
      if (!target || target.pid === player.pid) return 'Ungültiger Tipp.';
      room.round.guesses[player.pid] = { target: target.pid, at: Date.now() };
      if (everyoneGuessed(room)) revealRound(room); else broadcast(room);
      return null;
    }
    case 'skip': {
      if (!isHost) return 'Nur der Host kann Songs überspringen.';
      if (room.phase !== 'guess') return 'Gerade nicht möglich.';
      if (room.roundIndex + 1 >= room.plan.length) return 'Das ist der letzte Song – nutze „Jetzt auflösen“.';
      room.plan.splice(room.roundIndex, 1);
      room.roundIndex -= 1;
      startRound(room);
      return null;
    }
    case 'next': {
      if (!isHost) return 'Nur der Host kann weiter.';
      if (room.phase === 'reveal') { startRound(room); return null; }
      if (room.phase === 'guess') { revealRound(room); return null; }
      return 'Gerade nicht möglich.';
    }
    case 'lobby': {
      if (!isHost) return 'Nur der Host kann das.';
      clearTimeout(room.timer);
      room.phase = 'lobby'; room.round = null; room.plan = []; room.roundIndex = -1;
      for (const p of room.players.values()) p.score = 0;
      break;
    }
    case 'kick': {
      if (!isHost) return 'Nur der Host kann Spieler entfernen.';
      const p = room.players.get(body.pid);
      if (!p || p.pid === player.pid) return 'Geht nicht.';
      removePlayer(room, p);
      break;
    }
    case 'leave': {
      removePlayer(room, player);
      return null;
    }
    case 'clearSongs': {
      if (room.phase !== 'lobby') return 'Nur in der Lobby möglich.';
      player.tracks = []; player.source = null;
      break;
    }
    default:
      return 'Unbekannte Aktion.';
  }
  broadcast(room);
  return null;
}

function removePlayer(room, p) {
  for (const res of p.streams) { res.write(`event: kicked\ndata: {}\n\n`); res.end(); }
  room.players.delete(p.pid);
  tokens.delete(p.token);
  if (room.hostPid === p.pid) {
    const next = [...room.players.values()].sort((a, b) => Number(isConnected(b)) - Number(isConnected(a)) || a.joinedAt - b.joinedAt)[0];
    room.hostPid = next ? next.pid : null;
  }
  if (!room.players.size) { clearTimeout(room.timer); rooms.delete(room.code); return; }
  if (room.phase === 'guess' && everyoneGuessed(room)) revealRound(room); else broadcast(room);
}

// Host weitergeben, wenn er zu lange weg ist; alte Räume aufräumen
setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    const host = room.players.get(room.hostPid);
    if (host && !isConnected(host) && now - host.lastSeen > 30_000) {
      const next = [...room.players.values()].find(isConnected);
      if (next) { room.hostPid = next.pid; broadcast(room); }
    }
    const anyone = [...room.players.values()].some(isConnected);
    if (!anyone && now - room.lastActivity > 6 * 3600_000) {
      clearTimeout(room.timer);
      for (const p of room.players.values()) tokens.delete(p.token);
      rooms.delete(room.code);
    }
  }
  for (const [s, v] of oauthStates) if (now - v.created > 15 * 60_000) oauthStates.delete(s);
}, 10_000).unref();

// ---------------------------------------------------------------------------
// Songs: Spotify-Login (gelikte Songs) und Links von Hand
// ---------------------------------------------------------------------------
function simplifyTrack(t) {
  if (!t || !t.id || t.is_local || t.is_playable === false) return null;
  const images = t.album?.images || [];
  return {
    id: t.id,
    name: t.name,
    artists: (t.artists || []).map((a) => a.name).join(', '),
    image: (images[1] || images[0])?.url || null,
  };
}

async function fetchLikedSongs(accessToken) {
  const tracks = [];
  let url = 'https://api.spotify.com/v1/me/tracks?limit=50&market=from_token';
  while (url && tracks.length < MAX_LIKED) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (res.status === 429) { await new Promise((r) => setTimeout(r, 1500)); continue; }
    if (!res.ok) throw new Error(`Spotify antwortet mit ${res.status}`);
    const data = await res.json();
    for (const item of data.items || []) { const t = simplifyTrack(item.track); if (t) tracks.push(t); }
    url = data.next;
  }
  return tracks;
}

async function handleCallback(reqUrl, res) {
  const st = oauthStates.get(reqUrl.searchParams.get('state'));
  oauthStates.delete(reqUrl.searchParams.get('state'));
  const back = (code, msg) => { res.writeHead(302, { Location: `/?room=${encodeURIComponent(code || '')}${msg ? `&msg=${encodeURIComponent(msg)}` : ''}` }); res.end(); };
  if (!st) return back('', 'Anmeldung abgelaufen – bitte nochmal versuchen.');
  const { room, player } = getPlayer(st.code, st.token);
  if (!room || !player) return back(st.code, 'Raum nicht mehr gefunden.');
  if (reqUrl.searchParams.get('error')) return back(room.code, 'Spotify-Anmeldung abgebrochen.');

  try {
    const tokenRes = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: 'Basic ' + Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64'),
      },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: reqUrl.searchParams.get('code') || '', redirect_uri: REDIRECT_URI }),
    });
    if (!tokenRes.ok) throw new Error('Token-Austausch fehlgeschlagen');
    const { access_token: accessToken } = await tokenRes.json();
    player.loading = true;
    broadcast(room);
    const tracks = await fetchLikedSongs(accessToken);
    player.loading = false;
    if (!tracks.length) { broadcast(room); return back(room.code, 'In deinem Spotify sind keine gelikten Songs.'); }
    player.tracks = tracks;
    player.source = 'spotify';
    broadcast(room);
    back(room.code, '');
  } catch (err) {
    console.error('Spotify-Fehler:', err.message);
    player.loading = false;
    broadcast(room);
    const hint = /403/.test(err.message)
      ? 'Spotify hat abgelehnt. Ist dein Spotify-Konto im Dashboard der Entwickler-App eingetragen?'
      : 'Songs konnten nicht geladen werden.';
    back(room.code, hint);
  }
}

function parseTrackIds(text) {
  const ids = new Set();
  const re = /(?:open\.spotify\.com\/(?:intl-[a-z]{2}\/)?track\/|spotify:track:)([A-Za-z0-9]{22})/g;
  let m;
  while ((m = re.exec(String(text || ''))) !== null) ids.add(m[1]);
  return [...ids].slice(0, 50);
}

async function trackFromLink(id) {
  const fallback = { id, name: 'Spotify-Song', artists: '', image: null };
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 4000);
    const res = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(`https://open.spotify.com/track/${id}`)}`, { signal: ctrl.signal });
    clearTimeout(t);
    if (!res.ok) return fallback;
    const d = await res.json();
    return { id, name: d.title || fallback.name, artists: '', image: d.thumbnail_url || null };
  } catch { return fallback; }
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };

function serveStatic(reqUrl, res) {
  let file = reqUrl.pathname === '/' ? '/index.html' : reqUrl.pathname;
  file = path.normalize(path.join(PUBLIC_DIR, file));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Nicht gefunden'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url, BASE_URL);
  try {
    // Echtzeit-Updates
    if (req.method === 'GET' && reqUrl.pathname === '/api/events') {
      const { room, player } = getPlayer(reqUrl.searchParams.get('code'), reqUrl.searchParams.get('token'));
      if (!room || !player) return sendJson(res, 404, { error: 'Raum oder Spieler nicht gefunden.' });
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write('retry: 2000\n\n');
      player.streams.add(res);
      player.lastSeen = Date.now();
      const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
      req.on('close', () => {
        clearInterval(ping);
        player.streams.delete(res);
        player.lastSeen = Date.now();
        if (rooms.has(room.code)) {
          if (room.phase === 'guess' && everyoneGuessed(room)) revealRound(room); else broadcast(room);
        }
      });
      broadcast(room);
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/api/create') {
      const body = await readBody(req);
      const name = cleanName(body.name);
      if (!name) return sendJson(res, 400, { error: 'Bitte gib einen Namen ein.' });
      const token = newId() + newId();
      const room = createRoom();
      addPlayer(room, token, name);
      return sendJson(res, 200, { code: room.code, token });
    }

    if (req.method === 'POST' && reqUrl.pathname === '/api/join') {
      const body = await readBody(req);
      const name = cleanName(body.name);
      const room = rooms.get(String(body.code || '').toUpperCase().trim());
      if (!room) return sendJson(res, 404, { error: 'Diesen Raum gibt es nicht.' });
      // Schon drin? (z. B. nach Neuladen)
      const existing = getPlayer(room.code, body.token).player;
      if (existing) return sendJson(res, 200, { code: room.code, token: body.token });
      if (!name) return sendJson(res, 400, { error: 'Bitte gib einen Namen ein.' });
      if (room.players.size >= MAX_PLAYERS) return sendJson(res, 400, { error: 'Der Raum ist voll.' });
      if ([...room.players.values()].some((p) => p.name.toLowerCase() === name.toLowerCase())) return sendJson(res, 400, { error: 'Den Namen gibt es schon im Raum.' });
      const token = newId() + newId();
      addPlayer(room, token, name);
      broadcast(room);
      return sendJson(res, 200, { code: room.code, token });
    }

    if (req.method === 'POST' && reqUrl.pathname === '/api/action') {
      const body = await readBody(req);
      const { room, player } = getPlayer(body.code, body.token);
      if (!room || !player) return sendJson(res, 404, { error: 'Raum oder Spieler nicht gefunden.' });
      const error = handleAction(room, player, body);
      return sendJson(res, error ? 400 : 200, error ? { error } : { ok: true });
    }

    if (req.method === 'POST' && reqUrl.pathname === '/api/links') {
      const body = await readBody(req);
      const { room, player } = getPlayer(body.code, body.token);
      if (!room || !player) return sendJson(res, 404, { error: 'Raum oder Spieler nicht gefunden.' });
      if (room.phase !== 'lobby') return sendJson(res, 400, { error: 'Nur in der Lobby möglich.' });
      const ids = parseTrackIds(body.text).filter((id) => !player.tracks.some((t) => t.id === id));
      if (!ids.length) return sendJson(res, 400, { error: 'Keine (neuen) Spotify-Song-Links gefunden.' });
      player.loading = true; broadcast(room);
      const found = await Promise.all(ids.map(trackFromLink));
      player.tracks.push(...found);
      if (!player.source) player.source = 'links';
      player.loading = false; broadcast(room);
      return sendJson(res, 200, { added: found.length });
    }

    if (req.method === 'GET' && reqUrl.pathname === '/login') {
      const { room, player } = getPlayer(reqUrl.searchParams.get('code'), reqUrl.searchParams.get('token'));
      if (!SPOTIFY_ENABLED) { res.writeHead(302, { Location: `/?room=${room ? room.code : ''}&msg=${encodeURIComponent('Spotify-Login ist auf dem Server nicht eingerichtet.')}` }); return res.end(); }
      if (!room || !player) { res.writeHead(302, { Location: '/' }); return res.end(); }
      const state = newId();
      oauthStates.set(state, { code: room.code, token: player.token, created: Date.now() });
      const params = new URLSearchParams({ response_type: 'code', client_id: CLIENT_ID, scope: 'user-library-read', redirect_uri: REDIRECT_URI, state, show_dialog: 'true' });
      res.writeHead(302, { Location: `https://accounts.spotify.com/authorize?${params}` });
      return res.end();
    }

    if (req.method === 'GET' && reqUrl.pathname === '/callback') return handleCallback(reqUrl, res);

    if (req.method === 'GET' && reqUrl.pathname === '/health') return sendJson(res, 200, { ok: true, rooms: rooms.size, spotifyLogin: SPOTIFY_ENABLED, clientIdGesetzt: Boolean(CLIENT_ID), clientSecretGesetzt: Boolean(CLIENT_SECRET), redirectUri: REDIRECT_URI });

    if (req.method === 'GET') return serveStatic(reqUrl, res);

    res.writeHead(405); res.end();
  } catch (err) {
    console.error(err);
    if (!res.headersSent) sendJson(res, 500, { error: 'Serverfehler.' });
  }
});

server.listen(PORT, () => {
  console.log(`Wessen Song? läuft auf ${BASE_URL}`);
  console.log(SPOTIFY_ENABLED ? `Spotify-Login aktiv. Redirect-URI im Spotify-Dashboard: ${REDIRECT_URI}` : 'Spotify-Login AUS (SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET fehlen) – Songs gehen dann nur per Link.');
});
