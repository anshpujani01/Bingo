import {
  db,
  auth,
  ref,
  get,
  set,
  update,
  onValue,
  runTransaction,
  onAuthStateChanged
} from './firebase.js';


/* ============================================================
   ADMIN CONFIG
============================================================ */

// PUT YOUR FIREBASE ADMIN UID HERE.
//
// You can temporarily leave it empty while testing.
// For production, ALWAYS set your UID and protect it
// with Firebase Realtime Database rules.

const ADMIN_UID = "DCsYvnVVyuaSAcDojheA0nxN2II2";


/* ============================================================
   DEFAULT SETTINGS
============================================================ */

const DEFAULT_SETTINGS = {

  buyRupees: 10,
  buyCoins: 2000,

  sellRupees: 10,
  sellCoins: 2000,

  minPurchase: 10,
  minWithdrawal: 2000,

  buyingEnabled: true,
  sellingEnabled: true,

  paymentInfo:
    'Pay using FamPay and submit your UTR after payment.',

  paymentUpi: '',

  paymentQr: ''
};


let currentUser = null;
let requests = {};
let settings = {
  ...DEFAULT_SETTINGS
};


/* ============================================================
   AUTH
============================================================ */

onAuthStateChanged(auth, async (user) => {

  if (!user) {

    showToast(
      'Firebase account is not connected.'
    );

    return;
  }

  currentUser = user;

  /*
   * During testing, this allows the current account.
   *
   * For production, set ADMIN_UID and enable
   * proper Firebase rules.
   */

  if (
    ADMIN_UID &&
    ADMIN_UID !== "DCsYvnVVyuaSAcDojheA0nxN2II2" &&
    user.uid !== ADMIN_UID
  ) {

    document.body.innerHTML = `
      <div style="
        min-height:100vh;
        display:flex;
        align-items:center;
        justify-content:center;
        color:white;
        font-family:Arial;
        text-align:center;
        padding:30px;
      ">
        <div>
          <h1>🚫 Access Denied</h1>
          <p>This account is not authorized to access the exchange admin panel.</p>
        </div>
      </div>
    `;

    return;
  }


  await loadSettings();

subscribeRequests();

subscribeEconomy();
});

/* ============================================================
   SETTINGS
============================================================ */

async function loadSettings() {

  try {

    const snapshot =
      await get(
        ref(db, 'exchangeSettings')
      );


    if (snapshot.exists()) {

      settings = {
        ...DEFAULT_SETTINGS,
        ...snapshot.val()
      };

    }


    renderSettings();

  } catch (error) {

    console.error(
      'Could not load settings:',
      error
    );

    showToast(
      'Could not load settings.'
    );

  }

}


function renderSettings() {

  document.getElementById(
    'buy-rupees'
  ).value =
    settings.buyRupees;

  document.getElementById(
    'buy-coins'
  ).value =
    settings.buyCoins;

  document.getElementById(
    'sell-rupees'
  ).value =
    settings.sellRupees;

  document.getElementById(
    'sell-coins'
  ).value =
    settings.sellCoins;

  document.getElementById(
    'min-purchase'
  ).value =
    settings.minPurchase;

  document.getElementById(
    'min-withdrawal'
  ).value =
    settings.minWithdrawal;

  document.getElementById(
    'buying-enabled'
  ).checked =
    settings.buyingEnabled;

  document.getElementById(
    'selling-enabled'
  ).checked =
    settings.sellingEnabled;

  document.getElementById(
    'payment-upi'
  ).value =
    settings.paymentUpi || '';

  document.getElementById(
    'payment-info'
  ).value =
    settings.paymentInfo || '';

  document.getElementById(
    'payment-qr'
  ).value =
    settings.paymentQr || '';

  updateQRPreview();

}


/* ============================================================
   SAVE SETTINGS
============================================================ */

document
  .getElementById('save-settings')
  .addEventListener(
    'click',
    saveSettings
  );


async function saveSettings() {

  if (!currentUser) {

    showToast(
      'Account not ready.'
    );

    return;
  }


  const newSettings = {

    buyRupees:
      Number(
        document.getElementById(
          'buy-rupees'
        ).value
      ),

    buyCoins:
      Number(
        document.getElementById(
          'buy-coins'
        ).value
      ),

    sellRupees:
      Number(
        document.getElementById(
          'sell-rupees'
        ).value
      ),

    sellCoins:
      Number(
        document.getElementById(
          'sell-coins'
        ).value
      ),

    minPurchase:
      Number(
        document.getElementById(
          'min-purchase'
        ).value
      ),

    minWithdrawal:
      Number(
        document.getElementById(
          'min-withdrawal'
        ).value
      ),

    buyingEnabled:
      document.getElementById(
        'buying-enabled'
      ).checked,

    sellingEnabled:
      document.getElementById(
        'selling-enabled'
      ).checked,

    paymentUpi:
      document.getElementById(
        'payment-upi'
      ).value.trim(),

    paymentInfo:
      document.getElementById(
        'payment-info'
      ).value.trim(),

    paymentQr:
      document.getElementById(
        'payment-qr'
      ).value.trim(),

    updatedAt:
      Date.now()

  };


  if (
    newSettings.buyRupees <= 0 ||
    newSettings.buyCoins <= 0 ||
    newSettings.sellRupees <= 0 ||
    newSettings.sellCoins <= 0
  ) {

    showToast(
      'Rates must be greater than zero.'
    );

    return;
  }


  try {

    await set(
      ref(db, 'exchangeSettings'),
      newSettings
    );


    settings = {
      ...DEFAULT_SETTINGS,
      ...newSettings
    };


    updateQRPreview();

    showToast(
      '✅ Settings saved!'
    );


  } catch (error) {

    console.error(error);

    showToast(
      'Could not save settings.'
    );

  }

}


/* ============================================================
   QR PREVIEW
============================================================ */

document
  .getElementById('payment-qr')
  .addEventListener(
    'input',
    updateQRPreview
  );


function updateQRPreview() {

  const url =
    document.getElementById(
      'payment-qr'
    ).value.trim();

  const img =
    document.getElementById(
      'qr-preview-img'
    );

  if (!url) {

    img.removeAttribute('src');

    return;
  }

  img.src = url;

}


/* ============================================================
   REQUESTS
============================================================ */

function subscribeRequests() {

  const requestsRef =
    ref(
      db,
      'exchangeRequests'
    );


  onValue(
    requestsRef,
    (snapshot) => {

      requests =
        snapshot.val() || {};

      renderDashboard();

      renderBuyRequests();

      renderSellRequests();

    }
  );

}


/* ============================================================
   DASHBOARD
============================================================ */

function renderDashboard() {

  const all =
    Object.values(requests);


  const pendingBuy =
    all.filter(
      r =>
        r.type === 'buy' &&
        r.status === 'pending'
    ).length;


  const pendingSell =
    all.filter(
      r =>
        r.type === 'sell' &&
        r.status === 'pending'
    ).length;


  document.getElementById(
    'pending-buy'
  ).textContent =
    pendingBuy;


  document.getElementById(
    'pending-sell'
  ).textContent =
    pendingSell;


  document.getElementById(
    'total-requests'
  ).textContent =
    all.length;

}
/* ============================================================
   TOTAL COINS IN GAME
============================================================ */

let economyData = {};

function subscribeEconomy() {

  const economyRef = ref(db, 'economy');

  onValue(
    economyRef,
    (snapshot) => {

      economyData =
        snapshot.val() || {};

      calculateTotalCoins();
    },
    (error) => {

      console.error(
        'Economy listener error:',
        error
      );

      const errorEl =
        document.getElementById('admin-error');

      if (errorEl) {
        errorEl.textContent =
          'Unable to load total coins.';
      }
    }
  );
}


function calculateTotalCoins() {

  let totalCoins = 0;
  let totalAccounts = 0;

  Object.values(economyData).forEach(
    (account) => {

      if (!account) return;

      totalAccounts++;

      const balance =
        Number(account.balance || 0);

      if (Number.isFinite(balance)) {
        totalCoins += balance;
      }
    }
  );


  const coinsElement =
    document.getElementById('total-coins');

  if (coinsElement) {

    coinsElement.textContent =
      totalCoins.toLocaleString('en-IN');
  }


  const accountsElement =
    document.getElementById('total-accounts');

  if (accountsElement) {

    accountsElement.textContent =
      totalAccounts.toLocaleString('en-IN');
  }


  console.log(
    'TOTAL COINS IN GAME:',
    totalCoins
  );

}

/* ============================================================
   BUY REQUESTS
============================================================ */

function renderBuyRequests() {

  const container =
    document.getElementById(
      'buy-requests'
    );


  const list =
    Object.values(requests)
      .filter(
        r =>
          r.type === 'buy'
      )
      .sort(
        (a, b) =>
          (b.createdAt || 0) -
          (a.createdAt || 0)
      );


  if (!list.length) {

    container.innerHTML = `
      <div class="empty">
        No buy requests.
      </div>
    `;

    return;
  }


  container.innerHTML =
    list.map(
      request =>
        createBuyRequestHTML(request)
    ).join('');

}


function createBuyRequestHTML(request) {

  const status =
    String(
      request.status || 'pending'
    ).toLowerCase();


  const actions =
    status === 'pending'
      ? `
        <div class="request-actions">

          <button
            class="approve-btn"
            data-action="approve-buy"
            data-id="${request.id}"
          >
            ✅ APPROVE & CREDIT
          </button>

          <button
            class="reject-btn"
            data-action="reject-buy"
            data-id="${request.id}"
          >
            ❌ REJECT
          </button>

        </div>
      `
      : '';


  return `

    <div class="request">

      <div class="request-top">

        <div class="request-type">
          🪙 Buy Request
        </div>

        <span class="status ${status}">
          ${status.toUpperCase()}
        </span>

      </div>


      <div class="request-details">

        <b>UID:</b>
        ${escapeHtml(request.uid)}

        <br>

        <b>Amount:</b>
        ₹${Number(request.rupees || 0)}

        <br>

        <b>Coins:</b>
        ${Number(request.coins || 0).toLocaleString()}

        <br>

        <b>UTR:</b>
        ${escapeHtml(request.utr || '')}

        <br>

        <b>Date:</b>
        ${formatDate(request.createdAt)}

      </div>

      ${actions}

    </div>

  `;

}


/* ============================================================
   SELL REQUESTS
============================================================ */

function renderSellRequests() {

  const container =
    document.getElementById(
      'sell-requests'
    );


  const list =
    Object.values(requests)
      .filter(
        r =>
          r.type === 'sell'
      )
      .sort(
        (a, b) =>
          (b.createdAt || 0) -
          (a.createdAt || 0)
      );


  if (!list.length) {

    container.innerHTML = `
      <div class="empty">
        No sell requests.
      </div>
    `;

    return;
  }


  container.innerHTML =
    list.map(
      request =>
        createSellRequestHTML(request)
    ).join('');

}


function createSellRequestHTML(request) {

  const status =
    String(
      request.status || 'pending'
    ).toLowerCase();


  const actions =
    status === 'pending'
      ? `
        <div class="request-actions">

          <button
            class="approve-btn"
            data-action="approve-sell"
            data-id="${request.id}"
          >
            💸 PAYMENT SENT
          </button>

          <button
            class="reject-btn"
            data-action="reject-sell"
            data-id="${request.id}"
          >
            ↩️ REJECT & RETURN
          </button>

        </div>
      `
      : '';


  return `

    <div class="request">

      <div class="request-top">

        <div class="request-type">
          💸 Sell Request
        </div>

        <span class="status ${status}">
          ${status.toUpperCase()}
        </span>

      </div>


      <div class="request-details">

        <b>UID:</b>
        ${escapeHtml(request.uid)}

        <br>

        <b>Coins:</b>
        ${Number(request.coins || 0).toLocaleString()}

        <br>

        <b>Amount:</b>
        ₹${Number(request.rupees || 0).toFixed(2)}

        <br>

        <b>FamPay / UPI:</b>
        ${escapeHtml(request.upi || '')}

        <br>

        <b>Date:</b>
        ${formatDate(request.createdAt)}

      </div>

      ${actions}

    </div>

  `;

}


/* ============================================================
   REQUEST BUTTONS
============================================================ */

document.addEventListener(
  'click',
  async (event) => {

    const button =
      event.target.closest(
        '[data-action]'
      );

    if (!button) return;


    const action =
      button.dataset.action;

    const id =
      button.dataset.id;


    button.disabled = true;


    try {

      if (action === 'approve-buy') {

        await approveBuy(id);

      }

      if (action === 'reject-buy') {

        await rejectBuy(id);

      }

      if (action === 'approve-sell') {

        await approveSell(id);

      }

      if (action === 'reject-sell') {

        await rejectSell(id);

      }

    } catch (error) {

      console.error(error);

      showToast(
        error.message ||
        'Operation failed.'
      );

    } finally {

      button.disabled = false;

    }

  }
);


/* ============================================================
   APPROVE BUY
============================================================ */

async function approveBuy(requestId) {

  const request =
    requests[requestId];


  if (!request) {

    throw new Error(
      'Request not found.'
    );

  }


  if (
    request.status !== 'pending'
  ) {

    throw new Error(
      'This request has already been processed.'
    );

  }


  const confirmed =
    confirm(
      `Approve ₹${request.rupees} payment and add ${Number(request.coins).toLocaleString()} coins?`
    );


  if (!confirmed) return;


  const balanceRef =
    ref(
      db,
      `economy/${request.uid}/balance`
    );


  const transaction =
    await runTransaction(
      balanceRef,
      (current) => {

        return Number(
          current || 0
        ) + Number(
          request.coins || 0
        );

      }
    );


  if (!transaction.committed) {

    throw new Error(
      'Could not credit coins.'
    );

  }


  await update(
    ref(
      db,
      `exchangeRequests/${requestId}`
    ),
    {
      status: 'approved',
      processedBy: currentUser.uid,
      updatedAt: Date.now()
    }
  );


  showToast(
    '✅ Coins credited successfully.'
  );

}


/* ============================================================
   REJECT BUY
============================================================ */

async function rejectBuy(requestId) {

  const request =
    requests[requestId];


  if (!request) return;


  if (
    request.status !== 'pending'
  ) {

    throw new Error(
      'Request already processed.'
    );

  }


  const confirmed =
    confirm(
      'Reject this buy request?'
    );


  if (!confirmed) return;


  await update(
    ref(
      db,
      `exchangeRequests/${requestId}`
    ),
    {
      status: 'rejected',
      processedBy: currentUser.uid,
      updatedAt: Date.now()
    }
  );


  showToast(
    'Buy request rejected.'
  );

}


/* ============================================================
   APPROVE SELL
============================================================ */

async function approveSell(requestId) {

  const request =
    requests[requestId];


  if (!request) {

    throw new Error(
      'Request not found.'
    );

  }


  if (
    request.status !== 'pending'
  ) {

    throw new Error(
      'Request already processed.'
    );

  }


  const confirmed =
    confirm(
      `Confirm that ₹${Number(request.rupees).toFixed(2)} has been sent to ${request.upi}?`
    );


  if (!confirmed) return;


  await update(
    ref(
      db,
      `exchangeRequests/${requestId}`
    ),
    {
      status: 'approved',
      processedBy: currentUser.uid,
      updatedAt: Date.now()
    }
  );


  await update(
    ref(
      db,
      `coinReservations/${request.uid}/${requestId}`
    ),
    {
      status: 'completed',
      completedAt: Date.now()
    }
  );


  showToast(
    '✅ Withdrawal marked as paid.'
  );

}


/* ============================================================
   REJECT SELL + RETURN COINS
============================================================ */

async function rejectSell(requestId) {

  const request =
    requests[requestId];


  if (!request) {

    throw new Error(
      'Request not found.'
    );

  }


  if (
    request.status !== 'pending'
  ) {

    throw new Error(
      'Request already processed.'
    );

  }


  const confirmed =
    confirm(
      `Reject withdrawal and return ${Number(request.coins).toLocaleString()} coins to the player?`
    );


  if (!confirmed) return;


  const balanceRef =
    ref(
      db,
      `economy/${request.uid}/balance`
    );


  await runTransaction(
    balanceRef,
    (current) => {

      return Number(
        current || 0
      ) + Number(
        request.coins || 0
      );

    }
  );


  await update(
    ref(
      db,
      `exchangeRequests/${requestId}`
    ),
    {
      status: 'rejected',
      processedBy: currentUser.uid,
      updatedAt: Date.now()
    }
  );


  await update(
    ref(
      db,
      `coinReservations/${request.uid}/${requestId}`
    ),
    {
      status: 'returned',
      returnedAt: Date.now()
    }
  );


  showToast(
    '↩️ Coins returned to player.'
  );

}


/* ============================================================
   BACK
============================================================ */

document
  .getElementById('back-btn')
  .addEventListener(
    'click',
    () => {

      window.location.href =
        'index.html';

    }
  );


/* ============================================================
   UTILITIES
============================================================ */

function escapeHtml(value) {

  return String(
    value ?? ''
  ).replace(
    /[&<>"']/g,
    (char) => ({

      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#039;'

    }[char])
  );

}


function formatDate(timestamp) {

  if (!timestamp)
    return 'Unknown';

  return new Date(
    timestamp
  ).toLocaleString(
    'en-IN',
    {
      dateStyle: 'medium',
      timeStyle: 'short'
    }
  );

}


function showToast(message) {

  const toast =
    document.getElementById(
      'toast'
    );


  toast.textContent =
    message;


  toast.classList.add(
    'show'
  );


  clearTimeout(
    showToast.timer
  );


  showToast.timer =
    setTimeout(
      () => {

        toast.classList.remove(
          'show'
        );

      },
      3000
    );

}