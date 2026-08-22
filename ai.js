// ai.js
// Strategic local Bingo AI
//
// Difficulty:
//   easy    = random
//   medium  = win + block + threat detection
//   hard    = strategic minimax-style search
//   extreme = deeper search, almost deterministic
//
// No Firebase / API / external AI required.

import { calculateCompletedLines, ALL_LINES } from './utils.js';

const BOARD_SIZE = 25;
const WIN_LINES = 5;

export class AI {
  constructor(difficulty = 'hard', privateBoard) {
    this.difficulty = difficulty;
    this.privateBoard = privateBoard;

    // Numbers that have already been called by either side.
    this.calledNumbers = new Set();

    this.linesCompleted = 0;
  }

  // ============================================================
  // SYNCHRONIZATION
  // ============================================================

  markNumber(num) {
    if (num == null) return this.linesCompleted;

    num = Number(num);

    this.calledNumbers.add(num);

    this.linesCompleted = this.getLineCount(
      this.privateBoard,
      this.calledNumbers
    );

    return this.linesCompleted;
  }

  syncCalledNumbers(numbers) {
    this.calledNumbers = new Set(numbers);

    this.linesCompleted = this.getLineCount(
      this.privateBoard,
      this.calledNumbers
    );
  }

  getAvailableNumbers(extraCalled = new Set()) {
    const blocked =
      extraCalled instanceof Set
        ? extraCalled
        : new Set(extraCalled);

    const available = [];

    for (let n = 1; n <= BOARD_SIZE; n++) {
      if (
        !this.calledNumbers.has(n) &&
        !blocked.has(n)
      ) {
        available.push(n);
      }
    }

    return available;
  }

  // ============================================================
  // MAIN DECISION
  // ============================================================

  decideMove(humanCalledNumbers = new Set(), humanPrivateBoard) {
    const humanCalled = this.toSet(humanCalledNumbers);

    // Synchronize AI's knowledge with the actual game.
    //
    // IMPORTANT:
    // Numbers selected by the human are also unavailable to AI.
    const sharedCalled = new Set([
      ...this.calledNumbers,
      ...humanCalled
    ]);

    this.calledNumbers = sharedCalled;

    const available = this.getAvailableNumbers(sharedCalled);

    if (available.length === 0) {
      return null;
    }

    switch (this.difficulty) {
      case 'easy':
        return this.chooseEasy(available);

      case 'medium':
        return this.chooseMedium(
          available,
          humanPrivateBoard,
          sharedCalled
        );

      case 'extreme':
        return this.chooseExtreme(
          available,
          humanPrivateBoard,
          sharedCalled
        );

      case 'hard':
      default:
        return this.chooseHard(
          available,
          humanPrivateBoard,
          sharedCalled
        );
    }
  }

  // ============================================================
  // EASY
  // ============================================================

  chooseEasy(available) {
    return available[
      Math.floor(Math.random() * available.length)
    ];
  }

  // ============================================================
  // MEDIUM
  // ============================================================

  chooseMedium(
    available,
    humanBoard,
    called
  ) {
    // Immediate AI win.
    const winningMove = this.findImmediateWin(
      this.privateBoard,
      available,
      called
    );

    if (winningMove !== null) {
      return winningMove;
    }

    // Immediate human threat.
    const humanWinningMove = this.findImmediateWin(
      humanBoard,
      available,
      called
    );

    if (humanWinningMove !== null) {
      return humanWinningMove;
    }

    let bestScore = -Infinity;
    let bestMoves = [];

    for (const move of available) {
      const aiAfter = this.addMove(called, move);

      const aiThreats = this.countWinningMoves(
        this.privateBoard,
        this.getAvailableFrom(aiAfter)
      );

      const humanThreats = this.countWinningMoves(
        humanBoard,
        this.getAvailableFrom(aiAfter)
      );

      const aiLines = this.getLineCount(
        this.privateBoard,
        aiAfter
      );

      const humanLines = this.getLineCount(
        humanBoard,
        aiAfter
      );

      let score = 0;

      score += aiLines * 100;
      score += aiThreats * 200;

      score -= humanLines * 100;
      score -= humanThreats * 250;

      if (aiThreats >= 2) {
        score += 500;
      }

      if (humanThreats >= 2) {
        score -= 700;
      }

      if (score > bestScore) {
        bestScore = score;
        bestMoves = [move];
      } else if (score === bestScore) {
        bestMoves.push(move);
      }
    }

    return this.randomFrom(bestMoves);
  }

  // ============================================================
  // HARD
  // ============================================================

  chooseHard(
    available,
    humanBoard,
    called
  ) {
    // First priority: immediate AI win.
    const winningMove = this.findImmediateWin(
      this.privateBoard,
      available,
      called
    );

    if (winningMove !== null) {
      return winningMove;
    }

    // Second priority: prevent immediate human win.
    const humanWinningMove = this.findImmediateWin(
      humanBoard,
      available,
      called
    );

    if (humanWinningMove !== null) {
      return humanWinningMove;
    }

    /*
     * Search depth 2:
     *
     * AI move
     *    ↓
     * Human best response
     *    ↓
     * Evaluate position
     */
    return this.minimaxRoot(
      available,
      humanBoard,
      called,
      2
    );
  }

  // ============================================================
  // EXTREME
  // ============================================================

  chooseExtreme(
    available,
    humanBoard,
    called
  ) {
    const winningMove = this.findImmediateWin(
      this.privateBoard,
      available,
      called
    );

    if (winningMove !== null) {
      return winningMove;
    }

    const humanWinningMove = this.findImmediateWin(
      humanBoard,
      available,
      called
    );

    if (humanWinningMove !== null) {
      return humanWinningMove;
    }

    /*
     * Deeper strategic search.
     *
     * AI
     * ↓
     * Human
     * ↓
     * AI
     * ↓
     * Human
     */
    return this.minimaxRoot(
      available,
      humanBoard,
      called,
      4
    );
  }

  // ============================================================
  // MINIMAX ROOT
  // ============================================================

  minimaxRoot(
    available,
    humanBoard,
    called,
    depth
  ) {
    let bestScore = -Infinity;
    let bestMoves = [];

    /*
     * Search every possible AI move.
     */
    for (const move of available) {
      const afterAI = this.addMove(
        called,
        move
      );

      // AI wins immediately.
      const aiLines = this.getLineCount(
        this.privateBoard,
        afterAI
      );

      if (aiLines >= WIN_LINES) {
        return move;
      }

      // Find human's best response.
      const humanMoves = this.getAvailableFrom(
        afterAI
      );

      let worstForAI = Infinity;

      if (humanMoves.length === 0) {
        worstForAI = this.evaluatePosition(
          afterAI,
          humanBoard
        );
      } else {
        for (const humanMove of humanMoves) {
          const afterHuman = this.addMove(
            afterAI,
            humanMove
          );

          const humanLines = this.getLineCount(
            humanBoard,
            afterHuman
          );

          // Human wins → extremely bad for AI.
          if (humanLines >= WIN_LINES) {
            worstForAI = -100000;
            break;
          }

          let score;

          if (depth > 1) {
            score = this.minimax(
              afterHuman,
              humanBoard,
              depth - 1,
              false,
              -Infinity,
              Infinity
            );
          } else {
            score = this.evaluatePosition(
              afterHuman,
              humanBoard
            );
          }

          worstForAI = Math.min(
            worstForAI,
            score
          );
        }
      }

      /*
       * We want the move whose WORST response
       * is still as good as possible.
       */
      if (worstForAI > bestScore) {
        bestScore = worstForAI;
        bestMoves = [move];
      } else if (worstForAI === bestScore) {
        bestMoves.push(move);
      }
    }

    /*
     * Hard is mostly deterministic.
     *
     * Extreme chooses the best move directly.
     */
    if (bestMoves.length === 0) {
      return available[0];
    }

    if (this.difficulty === 'extreme') {
      return bestMoves[0];
    }

    // Tiny randomness prevents identical games.
    return this.randomFrom(bestMoves);
  }

  // ============================================================
  // MINIMAX
  // ============================================================

  minimax(
    called,
    humanBoard,
    depth,
    maximizing,
    alpha,
    beta
  ) {
    const available =
      this.getAvailableFrom(called);

    if (
      depth <= 0 ||
      available.length === 0
    ) {
      return this.evaluatePosition(
        called,
        humanBoard
      );
    }

    const aiLines = this.getLineCount(
      this.privateBoard,
      called
    );

    const humanLines = this.getLineCount(
      humanBoard,
      called
    );

    if (aiLines >= WIN_LINES) {
      return 100000;
    }

    if (humanLines >= WIN_LINES) {
      return -100000;
    }

    if (maximizing) {
      let best = -Infinity;

      for (const move of available) {
        const next = this.addMove(
          called,
          move
        );

        const score = this.minimax(
          next,
          humanBoard,
          depth - 1,
          false,
          alpha,
          beta
        );

        best = Math.max(
          best,
          score
        );

        alpha = Math.max(
          alpha,
          best
        );

        if (beta <= alpha) {
          break;
        }
      }

      return best;
    }

    // Human tries to hurt AI.
    let best = Infinity;

    for (const move of available) {
      const next = this.addMove(
        called,
        move
      );

      const score = this.minimax(
        next,
        humanBoard,
        depth - 1,
        true,
        alpha,
        beta
      );

      best = Math.min(
        best,
        score
      );

      beta = Math.min(
        beta,
        best
      );

      if (beta <= alpha) {
        break;
      }
    }

    return best;
  }

  // ============================================================
  // POSITION EVALUATION
  // ============================================================

  evaluatePosition(
    called,
    humanBoard
  ) {
    const aiLines = this.getLineCount(
      this.privateBoard,
      called
    );

    const humanLines = this.getLineCount(
      humanBoard,
      called
    );

    if (aiLines >= WIN_LINES) {
      return 100000;
    }

    if (humanLines >= WIN_LINES) {
      return -100000;
    }

    let score = 0;

    // Completed lines.
    score += aiLines * 1000;
    score -= humanLines * 1000;

    // Number of future winning moves.
    const available =
      this.getAvailableFrom(called);

    const aiThreats =
      this.countWinningMoves(
        this.privateBoard,
        available
      );

    const humanThreats =
      this.countWinningMoves(
        humanBoard,
        available
      );

    /*
     * Threats are extremely important.
     */
    score += aiThreats * 350;
    score -= humanThreats * 450;

    // Double threat.
    if (aiThreats >= 2) {
      score += 1000;
    }

    // Triple threat.
    if (aiThreats >= 3) {
      score += 2000;
    }

    // Opponent double threat.
    if (humanThreats >= 2) {
      score -= 1800;
    }

    /*
     * Evaluate partially completed lines.
     */
    score += this.partialLineScore(
      this.privateBoard,
      called
    );

    score -= this.partialLineScore(
      humanBoard,
      called
    );

    return score;
  }

  // ============================================================
  // IMMEDIATE WIN
  // ============================================================

  findImmediateWin(
    board,
    available,
    called
  ) {
    for (const num of available) {
      const test = this.addMove(
        called,
        num
      );

      const lines = this.getLineCount(
        board,
        test
      );

      if (lines >= WIN_LINES) {
        return num;
      }
    }

    return null;
  }

  // ============================================================
  // COUNT WINNING MOVES
  // ============================================================

  countWinningMoves(
    board,
    available
  ) {
    let count = 0;

    for (const num of available) {
      const test = new Set(
        this.calledNumbers
      );

      test.add(num);

      const lines = this.getLineCount(
        board,
        test
      );

      if (lines >= WIN_LINES) {
        count++;
      }
    }

    return count;
  }

  // ============================================================
  // PARTIAL LINE SCORE
  // ============================================================

  partialLineScore(
    board,
    called
  ) {
    let score = 0;

    for (const line of ALL_LINES) {
      let marked = 0;

      for (const idx of line.cells) {
        if (called.has(board[idx])) {
          marked++;
        }
      }

      /*
       * Exponential weighting.
       *
       * 4 marked is MUCH more valuable
       * than 1 marked.
       */
      if (marked === 4) {
        score += 500;
      } else if (marked === 3) {
        score += 120;
      } else if (marked === 2) {
        score += 25;
      } else if (marked === 1) {
        score += 4;
      }
    }

    return score;
  }

  // ============================================================
  // UTILITIES
  // ============================================================

  getLineCount(board, called) {
    return calculateCompletedLines(
      board,
      called
    ).count;
  }

  getAvailableFrom(called) {
    const result = [];

    for (let n = 1; n <= BOARD_SIZE; n++) {
      if (!called.has(n)) {
        result.push(n);
      }
    }

    return result;
  }

  addMove(called, num) {
    const next = new Set(called);
    next.add(num);
    return next;
  }

  toSet(value) {
    if (value instanceof Set) {
      return new Set(value);
    }

    if (Array.isArray(value)) {
      return new Set(value);
    }

    return new Set();
  }

  randomFrom(array) {
    if (!array.length) {
      return null;
    }

    return array[
      Math.floor(
        Math.random() * array.length
      )
    ];
  }

  hasWon() {
    return (
      this.getLineCount(
        this.privateBoard,
        this.calledNumbers
      ) >= WIN_LINES
    );
  }
}

// ================================================================
// THINKING DELAY
// ================================================================

export function sleep(ms) {
  return new Promise(
    resolve => setTimeout(resolve, ms)
  );
}

export function getAIThinkingDelay() {
  return 800 + Math.random() * 700;
}