// game.js — the game rules. No networking here, just state + timers.
const crypto = require('crypto');

const HOUSES = ['N', 'S', 'E', 'W'];
const HOUSE_NAMES = { N: 'NORTH', S: 'SOUTH', E: 'EAST', W: 'WEST' };

// FAST=1 node server.js  -> everything 10x faster (for testing)
const SCALE = process.env.FAST ? 0.1 : 1;
const T = {
  roles: 8000 * SCALE,
  turn: 20000 * SCALE,
  attack: 10000 * SCALE,
  reveal: 8000 * SCALE,
  vote: 300000 * SCALE,
  voteResult: 6000 * SCALE,
};
const MIN_PLAYERS = 6;
const MAX_PLAYERS = 10;
const WIN_POINTS = 3;
const MAX_ROUNDS = 5;

const rid = () => crypto.randomBytes(4).toString('hex');
const shuffle = (a) => {
  a = a.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const pickOne = (a) => a[crypto.randomInt(a.length)];

class Room {
  constructor(code, onChange) {
    this.code = code;
    this.hostKey = crypto.randomBytes(16).toString('hex');
    this.players = new Map(); // id -> player
    this.onChange = onChange; // called whenever views must be re-sent
    this.reset();
  }

  reset() {
    clearTimeout(this.timer);
    this.timer = null;
    this.phase = 'lobby';
    this.round = 0;
    this.score = { agents: 0, doubles: 0 };
    this.rounds = [];
    this.led = new Set();
    this.endsAt = 0;
    this.winner = null;
    this.lastBurn = null;
    this.daCount = 0;
    for (const p of this.players.values()) {
      p.role = null;
      p.status = 'active';
    }
  }

  // ---------- helpers ----------
  get r() { return this.rounds[this.rounds.length - 1]; }
  active() { return [...this.players.values()].filter((p) => p.status === 'active'); }
  name(id) { return this.players.get(id)?.name ?? '?'; }
  schedule(ms, fn) {
    clearTimeout(this.timer);
    this.endsAt = Date.now() + ms;
    this.timer = setTimeout(fn, ms);
    this.onChange();
  }

  // ---------- lobby ----------
  addPlayer(rawName) {
    if (this.phase !== 'lobby') return { error: 'Game already started' };
    if (this.players.size >= MAX_PLAYERS) return { error: 'Room is full (10 max)' };
    let base = cleanName(rawName);
    if (!base) return { error: 'Enter a nickname' };
    const taken = new Set([...this.players.values()].map((p) => p.name.toLowerCase()));
    let name = base, n = 2;
    while (taken.has(name.toLowerCase())) name = `${base} ${n++}`;
    const p = { id: rid(), name, socketId: null, connected: false, role: null, status: 'active' };
    this.players.set(p.id, p);
    return { player: p };
  }

  kick(id) {
    if (this.phase !== 'lobby') return null;
    const p = this.players.get(id);
    this.players.delete(id);
    this.onChange();
    return p;
  }

  start() {
    if (this.phase !== 'lobby') return 'Already started';
    const ps = [...this.players.values()];
    if (ps.length < MIN_PLAYERS) return `Need ${MIN_PLAYERS}+ players`;
    this.daCount = ps.length >= 8 ? 2 : 1;
    const order = shuffle(ps);
    order.forEach((p, i) => { p.role = i < this.daCount ? 'double' : 'agent'; p.status = 'active'; });
    this.phase = 'roles';
    this.schedule(T.roles, () => this.startRound());
    return null;
  }

  // ---------- round ----------
  startRound() {
    this.round++;
    const act = this.active();
    let pool = act.filter((p) => !this.led.has(p.id));
    if (pool.length === 0) { this.led.clear(); pool = act; }
    const leader = pickOne(pool);
    this.led.add(leader.id);

    const others = shuffle(act.filter((p) => p.id !== leader.id)).map((p) => p.id);
    const half = Math.ceil(others.length / 2);
    const chains = { A: others.slice(0, half), B: others.slice(half) };
    const truth = pickOne(HOUSES);

    this.rounds.push({
      n: this.round, leader: leader.id, chains, truth,
      send: { A: truth, B: truth }, // leader's picks (default: the truth)
      hops: [], received: { [leader.id]: truth },
      suspicion: {}, attack: {}, votes: {},
      result: null, tally: null, board: null,
    });
    this.turns = 1 + Math.max(chains.A.length, chains.B.length);
    this.turn = 0;
    this.nextTurn();
  }

  // Who holds the message in chain c this turn (turn >= 2)?
  holder(c) {
    const i = this.turn - 2;
    const ch = this.r.chains[c];
    return i >= 0 && i < ch.length ? ch[i] : null;
  }

  nextTurn() {
    this.turn++;
    this.phase = 'turn';
    this.pending = {};
    if (this.turn === 2) this.incoming = { ...this.r.send };
    if (this.turn >= 2) {
      for (const c of ['A', 'B']) {
        const h = this.holder(c);
        if (h) this.r.received[h] = this.incoming[c];
      }
    }
    // fresh decoy options for everyone not holding the message
    this.decoys = {};
    for (const p of this.active()) {
      if (this.screenType(p.id) === 'decoy') this.decoys[p.id] = this.decoyOptions(p.id);
    }
    this.schedule(T.turn, () => this.endTurn());
  }

  decoyOptions(pid) {
    const others = this.active().filter((p) => p.id !== pid).map((p) => p.id);
    const cur = this.r.suspicion[pid];
    const rest = shuffle(others.filter((id) => id !== cur)).slice(0, cur ? 3 : 4);
    return shuffle(cur && others.includes(cur) ? [cur, ...rest] : rest);
  }

  screenType(pid) {
    if (this.turn === 1) return pid === this.r.leader ? 'leader' : 'decoy';
    for (const c of ['A', 'B']) if (this.holder(c) === pid) return 'pass';
    return 'decoy';
  }

  endTurn() {
    const r = this.r;
    if (this.turn === 1) {
      for (const c of ['A', 'B']) {
        if (r.chains[c].length) {
          r.hops.push({ round: r.n, turn: 1, chain: c, from: r.leader, received: r.truth,
            passed: r.send[c], changed: r.send[c] !== r.truth, leader: true });
        }
      }
    } else {
      for (const c of ['A', 'B']) {
        const h = this.holder(c);
        if (!h) continue;
        const got = this.incoming[c];
        const passed = this.pending[h] ?? got; // no tap -> pass on unchanged
        r.hops.push({ round: r.n, turn: this.turn, chain: c, from: h, received: got, passed,
          changed: passed !== got, last: this.turn - 2 === r.chains[c].length - 1 });
        this.incoming[c] = passed;
      }
    }
    if (this.turn >= this.turns) this.startAttack();
    else this.nextTurn();
  }

  startAttack() {
    this.phase = 'attack';
    this.schedule(T.attack, () => this.endAttack());
  }

  endAttack() {
    const r = this.r;
    const tally = { N: 0, S: 0, E: 0, W: 0 };
    let success = true;
    for (const p of this.active()) {
      const pick = r.attack[p.id] || r.received[p.id];
      r.attack[p.id] = pick;
      tally[pick]++;
      if (p.role === 'agent' && pick !== r.truth) success = false;
    }
    r.tally = tally;
    r.result = success ? 'success' : 'failed';
    if (success) this.score.agents++; else this.score.doubles++;

    const counts = {};
    for (const target of Object.values(r.suspicion)) counts[target] = (counts[target] || 0) + 1;
    r.board = Object.entries(counts)
      .map(([id, n]) => ({ name: this.name(id), n }))
      .sort((a, b) => b.n - a.n);

    this.phase = 'reveal';
    this.schedule(T.reveal, () => {
      if (this.score.agents >= WIN_POINTS) return this.gameOver('agents');
      if (this.score.doubles >= WIN_POINTS) return this.gameOver('doubles');
      this.startVote();
    });
  }

  // ---------- voting ----------
  startVote() {
    this.phase = 'vote';
    this.r.votes = {};
    this.schedule(T.vote, () => this.endVote());
  }

  endVote() {
    clearTimeout(this.timer);
    const act = this.active();
    const counts = {};
    for (const [voter, t] of Object.entries(this.r.votes)) {
      if (t !== 'skip' && this.players.get(voter)?.status === 'active') counts[t] = (counts[t] || 0) + 1;
    }
    let burned = null;
    for (const [id, n] of Object.entries(counts)) if (n > act.length / 2) burned = id;
    if (burned) {
      const p = this.players.get(burned);
      p.status = 'burned';
      this.lastBurn = { name: p.name, role: p.role };
    } else {
      this.lastBurn = { name: null };
    }
    this.phase = 'voteResult';
    this.schedule(T.voteResult, () => {
      const dasLeft = this.active().filter((p) => p.role === 'double').length;
      if (dasLeft === 0) return this.gameOver('agents');
      if (this.round >= MAX_ROUNDS) {
        return this.gameOver(this.score.agents >= this.score.doubles ? 'agents' : 'doubles');
      }
      this.startRound();
    });
  }

  gameOver(winner) {
    clearTimeout(this.timer);
    this.phase = 'over';
    this.winner = winner;
    this.endsAt = 0;
    this.onChange();
  }

  // ---------- player actions (server-side validation) ----------
  act(pid, a) {
    const p = this.players.get(pid);
    if (!p || p.status !== 'active') return 'You are not an active player';
    if (!a || typeof a !== 'object') return 'Bad action';
    const r = this.r;
    const isHouse = (h) => HOUSES.includes(h);

    switch (a.kind) {
      case 'leader':
        if (this.phase !== 'turn' || this.turn !== 1 || r.leader !== pid) return 'Not your Leader turn';
        if (!['A', 'B'].includes(a.chain) || !isHouse(a.house)) return 'Invalid safe house';
        r.send[a.chain] = a.house;
        break;
      case 'pass':
        if (this.phase !== 'turn' || this.screenType(pid) !== 'pass') return 'You are not holding the message';
        if (!isHouse(a.house)) return 'Invalid safe house';
        this.pending[pid] = a.house;
        break;
      case 'suspect':
        if (this.phase !== 'turn' || this.screenType(pid) !== 'decoy') return 'Not a suspicion turn';
        if (!this.decoys[pid]?.includes(a.id)) return 'Invalid player';
        r.suspicion[pid] = a.id;
        break;
      case 'attack':
        if (this.phase !== 'attack') return 'Not the attack phase';
        if (!isHouse(a.house)) return 'Invalid safe house';
        r.attack[pid] = a.house;
        break;
      case 'vote': {
        if (this.phase !== 'vote') return 'Not the voting phase';
        const ok = a.id === 'skip' || (a.id !== pid && this.players.get(a.id)?.status === 'active');
        if (!ok) return 'Invalid vote';
        r.votes[pid] = a.id;
        const act = this.active();
        if (act.every((x) => r.votes[x.id])) { this.endVote(); return null; }
        break;
      }
      default:
        return 'Unknown action';
    }
    this.onChange();
    return null;
  }

  // ---------- what each device is allowed to see ----------
  msLeft() { return this.endsAt ? Math.max(0, this.endsAt - Date.now()) : 0; }

  playerView(pid) {
    const p = this.players.get(pid);
    const v = {
      phase: this.phase, code: this.code, round: this.round, maxRounds: MAX_ROUNDS,
      score: this.score, msLeft: this.msLeft(),
      me: { id: p.id, name: p.name, role: p.role, status: p.status },
    };
    if (this.phase === 'lobby') v.players = [...this.players.values()].map((x) => x.name);
    if (this.phase === 'roles') v.daCount = this.daCount;

    const r = this.r;
    if (p.status === 'active' && this.phase === 'turn') {
      const type = this.screenType(pid);
      if (type === 'leader') v.screen = { type, truth: r.truth, send: r.send };
      else if (type === 'pass') v.screen = { type, received: r.received[pid], pick: this.pending[pid] ?? null };
      else v.screen = {
        type, pick: r.suspicion[pid] ?? null,
        options: (this.decoys[pid] || []).map((id) => ({ id, name: this.name(id) })),
      };
    }
    if (p.status === 'active' && this.phase === 'attack') {
      v.screen = { type: 'attack', received: r.received[pid], pick: r.attack[pid] ?? null };
    }
    if (p.status === 'active' && this.phase === 'vote') {
      v.screen = {
        type: 'vote', pick: r.votes[pid] ?? null,
        options: this.active().filter((x) => x.id !== pid).map((x) => ({ id: x.id, name: x.name })),
      };
    }
    if (this.phase === 'reveal') v.result = r.result;
    if (this.phase === 'voteResult') v.lastBurn = this.lastBurn;
    if (this.phase === 'over') v.winner = this.winner;
    // burned players (spectators) and finished games can see everyone's roles
    if (p.status === 'burned' || this.phase === 'over') v.roles = this.allRoles();
    return v;
  }

  screenView() {
    const r = this.r;
    const v = {
      phase: this.phase, code: this.code, round: this.round, maxRounds: MAX_ROUNDS,
      score: this.score, msLeft: this.msLeft(), daCount: this.daCount,
      players: [...this.players.values()].map((p) => ({
        id: p.id, name: p.name, connected: p.connected, status: p.status,
        role: p.status === 'burned' || this.phase === 'over' ? p.role : undefined,
      })),
    };
    if (this.phase === 'turn') { v.turn = this.turn; v.turns = this.turns; }
    if (this.phase === 'reveal') {
      v.reveal = {
        result: r.result, board: r.board,
        tally: Object.entries(r.tally).filter(([, n]) => n > 0).map(([h, n]) => ({ house: HOUSE_NAMES[h], n })),
      };
    }
    if (this.phase === 'vote') {
      v.votesIn = Object.keys(r.votes).length;
      v.activeCount = this.active().length;
    }
    if (this.phase === 'voteResult') v.lastBurn = this.lastBurn;
    if (this.phase === 'over') { v.winner = this.winner; v.replay = this.replay(); }
    return v;
  }

  allRoles() {
    return [...this.players.values()].map((p) => ({ name: p.name, role: p.role, status: p.status }));
  }

  replay() {
    return this.rounds.map((r) => ({
      n: r.n, truth: HOUSE_NAMES[r.truth], leader: this.name(r.leader), result: r.result,
      hops: r.hops.map((h) => ({
        chain: h.chain, from: this.name(h.from) + (h.leader ? ' (Leader)' : ''),
        received: HOUSE_NAMES[h.received], passed: HOUSE_NAMES[h.passed],
        changed: h.changed, last: !!h.last,
      })),
    }));
  }
}

// Strip anything that could become HTML/script, keep it short.
function cleanName(s) {
  return String(s ?? '')
    .replace(/[<>&"'`\\/]/g, '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 16);
}

module.exports = { Room, HOUSES, cleanName };
