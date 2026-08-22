// game.js — all Firebase Realtime Database interactions live here.
// Nothing in ui.js or app.js talks to Firebase directly.

import {
  db,
  auth,
  ref,
  set,
  get,
  update,
  onValue,
  off,
  onDisconnect,
  serverTimestamp,
  remove,
  signInAnonymously,
  onAuthStateChanged
} from './firebase.js';

import {
  sendChatMessage,
  listenToChat,
  stopChat
} from "./chat.js";

import {
  generateBoard,
  generateRoomCode,
  calculateCompletedLines,
  objectKeysToNumberSet
} from './utils.js';

const COUNTDOWN_SECONDS = 3;

let currentUid = null;

/* ============================================================
   AUTH
   ============================================================ */

export function ensureAuth() {
  return new Promise((resolve, reject) => {
    if (auth.currentUser) {
      currentUid = auth.currentUser.uid;
      resolve(currentUid);
      return;
    }

    const unsub = onAuthStateChanged(
      auth,
      (user) => {
        if (user) {
          currentUid = user.uid;
          unsub();
          resolve(user.uid);
        }
      },
      reject
    );

    signInAnonymously(auth).catch(reject);
  });
}

export function getUid() {
  return currentUid;
}

/* ============================================================
   PLAYER DATA
   ============================================================ */

function freshPlayerPublic(name) {
  return {
    name,
    joinedAt: serverTimestamp(),
    connected: true,

    // Current game
    linesCompleted: 0,

    // Temporary room leaderboard
    // This survives rematches but disappears with the room.
    wins: 0,

    // Rematch state
    readyForRematch: false,
  };
}

/* ============================================================
   CREATE ROOM
   ============================================================ */

const VALID_STAKES = [0, 10, 20, 50, 100];

export async function createRoom(name, stake = 0) {
  const uid = await ensureAuth();

  // Only ever set once, at creation — firebase-rules.json only allows the
  // "stake" field to be written while it doesn't exist yet.
  const safeStake = VALID_STAKES.includes(Number(stake)) ? Number(stake) : 0;

  let code;

  for (let attempt = 0; attempt < 5; attempt++) {
    code = generateRoomCode();

    const snap = await get(
      ref(db, `rooms/${code}`)
    );

    if (!snap.exists()) break;
  }

  const room = {
    createdAt: serverTimestamp(),

    hostUid: uid,

    status: 'waiting',

    turn: null,

    firstPlayer: null,

    lastNumber: null,

    lastSelectedBy: null,

    winner: null,

    round: 1,

    stake: safeStake,

    players: {
      [uid]: freshPlayerPublic(name)
    },
  };

  const privateBoard = generateBoard();

  await set(
    ref(db, `rooms/${code}`),
    room
  );

  await set(
    ref(db, `privateBoards/${code}/${uid}`),
    privateBoard
  );

  await setupPresence(code, uid);

  return {
    code,
    uid,
    privateBoard
  };
}

/* ============================================================
   PEEK ROOM STAKE (read-only, used to check stake before joining)
   The rest of a room's data is member-only per firebase-rules.json, but
   "stake" has its own public-read rule so a prospective joiner can see
   what's required before committing to join.
   ============================================================ */

export async function peekRoomStake(code) {
  code = (code || '').trim().toUpperCase();
  if (!code) return 0;
  try {
    const snap = await get(ref(db, `rooms/${code}/stake`));
    return Number(snap.val() || 0);
  } catch (e) {
    return 0; // room may not exist yet — joinRoom() will surface that error
  }
}

/* ============================================================
   JOIN ROOM
   ============================================================ */

export async function joinRoom(code, name) {
  code = (code || '')
    .trim()
    .toUpperCase();

  const uid = await ensureAuth();

  const roomRef = ref(
    db,
    `rooms/${code}`
  );

  const snap = await get(roomRef);

  if (!snap.exists()) {
    throw new Error(
      'Room not found. Check the code and try again.'
    );
  }

  const room = snap.val();

  const players = room.players || {};

  const existingUids =
    Object.keys(players);

  /* -----------------------------------------
     Reconnecting player
     ----------------------------------------- */

  if (existingUids.includes(uid)) {
    await update(
      ref(db, `rooms/${code}/players/${uid}`),
      {
        connected: true
      }
    );

    await setupPresence(code, uid);

    const boardSnap = await get(
      ref(db, `privateBoards/${code}/${uid}`)
    );

    return {
      code,
      uid,
      privateBoard: boardSnap.val()
    };
  }

  /* -----------------------------------------
     Room full
     ----------------------------------------- */

  if (existingUids.length >= 2) {
    throw new Error(
      'This room is already full.'
    );
  }

  if (room.status !== 'waiting') {
    throw new Error(
      'This game has already started.'
    );
  }

  const privateBoard =
    generateBoard();

  await set(
    ref(db, `rooms/${code}/players/${uid}`),
    freshPlayerPublic(name)
  );

  await set(
    ref(db, `privateBoards/${code}/${uid}`),
    privateBoard
  );

  await setupPresence(code, uid);

  return {
    code,
    uid,
    privateBoard
  };
}

/* ============================================================
   PRESENCE
   ============================================================ */

export async function setupPresence(code, uid) {
  const connRef = ref(
    db,
    `rooms/${code}/players/${uid}`
  );

  const connectedRef =
    ref(db, '.info/connected');

  onValue(
    connectedRef,
    (snap) => {
      if (snap.val() === true) {

        onDisconnect(connRef).update({
          connected: false,
          lastSeen: serverTimestamp()
        });

        update(connRef, {
          connected: true
        });
      }
    }
  );
}

/* ============================================================
   ROOM SUBSCRIPTION
   ============================================================ */

export function subscribeRoom(code, callback) {
  const roomRef =
    ref(db, `rooms/${code}`);

  const listener =
    onValue(roomRef, (snap) => {

      const room = snap.val();

      // Send room data to the rest of the game
      callback(room);

      // ==========================================
      // START CHAT WHEN FRIEND GAME STARTS
      // ==========================================

      if (
        room &&
        room.status === 'playing' &&
        currentUid &&
        !currentChatRoom
      ) {

        const myPlayer =
          room.players?.[currentUid];

        startFriendChat(
          code,
          currentUid,
          myPlayer?.name || "Player"
        );
      }

      // ==========================================
      // STOP CHAT WHEN GAME IS FINISHED
      // ==========================================

      if (
        room &&
        room.status === 'finished'
      ) {
        closeFriendChat();
      }
    });

  return () =>
    off(
      roomRef,
      'value',
      listener
    );
}

/* ============================================================
   CONNECTION STATUS
   ============================================================ */

export function subscribeConnectionStatus(callback) {
  const connectedRef =
    ref(db, '.info/connected');

  const listener =
    onValue(
      connectedRef,
      (snap) => {
        callback(
          snap.val() === true
        );
      }
    );

  return () =>
    off(
      connectedRef,
      'value',
      listener
    );
}

/* ============================================================
   START GAME
   ============================================================ */

export async function hostAdvanceLobby(
  code,
  room
) {
  if (
    !room ||
    room.hostUid !== currentUid
  ) {
    return;
  }

  const players =
    room.players || {};

  const uids =
    Object.keys(players);

  if (
    room.status === 'waiting' &&
    uids.length === 2
  ) {
    await update(
      ref(db, `rooms/${code}`),
      {
        status: 'countdown'
      }
    );

    setTimeout(
      () =>
        startPlaying(
          code,
          uids
        ),
      COUNTDOWN_SECONDS * 1000
    );
  }
}

async function startPlaying(
  code,
  uids
) {
  const roomSnap =
    await get(
      ref(db, `rooms/${code}`)
    );

  const room =
    roomSnap.val();

  if (
    !room ||
    room.status !== 'countdown'
  ) {
    return;
  }

  const firstPlayer = uids[Math.floor(Math.random() * uids.length)];

  await update(ref(db, `rooms/${code}`), {
    status: 'playing',
    turn: firstPlayer,
    firstPlayer,
    lastNumber: null,
    lastSelectedBy: null,
    winner: null,
    // NOTE: "stake" and "round" are intentionally NOT touched here.
    // "stake" is write-once (set at room creation) and "round" is only
    // ever advanced by hostAdvanceRematch — re-writing either from this
    // update() would be rejected by firebase-rules.json and would fail
    // the ENTIRE multi-path update, breaking every game start.
  });

  if (
  currentUid &&
  uids.includes(currentUid)
) {
  const myPlayer =
    room.players?.[currentUid];

  const myName =
    myPlayer?.name || "Player";

  startFriendChat(
    code,
    currentUid,
    myName
  );
}
}

/* ============================================================
   SELECT NUMBER
   ============================================================ */

export async function selectNumber(
  code,
  room,
  uid,
  num
) {
  if (
    room.status !== 'playing'
  ) {
    throw new Error(
      'Game is not active.'
    );
  }

  if (
    room.turn !== uid
  ) {
    throw new Error(
      "It's not your turn."
    );
  }

  if (
    !Number.isInteger(num) ||
    num < 1 ||
    num > 25
  ) {
    throw new Error(
      'Invalid number.'
    );
  }

  if (
    room.calledNumbers &&
    room.calledNumbers[num]
  ) {
    throw new Error(
      'That number has already been called.'
    );
  }

  const opponentUid =
    Object.keys(room.players)
      .find(
        u => u !== uid
      );

  const updates = {};

  updates[`calledNumbers/${num}`] =
    true;

  updates.lastNumber = num;

  updates.lastSelectedBy = uid;

  updates.turn = opponentUid;

  await update(
    ref(db, `rooms/${code}`),
    updates
  );
}

/* ============================================================
   COMPUTE LINES
   ============================================================ */

export function computeMyLines(
  privateBoard,
  calledNumbers
) {
  if (!privateBoard) {
    return {
      count: 0,
      lines: []
    };
  }

  const markedSet =
    objectKeysToNumberSet(
      calledNumbers
    );

  return calculateCompletedLines(
    privateBoard,
    markedSet
  );
}

/* ============================================================
   REPORT LINES
   ============================================================ */

export async function reportLines(
  code,
  uid,
  count
) {
  await update(
    ref(
      db,
      `rooms/${code}/players/${uid}`
    ),
    {
      linesCompleted: count
    }
  );
}

/* ============================================================
   DECLARE WIN
   ============================================================ */

/**
 * Declares the winner AND increments their
 * temporary room win counter.
 *
 * Example:
 *
 * Game 1:
 *   Player A = 1 win
 *   Player B = 0 wins
 *
 * Game 2:
 *   Player A = 1 win
 *   Player B = 1 win
 *
 * The wins remain when requesting a rematch.
 * They disappear when the room is deleted.
 */

export async function declareWinner(
  code,
  uid
) {
  const roomRef =
    ref(db, `rooms/${code}`);

  /*
   * Read the room first.
   *
   * This prevents the same round from
   * awarding multiple wins if Firebase
   * sends several realtime updates.
   */

  const roomSnap =
    await get(roomRef);

  if (!roomSnap.exists()) {
    throw new Error(
      'Room not found.'
    );
  }

  const room =
    roomSnap.val();

  /*
   * Someone already won this round.
   */

  if (
    room.status === 'finished' &&
    room.winner
  ) {
    return;
  }

  const playerRef =
    ref(
      db,
      `rooms/${code}/players/${uid}`
    );

  const playerSnap =
    await get(playerRef);

  if (!playerSnap.exists()) {
    throw new Error(
      'Player not found.'
    );
  }

  const player =
    playerSnap.val();

  const currentWins =
    Number(player.wins || 0);

  /*
   * Finish the current game.
   */

  await update(
    roomRef,
    {
      status: 'finished',
      winner: uid,
    }
  );

  /*
   * Increment room leaderboard score.
   */

  await update(
    playerRef,
    {
      wins: currentWins + 1,

      readyForRematch: false,
    }
  );
}

/* ============================================================
   REQUEST REMATCH
   ============================================================ */

export async function requestRematch(
  code,
  uid
) {
  /*
   * IMPORTANT:
   * We generate a new board,
   * but DO NOT touch wins.
   */

  const privateBoard =
    generateBoard();

  await set(
    ref(
      db,
      `privateBoards/${code}/${uid}`
    ),
    privateBoard
  );

  await update(
    ref(
      db,
      `rooms/${code}/players/${uid}`
    ),
    {
      linesCompleted: 0,

      readyForRematch: true,

      // wins is intentionally NOT reset
    }
  );

  return privateBoard;
}
/* ============================================================
   FRIEND CHAT
   ============================================================ */

let currentChatRoom = null;
let currentChatUid = null;
let currentChatName = null;

export function startFriendChat(roomCode, uid, name) {
  currentChatRoom = roomCode;
  currentChatUid = uid;
  currentChatName = name || "Player";

  const chatBox = document.getElementById("friend-chat");

  // Show chat
  if (chatBox) {
    chatBox.style.display = "block";
  }

  listenToChat(roomCode, messages => {
    renderChatMessages(messages);
  });
}

export function closeFriendChat() {
  stopChat();

  currentChatRoom = null;
  currentChatUid = null;
  currentChatName = null;

  const chatBox = document.getElementById("friend-chat");

  if (chatBox) {
    chatBox.style.display = "none";
  }

  const panel = document.getElementById("chat-panel");

  if (panel) {
    panel.style.display = "none";
  }
}

function renderChatMessages(messages) {
  const container =
    document.getElementById("chat-messages");

  if (!container) return;

  container.innerHTML = "";

  messages.forEach(message => {
    const div = document.createElement("div");

    div.className =
      "chat-message" +
      (message.uid === currentChatUid ? " mine" : "");

    const name = document.createElement("div");
    name.className = "chat-name";
    name.textContent = message.name || "Player";

    const text = document.createElement("div");
    text.className = "chat-text";
    text.textContent = message.text || "";

    div.appendChild(name);
    div.appendChild(text);

    container.appendChild(div);
  });

  container.scrollTop = container.scrollHeight;
}


/* ============================================================
   CHAT BUTTONS
   ============================================================ */

document.addEventListener("DOMContentLoaded", () => {

  const toggle = document.getElementById("chat-toggle");
  const close = document.getElementById("chat-close");
  const panel = document.getElementById("chat-panel");
  const send = document.getElementById("chat-send");
  const input = document.getElementById("chat-input");

  if (toggle) {
    toggle.addEventListener("click", () => {

      if (!panel) return;

      panel.style.display =
        panel.style.display === "none"
          ? "flex"
          : "none";
    });
  }

  if (close) {
    close.addEventListener("click", () => {

      if (panel) {
        panel.style.display = "none";
      }
    });
  }

  async function sendMessage() {

    const text = input?.value.trim();

    if (!text) return;

    if (!currentChatRoom || !currentChatUid) {
      return;
    }

    try {

      await sendChatMessage(
        currentChatRoom,
        currentChatUid,
        currentChatName,
        text
      );

      input.value = "";
      input.focus();

    } catch (error) {

      console.error(
        "Chat message error:",
        error
      );

    }
  }

  if (send) {
    send.addEventListener(
      "click",
      sendMessage
    );
  }

  if (input) {
    input.addEventListener(
      "keydown",
      event => {

        if (event.key === "Enter") {
          event.preventDefault();
          sendMessage();
        }

      }
    );
  }

});
/* ============================================================
   START REMATCH
   ============================================================ */

export async function hostAdvanceRematch(
  code,
  room
) {
  if (
    !room ||
    room.hostUid !== currentUid
  ) {
    return;
  }

  if (
    room.status !== 'finished'
  ) {
    return;
  }

  const players =
    room.players || {};

  const uids =
    Object.keys(players);

  if (
    uids.length === 2 &&
    uids.every(
      u =>
        players[u]
          .readyForRematch
    )
  ) {

    const updates = {
      status: 'countdown',

      winner: null,

      lastNumber: null,

      lastSelectedBy: null,

      calledNumbers: null,

      round:
        (room.round || 1) + 1,
    };

    /*
     * Reset current-game state only.
     *
     * DO NOT reset wins.
     */

    updates[
      `players/${uids[0]}/readyForRematch`
    ] = false;

    updates[
      `players/${uids[0]}/linesCompleted`
    ] = 0;

    updates[
      `players/${uids[1]}/readyForRematch`
    ] = false;

    updates[
      `players/${uids[1]}/linesCompleted`
    ] = 0;

    await update(
      ref(db, `rooms/${code}`),
      updates
    );

    setTimeout(
      () =>
        startPlaying(
          code,
          uids
        ),
      COUNTDOWN_SECONDS * 1000
    );
  }
}

/* ============================================================
   LEAVE ROOM
   ============================================================ */

export async function leaveRoom(
  code,
  uid
) {
  if (!code || !uid) {
    return;
  }

  try {
    await update(
      ref(
        db,
        `rooms/${code}/players/${uid}`
      ),
      {
        connected: false,

        lastSeen:
          serverTimestamp()
      }
    );
  } catch (e) {
    // Room may already be gone.
  }
}