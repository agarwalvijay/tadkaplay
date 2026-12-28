import { Sound } from '/shared/sounds.js';
import { hostSession } from '/shared/session.js';
import { confettiBurst, spawnBgLetters } from '/shared/fx.js';
import { boardView } from './board-view.js';

spawnBgLetters(12);
const NS = '/' + (location.pathname.split('/').filter(Boolean)[0] || '');
const host = hostSession(NS, { onRoom: (info, resumed) => drawRoom(info, resumed) });
const { socket, onScreen } = host;
const $ = (id) => document.getElementById(id);
const screens = { lobby: $('screen-lobby'), play: $('screen-play'), results: $('screen-results') };
const show = (n) => { for (const k in screens) screens[k].classList.toggle('hidden', k !== n); };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
$('muteBtn').onclick = () => { $('muteBtn').textContent = Sound.toggleMute() ? '🔇' : '🔊'; };

function shade(hex, pct) { const n = parseInt(hex.slice(1), 16); let r = (n >> 16) + pct, g = ((n >> 8) & 255) + pct, b = (n & 255) + pct; r = Math.max(0, Math.min(255, r)); g = Math.max(0, Math.min(255, g)); b = Math.max(0, Math.min(255, b)); return `rgb(${r},${g},${b})`; }
function avatarEl(av, cls = '') { const d = document.createElement('div'); d.className = 'avatar ' + cls; d.style.background = `radial-gradient(circle at 30% 25%, ${shade(av.color, 30)}, ${av.color})`; d.textContent = av.emoji; return d; }

// --- lobby ---
let selectedPack = null;
$('createBtn').onclick = () => { Sound.unlock(); Sound.startMusic(); socket.emit('host:create'); };
function drawRoom({ code, joinUrl, qr }, resumed) {
  $('preStart').classList.add('hidden'); $('lobbyBody').classList.remove('hidden');
  $('qrImg').src = qr; $('joinUrl').textContent = joinUrl.replace(/^https?:\/\//, ''); $('roomCode').textContent = code; loadPacks(); if (!resumed) window.ttrack?.('game_created');
}
async function loadPacks() {
  try {
    const packs = await fetch(NS + '/api/packs').then((r) => r.json());
    const wrap = $('packs'); wrap.innerHTML = ''; selectedPack = host.pack(packs, packs[0]?.id || null);
    socket.emit('host:config', { packId: selectedPack });
    packs.forEach((p) => {
      const chip = document.createElement('button'); chip.className = 'board-card' + (p.id === selectedPack ? ' sel' : '');
      chip.innerHTML = `<span class="bc-emoji">${p.emoji}</span><b>${esc(p.name)}</b><small>${esc(p.description)}</small>`;
      chip.onclick = () => { selectedPack = p.id; socket.emit('host:config', { packId: selectedPack }); [...wrap.children].forEach((c) => c.classList.remove('sel')); chip.classList.add('sel'); Sound.play('tick'); };
      wrap.appendChild(chip);
    });
  } catch {}
}
$('startGameBtn').onclick = () => { Sound.play('go'); socket.emit('host:start', { packId: selectedPack }); };

// opts: { winner, gained: { id: points this round } }
function renderScoreboard(el, players, opts = {}) {
  el.innerHTML = '';
  players.forEach((p, i) => {
    const off = p.connected === false;
    const row = document.createElement('div');
    row.className = 'sb-row' + (opts.winner && i === 0 ? ' winner' : '') + (off ? ' offline' : '');
    row.style.animationDelay = `${i * 0.05}s`;
    const rank = document.createElement('div'); rank.className = 'rank'; rank.textContent = (opts.winner && i === 0) ? '👑' : '#' + (i + 1);
    const name = document.createElement('div'); name.className = 'sb-name'; name.textContent = p.name;
    const score = document.createElement('div'); score.className = 'sb-score'; score.textContent = (p.score || 0).toLocaleString();
    if (opts.gained?.[p.id]) score.insertAdjacentHTML('afterbegin', `<span class="gain">+${Number(opts.gained[p.id])}</span> `);
    row.append(rank, avatarEl(p.avatar, off ? 'offline' : ''), name, score);
    el.appendChild(row);
  });
}

socket.on('room:players', ({ players }) => {
  if (!screens.lobby.classList.contains('hidden')) {
    $('playerCount').textContent = players.length;
    $('startGameBtn').disabled = players.filter((p) => p.connected).length < 3;
    const grid = $('lobbyPlayers'); grid.innerHTML = '';
    $('emptyHint').classList.toggle('hidden', players.length > 0);
    for (const p of players) {
      const off = p.connected === false;
      const card = document.createElement('div'); card.className = 'player-card' + (p.ready ? ' ready' : '') + (off ? ' offline' : '');
      card.appendChild(avatarEl(p.avatar, off ? 'offline' : ''));
      const n = document.createElement('div'); n.className = 'pname'; n.textContent = p.name;
      const s = document.createElement('div'); s.className = 'pstatus'; s.textContent = off ? 'away' : (p.ready ? '✓ Ready' : 'waiting…');
      card.append(n, s); grid.appendChild(card);
    }
  }
});

// --- timer ---
let timerInt = null;
function runTimer(seconds) {
  clearInterval(timerInt); const C = 326.7; let left = seconds;
  const upd = () => { $('ring').style.strokeDashoffset = C * (1 - left / seconds); $('timeText').textContent = Math.max(0, left); $('timer').classList.toggle('danger', left <= 8); };
  upd(); timerInt = setInterval(() => { left--; if (left < 0) return clearInterval(timerInt); upd(); }, 1000);
}

// --- rounds ---
const board = boardView($('board'));
function drawRound({ round, total, board: b, clues, seconds }) {
  show('play'); // a refreshed host lands here directly
  board.draw(b);
  $('round').textContent = `Round ${round} / ${total}${b.type === 'axes' ? ` · ${b.topic}` : ''}`;
  $('bigClues').replaceChildren(...clues.map((c) => { const d = document.createElement('div'); d.textContent = `“${c}”`; return d; }));
  $('mapCredit').classList.toggle('hidden', b.type !== 'map');
  $('progWrap').classList.add('hidden');
  $('scoreboard').classList.add('hidden');
  $('timer').classList.toggle('hidden', !seconds);
  clearInterval(timerInt);
  if (seconds) runTimer(seconds);
}

onScreen('nishana:clue', (d) => {
  drawRound(d);
  board.pins(d.pins);
  $('clueLine').innerHTML = d.n === 1
    ? `🎯 <b>${esc(d.giverName)}</b> can see the secret tile`
    : `🎯 <b>${esc(d.giverName)}</b> has seen your pins`;
  $('statusLine').textContent = d.n === 1 ? 'Thinking of a one-word clue…' : 'One more clue coming, up to two words…';
  Sound.play('go');
});

onScreen('nishana:pin', (d) => {
  drawRound(d);
  board.pins(d.pins);
  $('clueLine').innerHTML = `<b>${esc(d.giverName)}</b>'s clue${d.n === 2 ? 's' : ''}:`;
  $('statusLine').textContent = d.n === 1 ? '📱 Tap the tile you think it is!' : '📱 Place your second pin!';
  $('prog').textContent = '0 / 0'; $('progWrap').classList.remove('hidden');
  Sound.play('reveal');
});
socket.on('nishana:progress', ({ done, total }) => { $('prog').textContent = `${done} / ${total}`; if (done > 0) Sound.play('tick'); });

onScreen('nishana:reveal', (d) => {
  drawRound(d);
  board.target(d.target, { rings: true });
  board.pins(d.pins);
  $('clueLine').innerHTML = d.label ? `🎯 It was <b>${esc(d.label)}</b>` : '🎯 Here it is!';
  $('statusLine').textContent = d.clues.length
    ? `${d.giverName} earns ${d.gained[d.giverId] ? `+${d.gained[d.giverId]}` : 'nothing'} for the clue${d.clues.length > 1 ? 's' : ''}`
    : 'No clue this time, so nobody scores.';
  renderScoreboard($('scoreboard'), d.scores, { gained: d.gained });
  $('scoreboard').classList.remove('hidden');
  Sound.play('fanfare');
});

// --- results ---
onScreen('game:over', ({ results }) => {
  show('results'); clearInterval(timerInt);
  renderScoreboard($('finalBoard'), results, { winner: true });
  Sound.play('drumroll'); setTimeout(() => { Sound.play('fanfare'); confettiBurst(200); }, 700);
  window.ttrack?.('game_finished', { players: results.length });
});
$('playAgainBtn').onclick = () => socket.emit('host:playAgain');
socket.on('game:lobby', () => show('lobby'));
