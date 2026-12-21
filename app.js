/* 가계부 — 단일 페이지 앱 (vanilla JS, Supabase RPC 전용) */
(function () {
  'use strict';

  const CFG = window.LEDGER_CONFIG;
  const IS_DATE = new URLSearchParams(location.search).get('view') === 'date';

  /* ═══════════════ util ═══════════════ */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = v => Number(v) || 0;
  const sum = arr => arr.reduce((a, b) => a + num(b), 0);
  const fmt = n => Math.round(num(n)).toLocaleString('ko-KR');
  const won = n => fmt(n) + '원';
  const pad = n => String(n).padStart(2, '0');

  function kstDate(iso) { return new Date(new Date(iso ?? Date.now()).getTime() + 9 * 3600 * 1000); }
  function todayKST() { return kstDate().toISOString().slice(0, 10); }
  function nowMonthKST() { return kstDate().toISOString().slice(0, 7); }
  function nowLocalInputKST() { return kstDate().toISOString().slice(0, 16); }
  function toLocalInput(iso) { return kstDate(iso).toISOString().slice(0, 16); }
  function addMonth(m, d) { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo - 1 + d, 1)).toISOString().slice(0, 7); }
  function monthLabel(m) { const [y, mo] = m.split('-').map(Number); return `${y}년 ${mo}월`; }
  function monthRange(m) {
    const from = new Date(`${m}-01T00:00:00+09:00`);
    const to = new Date(`${addMonth(m, 1)}-01T00:00:00+09:00`);
    return { from: from.toISOString(), to: to.toISOString() };
  }
  function dateKey(iso) { return kstDate(iso).toISOString().slice(0, 10); }
  function timeKST(iso) { return kstDate(iso).toISOString().slice(11, 16); }
  function dowKR(ds) { return ['일', '월', '화', '수', '목', '금', '토'][new Date(ds + 'T12:00:00+09:00').getUTCDay()]; }
  function niceDate(ds) { const p = ds.split('-'); return `${Number(p[1])}월 ${Number(p[2])}일 (${dowKR(ds)})`; }
  function daysInMonth(m) { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 0)).getUTCDate(); }
  function hexToSoft(hex) {
    const h = String(hex || '').replace('#', '');
    if (h.length !== 6) return '';
    return `rgba(${parseInt(h.slice(0, 2), 16)},${parseInt(h.slice(2, 4), 16)},${parseInt(h.slice(4, 6), 16)},0.13)`;
  }

  class AuthError extends Error { }

  async function rpc(fn, args) {
    let res;
    try {
      res = await fetch(CFG.url + CFG.functionsPath + fn, {
        method: 'POST',
        headers: { apikey: CFG.key, 'Content-Type': 'application/json' },
        body: JSON.stringify(args || {}),
      });
    } catch (e) { throw new Error('네트워크에 연결할 수 없어요. 인터넷 상태를 확인해 주세요.'); }
    let data = null;
    try { data = await res.json(); } catch (e) { }
    if (!res.ok) {
      const msg = (data && (data.message || data.error)) || ('요청 실패 (' + res.status + ')');
      throw new Error(msg);
    }
    if (data && data.ok === false && data.error === 'auth') throw new AuthError('auth');
    return data;
  }

  function toast(msg, isErr) {
    const root = $('#toast-root'); if (!root) return;
    const el = document.createElement('div');
    el.className = 'toast' + (isErr ? ' err' : '');
    el.textContent = msg;
    root.appendChild(el);
    setTimeout(() => el.remove(), 2600);
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); toast('복사했어요'); }
    catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); toast('복사했어요'); } catch (e2) { toast('복사할 수 없어요', true); }
      ta.remove();
    }
  }

  /* ═══════════════ state ═══════════════ */
  const S = {
    ready: false, status: null,
    token: null, tab: 'dashboard', month: nowMonthKST(),
    accounts: [], cats: [], rules: [], installments: [], tx: [], review: [], me: null,
    filters: { type: 'all', account: 'all', cat: 'all', q: '' },
    modal: null, importState: null,
    loginErr: '', loginBusy: false,
    dateToken: null, dateData: null, dateMonth: nowMonthKST(), dateErr: '', dateBusy: false,
  };

  const KIND_LABEL = { bank: '은행', card: '카드', cash: '현금', loan: '대출' };
  const TYPE_LABEL = { expense: '지출', income: '수입', transfer: '이체' };
  const NAV = [
    { id: 'dashboard', icon: '📊', label: '대시보드', short: '홈' },
    { id: 'tx', icon: '🧾', label: '거래내역', short: '거래' },
    { id: 'assets', icon: '🏦', label: '자산·대출', short: '자산' },
    { id: 'review', icon: '🔔', label: '알림 확인함', short: '확인함' },
    { id: 'date', icon: '💙', label: '데이트통장', short: '데이트' },
  ];

  function accMap() { return Object.fromEntries(S.accounts.map(a => [a.id, a])); }
  function catMap() { return Object.fromEntries(S.cats.map(c => [c.id, c])); }
  function emptyHTML(title, sub) {
    return `<div class="empty"><span class="big">🗂️</span>${esc(title)}${sub ? `<div style="margin-top:4px;font-size:12.5px">${esc(sub)}</div>` : ''}</div>`;
  }
  function handleErr(e) {
    if (e instanceof AuthError) { authLost(); return; }
    console.error(e);
    toast(e && e.message ? e.message : '오류가 발생했어요', true);
  }
  function authLost() {
    localStorage.removeItem('ledger.token.v1');
    S.token = null; S.tab = 'dashboard'; closeModal(); render();
    toast('다시 로그인해 주세요', true);
  }

  /* ═══════════════ boot ═══════════════ */
  async function boot() {
    if (IS_DATE) { await bootDate(); return; }
    const saved = localStorage.getItem('ledger.token.v1');
    if (saved) {
      try {
        const s = await rpc('ledger_session', { p_token: saved });
        if (s && s.ok && s.scope === 'owner') {
          S.token = saved;
          await loadAll();
          S.ready = true; render();
          return;
        }
      } catch (e) { /* fall through */ }
      localStorage.removeItem('ledger.token.v1');
    }
    try { S.status = await rpc('ledger_status'); }
    catch (e) { S.status = { ok: false, error: e.message }; }
    S.ready = true; render();
  }

  async function loadAll() {
    const [me, acc, cat, rules, inst, rev] = await Promise.all([
      rpc('ledger_me', { p_token: S.token }),
      rpc('ledger_account_list', { p_token: S.token }),
      rpc('ledger_category_list', { p_token: S.token }),
      rpc('ledger_rule_list', { p_token: S.token }),
      rpc('ledger_installment_list', { p_token: S.token }),
      rpc('ledger_tx_review_list', { p_token: S.token }),
    ]);
    S.me = me;
    S.accounts = acc.accounts || [];
    S.cats = cat.categories || [];
    S.rules = rules.rules || [];
    S.installments = inst.installments || [];
    S.review = rev.transactions || [];
    await loadMonth();
  }
  async function loadMonth() {
    const { from, to } = monthRange(S.month);
    const r = await rpc('ledger_tx_list', { p_token: S.token, p_from: from, p_to: to });
    S.tx = r.transactions || [];
  }

  /* ═══════════════ render: root ═══════════════ */
  function render() {
    const app = $('#app');
    if (IS_DATE) { renderDateView(app); return; }
    if (!S.ready) { app.innerHTML = `<div class="loading"><div class="spinner"></div>불러오는 중…</div>`; return; }
    if (!S.token) { renderAuth(app); renderModal(); return; }
    app.innerHTML = shellHTML();
    const view = $('#view');
    if (S.tab === 'dashboard') view.innerHTML = dashboardHTML();
    else if (S.tab === 'tx') view.innerHTML = txHTML();
    else if (S.tab === 'assets') view.innerHTML = assetsHTML();
    else if (S.tab === 'review') view.innerHTML = reviewHTML();
    else if (S.tab === 'date') view.innerHTML = dateTabHTML();
    else if (S.tab === 'settings') view.innerHTML = settingsHTML();
    renderModal();
  }

  function shellHTML() {
    const badge = S.review.length ? `<span class="badge">${S.review.length > 99 ? '99+' : S.review.length}</span>` : '';
    return `<div class="shell">
      <aside class="sidebar">
        <div class="brand"><span class="logo">💰</span><span>가계부</span></div>
        <nav class="nav">
          ${NAV.map(n => `<button class="nav-item ${S.tab === n.id ? 'active' : ''}" data-act="tab" data-tab="${n.id}"><span class="ico">${n.icon}</span><span class="grow">${n.label}</span>${n.id === 'review' ? badge : ''}</button>`).join('')}
          <button class="nav-item" data-act="open-import"><span class="ico">📥</span><span class="grow">명세서 가져오기</span></button>
          <button class="nav-item ${S.tab === 'settings' ? 'active' : ''}" data-act="tab" data-tab="settings"><span class="ico">⚙️</span><span class="grow">설정</span></button>
        </nav>
        <div class="sidebar-foot">
          <button class="btn btn-primary btn-block" data-act="open-tx-add">+ 거래 추가</button>
        </div>
      </aside>
      <div class="main">
        <header class="topbar">
          <div class="brand"><span class="logo">💰</span><span>가계부</span></div>
          <div class="topbar-actions">
            <button class="icon-btn" data-act="open-import" aria-label="명세서 가져오기">📥</button>
            <button class="icon-btn" data-act="tab" data-tab="settings" aria-label="설정">⚙️</button>
            <button class="btn btn-primary btn-sm" data-act="open-tx-add">+ 거래</button>
          </div>
        </header>
        <main class="view" id="view"></main>
      </div>
      <nav class="bottomnav">
        ${NAV.map(n => `<button class="${S.tab === n.id ? 'active' : ''}" data-act="tab" data-tab="${n.id}"><span class="ico">${n.icon}</span><span>${n.short}</span>${n.id === 'review' && S.review.length ? `<span class="badge">${S.review.length > 99 ? '99+' : S.review.length}</span>` : ''}</button>`).join('')}
      </nav>
    </div>`;
  }

  /* ═══════════════ auth screen ═══════════════ */
  function renderAuth(app) {
    if (S.status && S.status.ok && S.status.initialized === false) {
      app.innerHTML = `<div class="auth-wrap"><div class="auth-card">
        <div class="auth-logo">💰</div><h1>가계부 시작하기</h1>
        <p class="auth-sub">처음 한 번만 PIN과 웹훅 시크릿을 정하면 돼요</p>
        <form id="setup-form" style="text-align:left">
          <div class="setup-field"><label>개인 PIN (4자 이상)</label><input class="input" id="setup-pin" type="password" inputmode="numeric" autocomplete="new-password" required minlength="4"></div>
          <div class="setup-field"><label>개인 PIN 확인</label><input class="input" id="setup-pin2" type="password" inputmode="numeric" autocomplete="new-password" required minlength="4"></div>
          <div class="setup-field"><label>데이트통장 공유 PIN (선택 · 4자 이상)</label><input class="input" id="setup-dpin" type="password" inputmode="numeric" autocomplete="new-password"></div>
          <div class="auth-err" id="setup-err"></div>
          <button class="btn btn-primary btn-block" type="submit">시작하기</button>
        </form>
        <div class="auth-links">이 가계부는 이 브라우저와 Supabase에만 저장돼요</div>
      </div></div>`;
      $('#setup-form').addEventListener('submit', async ev => {
        ev.preventDefault();
        const pin = $('#setup-pin').value.trim(), pin2 = $('#setup-pin2').value.trim(), dpin = $('#setup-dpin').value.trim();
        const err = $('#setup-err');
        if (pin.length < 4) { err.textContent = 'PIN은 4자 이상이어야 해요'; return; }
        if (pin !== pin2) { err.textContent = 'PIN이 서로 달라요'; return; }
        if (dpin && dpin.length < 4) { err.textContent = '데이트통장 PIN은 4자 이상이어야 해요'; return; }
        try {
          const r = await rpc('ledger_setup', { p_owner_pin: pin, p_date_pin: dpin || null });
          if (!r.ok) { err.textContent = '설정에 실패했어요 (' + (r.error || '') + ')'; return; }
          localStorage.setItem('ledger.token.v1', r.token);
          S.token = r.token;
          try { await loadAll(); } catch (e) { err.textContent = e.message; return; }
          render();
        } catch (e) { err.textContent = e.message; }
      });
      return;
    }

    app.innerHTML = `<div class="auth-wrap"><div class="auth-card">
      <div class="auth-logo">💰</div><h1>가계부</h1>
      <p class="auth-sub">개인 PIN을 입력해 주세요</p>
      <form id="login-form">
        <input id="login-pin" class="pin-input" type="password" inputmode="numeric" autocomplete="current-password" placeholder="••••••" maxlength="64" ${S.loginBusy ? 'disabled' : ''}>
        <div class="auth-err">${esc(S.loginErr || '')}</div>
        <button class="btn btn-primary btn-block" type="submit" ${S.loginBusy ? 'disabled' : ''}>${S.loginBusy ? '확인 중…' : '열기'}</button>
      </form>
      <div class="auth-links">${S.status && S.status.ok ? '가족·지인과 함께 보는 데이트통장은 공유 링크(?view=date)로 열려요' : '서버에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.'}</div>
    </div></div>`;
    const form = $('#login-form');
    form.addEventListener('submit', async ev => {
      ev.preventDefault();
      const pin = $('#login-pin').value;
      S.loginBusy = true; S.loginErr = ''; render();
      try {
        const r = await rpc('ledger_login', { p_pin: pin, p_scope: 'owner' });
        if (r.ok) {
          localStorage.setItem('ledger.token.v1', r.token);
          S.token = r.token;
          try { await loadAll(); } catch (e2) {
            localStorage.removeItem('ledger.token.v1'); S.token = null; S.loginErr = e2.message; S.loginBusy = false; render(); return;
          }
          S.loginBusy = false; render(); return;
        }
        S.loginErr = (r.error === 'wrong_pin' || r.error === 'auth') ? 'PIN이 맞지 않아요' : r.error === 'not_initialized' ? '아직 초기 설정이 필요해요' : '열 수 없어요';
      } catch (e) { S.loginErr = e.message; }
      S.loginBusy = false; render();
    });
  }

  /* ═══════════════ shared bits ═══════════════ */
  function monthNav() {
    return `<div class="month-nav">
      <button data-act="month-prev" aria-label="이전 달">‹</button>
      <span class="m-label">${monthLabel(S.month)}</span>
      <button data-act="month-next" aria-label="다음 달">›</button>
    </div>`;
  }

  function txRowHTML(t) {
    const am = accMap(), cm = catMap();
    const a = am[t.account_id], b = am[t.to_account_id], c = cm[t.category_id];
    const isTransfer = t.type === 'transfer';
    const icon = isTransfer ? '🔁' : (c && c.icon ? c.icon : (t.type === 'income' ? '💰' : '❓'));
    const bg = !isTransfer && c ? hexToSoft(c.color) : '';
    const name = t.merchant || (isTransfer ? '이체' : '(가맹점 없음)');
    const subParts = [];
    if (isTransfer) {
      if (a) subParts.push(a.name);
      if (b) subParts.push('→ ' + b.name);
    } else {
      subParts.push(c ? c.name : '미분류');
      if (a) subParts.push(a.name);
    }
    if (t.memo) subParts.push(t.memo);
    const sign = t.type === 'income' ? '+' : t.type === 'expense' ? '−' : '';
    const badges = [];
    if (t.canceled) badges.push('<span class="mini-badge">취소</span>');
    if (t.needs_review) badges.push('<span class="mini-badge review">확인 필요</span>');
    if (t.is_date_shared) badges.push('<span class="mini-badge date">💙 데이트</span>');
    if (t.installment_months > 1 && t.type === 'expense') badges.push(`<span class="mini-badge inst">${t.installment_months}개월</span>`);
    return `<button class="tx-row ${t.canceled ? 'canceled' : ''}" data-act="edit-tx" data-id="${t.id}">
      <span class="tx-ico" style="${bg ? `background:${bg}` : ''}">${icon}</span>
      <span class="tx-main">
        <span class="tx-name">${esc(name)} ${badges.join(' ')}</span>
        <span class="tx-sub">${esc(subParts.filter(Boolean).join(' · '))}</span>
      </span>
      <span class="tx-amt ${t.type}">${sign}${won(t.amount)}</span>
    </button>`;
  }

  function instRowHTML(i) {
    const total = num(i.total_amount), months = num(i.months), paid = num(i.paid_rounds), remain = num(i.remaining_amount);
    const monthly = Math.round(total / Math.max(1, months));
    const done = remain <= 0 || paid >= months;
    const pct = Math.min(100, Math.round(paid / Math.max(1, months) * 100));
    return `<div class="inst-row" style="padding:11px 0;border-top:1px solid var(--line)">
      <div style="display:flex;justify-content:space-between;gap:8px;align-items:baseline">
        <div style="font-weight:700;font-size:14px">${esc(i.merchant || '할부')} <span class="mini-badge inst">${paid}/${months}회차</span>${done ? ' <span class="mini-badge">완료</span>' : ''}</div>
        <div class="num" style="font-weight:800;font-size:14px">${won(remain)} 남음</div>
      </div>
      <div class="cat-bar" style="margin:7px 0 6px"><span style="width:${pct}%;background:var(--blue)"></span></div>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
        <span style="font-size:12px;color:var(--muted)">월 ${won(monthly)} · 총 ${won(total)}${i.account_name ? ` · ${esc(i.account_name)}` : ''}</span>
        ${done ? '' : `<button class="btn btn-sm" data-act="inst-pay" data-id="${i.id}">+1회차</button>`}
      </div>
    </div>`;
  }

  function computeStats() {
    const active = S.tx.filter(t => !t.canceled);
    const am = accMap();
    const live = S.accounts.filter(a => !a.archived);
    const liquid = live.filter(a => a.kind === 'bank' || a.kind === 'cash');
    const loans = live.filter(a => a.kind === 'loan');
    const liquidBalance = sum(liquid.map(a => a.balance));
    const nonAvailable = sum(live.map(a => a.non_available));
    const loanBalance = sum(loans.map(a => a.balance));
    const interestPayment = sum(loans.map(a => a.interest_payment));
    let income = 0, expense = 0, incomeCount = 0, netLiquid = 0;
    const catAmounts = new Map();
    const isLiq = a => a && (a.kind === 'bank' || a.kind === 'cash');
    for (const t of active) {
      const amt = num(t.amount);
      if (t.type === 'income') { income += amt; incomeCount++; }
      if (t.type === 'expense') { expense += amt; const cid = t.category_id || '_none'; catAmounts.set(cid, (catAmounts.get(cid) || 0) + amt); }
      const a = am[t.account_id], b = am[t.to_account_id];
      if (t.type === 'expense' && isLiq(a)) netLiquid -= amt;
      if (t.type === 'income' && isLiq(a)) netLiquid += amt;
      if (t.type === 'transfer') {
        if (isLiq(a)) netLiquid -= amt;
        if (isLiq(b)) netLiquid += amt;
      }
    }
    const prevBalance = liquidBalance - netLiquid;
    const expectedBalance = prevBalance + income - expense;
    const cm = catMap();
    const byCategory = Array.from(catAmounts.entries()).map(([id, amount]) => {
      const c = cm[id];
      return {
        id, name: c ? c.name : '미분류', color: c ? c.color : '#b0b8c1', icon: c ? (c.icon || '📦') : '❓',
        amount, pct: expense > 0 ? Math.round(amount / expense * 1000) / 10 : 0,
      };
    }).sort((a, b) => b.amount - a.amount);

    const dnum = daysInMonth(S.month);
    const weekCount = Math.ceil(dnum / 7);
    const weekAmts = Array.from({ length: weekCount }, () => 0);
    const dayAmts = Array.from({ length: dnum }, () => 0);
    for (const t of active) {
      if (t.type !== 'expense') continue;
      const day = Number(dateKey(t.occurred_at).slice(8, 10));
      const wi = Math.min(weekCount - 1, Math.floor((day - 1) / 7));
      weekAmts[wi] += num(t.amount);
      dayAmts[day - 1] += num(t.amount);
    }

    const instActive = S.installments.filter(i => num(i.remaining_amount) > 0);
    const instMonthly = sum(instActive.map(i => Math.round(num(i.total_amount) / Math.max(1, num(i.months)))));
    const instRemaining = sum(S.installments.map(i => i.remaining_amount));
    return {
      liquidBalance, nonAvailable, loanBalance, interestPayment, income, expense, incomeCount,
      prevBalance, expectedBalance, byCategory, weekAmts, dayAmts, instActive, instMonthly, instRemaining, loanCount: loans.length,
    };
  }

  /* ═══════════════ dashboard ═══════════════ */
  function dashboardHTML() {
    const st = computeStats();
    const recent = S.tx.filter(t => !t.canceled).slice(0, 6);
    const maxWeek = Math.max(1, ...st.weekAmts);
    const maxDay = Math.max(1, ...st.dayAmts);
    const today = todayKST();
    const isCurMonth = S.month === nowMonthKST();
    const dnum = daysInMonth(S.month);
    return `
    <div class="page-head">
      <div><div class="page-title">대시보드</div><div class="page-sub">${monthLabel(S.month)} 가계부 요약</div></div>
      <div class="head-actions">${monthNav()}${S.month !== nowMonthKST() ? '<button class="btn btn-sm" data-act="month-now">이번 달</button>' : ''}</div>
    </div>
    <section class="hero-card">
      <div class="hero-label">예상 잔액</div>
      <div class="hero-value num">${won(st.expectedBalance)}</div>
      <div class="hero-sub">전월 잔액 ${won(st.prevBalance)} + 수입 ${won(st.income)} − 지출 ${won(st.expense)}</div>
      <div class="hero-row">
        <div>이번 달 지출<b class="num">${won(st.expense)}</b></div>
        <div>이번 달 수입<b class="num">${won(st.income)}</b></div>
        <div>할부 남은 금액<b class="num">${won(st.instRemaining)}</b></div>
      </div>
    </section>
    <div class="metric-grid">
      <div class="metric"><div class="m-label">💳 이번 달 지출</div><div class="m-value num">${won(st.expense)}</div><div class="m-sub">취소 거래 제외</div></div>
      <div class="metric accent"><div class="m-label">💰 이번 달 수입</div><div class="m-value num">${won(st.income)}</div><div class="m-sub">${st.incomeCount}건</div></div>
      <div class="metric"><div class="m-label">🗓 전월 잔액</div><div class="m-value num">${won(st.prevBalance)}</div><div class="m-sub">은행·현금 기준</div></div>
      <div class="metric"><div class="m-label">🔒 비가용자금 총액</div><div class="m-value num">${won(st.nonAvailable)}</div><div class="m-sub">묶인 돈·예약금 등</div></div>
      <div class="metric warn"><div class="m-label">🏦 대출금 잔액</div><div class="m-value num">${won(st.loanBalance)}</div><div class="m-sub">${st.loanCount}건</div></div>
      <div class="metric"><div class="m-label">📉 이자 상환액</div><div class="m-value num">${won(st.interestPayment)}</div><div class="m-sub">월 기준</div></div>
    </div>
    <div class="two-col">
      <div>
        <section class="card">
          <div class="card-head"><h3 class="card-title">카테고리별 지출</h3><span class="card-more num">${won(st.expense)}</span></div>
          ${st.byCategory.length ? `<div class="cat-list">${st.byCategory.map(c => `
            <div class="cat-row">
              <span class="cat-ico" style="background:${hexToSoft(c.color)}">${c.icon}</span>
              <div class="cat-mid">
                <div class="cat-top"><span class="name">${esc(c.name)}</span><span class="pct">${c.pct}%</span></div>
                <div class="cat-bar"><span style="width:${Math.max(2, c.pct)}%;background:${esc(c.color)}"></span></div>
              </div>
              <span class="cat-amt num">${won(c.amount)}</span>
            </div>`).join('')}</div>` : emptyHTML('이번 달 지출이 없어요', '거래를 추가하면 카테고리별로 보여드려요.')}
        </section>
        <section class="card">
          <div class="card-head"><h3 class="card-title">주별 지출</h3><span class="card-more">1~${st.weekAmts.length}주</span></div>
          <div class="week-chart">
            ${st.weekAmts.map((amt, i) => `<div class="week-col" title="${i + 1}주 ${won(amt)}">
              <span class="w-amt num">${amt ? fmt(amt) : ''}</span>
              <div class="w-bar" style="height:${amt ? Math.max(8, Math.round(amt / maxWeek * 80)) : 4}px"></div>
              <span class="w-lbl">${i + 1}주</span>
            </div>`).join('')}
          </div>
          <div class="day-strip" aria-label="날짜별 지출">
            ${st.dayAmts.map((amt, i) => `<div class="day-cell ${isCurMonth && (i + 1) === Number(today.slice(8, 10)) ? 'today' : ''}" title="${i + 1}일 ${won(amt)}">
              <i class="${amt ? '' : 'zero'}" style="height:${amt ? Math.max(6, Math.round(amt / maxDay * 46)) : 2}px"></i>
              ${(i + 1 === 1 || (i + 1) % 5 === 0 || i + 1 === dnum) ? `<em>${i + 1}</em>` : ''}
            </div>`).join('')}
          </div>
          <div class="day-axis"><span>1일</span><span>${Math.round(dnum / 2)}일</span><span>${dnum}일</span></div>
        </section>
      </div>
      <div>
        <section class="card">
          <div class="card-head"><h3 class="card-title">할부 요약</h3><span class="card-more">${st.instActive.length}건 진행 중</span></div>
          <div style="display:flex;gap:20px;margin-bottom:8px">
            <div style="font-size:12px;color:var(--sub)">월 상환액<b style="display:block;color:var(--text);font-size:17px;font-weight:800" class="num">${won(st.instMonthly)}</b></div>
            <div style="font-size:12px;color:var(--sub)">남은 할부금<b style="display:block;color:var(--text);font-size:17px;font-weight:800" class="num">${won(st.instRemaining)}</b></div>
          </div>
          ${S.installments.length ? S.installments.map(instRowHTML).join('') : `<div class="empty" style="padding:18px">진행 중인 할부가 없어요</div>`}
        </section>
        <section class="card">
          <div class="card-head"><h3 class="card-title">최근 거래</h3><button class="card-more" data-act="tab" data-tab="tx">전체 보기 →</button></div>
          ${recent.length ? `<div class="tx-group" style="box-shadow:none;border:0;margin:0">${recent.map(txRowHTML).join('')}</div>` : emptyHTML('아직 기록된 거래가 없어요', '+ 거래 추가로 시작해 보세요.')}
        </section>
      </div>
    </div>`;
  }

  /* ═══════════════ transactions ═══════════════ */
  function applyFilters(list) {
    const f = S.filters, q = f.q.trim().toLowerCase(), cm = catMap();
    return list.filter(t => {
      if (f.type !== 'all' && t.type !== f.type) return false;
      if (f.account !== 'all' && t.account_id !== f.account && t.to_account_id !== f.account) return false;
      if (f.cat !== 'all') {
        if (f.cat === '_none') { if (t.category_id) return false; }
        else if (t.category_id !== f.cat) return false;
      }
      if (q) {
        const hay = ((t.merchant || '') + ' ' + (t.memo || '') + ' ' + ((cm[t.category_id] || {}).name || '')).toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function txResultsHTML() {
    const filtered = applyFilters(S.tx);
    if (!filtered.length) return `<div class="card">${emptyHTML('조건에 맞는 거래가 없어요', S.tx.length ? '필터를 바꿔 보세요.' : '거래를 추가하거나 명세서를 가져와 보세요.')}</div>`;
    const groups = {};
    for (const t of filtered) { const ds = dateKey(t.occurred_at); (groups[ds] = groups[ds] || []).push(t); }
    return Object.keys(groups).sort().reverse().map(ds => {
      const dayExp = sum(groups[ds].filter(t => !t.canceled && t.type === 'expense').map(t => t.amount));
      return `<div class="tx-date-head"><span>${niceDate(ds)}</span><span class="sum">${dayExp ? '지출 ' + won(dayExp) : ''}</span></div>
        <div class="tx-group">${groups[ds].map(txRowHTML).join('')}</div>`;
    }).join('');
  }

  function txHTML() {
    const activeAll = S.tx.filter(t => !t.canceled);
    const monthExpense = sum(activeAll.filter(t => t.type === 'expense').map(t => t.amount));
    const monthIncome = sum(activeAll.filter(t => t.type === 'income').map(t => t.amount));
    const live = S.accounts.filter(a => !a.archived);
    return `
    <div class="page-head">
      <div><div class="page-title">거래내역</div><div class="page-sub">지출 ${won(monthExpense)} · 수입 ${won(monthIncome)}</div></div>
      <div class="head-actions">${monthNav()}${S.month !== nowMonthKST() ? '<button class="btn btn-sm" data-act="month-now">이번 달</button>' : ''}<button class="btn btn-primary btn-sm" data-act="open-tx-add">+ 거래 추가</button></div>
    </div>
    <div class="filters">
      <div class="seg">
        ${['all', 'expense', 'income', 'transfer'].map(v => `<button class="${S.filters.type === v ? 'on' : ''}" data-act="set-filter" data-key="type" data-val="${v}">${v === 'all' ? '전체' : TYPE_LABEL[v]}</button>`).join('')}
      </div>
      <select class="select" data-change="f-account">
        <option value="all">전체 계좌·카드</option>
        ${live.map(a => `<option value="${a.id}" ${S.filters.account === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}
      </select>
      <select class="select" data-change="f-cat">
        <option value="all">전체 카테고리</option>
        <option value="_none" ${S.filters.cat === '_none' ? 'selected' : ''}>미분류</option>
        ${S.cats.map(c => `<option value="${c.id}" ${S.filters.cat === c.id ? 'selected' : ''}>${esc((c.icon ? c.icon + ' ' : '') + c.name)}</option>`).join('')}
      </select>
      <input class="input" id="tx-search" data-input="f-q" placeholder="가맹점·메모 검색" value="${esc(S.filters.q)}">
    </div>
    <div id="tx-results">${txResultsHTML()}</div>`;
  }

  /* ═══════════════ assets ═══════════════ */
  function accRowHTML(a) {
    const isCard = a.kind === 'card', isLoan = a.kind === 'loan';
    const limit = num(a.credit_limit);
    const usage = limit > 0 ? Math.min(100, Math.round(num(a.balance) / limit * 100)) : 0;
    const subParts = [];
    if (isCard) { if (limit > 0) subParts.push(`한도 ${won(limit)}`); if (a.payment_day) subParts.push(`결제일 ${a.payment_day}일`); }
    if (isLoan) {
      if (a.interest_rate != null && a.interest_rate !== '') subParts.push(`금리 ${a.interest_rate}%`);
      if (num(a.interest_payment) > 0) subParts.push(`월 이자 ${won(a.interest_payment)}`);
      if (a.payment_day) subParts.push(`${a.payment_day}일 상환`);
    }
    if (num(a.non_available) > 0) subParts.push(`비가용 ${won(a.non_available)}`);
    if (a.keywords) subParts.push(`키워드: ${a.keywords}`);
    const amtLabel = isLoan ? '남은 원금' : isCard ? '사용금액' : '잔액';
    return `<div class="acc-row ${a.archived ? 'archived' : ''}">
      <span class="acc-dot" style="background:${esc(a.color || '#3182f6')}"></span>
      <div class="acc-main">
        <div class="acc-name">${esc(a.name)} <span class="mini-badge">${KIND_LABEL[a.kind] || a.kind}</span>${a.is_date_shared ? '<span class="mini-badge date">💙 데이트</span>' : ''}${a.archived ? '<span class="mini-badge">보관됨</span>' : ''}</div>
        <div class="acc-sub">${esc(subParts.join(' · ')) || '&nbsp;'}</div>
        ${isCard && limit > 0 ? `<div class="limit-bar"><span style="width:${usage}%"></span></div>` : ''}
      </div>
      <div class="acc-amt num">${won(a.balance)}<small>${amtLabel}${isCard && limit > 0 ? ` · ${usage}%` : ''}</small></div>
      <div class="acc-actions">
        <button class="icon-btn" data-act="edit-acc" data-id="${a.id}" aria-label="수정">✏️</button>
        ${a.archived
        ? `<button class="icon-btn" data-act="unarchive-acc" data-id="${a.id}" aria-label="복원">♻️</button>`
        : `<button class="icon-btn" data-act="del-acc" data-id="${a.id}" aria-label="삭제">🗑️</button>`}
      </div>
    </div>`;
  }

  function assetsHTML() {
    const live = S.accounts.filter(a => !a.archived);
    const archived = S.accounts.filter(a => a.archived);
    const banks = live.filter(a => a.kind === 'bank' || a.kind === 'cash');
    const cards = live.filter(a => a.kind === 'card');
    const loans = live.filter(a => a.kind === 'loan');
    const st = computeStats();
    const group = (title, list, msg) => `<div class="asset-group">
      <div class="asset-group-title"><span>${title}</span><span>${list.length}개</span></div>
      ${list.length ? `<div class="acc-list">${list.map(accRowHTML).join('')}</div>` : `<div class="card" style="padding:0;margin:0"><div class="empty" style="padding:22px">${msg}</div></div>`}
    </div>`;
    return `
    <div class="page-head">
      <div><div class="page-title">자산·대출</div><div class="page-sub">은행·현금 잔액, 카드 사용액, 대출 원금·이자를 관리해요</div></div>
      <div class="head-actions"><button class="btn btn-primary btn-sm" data-act="add-acc">+ 계좌·카드·대출 추가</button></div>
    </div>
    <div class="metric-grid">
      <div class="metric"><div class="m-label">🏦 유동 잔액</div><div class="m-value num">${won(st.liquidBalance)}</div><div class="m-sub">은행·현금</div></div>
      <div class="metric warn"><div class="m-label">💳 카드 사용액</div><div class="m-value num">${won(st.instActive.length ? sum(S.accounts.filter(a => !a.archived && a.kind === 'card').map(a => a.balance)) : sum(S.accounts.filter(a => !a.archived && a.kind === 'card').map(a => a.balance)))}</div><div class="m-sub">결제 예정</div></div>
      <div class="metric warn"><div class="m-label">🏦 대출금 잔액</div><div class="m-value num">${won(st.loanBalance)}</div><div class="m-sub">월 이자 ${won(st.interestPayment)}</div></div>
      <div class="metric"><div class="m-label">🔒 비가용자금</div><div class="m-value num">${won(st.nonAvailable)}</div><div class="m-sub">묶인 돈</div></div>
    </div>
    ${group('은행 · 현금', banks, '등록된 은행·현금 계좌가 없어요')}
    ${group('카드', cards, '등록된 카드가 없어요')}
    ${group('대출', loans, '등록된 대출이 없어요')}
    ${archived.length ? group('보관함', archived, '') : ''}`;
  }

  /* ═══════════════ review inbox ═══════════════ */
  function reviewCardHTML(t) {
    const am = accMap();
    const catOpts = S.cats.map(c => `<option value="${c.id}" ${t.category_id === c.id ? 'selected' : ''}>${esc((c.icon ? c.icon + ' ' : '') + c.name)} (${c.kind === 'income' ? '수입' : '지출'})</option>`).join('');
    const live = S.accounts.filter(a => !a.archived);
    const accOpts = live.map(a => `<option value="${a.id}" ${t.account_id === a.id ? 'selected' : ''}>${esc(a.name)} (${KIND_LABEL[a.kind] || a.kind})</option>`).join('');
    const amount = num(t.amount);
    return `<div class="review-card" data-review-id="${t.id}">
      <div class="review-top">
        <div class="review-title">${esc(t.merchant || '(가맹점 미확인)')} <span class="mini-badge">${TYPE_LABEL[t.type] || t.type}</span>${t.is_date_shared ? '<span class="mini-badge date">💙 데이트</span>' : ''}${amount <= 0 ? '<span class="mini-badge review">금액 확인</span>' : ''}${!t.account_id ? '<span class="mini-badge review">계좌 확인</span>' : ''}</div>
        <div class="review-date">${niceDate(dateKey(t.occurred_at))} ${timeKST(t.occurred_at)}</div>
      </div>
      ${t.raw_text ? `<pre class="review-raw">${esc(t.raw_text)}</pre>` : ''}
      <div class="review-grid">
        <div><label>카테고리</label><select class="select" id="rev-cat-${t.id}"><option value="">선택 안 함</option>${catOpts}</select></div>
        <div><label>계좌·카드</label><select class="select" id="rev-acc-${t.id}"><option value="">계좌 선택</option>${accOpts}</select></div>
        <div><label>금액(원)</label><input class="input num" id="rev-amt-${t.id}" type="number" inputmode="numeric" min="0" value="${amount > 0 ? amount : ''}" placeholder="금액"></div>
        <div class="span2" style="grid-column:span 2"><label>가맹점</label><input class="input" id="rev-mer-${t.id}" value="${esc(t.merchant || '')}" placeholder="가맹점명"></div>
        <div style="display:flex;align-items:flex-end;padding-bottom:5px">
          <label class="check"><input type="checkbox" id="rev-rem-${t.id}" checked> 이 가맹점 기억하기</label>
        </div>
      </div>
      <div class="review-foot">
        <span style="font-size:12px;color:var(--muted)">${t.source === 'import' ? '명세서 가져오기' : '알림 자동입력'} · ${esc((am[t.account_id] && am[t.account_id].name) || '계좌 미지정')}</span>
        <div class="review-actions">
          <button class="btn btn-sm btn-danger" data-act="review-del" data-id="${t.id}">삭제</button>
          <button class="btn btn-sm btn-primary" data-act="review-save" data-id="${t.id}">확인 저장</button>
        </div>
      </div>
    </div>`;
  }

  function reviewHTML() {
    return `
    <div class="page-head">
      <div><div class="page-title">알림 확인함</div><div class="page-sub">자동으로 들어온 알림·명세서 중 확인이 필요한 내역 ${S.review.length}건</div></div>
      <div class="head-actions"><button class="btn btn-sm" data-act="open-tx-add">+ 직접 추가</button></div>
    </div>
    ${S.review.length ? S.review.map(reviewCardHTML).join('') : `<div class="card"><div class="empty"><span class="big">🎉</span>확인할 알림이 없어요<div style="margin-top:4px;font-size:12.5px">MacroDroid 알림이 들어오면 여기에서 카테고리를 지정할 수 있어요.</div></div></div>`}`;
  }

  /* ═══════════════ date tab (owner) ═══════════════ */
  function dateTabHTML() {
    const live = S.accounts.filter(a => !a.archived);
    const shared = live.filter(a => a.is_date_shared);
    const link = location.origin + location.pathname + '?view=date';
    return `
    <div class="page-head">
      <div><div class="page-title">데이트통장</div><div class="page-sub">지정한 계좌·카드의 잔액과 내역만 상대방과 공유돼요</div></div>
    </div>
    <div class="card">
      <div class="card-head"><h3 class="card-title">공유 링크</h3><span class="mini-badge date">PIN 보호</span></div>
      <div class="link-box">
        <code id="share-link">${esc(link)}</code>
        <button class="btn btn-sm btn-primary" data-act="copy" data-val="${esc(link)}">복사</button>
        <a class="btn btn-sm" href="${esc(link)}" target="_blank" rel="noopener">미리보기</a>
      </div>
      <p style="font-size:12.5px;color:var(--muted);margin-top:10px;line-height:1.6">상대방은 링크를 열고 <b>데이트통장 PIN</b>을 입력하면 공유된 계좌·카드만 볼 수 있어요. 개인 지출·수입·자산·대출은 전혀 조회되지 않아요.</p>
      <div class="kv" style="margin-top:8px;border-top:1px solid var(--line);padding-top:12px"><span>공유 중인 계좌·카드</span><b>${shared.length}개</b></div>
    </div>
    <div class="card">
      <div class="card-head"><h3 class="card-title">데이트통장 PIN</h3>${S.me && S.me.date_pin_set ? '<span class="mini-badge date">설정됨</span>' : '<span class="mini-badge review">미설정</span>'}</div>
      <p style="font-size:13px;color:var(--sub);margin-bottom:12px">${S.me && S.me.date_pin_set ? '상대방이 공유 링크를 열 때 이 PIN을 입력해요. 개인 PIN과 다른 번호로 정하세요.' : '공유 링크를 쓰려면 데이트통장 전용 PIN을 설정해 주세요.'}</p>
      <button class="btn btn-sm" data-act="set-date-pin">${S.me && S.me.date_pin_set ? '데이트통장 PIN 변경' : '데이트통장 PIN 설정'}</button>
    </div>
    <div class="asset-group">
      <div class="asset-group-title"><span>공유할 계좌·카드 지정</span><span>${shared.length}개 공유 중</span></div>
      <div class="acc-list">
        ${live.length ? live.map(a => `<div class="acc-row">
          <span class="acc-dot" style="background:${esc(a.color || '#3182f6')}"></span>
          <div class="acc-main">
            <div class="acc-name">${esc(a.name)} <span class="mini-badge">${KIND_LABEL[a.kind] || a.kind}</span></div>
            <div class="acc-sub">${a.kind === 'card' ? '사용금액' : '잔액'} ${won(a.balance)}${a.keywords ? ' · 키워드: ' + esc(a.keywords) : ''}</div>
          </div>
          <button class="switch ${a.is_date_shared ? 'on' : ''}" data-act="toggle-date" data-id="${a.id}" role="switch" aria-checked="${a.is_date_shared}" aria-label="${esc(a.name)} 데이트통장 공유"></button>
        </div>`).join('') : `<div class="empty">먼저 자산·대출 탭에서 계좌나 카드를 추가해 주세요.</div>`}
      </div>
      <p style="font-size:12px;color:var(--muted);margin-top:8px;padding:0 4px">이 계좌·카드로 들어오는 결제 알림은 자동으로 데이트통장에 공유돼요.</p>
    </div>`;
  }

  /* ═══════════════ settings ═══════════════ */
  function settingsHTML() {
    const webhookUrl = CFG.url + CFG.functionsPath + 'ingest_notification';
    const secret = (S.me && S.me.webhook_secret) || '';
    const headersText = `apikey: ${CFG.key}\nContent-Type: application/json`;
    const bodyTemplate = JSON.stringify({
      p_secret: secret, p_title: '{not_title}', p_body: '{notification}',
      p_app: '{not_app_name}', p_package: '{not_app_package}',
    }, null, 2);
    const curlCmd = `curl -X POST '${webhookUrl}' \\\n  -H 'apikey: ${CFG.key}' \\\n  -H 'Content-Type: application/json' \\\n  -d '{"p_secret":"${secret}","p_title":"신한카드","p_body":"홍길동님 12,000원 일시불 승인 스타벅스 12/21 14:30","p_app":"신한카드"}'`;
    const cm = catMap();
    return `
    <div class="page-head"><div><div class="page-title">설정</div><div class="page-sub">MacroDroid 웹훅, PIN, 카테고리, 자동 분류 규칙</div></div></div>
    <div class="settings-grid">
      <section class="card">
        <div class="card-head"><h3 class="card-title">📲 MacroDroid 결제 알림 자동입력</h3><span class="mini-badge date">웹훅</span></div>
        <div class="field"><label>웹훅 URL (POST)</label>
          <div class="link-box"><code id="wh-url">${esc(webhookUrl)}</code><button class="btn btn-sm" data-act="copy" data-val="${esc(webhookUrl)}">복사</button></div>
        </div>
        <div class="field"><label>HTTP 헤더</label>
          <div class="code-row"><pre class="code-block" style="max-height:none">${esc(headersText)}</pre><button class="btn btn-sm" data-act="copy" data-val="${esc(headersText)}">복사</button></div>
        </div>
        <div class="field"><label>본문 (Content-Type: application/json)</label>
          <div class="code-row"><pre class="code-block" id="wh-body">${esc(bodyTemplate)}</pre><button class="btn btn-sm" data-act="copy" data-val="${esc(bodyTemplate)}">복사</button></div>
        </div>
        <div class="field"><label>MacroDroid 설정 3단계</label>
          <ol class="steps">
            <li><b>트리거 추가</b> — 새 매크로에서 트리거 <b>알림 수신(Notification Received)</b>을 추가하고, 카드사 앱(신한·국민·현대·삼성·하나·롯데·우리 등)·간편결제 앱(토스·카카오페이·네이버페이)·은행 앱(국민·신한·토스뱅크·카카오뱅크 등)을 선택하세요. 앱마다 트리거를 여러 개 추가해도 돼요.</li>
            <li><b>동작 추가 → 웹훅(HTTP 요청)</b> — 방식 <b>POST</b>, URL은 위 주소, 헤더에 <code>apikey</code>·<code>Content-Type</code>를 넣고, 본문(JSON)에 위 내용을 붙여넣으세요. <code>{not_title}</code>·<code>{notification}</code>·<code>{not_app_name}</code>·<code>{not_app_package}</code>는 MacroDroid 매직텍스트라 실행할 때 실제 알림 내용으로 바뀝니다.</li>
            <li><b>저장 후 실제 결제·입금 알림으로 확인</b> — 이 앱의 <b>알림 확인함</b>에 자동으로 들어와요. 카테고리를 고르고 <b>이 가맹점 기억하기</b>를 체크하면 같은 가맹점은 다음부터 자동 분류돼요. 계좌·카드의 <b>키워드</b>(예: 신한카드, 1234)를 넣어야 해당 계좌로 자동 매칭돼요.</li>
          </ol>
        </div>
        <details style="margin-bottom:12px">
          <summary style="cursor:pointer;font-size:13px;color:var(--sub);font-weight:700">curl로 테스트하기</summary>
          <div class="code-row" style="margin-top:8px"><pre class="code-block">${esc(curlCmd)}</pre><button class="btn btn-sm" data-act="copy" data-val="${esc(curlCmd)}">복사</button></div>
        </details>
        <div class="field"><label>webhook_secret 변경 (8자 이상)</label>
          <div class="link-box"><input class="input" id="new-secret" style="flex:1;min-width:200px;height:42px;border-radius:12px" value="${esc(secret)}"><button class="btn btn-sm btn-primary" data-act="save-secret">저장</button></div>
        </div>
      </section>

      <section class="card">
        <div class="card-head"><h3 class="card-title">🔒 개인 PIN 변경</h3></div>
        <div class="field-row">
          <div class="field"><label>현재 PIN</label><input class="input" id="pin-cur" type="password" inputmode="numeric" autocomplete="current-password"></div>
          <div class="field"><label>새 PIN (4자 이상)</label><input class="input" id="pin-new" type="password" inputmode="numeric" autocomplete="new-password"></div>
        </div>
        <div class="field"><label>새 PIN 확인</label><input class="input" id="pin-new2" type="password" inputmode="numeric" autocomplete="new-password"></div>
        <button class="btn btn-primary btn-sm" data-act="save-owner-pin">PIN 변경</button>
      </section>

      <section class="card">
        <div class="card-head"><h3 class="card-title">🏷 카테고리 관리</h3></div>
        <div class="tag-list" style="margin-bottom:14px">
          ${S.cats.map(c => `<span class="tag" style="background:${hexToSoft(c.color)}"><span>${c.icon || ''} ${esc(c.name)}</span><button data-act="del-cat" data-id="${c.id}" aria-label="${esc(c.name)} 삭제">✕</button></span>`).join('')}
        </div>
        <div class="field-row">
          <div class="field"><label>새 카테고리 이름</label><input class="input" id="cat-name" placeholder="예: 구독"></div>
          <div class="field"><label>구분</label><select class="select" id="cat-kind"><option value="expense">지출</option><option value="income">수입</option></select></div>
        </div>
        <div class="field-row">
          <div class="field"><label>아이콘(이모지)</label><input class="input" id="cat-icon" placeholder="예: 📺" maxlength="4"></div>
          <div class="field"><label>색상</label><input class="input" id="cat-color" type="color" value="#3182f6" style="padding:4px 8px"></div>
        </div>
        <button class="btn btn-sm" data-act="add-cat">+ 카테고리 추가</button>
      </section>

      <section class="card">
        <div class="card-head"><h3 class="card-title">🤖 가맹점 자동 분류 규칙</h3><span class="card-more">${S.rules.length}개</span></div>
        ${S.rules.length ? S.rules.map(r => `<div class="rule-row"><span><b>${esc(r.merchant_label)}</b> → ${esc((cm[r.category_id] || {}).name || '삭제된 카테고리')}</span><button class="btn btn-sm btn-ghost" data-act="del-rule" data-key="${esc(r.merchant_key)}">삭제</button></div>`).join('') : `<p style="font-size:13px;color:var(--muted)">알림 확인함에서 카테고리를 지정하면 여기에 규칙이 쌓여요.</p>`}
      </section>

      <section class="card">
        <div class="card-head"><h3 class="card-title">🚪 세션</h3></div>
        <p style="font-size:13px;color:var(--sub);margin-bottom:12px">이 브라우저에서 로그아웃합니다. 다시 들어올 때 개인 PIN을 물어요.</p>
        <button class="btn btn-danger btn-sm" data-act="logout">로그아웃</button>
      </section>
    </div>`;
  }

  /* ═══════════════ modals ═══════════════ */
  function openModal(m) { S.modal = m; renderModal(); }
  function closeModal() { S.modal = null; S.importState = null; document.body.style.overflow = ''; renderModal(); }

  function renderModal() {
    const root = $('#modal-root'); if (!root) return;
    if (IS_DATE || !S.modal) { root.innerHTML = ''; document.body.style.overflow = ''; return; }
    const m = S.modal;
    let html = '';
    if (m.type === 'tx') html = txModalHTML(m);
    else if (m.type === 'acc') html = accModalHTML(m);
    else if (m.type === 'import') html = importModalHTML();
    else if (m.type === 'date-pin') html = datePinModalHTML();
    root.innerHTML = html;
    document.body.style.overflow = 'hidden';
    if (m.type === 'tx') syncTxFields();
    if (m.type === 'acc') syncAccFields();
  }

  function txModalHTML(m) {
    const t = m.tx || {};
    const isEdit = !!t.id;
    const type = t.type || m.type0 || 'expense';
    const occurredLocal = t.occurred_at ? toLocalInput(t.occurred_at) : nowLocalInputKST();
    const live = S.accounts.filter(a => !a.archived);
    const defaultAcc = t.account_id || (live[0] || {}).id || '';
    const allCatOpts = `<option value="">미분류</option>` + ['expense', 'income'].map(k => `<optgroup label="${k === 'expense' ? '지출 카테고리' : '수입 카테고리'}">${S.cats.filter(c => c.kind === k).map(c => `<option value="${c.id}" ${t.category_id === c.id ? 'selected' : ''}>${esc((c.icon ? c.icon + ' ' : '') + c.name)}</option>`).join('')}</optgroup>`).join('');
    const accOpts = sel => `<option value="">선택</option>` + live.map(a => `<option value="${a.id}" ${sel === a.id ? 'selected' : ''}>${esc(a.name)} (${KIND_LABEL[a.kind] || a.kind})</option>`).join('');
    const monthsList = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 18, 24, 36];
    return `<div class="modal-backdrop" data-act="modal-backdrop">
      <div class="modal" role="dialog" aria-modal="true" aria-label="${isEdit ? '거래 수정' : '거래 추가'}">
        <div class="modal-head"><h3 class="modal-title">${isEdit ? '거래 수정' : '거래 추가'}</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button></div>
        <div class="modal-body">
          ${!live.length ? `<p style="color:var(--red);font-size:13px;margin-bottom:12px">먼저 <b>자산·대출</b> 탭에서 계좌·카드를 추가해 주세요.</p>` : ''}
          <div class="field-row">
            <div class="field"><label>유형</label><select class="select" id="tx-type" data-change="tx-type">
              <option value="expense" ${type === 'expense' ? 'selected' : ''}>지출</option>
              <option value="income" ${type === 'income' ? 'selected' : ''}>수입</option>
              <option value="transfer" ${type === 'transfer' ? 'selected' : ''}>이체</option>
            </select></div>
            <div class="field"><label>금액(원)</label><input class="input num" id="tx-amount" type="number" inputmode="numeric" min="0" placeholder="0" value="${t.amount != null ? Math.round(num(t.amount)) : ''}"></div>
          </div>
          <div class="field"><label>가맹점·내용</label><input class="input" id="tx-merchant" placeholder="예: 스타벅스" value="${esc(t.merchant || '')}"></div>
          <div class="field" id="tx-cat-row"><label>카테고리</label><select class="select" id="tx-cat">${allCatOpts}</select></div>
          <div class="field-row">
            <div class="field"><label id="tx-acc-label">계좌·카드</label><select class="select" id="tx-acc">${accOpts(defaultAcc)}</select></div>
            <div class="field" id="tx-to-row"><label>받는 계좌</label><select class="select" id="tx-to">${accOpts(t.to_account_id || '')}</select></div>
          </div>
          <div class="field-row">
            <div class="field"><label>일시</label><input class="input" id="tx-date" type="datetime-local" value="${occurredLocal}"></div>
            <div class="field" id="tx-months-row"><label>할부 개월</label><select class="select" id="tx-months">${monthsList.map(n => `<option value="${n}" ${Number(t.installment_months || 1) === n ? 'selected' : ''}>${n === 1 ? '일시불' : n + '개월'}</option>`).join('')}</select></div>
          </div>
          <div class="field"><label>메모</label><input class="input" id="tx-memo" placeholder="메모 (선택)" value="${esc(t.memo || '')}"></div>
          ${isEdit ? `<label class="check" style="margin-top:2px"><input type="checkbox" id="tx-canceled" ${t.canceled ? 'checked' : ''}> 취소된 거래로 표시</label>` : ''}
          <div class="modal-foot">
            ${isEdit ? `<button class="btn btn-danger" data-act="tx-delete" data-id="${t.id}">삭제</button>` : ''}
            <span class="spacer"></span>
            <button class="btn" data-act="modal-close">취소</button>
            <button class="btn btn-primary" data-act="tx-save" data-id="${t.id || ''}">${isEdit ? '저장' : '추가'}</button>
          </div>
        </div>
      </div>
    </div>`;
  }

  function syncTxFields() {
    const type = $('#tx-type') ? $('#tx-type').value : ''; if (!type) return;
    const show = (id, on) => { const el = $('#' + id); if (el) el.style.display = on ? '' : 'none'; };
    show('tx-to-row', type === 'transfer');
    show('tx-months-row', type === 'expense');
    show('tx-cat-row', type !== 'transfer');
    const lbl = $('#tx-acc-label'); if (lbl) lbl.textContent = type === 'transfer' ? '보내는 계좌' : '계좌·카드';
    if (type === 'transfer') { const m = $('#tx-months'); if (m) m.value = '1'; }
  }

  function accModalHTML(m) {
    const a = m.acc || {};
    const isEdit = !!a.id;
    const kind = a.kind || 'bank';
    const color = a.color || '#3182f6';
    const opts = sel => `<option value="${sel}" ${sel === a.kind ? 'selected' : ''}>${KIND_LABEL[sel]}</option>`;
    return `<div class="modal-backdrop" data-act="modal-backdrop">
      <div class="modal" role="dialog" aria-modal="true" aria-label="${isEdit ? '계좌 수정' : '계좌 추가'}">
        <div class="modal-head"><h3 class="modal-title">${isEdit ? '계좌·카드·대출 수정' : '계좌·카드·대출 추가'}</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button></div>
        <div class="modal-body">
          <div class="field-row">
            <div class="field"><label>이름</label><input class="input" id="acc-name" placeholder="예: 국민은행 주거래" value="${esc(a.name || '')}"></div>
            <div class="field"><label>종류</label><select class="select" id="acc-kind" data-change="acc-kind">${opts('bank')}${opts('card')}${opts('cash')}${opts('loan')}</select></div>
          </div>
          <div class="field-row">
            <div class="field"><label id="acc-bal-label">현재 잔액</label><input class="input num" id="acc-balance" type="number" inputmode="numeric" placeholder="0" value="${a.balance != null ? Math.round(num(a.balance)) : ''}"></div>
            <div class="field"><label>색상</label><input class="input" id="acc-color" type="color" value="${esc(color)}" style="padding:4px 8px"></div>
          </div>
          <div class="field-row">
            <div class="field" id="acc-limit-row"><label>카드 한도(원)</label><input class="input num" id="acc-limit" type="number" inputmode="numeric" placeholder="선택" value="${a.credit_limit != null ? Math.round(num(a.credit_limit)) : ''}"></div>
            <div class="field" id="acc-nonavail-row"><label>비가용자금(원)</label><input class="input num" id="acc-nonavail" type="number" inputmode="numeric" placeholder="0" value="${a.non_available != null ? Math.round(num(a.non_available)) : ''}"></div>
            <div class="field" id="acc-payday-row"><label>결제·상환일</label><input class="input num" id="acc-payday" type="number" inputmode="numeric" min="1" max="31" placeholder="예: 25" value="${a.payment_day || ''}"></div>
          </div>
          <div class="field-row" id="acc-loan-row">
            <div class="field"><label>금리(%)</label><input class="input num" id="acc-rate" type="number" step="0.01" inputmode="decimal" placeholder="예: 4.5" value="${a.interest_rate != null ? a.interest_rate : ''}"></div>
            <div class="field"><label>월 이자 상환액(원)</label><input class="input num" id="acc-interest" type="number" inputmode="numeric" placeholder="0" value="${a.interest_payment != null ? Math.round(num(a.interest_payment)) : ''}"></div>
          </div>
          <div class="field"><label>알림 자동매칭 키워드 (쉼표로 구분)</label><input class="input" id="acc-keywords" placeholder="예: 신한카드, 신한, 1234" value="${esc(a.keywords || '')}"></div>
          <div class="field"><label>메모</label><input class="input" id="acc-memo" placeholder="메모 (선택)" value="${esc(a.memo || '')}"></div>
          <label class="check" style="margin:2px 0 6px"><input type="checkbox" id="acc-shared" ${a.is_date_shared ? 'checked' : ''}> 💙 데이트통장에 공유</label>
          <div class="modal-foot">
            ${isEdit ? `<button class="btn btn-danger" data-act="del-acc" data-id="${a.id}">삭제</button>` : ''}
            <span class="spacer"></span>
            <button class="btn" data-act="modal-close">취소</button>
            <button class="btn btn-primary" data-act="acc-save" data-id="${a.id || ''}">${isEdit ? '저장' : '추가'}</button>
          </div>
        </div>
      </div>
    </div>`;
  }

  function syncAccFields() {
    const kind = $('#acc-kind') ? $('#acc-kind').value : ''; if (!kind) return;
    const show = (id, on) => { const el = $('#' + id); if (el) el.style.display = on ? '' : 'none'; };
    show('acc-limit-row', kind === 'card');
    show('acc-nonavail-row', kind === 'bank' || kind === 'cash');
    show('acc-loan-row', kind === 'loan');
    show('acc-payday-row', kind === 'card' || kind === 'loan');
    const lbl = $('#acc-bal-label'); if (lbl) lbl.textContent = kind === 'card' ? '현재 사용금액' : kind === 'loan' ? '남은 원금' : '현재 잔액';
  }

  function datePinModalHTML() {
    return `<div class="modal-backdrop" data-act="modal-backdrop">
      <div class="modal" style="max-width:420px">
        <div class="modal-head"><h3 class="modal-title">데이트통장 PIN ${S.me && S.me.date_pin_set ? '변경' : '설정'}</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button></div>
        <div class="modal-body">
          <div class="field"><label>새 데이트통장 PIN (4자 이상)</label><input class="input" id="d-pin" type="password" inputmode="numeric" maxlength="64" autocomplete="new-password"></div>
          <div class="field"><label>새 PIN 확인</label><input class="input" id="d-pin2" type="password" inputmode="numeric" maxlength="64" autocomplete="new-password"></div>
          <div class="modal-foot"><button class="btn" data-act="modal-close">취소</button><button class="btn btn-primary" data-act="save-date-pin">저장</button></div>
        </div>
      </div>
    </div>`;
  }

  /* ═══════════════ actions ═══════════════ */
  async function reloadMonth() {
    try { await loadMonth(); } catch (e) { handleErr(e); }
  }

  async function saveTx(id) {
    const type = $('#tx-type').value;
    const amount = Number($('#tx-amount').value);
    if (!amount || amount <= 0) { toast('금액을 입력해 주세요', true); return; }
    const accId = $('#tx-acc').value;
    if (!accId) { toast('계좌·카드를 선택해 주세요', true); return; }
    const dateVal = $('#tx-date').value;
    const occurred = dateVal ? new Date(dateVal + ':00+09:00').toISOString() : new Date().toISOString();
    const payload = {
      occurred_at: occurred, type, amount,
      merchant: $('#tx-merchant').value.trim() || null,
      category_id: type === 'transfer' ? null : ($('#tx-cat').value || null),
      account_id: accId,
      to_account_id: type === 'transfer' ? ($('#tx-to').value || null) : null,
      memo: $('#tx-memo').value.trim() || null,
      installment_months: type === 'expense' ? Number($('#tx-months').value || 1) : 1,
      needs_review: false,
    };
    if (id) { const c = $('#tx-canceled'); if (c) payload.canceled = c.checked; }
    const r = id ? await rpc('ledger_tx_update', { p_token: S.token, p_id: id, p_tx: payload })
      : await rpc('ledger_tx_add', { p_token: S.token, p_tx: payload });
    if (!r.ok) throw new Error(r.error || '저장에 실패했어요');
    closeModal(); toast(id ? '거래를 수정했어요' : '거래를 추가했어요');
    await loadAll(); render();
  }

  async function saveAcc(id) {
    const name = $('#acc-name').value.trim();
    if (!name) { toast('이름을 입력해 주세요', true); return; }
    const valOrNull = (id, def) => { const v = $('#' + id).value.trim(); return v === '' ? (def !== undefined ? def : null) : Number(v); };
    const kind = $('#acc-kind').value;
    const payload = {
      name, kind,
      balance: valOrNull('acc-balance', 0),
      color: $('#acc-color').value || '#3182f6',
      credit_limit: kind === 'card' ? valOrNull('acc-limit') : null,
      non_available: (kind === 'bank' || kind === 'cash') ? valOrNull('acc-nonavail', 0) : 0,
      interest_rate: kind === 'loan' ? valOrNull('acc-rate') : null,
      interest_payment: kind === 'loan' ? valOrNull('acc-interest', 0) : 0,
      payment_day: (kind === 'card' || kind === 'loan') ? valOrNull('acc-payday') : null,
      keywords: $('#acc-keywords').value.trim(),
      memo: $('#acc-memo').value.trim() || null,
      is_date_shared: $('#acc-shared').checked,
    };
    if (id) payload.id = id;
    const r = await rpc('ledger_account_save', { p_token: S.token, p_account: payload });
    if (!r.ok) throw new Error(r.error || '저장에 실패했어요');
    closeModal(); toast(id ? '수정했어요' : '추가했어요');
    await loadAll(); render();
  }

  async function saveReview(id) {
    const catId = $('#rev-cat-' + id).value || null;
    const accId = $('#rev-acc-' + id).value;
    const amt = Number($('#rev-amt-' + id).value);
    const mer = $('#rev-mer-' + id).value.trim();
    const remember = $('#rev-rem-' + id).checked;
    if (!accId) { toast('계좌·카드를 선택해 주세요', true); return; }
    if (!amt || amt <= 0) { toast('금액을 확인해 주세요', true); return; }
    const t = S.review.find(x => x.id === id) || {};
    const patch = { category_id: catId, account_id: accId, amount: amt, merchant: mer || null, needs_review: false };
    if (t.type === 'transfer') patch.category_id = t.category_id || null;
    const r = await rpc('ledger_tx_update', { p_token: S.token, p_id: id, p_tx: patch });
    if (!r.ok) throw new Error(r.error || '저장에 실패했어요');
    if (remember && catId && mer && t.type !== 'transfer') {
      await rpc('ledger_rule_save', { p_token: S.token, p_merchant: mer, p_category_id: catId });
    }
    toast('확인 저장했어요');
    await loadAll(); render();
  }

  let acting = false;
  const GUARDED_ACTS = new Set(['tx-save', 'acc-save', 'review-save', 'tx-delete', 'del-acc', 'review-del', 'inst-pay', 'save-date-pin', 'import-run', 'toggle-date', 'del-cat', 'unarchive-acc']);
  async function handleAct(act, el) {
    if (acting && GUARDED_ACTS.has(act)) return;
    switch (act) {
      case 'tab': {
        S.tab = el.dataset.tab; closeModal(); render(); window.scrollTo(0, 0); break;
      }
      case 'month-prev': S.month = addMonth(S.month, -1); await reloadMonth(); render(); break;
      case 'month-next': S.month = addMonth(S.month, 1); await reloadMonth(); render(); break;
      case 'month-now': S.month = nowMonthKST(); await reloadMonth(); render(); break;
      case 'set-filter': S.filters[el.dataset.key] = el.dataset.val; render(); break;
      case 'open-tx-add': openModal({ type: 'tx', tx: null }); break;
      case 'edit-tx': {
        const t = S.tx.find(x => x.id === el.dataset.id) || S.review.find(x => x.id === el.dataset.id);
        if (t) openModal({ type: 'tx', tx: t });
        break;
      }
      case 'modal-close': closeModal(); break;
      case 'tx-save': acting = true; try { await saveTx(el.dataset.id || null); } finally { acting = false; } break;
      case 'tx-delete': {
        if (!confirm('이 거래를 삭제할까요?')) break;
        acting = true;
        try {
          const r = await rpc('ledger_tx_delete', { p_token: S.token, p_id: el.dataset.id });
          if (!r.ok) throw new Error(r.error || '삭제 실패');
          closeModal(); toast('삭제했어요'); await loadAll(); render();
        } finally { acting = false; }
        break;
      }
      case 'add-acc': openModal({ type: 'acc', acc: null }); break;
      case 'edit-acc': {
        const a = S.accounts.find(x => x.id === el.dataset.id);
        if (a) openModal({ type: 'acc', acc: a });
        break;
      }
      case 'acc-save': acting = true; try { await saveAcc(el.dataset.id || null); } finally { acting = false; } break;
      case 'del-acc': {
        const a = S.accounts.find(x => x.id === el.dataset.id);
        if (!a) break;
        if (!confirm(`'${a.name}'을(를) 삭제할까요?\n연결된 거래가 있으면 보관 처리돼요.`)) break;
        acting = true;
        try {
          const r = await rpc('ledger_account_delete', { p_token: S.token, p_id: a.id });
          if (!r.ok) throw new Error(r.error || '삭제 실패');
          if (S.modal) closeModal();
          toast(r.archived ? '거래가 있어 보관 처리했어요' : '삭제했어요');
          await loadAll(); render();
        } finally { acting = false; }
        break;
      }
      case 'unarchive-acc': {
        const a = S.accounts.find(x => x.id === el.dataset.id); if (!a) break;
        acting = true;
        try {
          const r = await rpc('ledger_account_save', { p_token: S.token, p_account: Object.assign({}, a, { archived: false }) });
          if (!r.ok) throw new Error(r.error || '복원 실패');
          toast('복원했어요'); await loadAll(); render();
        } finally { acting = false; }
        break;
      }
      case 'inst-pay': {
        acting = true;
        try {
          const r = await rpc('ledger_installment_pay', { p_token: S.token, p_id: el.dataset.id });
          if (!r.ok) throw new Error(r.error || '실패');
          toast('회차를 반영했어요'); await loadAll(); render();
        } finally { acting = false; }
        break;
      }
      case 'review-save': acting = true; try { await saveReview(el.dataset.id); } finally { acting = false; } break;
      case 'review-del': {
        if (!confirm('이 알림 내역을 삭제할까요?')) break;
        acting = true;
        try {
          const r = await rpc('ledger_tx_delete', { p_token: S.token, p_id: el.dataset.id });
          if (!r.ok) throw new Error(r.error || '삭제 실패');
          toast('삭제했어요'); await loadAll(); render();
        } finally { acting = false; }
        break;
      }
      case 'open-import':
        S.importState = { step: 'pick', fileName: '', parsed: [], error: '' };
        openModal({ type: 'import' });
        break;
      case 'import-reset':
        S.importState = { step: 'pick', fileName: '', parsed: [], error: '' };
        renderModal();
        break;
      case 'import-run': acting = true; try { await runImport(); } finally { acting = false; } break;
      case 'import-done': S.modal = null; S.importState = null; S.tab = 'tx'; render(); break;
      case 'copy': await copyText(el.dataset.val || ''); break;
      case 'toggle-date': {
        const a = S.accounts.find(x => x.id === el.dataset.id); if (!a) break;
        acting = true;
        try {
          const payload = Object.assign({}, a, { is_date_shared: !a.is_date_shared });
          const r = await rpc('ledger_account_save', { p_token: S.token, p_account: payload });
          if (!r.ok) throw new Error(r.error || '저장 실패');
          toast(!a.is_date_shared ? '데이트통장에 공유했어요' : '공유를 해제했어요');
          await loadAll(); render();
        } finally { acting = false; }
        break;
      }
      case 'set-date-pin': openModal({ type: 'date-pin' }); break;
      case 'save-date-pin': {
        const p1 = $('#d-pin').value.trim(), p2 = $('#d-pin2').value.trim();
        if (p1.length < 4) { toast('PIN은 4자 이상이어야 해요', true); break; }
        if (p1 !== p2) { toast('PIN이 서로 달라요', true); break; }
        acting = true;
        try {
          const r = await rpc('ledger_set_date_pin', { p_token: S.token, p_new: p1 });
          if (!r.ok) throw new Error(r.error || '저장 실패');
          closeModal(); toast('데이트통장 PIN을 저장했어요'); await loadAll(); render();
        } finally { acting = false; }
        break;
      }
      case 'save-owner-pin': {
        const cur = $('#pin-cur').value, np = $('#pin-new').value.trim(), np2 = $('#pin-new2').value.trim();
        if (np.length < 4) { toast('새 PIN은 4자 이상이어야 해요', true); break; }
        if (np !== np2) { toast('새 PIN이 서로 달라요', true); break; }
        const r = await rpc('ledger_change_owner_pin', { p_token: S.token, p_current: cur, p_new: np });
        if (!r.ok) { toast(r.error === 'wrong_pin' ? '현재 PIN이 맞지 않아요' : '변경에 실패했어요', true); break; }
        toast('개인 PIN을 변경했어요'); render();
        break;
      }
      case 'save-secret': {
        const val = $('#new-secret').value.trim();
        if (val.length < 8) { toast('8자 이상으로 정해 주세요', true); break; }
        const r = await rpc('ledger_set_webhook_secret', { p_token: S.token, p_secret: val });
        if (!r.ok) throw new Error(r.error || '저장 실패');
        S.me.webhook_secret = r.webhook_secret;
        toast('webhook_secret을 변경했어요'); render();
        break;
      }
      case 'add-cat': {
        const name = $('#cat-name').value.trim();
        if (!name) { toast('카테고리 이름을 입력해 주세요', true); break; }
        const r = await rpc('ledger_category_add', {
          p_token: S.token, p_name: name, p_color: $('#cat-color').value || '#8b95a1',
          p_kind: $('#cat-kind').value, p_icon: $('#cat-icon').value.trim(),
        });
        if (!r.ok) throw new Error(r.error || '추가 실패');
        toast('카테고리를 추가했어요'); await loadAll(); render();
        break;
      }
      case 'del-cat': {
        const c = S.cats.find(x => x.id === el.dataset.id); if (!c) break;
        if (!confirm(`'${c.name}' 카테고리를 삭제할까요?\n이 카테고리의 거래는 미분류로 바뀌고 자동분류 규칙도 지워져요.`)) break;
        acting = true;
        try {
          const r = await rpc('ledger_category_delete', { p_token: S.token, p_id: c.id });
          if (!r.ok) throw new Error(r.error || '삭제 실패');
          toast('삭제했어요'); await loadAll(); render();
        } finally { acting = false; }
        break;
      }
      case 'del-rule': {
        const r = await rpc('ledger_rule_delete', { p_token: S.token, p_merchant: el.dataset.key });
        if (!r.ok) throw new Error(r.error || '삭제 실패');
        toast('규칙을 삭제했어요'); await loadAll(); render();
        break;
      }
      case 'logout': {
        try { await rpc('ledger_logout', { p_token: S.token }); } catch (e) { }
        localStorage.removeItem('ledger.token.v1');
        S.token = null; S.tab = 'dashboard'; S.modal = null; render();
        break;
      }
      case 'date-logout': {
        try { await rpc('ledger_logout', { p_token: S.dateToken }); } catch (e) { }
        localStorage.removeItem('ledger.date_token.v1');
        S.dateToken = null; S.dateData = null; S.dateErr = ''; render();
        break;
      }
      default: break;
    }
  }

  document.addEventListener('click', async ev => {
    const el = ev.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act;
    if (act === 'modal-backdrop') { if (ev.target === el) closeModal(); return; }
    try { await handleAct(act, el); }
    catch (e) { handleErr(e); }
  });

  document.addEventListener('change', async ev => {
    const el = ev.target.closest('[data-change]');
    if (!el) return;
    const k = el.dataset.change;
    try {
      if (k === 'f-account') { S.filters.account = el.value; render(); }
      else if (k === 'f-cat') { S.filters.cat = el.value; render(); }
      else if (k === 'tx-type') { syncTxFields(); }
      else if (k === 'acc-kind') { syncAccFields(); }
      else if (k === 'date-month') { S.dateMonth = el.value; render(); }
      else if (k === 'import-file') { const f = el.files && el.files[0]; if (f) await handleImportFile(f); }
      else if (k === 'import-sheet') { S.importState.sheetName = el.value; loadImportSheet(); renderModal(); }
      else if (k === 'import-header') {
        const st = S.importState; const rows = st.rows || [];
        let idx = Math.max(0, Math.min(rows.length - 1, Number(el.value) - 1 || 0));
        st.headerIdx = idx;
        st.mapping = autoMap((rows[idx] || []).map(x => String(x ?? '')));
        st.parsed = computeImportParsed();
        renderModal();
      }
      else if (k === 'import-map') {
        const st = S.importState; st.mapping[el.dataset.field] = Number(el.value);
        st.parsed = computeImportParsed(); renderModal();
      }
      else if (k === 'import-account') { S.importState.accountId = el.value; renderModal(); }
    } catch (e) { handleErr(e); }
  });

  document.addEventListener('input', ev => {
    const el = ev.target.closest('[data-input]');
    if (!el) return;
    if (el.dataset.input === 'f-q') {
      S.filters.q = el.value;
      const box = $('#tx-results'); if (box) box.innerHTML = txResultsHTML();
    }
  });

  document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' && S.modal) closeModal();
  });

  /* ═══════════════ import (명세서) ═══════════════ */
  const IMPORT_FIELDS = [
    { key: 'date', label: '거래일', req: true, syn: ['거래일시', '거래일자', '거래일', '이용일시', '이용일자', '이용일', '승인일시', '승인일자', '승인일', '결제일자', '결제일', '매출일자', '매출일', '사용일자', '사용일', '일시', '날짜', '일자'] },
    { key: 'merchant', label: '가맹점·내용', req: true, syn: ['가맹점명', '가맹점', '이용가맹점', '사용처', '상호명', '상호', '내용', '적요', '거래내용', '거래처', '업체명'] },
    { key: 'amount_out', label: '출금액(은행)', req: false, syn: ['출금액', '출금', '지급액', '지급', '인출금액'] },
    { key: 'amount_in', label: '입금액(은행)', req: false, syn: ['입금액', '입금', '맡기신금액', '받은금액'] },
    { key: 'amount', label: '금액(카드)', req: true, syn: ['이용금액', '승인금액', '결제금액', '거래금액', '사용금액', '청구금액', '금액', '결제원금', '이용내역', '승인내역'] },
    { key: 'kind', label: '구분(취소·할부 등)', req: false, syn: ['구분', '거래구분', '매출구분', '결제구분', '승인구분', '취소여부', '유형'] },
    { key: 'months', label: '할부개월', req: false, syn: ['할부개월', '할부기간', '할부', '개월수', '개월'] },
    { key: 'account', label: '카드명(참고)', req: false, syn: ['카드명', '카드종류', '카드', '결제수단', '카드번호'] },
    { key: 'memo', label: '메모(비고)', req: false, syn: ['메모', '비고', '적요', '설명'] },
  ];

  function normHeader(s) { return String(s ?? '').replace(/[\s()\[\]{}_\-\/·.,:]/g, '').toLowerCase(); }
  function trimCell(v) {
    if (v == null) return '';
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    return String(v).trim().slice(0, 30);
  }

  function autoMap(headers) {
    const norm = headers.map(normHeader);
    const used = new Set(); const out = {};
    for (const f of IMPORT_FIELDS) {
      let bestJ = -1, bestS = 0;
      norm.forEach((h, j) => {
        if (!h || used.has(j)) return;
        for (const syn of f.syn) {
          const ns = normHeader(syn); let s = 0;
          if (h === ns) s = 3;
          else if (h.includes(ns)) s = 2;
          else if (ns.includes(h) && h.length >= 2) s = 1;
          if (s > bestS) { bestS = s; bestJ = j; }
        }
      });
      if (bestJ >= 0 && bestS >= 1) { out[f.key] = bestJ; used.add(bestJ); }
      else out[f.key] = -1;
    }
    return out;
  }

  function detectHeader(rows) {
    let best = { idx: 0, score: -1, mapping: autoMap((rows[0] || []).map(x => String(x ?? ''))) };
    const limit = Math.min(rows.length, 25);
    for (let i = 0; i < limit; i++) {
      const headers = (rows[i] || []).map(x => trimCell(x));
      if (headers.filter(Boolean).length < 2) continue;
      const mapping = autoMap(headers);
      let score = 0;
      for (const f of IMPORT_FIELDS) {
        if (mapping[f.key] != null && mapping[f.key] >= 0) score += f.req ? 3 : 1;
      }
      if (score > best.score) best = { idx: i, score, mapping };
    }
    return best;
  }

  function mkDate(y, m, d, time) {
    y = Number(y); m = Number(m); d = Number(d);
    if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
    return { date: `${y}-${pad(m)}-${pad(d)}`, time: time || null };
  }

  function parseLedgerDate(v) {
    if (v == null || v === '') return null;
    if (v instanceof Date && !isNaN(v)) {
      const time = (v.getUTCHours() || v.getUTCMinutes()) ? `${pad(v.getUTCHours())}:${pad(v.getUTCMinutes())}:${pad(v.getUTCSeconds())}` : null;
      return mkDate(v.getUTCFullYear(), v.getUTCMonth() + 1, v.getUTCDate(), time);
    }
    if (typeof v === 'number' && v > 20000 && v < 80000) {
      const o = XLSX.SSF.parse_date_code(v);
      if (o) return mkDate(o.y, o.m, o.d, (o.H || o.M) ? `${pad(o.H)}:${pad(o.M)}:${pad(Math.floor(o.S || 0))}` : null);
    }
    let s = String(v).trim();
    if (/^\d{5}(\.\d+)?$/.test(s)) {
      const o = XLSX.SSF.parse_date_code(Number(s));
      if (o) return mkDate(o.y, o.m, o.d, null);
    }
    let time = null;
    const tm = s.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (tm) { time = `${pad(tm[1])}:${pad(tm[2])}:${pad(tm[3] || '00')}`; s = s.replace(tm[0], ' '); }
    s = s.replace(/[년월]/g, '.').replace(/일/g, ' ').replace(/\s+/g, ' ').trim();
    let m = s.match(/^(\d{4})[.\-\/](\d{1,2})[.\-\/](\d{1,2})/);
    if (m) return mkDate(m[1], m[2], m[3], time);
    m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (m) return mkDate(m[1], m[2], m[3], time);
    m = s.match(/^(\d{2})[.\-\/](\d{1,2})[.\-\/](\d{1,2})/);
    if (m) return mkDate('20' + m[1], m[2], m[3], time);
    m = s.match(/^(\d{1,2})[.\-\/](\d{1,2})$/);
    if (m) return mkDate(new Date(Date.now() + 9 * 3600e3).getUTCFullYear(), m[1], m[2], time);
    return null;
  }

  function parseLedgerAmount(v) {
    if (v == null || v === '') return null;
    if (typeof v === 'number') {
      if (!isFinite(v) || v === 0) return null;
      return { amount: Math.round(Math.abs(v)), negative: v < 0 };
    }
    let s = String(v).trim().replace(/[₩원\s,]/g, '');
    let neg = false;
    if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
    if (s.startsWith('-')) { neg = true; s = s.slice(1); }
    else if (s.startsWith('+')) s = s.slice(1);
    if (!/^\d+(\.\d+)?$/.test(s)) return null;
    const n = Math.round(Number(s));
    if (!n) return null;
    return { amount: n, negative: neg };
  }

  function parseMonths(v) {
    if (v == null || v === '') return 1;
    if (typeof v === 'number') { const n = Math.round(v); return (n >= 2 && n <= 60) ? n : 1; }
    const s = String(v).trim();
    if (!s || /일시불|일시/.test(s)) return 1;
    const m = s.match(/(\d{1,2})\s*개월/) || s.match(/^(\d{1,2})$/);
    if (m) { const n = Number(m[1]); if (n >= 2 && n <= 60) return n; }
    return 1;
  }

  function parseImportRow(row, mapping) {
    const get = k => (mapping[k] != null && mapping[k] >= 0) ? row[mapping[k]] : null;
    const d = parseLedgerDate(get('date'));
    if (!d) return { skip: '날짜 인식 실패' };
    let a = parseLedgerAmount(get('amount'));
    let forcedType = null;
    if (!a) {
      const outV = parseLedgerAmount(get('amount_out'));
      const inV = parseLedgerAmount(get('amount_in'));
      if (outV) { a = { amount: outV.amount, negative: false }; forcedType = 'expense'; }
      else if (inV) { a = { amount: inV.amount, negative: false }; forcedType = 'income'; }
    }
    if (!a) return { skip: '금액 인식 실패' };
    const merchant = String(get('merchant') ?? '').replace(/\s+/g, ' ').trim() || null;
    const kindStr = String(get('kind') ?? '') + ' ' + String(get('memo') ?? '');
    let months = Math.max(parseMonths(get('months')), parseMonths(kindStr));
    let type = 'expense';
    let memo = get('memo') != null ? String(get('memo')).trim() : '';
    if (forcedType === 'income') { type = 'income'; }
    else if (forcedType === 'expense') { type = 'expense'; }
    else if (a.negative || /취소|환불/.test(kindStr)) { type = 'income'; memo = memo || '명세서 취소·환불'; }
    return {
      occurred_at: `${d.date}T${d.time || '12:00:00'}+09:00`,
      date: d.date, time: d.time ? d.time.slice(0, 5) : '',
      type, amount: a.amount, merchant,
      installment_months: type === 'expense' ? months : 1,
      memo: memo || null,
    };
  }

  function loadImportSheet() {
    const st = S.importState;
    const ws = st.workbook.Sheets[st.sheetName];
    st.rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: true, blankrows: false });
    const det = detectHeader(st.rows);
    st.headerIdx = det.idx; st.mapping = det.mapping;
    st.parsed = computeImportParsed();
  }

  function computeImportParsed() {
    const st = S.importState; const out = [];
    const rows = st.rows || [];
    for (let i = st.headerIdx + 1; i < rows.length; i++) {
      const row = rows[i];
      if (!row || row.every(c => c === '' || c == null)) continue;
      out.push(parseImportRow(row, st.mapping));
    }
    return out;
  }

  function detectAccountFromText(text) {
    const t = String(text || '').toLowerCase();
    let best = null, bestLen = 0;
    for (const a of S.accounts.filter(x => !x.archived)) {
      const kws = [a.name].concat(String(a.keywords || '').split(',')).map(s => s.trim().toLowerCase()).filter(s => s.length >= 2);
      for (const kw of kws) if (t.includes(kw) && kw.length > bestLen) { bestLen = kw.length; best = a.id; }
    }
    return best;
  }

  async function handleImportFile(file) {
    const st = S.importState;
    try {
      let wb = null;
      const buf = await file.arrayBuffer();
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.csv') || lower.endsWith('.txt')) {
        let text;
        try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); }
        catch (e) { text = new TextDecoder('euc-kr').decode(buf); }
        text = text.replace(/^\uFEFF/, '');
        wb = XLSX.read(text, { type: 'string', raw: true });
      } else {
        wb = XLSX.read(new Uint8Array(buf), { type: 'array', cellDates: true });
      }
      if (!wb.SheetNames.length) throw new Error('시트를 찾지 못했어요');
      st.fileName = file.name; st.workbook = wb; st.sheets = wb.SheetNames; st.sheetName = wb.SheetNames[0];
      loadImportSheet();
      st.accountId = detectAccountFromText(file.name + ' ' + (st.rows[st.headerIdx] || []).join(' '))
        || ((S.accounts.find(a => !a.archived && a.kind === 'card') || S.accounts.find(a => !a.archived) || {}).id || '');
      st.step = 'map'; st.error = '';
      renderModal();
    } catch (e) {
      st.error = '파일을 읽지 못했어요: ' + e.message;
      renderModal();
    }
  }

  async function runImport() {
    const st = S.importState;
    const valid = (st.parsed || []).filter(p => !p.skip);
    if (!valid.length || !st.accountId) return;
    st.step = 'running'; renderModal();
    const rows = valid.map(p => ({
      occurred_at: p.occurred_at, type: p.type, amount: p.amount, merchant: p.merchant,
      account_id: st.accountId, installment_months: p.installment_months, memo: p.memo,
    }));
    const total = { inserted: 0, skipped: 0, invalid: 0, needs_review: 0, auto_categorized: 0 };
    try {
      for (let i = 0; i < rows.length; i += 150) {
        const r = await rpc('ledger_import_bulk', { p_token: S.token, p_rows: rows.slice(i, i + 150) });
        if (!r.ok) throw new Error(r.error || '가져오기 실패');
        total.inserted += num(r.inserted); total.skipped += num(r.skipped); total.invalid += num(r.invalid);
        total.needs_review += num(r.needs_review); total.auto_categorized += num(r.auto_categorized);
      }
      st.result = total; st.step = 'done';
      await loadAll(); render(); toast(total.inserted + '건을 가져왔어요');
    } catch (e) {
      st.step = 'map'; renderModal(); throw e;
    }
  }

  function importModalHTML() {
    const st = S.importState || { step: 'pick' };
    if (st.step === 'pick') {
      return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal wide">
        <div class="modal-head"><h3 class="modal-title">명세서 가져오기</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button></div>
        <div class="modal-body">
          <label class="dropzone" for="import-file">
            <span class="big">📄</span>
            <b>카드사·은행 엑셀(.xlsx, .xls) 또는 CSV 파일을 올려주세요</b>
            <small>클릭해서 파일 선택 · 회사마다 달라도 열을 자동으로 맞춰 미리보기 후 일괄 등록해요 (EUC-KR CSV 지원)</small>
            <input type="file" id="import-file" data-change="import-file" accept=".xlsx,.xls,.csv,.txt">
          </label>
          ${st.error ? `<div class="auth-err" style="text-align:center">${esc(st.error)}</div>` : ''}
          ${!S.accounts.some(a => !a.archived) ? `<p style="margin-top:14px;font-size:13px;color:var(--red);text-align:center">먼저 <b>자산·대출</b> 탭에서 명세서를 가져올 카드·계좌를 추가해 주세요.</p>` : ''}
          <p style="margin-top:14px;font-size:12.5px;color:var(--muted);line-height:1.6">· 같은 계좌·날짜·금액·가맹점 거래는 중복으로 다시 들어가지 않아요.<br>· 이미 등록한 가맹점은 자동 분류되고, 모르는 가맹점은 <b>알림 확인함</b>에 쌓여요.<br>· 할부 문구(예: 3개월 할부)는 할부 내역으로 자동 생성돼요.</p>
        </div>
      </div></div>`;
    }
    if (st.step === 'map') {
      const rows = st.rows || []; const headers = rows[st.headerIdx] || [];
      const colOpts = sel => `<option value="-1">(없음)</option>` + headers.map((h, j) => `<option value="${j}" ${sel === j ? 'selected' : ''}>${esc(trimCell(h) || ('열 ' + (j + 1)))}${trimCell(h) ? ` (열 ${j + 1})` : ''}</option>`).join('');
      const accOpts = S.accounts.filter(a => !a.archived).map(a => `<option value="${a.id}" ${st.accountId === a.id ? 'selected' : ''}>${esc(a.name)} (${KIND_LABEL[a.kind] || a.kind})</option>`).join('');
      const parsed = st.parsed || []; const valid = parsed.filter(p => !p.skip); const skipped = parsed.length - valid.length;
      const preview = parsed.slice(0, 10);
      return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal wide">
        <div class="modal-head"><h3 class="modal-title">명세서 가져오기 <span style="font-size:13px;color:var(--muted);font-weight:600">${esc(st.fileName || '')}</span></h3><button class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button></div>
        <div class="modal-body">
          ${st.sheets && st.sheets.length > 1 ? `<div class="field"><label>시트</label><select class="select" data-change="import-sheet" style="max-width:280px">${st.sheets.map(s => `<option value="${esc(s)}" ${s === st.sheetName ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></div>` : ''}
          <div class="field-row" style="margin-bottom:12px">
            <div class="field" style="margin-bottom:0"><label>이 명세서의 카드·계좌</label><select class="select" data-change="import-account">${accOpts || '<option value="">계좌 없음</option>'}</select></div>
            <div class="field" style="margin-bottom:0"><label>헤더 행</label><input class="input" type="number" min="1" max="${Math.max(1, rows.length)}" value="${st.headerIdx + 1}" data-change="import-header"></div>
          </div>
          <div class="map-grid">
            ${IMPORT_FIELDS.map(f => `<div><label>${f.label}${f.req ? ' *' : ''}</label><select class="select" data-change="import-map" data-field="${f.key}">${colOpts(st.mapping[f.key])}</select></div>`).join('')}
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;margin:6px 0 8px;gap:8px;flex-wrap:wrap">
            <b style="font-size:13.5px">미리보기</b>
            <span style="font-size:12.5px;color:var(--sub)">인식 <b style="color:var(--blue)">${valid.length}건</b> · 건너뜀 <b>${skipped}건</b></span>
          </div>
          <div class="table-scroll">
            <table class="preview-table">
              <thead><tr><th>날짜</th><th>가맹점</th><th>금액</th><th>할부</th><th>유형</th><th>비고</th></tr></thead>
              <tbody>${preview.length ? preview.map(p => p.skip
        ? `<tr class="skip"><td>-</td><td colspan="5">${esc(p.skip)}</td></tr>`
        : `<tr><td>${esc(p.date)} ${esc(p.time || '')}</td><td>${esc(p.merchant || '-')}</td><td class="num">${p.type === 'income' ? '+' : '−'}${won(p.amount)}</td><td>${p.installment_months > 1 ? p.installment_months + '개월' : '일시불'}</td><td>${p.type === 'income' ? '환불·취소' : '지출'}</td><td>${esc(p.memo || '')}</td></tr>`
      ).join('') : `<tr><td colspan="6" style="text-align:center;color:var(--muted);padding:20px">인식할 수 있는 행이 없어요. 열 매핑을 확인해 주세요.</td></tr>`}</tbody>
            </table>
          </div>
          <div class="modal-foot" style="margin-top:14px">
            <button class="btn btn-sm" data-act="import-reset">다른 파일</button>
            <span class="spacer"></span>
            <button class="btn" data-act="modal-close">취소</button>
            <button class="btn btn-primary" data-act="import-run" ${(!valid.length || !st.accountId) ? 'disabled' : ''}>${valid.length}건 가져오기</button>
          </div>
        </div>
      </div></div>`;
    }
    if (st.step === 'running') {
      return `<div class="modal-backdrop"><div class="modal" style="max-width:380px"><div class="modal-body"><div class="loading"><div class="spinner"></div>명세서를 가져오는 중…</div></div></div></div>`;
    }
    if (st.step === 'done') {
      const r = st.result || {};
      return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal" style="max-width:480px">
        <div class="modal-head"><h3 class="modal-title">가져오기 완료</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button></div>
        <div class="modal-body">
          <p style="font-size:13.5px;color:var(--sub)">${esc(st.fileName || '')} 명세서를 가져왔어요.</p>
          <div class="result-stats">
            <div class="result-stat"><b>${r.inserted || 0}</b><span>추가됨</span></div>
            <div class="result-stat"><b>${r.skipped || 0}</b><span>중복 건너뜀</span></div>
            <div class="result-stat"><b>${r.auto_categorized || 0}</b><span>자동 분류</span></div>
            <div class="result-stat"><b>${r.needs_review || 0}</b><span>확인함으로</span></div>
          </div>
          ${r.needs_review ? `<p style="font-size:12.5px;color:var(--sub);margin-bottom:12px">자동 분류되지 않은 ${r.needs_review}건은 <b>알림 확인함</b>에서 카테고리를 골라 주세요.</p>` : ''}
          <div class="modal-foot"><button class="btn btn-primary" data-act="import-done">확인</button></div>
        </div>
      </div></div>`;
    }
    return '';
  }

  /* ═══════════════ date view (공유 뷰) ═══════════════ */
  async function bootDate() {
    const saved = localStorage.getItem('ledger.date_token.v1');
    if (saved) {
      try {
        const r = await rpc('ledger_date_view', { p_token: saved });
        if (r && r.ok) { S.dateToken = saved; S.dateData = r; S.ready = true; render(); return; }
      } catch (e) { /* fall through */ }
      localStorage.removeItem('ledger.date_token.v1');
    }
    try { S.status = await rpc('ledger_status'); }
    catch (e) { S.status = { ok: false, error: e.message }; }
    S.ready = true; render();
  }

  function dateTxRowHTML(t) {
    const isOut = t.kind === 'expense' || t.kind === 'transfer_out';
    const isIn = t.kind === 'income' || t.kind === 'transfer_in';
    const sign = isOut ? '−' : isIn ? '+' : '';
    const ico = t.category_icon || (t.kind === 'transfer_in' ? '💌' : t.kind === 'transfer_out' ? '↗️' : t.kind === 'income' ? '💰' : '❓');
    const kindTxt = t.kind === 'transfer_in' ? '충전·입금' : t.kind === 'transfer_out' ? '출금' : t.kind === 'transfer' ? '이체' : t.kind === 'income' ? '입금' : '지출';
    const sub = [t.category_name || kindTxt];
    return `<div class="date-tx-row ${t.canceled ? 'canceled' : ''}">
      <span class="tx-ico" style="background:${hexToSoft(t.category_color || '#8b95a1')}">${ico}</span>
      <div class="tx-main"><div class="tx-name">${esc(t.merchant || '(' + kindTxt + ')')}</div><div class="tx-sub">${esc(sub.join(' · '))}</div></div>
      <span class="tx-amt ${isOut ? 'expense' : isIn ? 'income' : 'transfer'}">${sign}${won(t.amount)}</span>
    </div>`;
  }

  function renderDateView(app) {
    if (!S.ready) { app.innerHTML = `<div class="loading"><div class="spinner"></div>불러오는 중…</div>`; return; }
    if (!S.dateToken) {
      const locked = S.status && S.status.ok && S.status.date_pin_set === false;
      app.innerHTML = `<div class="auth-wrap"><div class="auth-card">
        <div class="auth-logo">💙</div><h1>데이트통장</h1>
        <p class="auth-sub">${locked ? '아직 공유 PIN이 설정되지 않았어요.' : '공유 PIN을 입력해 주세요'}</p>
        ${locked ? '' : `<form id="date-login-form">
          <input id="date-pin" class="pin-input" type="password" inputmode="numeric" autocomplete="current-password" maxlength="64" placeholder="••••" ${S.dateBusy ? 'disabled' : ''}>
          <div class="auth-err">${esc(S.dateErr || '')}</div>
          <button class="btn btn-primary btn-block" type="submit" ${S.dateBusy ? 'disabled' : ''}>${S.dateBusy ? '확인 중…' : '열기'}</button>
        </form>`}
        <div class="auth-links">이 링크에서는 공유된 계좌·카드만 볼 수 있어요</div>
      </div></div>`;
      const form = $('#date-login-form');
      if (form) form.addEventListener('submit', async ev => {
        ev.preventDefault();
        const pin = $('#date-pin').value;
        S.dateBusy = true; S.dateErr = ''; render();
        try {
          const r = await rpc('ledger_date_login', { p_pin: pin });
          if (r.ok) {
            localStorage.setItem('ledger.date_token.v1', r.token);
            S.dateToken = r.token;
            const v = await rpc('ledger_date_view', { p_token: r.token });
            S.dateData = v;
            const ms = [...new Set((v.transactions || []).map(t => dateKey(t.occurred_at).slice(0, 7)))];
            S.dateMonth = ms.includes(nowMonthKST()) ? nowMonthKST() : (ms.sort().reverse()[0] || nowMonthKST());
          } else {
            S.dateErr = (r.error === 'wrong_pin' || r.error === 'auth') ? 'PIN이 맞지 않아요' : r.error === 'date_locked' ? '아직 공유 PIN이 설정되지 않았어요' : '열 수 없어요';
          }
        } catch (e) { S.dateErr = e.message; }
        S.dateBusy = false; render();
      });
      return;
    }

    const d = S.dateData || { accounts: [], transactions: [] };
    const accounts = d.accounts || [], txs = d.transactions || [];
    const bankBal = sum(accounts.filter(a => a.kind === 'bank' || a.kind === 'cash').map(a => a.balance));
    const months = [...new Set(txs.map(t => dateKey(t.occurred_at).slice(0, 7)))].sort().reverse();
    if (!months.includes(S.dateMonth)) S.dateMonth = months.includes(nowMonthKST()) ? nowMonthKST() : (months[0] || nowMonthKST());
    const mtx = txs.filter(t => dateKey(t.occurred_at).slice(0, 7) === S.dateMonth && !t.canceled);
    const mExpense = sum(mtx.filter(t => t.kind === 'expense').map(t => t.amount));
    const mIncome = sum(mtx.filter(t => t.kind === 'income' || t.kind === 'transfer_in').map(t => t.amount));
    const catD = new Map();
    for (const t of mtx) {
      if (t.kind !== 'expense') continue;
      const k = t.category_name || '미분류';
      const cur = catD.get(k) || { name: k, color: t.category_color || '#8b95a1', icon: t.category_icon || '❓', amount: 0 };
      cur.amount += num(t.amount); catD.set(k, cur);
    }
    const byCat = [...catD.values()].sort((a, b) => b.amount - a.amount);
    const groups = {};
    for (const t of txs.filter(t => dateKey(t.occurred_at).slice(0, 7) === S.dateMonth)) {
      const ds = dateKey(t.occurred_at); (groups[ds] = groups[ds] || []).push(t);
    }
    const days = Object.keys(groups).sort().reverse();

    app.innerHTML = `<div class="date-wrap">
      <header class="date-head"><div class="brand"><span class="logo">💙</span><span>데이트통장</span></div><button class="btn btn-sm btn-ghost" data-act="date-logout">나가기</button></header>
      <main class="date-main">
        <section class="date-hero">
          <div class="hero-label">함께 쓰는 잔액</div>
          <div class="hero-value num">${won(bankBal)}</div>
          <div class="hero-sub">${monthLabel(S.dateMonth)} 함께 쓴 금액 ${won(mExpense)} · 들어온 금액 ${won(mIncome)}</div>
        </section>
        <section class="card">
          <div class="card-head"><h3 class="card-title">공유 계좌·카드</h3><span class="card-more">${accounts.length}개</span></div>
          ${accounts.length ? accounts.map(a => `<div class="acc-row" style="padding:12px 2px">
            <span class="acc-dot" style="background:${esc(a.color || '#3182f6')}"></span>
            <div class="acc-main"><div class="acc-name">${esc(a.name)} <span class="mini-badge">${KIND_LABEL[a.kind] || a.kind}</span></div>${a.kind === 'card' && num(a.credit_limit) > 0 ? `<div class="acc-sub">한도 ${won(a.credit_limit)}</div>` : ''}</div>
            <div class="acc-amt num">${won(a.balance)}<small>${a.kind === 'card' ? '사용금액' : '잔액'}</small></div>
          </div>`).join('') : `<div class="empty"><span class="big">💙</span>아직 공유된 계좌·카드가 없어요</div>`}
        </section>
        <section class="card">
          <div class="card-head"><h3 class="card-title">${monthLabel(S.dateMonth)} 지출</h3>
            ${months.length ? `<select class="select" style="height:36px;width:auto;border-radius:10px;font-size:13px" data-change="date-month">${months.map(m => `<option value="${m}" ${m === S.dateMonth ? 'selected' : ''}>${monthLabel(m)}</option>`).join('')}</select>` : ''}
          </div>
          ${byCat.length ? `<div class="cat-list">${byCat.map(c => `<div class="cat-row">
            <span class="cat-ico" style="background:${hexToSoft(c.color)}">${c.icon}</span>
            <div class="cat-mid"><div class="cat-top"><span class="name">${esc(c.name)}</span><span class="pct">${mExpense ? Math.round(c.amount / mExpense * 1000) / 10 : 0}%</span></div><div class="cat-bar"><span style="width:${mExpense ? Math.max(2, Math.round(c.amount / mExpense * 100)) : 0}%;background:${esc(c.color)}"></span></div></div>
            <span class="cat-amt num">${won(c.amount)}</span>
          </div>`).join('')}</div>` : `<div class="empty" style="padding:20px">이 달에는 함께 쓴 내역이 없어요</div>`}
        </section>
        <section class="card">
          <div class="card-head"><h3 class="card-title">사용 내역</h3><span class="card-more">${mtx.length}건</span></div>
          ${days.length ? days.map(ds => `<div class="tx-date-head" style="padding-top:10px"><span>${niceDate(ds)}</span></div>${groups[ds].map(dateTxRowHTML).join('')}`).join('') : `<div class="empty" style="padding:20px">내역이 없어요</div>`}
        </section>
      </main>
    </div>`;
  }

  /* ═══════════════ start ═══════════════ */
  boot();
})();
