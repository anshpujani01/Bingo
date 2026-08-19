// game.js — all Firebase Realtime Database interactions live here.
// Nothing in ui.js or app.js talks to Firebase directly.
//
// DATA MODEL (see firebase-rules.json + README.md for the full explanation):
//   /rooms/{code}                       — public room state, readable by room members
//   /rooms/{code}/calledNumbers         — ONE shared list of every number either player has
//                                          called. This is the ONLY marking source — it marks
//                                          BOTH players' private boards, and a number that's
//                                          already in it can never be called again by anyone.
//   /rooms/{code}/players/{uid}         — public per-player state: name, connected, lines,
//                                          rematch flag. NO board data lives here at all.
//   /privateBoards/{code}/{uid}         — SEPARATE top level path, readable ONLY by that uid.
//                                          This is the player's ONE 5x5 board (random 1-25).
//                                          There is no public/selection board and no
//                                          opponent-board concept anywhere in this app.
//
// Private boards live in their own top-level tree (not nested inside /rooms) on purpose:
// Realtime Database read/write permissions cascade downward from whichever ancestor grants them,
// so a broadly-readable /rooms/{code} node could never safely contain a secret leaf underneath it.
// Splitting the tree in two lets each half have the rule it actually needs.

import {
  db, auth, ref, set, get, update, onValue, off, onDisconnect,
  serverTimestamp, remove, signInAnonymously, onAuthStateChanged
} from './firebase.js';
import { generateBoard, generateRoomCode, calculateCompletedLines, objectKeysToNumberSet } from './utils.js';

const COUNTDOWN_SECONDS = 3;

let currentUid = null;

/** Sign in anonymously (or resolve immediately if already signed in). */
export function ensureAuth() {
  return new Promise((resolve, reject) => {
    if (auth.currentUser) {
      currentUid = auth.currentUser.uid;
      resolve(currentUid);
      return;
    }
    const unsub = onAuthStateChanged(auth, (user) => {
      if (user) {
        currentUid = user.uid;
        unsub();
        resolve(user.uid);
      }
    }, reject);
    signInAnonymously(auth).catch(reject);
  });
}

export function getUid() {
  return currentUid;
}

function freshPlayerPublic(name) {
  return {
    name,
    joinedAt: serverTimestamp(),
    connected: true,
    linesCompleted: 0,
    readyForRematch: false,
  };
}

/** Create a new room. Returns { code, uid, privateBoard }. */
export async function createRoom(name) {
  const uid = await ensureAuth();
  let code;
  for (let attempt = 0; attempt < 5; attempt++) {
    code = generateRoomCode();
    const snap = await get(ref(db, `rooms/${code}`));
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
    players: { [uid]: freshPlayerPublic(name) },
  };
  const privateBoard = generateBoard();
  await set(ref(db, `rooms/${code}`), room);
  await set(ref(db, `privateBoards/${code}/${uid}`), privateBoard);
  await setupPresence(code, uid);
  return { code, uid, privateBoard };
}

/** Join an existing room. Returns { code, uid, privateBoard }. Throws a descriptive Error on failure. */
export async function joinRoom(code, name) {
  code = (code || '').trim().toUpperCase();
  const uid = await ensureAuth();
  const roomRef = ref(db, `rooms/${code}`);
  const snap = await get(roomRef);
  if (!snap.exists()) throw new Error('Room not found. Check the code and try again.');
  const room = snap.val();
  const players = room.players || {};
  const existingUids = Object.keys(players);

  if (existingUids.includes(uid)) {
    // Reconnecting to a room we were already part of — reuse the existing private board.
    await update(ref(db, `rooms/${code}/players/${uid}`), { connected: true });
    await setupPresence(code, uid);
    const boardSnap = await get(ref(db, `privateBoards/${code}/${uid}`));
    return { code, uid, privateBoard: boardSnap.val() };
  }

  if (existingUids.length >= 2) throw new Error('This room is already full.');
  if (room.status !== 'waiting') throw new Error('This game has already started.');

  const privateBoard = generateBoard();
  await set(ref(db, `rooms/${code}/players/${uid}`), freshPlayerPublic(name));
  await set(ref(db, `privateBoards/${code}/${uid}`), privateBoard);
  await setupPresence(code, uid);
  return { code, uid, privateBoard };
}

/** Presence: mark disconnected + timestamp automatically if the tab closes / connection drops. */
export async function setupPresence(code, uid) {
  const connRef = ref(db, `rooms/${code}/players/${uid}`);
  const connectedRef = ref(db, '.info/connected');
  onValue(connectedRef, (snap) => {
    if (snap.val() === true) {
      onDisconnect(connRef).update({ connected: false, lastSeen: serverTimestamp() });
      update(connRef, { connected: true });
    }
  });
}

/** Subscribe to the entire (public) room document. Returns an unsubscribe function. */
export function subscribeRoom(code, callback) {
  const roomRef = ref(db, `rooms/${code}`);
  const listener = onValue(roomRef, (snap) => callback(snap.val()));
  return () => off(roomRef, 'value', listener);
}

/** Subscribe to this client's own network connection status. */
export function subscribeConnectionStatus(callback) {
  const connectedRef = ref(db, '.info/connected');
  const listener = onValue(connectedRef, (snap) => callback(snap.val() === true));
  return () => off(connectedRef, 'value', listener);
}

/**
 * Host-only: once two players are present, move waiting -> countdown -> playing.
 * Safe to call repeatedly (e.g. on every room update) — it no-ops unless conditions are met.
 */
export async function hostAdvanceLobby(code, room) {
  if (!room || room.hostUid !== currentUid) return;
  const players = room.players || {};
  const uids = Object.keys(players);
  if (room.status === 'waiting' && uids.length === 2) {
    await update(ref(db, `rooms/${code}`), { status: 'countdown' });
    setTimeout(() => startPlaying(code, uids), COUNTDOWN_SECONDS * 1000);
  }
}

async function startPlaying(code, uids) {
  const roomSnap = await get(ref(db, `rooms/${code}`));
  const room = roomSnap.val();
  if (!room || room.status !== 'countdown') return; // guard against double-fire / rematch race
  const firstPlayer = uids[Math.floor(Math.random() * uids.length)];
  await update(ref(db, `rooms/${code}`), {
    status: 'playing',
    turn: firstPlayer,
    firstPlayer,
    lastNumber: null,
    lastSelectedBy: null,
    winner: null,
  });
}

/**
 * Called by the player whose turn it is when they tap a number DIRECTLY on their OWN
 * private board. There is no separate public board — the number tapped is immediately:
 *   1. Appended to the ONE shared `calledNumbers` list on the room (global, not per-player).
 *   2. Broadcast as `lastNumber` / `lastSelectedBy` so the opponent gets a live notification.
 * `calledNumbers` marks BOTH players' private boards, and — since it is one shared pool of
 * 1-25 — a number that has already been called (by either player) can never be called again
 * by anyone, even from the other player's board.
 */
export async function selectNumber(code, room, uid, num) {
  if (room.status !== 'playing') throw new Error('Game is not active.');
  if (room.turn !== uid) throw new Error("It's not your turn.");
  if (!Number.isInteger(num) || num < 1 || num > 25) throw new Error('Invalid number.');
  if (room.calledNumbers && room.calledNumbers[num]) throw new Error('That number has already been called.');

  const opponentUid = Object.keys(room.players).find(u => u !== uid);
  const updates = {};
  updates[`calledNumbers/${num}`] = true; // marks this number on BOTH private boards
  updates.lastNumber = num;
  updates.lastSelectedBy = uid;
  updates.turn = opponentUid;
  await update(ref(db, `rooms/${code}`), updates);
}

/**
 * Compute completed lines for a player using their own PRIVATE board + the room's shared
 * `calledNumbers` list. calledNumbers accumulates every number either player has ever
 * called, so a number marks BOTH private boards the instant it's called.
 */
export function computeMyLines(privateBoard, calledNumbers) {
  if (!privateBoard) return { count: 0, lines: [] };
  const markedSet = objectKeysToNumberSet(calledNumbers);
  return calculateCompletedLines(privateBoard, markedSet);
}

/** Report this player's current line count (used for the opponent's "opponent lines: x/5" UI). */
export async function reportLines(code, uid, count) {
  await update(ref(db, `rooms/${code}/players/${uid}`), { linesCompleted: count });
}

/** Declare a win. Only succeeds while the game is still in progress. */
export async function declareWinner(code, uid) {
  await update(ref(db, `rooms/${code}`), { status: 'finished', winner: uid });
}

/** Ask for a rematch: a fresh random board for THIS player, flagged ready. Returns the new private board. */
export async function requestRematch(code, uid) {
  const privateBoard = generateBoard();
  await set(ref(db, `privateBoards/${code}/${uid}`), privateBoard);
  await update(ref(db, `rooms/${code}/players/${uid}`), {
    linesCompleted: 0,
    readyForRematch: true,
  });
  return privateBoard;
}

/** Host-only: once both players are ready for a rematch, restart the round. */
export async function hostAdvanceRematch(code, room) {
  if (!room || room.hostUid !== currentUid) return;
  if (room.status !== 'finished') return;
  const players = room.players || {};
  const uids = Object.keys(players);
  if (uids.length === 2 && uids.every(u => players[u].readyForRematch)) {
    const updates = {
      status: 'countdown',
      winner: null,
      lastNumber: null,
      lastSelectedBy: null,
      calledNumbers: null, // clear the shared called-numbers list for the new round
      round: (room.round || 1) + 1,
    };
    updates[`players/${uids[0]}/readyForRematch`] = false;
    updates[`players/${uids[1]}/readyForRematch`] = false;
    await update(ref(db, `rooms/${code}`), updates);
    setTimeout(() => startPlaying(code, uids), COUNTDOWN_SECONDS * 1000);
  }
}

/** Explicit "Exit Room" — marks us as gone. */
export async function leaveRoom(code, uid) {
  if (!code || !uid) return;
  try {
    await update(ref(db, `rooms/${code}/players/${uid}`), { connected: false, lastSeen: serverTimestamp() });
  } catch (e) { /* room may already be gone */ }
}
