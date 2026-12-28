// Session layer tests: real server, real sockets. Every test has its own room,
// so they all run concurrently against one server.   npm test
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { io } from 'socket.io-client';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const GRACE = 500, HOST_GRACE = 900;
let port, server, log = '';
const socks = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const connect = (ns, auth) => {
  const s = io(`http://localhost:${port}${ns}`, { forceNew: true, transports: ['websocket'], reconnectionDelay: 60, auth: (cb) => cb(auth?.() || {}) });
  s.seen = [];
  s.onAny((event, data) => s.seen.push({ event, data }));
  socks.push(s);
  return s;
};
// next (or already received) event matching a condition
async function got(s, event, ok = () => true, ms = 6000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) {
    const hit = s.seen.find((x) => x.event === event && ok(x.data));
    if (hit) return hit.data;
  }
  throw new Error(`timed out waiting for ${event}`);
}
const ask = (s, event, payload) => s.timeout(4000).emitWithAck(event, payload);

async function host(ns) {
  const h = connect(ns, () => h.me && { role: 'host', ...h.me });
  h.emit('host:create');
  const { code, token } = await got(h, 'host:created');
  h.me = { code, token };
  return h;
}
async function player(ns, code, name) {
  const p = connect(ns, () => p.me && { role: 'player', code, token: p.me.token });
  p.emit('player:join', { code, name });
  p.me = await got(p, 'player:joined');
  return p;
}
async function party(ns, n) {
  const h = await host(ns);
  const ps = await Promise.all(Array.from({ length: n }, (_, i) => player(ns, h.me.code, `P${i}`)));
  return { h, ps, code: h.me.code };
}
// a page refresh: brand-new socket carrying the stored credentials
const refresh = (ns, s, role = 'player') => connect(ns, () => ({ role, code: s.me.code, token: s.me.token }));

before(async () => {
  port = await new Promise((r) => { const s = createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
  server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: port, PLAYER_GRACE_MS: GRACE, HOST_GRACE_MS: HOST_GRACE, BHEDIYA_CLUE: 1, BHEDIYA_VOTE: 1, BHEDIYA_REVEAL: 1 } });
  server.stderr.on('data', (d) => { log += d; });
  await new Promise((r) => server.stdout.once('data', r));
});
after(() => { socks.forEach((s) => s.disconnect()); server.kill(); });

describe('sessions', { concurrency: true }, () => {
  test('junk packets cannot crash the server', async () => {
    const { h, ps: [p], code } = await party('/bluff', 1);
    for (const s of [connect('/bluff'), h, p]) {
      for (const e of ['player:join', 'player:setReady', 'host:config', 'host:start', 'bluff:submitLie', 'bluff:submitVote']) {
        for (const junk of [undefined, null, 7, 'x', [], { name: 5, code: {} }]) s.emit(e, junk);
      }
    }
    await sleep(200);
    assert.equal(server.exitCode, null);
    assert.ok((await player('/bluff', code, 'Q')).me.id);
  });

  test('every phone dropping mid-round does not crash bhediya', async () => {
    const { h, ps } = await party('/bhediya', 3);
    h.emit('host:start', {});
    await got(ps[0], 'bhediya:role');
    ps.forEach((p) => p.disconnect());
    await got(h, 'bhediya:clue', (d) => d.round === 2, 9000);
    assert.equal(server.exitCode, null);
    assert.doesNotMatch(log, /bhediya timer/);
  });

  test('a refresh keeps the same player; the old socket cannot mark it away', async () => {
    const { h, ps: [p] } = await party('/bluff', 1);
    const p2 = refresh('/bluff', p);
    assert.equal((await got(p2, 'player:joined')).id, p.me.id);
    await got(p, 'session:replaced');
    await sleep(GRACE + 200);
    const { players } = h.seen.filter((x) => x.event === 'room:players').at(-1).data;
    assert.deepEqual(players.map((x) => [x.id, x.connected]), [[p.me.id, true]]);
  });

  test('the host can refresh: same room, chosen pack, current screen, players kept', async () => {
    const { h, ps: [p], code } = await party('/bluff', 1);
    h.emit('host:config', { packId: 'word-nerd' });
    h.emit('host:start', {});
    await got(p, 'bluff:lie');
    h.disconnect();
    const h2 = refresh('/bluff', h, 'host');
    const back = await got(h2, 'host:reclaimed');
    assert.equal(back.code, code);
    assert.match(back.qr, /^data:image/);
    assert.equal(back.config.packId, 'word-nerd');
    await got(h2, 'bluff:lie', (d) => d.resync);
    await sleep(HOST_GRACE + 200);
    assert.ok(!p.seen.some((x) => x.event === 'host:left'));
  });

  test('knowing the room code or a public id is not enough to take over', async () => {
    const { h, ps: [p, q], code } = await party('/bluff', 2);
    const evil = connect('/bluff', () => ({ role: 'host', code, token: p.me.id }));
    await got(evil, 'host:reclaimFailed');
    const fake = connect('/bluff', () => ({ role: 'player', code, token: p.me.id }));
    assert.notEqual((await got(fake, 'player:joined')).id, p.me.id);
    q.emit('host:start', {});
    await sleep(150);
    assert.ok(!q.seen.some((x) => x.event === 'bluff:lie'));
    const pub = h.seen.filter((x) => x.event === 'room:players').at(-1).data;
    assert.doesNotMatch(JSON.stringify(pub), new RegExp(p.me.token));
  });

  test('an answer sent while offline is delivered on reconnect', async () => {
    const { h, ps: [p] } = await party('/bluff', 2);
    h.emit('host:start', {});
    await got(p, 'bluff:lie');
    p.io.engine.close();
    await sleep(20);
    assert.equal(p.connected, false);
    assert.equal((await ask(p, 'bluff:submitLie', { text: 'my lie' })).ok, true);
  });

  test('someone leaving after answering does not close the round on others', async () => {
    const { h, ps: [a, b, c] } = await party('/bluff', 3);
    h.emit('host:start', {});
    await got(c, 'bluff:lie');
    await ask(a, 'bluff:submitLie', { text: 'one' });
    await ask(b, 'bluff:submitLie', { text: 'two' });
    a.disconnect();
    await sleep(GRACE + 250);
    assert.ok(!c.seen.some((x) => x.event === 'bluff:vote'));
    await ask(c, 'bluff:submitLie', { text: 'three' });
    await got(c, 'bluff:vote');
  });

  test('a blip does not end the round, but really leaving does', async () => {
    const { h, ps: [a, b] } = await party('/bluff', 2);
    h.emit('host:start', {});
    await got(b, 'bluff:lie');
    await ask(a, 'bluff:submitLie', { text: 'one' });
    b.disconnect();
    const b2 = refresh('/bluff', b);
    const again = await got(b2, 'bluff:lie');
    assert.ok(again.resync && again.seconds <= 45);
    await sleep(GRACE + 200);
    assert.ok(!a.seen.some((x) => x.event === 'bluff:vote'));
    b2.disconnect();
    await got(a, 'bluff:vote', undefined, GRACE + 1500);
  });

  test('a rejoiner gets their own earlier answer back, and nobody else’s', async () => {
    const { h, ps: [a, b] } = await party('/bluff', 2);
    h.emit('host:start', {});
    await got(a, 'bluff:lie');
    await ask(a, 'bluff:submitLie', { text: 'secret' });
    assert.equal((await got(refresh('/bluff', a), 'bluff:lie')).resync.lie, 'secret');
    assert.equal((await got(refresh('/bluff', b), 'bluff:lie')).resync.lie, null);
  });

  test('word combos: a rejoiner keeps playing with their score', async () => {
    const { h, ps: [p] } = await party('/wordcombos', 1);
    h.emit('host:start');
    await got(p, 'game:start');
    const p2 = refresh('/wordcombos', p);
    assert.equal((await got(p2, 'player:joined')).spectator, false);
    const { resync, endsIn } = await got(p2, 'game:start');
    assert.deepEqual(resync, { score: 0, words: [] });
    assert.ok(endsIn > 60000 && endsIn <= 90000);
    assert.notEqual((await ask(p2, 'player:submitWord', { path: [0, 1, 2] })).reason, 'spectator');
  });

  test('doodle: the artist gets word and drawing back; guessers never get the word', async () => {
    const { h, ps } = await party('/doodle', 2);
    h.emit('host:start', {});
    const { drawerId } = await got(h, 'doodle:round');
    const artist = ps.find((p) => p.me.id === drawerId), other = ps.find((p) => p !== artist);
    const { word } = await got(artist, 'doodle:word');
    artist.emit('doodle:stroke', { x0: 0, y0: 0, x1: 1, y1: 1, c: '#ff0000', w: 6 });
    await got(other, 'doodle:stroke');
    const mine = (await got(refresh('/doodle', artist), 'doodle:round')).resync;
    const theirs = (await got(refresh('/doodle', other), 'doodle:round')).resync;
    assert.equal(mine.word, word);
    assert.equal(theirs.word, null);
    assert.equal(theirs.strokes.length, 1);
  });

  test('double-tapping Join makes one player; joining elsewhere leaves the first room', async () => {
    const h = await host('/bluff'), h2 = await host('/bluff');
    const p = connect('/bluff');
    p.emit('player:join', { code: h.me.code, name: 'A' });
    p.emit('player:join', { code: h.me.code, name: 'A' });
    await got(p, 'player:joined');
    await sleep(100);
    assert.equal(h.seen.filter((x) => x.event === 'room:players').at(-1).data.players.length, 1);
    p.emit('player:join', { code: h2.me.code, name: 'A' });
    await got(h, 'room:players', (d) => d.players[0]?.connected === false);
    p.seen.length = 0;
    h.emit('host:start', {});
    h.emit('host:playAgain');
    await sleep(150);
    assert.ok(!p.seen.some((x) => x.event === 'game:lobby'));
  });

  test('host gone for good: players are told and the room is freed', async () => {
    const { h, ps: [p], code } = await party('/bluff', 1);
    h.disconnect();
    await got(p, 'host:left', undefined, HOST_GRACE + 1500);
    const late = connect('/bluff');
    late.emit('player:join', { code });
    await got(late, 'player:joinError');
  });

  test('hostile avatars are neutralised', async () => {
    const h = await host('/bluff');
    connect('/bluff').emit('player:join', { code: h.me.code, avatar: { emoji: '<img src=x>', color: 'red"><script>' } });
    const { players } = await got(h, 'room:players', (d) => d.players.length === 1);
    assert.deepEqual(players[0].avatar, { emoji: '🦊', color: '#ff6b6b' });
  });

  test('no game starts below its minimum number of players', async () => {
    const { ps: [p] } = await party('/bhediya', 1);
    p.emit('player:setReady', { ready: true });
    await sleep(200);
    assert.ok(!p.seen.some((x) => x.event === 'bhediya:role'));
  });
});
