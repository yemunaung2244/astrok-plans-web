const API_ORIGIN = 'https://astrok-api-gateway.hermorales04.chatgpt.site';
const PUBLISHABLE_KEY = 'sb_publishable_1r6_U_5D7Il7hvy686kTxw_krFY0Jtc';
const SESSION_KEY = 'astrok.plans.web.session.v1';

async function fetchWithRetry(path, init = {}, timeoutMs = 18000, maxAttempts = 2) {
  let lastErr = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${API_ORIGIN}${path}`, { ...init, signal: controller.signal });
      if ((res.status === 502 || res.status === 503 || res.status === 504) && attempt + 1 < maxAttempts) {
        lastErr = new Error(`GATEWAY_HTTP_${res.status}`);
        await new Promise(r => setTimeout(r, 800));
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (attempt + 1 < maxAttempts) {
        await new Promise(r => setTimeout(r, 800));
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr || new Error('REQUEST_FAILED');
}
const LANG_KEY = 'astrok.plans.web.lang.v1';
const TG_ORIGIN = ['https://', 't.', 'me/'].join('');
const TG_BOT_HANDLE = 'AstroKpro_bot';
const TOPUP_PRESETS = [5000, 10000, 20000, 50000, 100000];

const state = {
  english: localStorage.getItem(LANG_KEY) === 'en',
  session: loadSavedSession(),
  wallet: null,
  walletBusy: false,
  authMode: 'login',
  authBusy: false,
  authMsg: '',
  authOk: false,
  topUpAmount: '10000',
  topUpBusy: false,
  topUpMsg: '',
  topUpOk: false,
  catalog: null,
  selectedSystem: 'kp',
  dialogPlan: null,
  buyingIdx: null,
  buyMsg: '',
  buyOk: false,
  buyNeedsTopUp: false
};

const app = document.querySelector('#app');
const t = (mm, en) => (state.english ? en : mm);

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function toMyDigits(v) {
  return String(v ?? '').replace(/[0-9]/g, d => '၀၁၂၃၄၅၆၇၈၉'[Number(d)]);
}

function fmtKyat(amount) {
  const num = Number(amount || 0).toLocaleString('en-US');
  return state.english ? `MMK ${num}` : `${toMyDigits(num)} ကျပ်`;
}

function loadSavedSession() {
  try {
    const raw = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    if (raw && raw.access_token && raw.user?.id) return raw;
  } catch {}
  return null;
}

function saveSession(session) {
  state.session = session;
  try {
    if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else localStorage.removeItem(SESSION_KEY);
  } catch {}
}

async function ensureValidToken() {
  if (!state.session) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  if (state.session.expires_at && state.session.expires_at - 60 > nowSec) {
    return state.session.access_token;
  }
  if (!state.session.refresh_token) return state.session.access_token;
  try {
    const res = await fetchWithRetry('/auth/v1/token?grant_type=refresh_token', {
      method: 'POST',
      headers: { apikey: PUBLISHABLE_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: state.session.refresh_token })
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.access_token) {
      saveSession(null);
      state.wallet = null;
      return null;
    }
    const next = {
      access_token: data.access_token,
      refresh_token: data.refresh_token || state.session.refresh_token,
      expires_at: data.expires_at || (nowSec + Number(data.expires_in || 3600)),
      user: data.user || state.session.user
    };
    saveSession(next);
    return next.access_token;
  } catch {
    return state.session.access_token;
  }
}

async function callRpc(rpcName, body = {}) {
  const token = await ensureValidToken();
  if (!token) throw new Error('SIGN_IN_REQUIRED');
  const res = await fetchWithRetry(`/rest/v1/rpc/${rpcName}`, {
    method: 'POST',
    headers: {
      apikey: PUBLISHABLE_KEY,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(payload?.message || payload?.error || 'RPC_FAILED');
  return payload;
}

async function refreshWallet() {
  if (!state.session) {
    state.wallet = null;
    return;
  }
  state.walletBusy = true;
  render();
  try {
    state.wallet = await callRpc('ensure_wallet', {});
  } catch {
    // Keep last wallet snapshot if offline
  } finally {
    state.walletBusy = false;
    render();
  }
}

function isPlanActive(wallet, systemId, level) {
  if (!wallet) return false;
  const now = Date.now();
  const hasVault = Boolean(
    wallet.bankVault &&
    (wallet.bankVaultLifetime || (wallet.bankVaultExpiresAt && Date.parse(wallet.bankVaultExpiresAt) > now))
  );
  const list = wallet.planEntitlements || [];
  const hasPremium = hasVault || list.some(e =>
    e.plan === 'premium' &&
    (e.system === systemId || e.system === 'all') &&
    (e.lifetime === true || (e.expiresAt && Date.parse(e.expiresAt) > now))
  );
  const hasKPStd = Boolean(
    wallet.kpSubscriptionLifetime ||
    (wallet.kpSubscriptionActive && wallet.kpSubscriptionExpiresAt && Date.parse(wallet.kpSubscriptionExpiresAt) > now) ||
    list.some(e => e.system === 'kp' && e.plan === 'standard' && (e.lifetime === true || (e.expiresAt && Date.parse(e.expiresAt) > now)))
  );
  if (level === 'Premium') return hasPremium;
  if (level === 'Standard') return hasKPStd;
  return false;
}

function activePlanBadges(wallet) {
  if (!wallet) return [];
  const now = Date.now();
  const badges = [];
  if (wallet.bankVault && (wallet.bankVaultLifetime || (wallet.bankVaultExpiresAt && Date.parse(wallet.bankVaultExpiresAt) > now))) {
    badges.push(wallet.bankVaultLifetime ? 'Bank Vault · Lifetime' : 'Bank Vault');
  }
  const systems = state.catalog?.systems || [];
  for (const e of (wallet.planEntitlements || [])) {
    if (e.lifetime || (e.expiresAt && Date.parse(e.expiresAt) > now)) {
      const sys = systems.find(s => s.id === e.system);
      const name = sys ? (state.english ? sys.titleEn : sys.titleMm) : e.system;
      const tier = e.plan ? e.plan.charAt(0).toUpperCase() + e.plan.slice(1) : '';
      badges.push(`${name} ${tier}`);
    }
  }
  return [...new Set(badges)];
}

function formatAuthError(raw) {
  const s = String(raw || '').toLowerCase();
  if (s.includes('invalid login')) return t('Email သို့မဟုတ် စကားဝှက် မမှန်ပါ။', 'Invalid email or password.');
  if (s.includes('email not confirmed')) return t('Email ထဲက အတည်ပြုလင့်ခ်ကို အရင်နှိပ်ပေးပါ။', 'Please confirm your email first.');
  if (s.includes('already registered')) return t('ဤ Email ဖြင့် အကောင့်ရှိပြီးသားဖြစ်ပါသည်။ ဝင်ရန်မှ ဝင်ပါ။', 'Email already registered. Please sign in.');
  if (s.includes('at least 6')) return t('စကားဝှက် အနည်းဆုံး ၆ လုံး ထည့်ပါ။', 'Password must be at least 6 characters.');
  return t('အကောင့်ဝင်၍မရပါ။ ထပ်စမ်းပေးပါ။', 'Sign in failed. Please try again.');
}

function renderAuthCard() {
  const isLogin = state.authMode === 'login';
  return `
    <section class="card">
      <h2>${t('AstroK Account ဝင်ရန်', 'Sign in to AstroK Account')}</h2>
      <p class="muted">${t('Android / iOS App တွင် သုံးထားသော Email Account ဖြင့် ဝင်ပြီး ငွေဖြည့်၍ Plan ဝယ်ယူနိုင်ပါသည်။', 'Sign in with the same email account used in the AstroK Pro app to top up and buy plans.')}</p>
      <div class="seg">
        <button type="button" data-auth-mode="login" class="${isLogin ? 'active' : ''}">${t('ဝင်ရန်', 'Sign In')}</button>
        <button type="button" data-auth-mode="signup" class="${!isLogin ? 'active' : ''}">${t('အကောင့်ဖွင့်ရန်', 'Sign Up')}</button>
      </div>
      <form id="auth-form" class="form-stack">
        <label class="field">
          <span>Email</span>
          <input name="email" type="email" autocomplete="email" placeholder="example@gmail.com" required>
        </label>
        <label class="field">
          <span>${t('စကားဝှက်', 'Password')}</span>
          <input name="password" type="password" minlength="6" autocomplete="${isLogin ? 'current-password' : 'new-password'}" required>
        </label>
        ${!isLogin ? `
          <label class="field">
            <span>${t('စကားဝှက် ထပ်ရိုက်ရန်', 'Confirm Password')}</span>
            <input name="confirm" type="password" minlength="6" autocomplete="new-password" required>
          </label>
        ` : ''}
        <button type="submit" class="primary-btn" ${state.authBusy ? 'disabled' : ''}>
          ${state.authBusy ? t('လုပ်ဆောင်နေပါသည်…', 'Please wait…') : (isLogin ? t('ဝင်ရန်', 'Sign In') : t('အကောင့်ဖွင့်ရန်', 'Create Account'))}
        </button>
      </form>
      ${state.authMsg ? `<p class="notice ${state.authOk ? 'ok' : 'err'}">${esc(state.authMsg)}</p>` : ''}
    </section>
  `;
}

function renderWalletAndTopUp() {
  const email = state.session?.user?.email || '';
  const kyat = state.wallet?.kyatBalance ?? 0;
  const badges = activePlanBadges(state.wallet);

  return `
    <section class="wallet-hero">
      <div class="wallet-top">
        <div class="wallet-email">${esc(email)}</div>
        <button type="button" id="refresh-wallet-btn" class="refresh-pill" ${state.walletBusy ? 'disabled' : ''}>
          ${state.walletBusy ? t('စစ်နေသည်…', 'Syncing…') : t('↻ ပြန်စစ်မည်', '↻ Refresh')}
        </button>
      </div>
      <div class="wallet-label">${t('လက်ကျန် ကျပ်ငွေ', 'AVAILABLE KYAT')}</div>
      <div class="wallet-amount">${esc(fmtKyat(kyat))}</div>
      <div class="active-tags">
        ${badges.length
          ? badges.map(b => `<span class="active-tag">✓ ${esc(b)}</span>`).join('')
          : `<span class="active-tag">${t('Free Account', 'Free Account')}</span>`}
      </div>
    </section>

    <section class="card" id="topup-section">
      <h2>✈ ${t('Telegram Bot ဖြင့် ငွေဖြည့်ရန်', 'Top Up via Telegram Bot')}</h2>
      <p class="muted">${t('ငွေပမာဏရွေးချယ် (သို့) ရိုက်ထည့်ပြီး ခလုတ်နှိပ်ပါက Telegram Bot သို့ တိုက်ရိုက်ချိတ်ဆက်ပေးပါမည်။ ငွေလွှဲအတည်ပြုပြီးသည်နှင့် ဤအကောင့်ထဲ ကျပ်အလိုအလျောက်ဝင်ပါမည်။', 'Enter or pick an amount to connect directly to Telegram Bot. Once approved, Kyat is added to this account automatically.')}</p>
      <div class="preset-row">
        ${TOPUP_PRESETS.map(amt => `
          <button type="button" data-preset="${amt}" class="preset-chip ${Number(state.topUpAmount) === amt ? 'selected' : ''}">
            ${esc(fmtKyat(amt))}
          </button>
        `).join('')}
      </div>
      <form id="topup-form" class="form-stack" style="margin-top:10px">
        <label class="field">
          <span>${t('ငွေပမာဏ (ကျပ်)', 'Amount (Kyat)')}</span>
          <input name="amount" type="number" min="100" max="10000000" value="${esc(state.topUpAmount)}" placeholder="10000" required>
        </label>
        <button type="submit" class="primary-btn" ${state.topUpBusy ? 'disabled' : ''}>
          ${state.topUpBusy ? t('Telegram Bot သို့ ချိတ်ဆက်နေပါသည်…', 'Connecting to Telegram Bot…') : t('Telegram Bot ဖြင့် ငွေဖြည့်မည်', 'Top Up with Telegram Bot')}
        </button>
      </form>
      ${state.topUpMsg ? `<p class="notice ${state.topUpOk ? 'info' : 'err'}">${esc(state.topUpMsg)}</p>` : ''}
    </section>
  `;
}

function renderPlansSection() {
  const systems = state.catalog?.systems || [];
  if (!systems.length) {
    return `<section class="card"><p class="muted">${t('Plan စာရင်း ဖတ်နေပါသည်…', 'Loading plans…')}</p></section>`;
  }
  const activeSys = systems.find(s => s.id === state.selectedSystem) || systems[0];
  const paidPlans = (activeSys.plans || []).filter(p => p.level !== 'Free');

  return `
    <section class="card">
      <h2>💎 ${t('Plan ဝယ်ယူရန်', 'Choose a Plan')}</h2>
      <p class="muted">${t('ဝယ်ယူပြီးသည်နှင့် AstroK Pro Android / iOS App ထဲတွင် ဤ Email Account ဖြင့် ဝင်လိုက်ရုံဖြင့် အလိုအလျောက် ပွင့်လာပါမည်။', 'After purchase, sign in with this same email in the AstroK Pro Android or iOS app to unlock automatically.')}</p>

      <nav class="sys-tabs" style="margin-top:12px" aria-label="Systems">
        ${systems.map(sys => `
          <button type="button" data-sys="${esc(sys.id)}" class="${sys.id === activeSys.id ? 'selected' : ''}">
            ${esc(state.english ? sys.titleEn : sys.titleMm)}
          </button>
        `).join('')}
      </nav>

      <div class="plan-stack">
        ${paidPlans.map(plan => {
          const active = isPlanActive(state.wallet, activeSys.id, plan.level);
          const inc = (state.english ? plan.included?.en : plan.included?.mm) || [];
          const lck = (state.english ? plan.locked?.en : plan.locked?.mm) || [];
          return `
            <article class="plan-card ${active ? 'active' : ''}">
              <div class="plan-head">
                <h3>${esc((state.english ? activeSys.titleEn : activeSys.titleMm) + ' · ' + plan.level)}</h3>
                ${active ? `<span class="badge-active">✓ ${t('အသုံးပြုနေသည်', 'Active')}</span>` : ''}
              </div>
              <ul class="feat-list">
                ${inc.map(item => `<li class="inc"><span>✓</span>${esc(item)}</li>`).join('')}
                ${lck.length ? '<li class="div"></li>' : ''}
                ${lck.map(item => `<li class="lck"><span>×</span>${esc(item)}</li>`).join('')}
              </ul>
              <button type="button" class="primary-btn" data-open-buy="${esc(activeSys.id)}:${esc(plan.level)}">
                ${t('ဈေးနှုန်းကြည့်၍ ဝယ်ယူမည်', 'View Prices & Buy')}
              </button>
            </article>
          `;
        }).join('')}
      </div>
    </section>
  `;
}

function renderPriceModal() {
  if (!state.dialogPlan) return '';
  const { system, plan } = state.dialogPlan;
  const terms = state.english ? ['1 month', '1 year', 'Lifetime'] : ['၁ လ', '၁ နှစ်', 'တစ်သက်တာ'];
  const prices = plan.prices || [];
  const oldPrices = plan.oldPrices || [];
  return `
    <div class="modal-backdrop" id="modal-backdrop">
      <section class="modal-sheet" role="dialog" aria-modal="true">
        <header class="modal-head">
          <strong>${esc((state.english ? system.titleEn : system.titleMm) + ' · ' + plan.level)}</strong>
          <button type="button" class="modal-close" id="modal-close" aria-label="Close">×</button>
        </header>
        <div class="price-list">
          ${prices.map((pr, idx) => `
            <div class="price-row">
              <div>
                <strong>${esc(terms[idx] || '')}</strong>
                ${oldPrices[idx] && oldPrices[idx] > pr ? `<del>${esc(fmtKyat(oldPrices[idx]))}</del>` : ''}
                <b>${esc(fmtKyat(pr))}</b>
              </div>
              <button type="button" class="buy-small-btn" data-confirm-buy="${idx}" ${state.buyingIdx !== null ? 'disabled' : ''}>
                ${state.buyingIdx === idx ? t('ဝယ်နေသည်…', 'Buying…') : t('ဝယ်ယူမည်', 'Buy Now')}
              </button>
            </div>
          `).join('')}
        </div>
        ${state.buyMsg ? `<p class="notice ${state.buyOk ? 'ok' : 'err'}">${esc(state.buyMsg)}</p>` : ''}
        ${state.buyNeedsTopUp ? `
          <button type="button" id="jump-topup-btn" class="primary-btn" style="margin-top:10px">
            ✈ ${t('Telegram Bot ဖြင့် ငွေဖြည့်ရန် သွားမည်', 'Go to Telegram Bot Top Up')}
          </button>
        ` : ''}
      </section>
    </div>
  `;
}

function render() {
  document.documentElement.lang = state.english ? 'en' : 'my';
  app.innerHTML = `
    <header class="topbar">
      <div class="topbar-inner">
        <div class="brand">
          <img src="./logo.png" alt="AstroK Pro">
          <div>
            <strong>AstroK Pro</strong>
            <small>${t('Plans နှင့် ငွေဖြည့်စင်တာ', 'Plans & Top-Up Center')}</small>
          </div>
        </div>
        <div class="topbar-actions">
          <button type="button" id="lang-toggle" class="lang-btn">${state.english ? 'မြန်မာ' : 'EN'}</button>
          ${state.session ? `<button type="button" id="signout-btn" class="ghost-btn danger">${t('ထွက်ရန်', 'Sign Out')}</button>` : ''}
        </div>
      </div>
    </header>

    <main class="wrap">
      ${state.session ? renderWalletAndTopUp() : renderAuthCard()}
      ${renderPlansSection()}
      <p class="foot-note">${t('AstroK Pro Account တစ်ခုတည်းဖြင့် Android, iOS နှင့် Web အားလုံးတွင် အလိုအလျောက် ချိတ်ဆက်သုံးနိုင်ပါသည်။', 'One AstroK Pro account syncs automatically across Android, iOS, and Web.')}</p>
    </main>

    ${renderPriceModal()}
  `;
  bindEvents();
}

function bindEvents() {
  document.querySelector('#lang-toggle')?.addEventListener('click', () => {
    state.english = !state.english;
    localStorage.setItem(LANG_KEY, state.english ? 'en' : 'my');
    render();
  });

  document.querySelector('#signout-btn')?.addEventListener('click', () => {
    saveSession(null);
    state.wallet = null;
    state.topUpMsg = '';
    state.buyMsg = '';
    render();
  });

  document.querySelectorAll('[data-auth-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.authMode = btn.dataset.authMode;
      state.authMsg = '';
      render();
    });
  });

  document.querySelector('#auth-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    if (state.authBusy) return;
    const fd = new FormData(e.currentTarget);
    const email = String(fd.get('email') || '').trim();
    const password = String(fd.get('password') || '');
    const confirm = String(fd.get('confirm') || '');
    if (state.authMode === 'signup' && password !== confirm) {
      state.authOk = false;
      state.authMsg = t('စကားဝှက် နှစ်ခု မတူပါ။', 'Passwords do not match.');
      render();
      return;
    }
    state.authBusy = true;
    state.authMsg = '';
    render();
    try {
      const path = state.authMode === 'signup'
        ? '/auth/v1/signup'
        : '/auth/v1/token?grant_type=password';
      const res = await fetchWithRetry(path, {
        method: 'POST',
        headers: { apikey: PUBLISHABLE_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.msg || data?.error_description || data?.error || 'AUTH_FAILED');
      if (data?.access_token && data?.user?.id) {
        saveSession({
          access_token: data.access_token,
          refresh_token: data.refresh_token || '',
          expires_at: data.expires_at || (Math.floor(Date.now() / 1000) + Number(data.expires_in || 3600)),
          user: data.user
        });
        state.authMsg = '';
        await refreshWallet();
      } else {
        state.authOk = true;
        state.authMsg = t('Email ထဲသို့ အတည်ပြုလင့်ခ် ပို့ပြီးပါပြီ။ အတည်ပြုပြီးပါက Login ဝင်နိုင်ပါသည်။', 'Confirmation link sent to your email. Confirm and sign in.');
      }
    } catch (err) {
      state.authOk = false;
      state.authMsg = formatAuthError(err?.message);
    } finally {
      state.authBusy = false;
      render();
    }
  });

  document.querySelector('#refresh-wallet-btn')?.addEventListener('click', () => {
    void refreshWallet();
  });

  document.querySelectorAll('[data-preset]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.topUpAmount = btn.dataset.preset;
      state.topUpMsg = '';
      render();
    });
  });

  document.querySelector('#topup-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    if (state.topUpBusy) return;
    const fd = new FormData(e.currentTarget);
    const amount = Math.floor(Number(fd.get('amount')));
    state.topUpAmount = String(fd.get('amount') || '');
    if (!Number.isFinite(amount) || amount < 100 || amount > 10000000) {
      state.topUpOk = false;
      state.topUpMsg = t('၁၀၀ မှ ၁၀,၀၀၀,၀၀၀ ကျပ်အတွင်း ထည့်ပေးပါ။', 'Enter an amount from 100 to 10,000,000 Kyat.');
      render();
      return;
    }
    const tgWindow = window.open('', '_blank');
    state.topUpBusy = true;
    state.topUpMsg = '';
    render();
    try {
      const data = await callRpc('create_telegram_app_checkout', { p_offer: `topup:${amount}` });
      const token = String(data?.token || '').trim().toLowerCase();
      if (!token) throw new Error('INVALID_TOKEN');
      const url = `${TG_ORIGIN}${TG_BOT_HANDLE}?start=${encodeURIComponent('checkout_' + token)}`;
      state.topUpOk = true;
      state.topUpMsg = t('Telegram Bot ဖွင့်ပြီးပါပြီ။ ငွေလွှဲပြေစာပို့ပြီး အတည်ပြုပြီးသည်နှင့် အပေါ်မှ «ပြန်စစ်မည်» ကို နှိပ်ပါ။', 'Telegram Bot opened. After payment approval, tap Refresh above.');
      if (tgWindow && !tgWindow.closed) tgWindow.location.href = url;
      else window.location.href = url;
    } catch {
      try { tgWindow?.close(); } catch {}
      state.topUpOk = false;
      state.topUpMsg = t('Telegram Bot သို့ ချိတ်ဆက်၍မရပါ။ ထပ်စမ်းပေးပါ။', 'Could not connect to Telegram Bot. Please try again.');
    } finally {
      state.topUpBusy = false;
      render();
    }
  });

  document.querySelectorAll('[data-sys]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.selectedSystem = btn.dataset.sys;
      render();
    });
  });

  document.querySelectorAll('[data-open-buy]').forEach(btn => {
    btn.addEventListener('click', () => {
      const [sysId, level] = btn.dataset.openBuy.split(':');
      const system = (state.catalog?.systems || []).find(s => s.id === sysId);
      const plan = system?.plans?.find(p => p.level === level);
      if (system && plan) {
        state.dialogPlan = { system, plan };
        state.buyMsg = '';
        state.buyOk = false;
        state.buyNeedsTopUp = false;
        render();
      }
    });
  });

  document.querySelector('#modal-close')?.addEventListener('click', () => {
    state.dialogPlan = null;
    render();
  });
  document.querySelector('#modal-backdrop')?.addEventListener('click', e => {
    if (e.target.id === 'modal-backdrop') {
      state.dialogPlan = null;
      render();
    }
  });

  document.querySelector('#jump-topup-btn')?.addEventListener('click', () => {
    state.dialogPlan = null;
    render();
    document.querySelector('#topup-section')?.scrollIntoView({ behavior: 'smooth' });
  });

  document.querySelectorAll('[data-confirm-buy]').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!state.dialogPlan || state.buyingIdx !== null) return;
      if (!state.session?.user?.id) {
        state.buyOk = false;
        state.buyMsg = t('Plan ဝယ်ယူရန် အပေါ်တွင် Account အရင်ဝင်ပါ။', 'Please sign in above before purchasing a plan.');
        render();
        return;
      }
      const idx = Number(btn.dataset.confirmBuy);
      const termIds = ['month', 'year', 'lifetime'];
      const { system, plan } = state.dialogPlan;
      const price = plan.prices[idx];

      state.buyingIdx = idx;
      state.buyMsg = '';
      state.buyNeedsTopUp = false;
      render();
      try {
        const body = await callRpc('purchase_plan_with_kyat', {
          p_expected_user: state.session.user.id,
          p_system: system.id,
          p_plan: plan.level.toLowerCase(),
          p_term: termIds[idx],
          p_expected_price: price,
          p_request_id: crypto.randomUUID()
        });
        const status = typeof body === 'string' ? body : (body?.status || (body?.wallet ? 'OK' : 'ERROR'));
        if (status === 'OK' || body?.wallet) {
          state.buyOk = true;
          state.buyMsg = t(
            'Plan ဝယ်ယူပြီးပါပြီ။ Android / iOS App ထဲတွင် ဤ Email Account ဖြင့် ဝင်လိုက်သည်နှင့် အလိုအလျောက် အသုံးပြုနိုင်ပါပြီ။',
            'Plan purchased! Sign in with this email in the Android or iOS app to use it immediately.'
          );
          if (body?.wallet) state.wallet = body.wallet;
          else await refreshWallet();
        } else if (String(status).includes('INSUFFICIENT')) {
          state.buyOk = false;
          state.buyNeedsTopUp = true;
          state.buyMsg = t('ကျပ်လက်ကျန် မလုံလောက်ပါ။ Telegram Bot ဖြင့် အရင်ငွေဖြည့်ပေးပါ။', 'Insufficient Kyat balance. Please top up via Telegram Bot first.');
        } else if (String(status).includes('LIFETIME')) {
          state.buyOk = true;
          state.buyMsg = t('တစ်သက်တာ အသုံးပြုခွင့် ရရှိပြီးသားပါ။', 'You already have lifetime access.');
        } else {
          state.buyOk = false;
          state.buyMsg = t('ဝယ်ယူမှု မအောင်မြင်သေးပါ။ ထပ်စမ်းပေးပါ။', 'Could not complete purchase. Please try again.');
        }
      } catch {
        state.buyOk = false;
        state.buyMsg = t('ဝယ်ယူမှု မအောင်မြင်သေးပါ။ ထပ်စမ်းပေးပါ။', 'Could not complete purchase. Please try again.');
      } finally {
        state.buyingIdx = null;
        render();
      }
    });
  });
}

// Auto-refresh balance when returning from Telegram Bot
window.addEventListener('focus', () => {
  if (state.session && !state.walletBusy) void refreshWallet();
});

async function init() {
  render();
  try {
    const res = await fetch('./data/subscription_plans.json');
    if (res.ok) state.catalog = await res.json();
  } catch {}
  if (state.session) await refreshWallet();
  else render();
}

void init();
