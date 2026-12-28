// ===========================================================================
//  GameServer — shared lobby/room framework for Tadka Play games.
//
//  Handles the boilerplate every party game needs: rooms + join codes, QR/join
//  links, players (join, reconnect, ready, disconnect), the lobby → playing →
//  results lifecycle, and the static/route mounting under a URL prefix +
//  Socket.IO namespace. Each game plugs in its own rounds via hooks and custom
//  socket handlers — it never re-implements the lobby.
//
//    const gs = new GameServer(io, app, { basePath:'/bluff', port, publicDir });
//    gs.onStart((room, api) => { ...run the game... });
//    gs.handle('bluff:submitLie', (api) => { ... });
//
//  SESSIONS. A socket is only a connection; identity lives in the room and is
//  proven with a secret token (player.id is public — everybody sees it). The
//  browser half is public/shared/session.js: it sends {role, code, token} in the
//  Socket.IO handshake, so a returning socket is re-attached *before* any packet
//  it buffered while offline is handled. One identity has one live socket; a
//  newer one replaces the older.
// ===========================================================================
import express from 'express';
import QRCode from 'qrcode';
import os from 'os';
import { randomBytes, randomUUID } from 'crypto';
import { join } from 'path';

export function lanAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal) return i.address;
  }
  return 'localhost';
}

// Build the public base URL from the host's handshake (works on localhost, LAN,
// and behind nginx/tunnels via X-Forwarded-*). PUBLIC_URL overrides.
export function baseUrlFromSocket(socket, port) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '');
  const h = socket.handshake.headers;
  const proto = (h['x-forwarded-proto'] || (socket.handshake.secure ? 'https' : 'http')).split(',')[0].trim();
  let host = (h['x-forwarded-host'] || h.host || '').split(',')[0].trim();
  if (!host || /^(localhost|127\.0\.0\.1|\[?::1\]?)(:\d+)?$/i.test(host)) host = `${lanAddress()}:${port}`;
  return `${proto}://${host}`;
}

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no ambiguous chars
const HOST_GRACE_MS = Number(process.env.HOST_GRACE_MS || 60000); // a brief host disconnect (screen lock) shouldn't kill the room
// A dropped phone still counts as "in the round" this long, so a page refresh or
// wifi blip doesn't end the round without its owner. After that, play moves on.
const PLAYER_GRACE_MS = Number(process.env.PLAYER_GRACE_MS || 4000);

const shuffle = (arr) => {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const newToken = () => randomBytes(18).toString('base64url');
const cleanCode = (c) => String(c || '').toUpperCase().trim();
const cleanName = (n) => (typeof n === 'string' ? n.trim().slice(0, 16) : '');
// avatars are rendered on every other screen, so never pass one through as-is
function cleanAvatar(a) {
  const emoji = isObject(a) && typeof a.emoji === 'string' ? a.emoji.replace(/[\x00-\x7f]/g, '').slice(0, 16) : '';
  const color = isObject(a) && /^#[0-9a-f]{6}$/i.test(a.color) ? a.color : '';
  return { emoji: emoji || '🦊', color: color || '#ff6b6b' };
}

// Run game code without letting one room's bug take down every other room.
function guarded(label, fn) {
  const fail = (err) => console.error(`[${label}]`, err);
  try {
    const out = fn();
    if (out && typeof out.catch === 'function') out.catch(fail);
    return out;
  } catch (err) { fail(err); }
}

export class GameServer {
  constructor(io, app, opts) {
    this.opts = {
      autoStartWhenReady: true,
      minPlayers: 1,
      initRoom: () => ({}),
      initPlayer: () => ({}),
      mapPlayer: () => ({}),
      roomInfo: () => ({}),        // extra fields for the host's room payload
      // current screen for someone (re)joining: { event, data, resume? } | null.
      // `resume` is that viewer's own progress (their answer, vote, …).
      stateForJoiner: () => null,
      stateForHost: () => null,
      onStart: () => {},
      onReset: () => {},           // must stop the game's timers (also runs on close)
      onDisconnect: () => {},      // a player is really gone (grace period is over)
      ...opts,
    };
    this.basePath = opts.basePath;
    this.port = opts.port;
    this.nsp = io.of(opts.basePath);
    this.rooms = new Map();
    this.handlers = {};
    this._wire();
    this._serve(app, opts.publicDir);
  }

  // --- game registration -------------------------------------------------
  onStart(fn) { this.opts.onStart = fn; return this; }
  onReset(fn) { this.opts.onReset = fn; return this; }
  onDisconnect(fn) { this.opts.onDisconnect = fn; return this; }
  handle(event, fn) { this.handlers[event] = fn; return this; }

  // --- helpers a game gets via `api` ------------------------------------
  publicPlayers(room) {
    return [...room.players.values()]
      .filter((p) => !p.spectator)
      .map((p) => ({
        id: p.id, name: p.name, avatar: p.avatar,
        score: p.score, connected: p.connected, ready: p.ready,
        ...this.opts.mapPlayer(p),
      }))
      .sort((a, b) => b.score - a.score);
  }

  broadcastPlayers(room) {
    this.nsp.to(room.code).emit('room:players', { players: this.publicPlayers(room), state: room.state });
  }

  _api(room, extra = {}) {
    // in the round = connected, or dropped only moments ago
    const activePlayers = () => [...room.players.values()].filter((p) => !p.spectator && p.present);
    return {
      room,
      nsp: this.nsp,
      shuffle,
      broadcast: (event, data) => this.nsp.to(room.code).emit(event, data),
      toHost: (event, data) => {
        if (/progress$/i.test(event)) room.progress = { event, data }; // replayed if the host returns
        this.nsp.to(room.hostId).emit(event, data);
      },
      // for high-rate data that is worthless once stale
      toHostVolatile: (event, data) => this.nsp.to(room.hostId).volatile.emit(event, data),
      toSocket: (id, event, data) => this.nsp.to(id).emit(event, data),
      players: () => this.publicPlayers(room),
      activePlayers,
      isPresent: (id) => !!room.players.get(id)?.present,
      // Has every active player acted? Checks *who* acted, not how many: answers
      // from someone who has since left must not stand in for someone still typing.
      everyoneIn: (...acted) => {
        const active = activePlayers();
        return active.length > 0 && active.every((p) => acted.some((c) => c.has(p.id)));
      },
      // setTimeout for phases: inert once the room closes, can't crash the
      // process, and records the deadline so rejoiners see the time truly left.
      after: (fn, ms) => {
        room.phaseEndsAt = Date.now() + ms;
        return setTimeout(() => { if (!room.closed) guarded(`${this.basePath} timer`, fn); }, ms);
      },
      broadcastPlayers: () => this.broadcastPlayers(room),
      setState: (s) => { room.state = s; },
      ...extra,
    };
  }

  _startGame(room, payload) {
    if (room.state !== 'lobby') return;
    const here = [...room.players.values()].filter((p) => !p.spectator && p.connected);
    if (here.length < this.opts.minPlayers) return;
    room.state = 'playing';
    room.progress = null;
    // host config (e.g. selected pack) persists on the room so an auto-start
    // when everyone readies up uses it too, not just the Start button.
    const cfg = { ...room.config, ...payload };
    this.opts.onStart(room, this._api(room, { payload: cfg }));
  }

  // --- sessions ----------------------------------------------------------
  // Is this socket still the live connection for the identity it claims?
  _current(socket) {
    const room = this.rooms.get(socket.data.roomCode);
    if (!room) return {};
    if (socket.data.role === 'host') return room.hostId === socket.id ? { room, isHost: true } : {};
    const player = room.players.get(socket.data.playerKey);
    return player && player.socketId === socket.id ? { room, player } : {};
  }

  _attach(socket, room, role, playerKey = null) {
    socket.data.role = role;
    socket.data.roomCode = room.code;
    socket.data.playerKey = playerKey;
    socket.join(room.code);
  }

  // An older connection for the same identity: tell it, then drop it.
  _replace(oldId, socket) {
    const old = oldId && oldId !== socket.id ? this.nsp.sockets.get(oldId) : null;
    if (!old) return;
    old.emit('session:replaced');
    old.disconnect();
  }

  // The socket is moving on to a different room or role.
  _leave(socket) {
    const { room, player, isHost } = this._current(socket);
    if (socket.data.roomCode) socket.leave(socket.data.roomCode);
    socket.data.role = socket.data.roomCode = socket.data.playerKey = null;
    if (isHost) this._closeRoom(room);
    else if (player) this._playerGone(room, player, 0);
  }

  _closeRoom(room) {
    if (room.closed) return;
    room.closed = true;
    clearTimeout(room.hostGraceTimer);
    for (const p of room.players.values()) clearTimeout(p.graceTimer);
    this.nsp.to(room.code).emit('host:left');
    guarded(`${this.basePath} close`, () => this.opts.onReset(room, this._api(room)));
    this.nsp.in(room.code).socketsLeave(room.code);
    this.rooms.delete(room.code);
  }

  _playerGone(room, player, graceMs) {
    player.connected = false;
    player.socketId = null;
    clearTimeout(player.graceTimer);
    this.broadcastPlayers(room);
    const giveUp = () => {
      if (room.closed || player.connected) return;
      player.present = false;
      // let the game advance if this player was holding up a round
      if (room.state === 'playing') guarded(`${this.basePath} disconnect`, () => this.opts.onDisconnect(room, player, this._api(room)));
    };
    if (graceMs > 0) player.graceTimer = setTimeout(giveUp, graceMs);
    else giveUp();
  }

  async _sendRoom(socket, room, event) {
    const joinUrl = `${baseUrlFromSocket(socket, this.port)}${this.basePath}/play?room=${room.code}`;
    const qr = await QRCode.toDataURL(joinUrl, {
      margin: 1, width: 480, color: { dark: '#1a0b2e', light: '#ffffff' },
    });
    socket.emit(event, {
      code: room.code, token: room.hostToken, joinUrl, qr,
      state: room.state, config: room.config, ...this.opts.roomInfo(room),
    });
  }

  // `resync` marks a replayed screen (vs. a live one) for session.js.
  _sendSnapshot(socket, room, snap) {
    if (!snap) return;
    const data = { ...snap.data, resync: snap.resume || {} };
    if (data.seconds && room.phaseEndsAt) data.seconds = Math.max(1, Math.ceil((room.phaseEndsAt - Date.now()) / 1000));
    socket.emit(snap.event, data);
  }

  async _reclaimHost(socket, { code, token }) {
    const room = this.rooms.get(cleanCode(code));
    if (!room || room.hostToken !== token) { socket.emit('host:reclaimFailed'); return; }
    clearTimeout(room.hostGraceTimer);
    const oldId = room.hostId;
    room.hostId = socket.id;
    this._attach(socket, room, 'host');
    this._replace(oldId, socket);
    await this._sendRoom(socket, room, 'host:reclaimed');
    if (room.closed || room.hostId !== socket.id) return;
    this.broadcastPlayers(room);
    this._sendSnapshot(socket, room, this.opts.stateForHost(room));
    if (room.state === 'playing' && room.progress) socket.emit(room.progress.event, room.progress.data);
  }

  _joinPlayer(socket, { code, name, avatar, token }) {
    const room = this.rooms.get(cleanCode(code));
    if (!room) { socket.emit('player:joinError', { reason: 'nofound' }); return; }
    let player = typeof token === 'string' ? [...room.players.values()].find((p) => p.token === token) : null;
    // double-tapped Join: same socket, same room → same player, not a second one
    if (!player) { const cur = this._current(socket); if (cur.player && cur.room === room) player = cur.player; }
    if (socket.data.roomCode && !(player && player.socketId === socket.id)) this._leave(socket);
    if (room.closed) { socket.emit('player:joinError', { reason: 'nofound' }); return; }

    if (player) {
      clearTimeout(player.graceTimer);
      const oldId = player.socketId;
      player.socketId = socket.id;
      player.connected = player.present = true;
      if (room.state === 'lobby') {
        player.name = cleanName(name) || player.name;
        if (avatar) player.avatar = cleanAvatar(avatar);
      }
      this._replace(oldId, socket);
    } else {
      player = {
        id: randomUUID(), token: newToken(), socketId: socket.id,
        name: cleanName(name) || 'Player', avatar: cleanAvatar(avatar),
        score: 0, connected: true, present: true, ready: false,
        spectator: room.state !== 'lobby', // late joiners watch this round
        ...this.opts.initPlayer(),
      };
      room.players.set(player.id, player);
    }
    this._attach(socket, room, 'player', player.id);

    socket.emit('player:joined', {
      id: player.id, token: player.token, code: room.code,
      name: player.name, avatar: player.avatar,
      state: room.state, spectator: player.spectator, ready: player.ready,
    });
    this._sendSnapshot(socket, room, this.opts.stateForJoiner(room, player));
    this.broadcastPlayers(room);
  }

  // --- wiring ------------------------------------------------------------
  _wire() {
    this.nsp.on('connection', (socket) => {
      socket.data.role = null;       // 'host' | 'player'
      socket.data.roomCode = null;
      socket.data.playerKey = null;

      // Every inbound event: payload is always an object, ack always callable,
      // and a throw is contained. Browsers can send anything.
      const on = (event, fn) => socket.on(event, (...args) => {
        const last = args[args.length - 1];
        const ack = typeof last === 'function' ? last : () => {};
        guarded(`${this.basePath} ${event}`, () => fn(isObject(args[0]) ? args[0] : {}, ack));
      });

      // returning client: re-attach before its buffered packets are handled
      const auth = socket.handshake.auth;
      if (isObject(auth) && auth.code && auth.token) {
        guarded(`${this.basePath} resume`, () => (auth.role === 'host'
          ? this._reclaimHost(socket, auth)
          : this._joinPlayer(socket, auth)));
      }

      on('host:create', async () => {
        this._leave(socket);
        let code;
        do { code = Array.from({ length: 4 }, () => ALPHABET[(Math.random() * ALPHABET.length) | 0]).join(''); }
        while (this.rooms.has(code));

        const room = {
          code, hostId: socket.id, hostToken: newToken(), players: new Map(), state: 'lobby',
          config: {}, progress: null, phaseEndsAt: 0, closed: false, game: this.opts.initRoom(),
        };
        this.rooms.set(code, room);
        this._attach(socket, room, 'host');
        await this._sendRoom(socket, room, 'host:created');
        this.broadcastPlayers(room);
      });

      // host sets pre-game config (e.g. selected pack) — persisted on the room
      on('host:config', (cfg) => {
        const { room, isHost } = this._current(socket);
        if (isHost && typeof cfg.packId === 'string') room.config.packId = cfg.packId.slice(0, 40);
      });

      on('host:start', (payload) => {
        const { room, isHost } = this._current(socket);
        if (isHost) this._startGame(room, payload);
      });

      on('host:playAgain', () => {
        const { room, isHost } = this._current(socket);
        if (!isHost) return;
        room.state = 'lobby';
        for (const p of room.players.values()) { p.score = 0; p.ready = false; p.spectator = false; }
        this.opts.onReset(room, this._api(room));
        this.nsp.to(room.code).emit('game:lobby');
        this.broadcastPlayers(room);
      });

      on('player:join', (msg) => this._joinPlayer(socket, msg));

      on('player:setReady', ({ ready }) => {
        const { room, player } = this._current(socket);
        if (!player) return;
        player.ready = !!ready;
        this.broadcastPlayers(room);
        if (this.opts.autoStartWhenReady && room.state === 'lobby') {
          const here = [...room.players.values()].filter((p) => !p.spectator && p.connected);
          if (here.every((p) => p.ready)) this._startGame(room);
        }
      });

      // game-specific events
      for (const [event, fn] of Object.entries(this.handlers)) {
        on(event, (payload, ack) => {
          const { room, player, isHost } = this._current(socket);
          if (!room) return ack({ ok: false, reason: 'noroom' });
          return fn(this._api(room, { socket, player, payload, ack, role: socket.data.role, isHost: !!isHost }));
        });
      }

      socket.on('disconnect', () => {
        // a replaced socket is no longer current, so its late disconnect is ignored
        const { room, player, isHost } = this._current(socket);
        if (isHost) {
          // don't kill the room immediately — give the host time to reconnect
          // (timers keep running server-side so the game continues meanwhile)
          clearTimeout(room.hostGraceTimer);
          room.hostGraceTimer = setTimeout(() => this._closeRoom(room), HOST_GRACE_MS);
        } else if (player) {
          this._playerGone(room, player, PLAYER_GRACE_MS);
        }
      });
    });
  }

  _serve(app, publicDir) {
    const bp = this.basePath;
    app.get(bp, (_q, r) => r.redirect(`${bp}/host`));
    app.get(`${bp}/`, (_q, r) => r.redirect(`${bp}/host`));
    app.get(`${bp}/play`, (_q, r) => r.sendFile(join(publicDir, 'player.html')));
    app.get(`${bp}/host`, (_q, r) => r.sendFile(join(publicDir, 'host.html')));
    app.use(bp, express.static(publicDir));
  }
}
