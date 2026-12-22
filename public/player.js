// player.js — the phone screen. Only shows what the server sends to THIS player.
const socket = io();
const HOUSES = ['N', 'S', 'E', 'W'];
const NAMES = { N: 'NORTH', S: 'SOUTH', E: 'EAST', W: 'WEST' };
const $ = (id) => document.getElementById(id);

let view = null;
let deadline = 0;

// Safe element builder: always textContent, never innerHTML with user data.
function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}
function btn(text, selected, onClick) {
  const b = el('button', text, selected ? 'sel' : '');
  b.onclick = onClick;
  return b;
}
function act(a) { socket.emit('act', a); }

// ---------- joining ----------
const params = new URLSearchParams(location.search);
if (params.get('room')) $('room').value = params.get('room');

$('joinBtn').onclick = () => {
  socket.emit('join', { room: $('room').value, name: $('name').value }, (res) => {
    if (res.error) { $('joinErr').textContent = res.error; return; }
    localStorage.setItem('token', res.token);
  });
};

// Rejoin automatically after refresh / wifi drop using the signed token.
socket.on('connect', () => {
  const token = localStorage.getItem('token');
  if (!token) return;
  socket.emit('resume', token, (res) => {
    if (res.error) localStorage.removeItem('token');
  });
});

socket.on('kicked', () => { localStorage.removeItem('token'); location.reload(); });
socket.on('replaced', () => showBanner('Opened on another device'));
socket.on('blocked', (why) => showBanner('🚫 Cheat attempt blocked: ' + why));

function showBanner(text) {
  const b = $('banner');
  b.textContent = text;
  b.classList.remove('hidden');
  clearTimeout(showBanner.t);
  showBanner.t = setTimeout(() => b.classList.add('hidden'), 3000);
}

// ---------- hold to see role ----------
const hold = $('holdBtn');
const showRole = () => {
  if (!view?.me.role) return;
  hold.textContent = view.me.role === 'double' ? 'You are a DOUBLE AGENT' : 'You are an AGENT';
};
const hideRole = () => { hold.textContent = 'Hold to see my role'; };
hold.addEventListener('pointerdown', showRole);
['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => hold.addEventListener(ev, hideRole));

// ---------- timer ----------
setInterval(() => {
  const s = Math.ceil(Math.max(0, deadline - Date.now()) / 1000);
  $('timer').textContent = deadline && view?.msLeft ? s : '';
}, 200);

// ---------- render ----------
socket.on('view', (v) => {
  view = v;
  deadline = Date.now() + v.msLeft;
  $('join').classList.add('hidden');
  $('game').classList.remove('hidden');
  render();
});

function render() {
  const v = view;
  const main = $('main');
  main.replaceChildren();
  $('who').textContent = `${v.me.name} · Room ${v.code}` + (v.round ? ` · R${v.round}` : '');
  hold.classList.toggle('hidden', !v.me.role || v.phase === 'over');

  if (v.me.status === 'burned' && v.phase !== 'over') return renderSpectator(main);

  switch (v.phase) {
    case 'lobby': {
      main.append(el('h2', 'Waiting room'), el('p', 'Waiting for the host to start…', 'muted'));
      const ul = el('ul', null, 'players');
      v.players.forEach((n) => ul.append(el('li', n)));
      main.append(ul);
      break;
    }

    case 'roles':
      main.append(el('h2', 'Mission briefing'),
        el('p', `There ${v.daCount === 1 ? 'is 1 Double Agent' : 'are 2 Double Agents'} among you.`),
        el('p', 'Hold the button below to see your role. Keep your screen private.', 'muted'));
      break;

    case 'turn':
    case 'attack':
    case 'vote':
      renderScreen(main, v.screen);
      break;

    case 'reveal':
      main.append(el('h2', v.result === 'success' ? '✅ Mission success' : '❌ Mission failed'),
        el('p', 'Look at the big screen.', 'muted'));
      break;

    case 'voteResult':
      main.append(el('h2', v.lastBurn.name ? `🔥 ${v.lastBurn.name} was burned` : 'Nobody was burned'));
      if (v.lastBurn.name) main.append(el('p', `They were ${v.lastBurn.role === 'double' ? 'a DOUBLE AGENT' : 'an AGENT'}.`));
      break;

    case 'over':
      main.append(el('h2', winnerText(v.winner)),
        el('p', `You were ${v.me.role === 'double' ? 'a DOUBLE AGENT' : 'an AGENT'}.`));
      renderRoles(main, v.roles);
      break;
  }
}

function renderScreen(main, s) {
  if (!s) return;
  if (s.type === 'leader') {
    main.append(el('div', 'You are the LEADER', 'stamp'),
      el('p', `True safe house: ${NAMES[s.truth]}`, 'msg'));
    for (const c of ['A', 'B']) {
      main.append(el('p', `Send to chain ${c}:`));
      const g = el('div', null, 'grid4');
      HOUSES.forEach((h) => g.append(btn(NAMES[h], s.send[c] === h, () => act({ kind: 'leader', chain: c, house: h }))));
      main.append(g);
    }
  } else if (s.type === 'pass') {
    main.append(el('p', `Transmission received: ${NAMES[s.received]}`, 'msg'), el('p', 'Pass on:'));
    const g = el('div', null, 'grid4');
    HOUSES.forEach((h) => g.append(btn(NAMES[h], s.pick === h, () => act({ kind: 'pass', house: h }))));
    main.append(g);
  } else if (s.type === 'decoy') {
    main.append(el('p', 'Suspicion check', 'msg'), el('p', 'Who do you trust least?'));
    const g = el('div', null, 'grid4');
    s.options.forEach((o) => g.append(btn((s.pick === o.id ? '✓ ' : '') + o.name, s.pick === o.id,
      () => act({ kind: 'suspect', id: o.id }))));
    main.append(g);
  } else if (s.type === 'attack') {
    main.append(el('h2', 'ATTACK!'), el('p', `Transmission received: ${NAMES[s.received]}`, 'msg'),
      el('p', 'Where are you going?'));
    const g = el('div', null, 'grid4');
    HOUSES.forEach((h) => g.append(btn(NAMES[h], s.pick === h, () => act({ kind: 'attack', house: h }))));
    main.append(g);
  } else if (s.type === 'vote') {
    main.append(el('h2', 'Discuss & vote'), el('p', 'Who is a Double Agent? You can change your vote.', 'muted'));
    s.options.forEach((o) => main.append(btn(o.name, s.pick === o.id, () => act({ kind: 'vote', id: o.id }))));
    main.append(btn('Skip', s.pick === 'skip', () => act({ kind: 'vote', id: 'skip' })));
  }
  if (view.phase === 'turn' || view.phase === 'attack') main.append(el('p', '🤫 Silent phase', 'silent'));
}

function renderSpectator(main) {
  main.append(el('div', 'BURNED', 'stamp'), el('p', 'You are a spectator. No talking.', 'muted'));
  renderRoles(main, view.roles);
}

function renderRoles(main, roles) {
  if (!roles) return;
  const ul = el('ul', null, 'players');
  roles.forEach((r) => ul.append(el('li',
    `${r.name}: ${r.role === 'double' ? 'DOUBLE AGENT' : 'Agent'}${r.status === 'burned' ? ' (burned)' : ''}`,
    r.role === 'double' ? 'red' : '')));
  main.append(ul);
}

function winnerText(w) {
  if (w === 'agents') return '✅ Agents win';
  if (w === 'doubles') return '❌ Double Agents win';
  return 'Game ended';
}
