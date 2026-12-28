// Plays every game to the end, twice (Play Again). Answer phases keep their real
// 20–90s limits, so finishing quickly proves rounds close once everyone has acted.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { io } from 'socket.io-client';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
let port, server, log = '';
const socks = [];
const connect = (ns) => { const s = io(`http://localhost:${port}${ns}`, { forceNew: true, transports: ['websocket'] }); socks.push(s); return s; };
const next = (s, event) => new Promise((ok, no) => {
  const t = setTimeout(() => no(new Error(`timed out waiting for ${event}`)), 12000);
  s.once(event, (d) => { clearTimeout(t); ok(d); });
});

// what a phone does on each screen: (socket, my index, my id) => screen handlers
const play = {
  bluff: (s, i) => ({ 'bluff:lie': () => s.emit('bluff:submitLie', { text: `lie ${i}` }), 'bluff:vote': ({ options }) => options.forEach((o) => s.emit('bluff:submitVote', { optionId: o.id })) }),
  fill: (s, i) => ({ 'fill:write': () => s.emit('fill:submit', { text: `ans ${i}` }), 'fill:vote': ({ options }) => options.forEach((o) => s.emit('fill:castVote', { optionId: o.id })) }),
  crorepati: (s, i) => ({ 'kbc:question': () => s.emit('kbc:answer', { choice: i }) }),
  npac: (s) => ({ 'npac:round': ({ letter }) => s.emit('npac:submit', { answers: [letter + 'a'] }) }),
  bhediya: (s, i, id) => ({ 'bhediya:role': () => s.emit('bhediya:submitClue', { text: `c${i}` }), 'bhediya:vote': ({ clues }) => s.emit('bhediya:castVote', { playerId: clues.find((c) => c.playerId !== id).playerId }) }),
  andaaza: (s) => ({ 'andaaza:target': () => s.emit('andaaza:clue', { text: 'hm' }), 'andaaza:guess': () => s.emit('andaaza:guess', { value: 50 }) }),
  nishana: (s, i, id) => ({ 'nishana:clue': ({ giverId, round, n }) => giverId === id && s.emit('nishana:giveClue', { round, n, text: 'zzz' }), 'nishana:pin': ({ round, n }) => s.emit('nishana:place', { round, n, x: 5, y: 5, lock: true }) }),
  doodle: (s, i, id, all) => ({ 'doodle:word': ({ answer }) => all.forEach((p) => p !== s && p.emit('doodle:guess', { text: answer })) }),
  sur: (s, i, id) => ({ 'sur:phase': (p) => { if (p.phase === 'vote') s.emit('sur:castVote', { playerId: p.options.find((o) => o.id !== id).id }); else s.emit('sur:hit', { pad: 0 }); } }),
  hil: (s) => ({ 'hil:start': () => s.emit('hil:tilt', { g: 5 }) }),
  tadka: (s) => ({ 'tadka:cue': ({ id }) => s.emit('tadka:tap', { cueId: id }) }),
  wordcombos: (s) => ({ 'game:start': () => s.emit('player:submitWord', { path: [0, 1, 2] }) }),
};
const SCORELESS = new Set(['wordcombos', 'npac', 'andaaza', 'nishana']); // may legitimately end 0–0

before(async () => {
  port = await new Promise((r) => { const s = createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
  server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: port,
    BLUFF_ROUNDS: 2, BLUFF_REVEAL: 0.1, FILL_ROUNDS: 2, FILL_REVEAL: 0.1, KBC_REVEAL: 0.1, NPAC_ROUNDS: 2, NPAC_REVEAL: 0.1,
    BHEDIYA_ROUNDS: 2, BHEDIYA_REVEAL: 0.1, ANDAAZA_REVEAL: 0.1, NISHANA_REVEAL: 0.1, DOODLE_REVEAL: 0.1, SUR_JAM: 0.3, SUR_SOLO: 0.1,
    TADKA_LEAD: 100, TADKA_SPEED: 0.15, TADKA_CUES: 4, ROUND_SECONDS: 0.5 } });
  server.stderr.on('data', (d) => { log += d; });
  await new Promise((r) => server.stdout.once('data', r));
});
after(() => {
  socks.forEach((s) => s.disconnect());
  const crashed = server.exitCode;
  server.kill();
  assert.equal(crashed, null, 'server crashed');
  assert.equal(log, '', 'server logged errors');
});

describe('full games', { concurrency: true }, () => {
  for (const [game, phone] of Object.entries(play)) {
    test(game, async () => {
      const ns = `/${game}`;
      const h = connect(ns);
      const created = next(h, 'host:created');
      h.emit('host:create');
      const { code } = await created;
      if (game === 'hil') h.on('hil:start', () => h.emit('hil:finish', { success: true, remaining: 2 }));
      const all = [];
      for (let i = 0; i < 3; i++) {
        const s = connect(ns);
        const joined = next(s, 'player:joined');
        s.emit('player:join', { code, name: `P${i}` });
        const { id } = await joined;
        all.push(s);
        for (const [event, fn] of Object.entries(phone(s, i, id, all))) s.on(event, fn);
      }
      for (let round = 0; round < 2; round++) {
        const over = Promise.all([h, ...all].map((s) => next(s, 'game:over')));
        all.forEach((s) => s.emit('player:setReady', { ready: true })); // everyone ready → auto-start
        const { results } = (await over)[0];
        assert.equal(results.length, 3);
        if (!SCORELESS.has(game)) assert.ok(results.some((r) => r.score > 0), 'somebody scored');
        const lobby = Promise.all(all.map((s) => next(s, 'game:lobby')));
        h.emit('host:playAgain');
        await lobby;
      }
    });
  }
});
