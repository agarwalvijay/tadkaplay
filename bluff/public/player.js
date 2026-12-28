import { Sound } from '/shared/sounds.js';
import { playerSession } from '/shared/session.js';
import { EMOJIS, COLORS, randomName, randomAvatar } from '/shared/avatars.js';
import { spawnBgLetters } from '/shared/fx.js';

spawnBgLetters(10);
const NS = '/' + (location.pathname.split('/').filter(Boolean)[0] || '');
const session = playerSession(NS, { onLost: (msg) => { show('join'); showErr(msg); } });
const { socket, onScreen, saved } = session;

const $ = (id) => document.getElementById(id);
const screens = {
  join: $('screen-join'), wait: $('screen-wait'), lie: $('screen-lie'),
  vote: $('screen-vote'), reveal: $('screen-reveal'), results: $('screen-results'),
};
const show = (n) => { for (const k in screens) screens[k].classList.toggle('hidden', k !== n); };
const norm = (s) => String(s).toLowerCase().trim().replace(/[.!?]+$/, '').replace(/\s+/g, ' ');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// --- avatar picker -------------------------------------------------------
let avatar = randomAvatar();
function renderPicker() {
  const eg = $('emojiGrid'); eg.innerHTML = '';
  EMOJIS.forEach((e) => {
    const b = document.createElement('button'); b.textContent = e;
    if (e === avatar.emoji) b.classList.add('sel');
    b.onclick = () => { avatar.emoji = e; renderPicker(); updatePreview(); };
    eg.appendChild(b);
  });
  const cr = $('colorRow'); cr.innerHTML = '';
  COLORS.forEach((c) => {
    const b = document.createElement('button'); b.style.background = c;
    if (c === avatar.color) b.classList.add('sel');
    b.onclick = () => { avatar.color = c; renderPicker(); updatePreview(); };
    cr.appendChild(b);
  });
}
function updatePreview() {
  const p = $('avatarPreview');
  p.textContent = avatar.emoji;
  p.style.background = `radial-gradient(circle at 30% 25%, #ffffff66, ${avatar.color})`;
}
renderPicker(); updatePreview();
$('randomName').onclick = () => { $('nameInput').value = randomName(); avatar = randomAvatar(); renderPicker(); updatePreview(); };

const params = new URLSearchParams(location.search);
if (params.get('room')) $('codeInput').value = params.get('room').toUpperCase();

// --- join ----------------------------------------------------------------
let myId = null, myName = '', ready = false;
let myLie = '', myVoteIdx = null, iKnewIt = false;

if (saved.name) $('nameInput').value = saved.name;
if (saved.avatar) { avatar = { ...saved.avatar }; renderPicker(); updatePreview(); }

function showErr(m) { const e = $('joinError'); e.textContent = m; e.classList.remove('hidden'); }

$('joinBtn').onclick = () => {
  Sound.unlock();
  const code = $('codeInput').value.trim().toUpperCase();
  if (code.length < 4) return showErr('Enter the 4-letter room code');
  myName = ($('nameInput').value.trim() || randomName()).slice(0, 16);
  session.join({ code, name: myName, avatar });
};

socket.on('player:joined', ({ id, name, avatar: av, spectator, state, ready: isReady }) => {
  myId = id; myName = name; avatar = { ...av }; paintReady(isReady);
  $('waitAvatar').textContent = av.emoji;
  $('waitAvatar').style.background = `radial-gradient(circle at 30% 25%, #ffffff66, ${av.color})`;
  $('waitName').textContent = name;
  $('spectatorNote').classList.toggle('hidden', !spectator);
  if (session.atLobby(state)) show('wait');
  window.ttrack?.('player_joined');
});

function paintReady(r) {
  ready = !!r;
  const b = $('readyBtn'); b.classList.toggle('is-ready', ready);
  b.textContent = ready ? 'Ready! ✋ (tap to cancel)' : "I'm Ready! ✋";
}
$('readyBtn').onclick = () => { paintReady(!ready); socket.emit('player:setReady', { ready }); };

// --- lie phase -----------------------------------------------------------
// after a refresh: what this player had already done this round
function restore(r) {
  if (!r) return;
  myLie = r.lie || ''; iKnewIt = !!r.knewIt; myVoteIdx = r.voteIdx ?? null;
}
onScreen('bluff:lie', ({ q, resync }) => {
  myLie = ''; myVoteIdx = null; iKnewIt = false; restore(resync);
  $('lieQ').textContent = q;
  $('lieInput').value = ''; $('lieInput').disabled = false;
  $('lieSubmit').classList.remove('hidden'); $('lieSubmit').disabled = false;
  $('lieLocked').classList.add('hidden');
  if (myLie || iKnewIt) { $('lieInput').value = myLie; lockLie(); }
  show('lie');
});
$('lieSubmit').onclick = () => {
  const text = $('lieInput').value.trim();
  if (!text) return;
  myLie = text;
  socket.emit('bluff:submitLie', { text }, (res) => {
    if (res?.ok) { iKnewIt = !!res.knewIt; lockLie(); }
  });
};
function lockLie() {
  $('lieInput').disabled = true;
  $('lieSubmit').classList.add('hidden');
  $('lieLocked').classList.remove('hidden');
  Sound.play('join');
}

// --- vote phase ----------------------------------------------------------
onScreen('bluff:vote', ({ q, options, resync }) => {
  restore(resync);
  $('voteQ').textContent = q;
  $('voteLocked').classList.add('hidden');
  const wrap = $('voteOpts'); wrap.innerHTML = '';
  options.forEach((o, i) => {
    const b = document.createElement('button');
    b.className = 'vote-opt';
    const mine = myLie && norm(o.text) === norm(myLie);
    if (mine) { b.classList.add('mine'); b.disabled = true; }
    b.innerHTML = `<span class="letter">${String.fromCharCode(65 + i)}</span><span>${esc(o.text)}</span>`;
    b.onclick = () => {
      if (b.disabled) return;
      socket.emit('bluff:submitVote', { optionId: o.id }, (res) => {
        if (res?.ok) { myVoteIdx = i; lockVote(b); }
      });
    };
    wrap.appendChild(b);
  });
  if (myVoteIdx != null) lockVote(wrap.children[myVoteIdx]);
  show('vote');
});
function lockVote(picked) {
  [...$('voteOpts').children].forEach((c) => { c.disabled = true; });
  picked.classList.add('picked');
  $('voteLocked').classList.remove('hidden');
  Sound.play('join');
}

// --- reveal --------------------------------------------------------------
onScreen('bluff:reveal', ({ answer, options, resync }) => {
  restore(resync);
  $('revealAnswer').textContent = answer;
  let pts = 0; const lines = [];
  if (iKnewIt) { pts += 1000; lines.push('🧠 You knew the truth!'); }
  else if (myVoteIdx != null && options[myVoteIdx]?.truth) { pts += 1000; lines.push('🎯 You found the truth!'); }
  else if (myVoteIdx != null) { lines.push('🙈 You got bluffed!'); }
  const myOpt = options.find((o) => !o.truth && myLie && norm(o.text) === norm(myLie));
  const fooled = myOpt?.voters.length || 0;
  if (fooled > 0) { pts += fooled * 500; lines.push(`😈 You fooled ${fooled} ${fooled === 1 ? 'player' : 'players'}!`); }
  $('revealResult').innerHTML = lines.length ? lines.join('<br>') : '—';
  $('revealScore').textContent = pts > 0 ? `+${pts.toLocaleString()}` : '';
  show('reveal');
  if (pts > 0) Sound.play('go');
});

// --- results -------------------------------------------------------------
onScreen('game:over', ({ results }) => {
  const idx = results.findIndex((p) => p.id === myId);
  const me = results[idx] || {};
  $('rankBig').textContent = idx === 0 ? '🏆 #1' : (idx >= 0 ? '#' + (idx + 1) : '—');
  $('resultAvatar').textContent = avatar.emoji;
  $('resultAvatar').style.background = `radial-gradient(circle at 30% 25%, #ffffff66, ${avatar.color})`;
  $('resultName').textContent = myName;
  $('resultScore').textContent = (me.score || 0).toLocaleString();
  show('results');
});

socket.on('game:lobby', () => {
  paintReady(false);
  show('wait');
});
