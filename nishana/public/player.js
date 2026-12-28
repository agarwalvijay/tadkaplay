import { Sound } from '/shared/sounds.js';
import { playerSession } from '/shared/session.js';
import { boardView } from './board-view.js';
import { EMOJIS, COLORS, randomName, randomAvatar } from '/shared/avatars.js';

const NS = '/' + (location.pathname.split('/').filter(Boolean)[0] || '');
const session = playerSession(NS, { onLost: (msg) => { show('join'); showErr(msg); } });
const { socket, onScreen, saved } = session;
const $ = (id) => document.getElementById(id);
const screens = { join: $('screen-join'), wait: $('screen-wait'), play: $('screen-play'), results: $('screen-results') };
const show = (n) => { for (const k in screens) screens[k].classList.toggle('hidden', k !== n); };

// avatar picker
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

// join + reconnect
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
  if (session.atLobby(state)) show('wait'); window.ttrack?.('player_joined');
});
function paintReady(r) {
  ready = !!r;
  const b = $('readyBtn'); b.classList.toggle('is-ready', ready);
  b.textContent = ready ? 'Ready! ✋ (tap to cancel)' : "I'm Ready! ✋";
}
$('readyBtn').onclick = () => { paintReady(!ready); socket.emit('player:setReady', { ready }); };

// --- rounds ---
let now = null;    // the phase on screen: { round, n, … }
let secret = null; // { round, target, label } — only when I'm the clue-giver
let pick = null, locked = false;
const board = boardView($('board'), { onTap: (tile) => {
  pick = tile; board.pick(tile);
  $('lockBtn').disabled = false;
  place(false); // saved straight away, so it still counts if time runs out
  Sound.play('tick');
} });
const place = (lock, done) => socket.emit('nishana:place', { round: now.round, n: now.n, ...pick, lock }, done);
const hide = (id, yes) => $(id).classList.toggle('hidden', yes);

function drawRound(d) {
  now = d; pick = null; locked = false;
  if (d.resync?.secret) secret = { round: d.round, ...d.resync.secret };
  show('play');
  board.draw(d.board); board.tappable(false);
  $('clueBox').textContent = d.clues.map((c) => `“${c}”`).join(' + '); hide('clueBox', !d.clues.length);
  $('topic').textContent = `Topic: ${d.board.topic}`; hide('topic', d.board.type !== 'axes');
  hide('clueInput', true); hide('lockBtn', true); $('note').textContent = '';
}
function showSecret() {
  if (!secret || secret.round !== now?.round || now.giverId !== myId) return;
  board.target(secret.target);
  if (secret.label) { $('topic').textContent = `🎯 ${secret.label}`; hide('topic', false); } // above the keyboard
}
socket.on('nishana:secret', (s) => { secret = { round: now.round, ...s }; showSecret(); });

onScreen('nishana:clue', (d) => {
  drawRound(d);
  board.pins(d.pins, myId);
  if (d.giverId !== myId) {
    $('role').textContent = d.n === 1 ? `🎯 ${d.giverName} is thinking of a clue…` : `🎯 ${d.giverName} is thinking of a second clue…`;
    return;
  }
  $('role').textContent = d.n === 1 ? '🤫 Your secret tile! Give one word.' : '👀 See their pins? Give one more clue.';
  $('clueText').value = ''; $('clueText').placeholder = d.maxWords === 1 ? 'One word' : 'One or two words';
  $('clueSubmit').disabled = false; hide('clueError', true); hide('clueInput', false);
  showSecret();
});
function sendClue() {
  const text = $('clueText').value.trim();
  if (!text) return;
  socket.emit('nishana:giveClue', { round: now.round, n: now.n, text }, (res) => {
    if (res?.ok) return Sound.play('join');
    if (res?.problem) { $('clueError').textContent = res.problem; hide('clueError', false); }
  });
}
$('clueSubmit').onclick = sendClue;
$('clueText').onkeydown = (e) => { if (e.key === 'Enter') sendClue(); };

function showLocked() {
  locked = true;
  board.tappable(false); hide('lockBtn', true); $('note').textContent = '🔒 Locked in!';
}
onScreen('nishana:pin', (d) => {
  drawRound(d);
  board.pins(d.pins, myId);
  if (d.giverId === myId) { $('role').textContent = '⏳ Everyone is aiming…'; return showSecret(); }
  if (d.resync?.spectator) { $('role').textContent = "👀 You'll join the next round!"; return; }
  $('role').textContent = d.n === 1 ? 'Which tile is it? Tap one.' : 'Second pin: stay or move?';
  board.tappable(true); $('lockBtn').disabled = true; hide('lockBtn', false);
  if (d.resync?.pick) { pick = d.resync.pick; board.pick(pick); $('lockBtn').disabled = false; }
  if (d.resync?.locked) showLocked();
}, (d) => { if (d.resync.locked && !locked) showLocked(); }); // the reply was lost in a blip
$('lockBtn').onclick = () => {
  if (!pick) return;
  place(true, (res) => { if (res?.ok) { showLocked(); Sound.play('join'); } });
};

// --- reveal ---
onScreen('nishana:reveal', (d) => {
  drawRound(d);
  board.target(d.target, { rings: true });
  board.pins(d.pins, myId);
  const mine = d.gained[myId];
  $('role').textContent = !d.clues.length ? 'No clue this time!' : mine ? `+${mine} points!` : mine === 0 ? 'Not this time!' : '🎯 Here it is!';
  $('note').textContent = d.label ? `It was ${d.label}` : '';
  if (mine) Sound.play('go');
});

// --- results ---
onScreen('game:over', ({ results }) => {
  const idx = results.findIndex((p) => p.id === myId); const me = results[idx] || {};
  $('rankBig').textContent = idx === 0 ? '🏆 #1' : (idx >= 0 ? '#' + (idx + 1) : '—');
  $('resultAvatar').textContent = avatar.emoji; $('resultAvatar').style.background = `radial-gradient(circle at 30% 25%, #ffffff66, ${avatar.color})`;
  $('resultName').textContent = myName; $('resultScore').textContent = (me.score || 0).toLocaleString();
  show('results');
});
socket.on('game:lobby', () => { paintReady(false); show('wait'); });
