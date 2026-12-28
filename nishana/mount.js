// ===========================================================================
//  NISHANA — the clue-giver secretly sees one tile on a board and gives a
//  one-word clue; everyone pins a tile. The pins are shown, then a second clue
//  (up to two words) and a second pin. Closer = more points; the clue-giver
//  scores the average of what the others scored.
//    phases: clue 1 → pin 1 → clue 2 → pin 2 → reveal
// ===========================================================================
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { GameServer } from '../shared/lobby.js';
import { SIZES, ringsApart } from './public/board.js';
import { PACKS, getPack, listPacks, dealRounds, clueProblem } from './packs/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

const CLUE_SECONDS = Number(process.env.NISHANA_CLUE || 45);
const PIN_SECONDS = Number(process.env.NISHANA_PIN || 30);
const REVEAL_SECONDS = Number(process.env.NISHANA_REVEAL || 11);
const POINTS = [5, 3, 1]; // by rings away from the target
const MAX_WORDS = { 1: 1, 2: 2 };

export function mountNishana(app, io, { port }) {
  const gs = new GameServer(io, app, {
    basePath: '/nishana',
    port,
    minPlayers: 3,
    publicDir: join(__dirname, 'public'),
    initRoom: () => ({ timer: null, cur: null, rounds: [], order: [], roundIndex: -1, screen: null }),
    stateForJoiner: (room, player) => {
      const { screen, cur } = room.game;
      if (!screen || !cur || room.state !== 'playing') return screen;
      const resume = { spectator: player.spectator };
      if (player.id === cur.giverId) resume.secret = { target: cur.target, label: cur.label };
      if (cur.phase === 'pin') {
        resume.pick = cur.pins[cur.n].get(player.id) ?? null;
        resume.locked = cur.locked.has(player.id);
      }
      return { ...screen, resume };
    },
    stateForHost: (room) => room.game.screen,
  });

  app.get('/nishana/api/packs', (_req, res) => res.json(listPacks()));

  const clearTimer = (room) => { clearTimeout(room.game.timer); room.game.timer = null; };

  function setPhase(room, api, event, data, ms, next) {
    clearTimer(room);
    room.game.screen = { event, data };
    api.broadcast(event, data);
    room.game.timer = api.after(next, ms);
  }

  // what every screen in a round needs
  const common = (room) => {
    const { cur, order, roundIndex } = room.game;
    return {
      round: roundIndex + 1, total: order.length, board: cur.board, n: cur.n, clues: cur.clues,
      giverId: cur.giverId, giverName: room.players.get(cur.giverId)?.name ?? '???',
    };
  };
  const pinList = (room, n) => [...room.game.cur.pins[n]].map(([id, tile]) => {
    const p = room.players.get(id);
    return { id, n, ...tile, name: p?.name, avatar: p?.avatar };
  });
  const guessers = (room, api) => api.activePlayers().filter((p) => p.id !== room.game.cur.giverId);
  const everyoneLocked = (room, api) => api.everyoneIn(room.game.cur.locked, new Set([room.game.cur.giverId]));

  function nextRound(room, api) {
    const g = room.game;
    g.roundIndex += 1;
    // skip a turn whose owner has left (unless everybody has — then just wait)
    while (g.roundIndex < g.order.length && api.activePlayers().length && !api.isPresent(g.order[g.roundIndex])) g.roundIndex += 1;
    if (g.roundIndex >= g.order.length) return finish(room, api);
    for (const p of room.players.values()) p.spectator = false;

    g.cur = {
      ...g.rounds[g.roundIndex], giverId: g.order[g.roundIndex],
      n: 1, phase: 'clue', clues: [], pins: { 1: new Map(), 2: new Map() }, locked: new Set(),
    };
    askClue(room, api);
    // only the clue-giver's own phone is told where the target is
    const socketId = room.players.get(g.cur.giverId)?.socketId;
    if (socketId) api.toSocket(socketId, 'nishana:secret', { target: g.cur.target, label: g.cur.label });
    api.broadcastPlayers();
  }

  function askClue(room, api) {
    const { cur } = room.game;
    cur.phase = 'clue';
    setPhase(room, api, 'nishana:clue',
      { ...common(room), maxWords: MAX_WORDS[cur.n], pins: cur.n === 2 ? pinList(room, 1) : [], seconds: CLUE_SECONDS },
      CLUE_SECONDS * 1000, () => reveal(room, api)); // no clue in time → score what's there
  }

  function askPins(room, api) {
    const { cur } = room.game;
    cur.phase = 'pin';
    cur.locked = new Set();
    setPhase(room, api, 'nishana:pin',
      { ...common(room), pins: cur.n === 2 ? pinList(room, 1) : [], seconds: PIN_SECONDS },
      PIN_SECONDS * 1000, () => pinsDone(room, api));
    sendProgress(room, api);
  }
  const sendProgress = (room, api) =>
    api.toHost('nishana:progress', { done: room.game.cur.locked.size, total: guessers(room, api).length });

  function pinsDone(room, api) {
    const { cur } = room.game;
    if (cur.phase !== 'pin') return;
    if (cur.n === 2 || !api.isPresent(cur.giverId)) return reveal(room, api);
    cur.n = 2;
    askClue(room, api);
  }

  function reveal(room, api) {
    const { cur } = room.game;
    if (!cur || cur.phase === 'reveal') return;
    cur.phase = 'reveal';

    const pins = [...pinList(room, 1), ...pinList(room, 2)]
      .map((p) => ({ ...p, points: POINTS[ringsApart(p, cur.target)] ?? 0 }));
    const gained = {};
    for (const p of pins) gained[p.id] = (gained[p.id] || 0) + p.points;
    const earned = Object.values(gained);
    gained[cur.giverId] = earned.length ? Math.round(earned.reduce((a, b) => a + b, 0) / earned.length) : 0;
    for (const [id, pts] of Object.entries(gained)) { const p = room.players.get(id); if (p) p.score += pts; }

    setPhase(room, api, 'nishana:reveal',
      { ...common(room), target: cur.target, label: cur.label, pins, gained, scores: api.players() },
      REVEAL_SECONDS * 1000, () => nextRound(room, api));
    api.broadcastPlayers();
  }

  function finish(room, api) {
    clearTimer(room);
    room.state = 'results';
    const results = api.players();
    room.game.cur = null;
    room.game.screen = { event: 'game:over', data: { results } };
    api.broadcast('game:over', { results });
  }

  gs.onStart((room, api) => {
    const g = room.game;
    const pack = getPack(api.payload?.packId) || PACKS[0];
    const ids = api.shuffle(api.activePlayers().map((p) => p.id));
    // everyone gives clues equally often; small groups go round twice
    g.order = ids.length <= 4 ? [...ids, ...ids] : ids;
    g.rounds = dealRounds(pack, g.order.length, api.shuffle);
    g.roundIndex = -1;
    nextRound(room, api);
  });

  gs.onReset((room) => { clearTimer(room); Object.assign(room.game, { cur: null, roundIndex: -1, screen: null }); });

  gs.onDisconnect((room, player, api) => {
    const { cur } = room.game;
    if (!cur) return;
    if (cur.phase === 'clue' && player.id === cur.giverId) return reveal(room, api);
    if (cur.phase === 'pin') {
      sendProgress(room, api);
      if (everyoneLocked(room, api)) pinsDone(room, api);
    }
  });

  // `round` and `n` say which question this answers, so one that was held up by
  // a bad connection can't be counted for a later one.
  const isFor = (room, { round, n }) => round === room.game.roundIndex + 1 && n === room.game.cur.n;

  gs.handle('nishana:giveClue', ({ room, player, payload, ack, ...api }) => {
    const { cur } = room.game;
    if (!cur || cur.phase !== 'clue' || player?.id !== cur.giverId || !isFor(room, payload)) return ack({ ok: false });
    const text = String(payload.text || '').trim().replace(/\s+/g, ' ').slice(0, 30);
    const problem = clueProblem(text, MAX_WORDS[cur.n], cur.banned);
    if (problem) return ack({ ok: false, problem });
    cur.clues = [...cur.clues, text];
    ack({ ok: true });
    askPins(room, api);
  });

  // Tapping a tile saves it (so running out of time still counts); lock = done.
  gs.handle('nishana:place', ({ room, player, payload, ack, ...api }) => {
    const { cur } = room.game;
    if (!cur || cur.phase !== 'pin' || !player || player.spectator || player.id === cur.giverId) return ack({ ok: false });
    if (!isFor(room, payload) || cur.locked.has(player.id)) return ack({ ok: false });
    const { x, y } = payload, size = SIZES[cur.board.type];
    if (![x, y].every((v) => Number.isInteger(v) && v >= 0 && v < size)) return ack({ ok: false });
    cur.pins[cur.n].set(player.id, { x, y });
    if (payload.lock) cur.locked.add(player.id);
    ack({ ok: true });
    if (!payload.lock) return;
    sendProgress(room, api);
    if (everyoneLocked(room, api)) pinsDone(room, api);
  });

  return gs;
}
