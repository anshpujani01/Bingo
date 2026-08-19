// utils.js — pure, framework-free helper functions. No Firebase, no DOM.

/** Fisher–Yates shuffle, returns a new array. */
export function shuffle(array) {
  const arr = array.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/** A random 5x5 arrangement of 1..25 as a flat 25-length array (row-major). This is the
 *  ONLY board type in the game — each player has exactly one, randomly arranged. */
export function generateBoard() {
  return shuffle(Array.from({ length: 25 }, (_, i) => i + 1));
}

/** Short, human-friendly room code (no ambiguous chars like 0/O, 1/I). */
export function generateRoomCode(length = 5) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < length; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

// All 12 possible bingo lines on a 5x5 grid, described by cell indices (0..24, row-major).
export const ALL_LINES = (() => {
  const lines = [];
  for (let r = 0; r < 5; r++) lines.push({ type: 'row', index: r, cells: [0, 1, 2, 3, 4].map(c => r * 5 + c) });
  for (let c = 0; c < 5; c++) lines.push({ type: 'col', index: c, cells: [0, 1, 2, 3, 4].map(r => r * 5 + c) });
  lines.push({ type: 'diag', index: 0, cells: [0, 6, 12, 18, 24] });
  lines.push({ type: 'diag', index: 1, cells: [4, 8, 12, 16, 20] });
  return lines;
})();

/**
 * Reliable, single source of truth for line completion.
 * @param {number[]} board - flat 25-number board (this player's PRIVATE board layout)
 * @param {Set<number>|number[]} markedNumbers - numbers that have been marked on this board
 *        (i.e. numbers the opponent has selected and given to this player)
 * @returns {{count:number, lines:Array<{type:string,index:number,cells:number[]}>}}
 *          count = total completed lines (each line counted exactly once, no double counting,
 *          no partial-line counting). lines = the completed line descriptors, for highlighting.
 */
export function calculateCompletedLines(board, markedNumbers) {
  const marked = markedNumbers instanceof Set ? markedNumbers : new Set(markedNumbers);
  const completed = [];
  for (const line of ALL_LINES) {
    let full = true;
    for (const idx of line.cells) {
      if (!marked.has(board[idx])) { full = false; break; }
    }
    if (full) completed.push(line);
  }
  return { count: completed.length, lines: completed };
}

/** Convenience: flat board -> [{num, idx, row, col}] for rendering. */
export function boardToCells(board) {
  return board.map((num, idx) => ({ num, idx, row: Math.floor(idx / 5), col: idx % 5 }));
}

/** Turns a calledNumbers/selectedNumbers-style map ({ "17": true, ... }) into a Set<number>. */
export function objectKeysToNumberSet(obj) {
  if (!obj) return new Set();
  return new Set(Object.keys(obj).map(Number));
}
