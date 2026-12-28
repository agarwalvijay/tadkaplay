import { Sound } from '/shared/sounds.js';
import { playerSession } from '/shared/session.js';
import { EMOJIS, COLORS, randomName, randomAvatar } from '/shared/avatars.js';

const NS = '/' + (location.pathname.split('/').filter(Boolean)[0] || '');
const session = playerSession(NS, { onLost: (msg) => { show('join'); showErr(msg); } });
const { socket, onScreen, saved } = session;
const $ = (id) => document.getElementById(id);
const screens = { join: $('screen-join'), wait: $('screen-wait'), write: $('screen-write'), vote: $('screen-vote'), reveal: $('screen-reveal'), results: $('screen-results') };
const show = (n) => { for (const k in screens) screens[k].classList.toggle('hidden', k !== n); };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const promptHTML = (p) => esc(p).replace(/_{2,}/, '<span class="blank">______</span>');
const norm = (s) => String(s).toLowerCase().trim().replace(/\s+/g, ' ');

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
let myId = null, myName = '', ready = false, myAnswer = '';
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

// --- write ---
onScreen('fill:write', ({ prompt, resync }) => {
  myAnswer = resync?.answer || '';
  $('writeQ').innerHTML = promptHTML(prompt);
  $('answerInput').value = myAnswer; $('answerInput').disabled = false;
  $('writeSubmit').classList.remove('hidden'); $('writeSubmit').disabled = false;
  $('writeLocked').classList.add('hidden');
  if (myAnswer) lockAnswer();
  show('write');
});
function lockAnswer() {
  $('answerInput').disabled = true;
  $('writeSubmit').classList.add('hidden');
  $('writeLocked').classList.remove('hidden');
}
$('writeSubmit').onclick = () => {
  const text = $('answerInput').value.trim();
  if (!text) return;
  myAnswer = text;
  socket.emit('fill:submit', { text }, (res) => {
    if (res?.ok) {
      lockAnswer();
      Sound.play('join');
    }
  });
};

// --- vote ---
onScreen('fill:vote', ({ prompt, options, resync }) => {
  if (resync) myAnswer = resync.answer || '';
  $('voteQ').innerHTML = promptHTML(prompt);
  $('voteLocked').classList.add('hidden');
  const wrap = $('voteOpts'); wrap.innerHTML = '';
  const lock = (b) => {
    [...wrap.children].forEach((c) => { c.disabled = true; });
    b.classList.add('picked');
    $('voteLocked').classList.remove('hidden');
  };
  options.forEach((o, i) => {
    const b = document.createElement('button'); b.className = 'vote-opt';
    const mine = myAnswer && norm(o.text) === norm(myAnswer);
    if (mine) { b.classList.add('mine'); b.disabled = true; }
    b.innerHTML = `<span class="letter">${String.fromCharCode(65 + i)}</span><span>${esc(o.text)}</span>`;
    b.onclick = () => {
      if (b.disabled) return;
      socket.emit('fill:castVote', { optionId: o.id }, (res) => {
        if (res?.ok) {
          lock(b);
          Sound.play('join');
        }
      });
    };
    wrap.appendChild(b);
  });
  if (resync?.voteIdx != null) lock(wrap.children[resync.voteIdx]);
  show('vote');
});

// --- reveal ---
onScreen('fill:reveal', ({ options, resync }) => {
  if (resync) myAnswer = resync.answer || '';
  let msg = 'See how the room voted!';
  let scoreTxt = '';
  if (myAnswer) {
    const mine = options.find((o) => norm(o.text) === norm(myAnswer));
    if (mine) {
      const pts = mine.count * 100 + (mine.fav && mine.count > 0 ? 100 : 0);
      msg = mine.count ? `Your answer got ${mine.count} vote${mine.count === 1 ? '' : 's'}!` : 'No votes this time 😅';
      scoreTxt = pts ? `+${pts}` : '';
    }
  }
  $('revealMsg').textContent = msg;
  $('revealScore').textContent = scoreTxt;
  show('reveal');
  if (scoreTxt) Sound.play('go');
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
