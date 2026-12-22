// screen.js — the big screen (and host controls). Never shows secrets mid-game.
const socket = io();
const $ = (id) => document.getElementById(id);
let info = null;   // { code, hostKey, joinUrl, qr }
let view = null;
let deadline = 0;

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

// Create a room, or take back our room after a page refresh.
socket.on('connect', () => {
  const saved = JSON.parse(sessionStorage.getItem('host') || 'null');
  const done = (res) => {
    if (res.error) return socket.emit('screen:create', done);
    info = res;
    sessionStorage.setItem('host', JSON.stringify({ code: res.code, hostKey: res.hostKey }));
    render();
  };
  if (saved) socket.emit('screen:resume', saved, done);
  else socket.emit('screen:create', done);
});

socket.on('screenView', (v) => { view = v; deadline = Date.now() + v.msLeft; render(); });

socket.on('cheat', (why) => {
  const b = $('banner');
  b.textContent = '🚫 Cheat attempt blocked: ' + why;
  b.classList.remove('hidden');
  clearTimeout(b.t);
  b.t = setTimeout(() => b.classList.add('hidden'), 4000);
});

$('restartBtn').onclick = () => { if (confirm('Restart and go back to the lobby?')) socket.emit('host:restart'); };
$('endBtn').onclick = () => { if (confirm('End the game now?')) socket.emit('host:end'); };

setInterval(() => {
  const t = document.getElementById('bigTimer');
  if (t) t.textContent = Math.ceil(Math.max(0, deadline - Date.now()) / 1000);
}, 200);

function timer() { return el('div', '', 'timer'); }

function render() {
  if (!view || !info) return;
  const v = view;
  const main = $('main');
  main.replaceChildren();
  $('score').textContent = v.phase === 'lobby' ? '' :
    `Agents ${v.score.agents} · Double Agents ${v.score.doubles} · Round ${v.round}/${v.maxRounds}`;
  const t = timer(); t.id = 'bigTimer';

  switch (v.phase) {
    case 'lobby': {
      const row = el('div', null, 'row');
      const left = el('div');
      left.append(el('p', 'Room code'), el('div', v.code, 'code'));
      const img = el('img'); img.src = info.qr; img.alt = 'QR code'; img.width = 320;
      left.append(img, el('p', info.joinUrl, 'muted'));
      const right = el('div');
      right.append(el('h2', `Agents in lobby: ${v.players.length}/10`));
      const ul = el('ul', null, 'players');
      v.players.forEach((p) => {
        const li = el('li', p.name + ' ');
        const k = el('button', 'kick', 'small');
        k.onclick = () => socket.emit('host:kick', p.id);
        li.append(k);
        ul.append(li);
      });
      const start = el('button', v.players.length < 6 ? `Need ${6 - v.players.length} more` : 'START MISSION', 'primary');
      start.disabled = v.players.length < 6;
      start.onclick = () => socket.emit('host:start', (res) => res?.error && alert(res.error));
      right.append(ul, start);
      row.append(left, right);
      main.append(row);
      break;
    }
    case 'roles':
      main.append(el('h2', 'Mission briefing', 'huge'),
        el('p', `There ${v.daCount === 1 ? 'is 1 Double Agent' : 'are 2 Double Agents'} among you.`, 'msg'),
        el('p', 'Check your phone. Keep your screen private.', 'muted'), t);
      break;
    case 'turn':
      main.append(el('h2', `Round ${v.round} · Transmission in progress`),
        el('p', `Turn ${v.turn} of ${v.turns}`, 'msg'), t, el('p', '🤫 Silent phase — no talking', 'silent'));
      break;
    case 'attack':
      main.append(el('h2', 'ATTACK!', 'huge'), el('p', 'Everyone: choose your safe house now.', 'msg'), t,
        el('p', '🤫 Silent phase — no talking', 'silent'));
      break;
    case 'reveal': {
      const r = v.reveal;
      main.append(el('h2', r.result === 'success' ? '✅ MISSION SUCCESS' : '❌ MISSION FAILED', 'huge'),
        el('p', r.result === 'success' ? 'All Agents reached the safe house.' : 'The team split or went to the wrong safe house.'),
        el('p', 'Safe house tally: ' + r.tally.map((x) => `${x.house}: ${x.n}`).join(' · '), 'msg'));
      const board = el('div', null, 'card');
      board.append(el('h3', 'Suspicion Board'));
      if (!r.board.length) board.append(el('p', 'No picks this round.', 'muted'));
      r.board.forEach((b) => board.append(el('p', `${b.name}: ${b.n}`)));
      main.append(board, t);
      break;
    }
    case 'vote':
      main.append(el('h2', 'Discuss & vote'),
        el('p', `Votes in: ${v.votesIn} / ${v.activeCount}`, 'msg'),
        el('p', 'More than half the active players must vote for the same person to burn them.', 'muted'), t);
      break;
    case 'voteResult':
      if (v.lastBurn.name) {
        main.append(el('h2', `🔥 ${v.lastBurn.name} is BURNED`, 'huge'),
          el('p', v.lastBurn.role === 'double' ? 'They were a DOUBLE AGENT.' : 'They were a loyal AGENT.', 'msg'));
      } else {
        main.append(el('h2', 'Nobody was burned', 'huge'));
      }
      main.append(t);
      break;
    case 'over':
      renderOver(main, v);
      break;
  }

  const burned = v.players.filter((p) => p.status === 'burned');
  if (burned.length && v.phase !== 'over' && v.phase !== 'lobby') {
    main.append(el('p', 'Burned: ' + burned.map((p) => `${p.name} (${p.role === 'double' ? 'Double Agent' : 'Agent'})`).join(', '), 'muted'));
  }
}

function renderOver(main, v) {
  const w = v.winner === 'agents' ? '✅ AGENTS WIN' : v.winner === 'doubles' ? '❌ DOUBLE AGENTS WIN' : 'GAME ENDED';
  main.append(el('h2', w, 'huge'));
  main.append(el('p', 'Double Agents: ' + v.players.filter((p) => p.role === 'double').map((p) => p.name).join(', '), 'red'));

  main.append(el('h2', 'Replay'));
  v.replay.forEach((r) => {
    const card = el('div', null, 'card');
    card.append(el('h3', `Round ${r.n} — truth: ${r.truth} — ${r.result === 'success' ? '✅' : r.result === 'failed' ? '❌' : '—'}`));
    for (const c of ['A', 'B']) {
      const hops = r.hops.filter((h) => h.chain === c);
      if (!hops.length) continue;
      const tbl = el('table');
      const head = el('tr');
      ['Chain ' + c, 'Received', 'Passed on'].forEach((x) => head.append(el('th', x)));
      tbl.append(head);
      hops.forEach((h) => {
        const tr = el('tr');
        tr.append(el('td', h.from + (h.last ? ' (last — went nowhere)' : '')), el('td', h.received),
          el('td', h.passed + (h.changed ? ' ✎ CHANGED' : ''), h.changed ? 'changed' : ''));
        tbl.append(tr);
      });
      card.append(tbl);
    }
    main.append(card);
  });
}
