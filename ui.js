// ui.js — all DOM rendering + sound. No Firebase calls here; app.js passes in data and callbacks.
import { boardToCells } from './utils.js';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

/* ---------------------------------- Screens ---------------------------------- */

export function showScreen(id) {
  $$('.screen').forEach(s => s.classList.remove('active'));
  const el = document.getElementById(id);
  if (el) el.classList.add('active');
}

export function showError(msg) {
  const box = $('#error-toast');
  box.textContent = msg;
  box.classList.add('show');
  clearTimeout(showError._t);
  showError._t = setTimeout(() => box.classList.remove('show'), 3500);
}

export function toast(msg, kind = 'info') {
  const container = $('#toast-stack');
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  el.textContent = msg;
  container.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 300);
  }, 2600);
}

/* ------------------------------- Connection dot ------------------------------- */

export function setConnectionStatus(state) {
  // state: 'connected' | 'reconnecting' | 'disconnected'
  const dot = $('#conn-dot');
  const label = $('#conn-label');
  dot.className = 'conn-dot ' + state;
  const labels = { connected: '🟢 Connected', reconnecting: '🟡 Reconnecting', disconnected: '🔴 Disconnected' };
  label.textContent = labels[state] || '';
}

/* ---------------------------------- Lobby ------------------------------------- */

export function renderWaiting(code) {
  $('#waiting-room-code').textContent = code;
}

export function renderCountdown(n) {
  const el = $('#countdown-number');
  el.textContent = n > 0 ? n : 'GO!';
  el.classList.remove('pop');
  void el.offsetWidth; // restart animation
  el.classList.add('pop');
}

export function renderFirstPlayerBanner(name, isMe) {
  $('#first-player-banner').textContent = isMe ? `You go first!` : `${name} goes first!`;
}

/* -------------------------------- Player header -------------------------------- */

export function renderPlayerHeader({ me, opponent, myLines, oppLines, turnUid, myUid, status }) {
  $('#p1-name').textContent = me.name;
  $('#p2-name').textContent = opponent ? opponent.name : 'Waiting…';
  $('#p1-dot').className = 'status-dot ' + (me.connected ? 'online' : 'offline');
  $('#p2-dot').className = 'status-dot ' + (opponent && opponent.connected ? 'online' : 'offline');
  $('#p1-lines').textContent = `${myLines}/5`;
  $('#p2-lines').textContent = `${oppLines}/5`;

  const turnBanner = $('#turn-banner');
  if (status !== 'playing') {
    turnBanner.textContent = '';
    turnBanner.className = 'turn-banner';
  } else if (turnUid === myUid) {
    turnBanner.textContent = '🔥 YOUR TURN';
    turnBanner.className = 'turn-banner mine';
  } else {
    turnBanner.textContent = "⏳ OPPONENT'S TURN";
    turnBanner.className = 'turn-banner theirs';
  }
}

export function renderLastNumber(num, byName, isMe) {
  const el = $('#last-number-banner');
  if (num === null || num === undefined) {
    el.classList.remove('show');
    return;
  }
  el.innerHTML = `LAST NUMBER: <span class="num">${num}</span> <span class="who">(${isMe ? 'you gave it' : `from ${byName}`})</span>`;
  el.classList.remove('show');
  void el.offsetWidth;
  el.classList.add('show');
}
export function renderRoomLeaderboard(me, opponent) {
  const container =
    document.getElementById('room-leaderboard');

  if (!container) return;

  const players = [
    {
      name: me.name,
      wins: Number(me.wins || 0),
      isMe: true
    }
  ];

  if (opponent) {
    players.push({
      name: opponent.name,
      wins: Number(opponent.wins || 0),
      isMe: false
    });
  }

  players.sort(
    (a, b) => b.wins - a.wins
  );

  container.innerHTML = `
    <div class="room-leaderboard-title">
      🏆 ROOM WINS
    </div>

    ${players.map((p, index) => `
      <div class="room-leaderboard-row">

        <span class="leaderboard-rank">
          ${index === 0 ? '🥇' : '🥈'}
        </span>

        <span class="leaderboard-name">
          ${p.name}${p.isMe ? ' (You)' : ''}
        </span>

        <strong class="leaderboard-wins">
          ${p.wins}
        </strong>

      </div>
    `).join('')}
  `;
}

/* --------------------------------- Your one board --------------------------------- */

const lineCellClass = (type, index) => `line-${type}-${index}`;

/**
 * Renders the player's ONE private board. This is simultaneously:
 *  - the "call a number" control (clickable cells when it's your turn and the
 *    number hasn't been called yet), and
 *  - the marked/progress board (glowing marked cells + completed-line highlight).
 * There is no separate public board and the opponent's board is never rendered here
 * (or anywhere) — this function only ever receives the caller's own board data.
 */
export function renderMyBoard(board, calledSet, completedLines, clickable, onSelect, justMarkedNum) {
  const grid = $('#private-grid');
  grid.innerHTML = '';
  const completedCellIdx = new Set();
  completedLines.forEach(line => line.cells.forEach(i => completedCellIdx.add(i)));

  boardToCells(board).forEach(cell => {
    const called = calledSet.has(cell.num);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cell private-cell';
    btn.textContent = cell.num;

    if (called) {
      btn.classList.add('marked');
      btn.disabled = true;
    } else if (clickable) {
      btn.classList.add('callable');
      btn.disabled = false;
      btn.addEventListener('click', () => onSelect(cell.num, btn));
    } else {
      btn.disabled = true;
    }

    if (completedCellIdx.has(cell.idx)) btn.classList.add('in-line');
    if (cell.num === justMarkedNum) btn.classList.add('freshly-marked');
    grid.appendChild(btn);
  });
}

export function pulseSelectedCell(btn) {
  btn.classList.add('just-selected');
  setTimeout(() => btn.classList.remove('just-selected'), 700);
}

export function renderLinesProgress(count) {
  $('#lines-progress-text').textContent = `${count} / 5`;
  const bar = $('#lines-progress-bar');
  bar.style.width = `${Math.min(count, 5) / 5 * 100}%`;
}

/* ----------------------------------- Winner ------------------------------------ */

export function renderWinnerScreen({ iWon, winnerName, loserName, myLines, oppLines, myBoard, myMarked, myCompletedLines }) {
  $('#winner-emoji').textContent = iWon ? '🏆' : '😔';
  $('#winner-title').textContent = iWon ? 'BINGO! YOU WIN!' : 'YOU LOST';
  $('#winner-sub').textContent = iWon
    ? `${winnerName} completed 5 lines!`
    : `${winnerName} wins with 5 lines completed.`;
  $('#winner-stats').textContent = `Your lines: ${myLines}/5 · Opponent lines: ${oppLines}/5`;

  const grid = $('#winner-board-grid');
  grid.innerHTML = '';
  const completedCellIdx = new Set();
  (myCompletedLines || []).forEach(line => line.cells.forEach(i => completedCellIdx.add(i)));
  boardToCells(myBoard).forEach(cell => {
    const div = document.createElement('div');
    div.className = 'cell private-cell small';
    div.textContent = cell.num;
    if (myMarked.has(cell.num)) div.classList.add('marked');
    if (completedCellIdx.has(cell.idx)) div.classList.add('in-line');
    grid.appendChild(div);
  });

  document.body.classList.toggle('winner-glow', iWon);
}

/* ------------------------------- Disconnect banner ------------------------------- */

export function showOpponentDisconnected(show, gone = false) {
  const el = $('#disconnect-banner');
  const text = $('#disconnect-text');
  if (!show) { el.classList.remove('show'); return; }
  text.textContent = gone ? 'Opponent left the game.' : 'Your opponent disconnected. Waiting for them to return…';
  el.classList.toggle('gone', gone);
  el.classList.add('show');
}

export function setRoomCodeBadge(code) {
  const el = $('#game-room-code');
  if (el) el.textContent = code;
}

/* ------------------------------------ Sound ------------------------------------ */

let audioCtx = null;
let muted = localStorage.getItem('bingo_muted') === 'true';

function getCtx() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  return audioCtx;
}

const TONE_PRESETS = {
  select: [{ f: 520, d: 0.09 }, { f: 660, d: 0.09 }],
  receive: [{ f: 380, d: 0.1 }],
  line: [{ f: 660, d: 0.08 }, { f: 880, d: 0.08 }, { f: 1046, d: 0.12 }],
  turn: [{ f: 300, d: 0.06 }],
  win: [{ f: 523, d: 0.1 }, { f: 659, d: 0.1 }, { f: 784, d: 0.1 }, { f: 1046, d: 0.18 }],
  lose: [{ f: 392, d: 0.14 }, { f: 330, d: 0.14 }, { f: 262, d: 0.22 }],
};

export function playSound(name) {
  if (muted) return;
  const preset = TONE_PRESETS[name];
  if (!preset) return;
  try {
    const ctx = getCtx();
    let t = ctx.currentTime;
    preset.forEach(({ f, d }) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = f;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.18, t + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + d);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + d + 0.02);
      t += d * 0.85;
    });
  } catch (e) { /* ignore audio errors (e.g. autoplay restrictions) */ }
}

export function setMuted(v) {
  muted = v;
  localStorage.setItem('bingo_muted', String(v));
  $('#mute-btn').textContent = muted ? '🔇' : '🔊';
}

export function isMuted() { return muted; }

/* -------------------------------- AI Mode --------------------------------- */

export function showAIThinking(show) {
  const el = $('#ai-thinking-banner');
  if (show) {
    el.style.display = 'block';
  } else {
    el.style.display = 'none';
  }
}

export function renderAIGameHeader(playerName, aiDifficulty) {
  $('#p1-name').textContent = playerName;
  $('#p2-name').textContent = `AI (${aiDifficulty.charAt(0).toUpperCase() + aiDifficulty.slice(1)})`;
  $('#p1-dot').className = 'status-dot online';
  $('#p2-dot').className = 'status-dot online';
}