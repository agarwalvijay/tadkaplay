// ===========================================================================
//  Browser half of the session layer (server half: shared/lobby.js).
//
//  Credentials go in the Socket.IO handshake on every (re)connect, so the server
//  knows who we are before it handles anything we buffered while offline.
//    player → localStorage   (survives a closed tab / a re-scanned QR code)
//    host   → sessionStorage (survives a refresh; a new tab is a new party)
//
//  onScreen(event, show, onRepeat?) is for events that draw a whole screen. After
//  a reconnect the server replays the current one; if it's already showing we
//  must NOT redraw it (that wiped half-typed answers), so onRepeat runs instead.
// ===========================================================================
const store = {
  get(area, key) { try { return JSON.parse(area.getItem(key) || 'null') || {}; } catch { return {}; } },
  set(area, key, val) { try { area.setItem(key, JSON.stringify(val)); } catch { /* private mode */ } },
  del(area, key) { try { area.removeItem(key); } catch { /* ignore */ } },
};

// ---- connection notice ----------------------------------------------------
let bar = null;
function notice(text) {
  if (!text) { bar?.remove(); bar = null; return; }
  if (!bar) {
    bar = document.createElement('div');
    bar.setAttribute('role', 'status');
    bar.style.cssText = 'position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:9999;max-width:90vw;'
      + 'padding:10px 18px;border-radius:999px;background:rgba(20,8,36,.94);color:#fff;font-weight:700;'
      + 'font-size:15px;text-align:center;box-shadow:0 6px 24px rgba(0,0,0,.45)';
    document.body.appendChild(bar);
  }
  bar.textContent = text;
}

function connect(ns, auth) {
  const socket = window.io(ns, { auth: (cb) => cb(auth()), reconnectionDelay: 500, reconnectionDelayMax: 3000 });
  let timer = null;
  let replaced = false;
  socket.on('connect', () => { clearTimeout(timer); if (!replaced) notice(''); });
  socket.on('disconnect', () => {
    clearTimeout(timer);
    if (!replaced) timer = setTimeout(() => notice('📡 Reconnecting…'), 1000);
  });
  socket.on('session:replaced', () => { replaced = true; notice('This game is open in another tab — carry on there.'); });
  // a phone waking up may hold a dead connection it hasn't noticed yet
  const wake = () => {
    if (document.visibilityState !== 'visible' || replaced) return;
    if (socket.connected) socket.volatile.emit('wake'); // makes the client check for a missed heartbeat
    else socket.connect();
  };
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', wake);
  return socket;
}

function screenTracker(socket) {
  let current = null;
  const keyOf = (event, { resync, seconds, endsIn, ...rest }) => event + JSON.stringify(rest);
  return {
    get showing() { return current !== null; },
    clear() { current = null; },
    onScreen(event, show, onRepeat) {
      socket.on(event, (data = {}) => {
        const key = keyOf(event, data);
        if (data.resync && key === current) { onRepeat?.(data); return; }
        current = key;
        show(data);
      });
    },
  };
}

// ---- phones ---------------------------------------------------------------
//  onLost(message): the room is gone — go back to the join screen.
export function playerSession(ns, { onLost }) {
  const key = `tadka_player:${ns}`;
  const saved = store.get(localStorage, key); // { code, token, name, avatar }
  const urlCode = (new URLSearchParams(location.search).get('room') || '').toUpperCase();
  // resume only the room we were actually in; a new QR code gets the join form
  let me = saved.token && saved.code && saved.code === urlCode ? saved : null;

  const socket = connect(ns, () => (me
    ? { role: 'player', code: me.code, token: me.token, name: me.name, avatar: me.avatar } : {}));
  const screens = screenTracker(socket);

  const lost = (message) => {
    me = null;
    screens.clear();
    const { name, avatar } = store.get(localStorage, key);
    store.set(localStorage, key, { name, avatar });
    store.del(localStorage, 'tadka_session');
    onLost(message);
  };
  socket.on('player:joined', ({ code, token, name, avatar, state }) => {
    me = { code, token, name, avatar };
    if (state === 'lobby') screens.clear();
    store.set(localStorage, key, me);
    store.set(localStorage, 'tadka_session', { game: ns, code, name, at: Date.now() }); // hub's rejoin banner
    // keep ?room= in the address bar so a refresh resumes even if the code was typed
    const url = new URL(location.href);
    if (url.searchParams.get('room') !== code) { url.searchParams.set('room', code); history.replaceState(null, '', url); }
  });
  socket.on('player:joinError', () => lost(me ? 'That game has ended — join a new one!' : 'Room not found — check the code.'));
  socket.on('host:left', () => lost('The host left, so that game is over.'));
  socket.on('session:replaced', () => { me = null; });
  socket.on('game:lobby', () => screens.clear());

  return {
    socket,
    saved,
    onScreen: screens.onScreen,
    join({ code, name, avatar }) {
      const last = store.get(localStorage, key);
      socket.emit('player:join', { code, name, avatar, token: last.code === code ? last.token : undefined });
    },
    // on (re)join: waiting room, unless a game screen is up (the server refreshes it)
    atLobby: (state) => state === 'lobby' || !screens.showing,
  };
}

// ---- the big screen -------------------------------------------------------
//  onRoom(info, resumed): draw the lobby for this room — once per page load.
export function hostSession(ns, { onRoom }) {
  const key = `tadka_host:${ns}`;
  const saved = store.get(sessionStorage, key);
  let me = saved.token ? saved : null;
  let drawn = null;
  let config = {};

  const socket = connect(ns, () => (me ? { role: 'host', code: me.code, token: me.token } : {}));
  const screens = screenTracker(socket);

  const enter = (info, resumed) => {
    me = { code: info.code, token: info.token };
    config = info.config || {};
    store.set(sessionStorage, key, me);
    if (drawn !== info.code) { drawn = info.code; onRoom(info, resumed); }
  };
  socket.on('host:created', (info) => enter(info, false));
  socket.on('host:reclaimed', (info) => {
    enter(info, true);
    // "play again" went through but its reply was lost with the old connection
    if (info.state === 'lobby' && screens.showing) socket.listeners('game:lobby').forEach((fn) => fn());
  });
  socket.on('host:reclaimFailed', () => {
    me = null;
    store.del(sessionStorage, key);
    if (!drawn) return; // stale credentials on a fresh page: the start button is already showing
    notice('That room has ended — starting fresh…');
    setTimeout(() => location.reload(), 2500);
  });
  socket.on('session:replaced', () => { me = null; });
  socket.on('game:lobby', () => screens.clear());

  return {
    socket,
    onScreen: screens.onScreen,
    // the pack already chosen for this room, else the default
    pack: (packs, fallback) => (packs.some((p) => p.id === config.packId) ? config.packId : fallback),
  };
}
