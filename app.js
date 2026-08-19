// app.js — the only file that "wires things together". Owns the running state,
// subscribes to the room, and calls into ui.js to render + game.js to act.

import * as Game from './game.js';
import * as UI from './ui.js';
import { objectKeysToNumberSet } from './utils.js';

const LS_CODE = 'bingo_room_code';
const LS_NAME = 'bingo_player_name';

const state = {
  code: null,
  uid: null,
  name: null,
  myPrivateBoard: null,
  unsubscribeRoom: null,
  prevRoom: null,
  countdownInterval: null,
  disconnectTimer: null,
  countdownSeen: false,
  wonAlready: false,
  lastReportedLines: 0,
};

/* ------------------------------------------------------------------ */
/* Boot                                                                 */
/* ------------------------------------------------------------------ */

async function boot() {
  UI.setMuted(UI.isMuted());
  wireLobbyEvents();
  wireGameEvents();
  wireWinnerEvents();
  wireMisc();

  Game.subscribeConnectionStatus((connected) => {
    UI.setConnectionStatus(connected ? 'connected' : 'reconnecting');
  });

  const savedCode = localStorage.getItem(LS_CODE);
  const savedName = localStorage.getItem(LS_NAME);
  if (savedCode && savedName) {
    try {
      await Game.ensureAuth();
      const { uid, privateBoard } = await Game.joinRoom(savedCode, savedName);
      state.myPrivateBoard = privateBoard;
      attachToRoom(savedCode, uid, savedName);
      return;
    } catch (e) {
      localStorage.removeItem(LS_CODE);
      localStorage.removeItem(LS_NAME);
    }
  }
  UI.showScreen('screen-lobby');
}

/* ------------------------------------------------------------------ */
/* Lobby                                                                */
/* ------------------------------------------------------------------ */

function wireLobbyEvents() {
  document.getElementById('tab-create').addEventListener('click', () => switchLobbyTab('create'));
  document.getElementById('tab-join').addEventListener('click', () => switchLobbyTab('join'));

  document.getElementById('btn-create').addEventListener('click', async () => {
    const name = document.getElementById('create-name').value.trim() || 'Player 1';
    setBusy('btn-create', true);
    try {
      const { code, uid, privateBoard } = await Game.createRoom(name);
      state.myPrivateBoard = privateBoard;
      localStorage.setItem(LS_CODE, code);
      localStorage.setItem(LS_NAME, name);
      attachToRoom(code, uid, name);
    } catch (e) {
      UI.showError(e.message || 'Could not create room.');
    } finally {
      setBusy('btn-create', false);
    }
  });

  document.getElementById('btn-join').addEventListener('click', async () => {
    const name = document.getElementById('join-name').value.trim() || 'Player 2';
    const code = document.getElementById('join-code').value.trim().toUpperCase();
    if (!code) { UI.showError('Enter a room code.'); return; }
    setBusy('btn-join', true);
    try {
      const { uid, privateBoard } = await Game.joinRoom(code, name);
      state.myPrivateBoard = privateBoard;
      localStorage.setItem(LS_CODE, code);
      localStorage.setItem(LS_NAME, name);
      attachToRoom(code, uid, name);
    } catch (e) {
      UI.showError(e.message || 'Could not join room.');
    } finally {
      setBusy('btn-join', false);
    }
  });

  document.getElementById('btn-cancel-waiting').addEventListener('click', () => {
    exitToHome();
  });

  document.getElementById('btn-copy-code').addEventListener('click', () => {
    const code = document.getElementById('waiting-room-code').textContent;
    navigator.clipboard?.writeText(code).then(() => UI.toast('Room code copied!'));
  });
}

function switchLobbyTab(which) {
  document.getElementById('tab-create').classList.toggle('active', which === 'create');
  document.getElementById('tab-join').classList.toggle('active', which === 'join');
  document.getElementById('panel-create').classList.toggle('active', which === 'create');
  document.getElementById('panel-join').classList.toggle('active', which === 'join');
}

function setBusy(btnId, busy) {
  const btn = document.getElementById(btnId);
  btn.disabled = busy;
  btn.classList.toggle('busy', busy);
}

/* ------------------------------------------------------------------ */
/* Attaching to a room / main subscription loop                        */
/* ------------------------------------------------------------------ */

function attachToRoom(code, uid, name) {
  state.code = code;
  state.uid = uid;
  state.name = name;
  state.wonAlready = false;
  state.countdownSeen = false;

  UI.setRoomCodeBadge(code);
  if (state.unsubscribeRoom) state.unsubscribeRoom();
  state.unsubscribeRoom = Game.subscribeRoom(code, (room) => onRoomUpdate(room));
}

function onRoomUpdate(room) {
  if (!room) {
    UI.showError('This room no longer exists.');
    exitToHome();
    return;
  }
  const prev = state.prevRoom;
  const { uid, code } = state;
  const players = room.players || {};
  const me = players[uid];
  if (!me) return; // not (yet) recognized as a player in this room
  const opponentUid = Object.keys(players).find(u => u !== uid);
  const opponent = opponentUid ? players[opponentUid] : null;

  // Host-driven lobby / rematch progression (no-ops for non-hosts).
  if (room.status === 'waiting') Game.hostAdvanceLobby(code, room);
  if (room.status === 'finished') Game.hostAdvanceRematch(code, room);

  handleDisconnectBanner(opponent);
  handleScreenForStatus(room, me, opponent);

  if (room.status === 'playing') {
    if (!prev || prev.status !== 'playing') announceFirstPlayer(room, players, uid);
    renderPlayingState(room, me, opponent, uid);
    maybeToastNewSelection(prev, room, players, uid);
    maybeCheckWin(room, me, opponent, code, uid);
  }

  if (room.status === 'finished') {
    renderWinnerState(room, me, opponent, uid);
  }

  state.prevRoom = room;
}

/* ------------------------------------------------------------------ */
/* Screen transitions                                                   */
/* ------------------------------------------------------------------ */

function handleScreenForStatus(room, me, opponent) {
  switch (room.status) {
    case 'waiting':
      UI.renderWaiting(state.code);
      UI.showScreen('screen-waiting');
      state.countdownSeen = false;
      break;
    case 'countdown':
      UI.showScreen('screen-countdown');
      if (!state.countdownSeen) {
        state.countdownSeen = true;
        runCountdown(room);
      }
      break;
    case 'playing':
      UI.showScreen('screen-game');
      state.countdownSeen = false;
      break;
    case 'finished':
      UI.showScreen('screen-winner');
      break;
  }
}

function runCountdown(room) {
  clearInterval(state.countdownInterval);
  let n = 3;
  UI.renderCountdown(n);
  UI.renderFirstPlayerBanner('', false); // firstPlayer isn't chosen until the game actually starts
  state.countdownInterval = setInterval(() => {
    n -= 1;
    UI.renderCountdown(n);
    if (n <= 0) clearInterval(state.countdownInterval);
  }, 1000);
}

function announceFirstPlayer(room, players, uid) {
  const firstUid = room.firstPlayer;
  if (!firstUid || !players[firstUid]) return;
  const isMe = firstUid === uid;
  UI.toast(isMe ? 'You go first! 🔥' : `${players[firstUid].name} goes first!`, 'select');
}

/* ------------------------------------------------------------------ */
/* Playing state rendering                                             */
/* ------------------------------------------------------------------ */

function renderPlayingState(room, me, opponent, uid) {
  // calledNumbers is the ONE shared list — every number either player has called marks
  // BOTH private boards, not just the receiving opponent's. There is no public board and
  // no per-player selectedNumbers anymore.
  const calledSet = objectKeysToNumberSet(room.calledNumbers);
  const { count: myLines, lines: myCompletedLines } = Game.computeMyLines(state.myPrivateBoard, room.calledNumbers);

  UI.renderPlayerHeader({
    me, opponent,
    myLines,
    oppLines: opponent ? (opponent.linesCompleted || 0) : 0,
    turnUid: room.turn,
    myUid: uid,
    status: room.status,
  });

  UI.renderLastNumber(
    room.lastNumber,
    room.lastSelectedBy === uid ? me.name : (opponent ? opponent.name : ''),
    room.lastSelectedBy === uid
  );

  // A number called by EITHER player marks this board now, so the "freshly marked"
  // pulse should fire whenever lastNumber changes — regardless of who called it.
  UI.renderMyBoard(
    state.myPrivateBoard,
    calledSet,
    myCompletedLines,
    room.turn === uid,
    (num, cellEl) => handleSelectNumber(num, cellEl),
    room.lastNumber
  );
  UI.renderLinesProgress(myLines);

  if (myLines !== state.lastReportedLines) {
    if (myLines > state.lastReportedLines) UI.playSound('line');
    state.lastReportedLines = myLines;
    Game.reportLines(state.code, uid, myLines).catch(() => {});
  }
}

async function handleSelectNumber(num, btn) {
  const room = state.prevRoom;
  if (!room) return;
  try {
    await Game.selectNumber(state.code, room, state.uid, num);
    UI.pulseSelectedCell(btn);
    UI.playSound('select');
    const opponentUid = Object.keys(room.players).find(u => u !== state.uid);
    const oppName = opponentUid ? room.players[opponentUid].name : 'opponent';
    UI.toast(`You called ${num} — ${oppName} was notified`, 'select');
  } catch (e) {
    UI.showError(e.message || 'Could not select that number.');
  }
}

function maybeToastNewSelection(prev, room, players, uid) {
  if (!prev) return;
  if (room.lastNumber !== prev.lastNumber && room.lastSelectedBy && room.lastSelectedBy !== uid) {
    const byName = players[room.lastSelectedBy] ? players[room.lastSelectedBy].name : 'Opponent';
    UI.toast(`🔥 ${byName} selected ${room.lastNumber}`, 'receive');
    UI.playSound('receive');
  }
  if (room.turn !== prev.turn) {
    UI.playSound('turn');
  }
}

function maybeCheckWin(room, me, opponent, code, uid) {
  if (state.wonAlready) return;
  const { count } = Game.computeMyLines(state.myPrivateBoard, room.calledNumbers);
  if (count >= 5) {
    state.wonAlready = true;
    Game.declareWinner(code, uid).catch(() => {});
  }
}

/* ------------------------------------------------------------------ */
/* Winner screen                                                        */
/* ------------------------------------------------------------------ */

function renderWinnerState(room, me, opponent, uid) {
  const iWon = room.winner === uid;
  const winnerName = room.winner === uid ? me.name : (opponent ? opponent.name : 'Opponent');
  const { count: myLines, lines: myCompletedLines } = Game.computeMyLines(state.myPrivateBoard, room.calledNumbers);
  const oppLines = opponent ? (opponent.linesCompleted || 0) : 0;

  UI.renderWinnerScreen({
    iWon,
    winnerName,
    loserName: iWon ? (opponent ? opponent.name : 'Opponent') : me.name,
    myLines,
    oppLines,
    myBoard: state.myPrivateBoard,
    myMarked: objectKeysToNumberSet(room.calledNumbers),
    myCompletedLines,
  });

  if (!state.playedResultSound) {
    UI.playSound(iWon ? 'win' : 'lose');
    state.playedResultSound = true;
  }

  const rematchBtn = document.getElementById('btn-play-again');
  rematchBtn.disabled = !!me.readyForRematch;
  rematchBtn.textContent = me.readyForRematch ? 'Waiting for opponent…' : '🔄 PLAY AGAIN';
}

function wireWinnerEvents() {
  document.getElementById('btn-play-again').addEventListener('click', async () => {
    state.playedResultSound = false;
    state.wonAlready = false;
    state.lastReportedLines = 0;
    try {
      state.myPrivateBoard = await Game.requestRematch(state.code, state.uid);
    } catch (e) {
      UI.showError(e.message || 'Could not request rematch.');
    }
  });
  document.getElementById('btn-exit-room').addEventListener('click', () => exitToHome());
}

/* ------------------------------------------------------------------ */
/* Disconnect handling                                                  */
/* ------------------------------------------------------------------ */

function handleDisconnectBanner(opponent) {
  if (!opponent) { UI.showOpponentDisconnected(false); return; }
  if (opponent.connected) {
    clearTimeout(state.disconnectTimer);
    state.disconnectTimer = null;
    UI.showOpponentDisconnected(false);
    return;
  }
  if (!state.disconnectTimer) {
    UI.showOpponentDisconnected(true, false);
    state.disconnectTimer = setTimeout(() => {
      UI.showOpponentDisconnected(true, true);
    }, 30000);
  }
}

/* ------------------------------------------------------------------ */
/* Misc / exit                                                          */
/* ------------------------------------------------------------------ */

function wireGameEvents() {
  document.getElementById('btn-exit-game').addEventListener('click', () => exitToHome());
}

function wireMisc() {
  document.getElementById('mute-btn').addEventListener('click', () => UI.setMuted(!UI.isMuted()));
  document.getElementById('btn-return-home').addEventListener('click', () => exitToHome());
}

function exitToHome() {
  if (state.unsubscribeRoom) state.unsubscribeRoom();
  if (state.code && state.uid) Game.leaveRoom(state.code, state.uid);
  clearInterval(state.countdownInterval);
  clearTimeout(state.disconnectTimer);
  localStorage.removeItem(LS_CODE);
  localStorage.removeItem(LS_NAME);
  Object.assign(state, {
    code: null, uid: null, name: null, unsubscribeRoom: null, prevRoom: null,
    countdownSeen: false, wonAlready: false, lastReportedLines: 0, playedResultSound: false,
  });
  UI.showScreen('screen-lobby');
}

boot();
