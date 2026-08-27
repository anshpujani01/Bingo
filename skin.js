// skin.js — Premium board skin system
// Manages skin selection, persistence, and UI.
//
// Ownership model: `classic` is always free/unlocked. Every other skin is
// locked until purchased via Economy.purchaseSkin(), which deducts coins
// and persists ownership under economy/{uid}/ownedSkins/{skin} in Firebase
// (see economy.js + firebase-rules.json — a skin can only ever become
// "owned" after a matching paid claim exists, so this can't be bypassed
// by editing local state). Ownership therefore follows the player's
// account across refreshes and devices. The currently EQUIPPED skin
// (which owned skin is actively applied to the board) stays in
// localStorage as before — that's just a per-device display preference,
// not something that needs to be paid for or synced.

import * as Economy from './economy.js';
import { toast, showError } from './ui.js';

const SKIN_CONFIG = {
  classic: {
    name: 'Classic',
    emoji: '✨',
    desc: 'Clean & Premium',
    rarity: 'FREE',
    color: '#6b5eff',
  },
  neon: {
    name: 'Neon Cyber',
    emoji: '⚡',
    desc: 'Futuristic Glow',
    rarity: 'RARE',
    color: '#00d4ff',
  },
  fire: {
    name: 'Fire',
    emoji: '🔥',
    desc: 'Blazing Inferno',
    rarity: 'EPIC',
    color: '#ff6b35',
  },
  gold: {
    name: 'Gold',
    emoji: '👑',
    desc: 'Royal Luxury',
    rarity: 'LEGENDARY',
    color: '#ffd700',
  },
  ice: {
    name: 'Ice',
    emoji: '❄️',
    desc: 'Frozen Elegance',
    rarity: 'EPIC',
    color: '#00e5ff',
  },
  diamond: {
    name: 'Diamond',
    emoji: '💎',
    desc: 'Supreme Luxury',
    rarity: 'MYTHIC',
    color: '#d0feff',
  },
  cosmic: {
    name: 'Galaxy',
    emoji: '🌌',
    desc: 'Cosmic Expanse',
    rarity: 'LEGENDARY',
    color: '#a78bfa',
  },
  matrix: {
    name: 'Matrix',
    emoji: '🟢',
    desc: 'Digital Cipher',
    rarity: 'EPIC',
    color: '#00ff41',
  },

};

const STORAGE_KEY = 'bingoDuelSkin';
let currentSkin = 'classic';
let ownedSkinNames = ['classic']; // updated live by Economy.subscribeOwnedSkins
let purchaseInFlight = null; // skin name currently mid-purchase, to block double-clicks

export function initSkinSystem() {
  // Load saved skin or default to classic. This may be a skin we don't
  // actually own yet (e.g. saved before purchases existed, or from another
  // account) — ownedSkinNames starts as just ['classic'] until Economy's
  // subscription reports the real list, at which point enforceOwnership()
  // below will fall back to classic if the saved skin turns out unowned.
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved && SKIN_CONFIG[saved]) {
    currentSkin = saved;
  }
  applySkinVisuals(currentSkin);
  setupSkinButton();

  // Live ownership feed — fires immediately with whatever's cached, then
  // again every time a purchase completes (including on other tabs/devices).
  Economy.subscribeOwnedSkins((owned) => {
    ownedSkinNames = owned.length ? owned : ['classic'];
    enforceOwnership();
    updateSkinSelectorUI();
  });
}

function isOwned(skinName) {
  return Economy.isSkinOwned(skinName) || ownedSkinNames.includes(skinName);
}

// If the currently-equipped skin turns out not to be owned (stale
// localStorage, different account, etc.), fall back to the free skin.
function enforceOwnership() {
  if (!isOwned(currentSkin)) {
    applySkin('classic');
  }
}

export function applySkin(skinName) {
  if (!SKIN_CONFIG[skinName]) return;
  if (!isOwned(skinName)) return; // never apply a skin the player hasn't unlocked
  applySkinVisuals(skinName);
}

function applySkinVisuals(skinName) {
  currentSkin = skinName;
  const grid = document.getElementById('private-grid');
  if (grid) {
    grid.setAttribute('data-skin', skinName);
  }
  localStorage.setItem(STORAGE_KEY, skinName);
  updateSkinSelectorUI();
}

export function getCurrentSkin() {
  return currentSkin;
}

function setupSkinButton() {
  const btn = document.getElementById('btn-skins');
  if (btn) {
    btn.addEventListener('click', () => openSkinSelector());
  }
}

function openSkinSelector() {
  const modal = document.getElementById('modal-skins');
  if (!modal) return;

  // Show modal
  modal.classList.add('active');
  document.body.style.overflow = 'hidden';

  // Close on backdrop click
  const backdrop = modal.querySelector('.skin-modal-backdrop');
  if (backdrop) {
    backdrop.addEventListener('click', closeSkinSelector, { once: true });
  }

  // Close on X button
  const closeBtn = modal.querySelector('.skin-modal-close');
  if (closeBtn) {
    closeBtn.addEventListener('click', closeSkinSelector, { once: true });
  }

  // Setup skin card clicks (wired once; guarded against double-binding)
  document.querySelectorAll('.skin-card').forEach((card) => {
    if (card.dataset.wired === '1') return;
    card.dataset.wired = '1';
    const skinName = card.getAttribute('data-skin');
    if (!skinName || !SKIN_CONFIG[skinName]) return;
    card.addEventListener('click', () => handleCardClick(skinName));
  });

  updateSkinSelectorUI();
}

async function handleCardClick(skinName) {
  if (isOwned(skinName)) {
    applySkin(skinName);
    return;
  }

  // Locked — attempt a purchase.
  if (purchaseInFlight) return; // ignore rapid double-clicks mid-purchase
  const price = Economy.getSkinPrice(skinName);
  const cfg = SKIN_CONFIG[skinName];

  const confirmed = window.confirm(`Unlock ${cfg.name} for ${price} coins?`);
  if (!confirmed) return;

  purchaseInFlight = skinName;
  updateSkinSelectorUI();
  try {
    const res = await Economy.purchaseSkin(skinName);
    if (res.ok) {
      applySkin(skinName);
    } else {
      showError(res.message || 'Could not unlock that skin.');
    }
  } catch (e) {
    showError('Could not unlock that skin.');
  } finally {
    purchaseInFlight = null;
    updateSkinSelectorUI();
  }
}

function closeSkinSelector() {
  const modal = document.getElementById('modal-skins');
  if (modal) {
    modal.classList.remove('active');
    document.body.style.overflow = '';
  }
}

function updateSkinSelectorUI() {
  document.querySelectorAll('.skin-card').forEach((card) => {
    const skinName = card.getAttribute('data-skin');
    if (!skinName || !SKIN_CONFIG[skinName]) return;

    const owned = isOwned(skinName);
    const isPurchasing = purchaseInFlight === skinName;

    card.classList.toggle('active', skinName === currentSkin);
    card.classList.toggle('locked', !owned);
    card.classList.toggle('purchasing', isPurchasing);

    const badge = card.querySelector('.skin-card-rarity');
    if (badge) {
      const price = Economy.getSkinPrice(skinName);
      if (isPurchasing) {
        badge.textContent = '…';
      } else if (owned && price > 0) {
        badge.textContent = 'OWNED';
      } else if (owned) {
        badge.textContent = 'FREE';
      } else {
        badge.textContent = `🔒 ${price} 🪙`;
      }
    }
  });
}

// Export for external use
export const SkinSystem = {
  init: initSkinSystem,
  apply: applySkin,
  current: getCurrentSkin,
  config: SKIN_CONFIG,
  isOwned,
};

// Auto-initialize on import
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initSkinSystem);
} else {
  initSkinSystem();
}
