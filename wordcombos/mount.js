// ===========================================================================
//  WORD COMBOS — everyone races to trace words in the same letter grid.
//  Flow: COUNTDOWN → PLAY (one timed round) → results with podium + awards.
//  Round logic plugs into the shared GameServer (lobby/rooms/players/sessions).
// ===========================================================================
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { GameServer } from '../shared/lobby.js';
import { generateGrid, evaluateSubmission, analyzeGrid, scoreWord, GRID_SIZE } from './game.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROUND_SECONDS = Number(process.env.ROUND_SECONDS || 90);
const COUNTDOWN_SECONDS = 3;

const newGame = () => ({ phase: 'lobby', grid: null, analysis: null, timer: null, endsAt: 0, finalPayload: null });
const resetPlayer = (p) => { p.words = new Map(); p.combo = 0; p.lastFoundAt = 0; };

export function mountWordCombos(app, io, { basePath = '/wordcombos', port = process.env.PORT || 8080 } = {}) {
  const gs = new GameServer(io, app, {
    basePath,
    port,
    publicDir: join(__dirname, 'public'),
    initRoom: newGame,
    initPlayer: () => ({ words: new Map(), combo: 0, lastFoundAt: 0 }),
    mapPlayer: (p) => ({ wordCount: p.words.size }),
    roomInfo: () => ({ roundSeconds: ROUND_SECONDS }),
    stateForHost: screenOf,
    stateForJoiner: (room, player) => {
      const screen = screenOf(room);
      return screen && { ...screen, resume: { score: player.score, words: [...player.words.keys()] } };
    },
  });

  function screenOf(room) {
    const g = room.game;
    if (g.phase === 'countdown') return { event: 'game:countdown', data: { seconds: COUNTDOWN_SECONDS } };
    if (g.phase === 'play') return { event: 'game:start', data: startPayload(g) };
    if (g.phase === 'results') return { event: 'game:over', data: g.finalPayload };
    return null;
  }

  // time left, not a clock time: phone clocks can be off by several seconds
  const startPayload = (g) => ({
    display: g.grid.display, size: GRID_SIZE, duration: ROUND_SECONDS,
    possibleCount: g.analysis.possibleCount,
    endsIn: Math.max(0, g.endsAt - Date.now()),
  });

  gs.onStart((room, api) => {
    const g = room.game;
    g.grid = generateGrid();
    g.analysis = analyzeGrid(g.grid);
    for (const p of room.players.values()) resetPlayer(p);
    g.phase = 'countdown';
    api.broadcast('game:countdown', { seconds: COUNTDOWN_SECONDS });
    api.broadcastPlayers();
    clearTimeout(g.timer);
    g.timer = api.after(() => startRound(room, api), COUNTDOWN_SECONDS * 1000);
  });

  gs.onReset((room) => {
    clearTimeout(room.game.timer);
    room.game = newGame();
    for (const p of room.players.values()) resetPlayer(p);
  });

  function startRound(room, api) {
    const g = room.game;
    g.phase = 'play';
    g.endsAt = Date.now() + ROUND_SECONDS * 1000;
    api.broadcast('game:start', startPayload(g));
    api.broadcast('leaderboard:update', { players: api.players() });
    g.timer = api.after(() => endGame(room, api), ROUND_SECONDS * 1000);
  }

  function endGame(room, api) {
    const g = room.game;
    room.state = 'results';
    g.phase = 'results';

    const players = [...room.players.values()].filter((p) => !p.spectator);
    // Words only one person found are worth a "unique find" highlight.
    const finders = new Map();
    for (const p of players) for (const w of p.words.keys()) finders.set(w, (finders.get(w) || 0) + 1);

    const results = [...players].sort((a, b) => b.score - a.score || b.words.size - a.words.size).map((p, i) => ({
      rank: i + 1, id: p.id, name: p.name, avatar: p.avatar, score: p.score, wordCount: p.words.size,
      words: [...p.words.entries()]
        .map(([word, points]) => ({ word, points, unique: finders.get(word) === 1 }))
        .sort((a, b) => b.points - a.points || b.word.length - a.word.length),
    }));

    g.finalPayload = {
      results,
      possibleCount: g.analysis.possibleCount,
      bestPossible: g.analysis.best ?? null,
      awards: {
        longestWord: findExtreme(players, (w) => w.length),
        bestWord: findExtreme(players, (w) => scoreWord(w)),
      },
    };
    api.broadcast('game:over', g.finalPayload);
  }

  function findExtreme(players, metric) {
    let best = null;
    for (const p of players) {
      for (const word of p.words.keys()) {
        const value = metric(word);
        if (!best || value > best.value) best = { value, word, name: p.name, avatar: p.avatar, id: p.id };
      }
    }
    return best;
  }

  gs.handle('player:submitWord', (api) => {
    const { room, player, payload, ack } = api;
    const g = room.game;
    if (g.phase !== 'play') return ack({ ok: false, reason: 'notplaying' });
    if (!player || player.spectator) return ack({ ok: false, reason: 'spectator' });

    const result = evaluateSubmission(g.grid, payload.path, player.words);
    if (!result.ok) return ack(result);

    // Combo: rapid consecutive finds build a multiplier.
    const now = Date.now();
    player.combo = now - player.lastFoundAt < 4000 ? player.combo + 1 : 0;
    player.lastFoundAt = now;
    const multiplier = 1 + Math.min(player.combo, 5) * 0.2;
    const points = Math.round(result.points * multiplier);
    player.words.set(result.word, points);
    player.score += points;

    ack({
      ok: true, word: result.word, points, base: result.points,
      combo: player.combo, multiplier: Number(multiplier.toFixed(1)), total: player.score,
    });
    api.broadcast('leaderboard:update', { players: api.players() });
  });

  return gs;
}
