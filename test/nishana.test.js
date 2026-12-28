// Nishana's own rules: fair clues, secrecy, scoring, and rejoining mid-round.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { io } from 'socket.io-client';
import { mountNishana } from '../nishana/mount.js';
import { PACKS, clueProblem, dealRounds, getPack } from '../nishana/packs/index.js';
import { SIZES, ringsApart } from '../nishana/public/board.js';

test('clue rules', () => {
  assert.equal(clueProblem('Shaadi', 1, []), null);
  assert.equal(clueProblem('शादी', 1, []), null);
  assert.match(clueProblem('two words', 1, []), /one word/);
  assert.match(clueProblem('one two three', 2, []), /2 words/);
  assert.match(clueProblem(' !! ', 1, []), /Type/);
  assert.match(clueProblem('JAIPURI!', 1, ['Jaipur']), /gives it away/);
  assert.match(clueProblem('Goa', 1, ['Goa']), /gives it away/);
  assert.equal(clueProblem('goat', 1, ['Goa']), null);
});

test('every board deals valid rounds', () => {
  const keep = (a) => a.slice();
  for (const pack of PACKS) {
    for (const r of dealRounds(pack, 70, keep)) {
      const size = SIZES[r.board.type];
      assert.ok([r.target.x, r.target.y].every((v) => Number.isInteger(v) && v >= 0 && v < size), `${pack.id} ${r.label}`);
      if (r.board.type === 'axes') assert.ok(r.board.x.length === 2 && r.board.y.length === 2 && r.board.topic);
      assert.equal(r.board.target, undefined); // the board is public, the target is not
    }
  }
  assert.equal(new Set(dealRounds(getPack('india'), 64, keep).map((r) => r.label)).size, 64, 'no repeats');
});

describe('a round', () => {
  let http, server, url;
  const socks = [];
  const connect = (auth = {}) => {
    const s = io(url, { forceNew: true, transports: ['websocket'], auth });
    s.seen = [];
    s.onAny((event, data) => s.seen.push({ event, data }));
    socks.push(s);
    return s;
  };
  const got = async (s, event, ok = () => true) => {
    for (const end = Date.now() + 5000; Date.now() < end; await new Promise((r) => setTimeout(r, 5))) {
      const hit = s.seen.find((x) => x.event === event && ok(x.data));
      if (hit) return hit.data;
    }
    throw new Error(`timed out waiting for ${event}`);
  };
  const ask = (s, event, data) => s.timeout(3000).emitWithAck(event, data);

  before(async () => {
    const app = express();
    http = createServer(app);
    server = new Server(http);
    mountNishana(app, server, { port: 0 });
    await new Promise((r) => http.listen(0, r));
    url = `http://localhost:${http.address().port}/nishana`;
  });
  after(() => { socks.forEach((s) => s.disconnect()); server.close(); setTimeout(() => process.exit(), 200).unref(); });

  test('stays secret, scores by distance, and survives a refresh', async () => {
    const h = connect();
    h.emit('host:create');
    const { code } = await got(h, 'host:created');
    const ps = await Promise.all([0, 1, 2].map(async (i) => {
      const s = connect();
      s.emit('player:join', { code, name: `P${i}` });
      s.me = await got(s, 'player:joined');
      return s;
    }));
    h.emit('host:start', { packId: 'rang' });
    const { giverId, round, board } = await got(h, 'nishana:clue');
    assert.equal(board.type, 'rang');
    const giver = ps.find((p) => p.me.id === giverId);
    const [a, b] = ps.filter((p) => p !== giver);
    const { target } = await got(giver, 'nishana:secret');

    assert.match((await ask(giver, 'nishana:giveClue', { round, n: 1, text: 'pink' })).problem, /gives it away/);
    assert.equal((await ask(a, 'nishana:giveClue', { round, n: 1, text: 'hi' })).ok, false, 'only the giver');
    assert.equal((await ask(giver, 'nishana:giveClue', { round, n: 1, text: 'haldi' })).ok, true);
    await got(a, 'nishana:pin');

    const off = (d) => ({ x: target.x + (target.x > 5 ? -d : d), y: target.y });
    const place = (s, n, tile, lock = true) => ask(s, 'nishana:place', { round, n, ...tile, lock });
    assert.equal((await place(giver, 1, target)).ok, false, 'the giver cannot guess');
    assert.equal((await place(a, 2, target)).ok, false, 'wrong pin number');
    assert.equal((await place(a, 1, { x: 99, y: 0 })).ok, false, 'off the board');
    assert.equal((await place(a, 1, off(1), false)).ok, true);

    // refresh with a tile tapped but not locked
    const a2 = connect({ role: 'player', code, token: a.me.token });
    const back = await got(a2, 'nishana:pin');
    assert.deepEqual(back.resync, { spectator: false, pick: off(1), locked: false });

    assert.equal((await place(a2, 1, off(1))).ok, true);
    assert.equal((await place(a2, 1, target)).ok, false, 'no changes after locking');
    for (const s of [a, a2, b, h]) {
      const all = JSON.stringify(s.seen);
      assert.ok(!all.includes('"target"') && !all.includes('"secret"'), 'target leaked');
      assert.ok(!s.seen.some((e) => e.data?.pins?.length), 'pins leaked early');
    }
    await place(b, 1, off(3));

    const clue2 = await got(giver, 'nishana:clue', (d) => d.n === 2);
    assert.equal(clue2.pins.length, 2);
    await ask(giver, 'nishana:giveClue', { round, n: 2, text: 'turmeric milk' });
    await got(b, 'nishana:pin', (d) => d.n === 2);
    await Promise.all([place(a2, 2, target), place(b, 2, off(2))]);

    const end = await got(h, 'nishana:reveal');
    assert.equal(ringsApart(off(3), target), 3);
    assert.deepEqual(end.gained, { [a.me.id]: 3 + 5, [b.me.id]: 0 + 1, [giverId]: 5 }); // giver: average of 8 and 1
    assert.deepEqual(end.target, target);
    assert.equal(end.scores[0].score, 8);
  });
});
