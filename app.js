// =====================================================
//  app.js  ─  メインロジック
// =====================================================

/* ── 定数 ── */
const LOCK_KEY = id => `invoice_lock_${id}`;
const ATTEMPT_KEY = id => `invoice_attempts_${id}`;

/* ── ユーティリティ ── */
const fmt = (n) => {
  const num = parseInt(String(n).replace(/[^0-9]/g, ''), 10);
  return isNaN(num) ? '—' : `¥${num.toLocaleString('ja-JP')}`;
};

const getEl = id => document.getElementById(id);

function showMsg(elId, type, iconHtml, text) {
  const el = getEl(elId);
  el.className = `msg ${type} show`;
  el.innerHTML = `<span class="msg-icon">${iconHtml}</span><span>${text}</span>`;
}

function hideMsg(elId) {
  const el = getEl(elId);
  el.className = 'msg';
}

function showError(title, body) {
  getEl('loading-overlay').classList.add('hidden');
  getEl('login-view').style.display = 'none';
  getEl('invoice-view').style.display = 'none';
  getEl('error-view').style.display = 'block';
  getEl('err-title').textContent = title;
  getEl('err-body').textContent = body;
}

/* ── URL から ID 取得 ── */
function getIdFromUrl() {
  const params = new URLSearchParams(window.location.search);
  return params.get('id');
}

/* ── スプレッドシートからデータ取得 ── */
async function fetchSheetData() {
  const { SHEET_ID, SHEET_NAME } = CONFIG;
  const url =
    `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:json&sheet=${encodeURIComponent(SHEET_NAME)}`;

  const res = await fetch(url);
  if (!res.ok) throw new Error('fetch failed');

  const text = await res.text();
  // Google の JSONP ラッパーを除去
  const json = JSON.parse(text.match(/google\.visualization\.Query\.setResponse\(([\s\S]*)\)/)[1]);

  const cols = CONFIG.COLUMNS;
  const rows = json.table.rows;
  const skip = CONFIG.HEADER_ROWS;

  return rows.slice(skip).map(row => {
    const c = (i) => {
      const cell = row.c[i - 1];
      return cell && cell.v != null ? String(cell.v).trim() : '';
    };
    return {
      id:       c(cols.id),
      name:     c(cols.name),
      room:     c(cols.room),
      phone:    c(cols.phone),
      rent:     c(cols.rent),
      common:   c(cols.common),
      water:    c(cols.water),
      total:    c(cols.total),
      due:      c(cols.due),
      birthday: c(cols.birthday),
      paid:     c(cols.paid),
      period:   c(cols.period),
    };
  });
}

/* ── ロック管理 ── */
function isLocked(id) {
  try {
    const lockData = JSON.parse(sessionStorage.getItem(LOCK_KEY(id)));
    if (!lockData) return false;
    const now = Date.now();
    if (now < lockData.until) return true;
    sessionStorage.removeItem(LOCK_KEY(id));
    sessionStorage.removeItem(ATTEMPT_KEY(id));
    return false;
  } catch { return false; }
}

function getLockRemaining(id) {
  try {
    const lockData = JSON.parse(sessionStorage.getItem(LOCK_KEY(id)));
    if (!lockData) return 0;
    return Math.ceil((lockData.until - Date.now()) / 60000);
  } catch { return 0; }
}

function recordFailure(id) {
  const key = ATTEMPT_KEY(id);
  const attempts = parseInt(sessionStorage.getItem(key) || '0', 10) + 1;
  sessionStorage.setItem(key, attempts);
  if (attempts >= CONFIG.MAX_ATTEMPTS) {
    const until = Date.now() + CONFIG.LOCK_MINUTES * 60 * 1000;
    sessionStorage.setItem(LOCK_KEY(id), JSON.stringify({ until }));
    return true; // locked now
  }
  return false;
}

function clearAttempts(id) {
  sessionStorage.removeItem(ATTEMPT_KEY(id));
  sessionStorage.removeItem(LOCK_KEY(id));
}

function getRemainingAttempts(id) {
  const attempts = parseInt(sessionStorage.getItem(ATTEMPT_KEY(id)) || '0', 10);
  return CONFIG.MAX_ATTEMPTS - attempts;
}

/* ── グローバル状態 ── */
let _tenantData = null;
let _currentId  = null;

/* ── ログイン処理 ── */
async function doLogin() {
  const id  = _currentId;
  const pw  = getEl('pw-input').value.trim();
  const btn = getEl('login-btn');

  hideMsg('login-msg');

  if (!pw) {
    showMsg('login-msg', 'error', '⚠️', 'パスワードを入力してください。');
    return;
  }

  // ロックチェック
  if (isLocked(id)) {
    const min = getLockRemaining(id);
    showMsg('login-msg', 'error', '🔒', `ログイン試行回数が上限を超えました。${min}分後に再試行してください。`);
    return;
  }

  btn.disabled = true;
  btn.textContent = '確認中...';

  try {
    const data = await fetchSheetData();
    const tenant = data.find(r => r.id === id);

    if (!tenant) {
      showError('IDが見つかりません', '指定されたIDのデータが見つかりません。URLをご確認ください。');
      return;
    }

    // パスワード検証（電話番号下4桁 or 生年月日）
    const phoneLast4 = tenant.phone.replace(/[^0-9]/g, '').slice(-4);
    const birthday   = tenant.birthday.replace(/[^0-9]/g, '');
    const valid = (pw === phoneLast4) || (birthday && pw === birthday);

    if (!valid) {
      const newlyLocked = recordFailure(id);
      if (newlyLocked) {
        showMsg('login-msg', 'error', '🔒', `ログイン失敗が${CONFIG.MAX_ATTEMPTS}回に達しました。${CONFIG.LOCK_MINUTES}分間ブロックされます。`);
      } else {
        const left = getRemainingAttempts(id);
        showMsg('login-msg', 'error', '✕', `パスワードが違います。残り ${left} 回試行できます。`);
        getEl('pw-input').classList.add('error-state');
        getEl('pw-input').value = '';
      }
      return;
    }

    clearAttempts(id);
    _tenantData = tenant;
    renderInvoice(tenant);

  } catch (err) {
    showMsg('login-msg', 'error', '⚠️', 'データの取得に失敗しました。しばらくしてから再試行してください。');
    console.error(err);
  } finally {
    btn.disabled = false;
    btn.textContent = 'ログイン';
  }
}

/* ── 請求書レンダリング ── */
function renderInvoice(t) {
  getEl('login-view').style.display = 'none';

  // ヘッダー
  getEl('room-tag').textContent  = `${t.room}`;
  getEl('inv-name').textContent  = t.name;
  getEl('inv-period').textContent = t.period || '請求書';

  // 支払済バッジ
  const paidTag = getEl('paid-tag');
  if (t.paid === '済' || t.paid.toLowerCase() === 'paid') {
    paidTag.textContent = '支払済';
    paidTag.className   = 'tag tag-paid';
  } else {
    paidTag.textContent = 'お支払い待ち';
    paidTag.className   = 'tag tag-unpaid';
  }

  // 金額
  getEl('inv-rent').textContent   = fmt(t.rent);
  getEl('inv-common').textContent = fmt(t.common);
  getEl('inv-water').textContent  = fmt(t.water);
  getEl('inv-total').textContent  = fmt(t.total);
  getEl('inv-due').textContent    = t.due || '—';

  // 振込先
  const b = CONFIG.BANK;
  getEl('bank-name').textContent   = b.name;
  getEl('bank-branch').textContent = b.branch;
  getEl('bank-type').textContent   = b.type;
  getEl('bank-num').textContent    = b.number;
  getEl('bank-holder').textContent = b.holder;

  getEl('invoice-view').style.display = 'block';
}

/* ── 初期化 ── */
(async () => {
  const id = getIdFromUrl();
  _currentId = id;

  // 少しローディングを見せる（UX）
  await new Promise(r => setTimeout(r, 700));

  getEl('loading-overlay').classList.add('hidden');

  if (!id) {
    showError('URLが正しくありません', 'このページはSMSで届いたURLからアクセスしてください。');
    return;
  }

  // ロック済みならすぐ知らせる
  if (isLocked(id)) {
    const min = getLockRemaining(id);
    getEl('login-view').style.display = 'block';
    showMsg('login-msg', 'error', '🔒', `ログイン試行回数が上限を超えました。${min}分後に再試行してください。`);
    getEl('login-btn').disabled = true;
    return;
  }

  // ログイン画面を表示
  getEl('login-view').style.display = 'block';

  // Enterキーでもログイン可
  getEl('pw-input').addEventListener('keydown', e => {
    if (e.key === 'Enter') doLogin();
  });

  // 入力開始でエラー状態リセット
  getEl('pw-input').addEventListener('input', () => {
    getEl('pw-input').classList.remove('error-state');
    hideMsg('login-msg');
  });
})();
