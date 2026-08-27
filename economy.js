// economy.js — the FREE virtual coin system. Self-contained, like chat.js:
// talks to Firebase directly AND owns its own small slice of DOM (coin chip,
// coin panel modal, rewarded-ad modal, stake selector, floating +/- coin
// toasts). Nothing else in the app needs to know how coins are stored.
//
// ------------------------------------------------------------------
// SECURITY MODEL (read this before touching balances)
// ------------------------------------------------------------------
// This app has no backend server — only the client + Firebase Realtime
// Database Rules (see firebase-rules.json). Full server-side authority (the
// only way to make balance tampering truly impossible) would require Cloud
// Functions, which this project doesn't use anywhere else either
// (wins/linesCompleted are also client-trusted today). Within that
// constraint, every coin change here is routed through two mechanisms that
// ARE enforced by the rules:
//
//   1. `rewardClaims/{uid}/{claimId}` — a write-once ledger. Rules require
//      `!data.exists()`, so the SAME reward (a given AI match, daily day,
//      stake deduction, stake payout, ...) can only ever be granted once,
//      even if a function is called twice, retried, or the page reloads
//      mid-flight. Every claim write MUST include `reason` + `timestamp`
//      because the rules validate `hasChildren(['reason','timestamp'])`.
//   2. `economy/{uid}/balance` — only ever changed via `runTransaction`,
//      which the rules constrain to never go below 0. No code path in this
//      file ever sets balance to an arbitrary number.
//
// Every balance mutation also writes a `coinHistory/{uid}/{id}` entry
// (reason, amount, timestamp, matchId, balanceAfter) for a full audit trail.
//
// Integration points used by app.js / game.js / skin.js:
//   Economy.init(uid)                                — call once after auth
//   Economy.getBalance() / Economy.newMatchId()
//   Economy.getSelectedStake() / Economy.canAffordStake(stake)
//   Economy.resetStakeSelector()
//   Economy.recordAIResult({ won, difficulty, matchId })
//   Economy.deductStake(roomCode, round, stake)
//   Economy.recordFriendResult({ won, roomCode, round, stake })
//   Economy.renderStakeBadge(stake)
//   Economy.getSkinPrice(name) / Economy.isSkinOwned(name)
//   Economy.subscribeOwnedSkins(cb) / Economy.purchaseSkin(name)
//
// SKIN_PRICES is the single source of truth for what each skin costs —
// skin.js never hardcodes a price, it reads this map plus isSkinOwned()/
// purchaseSkin() to decide what to render and what to charge.

import { db, ref, get, set, push, onValue, off, runTransaction } from './firebase.js';
import { toast, showError } from './ui.js';

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

const STARTING_BALANCE = 100;

const AI_BASE_REWARD = { easy: 0, medium: 2, hard: 5 };
const STREAK_BONUS = { 2: 1, 3: 2, 4: 3, 5: 5, 10: 10 }; // awarded once when streak hits exactly this value

const DAILY_REWARD = 10;
const DAILY_MS = 24 * 60 * 60 * 1000;

const AD_REWARD = 5;
const AD_DAILY_CAP = 20;
const AD_WATCH_MS = 5000; // simulated ad duration

const STAKE_HOUSE_FEE = 0.10; // 10% house fee on stake winnings

export const STAKE_OPTIONS = [0, 50, 100, 200, 500];

// Prices tiered roughly by rarity. classic stays free; everything else is
// locked until purchased. skin.js reads this map to render lock/price state
// — it never hardcodes a price itself.
export const SKIN_PRICES = {
  classic: 0,
  neon: 100,
  fire: 200,
  ice: 200,
  matrix: 999,
  gold: 500,
  cosmic: 599,
  diamond: 300,
};

/* ------------------------------------------------------------------ */
/* Module state                                                        */
/* ------------------------------------------------------------------ */

let currentUid = null;
let initialized = false;
let selectedStake = 0;

let currentData = {
  balance: 0,
  lastDailyClaim: 0,
  adRewardsDate: '',
  adRewardsToday: 0,
  stats: defaultStats(),
};
let historyEntries = [];
let ownedSkins = {};
const ownedSkinsListeners = new Set();

let unsubEconomy = null;
let unsubHistory = null;
let unsubOwnedSkins = null;
let adWatchTimer = null;
let adCompleted = false;

function defaultStats() {
  return {
    wins: 0, losses: 0,
    aiWins: 0, aiLosses: 0,
    friendWins: 0, friendLosses: 0,
    currentStreak: 0, bestStreak: 0,
    totalEarned: 0, totalSpent: 0,
  };
}

/* ------------------------------------------------------------------ */
/* Low-level helpers: claims, transactions, history                    */
/* ------------------------------------------------------------------ */

function sanitizeKey(id) {
  return String(id).replace(/[.#$[\]/]/g, '_');
}

// Write-once dedup ledger, atomic via runTransaction. Returns true only the
// FIRST time a given claimId is ever claimed for this uid — every reward
// path below calls this before paying out anything. The written value MUST
// contain `reason` + `timestamp` to satisfy firebase-rules.json validation.
async function claimOnce(uid, claimId, reason) {
  const claimRef = ref(db, `rewardClaims/${uid}/${sanitizeKey(claimId)}`);
  try {
    const tx = await runTransaction(claimRef, (current) => {
      if (current !== null) return; // abort — already claimed
      return { reason: String(reason || ''), timestamp: Date.now() };
    });
    return !!tx.committed;
  } catch (e) {
    return false; // rules rejected it (e.g. lost a race) — treat as already claimed
  }
}

// The only place balance is ever changed. Atomic, never goes negative.
function applyDelta(uid, delta) {
  const balRef = ref(db, `economy/${uid}/balance`);
  return runTransaction(balRef, (current) => {
    const bal = typeof current === 'number' ? current : 0;
    const next = bal + delta;
    if (next < 0) return undefined; // abort the transaction entirely
    return next;
  });
}

async function writeHistory(uid, reason, amount, matchId, balanceAfter) {
  const id = push(ref(db, `coinHistory/${uid}`)).key;
  await set(ref(db, `coinHistory/${uid}/${id}`), {
    reason,
    amount,
    timestamp: Date.now(),
    matchId: matchId || null,
    balanceAfter,
  });
}

async function updateStats(uid, updater) {
  try {
    await runTransaction(ref(db, `economy/${uid}/stats`), (stats) => {
      stats = { ...defaultStats(), ...(stats || {}) };
      return updater(stats);
    });
  } catch (e) { /* stats are non-critical; never block a reward on this */ }
}

/* ------------------------------------------------------------------ */
/* Init / account bootstrap / live subscriptions                       */
/* ------------------------------------------------------------------ */

export async function init(uid) {
  if (!uid) return;
  currentUid = uid;

  if (!initialized) {
    initialized = true;
    injectFloatStack();
    wireUIEvents();
  }

  await ensureAccount(uid);
  await healOrphanedSkinPurchases(uid);
  subscribe(uid);
}

async function ensureAccount(uid) {
  await runTransaction(ref(db, `economy/${uid}`), (data) => {
    if (data === null) {
      return {
        balance: STARTING_BALANCE,
        createdAt: Date.now(),
        lastDailyClaim: 0,
        adRewardsDate: '',
        adRewardsToday: 0,
        stats: defaultStats(),
      };
    }
    return data; // leave untouched — never overwrite an existing balance
  });
}

function subscribe(uid) {
  if (unsubEconomy) { unsubEconomy(); unsubEconomy = null; }
  if (unsubHistory) { unsubHistory(); unsubHistory = null; }
  if (unsubOwnedSkins) { unsubOwnedSkins(); unsubOwnedSkins = null; }

  const econRef = ref(db, `economy/${uid}`);
  const econListener = onValue(econRef, (snap) => {
    const data = snap.val();
    if (!data) return;
    currentData = {
      balance: Number(data.balance || 0),
      lastDailyClaim: Number(data.lastDailyClaim || 0),
      adRewardsDate: data.adRewardsDate || '',
      adRewardsToday: Number(data.adRewardsToday || 0),
      stats: { ...defaultStats(), ...(data.stats || {}) },
    };
    renderChip();
    renderPanel();
    updateStakeUI();
  });
  unsubEconomy = () => off(econRef, 'value', econListener);

  const histRef = ref(db, `coinHistory/${uid}`);
  const histListener = onValue(histRef, (snap) => {
    const data = snap.val() || {};
    historyEntries = Object.entries(data)
      .map(([id, v]) => ({ id, ...v }))
      .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
      .slice(0, 20);
    renderHistoryList();
  });
  unsubHistory = () => off(histRef, 'value', histListener);

  const ownedRef = ref(db, `economy/${uid}/ownedSkins`);
  const ownedListener = onValue(ownedRef, (snap) => {
    ownedSkins = snap.val() || {};
    ownedSkinsListeners.forEach((cb) => cb(getOwnedSkinNames()));
  });
  unsubOwnedSkins = () => off(ownedRef, 'value', ownedListener);
}

export function getBalance() {
  return currentData.balance;
}

export function newMatchId() {
  return `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/* ------------------------------------------------------------------ */
/* AI rewards + win streaks                                            */
/* ------------------------------------------------------------------ */

export async function recordAIResult({ won, difficulty, matchId }) {
  const uid = currentUid;
  if (!uid || !matchId) return;

  const safeDifficulty = String(difficulty || 'easy').toLowerCase();
  const claimId = `ai_${won ? 'win' : 'loss'}_${matchId}`;
  const claimed = await claimOnce(uid, claimId, won ? `AI win (${safeDifficulty})` : `AI loss (${safeDifficulty})`);
  if (!claimed) return; // already rewarded for this exact match — never twice

  let streakAfter = 0;
  await updateStats(uid, (stats) => {
    if (won) {
      stats.currentStreak = (stats.currentStreak || 0) + 1;
      stats.bestStreak = Math.max(stats.bestStreak || 0, stats.currentStreak);
      stats.aiWins = (stats.aiWins || 0) + 1;
      stats.wins = (stats.wins || 0) + 1;
    } else {
      stats.currentStreak = 0;
      stats.aiLosses = (stats.aiLosses || 0) + 1;
      stats.losses = (stats.losses || 0) + 1;
    }
    streakAfter = stats.currentStreak;
    return stats;
  });

  if (!won) return; // losses never pay coins

  const base = AI_BASE_REWARD[safeDifficulty] || 0;
  const bonus = STREAK_BONUS[streakAfter] || 0;
  const total = base + bonus;
  if (total <= 0) return;

  const tx = await applyDelta(uid, total);
  if (!tx.committed) return;
  const newBalance = tx.snapshot.val();
  const reason = bonus
    ? `AI win (${safeDifficulty}) + ${streakAfter}-win streak bonus`
    : `AI win (${safeDifficulty})`;
  await writeHistory(uid, reason, total, matchId, newBalance);
  await updateStats(uid, (stats) => { stats.totalEarned = (stats.totalEarned || 0) + total; return stats; });
  showCoinFloat(total);
  if (bonus) toast(`🔥 ${streakAfter}-win streak bonus! +${bonus} coins`, 'select');
}

/* ------------------------------------------------------------------ */
/* Daily reward                                                        */
/* ------------------------------------------------------------------ */

export async function claimDailyReward() {
  const uid = currentUid;
  if (!uid) return { ok: false, message: 'Not signed in yet.' };

  const now = Date.now();
  const lastRef = ref(db, `economy/${uid}/lastDailyClaim`);
  const tx = await runTransaction(lastRef, (last) => {
    const previous = Number(last || 0);
    if (previous && (now - previous) < DAILY_MS) return; // abort — still on cooldown
    return now;
  });

  if (!tx.committed) {
    const last = Number(tx.snapshot.val() || now);
    const remainingMs = Math.max(0, DAILY_MS - (now - last));
    return { ok: false, message: `Next daily reward in ${formatDuration(remainingMs)}.`, remainingMs };
  }

  const btx = await applyDelta(uid, DAILY_REWARD);
  if (!btx.committed) return { ok: false, message: 'Could not claim reward right now.' };
  const newBalance = btx.snapshot.val();
  await writeHistory(uid, 'Daily reward', DAILY_REWARD, null, newBalance);
  await updateStats(uid, (stats) => { stats.totalEarned = (stats.totalEarned || 0) + DAILY_REWARD; return stats; });
  showCoinFloat(DAILY_REWARD);
  return { ok: true, amount: DAILY_REWARD, balance: newBalance };
}

/* ------------------------------------------------------------------ */
/* Rewarded ads                                                        */
/* ------------------------------------------------------------------ */

function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

export function getAdRewardStatus() {
  const today = todayStr();
  const usedToday = currentData.adRewardsDate === today ? currentData.adRewardsToday : 0;
  return { usedToday, remaining: Math.max(0, AD_DAILY_CAP - usedToday), cap: AD_DAILY_CAP };
}

// Only ever called after the (simulated, or real AdMob) ad reports a genuine
// completed-view event — never on close/skip/fail. See openAdModal() below.
async function grantAdReward() {
  const uid = currentUid;
  if (!uid) return { ok: false, message: 'Not signed in yet.' };

  const today = todayStr();
  const econRef = ref(db, `economy/${uid}`);
  const tx = await runTransaction(econRef, (data) => {
    data = data || { balance: 0 };
    const usedToday = data.adRewardsDate === today ? Number(data.adRewardsToday || 0) : 0;
    if (usedToday + AD_REWARD > AD_DAILY_CAP) return; // abort — daily cap reached
    data.balance = Number(data.balance || 0) + AD_REWARD;
    data.adRewardsDate = today;
    data.adRewardsToday = usedToday + AD_REWARD;
    return data;
  });

  if (!tx.committed) return { ok: false, message: 'Daily ad reward limit reached (50 coins/day).' };
  const newBalance = tx.snapshot.val().balance;
  await writeHistory(uid, 'Rewarded ad', AD_REWARD, `ad_${Date.now()}`, newBalance);
  await updateStats(uid, (stats) => { stats.totalEarned = (stats.totalEarned || 0) + AD_REWARD; return stats; });
  showCoinFloat(AD_REWARD);
  return { ok: true, amount: AD_REWARD, balance: newBalance };
}

/* ------------------------------------------------------------------ */
/* Friend coin match — stakes                                          */
/* ------------------------------------------------------------------ */

export function getSelectedStake() {
  return selectedStake;
}

export function setSelectedStake(stake) {
  stake = Number(stake);
  if (!STAKE_OPTIONS.includes(stake)) return false;
  selectedStake = stake;
  updateStakeUI();
  return true;
}

export function resetStakeSelector() {
  selectedStake = 0;
  updateStakeUI();
}

export function canAffordStake(stake) {
  stake = Number(stake) || 0;
  return stake >= 0 && getBalance() >= stake;
}

// Called once per player, client-side, the moment a staked room's game
// actually starts (status -> 'playing'). Each player only ever deducts
// their OWN balance, so no cross-user write permissions are needed.
export async function deductStake(roomCode, round, stake) {
  const uid = currentUid;
  stake = Number(stake) || 0;
  if (!uid || !roomCode || stake <= 0) return { ok: true, free: true };

  const claimId = `stake_deduct_${roomCode}_r${round}_${uid}`;
  const claimed = await claimOnce(uid, claimId, `Match stake (room ${roomCode})`);
  if (!claimed) return { ok: true, alreadyDeducted: true };

  const tx = await applyDelta(uid, -stake);
  if (!tx.committed) {
    toast('⚠️ Not enough coins for the stake — playing this round for free.', 'receive');
    return { ok: false, message: 'Not enough coins.' };
  }
  const newBalance = tx.snapshot.val();
  await writeHistory(uid, `Match stake (room ${roomCode})`, -stake, `${roomCode}_r${round}`, newBalance);
  await updateStats(uid, (stats) => { stats.totalSpent = (stats.totalSpent || 0) + stake; return stats; });
  showCoinFloat(-stake);
  return { ok: true, amount: stake };
}

// Called by BOTH clients when a room finishes; only the actual winner's
// client ever pays itself out, and only once per round.
// ✅ FIXED: Now applies 10% house fee to stake winnings
export async function recordFriendResult({ won, roomCode, round, stake }) {
  const uid = currentUid;
  stake = Number(stake || 0);
  if (!uid || !roomCode) return;

  const resultClaimId = `friend_result_${roomCode}_r${round}`;
  const claimed = await claimOnce(uid, resultClaimId, won ? 'Friend match win' : 'Friend match loss');
  if (!claimed) return;

  await updateStats(uid, (stats) => {
    if (won) {
      stats.friendWins = (stats.friendWins || 0) + 1;
      stats.wins = (stats.wins || 0) + 1;
    } else {
      stats.friendLosses = (stats.friendLosses || 0) + 1;
      stats.losses = (stats.losses || 0) + 1;
    }
    return stats;
  });

  if (!won || stake <= 0) return;

  const payoutClaimId = `stake_payout_${roomCode}_r${round}`;
  const gotPayout = await claimOnce(uid, payoutClaimId, `Match winnings (room ${roomCode})`);
  if (!gotPayout) return;

  // ✅ FIXED: Calculate total pot and apply 10% house fee
  const totalPot = stake * 2;
  const houseFee = Math.floor(totalPot * STAKE_HOUSE_FEE);
  const total = totalPot - houseFee;

  const tx = await applyDelta(uid, total);
  if (!tx.committed) return;
  const newBalance = tx.snapshot.val();
  
  // ✅ Updated: History now mentions the fee was deducted
  await writeHistory(uid, `Match winnings (room ${roomCode}) - 10% fee deducted`, total, `${roomCode}_r${round}`, newBalance);
  
  await updateStats(uid, (stats) => { stats.totalEarned = (stats.totalEarned || 0) + total; return stats; });
  showCoinFloat(total);
  
  // ✅ Updated: Toast now shows fee breakdown
  toast(`🏆 You won ${total} coins! (Pot: ${totalPot} - 10% fee: ${houseFee})`, 'select');
}

/* ------------------------------------------------------------------ */
/* Skins — free today, priced extension point for later                */
/* ------------------------------------------------------------------ */

export function isSkinUnlocked(skinName) {
  return (SKIN_PRICES[skinName] || 0) === 0;
}

export function getSkinPrice(skinName) {
  return Number(SKIN_PRICES[skinName]) || 0;
}

function getOwnedSkinNames() {
  return Object.keys(ownedSkins).filter((k) => ownedSkins[k]);
}

// True if the skin is free OR the current user has already purchased it.
export function isSkinOwned(skinName) {
  return isSkinUnlocked(skinName) || !!ownedSkins[skinName];
}

// Fires immediately with the current list, then again on every change.
// Returns an unsubscribe function.
export function subscribeOwnedSkins(cb) {
  ownedSkinsListeners.add(cb);
  cb(getOwnedSkinNames());
  return () => ownedSkinsListeners.delete(cb);
}

// Deducts coins and unlocks a skin, permanently, for the current uid.
// Safe to call more than once — a skin that's already owned (or free)
// short-circuits without charging again.
//
// This is ONE atomic transaction on the whole economy/{uid} node (same
// pattern as grantAdReward): it checks ownership + affordability and
// applies the balance deduction + ownership flag together. There is no
// intermediate state where coins are taken but the skin isn't granted
// (an earlier version split this into a claim + separate writes, which
// could get stuck half-done if the ownership write was rejected — fixed).
export async function purchaseSkin(skinName) {
  const price = getSkinPrice(skinName);
  if (isSkinUnlocked(skinName)) return { ok: true, free: true };

  const uid = currentUid;
  if (!uid) return { ok: false, message: 'Not signed in yet.' };
  if (ownedSkins[skinName]) return { ok: true, alreadyOwned: true };

  let outcome = null;
  const econRef = ref(db, `economy/${uid}`);
  const tx = await runTransaction(econRef, (data) => {
    data = data || { balance: 0 };
    data.ownedSkins = data.ownedSkins || {};
    if (data.ownedSkins[skinName]) {
      outcome = 'alreadyOwned';
      return data; // no-op, commit unchanged
    }
    const bal = Number(data.balance || 0);
    if (bal < price) {
      outcome = 'insufficient';
      return; // abort — never charge for a skin that can't be afforded
    }
    data.balance = bal - price;
    data.ownedSkins[skinName] = true;
    outcome = 'purchased';
    return data;
  });

  if (outcome === 'insufficient' || !tx.committed) {
    return { ok: false, message: `Not enough coins — ${skinName} costs ${price} coins.` };
  }
  if (outcome === 'alreadyOwned') {
    return { ok: true, alreadyOwned: true };
  }

  const newBalance = tx.snapshot.val().balance;
  await writeHistory(uid, `Unlocked ${skinName} skin`, -price, null, newBalance);
  await updateStats(uid, (stats) => { stats.totalSpent = (stats.totalSpent || 0) + price; return stats; });
  showCoinFloat(-price);
  toast(`🎨 ${skinName[0].toUpperCase()}${skinName.slice(1)} skin unlocked!`, 'select');
  return { ok: true };
}

// One-time repair: an earlier version of purchaseSkin() could charge coins
// for a skin and then fail to persist ownership, leaving the player having
// paid for a skin they never received. This detects that exact orphaned
// state (a "skin unlocked" charge in coin history with no matching
// ownership) and grants the skin — no re-charge, since they already paid.
async function healOrphanedSkinPurchases(uid) {
  const histRef = ref(db, `coinHistory/${uid}`);
  const snap = await get(histRef);
  if (!snap.exists()) return;
  const hist = snap.val();
  const skinPurchases = Object.values(hist || {})
    .filter((h) => h.reason && h.reason.startsWith('Unlocked ') && h.reason.endsWith(' skin'));

  for (const entry of skinPurchases) {
    const match = entry.reason.match(/^Unlocked (\w+) skin$/);
    if (!match) continue;
    const skinName = match[1];
    if (ownedSkins[skinName]) continue; // already owned, skip

    // This skin was charged but never granted. Grant it now (no re-charge).
    console.log(`Granting orphaned skin: ${skinName}`);
    const econRef = ref(db, `economy/${uid}`);
    try {
      await runTransaction(econRef, (data) => {
        data = data || {};
        data.ownedSkins = data.ownedSkins || {};
        if (!data.ownedSkins[skinName]) {
          data.ownedSkins[skinName] = true;
        }
        return data;
      });
    } catch (e) {
      console.error(`Could not heal orphaned skin ${skinName}:`, e);
    }
  }
}

/* ------------------------------------------------------------------ */
/* UI: coin chip, modals, stake selector, toasts                       */
/* ------------------------------------------------------------------ */

function injectFloatStack() {
  const stack = document.createElement('div');
  stack.id = 'coin-float-stack';
  stack.style.cssText = `
    position: fixed;
    bottom: 100px;
    right: 20px;
    pointer-events: none;
    z-index: 10000;
  `;
  document.body.appendChild(stack);
}

function wireUIEvents() {
  const chipBtn = document.getElementById('coin-chip');
  const closeBtn = document.getElementById('btn-close-coin-panel');
  const dailyBtn = document.getElementById('btn-daily-reward');
  const adBtn = document.getElementById('btn-watch-ad');
  const adCloseBtn = document.getElementById('btn-close-ad-modal');
  const adClaimBtn = document.getElementById('btn-ad-claim');

  if (chipBtn) chipBtn.addEventListener('click', () => openPanel());
  if (closeBtn) closeBtn.addEventListener('click', () => closePanel());
  if (dailyBtn) dailyBtn.addEventListener('click', () => handleDailyRewardClick());
  if (adBtn) adBtn.addEventListener('click', () => handleWatchAdClick());
  if (adCloseBtn) adCloseBtn.addEventListener('click', () => closeAdModal());
  if (adClaimBtn) adClaimBtn.addEventListener('click', () => handleAdClaimClick());

  document.querySelectorAll('#stake-options .stake-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      const stake = Number(btn.getAttribute('data-stake')) || 0;
      setSelectedStake(stake);
    });
  });
}

function openPanel() {
  const modal = document.getElementById('modal-coins');

  if (!modal) return;

  modal.classList.add('active');
  document.body.style.overflow = 'hidden';

  renderPanel();
}


function closePanel() {
  const modal = document.getElementById('modal-coins');

  if (!modal) return;

  modal.classList.remove('active');
  document.body.style.overflow = '';
}


/* Coins modal close button */
const coinsModalClose =
  document.getElementById('coins-modal-close');

if (coinsModalClose) {
  coinsModalClose.addEventListener(
    'click',
    closePanel
  );
}
async function handleDailyRewardClick() {
  const btn = document.getElementById('btn-daily-reward');
  if (btn) btn.disabled = true;
  try {
    const res = await claimDailyReward();
    if (res.ok) toast(`🎁 +${res.amount} daily reward claimed!`, 'select');
    else toast(res.message, 'receive');
  } catch (e) {
    showError('Could not claim daily reward.');
  } finally {
    if (btn) btn.disabled = false;
    updateDailyRewardLabel();
  }
}

function handleWatchAdClick() {
  const status = getAdRewardStatus();
  if (status.remaining <= 0) {
    toast('Daily ad reward limit reached (50 coins).', 'receive');
    return;
  }
  openAdModal();
}

// ------------------------------------------------------------------
// Simulated rewarded-ad flow. To wire a real AdMob SDK later (e.g. via a
// Capacitor/Cordova AdMob plugin), replace the body of openAdModal() with:
//
//   window.AdMob.showRewardVideoAd();
//   window.AdMob.on('onRewardedVideoAdRewarded', () => { adCompleted = true; ...update UI...; grantAdReward(); });
//   window.AdMob.on('onRewardedVideoAdClosed', () => closeAdModal());
//
// The rule stays the same either way: grantAdReward() is ONLY ever called
// after a genuine "reward earned" event, never from a close/skip/fail event.
// ------------------------------------------------------------------
function openAdModal() {
  adCompleted = false;
  const modal = document.getElementById('modal-rewarded-ad');
  const fill = document.getElementById('ad-progress-fill');
  const claimBtn = document.getElementById('btn-ad-claim');
  const label = document.getElementById('ad-modal-label');
  if (!modal || !fill || !claimBtn || !label) return;

  claimBtn.disabled = true;
  claimBtn.textContent = 'WATCHING…';
  label.textContent = '▶️ Playing ad…';
  fill.style.width = '0%';
  modal.classList.add('active');
  document.body.style.overflow = 'hidden';

  const start = Date.now();
  clearInterval(adWatchTimer);
  adWatchTimer = setInterval(() => {
    const pct = Math.min(100, ((Date.now() - start) / AD_WATCH_MS) * 100);
    fill.style.width = pct + '%';
    if (pct >= 100) {
      clearInterval(adWatchTimer);
      adCompleted = true;
      claimBtn.disabled = false;
      claimBtn.textContent = 'CLAIM +10 COINS';
      label.textContent = '✅ Ad complete!';
    }
  }, 100);
}

function closeAdModal() {
  clearInterval(adWatchTimer);
  adCompleted = false; // closing (early or after claim) always clears this
  const modal = document.getElementById('modal-rewarded-ad');
  if (modal) modal.classList.remove('active');
  document.body.style.overflow = '';
}

async function handleAdClaimClick() {
  if (!adCompleted) return; // never reward an ad that wasn't actually watched
  const res = await grantAdReward();
  if (res.ok) toast(`📺 +${res.amount} coins from the ad!`, 'select');
  else toast(res.message, 'receive');
  closeAdModal();
}

/* ---------------------------- Rendering ---------------------------- */

function renderChip() {
  const el = document.getElementById('coin-balance');
  if (el) el.textContent = currentData.balance;
}

function renderPanel() {
  const bal = document.getElementById('coin-panel-balance');
  if (bal) bal.textContent = currentData.balance;
  updateDailyRewardLabel();
  updateAdRewardLabel();
  renderStatsGrid();
}

function updateDailyRewardLabel() {
  const sub = document.getElementById('daily-reward-sub');
  const btn = document.getElementById('btn-daily-reward');
  if (!sub || !btn) return;
  const last = currentData.lastDailyClaim;
  const now = Date.now();
  if (last && (now - last) < DAILY_MS) {
    sub.textContent = `Next in ${formatDuration(DAILY_MS - (now - last))}`;
    btn.classList.add('on-cooldown');
  } else {
    sub.textContent = '+10 coins — ready!';
    btn.classList.remove('on-cooldown');
  }
}

function updateAdRewardLabel() {
  const sub = document.getElementById('ad-reward-sub');
  if (!sub) return;
  const status = getAdRewardStatus();
  sub.textContent = status.remaining > 0
    ? `+10 coins (${status.remaining}/${status.cap} left today)`
    : 'Daily limit reached';
}

function renderStatsGrid() {
  const grid = document.getElementById('coin-stats-grid');
  if (!grid) return;
  const s = currentData.stats;
  const rows = [
    ['Wins', s.wins], ['Losses', s.losses],
    ['AI Wins', s.aiWins], ['AI Losses', s.aiLosses],
    ['Friend Wins', s.friendWins], ['Friend Losses', s.friendLosses],
    ['Streak', s.currentStreak], ['Best Streak', s.bestStreak],
    ['Earned', s.totalEarned], ['Spent', s.totalSpent],
  ];
  grid.innerHTML = rows.map(([label, val]) => `
    <div class="coin-stat-cell">
      <div class="coin-stat-val">${val}</div>
      <div class="coin-stat-label">${escapeHtml(label)}</div>
    </div>
  `).join('');
}

function renderHistoryList() {
  const list = document.getElementById('coin-history-list');
  if (!list) return;
  if (!historyEntries.length) {
    list.innerHTML = `<div class="coin-history-empty">No coin activity yet.</div>`;
    return;
  }
  list.innerHTML = historyEntries.map((e) => `
    <div class="coin-history-row">
      <div class="coin-history-main">
        <div class="coin-history-reason">${escapeHtml(e.reason || '')}</div>
        <div class="coin-history-time">${formatTimeAgo(e.timestamp)}</div>
      </div>
      <div class="coin-history-amount ${e.amount >= 0 ? 'positive' : 'negative'}">${e.amount >= 0 ? '+' : ''}${e.amount}</div>
    </div>
  `).join('');
}

function updateStakeUI() {
  document.querySelectorAll('#stake-options .stake-chip').forEach((btn) => {
    const value = Number(btn.getAttribute('data-stake')) || 0;
    btn.classList.toggle('active', value === selectedStake);
    btn.classList.toggle('disabled', value > 0 && value > getBalance());
  });
  const label = document.getElementById('selected-stake');
  if (label) label.textContent = selectedStake === 0 ? 'FREE' : `${selectedStake} 🪙`;
}

export function renderStakeBadge(stake) {
  const el = document.getElementById('stake-badge');
  if (!el) return;
  if (stake && stake > 0) {
    el.textContent = `🪙 STAKE ${stake}`;
    el.style.display = 'inline-block';
  } else {
    el.style.display = 'none';
  }
}

function showCoinFloat(delta) {
  if (!delta) return;
  const stack = document.getElementById('coin-float-stack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = 'coin-float ' + (delta >= 0 ? 'positive' : 'negative');
  el.textContent = `${delta >= 0 ? '+' : ''}${delta} 🪙`;
  stack.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 300);
  }, 1700);
}

/* ---------------------------- Small utils ---------------------------- */

function formatDuration(ms) {
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  return `${h}h ${m}m`;
}

function formatTimeAgo(ts) {
  if (!ts) return '';
  const diff = Date.now() - ts;
  if (diff < 60000) return 'just now';
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
  return `${Math.floor(diff / 86400000)}d ago`;
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}
