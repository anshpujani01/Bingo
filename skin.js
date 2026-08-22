// skin.js — Premium board skin system
// Manages skin selection, persistence, and UI

const SKIN_CONFIG = {
  classic: {
    name: 'Classic',
    emoji: '✨',
    desc: 'Clean & Premium',
    rarity: 'FREE',
    locked: false,
    color: '#6b5eff',
  },
  neon: {
    name: 'Neon Cyber',
    emoji: '⚡',
    desc: 'Futuristic Glow',
    rarity: 'RARE',
    locked: false,
    color: '#00d4ff',
  },
  fire: {
    name: 'Fire',
    emoji: '🔥',
    desc: 'Blazing Inferno',
    rarity: 'EPIC',
    locked: false,
    color: '#ff6b35',
  },
  gold: {
    name: 'Gold',
    emoji: '👑',
    desc: 'Royal Luxury',
    rarity: 'LEGENDARY',
    locked: false,
    color: '#ffd700',
  },
  ice: {
    name: 'Ice',
    emoji: '❄️',
    desc: 'Frozen Elegance',
    rarity: 'EPIC',
    locked: false,
    color: '#00e5ff',
  },
  diamond: {
    name: 'Diamond',
    emoji: '💎',
    desc: 'Supreme Luxury',
    rarity: 'MYTHIC',
    locked: false,
    color: '#d0feff',
  },
  galaxy: {
    name: 'Galaxy',
    emoji: '🌌',
    desc: 'Cosmic Expanse',
    rarity: 'LEGENDARY',
    locked: false,
    color: '#a78bfa',
  },
  matrix: {
    name: 'Matrix',
    emoji: '🟢',
    desc: 'Digital Cipher',
    rarity: 'EPIC',
    locked: false,
    color: '#00ff41',
  },
};

const STORAGE_KEY = 'bingoDuelSkin';
let currentSkin = 'classic';

export function initSkinSystem() {
  // Load saved skin or default to classic
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved && SKIN_CONFIG[saved]) {
    currentSkin = saved;
  }
  applySkin(currentSkin);
  setupSkinButton();
}

export function applySkin(skinName) {
  if (!SKIN_CONFIG[skinName]) return;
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

  // Setup skin card clicks
  document.querySelectorAll('.skin-card').forEach(card => {
    const skinName = card.getAttribute('data-skin');
    if (skinName && !SKIN_CONFIG[skinName].locked) {
      card.addEventListener('click', () => {
        applySkin(skinName);
      }, { once: false });
    }
  });
}

function closeSkinSelector() {
  const modal = document.getElementById('modal-skins');
  if (modal) {
    modal.classList.remove('active');
    document.body.style.overflow = '';
  }
}

function updateSkinSelectorUI() {
  document.querySelectorAll('.skin-card').forEach(card => {
    const skinName = card.getAttribute('data-skin');
    card.classList.toggle('active', skinName === currentSkin);
  });
}

// Export for external use
export const SkinSystem = {
  init: initSkinSystem,
  apply: applySkin,
  current: getCurrentSkin,
  config: SKIN_CONFIG,
};

// Auto-initialize on import
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initSkinSystem);
} else {
  initSkinSystem();
}
