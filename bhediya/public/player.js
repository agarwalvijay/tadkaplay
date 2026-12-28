import { Sound } from '/shared/sounds.js';
import { playerSession } from '/shared/session.js';
import { EMOJIS, COLORS, randomName, randomAvatar } from '/shared/avatars.js';

const NS = '/' + (location.pathname.split('/').filter(Boolean)[0] || '');
const session = playerSession(NS, { onLost: (msg) => { show('join'); showErr(msg); } });
const { socket, onScreen, saved } = session;
const $ = (id) => document.getElementById(id);
const screens = { join: $('screen-join'), wait: $('screen-wait'), clue: $('screen-clue'), vote: $('screen-vote'), reveal: $('screen-reveal'), results: $('screen-results') };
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
let myId = null, myName = '', ready = false, amWolf = false;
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

// --- role / clue ---
onScreen('bhediya:role', ({ category, word, wolf, phase, resync }) => {
  amWolf = !!wolf;
  if (phase !== 'clue') return; // vote/reveal screens are driven separately
  $('pCat').textContent = category || '';
  if (wolf) {
    $('pWord').textContent = '🐺 You are the BHEDIYA'; $('pWord').classList.add('wolf');
    $('pHint').textContent = "You don't know the word! Bluff a clue that fits the category — and don't get caught.";
  } else {
    $('pWord').textContent = word || ''; $('pWord').classList.remove('wolf');
    $('pHint').textContent = 'Give a one-word clue to prove you know it — but not so obvious the wolf can copy you.';
  }
  $('clueInput').value = ''; $('clueInput').disabled = false;
  $('clueSubmit').classList.remove('hidden'); $('clueSubmit').disabled = false;
  $('clueLocked').classList.add('hidden');
  if (resync?.clue) { $('clueInput').value = resync.clue; lockClue(); }
  show('clue');
});
function lockClue() {
  $('clueInput').disabled = true; $('clueSubmit').classList.add('hidden');
  $('clueLocked').classList.remove('hidden');
}
$('clueSubmit').onclick = () => {
  const text = $('clueInput').value.trim();
  if (!text) return;
  socket.emit('bhediya:submitClue', { text }, (res) => {
    if (res?.ok) {
      lockClue(); Sound.play('join');
    }
  });
};

// --- vote ---
onScreen('bhediya:vote', ({ clues, resync }) => {
  $('voteLocked').classList.add('hidden');
  const wrap = $('voteOpts'); wrap.innerHTML = '';
  const lock = (b) => { [...wrap.children].forEach((x) => { x.disabled = true; }); b.classList.add('picked'); $('voteLocked').classList.remove('hidden'); };
  clues.forEach((c) => {
    const b = document.createElement('button'); b.className = 'vote-opt';
    if (c.playerId === myId) { b.classList.add('mine'); b.disabled = true; }
    const av = document.createElement('div'); av.className = 'avatar'; av.textContent = c.avatar.emoji;
    av.style.background = `radial-gradient(circle at 30% 25%, #ffffff66, ${c.avatar.color})`;
    const box = document.createElement('div');
    box.innerHTML = `<div class="vo-clue">“${esc(c.clue)}”</div><div class="vo-name">${esc(c.name)}${c.playerId === myId ? ' (you)' : ''}</div>`;
    b.append(av, box);
    b.onclick = () => {
      if (b.disabled) return;
      socket.emit('bhediya:castVote', { playerId: c.playerId }, (res) => {
        if (res?.ok) { lock(b); Sound.play('join'); }
      });
    };
    wrap.appendChild(b);
  });
  const voted = clues.findIndex((c) => c.playerId === resync?.voted);
  if (voted >= 0) lock(wrap.children[voted]);
  show('vote');
});

// --- reveal ---
onScreen('bhediya:reveal', ({ wolfId, wolfName, word, caught, players }) => {
  let emoji = '🐺', msg = '', score = '';
  if (myId === wolfId) {
    emoji = caught ? '😬' : '😎';
    msg = caught ? 'You got caught!' : 'You fooled them!';
    score = caught ? '' : '+300';
  } else {
    const me = players.find((p) => p.playerId === myId);
    const votedWolf = me && me.votedFor === wolfName;
    emoji = votedWolf ? '🎯' : '🙈';
    msg = `The wolf was ${wolfName} — the word was “${word}”`;
    score = votedWolf ? '+100' : '';
  }
  $('rEmoji').textContent = emoji; $('rMsg').textContent = msg; $('rScore').textContent = score;
  show('reveal');
  if (score) Sound.play('go');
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
