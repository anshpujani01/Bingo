import {
  db,
  auth,
  ref,
  get,
  set,
  push,
  onValue,
  runTransaction,
  onAuthStateChanged
} from './firebase.js';

const DEFAULT_SETTINGS = {
  buyRupees: 10,
  buyCoins: 1000,

  sellRupees: 10,
  sellCoins: 1000,

  minPurchase: 10,
  minWithdrawal: 2000,

  buyingEnabled: true,
  sellingEnabled: true,

  paymentInfo:
    'Pay using FamPay/UPI and submit your UTR after payment.',

  paymentUpi:
    'anshpujani@fam',

  paymentQr:
    'qr.jpg'
};

const BUY_PACKAGES = [
  { rupees: 10, coins: 1000 },
  { rupees: 20, coins: 2000 },
  { rupees: 50, coins: 5000 },
  { rupees: 100, coins: 10000 }
];

let uid = null;
let balance = 0;
let selectedPackage = null;

let settings = {
  ...DEFAULT_SETTINGS
};


/* ============================================================
   AUTH
   ============================================================ */

onAuthStateChanged(auth, async (user) => {

  if (!user) {

    try {

      const { signInAnonymously } =
        await import('./firebase.js');

      await signInAnonymously(auth);

    } catch (error) {

      console.error(error);

      showToast('Could not connect to account.');

    }

    return;
  }

  uid = user.uid;

  await loadSettings();

  subscribeBalance();

  subscribeRequests();

  renderPackages();

  updateSellCalculation();

});


/* ============================================================
   SETTINGS
   ============================================================ */

async function loadSettings() {

  try {

    const snap =
      await get(ref(db, 'exchangeSettings'));

    if (snap.exists()) {

      settings = {
        ...DEFAULT_SETTINGS,
        ...snap.val()
      };

    }

  } catch (error) {

    console.error('Settings error:', error);

  }

  const paymentInfo =
    document.getElementById('payment-info');

  if (paymentInfo) {
    paymentInfo.textContent =
      settings.paymentInfo;
  }

  const upi =
    document.getElementById('payment-upi');

  if (upi) {
    upi.textContent =
      settings.paymentUpi || 'Not configured';
  }

  setupPaymentQR();

  renderPackages();

}


/* ============================================================
   FAMPAY QR
   ============================================================ */

function setupPaymentQR() {

  const qr =
    document.getElementById('payment-qr');

  const loading =
    document.getElementById('qr-loading');

  if (!qr) return;

  const qrUrl =
    String(settings.paymentQr || '').trim();

  if (!qrUrl) {

    if (loading) {

      loading.textContent =
        'Payment QR has not been configured yet.';

    }

    qr.style.display = 'none';

    return;
  }

  qr.src = qrUrl;

  qr.onload = () => {

    if (loading)
      loading.style.display = 'none';

    qr.style.display = 'block';

  };

  qr.onerror = () => {

    if (loading)
      loading.textContent =
        'Could not load payment QR.';

    qr.style.display = 'none';

  };

}


/* ============================================================
   COPY UPI
   ============================================================ */

document
  .getElementById('copy-upi')
  ?.addEventListener('click', async () => {

    const upi =
      settings.paymentUpi;

    if (!upi) {

      showToast('UPI ID is not configured.');

      return;
    }

    try {

      await navigator.clipboard.writeText(upi);

      showToast('📋 UPI ID copied!');

    } catch {

      showToast(`UPI ID: ${upi}`);

    }

  });


/* ============================================================
   BALANCE
   ============================================================ */

function subscribeBalance() {

  if (!uid) return;

  const balanceRef =
    ref(db, `economy/${uid}/balance`);

  onValue(balanceRef, (snap) => {

    balance =
      Number(snap.val() || 0);

    const el =
      document.getElementById('balance');

    if (el) {

      el.textContent =
        balance.toLocaleString();

    }

  });

}


/* ============================================================
   BUY PACKAGES
   ============================================================ */

function renderPackages() {

  const container =
    document.getElementById('packages');

  if (!container) return;

  if (!settings.buyingEnabled) {

    container.innerHTML = `
      <div class="empty">
        Coin purchases are currently disabled.
      </div>
    `;

    return;
  }

  container.innerHTML =
    BUY_PACKAGES
      .filter(pkg =>
        pkg.rupees >=
        Number(settings.minPurchase || 0)
      )
      .map(pkg => `

        <button
          class="package"
          data-rupees="${pkg.rupees}"
          data-coins="${pkg.coins}"
        >

          <div class="price">
            ₹${pkg.rupees}
          </div>

          <div class="coins">
            🪙 ${pkg.coins.toLocaleString()}
          </div>

        </button>

      `)
      .join('');

  container
    .querySelectorAll('.package')
    .forEach(button => {

      button.addEventListener(
        'click',
        () => {

          selectPackage(
            Number(button.dataset.rupees),
            Number(button.dataset.coins)
          );

        }
      );

    });

}


function selectPackage(rupees, coins) {

  selectedPackage = {
    rupees,
    coins
  };

  document
    .querySelectorAll('.package')
    .forEach(el =>
      el.classList.remove('selected')
    );

  const selected =
    document.querySelector(
      `.package[data-rupees="${rupees}"]`
    );

  selected?.classList.add('selected');


  const input =
    document.getElementById('buy-amount');

  if (input) {
    input.value =
      `₹${rupees} → ${coins.toLocaleString()} coins`;
  }


  /* =========================================
     UPDATE UPI PAYMENT BUTTON
  ========================================= */

  const upiId =
    settings.paymentUpi || 'anshpujani@fam';

  const upiLink =
    `upi://pay?pa=${encodeURIComponent(upiId)}` +
    `&pn=${encodeURIComponent('Bingo Duel')}` +
    `&am=${encodeURIComponent(rupees)}` +
    `&cu=INR`;

  const paymentLink =
    document.getElementById('upi-payment-link');

  const payButton =
    document.getElementById('upi-pay-btn');

  if (paymentLink) {
    paymentLink.href = upiLink;
  }

  if (payButton) {
    payButton.textContent =
      `💳 Pay ₹${rupees} with UPI`;
  }

}


/* ============================================================
   BUY REQUEST
   ============================================================ */

document
  .getElementById('submit-buy')
  ?.addEventListener(
    'click',
    submitBuyRequest
  );


async function submitBuyRequest() {

  if (!uid) {

    showToast('Account not ready.');

    return;
  }

  if (!settings.buyingEnabled) {

    showToast('Buying is currently disabled.');

    return;
  }

  if (!selectedPackage) {

    showToast('Select a coin package first.');

    return;
  }

  const input =
    document.getElementById('buy-utr');

  const utr =
    input.value.trim();

  if (!utr) {

    showToast('Enter your UTR / Transaction ID.');

    return;
  }

  if (utr.length < 4) {

    showToast('Enter a valid transaction ID.');

    return;
  }

  const button =
    document.getElementById('submit-buy');

  button.disabled = true;

  try {

    /*
     * Prevent duplicate UTR submissions.
     */

    const utrKey =
      sanitizeKey(utr.toUpperCase());

    const utrRef =
      ref(db, `usedBuyUTRs/${utrKey}`);

    const utrTx =
      await runTransaction(
        utrRef,
        current => {

          if (current !== null)
            return;

          return {
            uid,
            createdAt: Date.now()
          };

        }
      );

    if (!utrTx.committed) {

      showToast(
        'This UTR has already been submitted.'
      );

      return;
    }

    const requestRef =
      push(ref(db, 'exchangeRequests'));

    const request = {

      id: requestRef.key,

      uid,

      type: 'buy',

      rupees:
        selectedPackage.rupees,

      coins:
        selectedPackage.coins,

      utr,

      paymentMethod:
        'FamPay',

      status:
        'pending',

      createdAt:
        Date.now(),

      updatedAt:
        Date.now()

    };

    await set(
      requestRef,
      request
    );

    input.value = '';

    selectedPackage = null;

    const amount =
      document.getElementById('buy-amount');

    if (amount)
      amount.value = '';

    document
      .querySelectorAll('.package')
      .forEach(el =>
        el.classList.remove('selected')
      );

    showToast(
      '✅ Payment request submitted!'
    );

  } catch (error) {

    console.error(
      'Buy request error:',
      error
    );

    showToast(
      'Could not submit request.'
    );

  } finally {

    button.disabled = false;

  }

}


/* ============================================================
   SELL CALCULATION
   ============================================================ */

const sellInput =
  document.getElementById('sell-coins');

sellInput?.addEventListener(
  'input',
  updateSellCalculation
);


function updateSellCalculation() {

  const coins =
    Number(sellInput?.value || 0);

  const rateCoins =
    Number(settings.sellCoins || 1000);

  const rateRupees =
    Number(settings.sellRupees || 10);

  const rupees =
    coins *
    rateRupees /
    rateCoins;

  const output =
    document.getElementById('sell-value');

  if (output) {

    output.textContent =
      rupees.toFixed(2);

  }

}


/* ============================================================
   SELL REQUEST
   ============================================================ */

document
  .getElementById('submit-sell')
  ?.addEventListener(
    'click',
    submitSellRequest
  );


async function submitSellRequest() {

  if (!uid) {

    showToast('Account not ready.');

    return;
  }

  if (!settings.sellingEnabled) {

    showToast('Selling is currently disabled.');

    return;
  }

  const coins =
    Number(sellInput.value);

  const minWithdrawal =
    Number(settings.minWithdrawal || 0);

  if (
    !Number.isInteger(coins) ||
    coins <= 0
  ) {

    showToast('Enter a valid coin amount.');

    return;
  }

  if (coins < minWithdrawal) {

    showToast(
      `Minimum withdrawal is ${minWithdrawal.toLocaleString()} coins.`
    );

    return;
  }

  if (coins > balance) {

    showToast(
      'You do not have enough coins.'
    );

    return;
  }

  const upi =
    document
      .getElementById('sell-upi')
      .value
      .trim();

  if (!upi) {

    showToast('Enter your UPI ID.');

    return;
  }

  const button =
    document.getElementById('submit-sell');

  button.disabled = true;

  try {

    const balanceRef =
      ref(
        db,
        `economy/${uid}/balance`
      );

    const reservationId =
      `withdraw_${Date.now()}_${Math.random()
        .toString(36)
        .slice(2, 8)}`;

    const balanceTx =
      await runTransaction(
        balanceRef,
        current => {

          const currentBalance =
            Number(current || 0);

          if (currentBalance < coins)
            return;

          return currentBalance - coins;

        }
      );

    if (!balanceTx.committed) {

      showToast('Not enough coins.');

      return;
    }

    const rateCoins =
      Number(settings.sellCoins || 1000);

    const rateRupees =
      Number(settings.sellRupees || 10);

    const rupees =
      coins *
      rateRupees /
      rateCoins;

    const requestRef =
      push(
        ref(db, 'exchangeRequests')
      );

    const request = {

      id: requestRef.key,

      reservationId,

      uid,

      type: 'sell',

      coins,

      rupees:
        Number(rupees.toFixed(2)),

      upi,

      status:
        'pending',

      createdAt:
        Date.now(),

      updatedAt:
        Date.now()

    };

    await set(
      requestRef,
      request
    );

    await set(
      ref(
        db,
        `coinReservations/${uid}/${requestRef.key}`
      ),
      {

        requestId:
          requestRef.key,

        coins,

        createdAt:
          Date.now(),

        status:
          'pending'

      }
    );

    sellInput.value = '';

    document.getElementById(
      'sell-upi'
    ).value = '';

    updateSellCalculation();

    showToast(
      '✅ Withdrawal request submitted!'
    );

  } catch (error) {

    console.error(
      'Withdrawal error:',
      error
    );

    showToast(
      'Withdrawal request failed.'
    );

  } finally {

    button.disabled = false;

  }

}


/* ============================================================
   REQUEST HISTORY
   ============================================================ */

function subscribeRequests() {

  if (!uid) return;

  const requestsRef =
    ref(
      db,
      'exchangeRequests'
    );

  onValue(
    requestsRef,
    snap => {

      const data =
        snap.val() || {};

      const requests =
        Object.values(data)
          .filter(item =>
            item.uid === uid
          )
          .sort(
            (a, b) =>
              (b.createdAt || 0) -
              (a.createdAt || 0)
          )
          .slice(0, 20);

      renderRequests(requests);

    }
  );

}


function renderRequests(requests) {

  const container =
    document.getElementById('requests');

  if (!container) return;

  if (!requests.length) {

    container.innerHTML = `
      <div class="empty">
        No exchange requests yet.
      </div>
    `;

    return;
  }

  container.innerHTML =
    requests
      .map(request => {

        const isBuy =
          request.type === 'buy';

        return `

          <div class="request">

            <div class="request-top">

              <div class="request-type">
                ${isBuy
                  ? '🪙 Buy Coins'
                  : '💸 Sell Coins'}
              </div>

              <span class="status ${escapeHtml(request.status || 'pending')}">
                ${escapeHtml(
                  String(
                    request.status || 'pending'
                  ).toUpperCase()
                )}
              </span>

            </div>

            <div class="request-details">

              ${
                isBuy

                  ? `
                    Amount:
                    ₹${request.rupees}

                    <br>

                    Coins:
                    ${Number(request.coins || 0)
                      .toLocaleString()}

                    <br>

                    UTR:
                    ${escapeHtml(request.utr || '')}

                    <br>

                    Payment:
                    FamPay
                  `

                  : `
                    Coins:
                    ${Number(request.coins || 0)
                      .toLocaleString()}

                    <br>

                    Amount:
                    ₹${Number(request.rupees || 0)
                      .toFixed(2)}

                    <br>

                    UPI:
                    ${escapeHtml(request.upi || '')}
                  `
              }

              <br>

              ${formatDate(request.createdAt)}

            </div>

          </div>

        `;

      })
      .join('');

}


/* ============================================================
   TABS
   ============================================================ */

document
  .getElementById('buy-tab')
  ?.addEventListener('click', () => {

    document
      .getElementById('buy-tab')
      .classList.add('active');

    document
      .getElementById('sell-tab')
      .classList.remove('active');

    document
      .getElementById('buy-section')
      .classList.remove('hidden');

    document
      .getElementById('sell-section')
      .classList.add('hidden');

  });


document
  .getElementById('sell-tab')
  ?.addEventListener('click', () => {

    document
      .getElementById('sell-tab')
      .classList.add('active');

    document
      .getElementById('buy-tab')
      .classList.remove('active');

    document
      .getElementById('sell-section')
      .classList.remove('hidden');

    document
      .getElementById('buy-section')
      .classList.add('hidden');

  });


/* ============================================================
   BACK BUTTON
   ============================================================ */

document
  .getElementById('back-btn')
  ?.addEventListener('click', () => {

    window.location.href =
      'index.html';

  });


/* ============================================================
   HELPERS
   ============================================================ */

function sanitizeKey(value) {

  return String(value)
    .replace(/[.#$[\]/]/g, '_');

}


function showToast(message) {

  const toast =
    document.getElementById('toast');

  if (!toast) return;

  toast.textContent =
    message;

  toast.classList.add('show');

  clearTimeout(showToast.timer);

  showToast.timer =
    setTimeout(() => {

      toast.classList.remove('show');

    }, 2500);

}


function escapeHtml(value) {

  return String(value || '')
    .replace(
      /[&<>"']/g,
      char => ({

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
    return '';

  return new Date(timestamp)
    .toLocaleString(
      'en-IN',
      {
        dateStyle: 'medium',
        timeStyle: 'short'
      }
    );

}