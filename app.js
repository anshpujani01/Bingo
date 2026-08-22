// app.js — the only file that "wires things together". Owns the running state,
// subscribes to the room, and calls into ui.js to render + game.js to act.

import * as Game from './game.js';
import * as UI from './ui.js';
import { objectKeysToNumberSet, generateBoard } from './utils.js';
import { AI, sleep, getAIThinkingDelay } from './ai.js';
import { SkinSystem } from './skin.js';
import * as Economy from "./economy.js";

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
  
  // AI mode state
  isAIMode: false,
  aiDifficulty: null,
  ai: null,
  aiGameState: null, // { turn, calledNumbers, playerLines, aiLines, status }
  aiTurnsCount: 0,
  aiThinkingTimer: null,
  playerName: null,
  aiMatchId: null,
  recordedFriendResultForRound: null,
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
    UI.setConnectionStatus(
      connected ? 'connected' : 'reconnecting'
    );
  });

  // 🔐 Firebase login
  await Game.ensureAuth();

  // 🪙 Start coin system
  const economyUid = Game.getUid();

  if (economyUid) {
    await Economy.init(economyUid);
  }

  const savedCode =
    localStorage.getItem(LS_CODE);

  const savedName =
    localStorage.getItem(LS_NAME);

  if (savedCode && savedName) {
    try {

      const roomData =
        await Game.joinRoom(
          savedCode,
          savedName
        );

      state.myPrivateBoard =
        roomData.privateBoard;

      attachToRoom(
        savedCode,
        roomData.uid,
        savedName
      );

      return;

    } catch (e) {

      console.error(
        "Auto-join error:",
        e
      );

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
    const stake = Economy.getSelectedStake();
    if (stake > 0 && !Economy.canAffordStake(stake)) {
      UI.showError(`You need ${stake} coins to create a room with that stake.`);
      return;
    }
    setBusy('btn-create', true);
    try {
      const { code, uid, privateBoard } = await Game.createRoom(name, stake);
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
      const roomStake = await Game.peekRoomStake(code);
      if (roomStake > 0 && !Economy.canAffordStake(roomStake)) {
        UI.showError(`This room has a ${roomStake}-coin stake and you don't have enough coins.`);
        return;
      }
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

  // AI mode
  document.getElementById('btn-play-ai').addEventListener('click', () => {
    UI.showScreen('screen-ai-difficulty');
  });

  document.getElementById('btn-ai-easy').addEventListener('click', () => startAIGame('easy'));
  document.getElementById('btn-ai-medium').addEventListener('click', () => startAIGame('medium'));
  document.getElementById('btn-ai-hard').addEventListener('click', () => startAIGame('hard'));
  document.getElementById('btn-ai-cancel').addEventListener('click', () => {
    UI.showScreen('screen-lobby');
  });
}

function switchLobbyTab(which) {
  document.getElementById('tab-create').classList.toggle('active', which === 'create');
  document.getElementById('tab-join').classList.toggle('active', which === 'join');
  document.getElementById('panel-create').classList.toggle('active', which === 'create');
  document.getElementById('panel-join').classList.toggle('active', which === 'join');
}

/* ------------------------------------------------------------------ */
/* AI Mode                                                             */
/* ------------------------------------------------------------------ */

function startAIGame(difficulty) {
  const playerName = document.getElementById('create-name').value.trim() || 'Player';
  
  state.isAIMode = true;
  state.aiDifficulty = difficulty;
  state.playerName = playerName;
  state.myPrivateBoard = generateBoard();
  state.ai = new AI(difficulty, generateBoard());
  state.wonAlready = false;
  state.aiTurnsCount = 0;
  state.countdownSeen = false;
  state.aiMatchId = Economy.newMatchId();
  
  state.aiGameState = {
    turn: 'player', // 'player' or 'ai'
    calledNumbers: new Set(),
    playerLines: 0,
    aiLines: 0,
    status: 'countdown', // 'countdown', 'playing', 'finished'
    lastNumber: null,
    lastSelectedBy: null,
  };

  UI.renderAIGameHeader(playerName, difficulty);
  UI.showScreen('screen-countdown');
  runAICountdown();
}

function runAICountdown() {
  state.countdownSeen = true;
  let n = 3;
  UI.renderCountdown(n);
  state.countdownInterval = setInterval(() => {
    n -= 1;
    UI.renderCountdown(n);
    if (n <= 0) {
      clearInterval(state.countdownInterval);
      state.aiGameState.status = 'playing';
      state.aiGameState.turn = Math.random() < 0.5 ? 'player' : 'ai';
      if (state.aiGameState.turn === 'player') {
        UI.toast('You go first! 🔥', 'select');
      } else {
        UI.toast('AI goes first!', 'receive');
      }
      UI.showScreen('screen-game');
      renderAIGameState();
      if (state.aiGameState.turn === 'ai') {
        scheduleAIMove();
      }
    }
  }, 1000);
}

function renderAIGameState() {
  const game = state.aiGameState;
  const calledSet = game.calledNumbers;
  
  // Convert Set to object format that Game.computeMyLines expects
  const calledObj = {};
  calledSet.forEach(n => { calledObj[n] = true; });
  
  // Recalculate lines from current board + called numbers
  const { count: playerLines, lines: playerCompletedLines } = Game.computeMyLines(state.myPrivateBoard, calledObj);
  game.playerLines = playerLines;
  
  UI.renderPlayerHeader({
    me: { name: state.playerName, connected: true },
    opponent: { name: `AI (${state.aiDifficulty})`, connected: true },
    myLines: playerLines,
    oppLines: state.ai.linesCompleted,
    turnUid: game.turn === 'player' ? 'player' : 'ai',
    myUid: 'player',
    status: game.status,
  });

  // Show last number if available
  if (game.lastNumber) {
    UI.renderLastNumber(game.lastNumber, game.lastSelectedBy === 'player' ? state.playerName : `AI`, game.lastSelectedBy === 'player');
  }

  // Render the player's board
  UI.renderMyBoard(state.myPrivateBoard, calledSet, playerCompletedLines, game.turn === 'player', (num, cellEl) => {
    handleAINumberSelect(num, cellEl);
  }, game.lastNumber);

  UI.renderLinesProgress(playerLines);

  // Check for player win
  if (playerLines >= 5 && !state.wonAlready) {
    state.wonAlready = true;
    game.status = 'finished';
    UI.playSound('win');
    renderAIWinnerScreen(true, playerLines, state.ai.linesCompleted);
  }
  
  // Check for AI win
  if (state.ai.linesCompleted >= 5 && !state.wonAlready) {
    state.wonAlready = true;
    game.status = 'finished';
    UI.playSound('lose');
    renderAIWinnerScreen(false, playerLines, state.ai.linesCompleted);
  }
}

async function handleAINumberSelect(num, btn) {
  const game = state.aiGameState;
  if (game.status !== 'playing' || game.turn !== 'player') {
    UI.showError("It's not your turn.");
    return;
  }
  
  if (game.calledNumbers.has(num)) {
    UI.showError('That number has already been called.');
    return;
  }

  // Mark the number on both boards
  game.calledNumbers.add(num);
  game.lastNumber = num;
  game.lastSelectedBy = 'player';

  // Update AI's internal state
  state.ai.markNumber(num);

  UI.pulseSelectedCell(btn);
  UI.playSound('select');

  // Switch turn to AI
  game.turn = 'ai';
  renderAIGameState();

  // Check if player won with this move
  const calledObj = {};
  game.calledNumbers.forEach(n => { calledObj[n] = true; });
  const { count: playerLines } = Game.computeMyLines(state.myPrivateBoard, calledObj);
  if (playerLines >= 5 && !state.wonAlready) {
    state.wonAlready = true;
    game.status = 'finished';
    UI.playSound('win');
    renderAIWinnerScreen(true, playerLines, state.ai.linesCompleted);
    return;
  }

  // Schedule AI's move
  scheduleAIMove();
}

function scheduleAIMove() {
  UI.showAIThinking(true);
  const delay = getAIThinkingDelay();
  state.aiThinkingTimer = setTimeout(() => {
    performAIMove();
  }, delay);
}

function performAIMove() {
  UI.showAIThinking(false);

  const game = state.aiGameState;

  if (!game) return;

  if (game.status !== 'playing' || game.turn !== 'ai') {
    return;
  }

  // AI chooses from numbers that are NOT already called.
  const aiChoice = state.ai.decideMove(
    game.calledNumbers,
    state.myPrivateBoard
  );

  if (aiChoice === null || aiChoice === undefined) {
    UI.showError('No more numbers available.');
    return;
  }

  // Safety check — AI can NEVER select an already-used number.
  if (game.calledNumbers.has(aiChoice)) {
    console.error('AI attempted to select an already-called number:', aiChoice);

    // Try another legal move.
    const available = [];

    for (let n = 1; n <= 25; n++) {
      if (!game.calledNumbers.has(n)) {
        available.push(n);
      }
    }

    if (available.length === 0) {
      return;
    }

    const fallback =
      available[Math.floor(Math.random() * available.length)];

    game.calledNumbers.add(fallback);
    game.lastNumber = fallback;
    game.lastSelectedBy = 'ai';

    // IMPORTANT: update AI's own board.
    state.ai.markNumber(fallback);
  } else {
    // Add AI number to shared pool.
    game.calledNumbers.add(aiChoice);

    game.lastNumber = aiChoice;
    game.lastSelectedBy = 'ai';

    // IMPORTANT FIX:
    // AI must mark its OWN selected number.
    state.ai.markNumber(aiChoice);

    UI.playSound('receive');
    UI.toast(`🤖 AI selected ${aiChoice}`, 'receive');
  }

  // --------------------------------------------------
  // CHECK AI WIN BEFORE GIVING PLAYER ANOTHER TURN
  // --------------------------------------------------

  if (state.ai.hasWon()) {
    state.wonAlready = true;
    game.status = 'finished';
    game.turn = null;

    renderAIWinnerScreen(
      false,
      game.playerLines,
      state.ai.linesCompleted
    );

    return;
  }

  // --------------------------------------------------
  // AI DID NOT WIN
  // PLAYER'S TURN
  // --------------------------------------------------

  game.turn = 'player';

  renderAIGameState();
}

function renderAIWinnerScreen(playerWon, playerLines, aiLines) {
  const game = state.aiGameState;

  if (!game) return;

  // Stop game
  game.status = 'finished';
  game.turn = null;

  state.wonAlready = true;

  // Stop any pending AI move
  if (state.aiThinkingTimer) {
    clearTimeout(state.aiThinkingTimer);
    state.aiThinkingTimer = null;
  }

  UI.showAIThinking(false);

  // Calculate final player lines
  const calledObj = {};

  game.calledNumbers.forEach(n => {
    calledObj[n] = true;
  });

  const {
    count: finalPlayerLines,
    lines: finalPlayerCompletedLines
  } = Game.computeMyLines(
    state.myPrivateBoard,
    calledObj
  );

  const finalAILines = state.ai.linesCompleted;

  const winnerName = playerWon
    ? state.playerName
    : 'AI';

  const loserName = playerWon
    ? `AI (${state.aiDifficulty})`
    : state.playerName;

  UI.renderWinnerScreen({
    iWon: playerWon,
    winnerName,
    loserName,

    myLines: finalPlayerLines,
    oppLines: finalAILines,

    myBoard: state.myPrivateBoard,
    myMarked: game.calledNumbers,

    myCompletedLines: finalPlayerCompletedLines
  });

  // 🪙 Coin reward for this AI match (claim-guarded — safe even if this
  // function somehow runs more than once for the same match).
  Economy.recordAIResult({
    won: playerWon,
    difficulty: state.aiDifficulty,
    matchId: state.aiMatchId,
  }).catch((e) => console.warn('AI coin reward failed:', e));

  // VERY IMPORTANT
  UI.showScreen('screen-winner');

  UI.playSound(playerWon ? 'win' : 'lose');

  const rematchBtn =
    document.getElementById('btn-play-again');

  if (rematchBtn) {
    rematchBtn.textContent = '🔄 PLAY AGAIN';
    rematchBtn.disabled = false;
  }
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
  state.recordedFriendResultForRound = null;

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

  Economy.renderStakeBadge(room.stake);

  if (room.status === 'playing') {
    if (!prev || prev.status !== 'playing') {
      announceFirstPlayer(room, players, uid);
      if (room.stake) {
        Economy.deductStake(code, room.round, room.stake).catch((e) => console.warn('Stake deduction failed:', e));
      }
    }
    renderPlayingState(room, me, opponent, uid);
    maybeToastNewSelection(prev, room, players, uid);
    maybeCheckWin(room, me, opponent, code, uid);
  }

  if (room.status === 'finished') {
    renderWinnerState(room, me, opponent, uid);
  }

  state.prevRoom = room;
  UI.renderRoomLeaderboard(me, opponent);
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
UI.renderRoomLeaderboard(me, opponent);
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

  if (!state.recordedFriendResultForRound || state.recordedFriendResultForRound !== room.round) {
    state.recordedFriendResultForRound = room.round;
    Economy.recordFriendResult({
      won: iWon,
      roomCode: state.code,
      round: room.round,
      stake: room.stake,
    }).catch((e) => console.warn('Friend match coin result failed:', e));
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
    
    if (state.isAIMode) {
      // Rematch in AI mode: restart with same difficulty
      state.myPrivateBoard = generateBoard();
      state.ai = new AI(state.aiDifficulty, generateBoard());
      state.aiTurnsCount = 0;
      state.countdownSeen = false;
      state.aiMatchId = Economy.newMatchId();
      state.aiGameState = {
        turn: 'player',
        calledNumbers: new Set(),
        playerLines: 0,
        aiLines: 0,
        status: 'countdown',
        lastNumber: null,
        lastSelectedBy: null,
      };
      UI.showScreen('screen-countdown');
      runAICountdown();
    } else {
      try {
        state.myPrivateBoard = await Game.requestRematch(state.code, state.uid);
      } catch (e) {
        UI.showError(e.message || 'Could not request rematch.');
      }
    }
  });
  
  document.getElementById('btn-exit-room').addEventListener('click', () => {
    if (state.isAIMode) {
      exitAIGame();
    } else {
      exitToHome();
    }
  });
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
  const exitGameBtn = document.getElementById('btn-exit-game');

  if (exitGameBtn) {
    exitGameBtn.addEventListener('click', () => {
      console.log('EXIT GAME clicked');

      if (state.isAIMode) {
        exitAIGame();
      } else {
        exitToHome();
      }
    });
  } else {
    console.warn('btn-exit-game not found');
  }
}

function wireMisc() {
  const muteBtn = document.getElementById('mute-btn');
  const returnHomeBtn = document.getElementById('btn-return-home');

  if (muteBtn) {
    muteBtn.addEventListener('click', () => {
      UI.setMuted(!UI.isMuted());
    });
  }

  if (returnHomeBtn) {
    returnHomeBtn.addEventListener('click', () => {
      if (state.isAIMode) {
        exitAIGame();
      } else {
        exitToHome();
      }
    });
  }
}

function exitAIGame() {
  console.log('Exiting AI game...');

  // Stop AI timer
  if (state.aiThinkingTimer) {
    clearTimeout(state.aiThinkingTimer);
    state.aiThinkingTimer = null;
  }

  // Stop countdown
  if (state.countdownInterval) {
    clearInterval(state.countdownInterval);
    state.countdownInterval = null;
  }

  // Hide AI thinking
  UI.showAIThinking(false);

  // Reset AI state
  state.isAIMode = false;
  state.aiDifficulty = null;
  state.ai = null;
  state.aiGameState = null;
  state.aiTurnsCount = 0;

  // Reset game state
  state.wonAlready = false;
  state.countdownSeen = false;
  state.myPrivateBoard = null;
  state.lastReportedLines = 0;
  state.playerName = null;

  // IMPORTANT: reset old room state too
  state.code = null;
  state.uid = null;
  state.name = null;
  state.prevRoom = null;

  // Go to lobby
  UI.showScreen('screen-lobby');
}

function exitToHome() {
  if (state.isAIMode) {
    exitAIGame();
    return;
  }

  if (state.unsubscribeRoom) {
    state.unsubscribeRoom();
    state.unsubscribeRoom = null;
  }

  if (state.code && state.uid) {
    Game.leaveRoom(state.code, state.uid);
  }

  clearInterval(state.countdownInterval);
  clearTimeout(state.disconnectTimer);

  localStorage.removeItem(LS_CODE);
  localStorage.removeItem(LS_NAME);

  Object.assign(state, {
    code: null,
    uid: null,
    name: null,
    unsubscribeRoom: null,
    prevRoom: null,
    countdownSeen: false,
    wonAlready: false,
    lastReportedLines: 0,
    playedResultSound: false,
    recordedFriendResultForRound: null,
  });

  Economy.resetStakeSelector();

  UI.showScreen('screen-lobby');
}
 
boot();
 