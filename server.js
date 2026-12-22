// server.js — backend + WebSocket "middle man"
const express = require('express');
const http = require('http');
const os = require('os');
const crypto = require('crypto');
const QRCode = require('qrcode');
const { Server } = require('socket.io');
const { Room, cleanName } = require('./game');

const PORT = 3000;
const SECRET = crypto.randomBytes(32); // signs session tokens; new each server start

const app = express();
app.use(express.static('public'));
app.get('/', (req, res) => res.redirect('/screen.html'));
const server = http.createServer(app);
const io = new Server(server);

const rooms = new Map(); // code -> Room

// ---------- helpers ----------
function lanIp() {
  const nets = os.networkInterfaces();
  const order = ['en0', 'en1', 'Wi-Fi', 'wlan0', ...Object.keys(nets)]; // Mac Wi-Fi first
  for (const name of order) {
    const list = nets[name];
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) return a.address;
  }
  return 'localhost';
}

function newCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let code;
  do {
    code = Array.from({ length: 4 }, () => letters[crypto.randomInt(letters.length)]).join('');
  } while (rooms.has(code));
  return code;
}

// Signed token = "CODE.playerId.signature". Can't be forged without SECRET.
function sign(code, pid) {
  const sig = crypto.createHmac('sha256', SECRET).update(`${code}.${pid}`).digest('hex').slice(0, 32);
  return `${code}.${pid}.${sig}`;
}
function verify(token) {
  if (typeof token !== 'string') return null;
  const [code, pid, sig] = token.split('.');
  if (!code || !pid || !sig) return null;
  const given = Buffer.from(sig);
  const good = Buffer.from(sign(code, pid).split('.')[2]);
  if (given.length !== good.length) return null; // compare bytes, not characters
  if (!crypto.timingSafeEqual(given, good)) return null;
  return { code, pid };
}

// Send every device ONLY its own view. Nobody gets anyone else's secrets.
function broadcast(room) {
  for (const p of room.players.values()) {
    if (p.socketId) io.to(p.socketId).emit('view', room.playerView(p.id));
  }
  io.to(`screen:${room.code}`).emit('screenView', room.screenView());
}

function cheat(socket, room, reason) {
  socket.emit('blocked', reason);
  if (room) io.to(`screen:${room.code}`).emit('cheat', reason);
  console.log('Cheat attempt blocked:', reason);
}

function attach(socket, room, p) {
  if (p.socketId && p.socketId !== socket.id) io.to(p.socketId).emit('replaced');
  p.socketId = socket.id;
  p.connected = true;
  socket.data.code = room.code;
  socket.data.pid = p.id;
  broadcast(room);
}

function makeRoom() {
  const code = newCode();
  let room;
  room = new Room(code, () => broadcast(room));
  rooms.set(code, room);
  return room;
}

async function screenInfo(room) {
  const joinUrl = `http://${lanIp()}:${PORT}/player.html?room=${room.code}`;
  const qr = await QRCode.toDataURL(joinUrl, { margin: 1, width: 320 });
  return { code: room.code, hostKey: room.hostKey, joinUrl, qr };
}

// ---------- sockets ----------
io.on('connection', (socket) => {
  // Rate limit: more than 10 events per second from one socket get dropped.
  const rl = { t: Date.now(), n: 0, warned: false };
  socket.use((packet, next) => {
    const now = Date.now();
    if (now - rl.t > 1000) { rl.t = now; rl.n = 0; rl.warned = false; }
    if (++rl.n > 10) {
      if (!rl.warned) { rl.warned = true; cheat(socket, rooms.get(socket.data.code), 'Rate limit: too many messages'); }
      return; // dropped
    }
    next();
  });

  const reply = (cb, data) => { if (typeof cb === 'function') cb(data); };

  // ----- big screen / host -----
  socket.on('screen:create', async (cb) => {
    const room = makeRoom();
    socket.join(`screen:${room.code}`);
    socket.data.hostOf = room.code;
    reply(cb, await screenInfo(room));
    broadcast(room);
  });

  socket.on('screen:resume', async (d, cb) => {
    const room = rooms.get(d?.code);
    if (!room || room.hostKey !== d?.hostKey) return reply(cb, { error: 'no room' });
    socket.join(`screen:${room.code}`);
    socket.data.hostOf = room.code;
    reply(cb, await screenInfo(room));
    broadcast(room);
  });

  const hostRoom = () => rooms.get(socket.data.hostOf);

  socket.on('host:start', (cb) => {
    const room = hostRoom();
    if (!room) return cheat(socket, null, 'Not the host');
    reply(cb, { error: room.start() });
  });
  socket.on('host:kick', (id) => {
    const room = hostRoom();
    if (!room) return cheat(socket, null, 'Not the host');
    const p = room.kick(String(id));
    if (p?.socketId) io.to(p.socketId).emit('kicked');
  });
  socket.on('host:restart', () => {
    const room = hostRoom();
    if (!room) return;
    for (const [id, p] of room.players) if (!p.connected) room.players.delete(id);
    room.reset();
    broadcast(room);
  });
  socket.on('host:end', () => {
    const room = hostRoom();
    if (room && room.phase !== 'lobby' && room.phase !== 'over') room.gameOver('ended');
  });

  // ----- players -----
  socket.on('join', (d, cb) => {
    const code = String(d?.room || '').toUpperCase().trim();
    const room = rooms.get(code);
    if (!room) return reply(cb, { error: 'Room not found' });

    // Rejoin from a different phone: same room code + same nickname, game in progress.
    if (room.phase !== 'lobby') {
      const name = cleanName(d?.name).toLowerCase();
      const p = [...room.players.values()].find((x) => x.name.toLowerCase() === name && !x.connected);
      if (!p) return reply(cb, { error: 'Game already started' });
      attach(socket, room, p);
      return reply(cb, { token: sign(room.code, p.id) });
    }

    const res = room.addPlayer(d?.name);
    if (res.error) return reply(cb, res);
    attach(socket, room, res.player);
    reply(cb, { token: sign(room.code, res.player.id) });
  });

  // Rejoin on the same browser with the saved signed token.
  socket.on('resume', (token, cb) => {
    const t = verify(token);
    if (!t) { cheat(socket, rooms.get(typeof token === 'string' ? token.split('.')[0] : ''), 'Forged session token'); return reply(cb, { error: 'bad token' }); }
    const room = rooms.get(t.code);
    const p = room?.players.get(t.pid);
    if (!p) return reply(cb, { error: 'expired' });
    attach(socket, room, p);
    reply(cb, { ok: true });
  });

  socket.on('act', (a) => {
    const room = rooms.get(socket.data.code);
    if (!room || !socket.data.pid) return cheat(socket, null, 'Action from unknown player');
    const err = room.act(socket.data.pid, a);
    if (err) cheat(socket, room, err);
  });

  socket.on('disconnect', () => {
    const room = rooms.get(socket.data.code);
    if (!room) return;
    const p = room.players.get(socket.data.pid);
    if (!p || p.socketId !== socket.id) return;
    p.connected = false;
    p.socketId = null;
    if (room.phase === 'lobby') room.players.delete(p.id);
    broadcast(room);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Big screen:  http://localhost:${PORT}/screen.html`);
  console.log(`Phones join: http://${lanIp()}:${PORT}/player.html`);
});
