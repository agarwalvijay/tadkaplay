// ===========================================================================
//  DOODLE — Pictionary. Each round one player is the drawer: the engine shows
//  them a secret word from the chosen pack; their strokes stream to the host
//  screen and everyone's phones; the others race to type the right guess.
// ===========================================================================
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { GameServer } from '../shared/lobby.js';
import { PACKS, getPack, listPacks, dealWords } from './packs/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

const MAX_ROUNDS = Number(process.env.DOODLE_ROUNDS || 8);
const DRAW_SECONDS = Number(process.env.DOODLE_DRAW || 75);
const REVEAL_SECONDS = Number(process.env.DOODLE_REVEAL || 6);

const MAX_STROKES = 10000;

const norm = (s) => String(s || '').toLowerCase().trim().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ');
const nameOf = (room, key) => room.players.get(key)?.name ?? '???';
const addScore = (room, key, pts) => { const p = room.players.get(key); if (p) p.score += pts; };

export function mountDoodle(app, io, { port }) {
  const gs = new GameServer(io, app, {
    basePath: '/doodle',
    port,
    minPlayers: 2,
    publicDir: join(__dirname, 'public'),
    initRoom: () => ({ timer: null, cur: null, words: [], order: [], roundIndex: -1 }),
    stateForJoiner: (room, player) => {
      const { screen, cur } = room.game;
      if (!screen) return null;
      if (!cur || cur.phase !== 'draw') return screen;
      return { ...screen, resume: {
        strokes: cur.strokes, guessed: cur.guessed.has(player.id),
        word: player.id === cur.drawerKey ? cur.word : null, // the drawer's secret
      } };
    },
    stateForHost: (room) => {
      const { screen, cur } = room.game;
      return screen && cur?.phase === 'draw' ? { ...screen, resume: { strokes: cur.strokes } } : screen;
    },
  });

  app.get('/doodle/api/packs', (_req, res) => res.json(listPacks()));

  const clearTimer = (room) => { clearTimeout(room.game.timer); room.game.timer = null; };

  const allGuessed = (room, api) => {
    const { drawerKey, guessed } = room.game.cur;
    return api.activePlayers().some((p) => p.id !== drawerKey) && api.everyoneIn(guessed, new Set([drawerKey]));
  };

  function nextRound(room, api) {
    const g = room.game;
    g.roundIndex += 1;
    // skip a turn whose owner has left (unless everybody has — then just wait)
    while (g.roundIndex < g.order.length && api.activePlayers().length && !api.isPresent(g.order[g.roundIndex])) g.roundIndex += 1;
    if (g.roundIndex >= g.order.length) return finish(room, api);
    for (const p of room.players.values()) p.spectator = false;

    const drawerKey = g.order[g.roundIndex];
    const word = g.words[g.roundIndex];
    const answer = word.replace(/\(.*?\)/g, '').trim();
    g.cur = { drawerKey, word, answerNorm: norm(answer), guessed: new Map(), strokes: [], phase: 'draw' };

    const pattern = answer.split(/\s+/).map((w) => '_'.repeat(w.length)).join('   ');
    const roundPayload = {
      round: g.roundIndex + 1, total: g.order.length,
      drawerId: drawerKey, drawerName: nameOf(room, drawerKey),
      pattern, seconds: DRAW_SECONDS,
    };
    g.screen = { event: 'doodle:round', data: roundPayload };
    api.broadcast('doodle:clear');
    api.broadcast('doodle:round', roundPayload);
    const drawerSocket = room.players.get(drawerKey)?.socketId;
    if (drawerSocket) api.toSocket(drawerSocket, 'doodle:word', { word, answer });
    api.broadcastPlayers();
    clearTimer(room);
    room.game.timer = api.after(() => revealRound(room, api), DRAW_SECONDS * 1000);
  }

  function revealRound(room, api) {
    const cur = room.game.cur;
    if (!cur || cur.phase === 'reveal') return;
    clearTimer(room);
    cur.phase = 'reveal';
    const guessers = [...cur.guessed.keys()].map((k) => nameOf(room, k));
    const revealPayload = { word: cur.word, drawer: nameOf(room, cur.drawerKey), guessers, scores: api.players() };
    room.game.screen = { event: 'doodle:reveal', data: revealPayload };
    api.broadcast('doodle:reveal', revealPayload);
    api.broadcastPlayers();
    room.game.timer = api.after(() => nextRound(room, api), REVEAL_SECONDS * 1000);
  }

  function finish(room, api) {
    clearTimer(room);
    room.state = 'results';
    room.game.finalResults = api.players();
    room.game.screen = { event: 'game:over', data: { results: room.game.finalResults } };
    api.broadcast('game:over', { results: room.game.finalResults });
  }

  gs.onStart((room, api) => {
    const pack = getPack(api.payload?.packId) || PACKS[0];
    const active = api.activePlayers().map((p) => p.id);
    const order = api.shuffle(active).slice(0, Math.min(active.length, MAX_ROUNDS));
    let words = dealWords(pack, { count: order.length, maxTier: 3 });
    while (words.length < order.length) words = words.concat(dealWords(pack, { count: order.length, maxTier: 3 }));
    room.game.order = order;
    room.game.words = words.slice(0, order.length);
    room.game.roundIndex = -1;
    nextRound(room, api);
  });

  gs.onReset((room) => { clearTimer(room); room.game.cur = null; room.game.roundIndex = -1; room.game.screen = null; });

  // if the drawer leaves, end the round immediately; if a guesser leaves and
  // everyone remaining has guessed, reveal now.
  gs.onDisconnect((room, player, api) => {
    const cur = room.game.cur;
    if (!cur || cur.phase !== 'draw') return;
    if (player.id === cur.drawerKey) { revealRound(room, api); return; }
    if (allGuessed(room, api)) revealRound(room, api);
  });

  // drawer strokes → relay to everyone else, and keep them so that a rejoiner
  // gets the whole drawing instead of a blank board
  gs.handle('doodle:stroke', (api) => {
    const cur = api.room.game.cur;
    if (!cur || cur.phase !== 'draw' || api.player?.id !== cur.drawerKey) return;
    const { x0, y0, x1, y1, c, w } = api.payload;
    if (![x0, y0, x1, y1].every(Number.isFinite)) return;
    const seg = { x0, y0, x1, y1, c: /^#[0-9a-f]{6}$/i.test(c) ? c : '#1a0b2e', w: Math.min(Math.max(Number(w) || 6, 1), 60) };
    if (cur.strokes.length < MAX_STROKES) cur.strokes.push(seg);
    api.socket.to(api.room.code).emit('doodle:stroke', seg);
  });
  gs.handle('doodle:clear', (api) => {
    const cur = api.room.game.cur;
    if (!cur || cur.phase !== 'draw' || api.player?.id !== cur.drawerKey) return;
    cur.strokes = [];
    api.socket.to(api.room.code).emit('doodle:clear');
  });

  gs.handle('doodle:guess', (api) => {
    const { room, player, payload, ack } = api;
    const cur = room.game.cur;
    if (!cur || cur.phase !== 'draw' || !player || player.spectator) return ack?.({ ok: false });
    if (player.id === cur.drawerKey) return ack?.({ ok: false, reason: 'drawer' });
    if (cur.guessed.has(player.id)) return ack?.({ ok: true, already: true });
    const guess = norm(payload?.text);
    if (!guess) return ack?.({ ok: false });

    if (guess === cur.answerNorm) {
      const order = cur.guessed.size;
      cur.guessed.set(player.id, order);
      const pts = Math.max(150 - order * 30, 60);
      addScore(room, player.id, pts);
      addScore(room, cur.drawerKey, 50); // drawer earns per correct guesser
      ack?.({ ok: true, correct: true, points: pts });
      api.broadcast('doodle:correct', { name: player.name, avatar: player.avatar });
      api.broadcastPlayers();
      if (allGuessed(room, api)) revealRound(room, api);
    } else {
      ack?.({ ok: true, correct: false });
      api.broadcast('doodle:guessFeed', { name: player.name, avatar: player.avatar, text: String(payload.text).slice(0, 40) });
    }
  });

  return gs;
}
