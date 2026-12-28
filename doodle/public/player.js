import { Sound } from '/shared/sounds.js';
import { playerSession } from '/shared/session.js';
import { EMOJIS, COLORS, randomName, randomAvatar } from '/shared/avatars.js';
import { createBoard } from '/shared/doodle-canvas.js';

const NS = '/' + (location.pathname.split('/').filter(Boolean)[0] || '');
const session = playerSession(NS, { onLost: (msg) => { show('join'); showErr(msg); } });
const { socket, onScreen, saved } = session;
const $ = (id) => document.getElementById(id);
const screens = {
  join: $('screen-join'), wait: $('screen-wait'), play: $('screen-play'),
  reveal: $('screen-reveal'), results: $('screen-results'),
};
const show = (n) => { for (const k in screens) screens[k].classList.toggle('hidden', k !== n); };

// --- avatar picker -------------------------------------------------------
let avatar = randomAvatar();
function renderPicker() {
  const eg = $('emojiGrid'); eg.innerHTML = '';
  EMOJIS.forEach((e) => { const b = document.createElement('button'); b.textContent = e; if (e === avatar.emoji) b.classList.add('sel'); b.onclick = () => { avatar.emoji = e; renderPicker(); updatePreview(); }; eg.appendChild(b); });
  const cr = $('colorRow'); cr.innerHTML = '';
  COLORS.forEach((c) => { const b = document.createElement('button'); b.style.background = c; if (c === avatar.color) b.classList.add('sel'); b.onclick = () => { avatar.color = c; renderPicker(); updatePreview(); }; cr.appendChild(b); });
}
function updatePreview() { const p = $('avatarPreview'); p.textContent = avatar.emoji; p.style.background = `radial-gradient(circle at 30% 25%, #ffffff66, ${avatar.color})`; }
renderPicker(); updatePreview();
$('randomName').onclick = () => { $('nameInput').value = randomName(); avatar = randomAvatar(); renderPicker(); updatePreview(); };

const params = new URLSearchParams(location.search);
if (params.get('room')) $('codeInput').value = params.get('room').toUpperCase();

// --- join ----------------------------------------------------------------
let myId = null, myName = '', ready = false;
if (saved.name) $('nameInput').value = saved.name;
if (saved.avatar) { avatar = { ...saved.avatar }; renderPicker(); updatePreview(); }
const showErr = (m) => { const e = $('joinError'); e.textContent = m; e.classList.remove('hidden'); };

$('joinBtn').onclick = () => {
  Sound.unlock();
  const code = $('codeInput').value.trim().toUpperCase();
  if (code.length < 4) return showErr('Enter the 4-letter room code');
  myName = ($('nameInput').value.trim() || randomName()).slice(0, 16);
  session.join({ code, name: myName, avatar });
};
socket.on('player:joined', ({ id, name, avatar: av, spectator, state, ready: isReady }) => {
  myId = id; myName = name; avatar = { ...av }; paintReady(isReady);
  $('waitAvatar').textContent = av.emoji; $('waitAvatar').style.background = `radial-gradient(circle at 30% 25%, #ffffff66, ${av.color})`;
  $('waitName').textContent = name; $('spectatorNote').classList.toggle('hidden', !spectator);
  if (session.atLobby(state)) show('wait');
  window.ttrack?.('player_joined');
});
function paintReady(r) {
  ready = !!r;
  const b = $('readyBtn'); b.classList.toggle('is-ready', ready);
  b.textContent = ready ? 'Ready! ✋ (tap to cancel)' : "I'm Ready! ✋";
}
$('readyBtn').onclick = () => { paintReady(!ready); socket.emit('player:setReady', { ready }); };

// --- board ---------------------------------------------------------------
const board = createBoard($('board'), { drawable: false, onSegment: (seg) => socket.emit('doodle:stroke', seg) });

// swatches for the drawer
const PALETTE = ['#1a0b2e', '#ff3b30', '#ff8c42', '#ffd23f', '#06d6a0', '#4cc9f0', '#9b5de5', '#ffffff'];
let curColor = PALETTE[0];
function renderSwatches() {
  const wrap = $('swatches'); wrap.innerHTML = '';
  PALETTE.forEach((c) => {
    const b = document.createElement('button'); b.style.background = c; if (c === curColor) b.classList.add('sel');
    b.onclick = () => { curColor = c; board.setColor(c); [...wrap.children].forEach((x) => x.classList.remove('sel')); b.classList.add('sel'); };
    wrap.appendChild(b);
  });
}
renderSwatches();
$('clearBtn').onclick = () => { board.clear(); socket.emit('doodle:clear'); };

// --- round ---------------------------------------------------------------
let amDrawer = false;
const redraw = (strokes) => { board.clear(); (strokes || []).forEach((s) => board.drawSegment(s)); };
onScreen('doodle:round', ({ drawerId, drawerName, pattern, resync }) => {
  amDrawer = (myId === drawerId);
  $('gotit').classList.add('hidden');
  $('tools').classList.toggle('hidden', !amDrawer);
  $('guessRow').classList.toggle('hidden', amDrawer);
  $('pattern').classList.toggle('hidden', amDrawer);
  if (amDrawer) {
    $('roleLine').textContent = '✏️ You are the artist!';
    $('pattern').textContent = '';
  } else {
    $('roleLine').textContent = `🎨 ${drawerName} is drawing`;
    $('pattern').textContent = pattern;
    $('guessInput').value = ''; $('guessInput').disabled = false; $('guessBtn').disabled = false;
  }
  show('play');
  // size the canvas only after it's visible, otherwise it fits to 0×0 and
  // your own strokes draw onto an invisible bitmap
  board.setDrawable(amDrawer); board.setColor(curColor); board.fit(); redraw(resync?.strokes);
  if (resync?.word) $('roleLine').textContent = `✏️ Draw: ${resync.word}`;
  if (resync?.guessed) {
    $('gotit').textContent = '🎉 You got it!'; $('gotit').classList.remove('hidden');
    $('guessInput').disabled = true; $('guessBtn').disabled = true;
  }
}, ({ resync }) => { if (!amDrawer) redraw(resync.strokes); }); // catch up on strokes missed while offline
socket.on('doodle:word', ({ word }) => { if (amDrawer) $('roleLine').textContent = `✏️ Draw: ${word}`; });
socket.on('doodle:stroke', (seg) => board.drawSegment(seg));
socket.on('doodle:clear', () => board.clear());

function submitGuess() {
  const text = $('guessInput').value.trim();
  if (!text) return;
  socket.emit('doodle:guess', { text }, (res) => {
    if (res?.correct) {
      $('gotit').textContent = `🎉 You got it! +${res.points}`;
      $('gotit').classList.remove('hidden');
      $('guessInput').disabled = true; $('guessBtn').disabled = true;
      Sound.play('go');
    } else {
      $('guessInput').value = '';
    }
  });
}
$('guessBtn').onclick = submitGuess;
$('guessInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitGuess(); });

// --- reveal / results ----------------------------------------------------
onScreen('doodle:reveal', ({ word }) => {
  $('revealAnswer').textContent = word;
  $('revealScore').textContent = '';
  show('reveal');
});
onScreen('game:over', ({ results }) => {
  const idx = results.findIndex((p) => p.id === myId);
  const me = results[idx] || {};
  $('rankBig').textContent = idx === 0 ? '🏆 #1' : (idx >= 0 ? '#' + (idx + 1) : '—');
  $('resultAvatar').textContent = avatar.emoji; $('resultAvatar').style.background = `radial-gradient(circle at 30% 25%, #ffffff66, ${avatar.color})`;
  $('resultName').textContent = myName; $('resultScore').textContent = (me.score || 0).toLocaleString();
  show('results');
});
socket.on('game:lobby', () => {
  paintReady(false);
  show('wait');
});
