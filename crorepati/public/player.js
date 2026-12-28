import { Sound } from '/shared/sounds.js';
import { playerSession } from '/shared/session.js';
import { EMOJIS, COLORS, randomName, randomAvatar } from '/shared/avatars.js';

const NS = '/' + (location.pathname.split('/').filter(Boolean)[0] || '');
const session = playerSession(NS, { onLost: (msg) => { show('join'); showErr(msg); } });
const { socket, onScreen, saved } = session;
const $ = (id) => document.getElementById(id);
const screens = { join: $('screen-join'), wait: $('screen-wait'), play: $('screen-play'), results: $('screen-results') };
const show = (n) => { for (const k in screens) screens[k].classList.toggle('hidden', k !== n); };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const rupees = (n) => '₹' + n.toLocaleString('en-IN');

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

let myId = null, myName = '', ready = false, myChoice = null;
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

// --- question ---
let optBtns = [];
onScreen('kbc:question', (d) => { drawQuestion(d); show('play'); });
function drawQuestion({ q, options, value, resync }) {
  myChoice = null;
  $('value').textContent = rupees(value);
  $('q').textContent = q;
  $('locked').classList.add('hidden');
  $('result').classList.add('hidden'); $('result').className = 'kbc-result hidden';
  const wrap = $('opts'); wrap.innerHTML = ''; optBtns = [];
  options.forEach((o, i) => {
    const b = document.createElement('button'); b.className = 'kbc-opt';
    b.innerHTML = `<span class="letter">${String.fromCharCode(65 + i)}</span><span>${esc(o)}</span>`;
    b.onclick = () => {
      if (myChoice !== null) return;
      myChoice = i;
      socket.emit('kbc:answer', { choice: i }, (res) => {
        if (res?.ok) {
          lockChoice(b);
          Sound.play('join');
        } else { myChoice = null; }
      });
    };
    wrap.appendChild(b); optBtns.push(b);
  });
  if (resync?.choice != null) { myChoice = resync.choice; lockChoice(optBtns[myChoice]); }
}
function lockChoice(b) {
  optBtns.forEach((x) => { x.disabled = true; });
  b.classList.add('picked');
  $('locked').classList.remove('hidden');
}

onScreen('kbc:reveal', (d) => {
  const { answer, value } = d;
  if (d.resync) drawQuestion(d);
  show('play'); // ensure a refresh mid-reveal lands back in the game
  optBtns.forEach((b, i) => {
    b.disabled = true;
    if (i === answer) b.classList.add('correct');
    else if (i === myChoice) b.classList.add('wrong');
  });
  $('locked').classList.add('hidden');
  const r = $('result');
  if (myChoice === answer) { r.className = 'kbc-result good'; r.textContent = `✅ Correct! +${rupees(value)}`; Sound.play('go'); }
  else if (myChoice == null) { r.className = 'kbc-result bad'; r.textContent = '⏳ Too slow!'; }
  else { r.className = 'kbc-result bad'; r.textContent = '❌ Wrong!'; }
});

// --- results ---
onScreen('game:over', ({ results }) => {
  const idx = results.findIndex((p) => p.id === myId); const me = results[idx] || {};
  $('rankBig').textContent = idx === 0 ? '🏆 #1' : (idx >= 0 ? '#' + (idx + 1) : '—');
  $('resultAvatar').textContent = avatar.emoji; $('resultAvatar').style.background = `radial-gradient(circle at 30% 25%, #ffffff66, ${avatar.color})`;
  $('resultName').textContent = myName; $('resultScore').textContent = rupees(me.score || 0);
  show('results');
});
socket.on('game:lobby', () => { paintReady(false); show('wait'); });
