// bots.js — fake players for testing.
// Usage:  node bots.js 6 ABCD      (6 bots join room ABCD)
const { io } = require('socket.io-client');

const count = Number(process.argv[2] || 6);
const room = String(process.argv[3] || '').toUpperCase();
const URL = 'http://localhost:3000';
if (!room) { console.log('Usage: node bots.js <count> <ROOMCODE>'); process.exit(1); }

const HOUSES = ['N', 'S', 'E', 'W'];
const pick = (a) => a[Math.floor(Math.random() * a.length)];

for (let i = 1; i <= count; i++) {
  const s = io(URL);
  const done = new Set(); // act once per screen

  s.on('connect', () => {
    s.emit('join', { room, name: `Bot${i}` }, (res) => {
      if (res.error) console.log(`Bot${i}:`, res.error);
    });
  });

  s.on('view', (v) => {
    const sc = v.screen;
    if (!sc) return;
    const key = `${v.phase}-${v.round}-${sc.type}-${sc.received ?? ''}-${v.msLeft > 0 ? Math.floor(v.msLeft / 7000) : 0}`;
    if (done.has(key)) return;
    done.add(key);
    const double = v.me.role === 'double';

    setTimeout(() => {
      if (sc.type === 'leader' && double && Math.random() < 0.5) {
        s.emit('act', { kind: 'leader', chain: 'B', house: pick(HOUSES.filter((h) => h !== sc.truth)) });
      } else if (sc.type === 'pass' && double && Math.random() < 0.5) {
        s.emit('act', { kind: 'pass', house: pick(HOUSES.filter((h) => h !== sc.received)) });
      } else if (sc.type === 'decoy' && sc.options.length) {
        s.emit('act', { kind: 'suspect', id: pick(sc.options).id });
      } else if (sc.type === 'attack') {
        s.emit('act', { kind: 'attack', house: sc.received });
      } else if (sc.type === 'vote' && sc.pick == null) {
        s.emit('act', { kind: 'vote', id: Math.random() < 0.5 ? 'skip' : pick(sc.options).id });
      }
    }, 200 + Math.random() * 500);
  });

  s.on('blocked', (why) => console.log(`Bot${i} blocked:`, why));
}
console.log(`${count} bots joining room ${room}…`);
