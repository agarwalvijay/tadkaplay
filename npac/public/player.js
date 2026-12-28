import { Sound } from '/shared/sounds.js';
import { playerSession } from '/shared/session.js';
import { EMOJIS, COLORS, randomName, randomAvatar } from '/shared/avatars.js';

const NS = '/' + (location.pathname.split('/').filter(Boolean)[0] || '');
const session = playerSession(NS, { onLost: (msg) => { show('join'); showErr(msg); } });
const { socket, onScreen, saved } = session;
const $ = (id) => document.getElementById(id);
const screens = { join: $('screen-join'), wait: $('screen-wait'), round: $('screen-round'), reveal: $('screen-reveal'), results: $('screen-results') };
const show = (n) => { for (const k in screens) screens[k].classList.toggle('hidden', k !== n); };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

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

// --- round ---
let inputs = [], submitted = false, autoTimer = null;
function setAuto(seconds) { clearTimeout(autoTimer); autoTimer = setTimeout(() => doSubmit(true), Math.max(300, seconds * 1000 - 400)); }
function lockRound(msg) {
  submitted = true; clearTimeout(autoTimer);
  inputs.forEach((i) => { i.disabled = true; });
  $('submitBtn').classList.add('hidden');
  $('roundLocked').classList.remove('hidden');
  $('roundLocked').textContent = msg;
}
const LOCKED = '🔒 Locked in! Waiting for the others…';
function doSubmit(auto) {
  if (submitted) return;
  socket.emit('npac:submit', { answers: inputs.map((i) => i.value) }, () => {});
  lockRound(auto ? "⏱️ Time! Your answers are in." : LOCKED);
  Sound.play('go');
}
onScreen('npac:round', ({ letter, categories, seconds, resync }) => {
  submitted = false;
  $('plLetter').textContent = letter;
  const f = $('fields'); f.innerHTML = ''; inputs = [];
  categories.forEach((c) => {
    const wrap = document.createElement('div'); wrap.className = 'fld';
    const lab = document.createElement('label'); lab.textContent = c;
    const inp = document.createElement('input'); inp.maxLength = 40; inp.autocomplete = 'off'; inp.placeholder = `${letter}…`;
    wrap.append(lab, inp); f.appendChild(wrap); inputs.push(inp);
  });
  $('submitBtn').classList.remove('hidden'); $('roundLocked').classList.add('hidden');
  show('round'); setAuto(seconds);
  if (resync?.answers) { inputs.forEach((inp, i) => { inp.value = resync.answers[i] || ''; }); lockRound(LOCKED); }
}, ({ seconds }) => { if (!submitted) setAuto(seconds); }); // reconnected mid-typing: keep the words, fix the clock
$('submitBtn').onclick = () => doSubmit(false);
socket.on('npac:stopped', ({ seconds }) => { if (!submitted) setAuto(seconds); });

// --- reveal ---
onScreen('npac:reveal', ({ rows }) => {
  const me = rows.find((r) => r.playerId === myId);
  $('rMsg').textContent = me ? 'Pencils down!' : 'Round over!';
  $('rScore').textContent = me ? `+${me.roundTotal} this round` : '';
  show('reveal');
  if (me && me.roundTotal > 0) Sound.play('go');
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
