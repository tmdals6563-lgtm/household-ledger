/* 가계부 — 단일 페이지 앱 (vanilla JS, Supabase RPC 전용) */
(function () {
  'use strict';

  const CFG = window.LEDGER_CONFIG;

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
  function lockedMsg(until) {
    const ms = Date.parse(until) - Date.now();
    const mins = Math.max(1, Math.ceil((isFinite(ms) ? ms : 0) / 60000));
    return `5회 연속 틀려서 약 ${mins}분 뒤 다시 시도할 수 있어요`;
  }

  /* ═══════════════ v26: 월 마감 잠금 도우미 ═══════════════
     lockedMonths(["YYYY-MM"])에 들어 있는 달의 거래는 읽기 전용으로 보호한다.
     조용히 무시하지 않고, 왜 막혔는지 항상 같은 문구로 알려준다. */
  function isMonthLocked(m) { return (S.prefs.lockedMonths || []).includes(String(m)); }
  function monthOfTx(t) { return t && t.occurred_at ? dateKey(t.occurred_at).slice(0, 7) : ''; }
  function monthOfLocalInput(v) { return /^\d{4}-\d{2}/.test(String(v || '')) ? String(v).slice(0, 7) : ''; }
  function isTxLocked(t) { return isMonthLocked(monthOfTx(t)); }
  function lockMsg(m, action) {
    const base = `${m}는 마감 잠금된 달이에요.`;
    return action === 'add'
      ? `${base} 거래내역에서 잠금을 해제한 뒤 추가하세요.`
      : `${base} 거래내역에서 잠금을 해제한 뒤 수정하세요.`;
  }

  /* ═══════════════ local prefs (localStorage) ═══════════════
     DB 스키마를 바꾸지 않고 월 목표 예산·카드 목표 실적·결제일 보완값·
     실적 제외 목록·고정 템플릿을 이 기기에만 저장한다. */
  const PREF_KEY = 'ledger.prefs.v1';
  function defaultPrefs() {
    return { v: 1, budget: 0, categoryBudgets: {}, cardSettings: {}, excludeIds: [], templates: [], tplDone: {}, lockedMonths: [], installDismissed: false, updatedAt: '' };
  }
  function sanitizeTemplate(v) {
    if (!v || typeof v !== 'object') return null;
    const type = v.type === 'income' ? 'income' : 'expense';
    const amount = Math.round(Number(v.amount) || 0);
    const day = Math.min(31, Math.max(1, Math.round(Number(v.day) || 1)));
    const name = String(v.name != null ? v.name : (v.merchant || '')).trim().slice(0, 80);
    if (!name || amount <= 0) return null;
    return {
      id: String(v.id || ('tpl_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7))),
      type, name, amount, day,
      categoryId: v.categoryId ? String(v.categoryId) : '',
      accountId: v.accountId ? String(v.accountId) : '',
      memo: v.memo ? String(v.memo).trim().slice(0, 120) : '',
    };
  }
  function sanitizePrefs(raw) {
    const p = defaultPrefs();
    if (!raw || typeof raw !== 'object') return p;
    const b = Number(raw.budget);
    if (isFinite(b) && b > 0) p.budget = Math.round(b);
    if (raw.categoryBudgets && typeof raw.categoryBudgets === 'object' && !Array.isArray(raw.categoryBudgets)) {
      for (const [k, v] of Object.entries(raw.categoryBudgets)) {
        const name = String(k).trim().slice(0, 60);
        const n = Math.round(Number(v));
        if (name && isFinite(n) && n > 0) p.categoryBudgets[name] = n;
      }
    }
    if (raw.cardSettings && typeof raw.cardSettings === 'object') {
      for (const [k, v] of Object.entries(raw.cardSettings)) {
        if (!v || typeof v !== 'object') continue;
        const t = Number(v.target), d = Number(v.payDay);
        const o = {};
        if (isFinite(t) && t > 0) o.target = Math.round(t);
        if (isFinite(d) && d >= 1 && d <= 31) o.payDay = Math.round(d);
        if (Object.keys(o).length) p.cardSettings[String(k)] = o;
      }
    }
    if (Array.isArray(raw.excludeIds)) p.excludeIds = Array.from(new Set(raw.excludeIds.map(String).filter(Boolean)));
    if (Array.isArray(raw.lockedMonths)) p.lockedMonths = Array.from(new Set(raw.lockedMonths.map(String).filter(s => /^\d{4}-\d{2}$/.test(s)))).sort();
    if (Array.isArray(raw.templates)) p.templates = raw.templates.slice(0, 200).map(sanitizeTemplate).filter(Boolean);
    if (raw.tplDone && typeof raw.tplDone === 'object') {
      for (const [k, arr] of Object.entries(raw.tplDone)) {
        if (Array.isArray(arr)) p.tplDone[String(k)] = Array.from(new Set(arr.map(String).filter(s => /^\d{4}-\d{2}$/.test(s))));
      }
    }
    p.installDismissed = !!raw.installDismissed;
    if (typeof raw.updatedAt === 'string' && raw.updatedAt && isFinite(Date.parse(raw.updatedAt))) {
      p.updatedAt = new Date(Date.parse(raw.updatedAt)).toISOString();
    }
    return p;
  }
  function loadPrefs() {
    try { return sanitizePrefs(JSON.parse(localStorage.getItem(PREF_KEY) || 'null')); }
    catch (e) { return defaultPrefs(); }
  }
  function savePrefs(opts) {
    const silent = !!(opts && opts.silent);
    if (!silent) {
      S.prefs.updatedAt = new Date().toISOString();
      schedulePrefsPush();
    }
    try { localStorage.setItem(PREF_KEY, JSON.stringify(S.prefs)); } catch (e) { }
  }
  function exportablePrefs() {
    const p = S.prefs;
    return { budget: p.budget || 0, categoryBudgets: p.categoryBudgets || {}, cardSettings: p.cardSettings || {}, excludeIds: p.excludeIds || [], templates: p.templates || [], tplDone: p.tplDone || {}, lockedMonths: p.lockedMonths || [] };
  }
  function isTxExcluded(id) { return !!id && S.prefs.excludeIds.includes(String(id)); }
  function setTxExcluded(id, excluded) {
    const sid = String(id);
    const has = S.prefs.excludeIds.includes(sid);
    if (excluded && !has) S.prefs.excludeIds.push(sid);
    else if (!excluded && has) S.prefs.excludeIds = S.prefs.excludeIds.filter(x => x !== sid);
    savePrefs();
  }
  function downloadBlob(filename, blob) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  // 추이 막대 라벨 — 단위 만원(범례에 표기), 좁은 모바일에서 겹치지 않게 숫자만 짧게
  function shortTrend(n) {
    n = Math.round(num(n));
    if (n <= 0) return '0';
    if (n >= 100000000) { const eok = n / 100000000; return (eok >= 10 ? Math.round(eok) : Math.round(eok * 10) / 10) + '억'; }
    const man = n / 10000;
    if (man >= 1) return String(man >= 100 ? Math.round(man) : Math.round(man * 10) / 10);
    const man1 = Math.round(man * 10) / 10;
    return man1 > 0 ? String(man1) : '0';
  }
  function nextPayInfo(payDay) {
    const pd = Math.round(num(payDay));
    if (!(pd >= 1 && pd <= 31)) return null;
    const today = todayKST();
    const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7)), d = Number(today.slice(8, 10));
    const make = (yy, mm) => {
      const dim = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
      return Date.UTC(yy, mm - 1, Math.min(pd, dim));
    };
    const todayUTC = Date.UTC(y, m - 1, d);
    let target = make(y, m);
    if (target < todayUTC) {
      const ny = m === 12 ? y + 1 : y, nm = m === 12 ? 1 : m + 1;
      target = make(ny, nm);
    }
    const diff = Math.round((target - todayUTC) / 86400000);
    return { date: new Date(target).toISOString().slice(0, 10), diff };
  }
  function ddayLabel(dday) {
    if (!dday) return '';
    return dday.diff === 0 ? 'D-DAY' : 'D-' + dday.diff;
  }

  /* ═══════════════ prefs cloud sync (선택 기능 · SQL 미적용 시 로컬 전용 폴백) ═══════════════ */
  let prefsPushTimer = null;
  function syncPayload() {
    const p = S.prefs;
    return {
      budget: num(p.budget), categoryBudgets: p.categoryBudgets || {}, cardSettings: p.cardSettings || {},
      excludeIds: p.excludeIds || [], templates: p.templates || [], tplDone: p.tplDone || {},
      lockedMonths: p.lockedMonths || [],
    };
  }
  function hasLocalPrefData() {
    const p = S.prefs;
    return !!(num(p.budget) > 0 || Object.keys(p.categoryBudgets || {}).length || Object.keys(p.cardSettings || {}).length
      || (p.excludeIds || []).length || (p.templates || []).length || Object.keys(p.tplDone || {}).length
      || (p.lockedMonths || []).length);
  }
  function prefsTimeMs(iso) { const t = Date.parse(iso || ''); return isFinite(t) ? t : 0; }
  function isMissingRpcError(e) {
    return !!(e && (e.status === 404 || e.code === 'PGRST202' || /could not find the function|does not exist|schema cache/i.test(String(e.message || ''))));
  }
  function setSyncLocal() { S.sync.available = false; S.sync.state = 'local'; }
  function syncBadgeHTML() {
    if (S.sync.state === 'syncing') return '<span class="sync-badge syncing" id="sync-badge">🔄 동기화 중…</span>';
    if (S.sync.available === true) return '<span class="sync-badge cloud" id="sync-badge">☁️ 클라우드 동기화됨</span>';
    if (S.sync.available === false) return '<span class="sync-badge local" id="sync-badge">📱 로컬 전용 · SQL 미적용</span>';
    return '<span class="sync-badge local" id="sync-badge">📱 로컬 전용 · 확인 전</span>';
  }
  function applyRemoteSyncedPrefs(raw, serverUpdatedAt) {
    const keepDismissed = S.prefs.installDismissed;
    const next = sanitizePrefs(raw || {});
    next.installDismissed = keepDismissed;
    if (serverUpdatedAt && isFinite(Date.parse(serverUpdatedAt))) next.updatedAt = new Date(Date.parse(serverUpdatedAt)).toISOString();
    S.prefs = next;
    savePrefs({ silent: true });
  }
  function schedulePrefsPush() {
    if (prefsPushTimer) clearTimeout(prefsPushTimer);
    prefsPushTimer = setTimeout(() => { prefsPushTimer = null; pushPrefs(false).catch(() => { }); }, 1500);
  }
  async function pushPrefs(force) {
    if (!S.token) return;
    if (!force && S.sync.available === false) return;
    if (S.sync.pushing) { S.sync.pushAgain = true; return; }
    S.sync.pushing = true;
    const payload = syncPayload();
    const stamp = S.prefs.updatedAt || new Date().toISOString();
    try {
      const r = await rpc('ledger_prefs_set', { p_token: S.token, p_prefs: payload, p_updated_at: stamp });
      if (r && r.ok === false && r.error === 'auth') { setSyncLocal(); return; }
      if (r && r.ok) {
        S.sync.available = true; S.sync.state = 'cloud'; S.sync.lastAt = new Date().toISOString();
        if (r.applied === false && r.prefs && typeof r.prefs === 'object' && prefsTimeMs(r.updated_at) > prefsTimeMs(S.prefs.updatedAt)) {
          applyRemoteSyncedPrefs(r.prefs, r.updated_at);
          if (S.ready && S.token) render();
        }
      }
    } catch (e) {
      if (isMissingRpcError(e)) setSyncLocal();
      // 그 외 네트워크 오류는 조용히 무시 — 로컬 저장은 그대로 유지
    } finally {
      S.sync.pushing = false;
      if (S.sync.pushAgain) { S.sync.pushAgain = false; schedulePrefsPush(); }
      const b = $('#sync-badge'); if (b) b.outerHTML = syncBadgeHTML();
    }
  }
  async function pullPrefs() {
    if (!S.token) return false;
    try {
      const r = await rpc('ledger_prefs_get', { p_token: S.token });
      if (!r || r.ok === false) { if (r && r.error === 'auth') setSyncLocal(); return false; }
      S.sync.available = true;
      const serverPrefs = r.prefs && typeof r.prefs === 'object' ? r.prefs : null;
      const serverAt = r.updated_at || '';
      const localAt = S.prefs.updatedAt || '';
      if (!serverPrefs) {
        if (hasLocalPrefData()) await pushPrefs(true);
        else { S.sync.state = 'cloud'; S.sync.lastAt = new Date().toISOString(); }
        return false;
      }
      if (!localAt || prefsTimeMs(serverAt) > prefsTimeMs(localAt)) {
        applyRemoteSyncedPrefs(serverPrefs, serverAt);
        S.sync.state = 'cloud'; S.sync.lastAt = new Date().toISOString();
        return true;
      }
      if (prefsTimeMs(localAt) > prefsTimeMs(serverAt)) {
        await pushPrefs(true);
        return false;
      }
      S.sync.state = 'cloud'; S.sync.lastAt = new Date().toISOString();
      return false;
    } catch (e) {
      if (isMissingRpcError(e)) setSyncLocal();
      else S.sync.state = S.sync.available === true ? 'cloud' : 'local';
      return false;
    }
  }
  async function syncNow() {
    if (!S.token || S.sync.busy) return;
    S.sync.busy = true; S.sync.state = 'syncing'; render();
    try {
      await pullPrefs();
      if (S.sync.available === false) { toast('아직 서버 동기화 SQL이 적용되지 않았어요. 이 기기에만 저장돼요', true); return; }
      if (S.sync.available === true) {
        if (prefsPushTimer) { clearTimeout(prefsPushTimer); prefsPushTimer = null; }
        toast('클라우드와 동기화했어요');
      }
    } finally {
      S.sync.busy = false;
      S.sync.state = S.sync.available === true ? 'cloud' : 'local';
      render();
    }
  }

  /* ═══════════════ PWA helpers ═══════════════ */
  let deferredInstall = null;
  function isStandalone() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
  }
  function isIOSSafari() {
    const ua = navigator.userAgent || '';
    const ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    return ios && /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|Chrome/.test(ua);
  }
  function installAvailable() { return !isStandalone() && (!!deferredInstall || isIOSSafari()); }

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
      const err = new Error(msg);
      err.status = res.status;
      err.code = data && data.code;
      err.fn = fn;
      throw err;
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

  /* 취소건 통합 판별 — DB canceled 플래그가 false여도 메모에 '취소일 …'·'명세서 취소'(환불 아닌) 가 있으면 취소로 본다.
     DB 값을 바꾸지 않고 앱의 모든 집계·표시에 이 함수만 쓴다. */
  function isTxCanceled(t) {
    if (!t) return false;
    if (t.canceled) return true;
    return /(^|\s|·)(취소일\s+\S|명세서 취소)(?!.*환불)/.test(String(t.memo || ''));
  }

  /* ═══════════════ state ═══════════════ */
  const S = {
    ready: false, status: null,
    token: null, tab: 'dashboard', month: nowMonthKST(),
    accounts: [], cats: [], rules: [], installments: [], tx: [], review: [], me: null,
    trend: null, prefs: loadPrefs(), offline: false,
    tplFromList: false, installForce: false,
    txView: 'list', mExpand: {}, cancelFixBusy: false, calDay: null,
    helpDismissed: loadHelpDismissed(), dupCleanAt: loadDupCleanAt(),
    txFiltersOpen: false, txMoreOpen: false, dupHidden: loadDupHidden(),
    reviewAutoRule: loadReviewAutoRule(), rvQuickBusy: false,
    rvView: loadRvView(), rvGroupOpen: {}, rvGroupSel: {}, rvBusy: false,
    rvIgnore: loadReviewIgnore(), rvIgnoreSync: { available: null, state: 'idle', lastAt: '', busy: false },
    bulkMode: false, bulkSel: {}, rvBulkMode: false, rvBulkSel: {}, bulkBusy: false,
    similarHidden: loadSimilarHidden(), similarBusy: false,
    filters: { type: 'all', account: 'all', cat: 'all', q: '', sort: 'new', excluded: false, cancel: 'all' },
    sync: { available: null, state: 'local', lastAt: '', busy: false, pushing: false, pushAgain: false },
    annual: null, annualYear: Number(nowMonthKST().slice(0, 4)),
    modal: null, importState: null,
    loginErr: '', loginBusy: false,
    reveal: {},
  };

  const KIND_LABEL = { bank: '은행', card: '카드', cash: '현금', loan: '대출' };
  const TYPE_LABEL = { expense: '지출', income: '수입', transfer: '이체' };
  const NAV = [
    { id: 'dashboard', icon: '📊', label: '대시보드', short: '홈' },
    { id: 'tx', icon: '🧾', label: '거래내역', short: '거래' },
    { id: 'fixed', icon: '📌', label: '고정비', short: '고정비' },
    { id: 'goals', icon: '🎯', label: '돈 모으기', short: '목표' },
    { id: 'assets', icon: '🏦', label: '자산·대출', short: '자산' },
    { id: 'review', icon: '🔔', label: '알림 확인함', short: '확인함' },
  ];
  const VALID_TABS = new Set([...NAV.map(n => n.id), 'settings']);
  function safeTab(t) { return VALID_TABS.has(t) ? t : 'dashboard'; }

  function accMap() { return Object.fromEntries(S.accounts.map(a => [a.id, a])); }
  function catMap() { return Object.fromEntries(S.cats.map(c => [c.id, c])); }
  function emptyHTML(title, sub) {
    return `<div class="empty"><span class="big">🗂️</span>${esc(title)}${sub ? `<div style="margin-top:4px;font-size:12.5px">${esc(sub)}</div>` : ''}</div>`;
  }
  /* 빈 상태 — 다음에 뭘 하면 되는지 버튼까지 붙여 보여준다 (v24) */
  function nextEmptyHTML(icon, title, subHTML, actionsHTML) {
    return `<div class="empty next-empty"><span class="big" aria-hidden="true">${icon}</span><b class="ne-title">${esc(title)}</b>${subHTML ? `<div class="ne-sub">${subHTML}</div>` : ''}${actionsHTML ? `<div class="ne-actions">${actionsHTML}</div>` : ''}</div>`;
  }

  /* ═══════════════ 도움말 (v24) ═══════════════
     헤더 ? 버튼 · 현재 탭 맞춤 도움말 모달 · 첫 방문 한 줄 가이드 배너.
     배너를 닫으면 ledger.helpDismissed.v1 에 기억하고, ? 도움말에서 언제든 다시 켤 수 있다. */
  const HELP_DISMISS_KEY = 'ledger.helpDismissed.v1';
  function loadHelpDismissed() { try { return localStorage.getItem('ledger.helpDismissed.v1') === '1'; } catch (e) { return false; } }
  function saveHelpDismissed(v) { try { if (v) localStorage.setItem('ledger.helpDismissed.v1', '1'); else localStorage.removeItem('ledger.helpDismissed.v1'); } catch (e) { } }

  const HELP_BANNER = {
    dashboard: '처음이세요? 오른쪽 위 <b>?</b> 를 누르면 홈 화면 읽는 법을 알려드려요.',
    tx: '거래를 길게 누르면 여러 건을 한 번에 정리할 수 있어요. 더 보기는 <b>?</b> 에서.',
    review: '알림을 확인 저장하면 같은 가맹점은 다음부터 자동 분류돼요. 더 보기는 <b>?</b> 에서.',
  };
  function helpBannerHTML(tab) {
    if (S.helpDismissed) return '';
    const msg = HELP_BANNER[tab];
    if (!msg) return '';
    return `<div class="help-banner" id="help-banner-${tab}" role="note">
      <span class="hb-ico" aria-hidden="true">💡</span>
      <span class="hb-txt">${msg}</span>
      <button type="button" class="hb-close" data-act="help-banner-close" aria-label="안내 닫기">✕</button>
    </div>`;
  }

  const HELP_TABS = [
    { id: 'dashboard', icon: '📊', label: '홈', title: '홈 화면 읽는 법', items: [
      ['예상 잔액', '전월 잔액 + 이번 달 수입 − 이번 달 지출이에요. 위의 달 이동으로 월을 바꾸면 그 달 기준으로 다시 계산돼요.'],
      ['쓸 수 있는 돈', '예상 잔액에서 비가용자금(묶인 돈·예약금)을 뺀 금액이에요. 사업 경비 제외를 켜면 생활비 통계에서 사업 경비가 빠져요.'],
      ['월 목표 예산 · 카테고리별 예산', '설정의 월 목표 예산·카테고리별 예산에서 정하면 홈 카드에 진행률 막대와 초과 배지가 떠요.'],
      ['다가오는 지출 D-Day 타임라인', '고정 템플릿 예정일과 카드 결제일을 오늘부터 31일 안에서 시간순으로 모아 보여줘요. 토·일은 다음 영업일을, 29~31일은 짧은 달의 말일을 보정해 표시하고, 남은 예정 지출이 현재 사용 가능 잔액보다 크면 잔액 부족 경고를 띄워요.'],
      ['연간 결산 리포트', '홈의 연간 결산 카드에서 연도별 총수입·총지출·저축률과 많이 쓴 카테고리 TOP 5를 볼 수 있어요.'],
      ['최근 6개월 추이', '카테고리별 월 추이에서 카테고리를 누르면 가맹점별로 펼쳐져요.'],
    ] },
    { id: 'tx', icon: '🧾', label: '거래', title: '거래내역 사용법', items: [
      ['세 가지 보기', '목록은 날짜별 거래, 모아보기는 결제처별 묶음(온라인쇼핑·주유소·카페·식당·편의점·교통·구독·병원), 달력은 날짜를 눌러 그날 거래를 펼쳐 봐요.'],
      ['달력 소비 히트맵 · 무지출 스트릭', '달력 칸 색은 그날 지출(무지출 · ~1만 · ~5만 · 5만+)이에요. 위에는 이번 달 무지출 일수, 오늘까지 이어진 현재 무지출 스트릭, 이 달 최장 무지출 일수를 보여줘요. 미래 날짜는 세지 않고, 취소된 지출만 있는 날은 무지출로 봐요.'],
      ['월 마감 잠금', '거래내역 위의 이 달 마감 잠금을 켜면 그 달 거래는 수정·삭제·추가·일괄 변경이 막혀요. 잠긴 달에서 바꾸려 하면 이유를 알려주고, 잠금을 해제하면 다시 편집할 수 있어요. 다른 달과 달력의 읽기 전용 안내는 그대로예요.'],
      ['길게 눌러 일괄 선택 (450ms)', '거래를 0.45초 길게 누르면 선택 관리가 켜져요. 여러 건을 골라 카테고리·계좌를 한 번에 바꾸거나 삭제하고, 전체 선택으로 지금 목록을 다 고를 수 있어요.'],
      ['취소건 정리', '메모에 취소일이 있는데 DB엔 아직 취소가 안 된 거래는 위 배너의 DB에 취소 반영을 누르면 한 번에 정리돼요. 필터에서 취소 제외·취소만 고를 수 있어요.'],
      ['중복 거래 정리', '같은 날 같은 금액이 두 건 이상이면 중복 의심 배너가 떠요. 정리를 누르면 묶음별로 남길 거래를 고르고 나머지를 지워요.'],
      ['필터 · CSV', '필터에서 유형·계좌·카테고리·취소건·정렬·검색을 고르고, 더보기에서 CSV 내보내기와 고정 템플릿을 열어요.'],
    ] },
    { id: 'fixed', icon: '📌', label: '고정비', title: '고정비 화면 사용법', items: [
      ['한 화면에 모아 보기', '매달 나가는 고정 지출·구독·할부 월 상환·대출 이자를 합쳐 보여줘요. 위 지표를 누르면 구독만 볼 수도 있어요.'],
      ['고정 지출·수입 템플릿', '거래의 더보기 > 고정 템플릿(또는 설정의 고정 템플릿)에서 만들어요. 이번 달 등록을 누르면 거래에 한 번에 들어가고, 이미 등록한 달은 등록됨으로 바뀌어 같은 템플릿이 두 번 들어가지 않아요.'],
      ['고정 지출·구독 항목', '이 화면 아래에서 이름과 월 금액을 넣어 바로 추가해요. 이 기기(localStorage)에 저장돼요.'],
      ['할부 · 대출', '할부 완납 예정과 대출 잔액 감소 추이도 함께 보여줘요. 할부 회차는 거래의 할부 개월에서 계산돼요.'],
    ] },
    { id: 'goals', icon: '🎯', label: '목표', title: '목표·예산 사용법', items: [
      ['돈 모으기 목표', '목표 금액·기한·종류를 넣으면 달성률과 기한까지 매달 넣어야 하는 금액을 계산해요. 비상·경조사 목표 제안으로 바로 만들 수도 있어요.'],
      ['배분 넣기', '카드 아래 넣을 금액에 적고 넣기를 누르면 모은 돈에 더해져요. 홈의 월말 결산 · 남은 돈 나누기에서도 배분할 수 있어요.'],
      ['월 목표 · 카테고리별 예산', '설정의 월 목표 예산과 카테고리별 예산에서 정해요. 홈 카드에 진행률과 초과 배지가 떠요.'],
      ['카드별 실적 목표 · 결제 예정일 D-Day', '자산·대출 탭의 카드 실적·결제 예정에서 카드마다 목표 실적과 결제일 보완값을 정해요. 결제 예정일까지 남은 날(D-Day)과 다음 달 결제 예정액을 보여줘요.'],
      ['실적 제외 토글', '거래를 수정할 때 카드 실적에서 제외를 체크하면 실적에서만 빠지고 결제 예정액에는 남아요.'],
    ] },
    { id: 'assets', icon: '🏦', label: '자산', title: '자산·명세서 사용법', items: [
      ['계좌·카드·대출 추가', '카드 한도·결제일, 대출 금리·월 이자, 계좌 키워드(예: 현대카드, 1234)를 넣으면 자동 매칭과 D-Day·이자 계산에 쓰여요.'],
      ['현대카드 .xls · 엑셀/CSV 명세서', '위 📥 또는 명세서 가져오기에서 파일을 고르면 돼요. 현대카드 .xls(3행 헤더)도 자동으로 읽고, 2026. 12. 24 · 2026년 12월 23일 같은 날짜 표기도 인식해요.'],
      ['가져오기 팁', '가져온 거래는 계좌·카드 키워드로 자동 매칭돼요. 맞는 카드·계좌가 없으면 먼저 이 탭에서 추가해 주세요. 읽지 못한 행은 건너뜀 사유와 원본 값을 보여줘요.'],
      ['할부 완납 예정표', '할부 개월이 있는 거래로 회차·남은 금액·완납 예정 월을 계산해요.'],
      ['데이트통장', '계좌를 💙 데이트통장으로 지정하면 공유 PIN을 아는 상대와 같은 내역을 봐요.'],
    ] },
    { id: 'review', icon: '🔔', label: '확인함', title: '확인함 사용법', items: [
      ['개별 보기 · 묶어보기', '알림 자동입력과 명세서에서 확인이 필요한 거래가 모여요. 비슷한 알림이 2건 이상이면 묶어보기에서 한 묶음으로 정리해요.'],
      ['추천 일괄 정리 (미리보기 수정)', '추천 카테고리로 한 번에 저장해요. 누르기 전에 미리보기에서 건별로 카테고리와 계좌를 고칠 수 있어요.'],
      ['제외 — 패턴 자동 학습 · 서버 원천 차단', '필요 없는 알림은 제외를 누르면 같은 패턴을 기억해서 다음부터 숨겨요. 서버에도 수집 제외 규칙을 쌓아 원천 차단하고, 규칙은 수집 제외 규칙에서 볼 수 있어요.'],
      ['복구함', '제외하거나 삭제한 알림은 복구함에서 되돌릴 수 있어요.'],
      ['규칙 자동 학습', '카테고리를 지정해 확인 저장하면 같은 가맹점 자동 분류 규칙도 함께 쌓여요(규칙 자동 학습 체크).'],
    ] },
    { id: 'settings', icon: '⚙️', label: '설정', title: '설정 사용법', items: [
      ['카테고리 수정', '카테고리 관리에서 수정을 누르면 이름·아이콘·색상·구분을 바꿔요. 거래·규칙·예산도 새 카테고리로 함께 옮겨져요.'],
      ['카테고리 합치기', '2개 이상 고르고 합치면 거래와 규칙이 대상 카테고리로 옮겨진 뒤 원본이 지워져요. 새 이름으로 합치기도 돼요.'],
      ['자동 분류 규칙', '확인함에서 카테고리를 지정해 저장하면 같은 가맹점 규칙이 여기에 쌓이고, 다음 알림부터 자동으로 분류돼요.'],
      ['Supabase 동기화', '예산·카드 실적 설정·실적 제외·고정 템플릿을 폰과 PC에서 같은 값으로 써요. 처음 한 번만 Supabase SQL Editor에서 supabase/user_prefs_sync.sql을 실행하면 돼요. 안 했으면 이 기기에만 저장돼요.'],
      ['백업', '이 기기에 저장된 설정 카드에서 JSON 설정 백업으로 내보내고, 기기를 바꿀 때 JSON 설정 복원으로 되돌려요.'],
    ] },
  ];
  function helpListHTML(items) {
    return `<ul class="help-list">${(items || []).map(it => `<li><b>${esc(it[0])}</b>${esc(it[1])}</li>`).join('')}</ul>`;
  }
  function helpModalHTML(m) {
    const cur = HELP_TABS.find(t => t.id === (m && m.tab)) || HELP_TABS[0];
    const others = HELP_TABS.filter(t => t.id !== cur.id);
    const onCur = cur.id === safeTab(S.tab);
    return `<div class="modal-backdrop" data-act="modal-backdrop">
      <div class="modal help-modal" role="dialog" aria-modal="true" aria-labelledby="help-title">
        <div class="modal-head"><h3 class="modal-title" id="help-title">도움말</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button></div>
        <div class="help-chips" role="tablist" aria-label="탭별 도움말">
          ${HELP_TABS.map(t => `<button type="button" class="help-chip ${t.id === cur.id ? 'on' : ''}" data-act="help-tab" data-tab="${t.id}" role="tab" aria-selected="${t.id === cur.id}">${t.icon} ${esc(t.label)}</button>`).join('')}
        </div>
        <div class="modal-body help-body">
          <section class="help-panel" data-help-panel="${cur.id}" role="tabpanel" aria-label="${esc(cur.label)} 도움말">
            <div class="help-panel-head"><span class="help-panel-ico" aria-hidden="true">${cur.icon}</span><div><b>${esc(cur.title)}</b><small>${onCur ? '지금 보고 있는 탭이에요' : '다른 탭 도움말이에요'}</small></div></div>
            ${helpListHTML(cur.items)}
          </section>
          <details class="help-all">
            <summary>다른 탭 도움말 펼쳐 보기 (${others.length})</summary>
            ${others.map(t => `<details class="help-acc" data-help-acc="${t.id}"><summary>${t.icon} ${esc(t.label)} — ${esc(t.title)}</summary>${helpListHTML(t.items)}</details>`).join('')}
          </details>
          <div class="help-foot">
            <button type="button" class="btn btn-sm" data-act="help-banner-restore">💡 가이드 배너 다시 보기</button>
            <button type="button" class="btn btn-primary btn-sm" data-act="modal-close">확인</button>
          </div>
        </div>
      </div>
    </div>`;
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
    S.offline = false;
    const saved = localStorage.getItem('ledger.token.v1');
    if (saved) {
      let s = null;
      try {
        s = await rpc('ledger_session', { p_token: saved });
      } catch (e) {
        // 세션 확인 중 네트워크 오류(오프라인) → 토큰은 유지하고 연결 안내 화면을 보여준다
        if (!(e instanceof AuthError)) { S.ready = true; S.offline = true; render(); return; }
      }
      if (s && s.ok && s.scope === 'owner') {
        try {
          S.token = saved;
          await loadAll();
          try { await pullPrefs(); } catch (e3) { }
          try { await pullIgnoreRules(); } catch (e4) { }
          S.ready = true; render();
          return;
        } catch (e2) {
          if (!(e2 instanceof AuthError)) { S.token = null; S.ready = true; S.offline = true; render(); return; }
        }
      }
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
    syncIgnoredReview(); // 차단 패턴과 일치하는 알림은 로컬 복구함에 보관하고 확인함에서 숨긴다
    S.trend = null;
    if (window.LedgerV20) LedgerV20.snapshotLoans(S.accounts, nowMonthKST());
    await Promise.all([loadMonth(), loadTrend()]);
  }
  async function loadMonth() {
    const { from, to } = monthRange(S.month);
    const r = await rpc('ledger_tx_list', { p_token: S.token, p_from: from, p_to: to });
    S.tx = (r.transactions || []).filter(t => !isIgnoredTx(t));
  }
  async function loadTrend() {
    const end = S.month;
    const start = addMonth(end, -5);
    const from = monthRange(start).from, to = monthRange(end).to;
    const months = []; for (let i = 0; i < 6; i++) months.push(addMonth(start, i));
    try {
      const r = await rpc('ledger_tx_list', { p_token: S.token, p_from: from, p_to: to });
      const list = (r.transactions || []).filter(t => !isIgnoredTx(t));
      const by = {}; months.forEach(m => { by[m] = { exp: 0, inc: 0 }; });
      for (const t of list) {
        if (!t || isTxCanceled(t) || t.type === 'transfer') continue;
        const m = dateKey(t.occurred_at).slice(0, 7);
        if (!by[m]) continue;
        if (t.type === 'expense') by[m].exp += num(t.amount);
        else if (t.type === 'income') by[m].inc += num(t.amount);
      }
      S.trend = {
        end,
        months: months.map(m => ({ month: m, exp: by[m].exp, inc: by[m].inc })),
        expTotal: sum(months.map(m => by[m].exp)), incTotal: sum(months.map(m => by[m].inc)),
        tx: list, // v20: 카테고리별 월 추이 → 가맹점 드릴다운용 (최근 6개월 원본)
        error: false,
      };
    } catch (e) {
      if (e instanceof AuthError) throw e;
      S.trend = {
        end, months: months.map(m => ({ month: m, exp: 0, inc: 0 })), expTotal: 0, incTotal: 0, tx: [], error: true,
      };
    }
  }

  /* ═══════════════ render: root ═══════════════ */
  function render() {
    const app = $('#app');
    if (!S.ready) { app.innerHTML = `<div class="loading"><div class="spinner"></div>불러오는 중…</div>`; return; }
    if (S.offline) { renderOffline(app); return; }
    if (!S.token) { renderAuth(app); renderModal(); return; }
    S.tab = safeTab(S.tab);
    app.innerHTML = shellHTML();
    const view = $('#view');
    if (S.tab === 'tx') view.innerHTML = txHTML();
    else if (S.tab === 'fixed') view.innerHTML = LedgerV20.fixedTabHTML({ installments: S.installments, accounts: S.accounts });
    else if (S.tab === 'goals') view.innerHTML = LedgerV20.goalsTabHTML();
    else if (S.tab === 'assets') view.innerHTML = assetsHTML();
    else if (S.tab === 'review') view.innerHTML = reviewHTML();
    else if (S.tab === 'settings') view.innerHTML = settingsHTML();
    else view.innerHTML = dashboardHTML();
    if (S.tab === 'tx') bindChipScroll();
    renderModal();
  }

  function shellHTML() {
    const rvN = rvVisible().length;
    const badge = rvN ? `<span class="badge">${rvN > 99 ? '99+' : rvN}</span>` : '';
    return `<div class="shell">
      <aside class="sidebar">
        <div class="brand"><span class="logo">💰</span><span>가계부</span></div>
        <nav class="nav">
          ${NAV.map(n => `<button class="nav-item ${S.tab === n.id ? 'active' : ''}" data-act="tab" data-tab="${n.id}"><span class="ico">${n.icon}</span><span class="grow">${n.label}</span>${n.id === 'review' ? badge : ''}</button>`).join('')}
          <button class="nav-item" data-act="open-import"><span class="ico">📥</span><span class="grow">명세서 가져오기</span></button>
          <button class="nav-item ${S.tab === 'settings' ? 'active' : ''}" data-act="tab" data-tab="settings"><span class="ico">⚙️</span><span class="grow">설정</span></button>
        </nav>
        <div class="sidebar-foot">
          <button class="btn btn-ghost btn-block btn-help" data-act="help-open" aria-label="도움말">? 도움말</button>
          <button class="btn btn-primary btn-block" data-act="open-tx-add">+ 거래 추가</button>
        </div>
      </aside>
      <div class="main">
        <header class="topbar">
          <div class="brand"><span class="logo">💰</span><span>가계부</span></div>
          <div class="topbar-actions">
            <button class="icon-btn" data-act="open-import" aria-label="명세서 가져오기">📥</button>
            <button class="icon-btn" data-act="tab" data-tab="settings" aria-label="설정">⚙️</button>
            <button class="icon-btn help-btn" data-act="help-open" aria-label="도움말" title="도움말">?</button>
            <button class="btn btn-primary btn-sm" data-act="open-tx-add">+ 거래</button>
          </div>
        </header>
        <main class="view" id="view"></main>
      </div>
      <nav class="bottomnav">
        ${NAV.map(n => `<button class="${S.tab === n.id ? 'active' : ''}" data-act="tab" data-tab="${n.id}"><span class="ico">${n.icon}</span><span>${n.short}</span>${n.id === 'review' && rvN ? `<span class="badge">${rvN > 99 ? '99+' : rvN}</span>` : ''}</button>`).join('')}
      </nav>
    </div>`;
  }

  /* ═══════════════ offline screen ═══════════════ */
  function renderOffline(app) {
    app.innerHTML = `<div class="auth-wrap"><div class="auth-card">
      <div class="auth-logo">📴</div><h1>오프라인 상태예요</h1>
      <p class="auth-sub">인터넷에 연결되면 다시 시도해 주세요.<br>가계부 앱 화면은 오프라인에서도 열려요.</p>
      <button class="btn btn-primary btn-block" data-act="retry-connection">다시 시도</button>
      <div class="auth-links">개인 PIN·세션은 그대로 유지돼요</div>
    </div></div>`;
    renderModal();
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
          <div class="setup-field"><label>공유 PIN (선택 · 4자 이상)</label><input class="input" id="setup-dpin" type="password" inputmode="numeric" autocomplete="new-password"></div>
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
        if (dpin && dpin.length < 4) { err.textContent = '공유 PIN은 4자 이상이어야 해요'; return; }
        try {
          const r = await rpc('ledger_setup', { p_owner_pin: pin, p_date_pin: dpin || null });
          if (!r.ok) { err.textContent = '설정에 실패했어요 (' + (r.error || '') + ')'; return; }
          localStorage.setItem('ledger.token.v1', r.token);
          S.token = r.token;
          try { await loadAll(); } catch (e) { err.textContent = e.message; return; }
          try { await pullPrefs(); } catch (e3) { }
          try { await pullIgnoreRules(); } catch (e4) { }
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
      ${S.status && S.status.ok ? '' : '<div class="auth-links">서버에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.</div>'}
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
          try { await pullPrefs(); } catch (e3) { }
          try { await pullIgnoreRules(); } catch (e4) { }
          S.loginBusy = false; render(); return;
        }
        S.loginErr = r.error === 'locked' ? lockedMsg(r.locked_until)
          : (r.error === 'wrong_pin' || r.error === 'auth') ? 'PIN이 맞지 않아요' : r.error === 'not_initialized' ? '아직 초기 설정이 필요해요' : '열 수 없어요';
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
  /* v26: 월 마감 잠금 버튼·배너 — 잠긴 달이면 읽기 전용임을 항상 눈에 띄게 표시 */
  function monthLockBtnHTML(m) {
    const on = isMonthLocked(m);
    return `<button type="button" class="btn btn-sm lock-btn ${on ? 'on' : ''}" data-act="month-lock-toggle" data-month="${esc(m)}" aria-pressed="${on ? 'true' : 'false'}">${on ? '🔒 마감됨 · 잠금 해제' : '이 달 마감 잠금'}</button>`;
  }
  function monthLockBarHTML(m) {
    const on = isMonthLocked(m);
    return `<div class="lock-bar ${on ? 'on' : ''}" id="month-lock-bar" data-locked="${on ? '1' : '0'}">
      <span class="lock-bar-txt">${on
      ? `🔒 <b>${esc(monthLabel(m))}(${esc(m)})</b>은 마감 잠금된 달이에요 · 거래 수정·삭제·추가·일괄 변경이 막혀 있어요`
      : `🔓 ${esc(monthLabel(m))}은 아직 마감 전이에요 · 마감하면 이 달 거래를 읽기 전용으로 막아 둬요`}</span>
      ${monthLockBtnHTML(m)}
    </div>`;
  }

  /* 유사 결제처 "아니요(숨기기)" 로컬 기억 (S 초기화 때도 불리므로 키는 함수 안에서 직접 사용) */
  function loadSimilarHidden() {
    try {
      const a = JSON.parse(localStorage.getItem('ledger.similarHidden.v1') || '[]');
      return Array.isArray(a) ? a.map(String) : [];
    } catch (e) { return []; }
  }
  function saveSimilarHidden() {
    try { localStorage.setItem('ledger.similarHidden.v1', JSON.stringify(S.similarHidden || [])); } catch (e) { }
  }

  /* 확인함 '규칙 자동 학습' 토글 — 기본 ON (localStorage에 기억) */
  function loadReviewAutoRule() {
    try { return localStorage.getItem('ledger.reviewAutoRule.v1') !== '0'; }
    catch (e) { return true; }
  }
  function saveReviewAutoRule() {
    try { localStorage.setItem('ledger.reviewAutoRule.v1', S.reviewAutoRule ? '1' : '0'); } catch (e) { }
  }

  /* ═══════════════ 확인함 알림 묶기 · 제외 · 복구함 · 서버 차단 규칙 ═══════════════
     - 로컬 저장: `ledger.reviewIgnore.v1` (기존 ledger.prefs.v1 · user_prefs_sync 구조는 건드리지 않는다)
     - 서버 SQL(supabase/review_ignore_sync.sql)이 적용돼 있으면 차단 패턴을 ledger_ignore_rule_* RPC 로 동기화하고,
       미적용(404/PGRST202)이면 콘솔 오류 없이 조용히 '로컬만 적용'으로 동작한다. */
  function rvIgnoreKey() { return 'ledger.reviewIgnore.v1'; }
  function rvIdNew(prefix) { return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function loadReviewIgnore() {
    let raw = null;
    try { raw = JSON.parse(localStorage.getItem(rvIgnoreKey()) || 'null'); } catch (e) { raw = null; }
    const st = { v: 1, patterns: [], items: [], allowIds: [], lastPrunedAt: '', lastPrunedCount: 0 };
    if (raw && typeof raw === 'object') {
      if (Array.isArray(raw.patterns)) {
        for (const p of raw.patterns) {
          const text = String((p && p.text) || '').trim().slice(0, 60);
          if (!text) continue;
          if (st.patterns.some(x => x.text.toLowerCase() === text.toLowerCase())) continue;
          st.patterns.push({ id: String((p && p.id) || rvIdNew('pat_')), text, at: String((p && p.at) || ''), serverId: (p && p.serverId) ? String(p.serverId) : null });
        }
      }
      if (Array.isArray(raw.items)) {
        for (const it of raw.items) {
          if (!it || it.id == null) continue;
          const snap = (it.snapshot && typeof it.snapshot === 'object') ? it.snapshot : {};
          st.items.push({
            id: String(it.id),
            snapshot: {
              id: snap.id != null ? snap.id : it.id, merchant: String(snap.merchant || ''), amount: num(snap.amount),
              occurred_at: String(snap.occurred_at || ''), type: String(snap.type || 'expense'),
              memo: String(snap.memo || ''), raw_text: String(snap.raw_text || ''),
              account_id: snap.account_id || '', category_id: snap.category_id || null,
            },
            reason: it.reason === 'pattern' ? 'pattern' : 'manual',
            pattern: String(it.pattern || ''),
            at: String(it.at || ''),
          });
        }
      }
      if (Array.isArray(raw.allowIds)) st.allowIds = Array.from(new Set(raw.allowIds.map(String).filter(Boolean)));
      st.lastPrunedAt = String(raw.lastPrunedAt || '');
      st.lastPrunedCount = num(raw.lastPrunedCount);
    }
    // 30일 지난 임시 보관 기록은 자동 정리
    const cutoff = Date.now() - 30 * 86400000;
    const kept = st.items.filter(it => { const ts = Date.parse(it.at || ''); return !isFinite(ts) || ts >= cutoff; });
    const pruned = st.items.length - kept.length;
    if (pruned > 0) {
      st.items = kept; st.lastPrunedAt = new Date().toISOString(); st.lastPrunedCount = pruned;
      try { localStorage.setItem(rvIgnoreKey(), JSON.stringify(st)); } catch (e) { }
    }
    return st;
  }
  function saveReviewIgnore() {
    try { localStorage.setItem(rvIgnoreKey(), JSON.stringify(S.rvIgnore)); } catch (e) { }
  }
  function loadRvView() {
    try { return localStorage.getItem('ledger.rvView.v1') === 'group' ? 'group' : 'each'; } catch (e) { return 'each'; }
  }
  function saveRvView() {
    try { localStorage.setItem('ledger.rvView.v1', S.rvView === 'group' ? 'group' : 'each'); } catch (e) { }
  }
  function reviewSnapshot(t) {
    return {
      id: t.id, merchant: String(t.merchant || ''), amount: num(t.amount), occurred_at: String(t.occurred_at || ''),
      type: String(t.type || 'expense'), memo: String(t.memo || ''), raw_text: String(t.raw_text || ''),
      account_id: t.account_id || '', category_id: t.category_id || null,
    };
  }
  function isTrashRecord(id) { return (S.rvIgnore.items || []).some(x => String(x.id) === String(id)); }
  function patternMatchOf(t) {
    if (!t) return null;
    const hay = [t.merchant, t.raw_text, t.memo].filter(Boolean).join(' ').toLowerCase();
    if (!hay) return null;
    for (const p of (S.rvIgnore.patterns || [])) {
      const needle = String(p.text || '').trim().toLowerCase();
      if (needle && hay.includes(needle)) return p;
    }
    return null;
  }
  // 확인함 표시 여부: 임시 보관(복구함) id 이거나 차단 패턴과 일치하면 숨김. 복구(단일 예외)한 id 는 allowIds 로 다시 보이게.
  function isReviewIgnored(t) {
    if (!t) return false;
    const id = String(t.id);
    if ((S.rvIgnore.allowIds || []).map(String).includes(id)) return false;
    if (isTrashRecord(id)) return true;
    return !!patternMatchOf(t);
  }
  function rvVisible() { return (S.review || []).filter(t => !isReviewIgnored(t)); }
  // ledger_tx_list 에 확인함 거래가 함께 내려오는 경우 대비 — 제외한 알림 id 는 일반 거래 집계에서도 뺀다
  function isIgnoredTx(t) { return !!t && t.id != null && isTrashRecord(t.id); }
  function makeTrashRecord(t, reason, pattern) {
    return { id: String(t.id), snapshot: reviewSnapshot(t), reason: reason === 'pattern' ? 'pattern' : 'manual', pattern: String(pattern || ''), at: new Date().toISOString() };
  }
  // 서버 확인함 목록(S.review)을 받은 뒤: 차단 패턴과 일치하는데 아직 복구함에 없는 알림은 자동으로 복구함에 보관(숨김 유지)
  function syncIgnoredReview() {
    const st = S.rvIgnore; if (!st) return 0;
    const have = new Set((st.items || []).map(x => String(x.id)));
    const allow = new Set((st.allowIds || []).map(String));
    let added = 0;
    for (const t of (S.review || [])) {
      const id = String(t.id);
      if (have.has(id) || allow.has(id)) continue;
      const pat = patternMatchOf(t);
      if (!pat) continue;
      st.items.push(makeTrashRecord(t, 'pattern', pat.text));
      have.add(id); added++;
    }
    if (added) saveReviewIgnore();
    return added;
  }
  function addIgnorePatternLocal(text) {
    const clean = String(text || '').trim().slice(0, 60);
    if (!clean) return null;
    const st = S.rvIgnore;
    const low = clean.toLowerCase();
    let p = st.patterns.find(x => String(x.text || '').toLowerCase() === low);
    if (p) return p;
    p = { id: rvIdNew('pat_'), text: clean, at: new Date().toISOString(), serverId: null };
    st.patterns.push(p);
    return p;
  }

  /* ── 서버 차단 규칙 동기화 (ledger_ignore_rules_get / add / delete · SQL 미적용 시 조용히 로컬 폴백) ── */
  function ignoreSyncBadgeHTML() {
    const av = S.rvIgnoreSync && S.rvIgnoreSync.available;
    if (av === true) return '<span class="sync-badge cloud rv-sync-badge">☁️ 서버 자동 차단 연동됨</span>';
    if (av === false) return '<span class="sync-badge local rv-sync-badge">📱 로컬만 적용 (SQL 미적용)</span>';
    return '<span class="sync-badge local rv-sync-badge">📱 로컬만 적용 (확인 전)</span>';
  }
  function ignoreSyncSlotHTML() { return `<span class="rv-sync-slot">${ignoreSyncBadgeHTML()}</span>`; }
  function refreshIgnoreSyncSlots() {
    $$('.rv-sync-slot').forEach(el => { el.innerHTML = ignoreSyncBadgeHTML(); });
  }
  function setIgnoreSyncLocal() { S.rvIgnoreSync.available = false; S.rvIgnoreSync.state = 'local'; }
  function mergeServerIgnoreRules(rules) {
    const st = S.rvIgnore; let changed = false;
    for (const r of (rules || [])) {
      const text = String((r && r.pattern) || '').trim().slice(0, 60);
      if (!text) continue;
      const sid = (r && r.id != null) ? String(r.id) : '';
      const low = text.toLowerCase();
      const found = st.patterns.find(p => String(p.text || '').trim().toLowerCase() === low);
      if (found) {
        if (sid && found.serverId !== sid) { found.serverId = sid; changed = true; }
      } else {
        st.patterns.push({ id: sid ? 'pat_srv_' + sid : rvIdNew('pat_'), text, at: String((r && r.created_at) || new Date().toISOString()), serverId: sid || null });
        changed = true;
      }
    }
    return changed;
  }
  async function addIgnoreRuleRemote(p) {
    if (!S.token || !p || !String(p.text || '').trim()) return false;
    if (S.rvIgnoreSync.available === false) return false;
    try {
      const r = await rpc('ledger_ignore_rule_add', { p_token: S.token, p_pattern: p.text });
      if (r && r.ok) {
        S.rvIgnoreSync.available = true; S.rvIgnoreSync.state = 'cloud'; S.rvIgnoreSync.lastAt = new Date().toISOString();
        const rid = (r.rule && r.rule.id != null) ? String(r.rule.id) : '';
        if (rid && p.serverId !== rid) { p.serverId = rid; saveReviewIgnore(); }
        refreshIgnoreSyncSlots();
        return true;
      }
      if (r && r.ok === false && r.error === 'auth') { setIgnoreSyncLocal(); refreshIgnoreSyncSlots(); }
    } catch (e) {
      if (isMissingRpcError(e)) { setIgnoreSyncLocal(); refreshIgnoreSyncSlots(); }
    }
    return false;
  }
  async function deleteIgnoreRuleRemote(p) {
    if (!S.token || !p || !p.serverId) return false;
    if (S.rvIgnoreSync.available === false) return false;
    try {
      const r = await rpc('ledger_ignore_rule_delete', { p_token: S.token, p_id: p.serverId });
      if (r && r.ok) return true;
    } catch (e) {
      if (isMissingRpcError(e)) { setIgnoreSyncLocal(); refreshIgnoreSyncSlots(); }
    }
    return false;
  }
  // 로그인 직후·확인함을 열 때: 서버 규칙을 받아 로컬 패턴과 병합(중복 제거) → 아직 서버에 없는 로컬 패턴은 올려 둔다
  async function pullIgnoreRules() {
    if (!S.token) return false;
    try {
      const r = await rpc('ledger_ignore_rules_get', { p_token: S.token });
      if (!r || r.ok === false) {
        setIgnoreSyncLocal(); refreshIgnoreSyncSlots();
        return false;
      }
      S.rvIgnoreSync.available = true; S.rvIgnoreSync.state = 'cloud'; S.rvIgnoreSync.lastAt = new Date().toISOString();
      const changed = mergeServerIgnoreRules(Array.isArray(r.rules) ? r.rules : []);
      if (changed) saveReviewIgnore();
      const addedTrash = syncIgnoredReview();
      refreshIgnoreSyncSlots();
      for (const p of (S.rvIgnore.patterns || []).filter(x => !x.serverId).slice(0, 20)) {
        await addIgnoreRuleRemote(p);
      }
      if ((changed || addedTrash) && S.ready && S.token && S.tab === 'review') {
        if (S.modal) renderModal(); else render();
      }
      return true;
    } catch (e) {
      if (isMissingRpcError(e)) setIgnoreSyncLocal();
      refreshIgnoreSyncSlots();
      return false;
    }
  }

  /* ── 비슷한 알림 자동 묶기 ── */
  function stripReviewNoise(s) {
    return String(s || '')
      .replace(/\[\s*web\s*발신\s*\]|\[\s*국제발신\s*\]|\[\s*ad\s*\]/gi, ' ')
      .replace(/주식회사|\(주\)|㈜|유한회사/g, ' ')
      .replace(/승인취소|승인완료|승인|취소|일시불|할부|결제완료|결제|알림/g, ' ')
      .replace(/\d{2,4}\s*[년.\/-]\s*\d{1,2}\s*[월.\/-]\s*\d{1,2}\s*일?/g, ' ')
      .replace(/\d{1,2}\s*[월.\/-]\s*\d{1,2}\s*일?/g, ' ')
      .replace(/\d{1,2}\s*:\s*\d{2}(\s*:\s*\d{2})?/g, ' ')
      .replace(/\d[\d,]*(?:\.\d+)?\s*원?/g, ' ')
      .replace(/[^가-힣a-zA-Z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }
  function reviewFirstToken(name) {
    const s = String(name || '').replace(/^(\[[^\]]*\]\s*)+/, '').trim();
    if (!s) return '';
    const toks = s.split(/\s+/).filter(Boolean).filter(x => !/^\[.*\]$/.test(x) && !/^(승인|취소|결제|알림|일시불|할부)$/.test(x));
    return (toks[0] || s).replace(/[,，]+$/g, '');
  }
  function reviewKeyFromRaw(raw) {
    const cleaned = stripReviewNoise(raw);
    if (!cleaned) return '';
    const toks = cleaned.split(' ').filter(Boolean);
    const pick = toks.find(x => x.length >= 2 && !/(카드|은행|체크|페이)$/.test(x) && !/^(승인|취소|결제|알림|web발신)$/.test(x));
    return pick || toks.find(x => x.length >= 2) || '';
  }
  function reviewGroupKey(t) {
    if (!t) return '';
    const mer = String(t.merchant || '').trim();
    if (mer) {
      const brand = stripReviewNoise(normalizeMerchantBrand(mer));
      if (brand.replace(/\s+/g, '').length >= 2) return brand;
      const c = stripReviewNoise(mer).split(' ').filter(Boolean).find(x => x.length >= 2);
      if (c) return c;
    }
    return reviewKeyFromRaw(t.raw_text);
  }
  function isGroupClassifiable(t) {
    return !!t && t.type !== 'transfer' && !isTxCanceled(t) && !!t.account_id && num(t.amount) > 0;
  }
  function buildReviewGroups(list) {
    const byKey = new Map();
    for (const t of (list || [])) {
      const k = reviewGroupKey(t);
      if (!k) continue;
      let g = byKey.get(k); if (!g) { g = { key: k, items: [] }; byKey.set(k, g); }
      g.items.push(t);
    }
    const groups = [], grouped = new Set();
    for (const g of byKey.values()) {
      if (g.items.length < 2) continue;
      const tally = new Map();
      for (const t of g.items) {
        const tok = reviewFirstToken(t.merchant) || String(t.merchant || '').trim();
        if (!tok) continue;
        const lk = tok.toLowerCase();
        const o = tally.get(lk) || { tok, n: 0 };
        o.n++; tally.set(lk, o);
      }
      const best = Array.from(tally.values()).sort((a, b) => b.n - a.n)[0];
      g.label = (best && best.tok) || g.key;
      g.total = sum(g.items.map(t => num(t.amount)));
      g.items.sort((a, b) => String(b.occurred_at || '').localeCompare(String(a.occurred_at || '')));
      g.valid = g.items.filter(isGroupClassifiable);
      g.missingAccount = g.items.filter(t => !t.account_id && t.type !== 'transfer' && !isTxCanceled(t)).length;
      groups.push(g);
      g.items.forEach(t => grouped.add(String(t.id)));
    }
    const singles = (list || []).filter(t => !grouped.has(String(t.id)));
    groups.sort((a, b) => b.items.length - a.items.length || b.total - a.total);
    return { groups, singles };
  }
  function groupSuggestCat(g) {
    const tally = new Map();
    for (const t of (g.items || [])) {
      const c = reviewQuickCatOf(t);
      if (c) tally.set(c.id, (tally.get(c.id) || 0) + 1);
    }
    const best = Array.from(tally.entries()).sort((a, b) => b[1] - a[1])[0];
    if (best) { const c = S.cats.find(x => x.id === best[0]); if (c) return c; }
    const c2 = suggestCategory(g.label);
    return (c2 && S.cats.some(x => x.id === c2.id)) ? c2 : null;
  }
  async function classifyReviewGroup(key, catId) {
    if (S.rvBusy) return;
    const { groups } = buildReviewGroups(rvVisible());
    const g = groups.find(x => x.key === key);
    const cat = S.cats.find(c => c.id === catId);
    if (!g || !cat) return;
    const sel = S.rvGroupSel[key] || null;
    const picked = g.items.filter(t => !sel || sel[String(t.id)] !== false);
    const valid = picked.filter(isGroupClassifiable);
    const skipped = picked.length - valid.length;
    if (!valid.length) {
      toast(skipped ? `계좌·금액이 비어 있는 ${skipped}건은 바로 분류할 수 없어요. 펼쳐서 카드에서 먼저 선택해 주세요` : '선택한 알림이 없어요', true);
      return;
    }
    S.rvBusy = true;
    let ok = 0, fail = 0;
    const done = []; const ruleMers = new Set();
    try {
      for (const t of valid) {
        try {
          const r = await rpc('ledger_tx_update', { p_token: S.token, p_id: t.id, p_tx: { category_id: catId, needs_review: false } });
          if (r && r.ok !== false) {
            t.category_id = catId; t.needs_review = false; ok++; done.push(t);
            if (t.merchant) ruleMers.add(String(t.merchant).trim());
          } else fail++;
        } catch (e) { if (e instanceof AuthError) throw e; fail++; }
      }
      if (S.reviewAutoRule) {
        for (const mer of ruleMers) {
          try { await learnMerchantRule(mer, catId); } catch (e) { if (e instanceof AuthError) throw e; }
        }
      }
    } finally { S.rvBusy = false; }
    const doneIds = new Set(done.map(t => String(t.id)));
    S.review = (S.review || []).filter(x => !doneIds.has(String(x.id)));
    delete S.rvGroupSel[key];
    await new Promise(res => setTimeout(res, 140));
    try { await loadAll(); } catch (e) { handleErr(e); }
    let msg = `${ok}건을 '${cat.name}'로 한 번에 정리했어요`;
    if (skipped) msg += ` · 건너뜀 ${skipped}건`;
    if (fail) msg += ` · ${fail}건 실패`;
    toast(msg, fail > 0);
    render();
  }
  function defaultExcludePattern(t) {
    const mer = String((t && t.merchant) || '').trim();
    const raw = String((t && t.raw_text) || '');
    const hay = (mer + ' ' + raw).trim();
    const brackets = hay.match(/\[[^\[\]]{1,16}\]/g) || [];
    const bracket = brackets.find(b => !/web\s*발신|국제발신/i.test(b));
    if (bracket) return bracket.slice(0, 40);
    const kw = hay.match(/광고|쿠폰|프로모션|이벤트|추천인|초대코드|응모|당첨/);
    if (kw) return kw[0];
    const m = mer.replace(/^(\[[^\]]*\]\s*)+/g, '').replace(/\s+/g, ' ').trim();
    if (m) return m.slice(0, 40);
    const r = raw.replace(/\[\s*web\s*발신\s*\]/gi, ' ').replace(/\d[\d,]*\s*원?/g, ' ').replace(/\s+/g, ' ').trim();
    return r.slice(0, 30) || '알림';
  }
  function defaultExcludePatternGroup(g) {
    const first = (g && g.items && g.items[0]) || {};
    const base = defaultExcludePattern(first);
    if (/^\[.*\]$/.test(base) || /광고|쿠폰|프로모션|이벤트|추천인|초대코드|응모|당첨/.test(base)) return base;
    return String((g && g.label) || base).trim().slice(0, 40) || base;
  }
  function kstDateTimeLabel(iso) {
    const ts = Date.parse(iso || '');
    if (!isFinite(ts)) return '-';
    const d = kstDate(iso);
    return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  }

  /* ── 확인함 묶어보기 카드 · 제외 시트 · 복구함 모달 ── */
  function reviewGroupItemHTML(g, t, checked) {
    const valid = isGroupClassifiable(t);
    const isChecked = valid && !!checked;
    const badges = [];
    if (isTxCanceled(t)) badges.push('<span class="mini-badge">취소</span>');
    if (t.type === 'transfer') badges.push('<span class="mini-badge">이체</span>');
    if (!t.account_id && t.type !== 'transfer') badges.push('<span class="mini-badge review">계좌 확인</span>');
    if (num(t.amount) <= 0) badges.push('<span class="mini-badge review">금액 확인</span>');
    return `<div class="rv-gitem" data-rv-item="${esc(t.id)}">
      <label class="rv-gcheck"><input type="checkbox" data-rv-group-check="${esc(g.key)}" data-id="${esc(t.id)}" ${isChecked ? 'checked' : ''} ${valid ? '' : 'disabled'} aria-label="${esc(t.merchant || '알림')} 선택"></label>
      <div class="rv-gmain">
        <div class="rv-gname"><span class="rv-gname-txt">${esc(t.merchant || '(가맹점 미확인)')}</span> ${badges.join(' ')}</div>
        <div class="rv-gmeta">${niceDate(dateKey(t.occurred_at))} ${timeKST(t.occurred_at)}</div>
      </div>
      <div class="rv-gamt">${won(t.amount)}</div>
      <button type="button" class="btn btn-sm btn-ghost rv-g-excl" data-act="rev-exclude" data-id="${esc(t.id)}">제외</button>
    </div>`;
  }
  function reviewGroupCardHTML(g) {
    const open = !!S.rvGroupOpen[g.key];
    const sel = S.rvGroupSel[g.key] || null;
    const rec = groupSuggestCat(g);
    const chips = [];
    if (g.valid.length) {
      if (rec) chips.push(`<button type="button" class="qcat-chip rec" data-act="rv-group-cat" data-key="${esc(g.key)}" data-cat="${esc(rec.id)}"><span class="qcat-star">추천</span>${esc((rec.icon ? rec.icon + ' ' : '') + rec.name)}</button>`);
      for (const c of recentExpenseCats(rec ? 4 : 5)) {
        if (rec && c.id === rec.id) continue;
        chips.push(`<button type="button" class="qcat-chip" data-act="rv-group-cat" data-key="${esc(g.key)}" data-cat="${esc(c.id)}">${esc((c.icon ? c.icon + ' ' : '') + c.name)}</button>`);
      }
    }
    const badN = g.items.length - g.valid.length;
    const meta = g.valid.length
      ? `${g.valid.length}건 일괄 분류 가능${badN ? ` · 계좌·금액 확인 ${badN}건` : ''}`
      : '계좌·금액을 확인해야 분류할 수 있어요';
    return `<div class="review-card rv-group" data-group-key="${esc(g.key)}">
      <button type="button" class="rv-group-head" data-act="rv-group-toggle" data-key="${esc(g.key)}" aria-expanded="${open}">
        <span class="rv-group-title"><span class="rv-group-name">${esc(g.label)}</span> <span class="mini-badge">${g.items.length}건</span></span>
        <span class="rv-group-side"><span class="rv-group-sum">${won(g.total)}</span><span class="rv-group-caret">${open ? '접기 ▴' : '펼치기 ▾'}</span></span>
      </button>
      ${open ? `<div class="rv-group-items">${g.items.map(t => reviewGroupItemHTML(g, t, !sel || sel[String(t.id)] !== false)).join('')}</div>` : ''}
      ${chips.length ? `<div class="review-quick rv-group-chips" aria-label="묶음 일괄 카테고리">${chips.join('')}</div>` : ''}
      <div class="rv-group-foot">
        <span class="rv-group-meta">${esc(meta)}</span>
        <button type="button" class="btn btn-sm btn-ghost rv-group-excl" data-act="rv-exclude-group" data-key="${esc(g.key)}">이 알림 제외</button>
      </div>
    </div>`;
  }
  function excludeModalHTML(m) {
    const learn = m.learn !== false;
    return `<div class="modal-backdrop" data-act="modal-backdrop">
      <div class="modal rv-excl-modal" role="dialog" aria-modal="true" aria-label="알림 제외" style="max-width:440px">
        <div class="modal-head"><h3 class="modal-title">알림 제외</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button></div>
        <div class="modal-body">
          <div class="rv-excl-target">${esc(m.label || '')}</div>
          <div class="field">
            <label for="rv-excl-pattern">차단 패턴 (키워드 · 가맹점명)</label>
            <input class="input" id="rv-excl-pattern" value="${esc(m.pattern || '')}" maxlength="60" placeholder="예: [광고], 쿠폰, 가맹점명" autocomplete="off">
            <p class="hint" style="margin-top:6px">가맹점명·알림 원문에 이 문구가 들어가면 확인함에서 숨겨요. 복구함에서 언제든 되돌릴 수 있어요.</p>
          </div>
          <label class="check rv-excl-learn"><input type="checkbox" id="rv-excl-learn" ${learn ? 'checked' : ''}> 앞으로 이 패턴이 들어간 알림은 자동 제외</label>
          <p class="hint" style="margin:8px 0 0">DB에서 바로 지우지는 않아요. ${ignoreSyncSlotHTML()}</p>
          <div class="modal-foot" style="margin-top:14px">
            <button type="button" class="btn" data-act="modal-close">취소</button>
            <span class="spacer"></span>
            <button type="button" class="btn btn-primary" data-act="rv-exclude-confirm">제외하기</button>
          </div>
        </div>
      </div>
    </div>`;
  }
  function rvTrashRowHTML(it) {
    const s = it.snapshot || {};
    const reason = it.reason === 'pattern' ? `패턴 "${it.pattern}" 자동 제외` : '수동 제외';
    return `<div class="rv-trash-row" data-trash-id="${esc(it.id)}">
      <div class="rv-trash-name"><b>${esc(s.merchant || '(가맹점 미확인)')}</b><span class="rv-trash-amt">${won(s.amount)}</span></div>
      <div class="rv-trash-meta">${s.occurred_at ? `${niceDate(dateKey(s.occurred_at))} ${timeKST(s.occurred_at)}` : '날짜 없음'} · ${esc(reason)} · 제외 ${esc(kstDateTimeLabel(it.at))}</div>
      <div class="rv-trash-actions">
        <button type="button" class="btn btn-sm btn-primary-soft" data-act="rv-restore" data-id="${esc(it.id)}">복구</button>
        <button type="button" class="btn btn-sm btn-danger" data-act="rv-purge" data-id="${esc(it.id)}">영구 삭제</button>
      </div>
    </div>`;
  }
  function rvTrashModalHTML() {
    const st = S.rvIgnore;
    const pats = st.patterns || [];
    const items = (st.items || []).slice().sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    const pruneNote = st.lastPrunedCount ? ` · 최근 자동 정리 ${st.lastPrunedCount}건 (${kstDateTimeLabel(st.lastPrunedAt)})` : '';
    return `<div class="modal-backdrop" data-act="modal-backdrop">
      <div class="modal rv-trash-modal" role="dialog" aria-modal="true" aria-label="제외한 알림 복구함" style="max-width:480px">
        <div class="modal-head"><h3 class="modal-title">제외한 알림 복구함</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button></div>
        <div class="modal-body">
          <div class="rv-trash-sec">
            <div class="rv-trash-sec-head"><b>수집 제외 규칙</b><span class="mini-badge">${pats.length}개</span><span class="rv-trash-sync">${ignoreSyncSlotHTML()}</span></div>
            ${pats.length ? `<div class="rv-pat-list">${pats.map(p => `<div class="rv-pat-row" data-pattern-id="${esc(p.id)}"><code class="rv-pat">${esc(p.text)}</code><button type="button" class="btn btn-sm btn-ghost rv-pat-del" data-act="rv-pattern-del" data-id="${esc(p.id)}">삭제</button></div>`).join('')}</div>
              <p class="hint">패턴을 삭제하면 그 패턴으로 숨긴 알림이 확인함으로 돌아와요.</p>`
              : '<p class="hint">자동 제외 패턴이 없어요. 알림 카드의 <b>제외</b>에서 패턴을 기억시킬 수 있어요.</p>'}
          </div>
          <div class="rv-trash-sec">
            <div class="rv-trash-sec-head"><b>임시 보관함</b><span class="mini-badge" id="rv-trash-count">${items.length}건</span>${items.length ? `<button type="button" class="btn btn-sm btn-danger rv-trash-clear" data-act="rv-trash-clear">전체 비우기</button>` : ''}</div>
            <p class="hint">확인함에서 제외한 알림을 DB에서 바로 지우지 않고 잠시 보관해요. 30일 지난 기록은 자동 정리돼요${esc(pruneNote)}.</p>
            ${items.length ? `<div class="rv-trash-list">${items.map(rvTrashRowHTML).join('')}</div>` : '<div class="empty" style="padding:18px">복구함이 비어 있어요</div>'}
          </div>
        </div>
      </div>
    </div>`;
  }
  function openExcludeModal(ids, pattern, label) {
    const clean = (ids || []).map(String).filter(Boolean);
    if (!clean.length) return;
    openModal({ type: 'exclude', ids: clean, pattern: pattern || '', label: label || '', learn: true });
  }
  async function confirmExcludeFromModal() {
    const m = S.modal;
    if (!m || m.type !== 'exclude') return;
    const pattern = String(($('#rv-excl-pattern') || {}).value || '').trim().slice(0, 60);
    const learnOn = !!(($('#rv-excl-learn') || {}).checked) && !!pattern;
    const targetIds = new Set((m.ids || []).map(String));
    const st = S.rvIgnore;
    let patObj = null;
    if (learnOn) patObj = addIgnorePatternLocal(pattern);
    const existing = new Set((st.items || []).map(x => String(x.id)));
    let excluded = 0, same = 0;
    const moved = [];
    for (const t of (S.review || [])) {
      const id = String(t.id);
      const isTarget = targetIds.has(id);
      const patMatch = learnOn ? !!patternMatchOf(t) : false;
      if (!isTarget && !patMatch) continue;
      if (existing.has(id)) continue;
      existing.add(id);
      st.allowIds = (st.allowIds || []).filter(x => x !== id);
      st.items.push(makeTrashRecord(t, patMatch ? 'pattern' : 'manual', patMatch ? patObj.text : ''));
      excluded++; if (!isTarget) same++;
      moved.push(id);
    }
    if (excluded) {
      saveReviewIgnore();
      const movedSet = new Set(moved);
      if (S.tx && S.tx.length) S.tx = S.tx.filter(t => !movedSet.has(String(t.id)));
      if (S.trend && Array.isArray(S.trend.tx)) S.trend.tx = S.trend.tx.filter(t => !movedSet.has(String(t.id)));
    }
    closeModal();
    render();
    if (!excluded) { toast('이미 제외된 알림이에요'); return; }
    let msg;
    if (same) msg = `같은 패턴 ${same}건도 같이 제외했어요`;
    else msg = learnOn ? `알림 ${excluded}건을 제외하고 '${patObj.text}' 패턴을 기억할게요` : `알림 ${excluded}건을 제외했어요`;
    toast(msg);
    if (learnOn && patObj) addIgnoreRuleRemote(patObj).catch(() => { });
  }
  function restoreTrashItem(id) {
    const st = S.rvIgnore;
    const sid = String(id);
    const rec = (st.items || []).find(x => String(x.id) === sid);
    if (!rec) return;
    st.items = st.items.filter(x => String(x.id) !== sid);
    const snap = rec.snapshot || {};
    // 패턴 자동 제외였다면 이 알림은 단일 예외(allowIds)로 둬서 다시 숨겨지지 않게 한다
    const pat = patternMatchOf(snap);
    if (pat && !(st.allowIds || []).map(String).includes(sid)) st.allowIds = (st.allowIds || []).concat([sid]);
    saveReviewIgnore();
    if (S.modal && S.modal.type === 'rvTrash') renderModal();
    render();
    toast(pat ? '확인함으로 되돌렸어요 · 이 알림은 패턴 자동 제외에서 예외로 둘게요' : '확인함으로 되돌렸어요');
  }
  async function purgeTrashItem(id) {
    const st = S.rvIgnore;
    const sid = String(id);
    const rec = (st.items || []).find(x => String(x.id) === sid);
    if (!rec) return;
    if (!confirm('이 알림을 영구 삭제할까요?\n되돌릴 수 없어요.')) return;
    let ok = false;
    const txId = (rec.snapshot && rec.snapshot.id != null) ? rec.snapshot.id : rec.id;
    try {
      const r = await rpc('ledger_tx_delete', { p_token: S.token, p_id: txId });
      ok = !!(r && r.ok !== false);
    } catch (e) { if (e instanceof AuthError) throw e; ok = false; }
    st.items = st.items.filter(x => String(x.id) !== sid);
    saveReviewIgnore();
    S.review = (S.review || []).filter(x => String(x.id) !== sid);
    S.tx = (S.tx || []).filter(x => String(x.id) !== sid);
    if (S.modal && S.modal.type === 'rvTrash') renderModal();
    render();
    toast(ok ? '영구 삭제했어요' : 'DB에서는 지우지 못해 이 기기 목록에서만 제거했어요', !ok);
  }
  async function clearTrashAll() {
    const st = S.rvIgnore;
    const items = (st.items || []).slice();
    if (!items.length) return;
    if (!confirm(`복구함의 ${items.length}건을 모두 영구 삭제할까요?\n되돌릴 수 없어요.`)) return;
    let ok = 0, fail = 0;
    const ids = new Set();
    for (const it of items) {
      ids.add(String(it.id));
      try {
        const txId = (it.snapshot && it.snapshot.id != null) ? it.snapshot.id : it.id;
        const r = await rpc('ledger_tx_delete', { p_token: S.token, p_id: txId });
        if (r && r.ok !== false) ok++; else fail++;
      } catch (e) { if (e instanceof AuthError) throw e; fail++; }
    }
    st.items = [];
    saveReviewIgnore();
    S.review = (S.review || []).filter(x => !ids.has(String(x.id)));
    S.tx = (S.tx || []).filter(x => !ids.has(String(x.id)));
    if (S.modal && S.modal.type === 'rvTrash') renderModal();
    render();
    toast(fail ? `${ok}건 영구 삭제 · ${fail}건은 이 기기 목록에서만 제거했어요` : `${ok}건을 영구 삭제했어요`, fail > 0);
  }
  async function deleteIgnorePatternById(patId) {
    const st = S.rvIgnore;
    const sid = String(patId);
    const p = (st.patterns || []).find(x => String(x.id) === sid);
    if (!p) return;
    st.patterns = st.patterns.filter(x => String(x.id) !== sid);
    // 이 패턴으로 숨긴(자동 제외) 보관 기록은 확인함으로 되돌린다
    const low = String(p.text || '').trim().toLowerCase();
    const isMine = it => it.reason === 'pattern' && String(it.pattern || '').trim().toLowerCase() === low;
    const back = (st.items || []).filter(isMine);
    st.items = (st.items || []).filter(it => !isMine(it));
    saveReviewIgnore();
    syncIgnoredReview(); // 다른 남은 패턴과도 맞으면 다시 보관
    if (S.modal && S.modal.type === 'rvTrash') renderModal();
    render();
    toast(back.length ? `패턴을 삭제했어요 · ${back.length}건을 확인함으로 되돌렸어요` : '패턴을 삭제했어요');
    deleteIgnoreRuleRemote(p).catch(() => { });
  }

  function txRowHTML(t) {
    const cx = isTxCanceled(t);
    return `<button class="tx-row ${cx ? 'canceled' : ''}" data-act="edit-tx" data-id="${t.id}">${txRowInnerHTML(t)}</button>`;
  }

  // 선택 관리 모드: 체크박스 + 같은 내용(클릭 시 수정 모달 대신 체크 토글)
  function txBulkRowHTML(t) {
    const cx = isTxCanceled(t), sel = !!S.bulkSel[t.id];
    return `<div class="tx-row bulk-row ${cx ? 'canceled' : ''} ${sel ? 'selected' : ''}" data-row-id="${t.id}">
      <label class="bulk-check"><input type="checkbox" data-bulk-tx="${t.id}" ${sel ? 'checked' : ''} aria-label="${esc(t.merchant || '거래')} 선택"></label>${txRowInnerHTML(t)}</div>`;
  }

  function txRowInnerHTML(t) {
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
    const cx = isTxCanceled(t);
    if (cx) badges.push('<span class="mini-badge">취소</span>');
    if (t.needs_review && !cx) badges.push('<span class="mini-badge review">확인 필요</span>');
    if (t.is_date_shared) badges.push('<span class="mini-badge date">💙 데이트</span>');
    if (isTxExcluded(t.id)) badges.push('<span class="mini-badge">실적 제외</span>');
    if (isTxLocked(t)) badges.push('<span class="mini-badge lock">🔒 잠김</span>');
    if (window.LedgerV20 && !cx) { const vb = LedgerV20.bizBadgeHTML(t); if (vb) badges.push(vb); }
    if (t.installment_months > 1 && t.type === 'expense') badges.push(`<span class="mini-badge inst">${t.installment_months}개월</span>`);
    return `<span class="tx-ico" style="${bg ? `background:${bg}` : ''}">${esc(icon)}</span>
      <span class="tx-main">
        <span class="tx-name">${esc(name)} ${badges.join(' ')}</span>
        <span class="tx-sub">${esc(subParts.filter(Boolean).join(' · '))}</span>
      </span>
      <span class="tx-amt ${t.type}">${sign}${won(t.amount)}</span>`;
  }

  function instRowHTML(i) {
    const info = installmentInfo(i);
    const total = info.total, months = info.months, paid = info.paid, remain = info.remainAmt, monthly = info.monthly, done = info.done;
    const pct = Math.min(100, Math.round(paid / Math.max(1, months) * 100));
    return `<div class="inst-row" style="padding:11px 0;border-top:1px solid var(--line)">
      <div style="display:flex;justify-content:space-between;gap:8px;align-items:baseline">
        <div style="font-weight:700;font-size:14px">${esc(i.merchant || '할부')} <span class="mini-badge inst">${paid}/${months}회차</span>${done ? ' <span class="mini-badge">완료</span>' : ''}</div>
        <div class="num" style="font-weight:800;font-size:14px">${won(remain)} 남음</div>
      </div>
      <div class="cat-bar" style="margin:7px 0 6px"><span style="width:${pct}%;background:var(--blue)"></span></div>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
        <span style="font-size:12px;color:var(--muted)">월 ${won(monthly)} · 총 ${won(total)}${i.account_name ? ` · ${esc(i.account_name)}` : ''}${done ? '' : ` · 완납 ${esc(payoffLabel(info.payoffMonth))}`}</span>
        ${done ? '' : `<button class="btn btn-sm" data-act="inst-pay" data-id="${i.id}">+1회차</button>`}
      </div>
    </div>`;
  }

  function computeStats() {
    const excludeBiz = !!(window.LedgerV20 && LedgerV20.excludeBizOn());
    const active = S.tx.filter(t => !isTxCanceled(t));
    const am = accMap();
    const live = S.accounts.filter(a => !a.archived);
    const liquid = live.filter(a => a.kind === 'bank' || a.kind === 'cash');
    const loans = live.filter(a => a.kind === 'loan');
    const liquidBalance = sum(liquid.map(a => a.balance));
    const nonAvailable = sum(live.map(a => a.non_available));
    const loanBalance = sum(loans.map(a => a.balance));
    const interestPayment = sum(loans.map(a => a.interest_payment));
    let income = 0, expense = 0, actualExpense = 0, bizExpense = 0, incomeCount = 0, netLiquid = 0;
    const catAmounts = new Map();
    const isLiq = a => a && (a.kind === 'bank' || a.kind === 'cash');
    const bizOf = t => !!(window.LedgerV20 && LedgerV20.isBiz(t));
    for (const t of active) {
      const amt = num(t.amount);
      if (t.type === 'income') { income += amt; incomeCount++; }
      if (t.type === 'expense') {
        actualExpense += amt;
        const biz = bizOf(t);
        if (biz) bizExpense += amt;
        if (!(excludeBiz && biz)) { expense += amt; const cid = t.category_id || '_none'; catAmounts.set(cid, (catAmounts.get(cid) || 0) + amt); }
      }
      const a = am[t.account_id], b = am[t.to_account_id];
      if (t.type === 'expense' && isLiq(a)) netLiquid -= amt;
      if (t.type === 'income' && isLiq(a)) netLiquid += amt;
      if (t.type === 'transfer') {
        if (isLiq(a)) netLiquid -= amt;
        if (isLiq(b)) netLiquid += amt;
      }
    }
    const prevBalance = liquidBalance - netLiquid;
    const expectedBalance = prevBalance + income - actualExpense;
    const usableMoney = expectedBalance - nonAvailable; // v20: 쓸 수 있는 돈 = 예상 잔액 − 비가용자금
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
      if (excludeBiz && bizOf(t)) continue;
      const day = Number(dateKey(t.occurred_at).slice(8, 10));
      const wi = Math.min(weekCount - 1, Math.floor((day - 1) / 7));
      weekAmts[wi] += num(t.amount);
      dayAmts[day - 1] += num(t.amount);
    }

    const instActive = S.installments.filter(i => num(i.remaining_amount) > 0);
    const instMonthly = sum(instActive.map(i => Math.round(num(i.total_amount) / Math.max(1, num(i.months)))));
    const instRemaining = sum(S.installments.map(i => i.remaining_amount));
    return {
      liquidBalance, nonAvailable, loanBalance, interestPayment, income, expense, actualExpense, bizExpense, incomeCount,
      prevBalance, expectedBalance, usableMoney, byCategory, weekAmts, dayAmts, instActive, instMonthly, instRemaining, loanCount: loans.length,
    };
  }

  /* ═══════════════ new feature render helpers ═══════════════ */
  function expenseCats() { return S.cats.filter(c => c.kind !== 'income'); }
  function catBudgets() { return S.prefs.categoryBudgets || {}; }
  function categoryBudgetInfo(amount, budget) {
    const pctRaw = budget > 0 ? amount / budget * 100 : 0;
    const state = pctRaw >= 100 ? 'over' : pctRaw >= 80 ? 'warn' : 'ok';
    return { pctRaw, pct: Math.round(pctRaw), state, remain: budget - amount };
  }
  function computeCatBudgets(byCategory) {
    const cb = catBudgets();
    const spent = {};
    for (const c of (byCategory || [])) spent[c.name] = num(c.amount);
    const rows = [];
    for (const [name, budget] of Object.entries(cb)) {
      const b = num(budget); if (!(b > 0)) continue;
      const info = categoryBudgetInfo(num(spent[name]), b);
      rows.push(Object.assign({ name, budget: b, amount: num(spent[name]), cat: S.cats.find(x => x.name === name) || null }, info));
    }
    rows.sort((a, b) => b.pctRaw - a.pctRaw);
    return { rows, overCount: rows.filter(r => r.state === 'over').length, warnCount: rows.filter(r => r.state === 'warn').length };
  }
  function catBudgetRowsHTML(cbs) {
    return `<div class="cb-list">${cbs.rows.map(r => {
      const cat = r.cat;
      return `<div class="cb-row ${r.state}" data-cb-name="${esc(r.name)}">
        <div class="cb-top">
          <span class="cb-name"><span class="cat-ico sm" style="background:${hexToSoft(cat ? cat.color : '#b0b8c1')}">${esc(cat ? (cat.icon || '📦') : '❓')}</span>${esc(r.name)}</span>
          <span class="cb-pct num ${r.state}">${r.pct}%</span>
        </div>
        <div class="cb-bar ${r.state}"><span style="width:${Math.min(100, Math.max(2, r.pctRaw))}%"></span></div>
        <div class="cb-foot"><span>${won(r.amount)} / 예산 ${won(r.budget)}</span><b class="${r.state}">${r.state === 'over' ? '초과 ' + won(Math.abs(r.remain)) : '남은 금액 ' + won(r.remain)}</b></div>
      </div>`;
    }).join('')}</div>`;
  }
  function catBudgetCardHTML(st) {
    const cbs = computeCatBudgets(st.byCategory);
    if (!cbs.rows.length) return '';
    return `<section class="card cat-budget-card" id="cat-budget-card">
      <div class="card-head"><h3 class="card-title">🎯 카테고리별 예산</h3><span class="head-badges">${cbs.overCount ? `<span class="over-badge">초과 ${cbs.overCount}개</span>` : ''}<button class="card-more" data-act="tab" data-tab="settings">카테고리 예산 설정 →</button></span></div>
      ${catBudgetRowsHTML(cbs)}
    </section>`;
  }
  function budgetCardHTML(st) {
    const expense = st.expense;
    const cbs = computeCatBudgets(st.byCategory);
    const overBadge = cbs.overCount ? `<span class="over-badge" id="cat-over-badge">초과 ${cbs.overCount}개</span>` : '';
    const b = num(S.prefs.budget);
    if (!b) {
      return `<section class="card budget-card">
        <div class="card-head"><h3 class="card-title">🎯 월 목표 예산</h3><span class="head-badges">${overBadge}</span></div>
        <div class="budget-empty"><span>아직 이번 달 예산을 정하지 않았어요.</span><button class="btn btn-sm btn-primary" data-act="tab" data-tab="settings">예산 설정하기</button></div>
      </section>`;
    }
    const cur = S.month === nowMonthKST();
    const expenseLbl = cur ? '이번 달 지출' : `${Number(S.month.slice(5))}월 지출`;
    const pctRaw = expense / b * 100;
    const pct = Math.round(pctRaw);
    const state = pctRaw >= 100 ? 'over' : pctRaw >= 80 ? 'warn' : 'ok';
    const remain = b - expense;
    const statusTxt = state === 'over' ? `예산 초과 ${won(Math.abs(remain))}` : `남은 금액 ${won(remain)}`;
    const icon = state === 'ok' ? '👍 ' : state === 'warn' ? '⚠️ ' : '🚨 ';
    const stateTxt = state === 'warn' ? '주의 · ' : '';
    return `<section class="card budget-card" id="budget-card-dash">
      <div class="card-head"><h3 class="card-title">🎯 월 목표 예산</h3><span class="head-badges">${overBadge}<button class="card-more" data-act="tab" data-tab="settings">예산 변경 →</button></span></div>
      <div class="budget-top">
        <div><span class="budget-k">${esc(expenseLbl)}</span><b class="num">${won(expense)}</b></div>
        <div class="budget-goal"><span class="budget-k">월 목표 예산</span><b class="num">${won(b)}</b></div>
        <span class="budget-pct ${state} num">${pct}%</span>
      </div>
      <div class="budget-bar ${state}" role="progressbar" aria-label="예산 진행률" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.min(100, Math.max(0, pct))}"><span style="width:${Math.min(100, Math.max(2, pctRaw))}%"></span></div>
      <div class="budget-foot ${state}"><b>${icon}${esc(stateTxt + statusTxt)}</b><span>${esc(monthLabel(S.month))} 기준 · 취소 거래 제외</span></div>
    </section>`;
  }

  function cardPrefs(a) {
    const cs = (S.prefs.cardSettings || {})[a.id] || {};
    const accTarget = num(a.performance_target) || num(a.monthly_target) || num(a.target_amount) || 0;
    const accPay = num(a.billing_day) || num(a.payment_day) || 0;
    const target = num(cs.target) || accTarget;
    const payDay = num(cs.payDay) || accPay;
    return { target, payDay, accPay, hasLocal: !!(num(cs.target) || num(cs.payDay)) };
  }
  function computeCardPerf() {
    const cards = S.accounts.filter(a => a.kind === 'card' && !a.archived);
    const expenses = S.tx.filter(t => !isTxCanceled(t) && t.type === 'expense');
    const rows = cards.map(a => {
      const list = expenses.filter(t => t.account_id === a.id);
      const perf = sum(list.filter(t => !isTxExcluded(t.id)).map(t => t.amount));
      const nextPay = sum(list.map(t => t.amount)); // 실적 제외 포함, 취소 자동 제외
      const cp = cardPrefs(a);
      const pctRaw = cp.target > 0 ? perf / cp.target * 100 : 0;
      return {
        acc: a, perf, nextPay, target: cp.target, payDay: cp.payDay, accPay: cp.accPay,
        pctRaw, pct: Math.round(pctRaw), achieved: cp.target > 0 && perf >= cp.target,
        remain: Math.max(0, cp.target - perf), dday: cp.payDay ? nextPayInfo(cp.payDay) : null,
      };
    });
    const totalPerf = sum(rows.map(r => r.perf));
    const totalTarget = sum(rows.map(r => r.target));
    const totalNext = sum(rows.map(r => r.nextPay));
    let nearest = null;
    for (const r of rows) if (r.dday && (!nearest || r.dday.diff < nearest.dday.diff)) nearest = r;
    return { rows, totalPerf, totalTarget, totalNext, totalPct: totalTarget > 0 ? Math.round(totalPerf / totalTarget * 100) : 0, nearest };
  }
  function perfRowHTML(r, compact) {
    const a = r.acc;
    const hasTarget = r.target > 0;
    const barPct = hasTarget ? Math.min(100, Math.max(2, r.pctRaw)) : 0;
    const barCls = r.achieved ? 'done' : (r.pctRaw >= 80 ? 'near' : '');
    const targetTxt = hasTarget ? won(r.target) : '미설정';
    const remainTxt = !hasTarget ? '목표 실적을 정하면 달성률을 보여드려요' : (r.achieved ? '🎉 달성!' : `남은 금액 ${won(r.remain)}`);
    const ddayCls = r.dday ? (r.dday.diff === 0 ? 'today' : (r.dday.diff <= 3 ? 'soon' : '')) : '';
    const payTxt = r.dday ? `결제일 ${r.payDay}일 · <b class="dday ${ddayCls}">${ddayLabel(r.dday)}</b>` : '결제일 미설정';
    return `<div class="perf-row" data-card-id="${esc(a.id)}">
      <div class="perf-top">
        <div class="perf-name"><span class="acc-dot" style="background:${esc(a.color || '#3182f6')}"></span><span>${esc(a.name)}</span></div>
        <span class="perf-pay">${payTxt}</span>
      </div>
      <div class="perf-line">
        <span class="perf-k">실적</span><b class="num">${won(r.perf)}</b><span class="perf-sl">/ 목표 ${targetTxt}</span>
        <span class="perf-pct ${barCls} num">${hasTarget ? r.pct + '%' : '—'}</span>
      </div>
      <div class="perf-bar ${barCls}"><span style="width:${barPct}%"></span></div>
      <div class="perf-foot">
        <span class="perf-remain ${r.achieved ? 'done' : ''}">${remainTxt}</span>
        <span class="perf-next">다음 달 결제 예정 <b class="num">${won(r.nextPay)}</b></span>
        ${compact ? '' : `<button class="btn btn-sm btn-ghost perf-edit" data-act="edit-card-pref" data-id="${esc(a.id)}">목표·결제일 설정</button>`}
      </div>
    </div>`;
  }
  function cardPerfSectionHTML() {
    const cp = computeCardPerf();
    if (!cp.rows.length) return '';
    return `<section class="card perf-card" id="card-perf">
      <div class="card-head"><h3 class="card-title">💳 카드 실적·결제 예정</h3><span class="card-more">${esc(monthLabel(S.month))} · 취소 제외</span></div>
      <div class="perf-summary">
        <div><span>전체 실적</span><b class="num">${won(cp.totalPerf)}</b></div>
        <div><span>전체 목표</span><b class="num">${cp.totalTarget > 0 ? won(cp.totalTarget) : '미설정'}</b></div>
        <div><span>전체 달성률</span><b class="num">${cp.totalTarget > 0 ? cp.totalPct + '%' : '—'}</b></div>
        <div><span>다음 달 결제 예정 합계</span><b class="num">${won(cp.totalNext)}</b></div>
      </div>
      <div class="perf-list">${cp.rows.map(r => perfRowHTML(r, false)).join('')}</div>
      <p class="hint" style="margin-top:12px">실적은 ${esc(monthLabel(S.month))} 카드 지출에서 취소 거래와 '실적 제외' 거래를 뺀 금액이에요. 다음 달 결제 예정액에는 실적 제외 거래도 포함돼요. 목표 실적·결제일 보완값은 이 기기(localStorage)에 저장돼요.</p>
    </section>`;
  }
  function cardSummaryHTML() {
    const cp = computeCardPerf();
    if (!cp.rows.length) return '';
    return `<section class="card perf-card" id="card-summary">
      <div class="card-head"><h3 class="card-title">💳 카드 실적·결제 예정</h3><button class="card-more" data-act="tab" data-tab="assets">자산·대출에서 보기 →</button></div>
      <div class="perf-summary mini">
        <div><span>전체 실적 / 목표</span><b class="num">${won(cp.totalPerf)}${cp.totalTarget > 0 ? ` <small>/ ${won(cp.totalTarget)} · ${cp.totalPct}%</small>` : ' <small>· 목표 미설정</small>'}</b></div>
        <div><span>다음 달 결제 예정 합계</span><b class="num">${won(cp.totalNext)}</b></div>
      </div>
      <div class="perf-list">${cp.rows.map(r => perfRowHTML(r, true)).join('')}</div>
    </section>`;
  }

  function ymShort(m) { return m.slice(2, 4) + '.' + Number(m.slice(5)); }
  function trendCardHTML() {
    const tr = S.trend;
    let body;
    if (!tr) {
      body = `<div class="empty" style="padding:26px 10px">6개월 추이를 불러오는 중…</div>`;
    } else if (tr.error) {
      body = `<div class="empty" style="padding:26px 10px">추이를 불러오지 못했어요 <button class="btn btn-sm" data-act="trend-retry" style="margin-left:6px">다시 시도</button></div>`;
    } else {
      const max = Math.max(1, ...tr.months.map(m => Math.max(m.exp, m.inc)));
      const curM = nowMonthKST();
      body = `<div class="trend-legend"><span><i class="dot exp"></i>지출</span><span><i class="dot inc"></i>수입</span><span class="trend-unit">단위: 만원</span></div>
      <div class="trend-chart" role="img" aria-label="최근 6개월 지출·수입 추이">
        ${tr.months.map(m => {
        const eh = m.exp > 0 ? Math.max(5, Math.round(m.exp / max * 100)) : 0;
        const ih = m.inc > 0 ? Math.max(5, Math.round(m.inc / max * 100)) : 0;
        const isCur = m.month === S.month;
        const tag = isCur ? (m.month === curM ? '이번 달' : '선택 달') : '';
        return `<div class="trend-col ${isCur ? 'cur' : ''}" data-month="${m.month}" title="${esc(monthLabel(m.month))} 지출 ${won(m.exp)} · 수입 ${won(m.inc)}">
            <div class="trend-bars">
              <div class="trend-b"><span class="tv">${m.exp ? esc(shortTrend(m.exp)) : '0'}</span><div class="trk"><i class="exp ${m.exp ? '' : 'zero'}" style="height:${eh}%"></i></div></div>
              <div class="trend-b"><span class="tv">${m.inc ? esc(shortTrend(m.inc)) : '0'}</span><div class="trk"><i class="inc ${m.inc ? '' : 'zero'}" style="height:${ih}%"></i></div></div>
            </div>
            <span class="trend-m">${Number(m.month.slice(5))}월${tag ? `<em>${tag}</em>` : ''}</span>
          </div>`;
      }).join('')}
      </div>
      <div class="trend-foot"><span>6개월 지출 <b class="num">${won(tr.expTotal)}</b></span><span>6개월 수입 <b class="num">${won(tr.incTotal)}</b></span></div>`;
    }
    const range = tr && tr.months && tr.months.length ? `${ymShort(tr.months[0].month)} ~ ${ymShort(tr.months[5].month)}` : '';
    const v20ct = (tr && !tr.error && tr.tx && window.LedgerV20) ? LedgerV20.catTrendHTML(tr.tx, S.month, catMap()) : '';
    return `<section class="card trend-card" id="trend-card">
      <div class="card-head"><h3 class="card-title">📈 최근 6개월 지출·수입</h3><span class="card-more">${esc(range)}</span></div>
      ${body}
      ${v20ct}
    </section>`;
  }

  function isTplDone(id, month) {
    const arr = S.prefs.tplDone[id];
    return Array.isArray(arr) && arr.includes(month);
  }
  function markTplDone(id, month) {
    const arr = Array.isArray(S.prefs.tplDone[id]) ? S.prefs.tplDone[id] : [];
    if (!arr.includes(month)) arr.push(month);
    S.prefs.tplDone[id] = arr;
    savePrefs();
  }
  function tplById(id) { return S.prefs.templates.find(t => t.id === id); }
  function templateRowHTML(t, opts) {
    const month = nowMonthKST();
    const done = isTplDone(t.id, month);
    const cm = catMap(), am = accMap();
    const cat = cm[t.categoryId], acc = am[t.accountId];
    const accOk = !!(acc && !acc.archived);
    const typeLbl = t.type === 'income' ? '수입' : '지출';
    return `<div class="tpl-row" data-tpl-id="${esc(t.id)}">
      <div class="tpl-main">
        <div class="tpl-title"><span class="mini-badge ${t.type === 'income' ? 'date' : ''}">${typeLbl}</span> <b>${esc(t.name)}</b> <span class="tpl-amt num">${won(t.amount)}</span></div>
        <div class="tpl-sub">매월 ${t.day}일${cat ? ` · ${esc((cat.icon ? cat.icon + ' ' : '') + cat.name)}` : ' · 미분류'} · ${acc ? esc(acc.name) + (acc.archived ? ' (보관됨)' : '') : '계좌 미지정'}${t.memo ? ` · ${esc(t.memo)}` : ''}</div>
      </div>
      <div class="tpl-actions">
        ${done ? `<span class="mini-badge done" data-tpl-done="1">✓ 등록됨</span>` : `<button class="btn btn-sm btn-primary" data-act="tpl-reg-one" data-id="${esc(t.id)}" ${accOk ? '' : 'disabled'}>이번 달 등록</button>`}
        <button class="icon-btn" data-act="tpl-edit" data-id="${esc(t.id)}" aria-label="템플릿 수정">✏️</button>
        <button class="icon-btn" data-act="tpl-del" data-id="${esc(t.id)}" aria-label="템플릿 삭제">🗑️</button>
      </div>
    </div>`;
  }
  function templatesCardHTML() {
    const month = nowMonthKST();
    const list = S.prefs.templates;
    const pending = list.filter(t => !isTplDone(t.id, month));
    return `<section class="card" id="tpl-card">
      <div class="card-head"><h3 class="card-title">🔁 고정 지출·수입 템플릿</h3><span class="card-more">${list.length}개</span></div>
      <p class="hint">월세·구독료·급여처럼 매달 반복되는 거래를 저장해 두고 <b>이번 달 등록</b> 버튼 한 번으로 실제 거래에 추가해요. 템플릿과 등록 기록은 이 기기(localStorage)에만 저장돼요.</p>
      <div class="tpl-toolbar">
        <button class="btn btn-sm" data-act="tpl-add">+ 템플릿 추가</button>
        <button class="btn btn-sm btn-primary" data-act="tpl-reg-all" ${pending.length ? '' : 'disabled'}>미등록 전체 이번 달 등록 (${pending.length}건)</button>
      </div>
      ${list.length ? `<div class="tpl-list">${list.map(t => templateRowHTML(t, { inModal: false })).join('')}</div>` : `<div class="empty" style="padding:22px 10px">아직 고정 템플릿이 없어요.<div style="margin-top:4px;font-size:12.5px">월세·구독료·급여를 템플릿으로 저장해 보세요.</div></div>`}
    </section>`;
  }
  function dashboardTemplatesHTML() {
    const month = nowMonthKST();
    const list = S.prefs.templates;
    if (!list.length) {
      return `<section class="card" id="dash-tpl-card">
        <div class="card-head"><h3 class="card-title">🔁 고정 지출·수입</h3><button class="card-more" data-act="tpl-list">템플릿 추가 →</button></div>
        <div class="empty" style="padding:14px 8px;font-size:13px">월세·구독료·급여를 템플릿으로 저장하고 한 번에 등록해 보세요.</div>
      </section>`;
    }
    const pending = list.filter(t => !isTplDone(t.id, month));
    return `<section class="card" id="dash-tpl-card">
      <div class="card-head"><h3 class="card-title">🔁 고정 지출·수입</h3><button class="card-more" data-act="tpl-list">관리 →</button></div>
      <div class="tpl-list compact">${list.map(t => templateRowHTML(t, { inModal: false })).join('')}</div>
      ${pending.length ? `<button class="btn btn-sm btn-block" data-act="tpl-reg-all" style="margin-top:10px">미등록 전체 이번 달 등록 (${pending.length}건)</button>` : `<p class="hint" style="margin-top:8px">이번 달 템플릿은 모두 등록됐어요.</p>`}
    </section>`;
  }

  function installGuideHTML() {
    if (isStandalone()) {
      return `<div class="install-box done"><b>✅ 홈 화면 앱으로 실행 중이에요</b><p>가계부가 앱처럼 전체 화면으로 열리고 있어요.</p></div>`;
    }
    if (!installAvailable()) {
      return `<div class="install-box"><div class="install-txt"><b>📱 홈 화면에 추가하는 방법</b>
        <p>Android Chrome: 주소창 오른쪽 메뉴 ⋮ → <b>홈 화면에 추가</b> 또는 <b>앱 설치</b><br>iPhone Safari: 공유 버튼(□↑) → <b>홈 화면에 추가</b></p></div>
      </div>`;
    }
    if (deferredInstall) {
      return `<div class="install-box active">
        <div class="install-txt"><b>📱 가계부를 홈 화면에 추가</b><p>앱처럼 전체 화면으로 열리고, 오프라인에서도 바로 열 수 있어요.</p></div>
        <div class="install-actions"><button class="btn btn-sm btn-primary" data-act="pwa-install">홈 화면에 추가</button><button class="btn btn-sm btn-ghost" data-act="pwa-dismiss">닫기</button></div>
      </div>`;
    }
    return `<div class="install-box active">
      <div class="install-txt"><b>📱 iPhone 홈 화면에 추가</b><p>Safari 공유 버튼(□↑)을 누르고 <b>홈 화면에 추가</b>를 선택하면 돼요.</p></div>
      <div class="install-actions"><button class="btn btn-sm btn-ghost" data-act="pwa-dismiss">닫기</button></div>
    </div>`;
  }
  function installBannerHTML() {
    if (!installAvailable() || S.prefs.installDismissed) return '';
    return `<section class="card install-card" id="install-card">${installGuideHTML()}</section>`;
  }
  function pwaSettingsCardHTML() {
    const showBox = installAvailable() && (S.installForce || !S.prefs.installDismissed);
    let body;
    if (isStandalone() || !installAvailable()) body = installGuideHTML();
    else if (showBox) body = installGuideHTML();
    else body = `<div class="install-box quiet"><span>안내가 닫혀 있어요.</span><button class="btn btn-sm" data-act="pwa-show">설치 안내 다시 보기</button></div>`;
    return `<section class="card" id="pwa-card">
      <div class="card-head"><h3 class="card-title">📱 홈 화면 앱 (PWA)</h3>${isStandalone() ? '<span class="mini-badge date">실행 중</span>' : ''}</div>
      <p class="hint" style="margin-bottom:10px">가계부를 휴대폰 홈 화면에 설치하면 앱처럼 전체 화면으로 열려요. 홈 화면 추가 안내는 언제든 여기서 다시 열 수 있어요.</p>
      ${body}
    </section>`;
  }

  function localSettingsCardHTML() {
    const p = S.prefs;
    return `<section class="card" id="local-card">
      <div class="card-head"><h3 class="card-title">💾 이 기기에 저장된 설정</h3></div>
      <p class="hint" style="margin-bottom:8px">DB 스키마는 그대로 두고, <b>월 목표 예산 · 카테고리별 예산 · 카드 목표 실적 · 결제일 보완값 · 실적 제외 목록 · 고정 템플릿 · 마감 잠금한 달</b>을 먼저 이 브라우저(localStorage)에 저장해요. 설정을 Supabase SQL과 함께 쓰면 폰·PC가 자동으로 동기화돼요. 기기를 바꾸거나 브라우저 데이터를 지우기 전에 JSON으로 백업해 두세요.</p>
      <div class="kv"><span>월 목표 예산</span><b class="num">${p.budget ? won(p.budget) : '미설정'}</b></div>
      <div class="kv"><span>카테고리별 예산</span><b class="num">${Object.keys(p.categoryBudgets || {}).length}개</b></div>
      <div class="kv"><span>카드 실적 설정</span><b class="num">${Object.keys(p.cardSettings || {}).length}장</b></div>
      <div class="kv"><span>실적 제외 거래</span><b class="num">${p.excludeIds.length}건</b></div>
      <div class="kv"><span>고정 템플릿</span><b class="num">${p.templates.length}개</b></div>
      <div class="kv"><span>마감 잠금한 달</span><b class="num">${(p.lockedMonths || []).length}개월</b></div>
      <div class="settings-actions">
        <button class="btn btn-sm btn-primary" data-act="prefs-backup">⬇️ JSON 설정 백업</button>
        <label class="btn btn-sm" for="prefs-file">⬆️ JSON 설정 복원<input type="file" id="prefs-file" data-change="prefs-file" accept=".json,application/json" style="display:none"></label>
        <button class="btn btn-sm" data-act="csv-open">📤 거래 CSV 내보내기</button>
      </div>
    </section>`;
  }
  function budgetSettingsCardHTML() {
    const b = num(S.prefs.budget);
    return `<section class="card" id="budget-card">
      <div class="card-head"><h3 class="card-title">🎯 월 목표 예산</h3>${b ? `<span class="mini-badge date">${won(b)}</span>` : ''}</div>
      <p class="hint" style="margin-bottom:10px">이번 달 지출이 목표를 넘지 않도록 대시보드에 진행률 막대를 보여드려요. (정상 파랑 · 80% 이상 주의 · 100% 이상 초과) 이 기기(localStorage)에 저장돼요.</p>
      <div class="inline-form">
        <input class="input num" id="budget-input" type="number" inputmode="numeric" min="0" step="10000" placeholder="예: 2500000" value="${b ? b : ''}">
        <button class="btn btn-primary" data-act="budget-save">저장</button>
        ${b ? `<button class="btn btn-ghost" data-act="budget-clear">해제</button>` : ''}
      </div>
    </section>`;
  }

  function categoryBudgetSettingsHTML() {
    const cats = expenseCats();
    const cb = catBudgets();
    const setN = Object.keys(cb).length;
    return `<section class="card" id="cat-budget-settings">
      <div class="card-head"><h3 class="card-title">🎯 카테고리별 예산</h3>${setN ? `<span class="mini-badge date">${setN}개 설정</span>` : ''}</div>
      <p class="hint" style="margin-bottom:10px">식비·쇼핑처럼 지출 카테고리마다 월 예산(원)을 정하면 대시보드에 예산 대비 진행률 막대를 보여드려요. (정상 파랑 · 80% 이상 주의 주황 · 100% 이상 초과 빨강) 금액을 비우고 저장하거나 해제를 누르면 예산이 풀려요.</p>
      ${cats.length ? `<div class="cb-edit-list">${cats.map(c => {
      const v = num(cb[c.name]);
      return `<div class="cb-edit-row" data-cat-id="${esc(c.id)}" data-cat-name="${esc(c.name)}">
          <span class="cb-edit-name"><span class="cat-ico sm" style="background:${hexToSoft(c.color)}">${esc(c.icon || '📦')}</span>${esc(c.name)}</span>
          <div class="cb-edit-form">
            <input class="input num" type="number" inputmode="numeric" min="0" step="10000" placeholder="예산 없음" value="${v ? v : ''}" aria-label="${esc(c.name)} 월 예산">
            <button class="btn btn-sm btn-primary" data-act="cat-budget-save" data-name="${esc(c.name)}">저장</button>
            ${v ? `<button class="btn btn-sm btn-ghost" data-act="cat-budget-clear" data-name="${esc(c.name)}">해제</button>` : ''}
          </div>
        </div>`;
    }).join('')}</div>` : '<p class="hint">지출 카테고리가 없어요. 카테고리 관리에서 먼저 추가해 주세요.</p>'}
    </section>`;
  }

  function syncSettingsCardHTML() {
    const st = S.sync;
    const statusTxt = st.available === true ? (st.lastAt ? '마지막 동기화 ' + timeKST(st.lastAt) : '서버 연결됨')
      : (st.available === false ? 'SQL 미적용 · 이 기기에만 저장 중' : '아직 확인하지 않았어요');
    return `<section class="card" id="sync-card">
      <div class="card-head"><h3 class="card-title">☁️ 설정 클라우드 동기화</h3>${syncBadgeHTML()}</div>
      <p class="hint" style="margin-bottom:10px">월 목표 예산 · 카테고리별 예산 · 카드 실적 설정 · 실적 제외 목록 · 고정 템플릿을 Supabase에 저장해 폰과 PC에서 같은 값으로 써요. 처음 한 번만 Supabase SQL Editor에서 <code>supabase/user_prefs_sync.sql</code>을 실행하면 되고, 실행하지 않았으면 이 기기(로컬)에만 저장되며 앱은 그대로 동작해요.</p>
      <div class="sync-actions">
        <button class="btn btn-sm btn-primary" data-act="sync-now" ${st.busy ? 'disabled' : ''}>🔄 동기화 지금 실행</button>
        <span class="hint" id="sync-status-txt">${esc(statusTxt)}</span>
      </div>
    </section>`;
  }

  /* ═══════════════ annual report (연간 결산) ═══════════════ */
  function annualRange(year) {
    const from = new Date(`${year}-01-01T00:00:00+09:00`).toISOString();
    const to = new Date(`${year + 1}-01-01T00:00:00+09:00`).toISOString();
    return { from, to };
  }
  async function loadAnnual(year) {
    year = Math.max(2000, Math.min(2100, Number(year) || Number(nowMonthKST().slice(0, 4))));
    S.annualYear = year;
    S.annual = { year, loading: true, error: '', txs: [] };
    renderModal();
    try {
      const { from, to } = annualRange(year);
      const r = await rpc('ledger_tx_list', { p_token: S.token, p_from: from, p_to: to });
      if (S.annualYear !== year) return;
      S.annual = { year, loading: false, error: '', txs: r.transactions || [] };
    } catch (e) {
      if (e instanceof AuthError) { handleErr(e); return; }
      if (S.annualYear !== year) return;
      S.annual = { year, loading: false, error: e.message || '불러오지 못했어요', txs: [] };
    }
    if (S.modal && S.modal.type === 'annual') renderModal();
  }
  function computeAnnual(txs, year) {
    const cm = catMap();
    const yStr = String(year);
    const months = Array.from({ length: 12 }, (_, i) => ({ m: i + 1, key: `${year}-${pad(i + 1)}`, exp: 0, inc: 0 }));
    let income = 0, expense = 0, txCount = 0;
    const catAmt = new Map(), merMap = new Map(), big = [];
    for (const t of (txs || [])) {
      if (!t || isTxCanceled(t) || t.type === 'transfer') continue;
      const dk = dateKey(t.occurred_at);
      if (dk.slice(0, 4) !== yStr) continue;
      txCount++;
      const amt = num(t.amount);
      const mi = Number(dk.slice(5, 7)) - 1;
      if (t.type === 'income') { income += amt; if (months[mi]) months[mi].inc += amt; }
      else if (t.type === 'expense') {
        expense += amt; if (months[mi]) months[mi].exp += amt;
        const cid = t.category_id || '_none'; catAmt.set(cid, (catAmt.get(cid) || 0) + amt);
        const name = String(t.merchant || '').replace(/\s+/g, ' ').trim() || '(가맹점 없음)';
        const mm = merMap.get(name) || { name, count: 0, total: 0 }; mm.count++; mm.total += amt; merMap.set(name, mm);
        big.push({ date: dk, merchant: name, amount: amt, category: (cm[t.category_id] || {}).name || '미분류' });
      }
    }
    const monthCount = months.filter(m => m.exp > 0 || m.inc > 0).length;
    const savings = income - expense;
    const savingsRate = income > 0 ? savings / income * 100 : null;
    const cats = Array.from(catAmt.entries()).map(([id, amount]) => {
      const c = cm[id];
      return { id, name: c ? c.name : '미분류', color: c ? c.color : '#b0b8c1', icon: c ? (c.icon || '📦') : '❓', amount, pct: expense > 0 ? amount / expense * 100 : 0 };
    }).sort((a, b) => b.amount - a.amount).slice(0, 5);
    const merchants = Array.from(merMap.values()).sort((a, b) => b.total - a.total || b.count - a.count).slice(0, 5);
    big.sort((a, b) => b.amount - a.amount || b.date.localeCompare(a.date));
    return {
      year, months, income, expense, savings, savingsRate, monthCount, txCount,
      avgExp: monthCount ? expense / monthCount : 0, avgInc: monthCount ? income / monthCount : 0,
      cats, merchants, largest: big.slice(0, 5),
    };
  }
  function annualBodyHTML(r) {
    if (!r.txCount) return `<div class="empty"><span class="big">🗂️</span>${r.year}년에는 취소·이체를 제외한 거래가 없어요.</div>`;
    const maxM = Math.max(1, ...r.months.map(m => Math.max(m.exp, m.inc)));
    const rateTxt = r.savingsRate == null ? '—' : (Math.round(r.savingsRate * 10) / 10) + '%';
    const savCls = r.savings < 0 ? 'neg' : '';
    return `
    <div class="annual-summary" id="annual-summary">
      <div><span>총 수입</span><b class="num">${won(r.income)}</b></div>
      <div><span>총 지출</span><b class="num">${won(r.expense)}</b></div>
      <div><span>순저축액</span><b class="num ${savCls}">${won(r.savings)}</b></div>
      <div><span>저축률</span><b class="num ${savCls}">${esc(rateTxt)}</b></div>
      <div><span>월평균 지출</span><b class="num">${won(r.avgExp)}</b><small>데이터 있는 ${r.monthCount}개월 기준</small></div>
      <div><span>월평균 수입</span><b class="num">${won(r.avgInc)}</b><small>데이터 있는 ${r.monthCount}개월 기준</small></div>
    </div>
    <p class="hint" id="annual-note" style="margin:-2px 0 12px">취소된 거래와 이체는 제외했어요. · ${r.year}년 거래 ${r.txCount}건</p>

    <h4 class="annual-h">월별 수입·지출·저축</h4>
    <div class="annual-legend"><span><i class="dot exp"></i>지출</span><span><i class="dot inc"></i>수입</span></div>
    <div class="annual-chart" id="annual-chart" role="img" aria-label="${r.year}년 월별 수입·지출 막대">
      ${r.months.map(m => {
      const eh = m.exp > 0 ? Math.max(4, Math.round(m.exp / maxM * 100)) : 0;
      const ih = m.inc > 0 ? Math.max(4, Math.round(m.inc / maxM * 100)) : 0;
      const cur = nowMonthKST() === m.key;
      return `<div class="annual-col ${cur ? 'cur' : ''}" data-month="${m.key}" title="${m.m}월 지출 ${won(m.exp)} · 수입 ${won(m.inc)} · 저축 ${won(m.inc - m.exp)}">
          <div class="annual-bars"><div class="annual-b"><i class="exp ${m.exp ? '' : 'zero'}" style="height:${eh}%"></i></div><div class="annual-b"><i class="inc ${m.inc ? '' : 'zero'}" style="height:${ih}%"></i></div></div>
          <span class="annual-m">${m.m}</span>
        </div>`;
    }).join('')}
    </div>
    <div class="table-scroll annual-table-wrap"><table class="preview-table annual-table" id="annual-month-table">
      <thead><tr><th>월</th><th>수입</th><th>지출</th><th>저축</th></tr></thead>
      <tbody>${r.months.map(m => `<tr data-month="${m.key}"><td>${m.m}월</td><td class="num">${m.inc ? won(m.inc) : '-'}</td><td class="num">${m.exp ? won(m.exp) : '-'}</td><td class="num ${m.inc - m.exp < 0 ? 'neg' : ''}">${(m.inc || m.exp) ? won(m.inc - m.exp) : '-'}</td></tr>`).join('')}</tbody>
    </table></div>

    <div class="annual-grid">
      <div>
        <h4 class="annual-h">카테고리 TOP 5</h4>
        <div class="annual-list" id="annual-cats">
          ${r.cats.length ? r.cats.map((c, i) => `<div class="annual-row"><span class="ar-rank">${i + 1}</span><span class="ar-name"><span class="cat-ico sm" style="background:${hexToSoft(c.color)}">${esc(c.icon)}</span>${esc(c.name)}</span><span class="ar-amt num">${won(c.amount)}</span><span class="ar-sub num">${Math.round(c.pct * 10) / 10}%</span></div>`).join('') : '<p class="hint">지출이 없어요</p>'}
        </div>
      </div>
      <div>
        <h4 class="annual-h">자주 간 가맹점 TOP 5</h4>
        <div class="annual-list" id="annual-merchants">
          ${r.merchants.length ? r.merchants.map((m, i) => `<div class="annual-row"><span class="ar-rank">${i + 1}</span><span class="ar-name">${esc(m.name)}</span><span class="ar-amt num">${won(m.total)}</span><span class="ar-sub num">${m.count}회</span></div>`).join('') : '<p class="hint">지출이 없어요</p>'}
        </div>
      </div>
    </div>
    <h4 class="annual-h">가장 큰 지출 TOP 5</h4>
    <div class="annual-list" id="annual-largest">
      ${r.largest.length ? r.largest.map((x, i) => `<div class="annual-row"><span class="ar-rank">${i + 1}</span><span class="ar-name">${esc(x.merchant)}</span><span class="ar-amt num">${won(x.amount)}</span><span class="ar-sub">${esc(x.date.slice(5).replace('-', '.'))} · ${esc(x.category)}</span></div>`).join('') : '<p class="hint">지출이 없어요</p>'}
    </div>`;
  }
  function annualModalHTML() {
    const year = S.annualYear;
    const a = S.annual && S.annual.year === year ? S.annual : null;
    let body;
    if (!a || a.loading) body = `<div class="loading"><div class="spinner"></div>${year}년 결산을 불러오는 중…</div>`;
    else if (a.error) body = `<div class="empty">연간 결산을 불러오지 못했어요: ${esc(a.error)}<div style="margin-top:10px"><button class="btn btn-sm" data-act="annual-reload">다시 시도</button></div></div>`;
    else body = annualBodyHTML(computeAnnual(a.txs, year));
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal wide" role="dialog" aria-modal="true" aria-label="연간 결산 리포트">
      <div class="modal-head"><h3 class="modal-title">📊 연간 결산 리포트</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button></div>
      <div class="modal-body">
        <div class="annual-nav">
          <button class="btn btn-sm" data-act="annual-prev" aria-label="이전 해">◀</button>
          <b class="annual-year" id="annual-year">${year}년</b>
          <button class="btn btn-sm" data-act="annual-next" aria-label="다음 해">▶</button>
          ${year !== Number(nowMonthKST().slice(0, 4)) ? `<button class="btn btn-sm btn-ghost" data-act="annual-now">올해</button>` : ''}
        </div>
        ${body}
      </div>
    </div></div>`;
  }
  function annualEntryHTML() {
    const y = Number(nowMonthKST().slice(0, 4));
    return `<section class="card annual-entry" id="annual-entry">
      <div class="card-head"><h3 class="card-title">📊 연간 결산 리포트</h3><button class="card-more" data-act="annual-open" data-year="${y}">${y}년 결산 보기 →</button></div>
      <p class="hint annual-hint">총수입·총지출·저축률·월별 막대·TOP 5</p>
    </section>`;
  }

  /* ═══════════════ installment payoff schedule (할부 완납 예정표) ═══════════════ */
  function installmentInfo(i) {
    const total = num(i.total_amount), months = Math.max(1, num(i.months));
    const paid = Math.max(0, Math.min(months, num(i.paid_rounds)));
    const remainAmt = Math.max(0, num(i.remaining_amount));
    const done = remainAmt <= 0 || paid >= months;
    const remainRounds = done ? 0 : (months - paid);
    const monthly = Math.round(total / months);
    const payoffMonth = done ? '' : addMonth(nowMonthKST(), remainRounds);
    return { total, months, paid, remainAmt, done, remainRounds, monthly, payoffMonth };
  }
  function payoffLabel(m) { if (!m) return ''; return `${m.slice(0, 4)}년 ${Number(m.slice(5))}월`; }
  function installmentSchedule() {
    const nowM = nowMonthKST();
    const items = S.installments.map(i => Object.assign({ id: i.id, merchant: i.merchant || '할부', accountName: i.account_name || '' }, installmentInfo(i)))
      .filter(x => !x.done && x.remainRounds > 0)
      .sort((a, b) => a.payoffMonth.localeCompare(b.payoffMonth));
    if (!items.length) return { items: [], months: [] };
    const lastM = items.reduce((m, x) => x.payoffMonth > m ? x.payoffMonth : m, nowM);
    const months = [];
    let cur = nowM, guard = 0;
    while (cur <= lastM && guard < 120) {
      const active = items.filter(x => x.payoffMonth >= cur);
      months.push({
        month: cur, total: sum(active.map(x => x.monthly)), count: active.length,
        endings: items.filter(x => x.payoffMonth === cur),
      });
      cur = addMonth(cur, 1); guard++;
    }
    return { items, months };
  }
  function installmentScheduleHTML() {
    const sch = installmentSchedule();
    if (!sch.items.length) return `<div class="empty" style="padding:22px 10px">진행 중인 할부가 없어요</div>`;
    return `<div class="inst-list" id="inst-list">${sch.items.map(x => `
      <div class="inst-row" data-inst-id="${esc(x.id)}">
        <div class="inst-top"><b>${esc(x.merchant)}</b><span class="mini-badge inst">${x.paid}/${x.months}회차</span></div>
        <div class="inst-grid">
          <div><span>남은 회차</span><b class="num">${x.remainRounds}회</b></div>
          <div><span>월 상환액</span><b class="num">${won(x.monthly)}</b></div>
          <div><span>남은 할부금</span><b class="num">${won(x.remainAmt)}</b></div>
          <div><span>완납 예정</span><b class="num">${esc(payoffLabel(x.payoffMonth))}</b></div>
        </div>
        <div class="cat-bar"><span style="width:${Math.min(100, Math.round(x.paid / Math.max(1, x.months) * 100))}%;background:var(--blue)"></span></div>
        <div class="inst-foot"><span>월 ${won(x.monthly)} · 총 ${won(x.total)}${x.accountName ? ` · ${esc(x.accountName)}` : ''}</span><button class="btn btn-sm" data-act="inst-pay" data-id="${esc(x.id)}">+1회차</button></div>
      </div>`).join('')}</div>
      <h4 class="annual-h" style="margin-top:16px">월별 상환 스케줄</h4>
      <div class="table-scroll"><table class="preview-table inst-schedule" id="inst-schedule">
        <thead><tr><th>연월</th><th>상환액</th><th>남은 할부</th><th>완납</th></tr></thead>
        <tbody>${sch.months.map(m => `<tr data-month="${m.month}"><td>${esc(payoffLabel(m.month))}${m.month === nowMonthKST() ? ' <span class="mini-badge date">이번 달</span>' : ''}</td><td class="num">${won(m.total)}</td><td class="num">${m.count}건</td><td>${m.endings.length ? m.endings.map(e => `<span class="payoff-badge">${esc(e.merchant)} 완납!</span>`).join(' ') : '-'}</td></tr>`).join('')}</tbody>
      </table></div>
      <p class="hint" style="margin-top:8px">${esc(monthLabel(nowMonthKST()))}부터 마지막 완납 월까지의 예상 상환액이에요. 완납 예정 월은 남은 회차 기준이에요.</p>`;
  }

  /* ═══════════════ v26: 고정비·카드 결제일 D-Day 타임라인 & 잔액 부족 경고 ═══════════════
     오늘(KST)부터 향후 31일 안에 오는 고정 지출 템플릿 예정일 + 카드 결제일을 시간순으로 모은다.
     - 설정일이 토·일이면 다음 영업일 참고 배지, 29~31일이 짧은 달이면 말일 보정을 표시
     - 이번 달 이미 등록된 템플릿(tplDone)은 완료 배지로 구분하고 남은 예정액에서 뺌
     - 현재 사용 가능한 현금·입출금 잔액(은행·현금 잔액 합계 − 비가용자금)과 남은 예정 지출을 비교해 부족·여유를 표시 */
  const DDAY_WINDOW_DAYS = 31;
  function dsAdd(ds, n) {
    const p = ds.split('-').map(Number);
    return new Date(Date.UTC(p[0], p[1] - 1, p[2] + n)).toISOString().slice(0, 10);
  }
  function dsDiff(a, b) { return Math.round((Date.parse(b + 'T00:00:00+09:00') - Date.parse(a + 'T00:00:00+09:00')) / 86400000); }
  function dsDow(ds) { return new Date(ds + 'T12:00:00+09:00').getUTCDay(); }
  function nextBizDay(ds) {
    let d = ds, guard = 0;
    while (guard < 7) { const w = dsDow(d); if (w !== 0 && w !== 6) return d; d = dsAdd(d, 1); guard++; }
    return ds;
  }
  // 설정일(1~31)을 그 달 날짜로 보정 — 짧은 달이면 말일, 주말이면 다음 영업일 참고
  function scheduledOcc(month, day) {
    const dim = daysInMonth(month);
    const orig = Math.max(1, Math.round(num(day)) || 1);
    const clamped = orig > dim;
    const date = `${month}-${pad(Math.min(orig, dim))}`;
    const dow = dsDow(date);
    const weekend = dow === 0 || dow === 6;
    return { date, month, origDay: orig, clamped, weekend, dow, nextBiz: weekend ? nextBizDay(date) : '' };
  }
  function ddayTimeline() {
    const today = todayKST(), end = dsAdd(today, DDAY_WINDOW_DAYS);
    const m0 = today.slice(0, 7), mEnd = end.slice(0, 7);
    const items = [];
    // ① 고정 지출 템플릿 (수입 템플릿은 지출 타임라인에서 제외)
    for (const t of (S.prefs.templates || [])) {
      if (!t || t.type === 'income') continue;
      let m = m0;
      while (m <= mEnd) {
        const sc = scheduledOcc(m, t.day);
        if (sc.date >= today && sc.date <= end) {
          const done = isTplDone(t.id, m);
          items.push(Object.assign({
            kind: 'template', key: `tpl:${t.id}:${m}`, id: t.id, name: t.name, amount: num(t.amount),
            diff: dsDiff(today, sc.date), done, locked: isMonthLocked(m),
            cat: catMap()[t.categoryId] || null, acc: accMap()[t.accountId] || null,
          }, sc));
        }
        m = addMonth(m, 1);
      }
    }
    // ② 카드 결제일 — 카드마다 가장 가까운 다음 결제일 하나만 (이번 달 사용액이 0원인 카드는 건너뜀)
    for (const r of computeCardPerf().rows) {
      const pd = Math.round(num(r.payDay));
      if (!(pd >= 1 && pd <= 31)) continue;
      if (num(r.nextPay) <= 0) continue;
      const info = nextPayInfo(pd);
      if (!info || info.diff > DDAY_WINDOW_DAYS) continue;
      const m = info.date.slice(0, 7);
      const sc = scheduledOcc(m, pd);
      if (sc.date < today || sc.date > end) continue;
      items.push(Object.assign({
        kind: 'card', key: `card:${r.acc.id}:${m}`, id: r.acc.id, name: r.acc.name, amount: num(r.nextPay),
        diff: dsDiff(today, sc.date), done: false, locked: isMonthLocked(m), card: r, cat: null, acc: null,
      }, sc));
    }
    // 시간순(같은 날이면 카드 결제일 먼저, 그다음 이름순)
    items.sort((a, b) => a.date.localeCompare(b.date)
      || (a.kind === b.kind ? 0 : (a.kind === 'card' ? -1 : 1))
      || String(a.name).localeCompare(String(b.name)));
    const upcoming = items.filter(x => !x.done);
    const remainingTotal = sum(upcoming.map(x => x.amount));
    const st = computeStats();
    const hasLiquid = S.accounts.some(a => !a.archived && (a.kind === 'bank' || a.kind === 'cash'));
    // 현재 사용 가능한 현금·입출금 잔액 합계 = 은행·현금 잔액 합계 − 비가용자금 (기존 assets 계산 재사용)
    const available = Math.max(0, num(st.liquidBalance) - num(st.nonAvailable));
    return {
      items, upcoming, remainingTotal, hasLiquid, available,
      liquidBalance: st.liquidBalance, nonAvailable: st.nonAvailable,
      shortfall: remainingTotal - available,
    };
  }
  function ddayRowHTML(x) {
    const ddayCls = x.diff === 0 ? 'today' : (x.diff <= 3 ? 'soon' : '');
    const ddayTxt = x.diff === 0 ? 'D-DAY' : 'D-' + x.diff;
    const md = ds => `${Number(ds.slice(5, 7))}/${Number(ds.slice(8, 10))}`;
    const badges = [];
    if (x.clamped) badges.push(`<span class="dday-badge clamp">말일 보정 · ${Number(x.month.slice(5, 7))}월은 ${Number(x.date.slice(8, 10))}일까지</span>`);
    if (x.weekend) badges.push(`<span class="dday-badge weekend">주말 → 다음 영업일 ${md(x.nextBiz)}(${dowKR(x.nextBiz)}) 참고</span>`);
    if (x.done) badges.push(`<span class="mini-badge done">✓ 완료</span>`);
    if (x.locked && !x.done) badges.push(`<span class="mini-badge lock">🔒 마감 잠금</span>`);    const sub = x.kind === 'card'
      ? `카드 결제일 · 결제 예정 ${won(x.amount)}`
      : `고정 지출 · ${x.acc ? esc(x.acc.name) + (x.acc.archived ? ' (보관됨)' : '') : '계좌 미지정'}${x.cat ? ' · ' + esc((x.cat.icon ? x.cat.icon + ' ' : '') + x.cat.name) : ''}`;
    const act = x.kind === 'card'
      ? `<button type="button" class="btn btn-sm btn-ghost dday-act-btn" data-act="dday-card-perf" data-id="${esc(x.id)}">카드 실적 보기</button>`
      : (x.done ? '' : `<button type="button" class="btn btn-sm btn-primary dday-act-btn" data-act="dday-register" data-id="${esc(x.id)}" data-month="${esc(x.month)}">바로 등록</button>`);
    return `<div class="dday-row ${x.done ? 'done' : ''}" data-kind="${x.kind}" data-date="${esc(x.date)}" data-month="${esc(x.month)}" data-done="${x.done ? '1' : '0'}" data-key="${esc(x.key)}">
      <div class="dday-when"><b class="dday-d ${ddayCls}">${ddayTxt}</b><span class="dday-date">${md(x.date)} (${dowKR(x.date)})</span></div>
      <div class="dday-main">
        <div class="dday-top"><b class="dday-name">${esc(x.name)}</b><span class="dday-amt num">${won(x.amount)}</span></div>
        <div class="dday-sub">${sub}</div>
        ${badges.length ? `<div class="dday-badges">${badges.join(' ')}</div>` : ''}
      </div>
      <div class="dday-act">${act}</div>
    </div>`;
  }
  function ddayTimelineHTML() {
    const tl = ddayTimeline();
    const head = `<div class="card-head"><h3 class="card-title">⏰ 다가오는 지출 D-Day</h3><span class="card-more dday-range">오늘부터 31일 · ${tl.items.length}건</span></div>`;
    if (!tl.items.length) {
      return `<section class="card dday-card" id="dday-card">${head}
        <div class="empty" style="padding:16px 10px;font-size:13px">오늘부터 31일 안에 예정된 고정 지출·카드 결제일이 없어요.<div style="margin-top:4px;font-size:12.5px">설정의 고정 템플릿에서 월세·구독료를 추가해 보세요.</div></div>
      </section>`;
    }
    let warn;
    const balSub = `현금·입출금 잔액 ${won(tl.liquidBalance)} · 비가용자금 ${won(tl.nonAvailable)} 제외`;
    if (!tl.hasLiquid) {
      warn = `<div class="dday-warn unknown" id="dday-balance-box" role="status"><b>계좌 잔액 미입력</b><span>남은 예정 지출 ${won(tl.remainingTotal)} · 자산·대출에서 은행·현금 계좌 잔액을 넣으면 부족 여부를 알려드려요</span></div>`;
    } else if (tl.shortfall > 0) {
      warn = `<div class="dday-warn short" id="dday-balance-box" role="status"><b>⚠️ 남은 예정 지출 ${won(tl.remainingTotal)} · 현재 잔액보다 ${won(tl.shortfall)} 부족</b><span>${esc(balSub)}</span></div>`;
    } else {
      warn = `<div class="dday-warn ok" id="dday-balance-box" role="status"><b>남은 예정 지출 ${won(tl.remainingTotal)} · 여유 ${won(-tl.shortfall)}</b><span>${esc(balSub)}</span></div>`;
    }
    return `<section class="card dday-card" id="dday-card">${head}${warn}
      <div class="dday-list" id="dday-list">${tl.items.map(ddayRowHTML).join('')}</div>
      <p class="hint dday-hint">고정 템플릿 예정일과 카드 결제일을 오늘부터 31일 안에서 시간순으로 모았어요. 토·일이면 다음 영업일을, 29~31일이면 짧은 달의 말일을 보정해요. 완료된 항목은 남은 예정 금액에서 빠져요.</p>
    </section>`;
  }

  /* ═══════════════ dashboard ═══════════════ */
  function dashboardHTML() {
    const st = computeStats();
    const net = st.income - st.expense;
    const recent = S.tx.filter(t => !isTxCanceled(t)).slice(0, 6);
    const maxWeek = Math.max(1, ...st.weekAmts);
    const maxDay = Math.max(1, ...st.dayAmts);
    const today = todayKST();
    const isCurMonth = S.month === nowMonthKST();
    const dnum = daysInMonth(S.month);
    return `
    <div class="page-head">
      <div><div class="page-title">대시보드</div><div class="page-sub">${monthLabel(S.month)} 가계부 요약${isMonthLocked(S.month) ? ' · 🔒 마감 잠금된 달' : ''}</div></div>
      <div class="head-actions">${monthNav()}${monthLockBtnHTML(S.month)}${S.month !== nowMonthKST() ? '<button class="btn btn-sm" data-act="month-now">이번 달</button>' : ''}</div>
    </div>
    ${installBannerHTML()}
    ${helpBannerHTML('dashboard')}
    ${monthLockBarHTML(S.month)}
    <section class="hero-card">
      <div class="hero-label">예상 잔액</div>
      <div class="hero-value num">${won(st.expectedBalance)}</div>
      <div class="hero-sub">전월 ${won(st.prevBalance)} + 수입 ${won(st.income)} − 지출 ${won(st.expense)}</div>
      <div class="hero-stats">
        <div class="hero-stat"><span>이번 달 지출</span><b class="num">${won(st.expense)}</b></div>
        <div class="hero-stat"><span>이번 달 수입</span><b class="num">${won(st.income)}</b></div>
        <div class="hero-stat"><span>이번 달 순잔액</span><b class="num">${net >= 0 ? '+' : '−'}${won(Math.abs(net))}</b></div>
      </div>
    </section>
    ${LedgerV20.usableCardHTML(st)}
    ${ddayTimelineHTML()}
    ${budgetCardHTML(st)}
    ${catBudgetCardHTML(st)}
    ${annualEntryHTML()}

    <div class="metric-grid v23-metric-4">
      <div class="metric"><div class="m-label">🗓 전월 잔액</div><div class="m-value num">${won(st.prevBalance)}</div><div class="m-sub">은행·현금 기준</div></div>
      <div class="metric"><div class="m-label">🔒 비가용자금</div><div class="m-value num">${won(st.nonAvailable)}</div><div class="m-sub">묶인 돈·예약금</div></div>
      <div class="metric warn"><div class="m-label">🏦 대출금 잔액</div><div class="m-value num">${won(st.loanBalance)}</div><div class="m-sub">${st.loanCount}건</div></div>
      <div class="metric"><div class="m-label">📉 이자 상환액</div><div class="m-value num">${won(st.interestPayment)}</div><div class="m-sub">월 기준</div></div>
    </div>
    ${LedgerV20.fixedSummaryCardHTML(S.installments, S.accounts)}
    <div class="two-col">
      <div>
        <section class="card">
          <div class="card-head"><h3 class="card-title">카테고리별 지출</h3><span class="card-more num">${won(st.expense)}</span></div>
          ${st.byCategory.length ? `<div class="cat-list">${st.byCategory.map(c => {
      const cb = num(catBudgets()[c.name]);
      const cbi = cb > 0 ? categoryBudgetInfo(c.amount, cb) : null;
      return `
            <div class="cat-row">
              <span class="cat-ico" style="background:${hexToSoft(c.color)}">${esc(c.icon)}</span>
              <div class="cat-mid">
                <div class="cat-top"><span class="name">${esc(c.name)}</span><span class="pct">${c.pct}%</span></div>
                <div class="cat-bar"><span style="width:${Math.max(2, c.pct)}%;background:${esc(c.color)}"></span></div>
                ${cbi ? `<div class="cat-budget ${cbi.state}" data-cat-budget-row="${esc(c.name)}">
                  <div class="cat-budget-top"><span>예산 ${won(cb)} · ${cbi.pct}%</span><b class="num">${cbi.state === 'over' ? '초과 ' + won(Math.abs(cbi.remain)) : '남은 금액 ' + won(cbi.remain)}</b></div>
                  <div class="cat-bar cat-budget-bar ${cbi.state}"><span style="width:${Math.min(100, Math.max(2, cbi.pctRaw))}%"></span></div>
                </div>` : ''}
              </div>
              <span class="cat-amt num">${won(c.amount)}</span>
            </div>`;
    }).join('')}</div>` : emptyHTML('이번 달 지출이 없어요', '거래를 추가하면 카테고리별로 보여드려요.')}
        </section>
        ${trendCardHTML()}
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
        ${cardSummaryHTML()}
        ${dashboardTemplatesHTML()}
        <section class="card" id="dash-inst-card">
          <div class="card-head"><h3 class="card-title">📅 할부 요약</h3><button class="card-more" data-act="tab" data-tab="assets">완납 예정표 →</button></div>
          <div style="display:flex;gap:20px;margin-bottom:8px">
            <div style="font-size:12px;color:var(--sub)">월 상환액<b style="display:block;color:var(--text);font-size:17px;font-weight:800" class="num">${won(st.instMonthly)}</b></div>
            <div style="font-size:12px;color:var(--sub)">남은 할부금<b style="display:block;color:var(--text);font-size:17px;font-weight:800" class="num">${won(st.instRemaining)}</b></div>
            <div style="font-size:12px;color:var(--sub)">진행 중<b style="display:block;color:var(--text);font-size:17px;font-weight:800" class="num">${st.instActive.length}건</b></div>
          </div>
          ${S.installments.length ? S.installments.map(instRowHTML).join('') : `<div class="empty" style="padding:18px">진행 중인 할부가 없어요</div>`}
        </section>
        <section class="card">
          <div class="card-head"><h3 class="card-title">최근 거래</h3><button class="card-more" data-act="tab" data-tab="tx">전체 보기 →</button></div>
          ${recent.length ? `<div class="tx-group" style="box-shadow:none;border:0;margin:0">${recent.map(txRowHTML).join('')}</div>` : emptyHTML('아직 기록된 거래가 없어요', '+ 거래 추가로 시작해 보세요.')}
        </section>
      </div>
    </div>
    ${LedgerV20.settleCardHTML(st)}
    ${LedgerV20.bizCardHTML(st, S.tx)}
    `;
  }

  /* ═══════════════ transactions ═══════════════ */
  const SORT_LABEL = { new: '최신순', old: '오래된순', amount_desc: '금액 높은순', amount_asc: '금액 낮은순' };
  function applyFilters(list) {
    const f = S.filters, q = String(f.q || '').trim().toLowerCase(), cm = catMap();
    const out = list.filter(t => {
      if (f.type !== 'all' && t.type !== f.type) return false;
      if (f.cancel === 'exclude' && isTxCanceled(t)) return false;
      if (f.cancel === 'only' && !isTxCanceled(t)) return false;
      if (f.account !== 'all' && t.account_id !== f.account && t.to_account_id !== f.account) return false;
      if (f.cat !== 'all') {
        if (f.cat === '_none') { if (t.category_id) return false; }
        else if (t.category_id !== f.cat) return false;
      }
      if (f.excluded && !isTxExcluded(t.id)) return false;
      if (q) {
        const hay = ((t.merchant || '') + ' ' + (t.memo || '') + ' ' + ((cm[t.category_id] || {}).name || '')).toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const s = f.sort || 'new';
    const oc = t => String(t.occurred_at || '');
    out.sort((a, b) => {
      if (s === 'old') return oc(a).localeCompare(oc(b));
      if (s === 'amount_desc') return num(b.amount) - num(a.amount) || oc(b).localeCompare(oc(a));
      if (s === 'amount_asc') return num(a.amount) - num(b.amount) || oc(b).localeCompare(oc(a));
      return oc(b).localeCompare(oc(a));
    });
    return out;
  }

  /* ═══════════════ 비슷한 결제처 모아보기 (표시·집계용 — DB 카테고리는 그대로) ═══════════════
     classifyMerchantGroup(merchant, category) → { key, icon, name, label }
     가맹점명 키워드 우선, 매칭 안 될 때만(또는 가맹점이 비었을 때) 카테고리명으로 보조 매핑. */
  const MERCHANT_GROUPS = {
    shop: { key: 'shop', icon: '🛒', name: '온라인쇼핑' },
    fuel: { key: 'fuel', icon: '⛽', name: '주유소·차량' },
    cafe: { key: 'cafe', icon: '☕', name: '카페·디저트' },
    food: { key: 'food', icon: '🍽️', name: '식당·외식' },
    mart: { key: 'mart', icon: '🏪', name: '편의점·마트' },
    move: { key: 'move', icon: '🚇', name: '교통·이동' },
    bill: { key: 'bill', icon: '📱', name: '구독·통신·공과금' },
    med: { key: 'med', icon: '🏥', name: '병원·약국' },
    etc: { key: 'etc', icon: '🏷', name: '기타' },
  };
  Object.values(MERCHANT_GROUPS).forEach(g => { g.label = g.icon + ' ' + g.name; });
  // 검사 순서 중요: 편의점·마트(GS25·이마트24)를 온라인쇼핑·주유소보다 먼저, 식당·외식(쿠팡이츠·배달의민족)을 온라인쇼핑보다 먼저!
  const MERCHANT_GROUP_RULES = [
    { key: 'mart', keywords: ['GS25', 'CU', '세븐일레븐', '이마트24', '미니스톱', '이마트', '홈플러스', '롯데마트', '코스트코', '노브랜드', '다이소', '하나로마트', '트레이더스', '마트', '슈퍼'] },
    { key: 'cafe', keywords: ['스타벅스', '메가커피', '메가MGC', '컴포즈', '빽다방', '이디야', '투썸', '폴바셋', '할리스', '공차', '파리바게뜨', '뚜레쥬르', '배스킨라빈스', '설빙', '던킨', '카페', '커피', '디저트', '베이커리'] },
    { key: 'food', keywords: ['배달의민족', '우아한형제들', '쿠팡이츠', '요기요', '식당', '김밥', '국밥', '치킨', '피자', '버거', '맥도날드', '롯데리아', '버거킹', '써브웨이', '한솥', '분식', '초밥', '스시', '라멘', '고기', '갈비', '삼겹', '칼국수', '짬뽕', '짜장', '반점', '포차', '술집', '떡볶이', '족발', '보쌈', '냉면', '우동', '돈까스'] },
    { key: 'fuel', keywords: ['GS칼텍스', 'SK에너지', '에쓰오일', 'S-OIL', '현대오일뱅크', '주유소', '알뜰주유소', '하이패스', '주차', '세차', '타이어', '정비', '오토오아시스', '충전소'] },
    { key: 'move', keywords: ['카카오T', '티머니', '지하철', '버스', '코레일', 'KTX', 'SRT', '택시', '우버', '대리', '쏘카', '그린카', '고속', '항공'] },
    { key: 'bill', keywords: ['넷플릭스', '유튜브', '스포티파이', '디즈니', '와우멤버십', '네이버플러스', 'SKT', 'KT', 'LGU', 'LG U+', '알뜰폰', '전기요금', '가스', '수도', '관리비', '보험', '통신'] },
    { key: 'med', keywords: ['의원', '병원', '치과', '한의원', '약국', '안과', '피부과', '이비인후과', '내과', '정형외과'] },
    { key: 'shop', keywords: ['쿠팡', '네이버페이', '스마트스토어', '11번가', 'G마켓', '지마켓', '옥션', 'SSG', '무신사', '올리브영', '마켓컬리', '컬리', '카카오쇼핑', '오늘의집', '당근', '알리', '테무', '에이블리', '지그재그'] },
  ];
  const CATEGORY_GROUP_FALLBACK = [
    { key: 'cafe', re: /카페|커피|디저트|베이커리/ },
    { key: 'food', re: /식비|외식|음식|식당|배달/ },
    { key: 'fuel', re: /주유|차량|자동차|정비|세차|주차/ },
    { key: 'move', re: /교통|이동/ },
    { key: 'shop', re: /쇼핑/ },
    { key: 'mart', re: /마트|편의점|생필품|잡화/ },
    { key: 'bill', re: /통신|공과금|구독|관리비|보험|요금/ },
    { key: 'med', re: /병원|의료|약국|건강/ },
  ];
  function textHasKeyword(text, kw) {
    const k = String(kw).toLowerCase();
    if (k === '대리' && /대리점|대리인/.test(text)) return false; // 'SKT 대리점'을 교통으로 오분류하지 않게
    if (/^[a-z0-9+&-]+$/.test(k)) {
      const re = new RegExp(`(^|[^a-z0-9])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`);
      return re.test(text);
    }
    return text.includes(k);
  }
  function classifyMerchantGroup(merchant, category) {
    const raw = String(merchant || '').trim();
    const t = raw.toLowerCase().replace(/\s+/g, ' ');
    if (t) {
      for (const rule of MERCHANT_GROUP_RULES) {
        for (const kw of rule.keywords) {
          if (kw === '쿠팡' && t.includes('쿠팡이츠')) continue; // 쿠팡이츠는 식당·외식
          if (textHasKeyword(t, kw)) return MERCHANT_GROUPS[rule.key];
        }
      }
    }
    const cat = typeof category === 'string' ? category : String((category && category.name) || '').trim();
    if (cat) {
      for (const fb of CATEGORY_GROUP_FALLBACK) if (fb.re.test(cat)) return MERCHANT_GROUPS[fb.key];
    }
    return MERCHANT_GROUPS.etc;
  }

  /* ═══════════════ 유사 결제처 브랜드 정규화 · 카테고리 자동 추천 ═══════════════ */
  // `쿠팡_주 - 쿠팡` ↔ `쿠팡 - 쿠팡페이 주식회사` → 둘 다 '쿠팡'
  function normalizeMerchantBrand(name) {
    let s = String(name || '').trim().toLowerCase();
    if (!s) return '';
    s = s.replace(/주식회사|\(주\)|㈜|유한회사|\(유\)/g, ' ');
    s = s.replace(/_주(?=$|[\s\-_]|[^가-힣a-z0-9])/g, ' ').replace(/_주/g, ' ');
    const parts = s.split(/[\s\-–—\/|,\u00b7:()\[\]]+/).map(x => x.replace(/^_+|_+$/g, '')).filter(Boolean);
    if (!parts.length) return '';
    let tok = parts[0]; // 첫 조각 대표 브랜드, 뒤쪽은 법인명·지점명으로 간주
    tok = tok.replace(/주식회사|㈜/g, '');
    if (tok.length > 2 && /페이$/.test(tok)) tok = tok.replace(/페이$/, '');
    tok = tok.replace(/(지점|본점|점)$/g, '');
    tok = tok.replace(/^_+|_+$/g, '');
    return tok;
  }

  const GROUP_CATEGORY_HINTS = {
    shop: /쇼핑|온라인|인터넷|생활|잡화/,
    fuel: /주유|차량|자동차|기름|세차/,
    cafe: /카페|커피|디저트|베이커리/,
    food: /식비|외식|음식|식당|배달/,
    mart: /마트|편의점|생필품|생활|슈퍼/,
    move: /교통|이동|버스|지하철|택시/,
    bill: /통신|공과금|구독|관리비|보험|요금|공공/,
    med: /병원|의료|약국|건강/,
  };
  /* 자주 쓰는 카테고리 바로 추가 (설정 → 카테고리 관리) · 주유비 원클릭 추가 */
  const QUICK_CATS = [
    { name: '주유비', icon: '⛽', color: '#ea580c', kind: 'expense' },
    { name: '차량유지', icon: '🚗', color: '#64748b', kind: 'expense' },
    { name: '온라인쇼핑', icon: '🛍', color: '#ec4899', kind: 'expense' },
    { name: '병원·약국', icon: '🏥', color: '#ef4444', kind: 'expense' },
    { name: '구독·통신', icon: '🔁', color: '#8b5cf6', kind: 'expense' },
    { name: '반려동물', icon: '🐾', color: '#d97706', kind: 'expense' },
  ];
  const FUEL_CAT_PRESET = QUICK_CATS[0];
  function catNameOf(c) { return String((c && c.name) || '').trim(); }
  function hasFuelCat() { return S.cats.some(c => c.kind !== 'income' && /주유|차량/.test(catNameOf(c))); }
  function quickCatAvailable(p) {
    const nm = String(p.name || '').trim();
    if (S.cats.some(c => catNameOf(c) === nm)) return false;
    if (nm === '주유비' && S.cats.some(c => catNameOf(c).includes('주유'))) return false;
    return true;
  }
  function isFuelGroupMerchant(merchant) {
    return !!String(merchant || '').trim() && classifyMerchantGroup(merchant, null).key === 'fuel';
  }
  // 주유소·차량 가맹점인데 내 카테고리에 주유비(또는 주유/차량)가 없으면 '+ 추천: 주유비 추가' 칩 대상
  function canSuggestFuelAdd(merchant) {
    return isFuelGroupMerchant(merchant) && !hasFuelCat();
  }
  function fuelAddChipHTML(forCtx, id) {
    return `<button type="button" class="suggest-chip add" data-act="cat-quick-add" data-for="${esc(forCtx || 'tx-modal')}"${id ? ` data-id="${esc(id)}"` : ''} data-name="${esc(FUEL_CAT_PRESET.name)}" data-icon="${esc(FUEL_CAT_PRESET.icon)}" data-color="${esc(FUEL_CAT_PRESET.color)}" data-kind="${esc(FUEL_CAT_PRESET.kind)}">+ 추천: 주유비 추가</button>`;
  }

  // 가맹점 이름으로 사용자 카테고리 추천: ⓪ 주유비 최우선 ① 내 규칙 ② 이미 같은/유사 브랜드로 분류된 내 거래 ③ 키워드 그룹 → 카테고리명
  function suggestCategory(merchant) {
    const raw = String(merchant || '').trim();
    if (!raw) return null;
    const low = raw.toLowerCase();
    const brand = normalizeMerchantBrand(raw);
    for (const r of (S.rules || [])) {
      const k = String(r.merchant_key || r.merchant || r.merchant_label || '').trim().toLowerCase();
      if (!k) continue;
      if (low === k || low.includes(k) || k.includes(low) || (brand && normalizeMerchantBrand(k) === brand)) {
        const c = S.cats.find(x => x.id === r.category_id);
        if (c) return c;
      }
    }
    // 주유소·차량 가맹점은 '주유비' 카테고리가 있으면 다른 어떤 추천보다 1순위로
    if (isFuelGroupMerchant(raw)) {
      const fuelCat = S.cats.find(x => x.kind !== 'income' && catNameOf(x) === '주유비');
      if (fuelCat) return fuelCat;
    }
    const tally = new Map();
    for (const t of (S.tx || [])) {
      if (!t || !t.category_id || t.type === 'transfer') continue;
      const tm = String(t.merchant || '').trim().toLowerCase();
      if (!tm) continue;
      let w = 0;
      if (tm === low) w = 3;
      else if (brand && normalizeMerchantBrand(t.merchant) === brand) w = 2;
      else if (low.length >= 2 && (tm.includes(low) || low.includes(tm))) w = 1;
      if (!w) continue;
      tally.set(t.category_id, (tally.get(t.category_id) || 0) + w);
    }
    if (tally.size) {
      const best = Array.from(tally.entries()).sort((a, b) => b[1] - a[1])[0];
      const c = S.cats.find(x => x.id === best[0]);
      if (c) return c;
    }
    const g = classifyMerchantGroup(raw, null);
    const hint = GROUP_CATEGORY_HINTS[g.key];
    if (hint) {
      const c = S.cats.find(x => x.kind !== 'income' && hint.test(String(x.name || '').toLowerCase()));
      if (c) return c;
    }
    return null;
  }
  function suggestChipHTML(merchant, ctx) {
    const out = [];
    const c = suggestCategory(merchant);
    if (c) out.push(`<button type="button" class="suggest-chip" data-act="tx-suggest" data-cat="${esc(c.id)}">추천: ${esc(c.name)}</button>`);
    if (canSuggestFuelAdd(merchant)) out.push(fuelAddChipHTML((ctx && ctx.for) || 'tx-modal', null));
    return out.join('');
  }
  function reviewSuggestHTML(t) {
    const c = suggestCategory(t.merchant);
    const rec = c ? `<button type="button" class="suggest-chip" data-act="rev-suggest" data-id="${t.id}" data-cat="${esc(c.id)}">추천: ${esc(c.name)} · 탭해서 선택</button>` : '';
    const add = canSuggestFuelAdd(t.merchant) ? fuelAddChipHTML('rev', t.id) : '';
    return (rec || add) ? `<div class="review-suggest">${rec}${add}</div>` : '';
  }

  // 유사 결제처(서로 다른 2곳 이상의 이름이 같은 브랜드로 묶이고, 미분류·다른 카테고리가 섞일 때만)
  function detectSimilarMerchants(list) {
    const cm = catMap();
    const byBrand = new Map();
    for (const t of (list || [])) {
      const brand = normalizeMerchantBrand(t.merchant);
      if (!brand || brand.length < 2) continue;
      let g = byBrand.get(brand); if (!g) { g = { brand, items: [] }; byBrand.set(brand, g); }
      g.items.push(t);
    }
    const out = [];
    for (const g of byBrand.values()) {
      if ((S.similarHidden || []).includes(g.brand)) continue;
      const names = Array.from(new Set(g.items.map(t => String(t.merchant || '').trim()).filter(Boolean)));
      const variants = names.filter(n => n.toLowerCase() !== g.brand);
      if (variants.length < 2) continue;
      const vItems = g.items.filter(t => String(t.merchant || '').trim().toLowerCase() !== g.brand);
      const catSet = new Set(vItems.map(t => t.category_id || ''));
      if (!catSet.has('') && catSet.size < 2) continue; // 미분류도 없고 카테고리도 하나로 같으면 건너뜀
      const tally = new Map();
      for (const t of vItems) {
        if (!t.category_id) continue;
        const o = tally.get(t.category_id) || { id: t.category_id, n: 0, amt: 0 };
        o.n++; o.amt += num(t.amount); tally.set(t.category_id, o);
      }
      const top = Array.from(tally.values()).sort((a, b) => b.n - a.n || b.amt - a.amt)[0];
      let targetCat = top ? cm[top.id] || null : null;
      if (targetCat && targetCat.kind === 'income') targetCat = null;
      const items = variants.map(name => {
        const sub = vItems.filter(t => String(t.merchant || '').trim() === name);
        const catId = (sub.find(t => t.category_id) || {}).category_id || null;
        const c = catId ? cm[catId] : null;
        return { name, category_id: catId, categoryName: c ? c.name : '미분류', count: sub.length, amount: sum(sub.map(t => num(t.amount))) };
      });
      out.push({ brand: g.brand, count: variants.length, variants: items, targetCat, items: vItems });
    }
    return out.sort((a, b) => b.count - a.count || b.items.length - a.items.length);
  }
  function similarGroupFor(brand, scope) {
    const list = scope === 'review' ? rvVisible() : S.tx;
    return detectSimilarMerchants(list).find(g => g.brand === brand) || null;
  }
  function similarBannerHTML(list, scope) {
    const groups = detectSimilarMerchants(list);
    if (!groups.length) return '';
    return `<div class="similar-list" id="similar-list-${scope}">${groups.slice(0, 2).map(g => `<button type="button" class="similar-btn" data-act="similar-open" data-brand="${esc(g.brand)}" data-scope="${scope}">
      <span class="similar-ico">🔎</span>
      <span class="similar-txt"><b>"${esc(g.brand)}" 비슷한 결제처 ${g.count}곳 발견</b><span class="similar-q"> · 같은 곳인가요?</span></span>
      <span class="similar-go">확인 ›</span>
    </button>`).join('')}</div>`;
  }
  /* ═══════════════ 중복 거래 자동 감지·정리 (v23) ═══════════════
     같은 날짜(KST)·유형·절대 금액·정규화 가맹점명이 같은 거래가 2건 이상(취소 제외)이면 묶는다.
     출처(알림/엑셀/직접)가 섞인 묶음을 먼저 보여준다. */
  function loadDupHidden() {
    try { const a = JSON.parse(localStorage.getItem('ledger.dupHidden.v1') || '[]'); return Array.isArray(a) ? a.map(String) : []; }
    catch (e) { return []; }
  }
  /* 마지막으로 중복을 정리한 시각 — 24시간 안에 중복이 0묶음이면 '중복 없음' 안내를 띄운다 (v24) */
  function loadDupCleanAt() {
    try { return Number(localStorage.getItem('ledger.dupCleanAt.v1')) || 0; } catch (e) { return 0; }
  }
  function markDupClean() {
    S.dupCleanAt = Date.now();
    try { localStorage.setItem('ledger.dupCleanAt.v1', String(S.dupCleanAt)); } catch (e) { }
  }
  function saveDupHidden() {
    try { localStorage.setItem('ledger.dupHidden.v1', JSON.stringify(S.dupHidden || [])); } catch (e) { }
  }
  function dupNormMerchant(name) {
    const b = normalizeMerchantBrand(name);
    return String(b || name || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  }
  function dupSourceKey(t) {
    const s = String((t && t.source) || '').toLowerCase();
    if (s === 'import' || s === 'excel' || s === 'csv') return 'import';
    if (s === 'manual' || s === '') return 'manual';
    return 'notify';
  }
  function dupSourceLabel(t) {
    const k = dupSourceKey(t);
    return k === 'import' ? '엑셀' : k === 'manual' ? '직접' : '알림';
  }
  function dupGroupKey(t) {
    return [dateKey(t.occurred_at), t.type, Math.abs(Math.round(num(t.amount))), dupNormMerchant(t.merchant)].join('|');
  }
  function detectDuplicates(list) {
    const by = new Map();
    for (const t of (list || [])) {
      if (!t || t.id == null) continue;
      if (isTxCanceled(t)) continue;
      if (t.type !== 'expense' && t.type !== 'income') continue;
      if (!(Math.abs(num(t.amount)) > 0)) continue;
      const brand = dupNormMerchant(t.merchant);
      if (!brand) continue;
      const key = dupGroupKey(t);
      let g = by.get(key);
      if (!g) { g = { key, date: dateKey(t.occurred_at), type: t.type, amount: Math.abs(Math.round(num(t.amount))), brand, items: [] }; by.set(key, g); }
      g.items.push(t);
    }
    const hidden = S.dupHidden || [];
    const out = [];
    for (const g of by.values()) {
      if (g.items.length < 2) continue;
      if (hidden.includes(g.key)) continue;
      g.items.sort((a, b) => String(a.occurred_at || '').localeCompare(String(b.occurred_at || '')) || String(a.id).localeCompare(String(b.id)));
      const srcs = new Set(g.items.map(dupSourceKey));
      g.mixedSource = srcs.size > 1;
      g.merchant = String(g.items[0].merchant || '').trim() || '(가맹점 없음)';
      out.push(g);
    }
    return out.sort((a, b) => (Number(b.mixedSource) - Number(a.mixedSource)) || (b.items.length - a.items.length) || b.date.localeCompare(a.date));
  }
  function dupBannerHTML(list, scope) {
    const groups = detectDuplicates(list);
    if (!groups.length) return '';
    const total = groups.reduce((n, g) => n + g.items.length, 0);
    return `<div class="dup-list" id="dup-list-${scope}"><button type="button" class="dup-btn" data-act="dup-open" data-scope="${scope}">
      <span class="dup-ico">🧩</span>
      <span class="dup-txt"><b>중복 의심 ${groups.length}묶음 발견</b> · ${total}건</span>
      <span class="dup-go">정리 ›</span>
    </button></div>`;
  }
  function dupCleanNoteHTML(list, scope) {
    if (!(list || []).length) return '';
    if (!S.dupCleanAt || Date.now() - S.dupCleanAt > 24 * 3600 * 1000) return '';
    if (detectDuplicates(list).length) return '';
    return `<div class="dup-clean-note" id="dup-clean-${scope}" role="status"><span aria-hidden="true">✅</span><span>중복 의심 거래가 없어요. 새 거래가 들어오면 다시 확인할게요.</span></div>`;
  }
  function dupKeeperScore(t) {
    return (t.category_id ? 2 : 0) + (t.account_id ? 1 : 0) + (t.memo ? 0.5 : 0);
  }
  function dupDefaultKeeper(g) {
    return g.items.slice().sort((a, b) => {
      const d = dupKeeperScore(b) - dupKeeperScore(a);
      if (d) return d;
      const sa = dupSourceKey(a) === 'notify' ? 1 : 0, sb = dupSourceKey(b) === 'notify' ? 1 : 0;
      if (sa !== sb) return sa - sb; // 동률이면 엑셀·직접을 먼저 남긴다
      return String(a.occurred_at || '').localeCompare(String(b.occurred_at || '')) || String(a.id).localeCompare(String(b.id));
    })[0];
  }
  function dupModalInit(m) {
    m.keep = m.keep || {}; m.del = m.del || {};
    const list = m.scope === 'review' ? rvVisible() : S.tx;
    const groups = detectDuplicates(list);
    m.groups = groups;
    for (const g of groups) {
      if (!m.keep[g.key] || !g.items.some(t => String(t.id) === String(m.keep[g.key]))) {
        m.keep[g.key] = String(dupDefaultKeeper(g).id);
      }
      const cur = m.del[g.key];
      if (!cur) {
        const d = {};
        for (const t of g.items) { const id = String(t.id); if (id !== m.keep[g.key]) d[id] = true; }
        m.del[g.key] = d;
      } else {
        delete cur[m.keep[g.key]];
        for (const t of g.items) { const id = String(t.id); if (id !== m.keep[g.key] && cur[id] === undefined) cur[id] = true; }
      }
    }
  }
  function dupDelCount(m) {
    let n = 0;
    for (const g of (m.groups || [])) for (const t of g.items) {
      const id = String(t.id);
      if (id !== String(m.keep[g.key]) && m.del[g.key] && m.del[g.key][id]) n++;
    }
    return n;
  }
  function syncDupGroupDom(m, key) {
    const grp = $$('#modal-root .dup-group').find(el => el.dataset.dupGroup === key);
    if (!grp) return;
    const keepId = String(m.keep[key] || '');
    grp.querySelectorAll('.dup-item').forEach(it => {
      const id = String(it.dataset.dupItem);
      const isKeep = id === keepId;
      const isDel = !isKeep && !!(m.del[key] && m.del[key][id]);
      const cb = it.querySelector('[data-dup-del]');
      const rd = it.querySelector('[data-dup-keep]');
      it.classList.toggle('keep', isKeep);
      it.classList.toggle('will-del', isDel);
      if (cb) { cb.disabled = isKeep; cb.checked = isDel; }
      if (rd) rd.checked = isKeep;
    });
    const total = dupDelCount(m);
    const cnt = $('#dup-del-count'); if (cnt) cnt.textContent = String(total);
    const btn = $('#dup-apply-btn');
    if (btn) { btn.disabled = !total || !!m.busy; btn.textContent = m.busy ? '삭제하는 중…' : `선택한 중복 ${total}건 삭제`; }
  }
  function dupModalHTML(m) {
    if (!m.groups) dupModalInit(m);
    const groups = m.groups || [];
    const am = accMap(), cm = catMap();
    if (!groups.length) {
      return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal dup-modal" role="dialog" aria-modal="true" aria-label="중복 거래 정리">
        <div class="modal-head"><h3 class="modal-title">중복 거래 정리</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button></div>
        <div class="modal-body"><div class="empty" style="padding:26px 10px">중복 의심 거래가 없어요.</div></div>
      </div></div>`;
    }
    const k = dupDelCount(m);
    const body = groups.map(g => {
      const keepId = String(m.keep[g.key]);
      const items = g.items.map(t => {
        const id = String(t.id);
        const isKeep = id === keepId;
        const isDel = !isKeep && !!(m.del[g.key] && m.del[g.key][id]);
        const c = cm[t.category_id], a = am[t.account_id];
        const src = dupSourceKey(t);
        const memo = t.memo || t.raw_text || '';
        return `<div class="dup-item ${isKeep ? 'keep' : ''} ${isDel ? 'will-del' : ''}" data-dup-item="${esc(id)}">
          <label class="dup-pick"><input type="radio" name="dup-keep-${esc(g.key)}" data-dup-keep="${esc(g.key)}" data-dup-id="${esc(id)}" ${isKeep ? 'checked' : ''}><span>남김</span></label>
          <div class="dup-item-main">
            <div class="dup-item-top"><b class="dup-mer">${esc(t.merchant || '(가맹점 없음)')}</b><span class="mini-badge dup-src ${src}">${dupSourceLabel(t)}</span></div>
            <div class="dup-item-meta">${timeKST(t.occurred_at)} · ${esc(c ? (c.icon ? c.icon + ' ' : '') + c.name : '미분류')} · ${esc(a ? a.name : '계좌 없음')}</div>
            ${memo ? `<div class="dup-item-memo">${esc(memo)}</div>` : ''}
          </div>
          <label class="dup-del"><input type="checkbox" data-dup-del="${esc(g.key)}" data-dup-id="${esc(id)}" ${isDel ? 'checked' : ''} ${isKeep ? 'disabled' : ''}><span>삭제</span></label>
        </div>`;
      }).join('');
      return `<section class="dup-group" data-dup-group="${esc(g.key)}">
        <div class="dup-g-head">
          <div class="dup-g-title"><b>${esc(g.merchant)}</b><span class="mini-badge">${TYPE_LABEL[g.type] || g.type}</span>${g.mixedSource ? '<span class="mini-badge review">출처 다름</span>' : ''}</div>
          <div class="dup-g-amt num">${won(g.amount)}</div>
        </div>
        <div class="dup-g-sub">${niceDate(g.date)} · ${g.items.length}건 중 1건 남기기</div>
        <div class="dup-items">${items}</div>
        <div class="dup-g-foot"><button type="button" class="btn btn-sm btn-ghost dup-hide-btn" data-act="dup-hide" data-key="${esc(g.key)}">이 묶음은 중복 아님(숨기기)</button></div>
      </section>`;
    }).join('');
    return `<div class="modal-backdrop" data-act="modal-backdrop">
      <div class="modal dup-modal" role="dialog" aria-modal="true" aria-label="중복 거래 정리">
        <div class="modal-head"><h3 class="modal-title">중복 거래 정리</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기" ${m.busy ? 'disabled' : ''}>✕</button></div>
        <div class="dup-sub">같은 날·금액·가맹점 거래 ${groups.length}묶음이에요. 남길 거래 1건을 고르고 나머지를 삭제해요.</div>
        <div class="modal-body dup-body">${body}</div>
        <div class="dup-foot">
          <span class="dup-foot-info">삭제 선택 <b id="dup-del-count" class="num">${k}</b>건</span>
          <button type="button" class="btn btn-primary dup-apply-btn" data-act="dup-apply" id="dup-apply-btn" ${(k && !m.busy) ? '' : 'disabled'}>${m.busy ? '삭제하는 중…' : `선택한 중복 ${k}건 삭제`}</button>
        </div>
      </div>
    </div>`;
  }

  // 한국어 조사 '로/으로' — 받침 있는 말은 '으로', 없으면 '로'
  function josaRo(word) {
    const s = String(word || '');
    const ch = s.replace(/['"’”\)\]]+$/g, '').slice(-1);
    const code = ch ? ch.charCodeAt(0) : 0;
    if (code < 0xac00 || code > 0xd7a3) return s + '로';
    return s + (((code - 0xac00) % 28) ? '으로' : '로');
  }
  // 통일 이름 기본값 — 브랜드와 같은 정규화 값을 가진 원본 이름의 첫 조각에서 대소문자·원표기를 살린다
  function similarRepName(brand, variants) {
    const b = String(brand || '').trim();
    const nb = normalizeMerchantBrand(b);
    for (const v of (variants || [])) {
      const parts = String(v.name || '').trim().split(/[\s\-–—\/|,\u00b7:()\[\]]+/).filter(Boolean);
      for (const p of parts) {
        if (nb && normalizeMerchantBrand(p) === nb) {
          const tok = p.replace(/주식회사|㈜|\(주\)/g, '').replace(/_주$/g, '').replace(/^_+|_+$/g, '').trim();
          if (tok) return tok;
        }
      }
    }
    return b;
  }
  function similarCatOptionsHTML(g, selId) {
    const hasExpense = g.items.some(t => t.type !== 'income');
    const hasIncome = g.items.some(t => t.type === 'income');
    const opt = c => `<option value="${esc(c.id)}" ${selId === c.id ? 'selected' : ''}>${esc((c.icon ? c.icon + ' ' : '') + c.name)}</option>`;
    const exp = S.cats.filter(c => c.kind !== 'income');
    const inc = S.cats.filter(c => c.kind === 'income');
    let html = `<option value="" ${selId ? '' : 'selected'}>선택 안 함(기존 유지)</option>`;
    if (hasExpense || !hasIncome) html += `<optgroup label="지출 카테고리">${exp.map(opt).join('')}</optgroup>`;
    if (hasIncome) html += `<optgroup label="수입 카테고리">${inc.map(opt).join('')}</optgroup>`;
    return html;
  }
  function similarRepValue(m, g) {
    const el = $('#similar-rep-name');
    const v = el ? String(el.value || '').trim() : String(m.repName == null ? '' : m.repName).trim();
    return v || g.brand;
  }
  function similarCatValue(m) {
    const el = $('#similar-cat');
    return el ? String(el.value || '') : String(m.catId || '');
  }
  function similarPendingCount(g, repName, catId) {
    return g.items.filter(t => String(t.merchant || '').trim() !== repName || (catId && (t.category_id || '') !== catId)).length;
  }
  function syncSimilarModalControls() {
    const m = S.modal;
    if (!m || m.type !== 'similar') return;
    const g = similarGroupFor(m.brand, m.scope);
    if (!g) return;
    const repName = similarRepValue(m, g);
    const catId = similarCatValue(m);
    const cat = catId ? S.cats.find(c => c.id === catId) : null;
    const btn = $('#modal-root [data-act="similar-unify"]');
    if (btn) {
      btn.textContent = cat ? `같은 곳 · ${josaRo(`'${cat.name}'`)} 통일` : '같은 곳 · 이름만 통일';
      btn.disabled = similarPendingCount(g, repName, catId) === 0;
    }
    document.querySelectorAll('#modal-root .similar-rec').forEach(ch => ch.classList.toggle('on', ch.dataset.cat === catId));
  }
  function similarModalHTML(m) {
    const g = similarGroupFor(m.brand, m.scope);
    if (!g) return '';
    const rec = suggestCategory(m.brand);
    if (m.catInit !== true) { const auto = g.targetCat || rec; m.catId = auto ? auto.id : ''; m.catInit = true; }
    if (m.repName == null) m.repName = similarRepName(g.brand, g.variants);
    const selCatId = (m.catId && S.cats.some(c => c.id === m.catId)) ? m.catId : '';
    const cat = selCatId ? S.cats.find(c => c.id === selCatId) : null;
    const repName = String(m.repName || g.brand).trim() || g.brand;
    const recChip = rec ? `<button type="button" class="suggest-chip similar-rec ${selCatId === rec.id ? 'on' : ''}" data-act="similar-cat-pick" data-cat="${esc(rec.id)}">추천: ${esc(rec.name)}</button>` : '';
    const addChip = canSuggestFuelAdd(m.brand) ? fuelAddChipHTML('similar', null) : '';
    const pending = similarPendingCount(g, repName, selCatId);
    return `<div class="modal-backdrop" data-act="modal-backdrop">
      <div class="modal similar-modal" role="dialog" aria-modal="true" aria-label="비슷한 결제처 확인" style="max-width:420px">
        <div class="modal-head"><h3 class="modal-title">"${esc(g.brand)}" 비슷한 결제처 ${g.count}곳 발견</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button></div>
        <div class="modal-body">
          <p class="modal-sub">같은 가게라면 이름과 카테고리를 하나로 통일해요. 이름만 조금 다를 뿐 같은 브랜드예요.</p>
          <div class="similar-items">${g.variants.map(v => `<div class="similar-item"><b>${esc(v.name)}</b><span class="similar-item-meta"><span class="mini-badge ${v.category_id ? '' : 'review'}">${esc(v.categoryName)}</span> ${v.count}건 · ${won(v.amount)}</span></div>`).join('')}</div>
          <div class="field similar-field">
            <label for="similar-rep-name">통일 이름 (가맹점명)</label>
            <input class="input" id="similar-rep-name" value="${esc(repName)}" maxlength="40" placeholder="${esc(g.brand)}" autocomplete="off" data-input="similar-rep-name">
          </div>
          <div class="field similar-field">
            <label for="similar-cat">카테고리 (선택)</label>
            <select class="select" id="similar-cat" data-change="similar-cat" aria-label="통일할 카테고리">${similarCatOptionsHTML(g, selCatId)}</select>
            ${(recChip || addChip) ? `<div class="similar-rec-row">${recChip}${addChip}</div>` : ''}
            <p class="hint" style="margin-top:6px">카테고리를 고르지 않으면 이름만 통일하고 기존 카테고리는 그대로 둬요.</p>
          </div>
          <label class="check" style="margin:4px 0 4px"><input type="checkbox" id="similar-add-rule"> 앞으로도 자동 분류 규칙에 추가 (카테고리를 고르면 저장)</label>
          <div class="modal-foot" style="margin-top:12px">
            <button class="btn" data-act="similar-hide">아니요(숨기기)</button>
            <span class="spacer"></span>
            <button class="btn btn-primary" data-act="similar-unify" ${pending ? '' : 'disabled'}>${cat ? `같은 곳 · ${esc(josaRo(`'${cat.name}'`))} 통일` : '같은 곳 · 이름만 통일'}</button>
          </div>
        </div>
      </div>
    </div>`;
  }

  /* ═══════════════ 체크박스 일괄 관리 액션바 ═══════════════ */
  function bulkSelectableList(scope) {
    if (scope === 'rv') return rvVisible();
    let filtered = applyFilters(S.tx);
    if (S.txView === 'merchant') filtered = filtered.filter(t => !isTxCanceled(t) && t.type === 'expense');
    if (S.txView === 'calendar' && S.calDay) filtered = filtered.filter(t => dateKey(t.occurred_at) === S.calDay);
    return filtered;
  }
  function bulkAllSelected(scope) {
    const list = bulkSelectableList(scope);
    const sel = scope === 'rv' ? S.rvBulkSel : S.bulkSel;
    return list.length > 0 && list.every(t => sel[t.id]);
  }
  function bulkSelectAllLabel(scope, short) {
    const n = bulkSelectableList(scope).length;
    const all = bulkAllSelected(scope);
    if (all) return `전체 해제 (${n}건)`;
    return (scope === 'rv' || short) ? `전체 선택 (${n}건)` : `현재 목록 전체 선택 (${n}건)`;
  }
  function bulkBarHTML(scope) {
    const isRv = scope === 'rv';
    const on = isRv ? S.rvBulkMode : S.bulkMode;
    if (!on) return '';
    const sel = isRv ? S.rvBulkSel : S.bulkSel;
    const list = isRv ? rvVisible() : S.tx;
    const chosen = list.filter(t => sel[t.id]);
    const nTarget = bulkSelectableList(scope).length;
    const allSel = bulkAllSelected(scope);
    const tally = new Map();
    for (const t of chosen) { const c = suggestCategory(t.merchant); if (c) tally.set(c.id, (tally.get(c.id) || 0) + 1); }
    const rec = Array.from(tally.entries()).sort((a, b) => b[1] - a[1])[0];
    const recCat = rec ? S.cats.find(c => c.id === rec[0]) : null;
    const fuelAdd = chosen.some(t => canSuggestFuelAdd(t.merchant));
    const p = isRv ? 'rv' : 'tx';
    const opts = `<option value="">카테고리 선택</option>`
      + (recCat ? `<option value="${esc(recCat.id)}" selected>추천: ${esc(recCat.name)}</option>` : '')
      + S.cats.filter(c => !recCat || c.id !== recCat.id).map(c => `<option value="${esc(c.id)}">${esc((c.icon ? c.icon + ' ' : '') + c.name)}${c.kind === 'income' ? ' (수입)' : ''}</option>`).join('');
    const none = !chosen.length || S.bulkBusy;
    return `<div class="bulk-bar" id="bulk-bar" role="region" aria-label="선택 일괄 관리">
      <div class="bulk-bar-top">
        <b class="bulk-count">${chosen.length}건 선택</b>
        ${recCat ? `<span class="suggest-chip static">추천: ${esc(recCat.name)}</span>` : ''}
        ${fuelAdd ? fuelAddChipHTML('bulk', null) : ''}
        <span class="bulk-top-actions">
          <button class="btn btn-sm btn-select-all" data-act="${p}-bulk-select-all" ${nTarget ? '' : 'disabled'}>${bulkSelectAllLabel(scope, true)}</button>
          ${chosen.length && !allSel ? `<button class="btn btn-sm btn-ghost bulk-clear" data-act="${p}-bulk-clear">해제</button>` : ''}
        </span>
      </div>
      <div class="bulk-bar-row">
        <select class="select bulk-cat" id="bulk-cat" aria-label="일괄 적용 카테고리" ${none ? 'disabled' : ''}>${opts}</select>
        <button class="btn btn-primary btn-sm" data-act="${p}-bulk-apply" ${none ? 'disabled' : ''}>카테고리 일괄 적용</button>
        <button class="btn btn-sm btn-danger" data-act="${p}-bulk-cancel" ${none ? 'disabled' : ''}>취소 처리</button>
      </div>
    </div>`;
  }
  // 자주 쓰는 카테고리 원클릭 추가 — 기존 카테고리 추가 RPC(ledger_category_add) 그대로 사용, 누를 때만 생성
  async function addQuickCategory(p) {
    const name = String(p.name || '').trim();
    if (!name) return null;
    const existing = S.cats.find(c => catNameOf(c) === name);
    if (existing) return existing;
    const r = await rpc('ledger_category_add', {
      p_token: S.token, p_name: name, p_color: p.color || '#8b95a1',
      p_kind: p.kind || 'expense', p_icon: p.icon || '',
    });
    if (!r || !r.ok) throw new Error((r && r.error) || '추가 실패');
    await loadAll();
    return S.cats.find(c => catNameOf(c) === name) || null;
  }
  async function bulkApply(scope, mode) {
    if (S.bulkBusy) return;
    const isRv = scope === 'rv';
    const sel = isRv ? S.rvBulkSel : S.bulkSel;
    const list = isRv ? rvVisible() : S.tx;
    const chosen = list.filter(t => sel[t.id]);
    if (!chosen.length) return;
    // v26: 마감 잠금된 달의 거래가 하나라도 섞여 있으면 일괄 변경 전체를 막고 이유를 알려준다
    const lockedChosen = chosen.filter(isTxLocked);
    if (lockedChosen.length) { toast(lockMsg(monthOfTx(lockedChosen[0]), 'edit'), true); return; }
    let catId = null, cat = null;
    if (mode === 'category') {
      const el = $('#bulk-cat'); catId = el ? el.value : '';
      if (!catId) { toast('카테고리를 선택해 주세요', true); return; }
      cat = S.cats.find(c => c.id === catId);
    }
    S.bulkBusy = true; render();
    let ok = 0, fail = 0;
    try {
      for (const t of chosen) {
        try {
          // 기존 확인함 개별 분류·취소 토글과 같은 RPC/파라미터(ledger_tx_update, p_tx 패치)
          const patch = mode === 'category' ? { category_id: catId, needs_review: false } : { canceled: true, needs_review: false };
          const r = await rpc('ledger_tx_update', { p_token: S.token, p_id: t.id, p_tx: patch });
          if (r && r.ok) { Object.assign(t, patch); ok++; } else fail++;
        } catch (e) { if (e instanceof AuthError) throw e; fail++; }
      }
    } finally { S.bulkBusy = false; }
    if (isRv) S.rvBulkSel = {}; else S.bulkSel = {};
    try { await loadAll(); } catch (e) { handleErr(e); }
    const msg = mode === 'category' ? `${ok}건에 '${cat ? cat.name : '카테고리'}' 적용했어요` : `${ok}건을 취소로 처리했어요`;
    toast(fail ? `${msg} · ${fail}건 실패` : msg, fail > 0);
    render();
  }

  /* ═══════════════ 월간 달력 보기 (거래내역 탭) ═══════════════
     현재 선택된 연·월(S.month)·현재 필터를 그대로 반영한다.
     날짜 칸 합계는 취소·이체 제외(지출·수입), 날짜를 누르면 그날 거래(취소 포함)가 아래에 펼쳐진다. */
  function calCompact(n) {
    n = Math.round(num(n));
    if (n <= 0) return '0';
    if (n >= 100000000) { const eok = n / 100000000; return (eok >= 10 ? Math.round(eok) : Math.round(eok * 10) / 10) + '억'; }
    if (n >= 10000) { const man = n / 10000; return (man >= 100 ? Math.round(man) : Math.round(man * 10) / 10) + '만'; }
    return fmt(n);
  }
  function calendarDayMap(filtered) {
    const map = new Map();
    for (const t of (filtered || [])) {
      if (!t || isTxCanceled(t) || t.type === 'transfer') continue;
      const ds = dateKey(t.occurred_at);
      let o = map.get(ds); if (!o) { o = { exp: 0, inc: 0 }; map.set(ds, o); }
      if (t.type === 'expense') o.exp += num(t.amount);
      else if (t.type === 'income') o.inc += num(t.amount);
    }
    return map;
  }
  /* v26: 소비 히트맵 4단계 — 무지출(0) · ~1만(1) · ~5만(2) · 5만+(3) */
  function heatLevelOf(exp) {
    const e = num(exp);
    if (e <= 0) return 0;
    if (e <= 10000) return 1;
    if (e <= 50000) return 2;
    return 3;
  }
  /* v26: 무지출 통계 — 지나온 날만 센다(이번 달은 오늘까지, 지난 달은 그 달 말일까지, 앞으로 올 달은 집계 안 함).
     취소된 지출만 있는 날은 exp 합계가 0이라 무지출로 계산된다. */
  function noSpendStats(byDay, month) {
    const nowM = nowMonthKST(), today = todayKST();
    const dim = daysInMonth(month);
    let lastDay = 0, scope = 'past';
    if (month === nowM) { lastDay = Number(today.slice(8, 10)); scope = 'today'; }
    else if (month < nowM) { lastDay = dim; scope = 'month'; }
    else return { scope: 'future', lastDay: 0, count: 0, current: 0, longest: 0, month };
    let count = 0, run = 0, longest = 0;
    const flags = [];
    for (let d = 1; d <= lastDay; d++) {
      const o = byDay.get(`${month}-${pad(d)}`);
      const no = !o || num(o.exp) === 0;
      flags.push(no);
      if (no) { count++; run++; if (run > longest) longest = run; } else run = 0;
    }
    let current = 0;
    for (let i = flags.length - 1; i >= 0 && flags[i]; i--) current++;
    return { scope, lastDay, count, current, longest, month };
  }
  function calendarHTML() {
    const filtered = applyFilters(S.tx);
    const f = S.filters;
    const filterActive = (f.type !== 'all') || (f.account !== 'all') || (f.cat !== 'all')
      || !!String(f.q || '').trim() || !!f.excluded || ((f.cancel || 'all') !== 'all');
    const expTotal = sum(filtered.filter(t => !isTxCanceled(t) && t.type === 'expense').map(t => t.amount));
    const incTotal = sum(filtered.filter(t => !isTxCanceled(t) && t.type === 'income').map(t => t.amount));
    // 히트맵·무지출 통계는 필터와 무관하게 이 달 전체 거래 기준(필터 때문에 무지출로 잘못 보이지 않게)
    const allByDay = calendarDayMap(S.tx);
    const [y, mo] = S.month.split('-').map(Number);
    const dim = daysInMonth(S.month);
    const firstDow = new Date(Date.UTC(y, mo - 1, 1)).getUTCDay();
    const today = todayKST();
    const nowM = nowMonthKST();
    const lockedMonth = isMonthLocked(S.month);
    const sel = (S.calDay && S.calDay.slice(0, 7) === S.month) ? S.calDay : null;
    let maxDs = '', maxExp = 0;
    for (let d = 1; d <= dim; d++) {
      const ds = `${S.month}-${pad(d)}`;
      const o = allByDay.get(ds); const e = o ? o.exp : 0;
      if (e > maxExp) { maxExp = e; maxDs = ds; }
    }
    const stats = noSpendStats(allByDay, S.month);
    const summary = `<div class="tx-summary" id="tx-summary">
      <span>지출 <b class="num">${won(expTotal)}</b> · 수입 <b class="num">${won(incTotal)}</b></span>
      <span>조건 <b class="num">${filtered.length}</b>건</span>
      <span class="tx-summary-sort">취소·이체 제외 · ${esc(monthLabel(S.month))}</span>
    </div>`;
    const cells = [];
    for (let i = 0; i < firstDow; i++) cells.push('<span class="cal-cell empty" aria-hidden="true"></span>');
    for (let d = 1; d <= dim; d++) {
      const ds = `${S.month}-${pad(d)}`;
      const o = allByDay.get(ds) || { exp: 0, inc: 0 };
      const lv = heatLevelOf(o.exp);
      const dow = new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
      const cls = ['cal-cell', 'hm-' + lv];
      if (dow === 0) cls.push('sun');
      if (dow === 6) cls.push('sat');
      if (ds === today) cls.push('today');
      if (ds === sel) cls.push('selected');
      const heatLbl = lv === 0 ? '무지출' : (lv === 1 ? '1만원 이하' : lv === 2 ? '5만원 이하' : '5만원 초과');
      cells.push(`<button type="button" class="${cls.join(' ')}" data-act="cal-select" data-day="${ds}" data-heat="${lv}" data-exp="${Math.round(o.exp)}" aria-pressed="${ds === sel}" aria-label="${d}일 ${heatLbl}${o.exp ? ' · 지출 ' + won(o.exp) : ''}${o.inc ? ' · 수입 ' + won(o.inc) : ''}">
        <span class="cal-d">${d}</span>
        <span class="cal-amts">${o.exp ? `<span class="cal-exp">-${calCompact(o.exp)}</span>` : ''}${o.inc ? `<span class="cal-inc">+${calCompact(o.inc)}</span>` : ''}</span>
      </button>`);
    }
    const maxBadge = maxDs
      ? `<span class="cal-stat" id="cal-stat-maxspend"><span class="cal-stat-k">최대 지출일</span><b>${niceDate(maxDs)}</b> · ${won(maxExp)}</span>`
      : `<span class="cal-stat" id="cal-stat-maxspend"><span class="cal-stat-k">최대 지출일</span><b>없음</b></span>`;
    let noSpendBadge, streakBadge, longestBadge;
    if (stats.scope === 'future') {
      noSpendBadge = `<span class="cal-stat" id="cal-stat-nospend"><span class="cal-stat-k">무지출</span><b>—</b><small>아직 오지 않은 달</small></span>`;
      streakBadge = `<span class="cal-stat" id="cal-stat-streak"><span class="cal-stat-k">현재 무지출 스트릭</span><b>—</b></span>`;
      longestBadge = `<span class="cal-stat" id="cal-stat-maxstreak"><span class="cal-stat-k">최장</span><b>—</b></span>`;
    } else if (stats.scope === 'today') {
      noSpendBadge = `<span class="cal-stat" id="cal-stat-nospend"><span class="cal-stat-k">이번 달 무지출</span><b>${stats.count}일</b><small>1~${stats.lastDay}일 기준 · 오늘(${Number(today.slice(5, 7))}/${Number(today.slice(8, 10))})까지</small></span>`;
      streakBadge = `<span class="cal-stat" id="cal-stat-streak"><span class="cal-stat-k">현재 무지출 스트릭</span><b>${stats.current}일</b><small>오늘까지 이어짐</small></span>`;
      longestBadge = `<span class="cal-stat" id="cal-stat-maxstreak"><span class="cal-stat-k">최장</span><b>${stats.longest}일</b><small>이 달 최장 연속</small></span>`;
    } else {
      noSpendBadge = `<span class="cal-stat" id="cal-stat-nospend"><span class="cal-stat-k">${mo}월 무지출</span><b>${stats.count}일</b><small>1~${stats.lastDay}일 기준</small></span>`;
      streakBadge = `<span class="cal-stat" id="cal-stat-streak"><span class="cal-stat-k">월말 기준 스트릭</span><b>${stats.current}일</b><small>말일까지 이어짐</small></span>`;
      longestBadge = `<span class="cal-stat" id="cal-stat-maxstreak"><span class="cal-stat-k">최장</span><b>${stats.longest}일</b><small>이 달 최장 연속</small></span>`;
    }
    const legend = `<div class="hm-legend" id="hm-legend" aria-label="소비 히트맵 범례">
      <span class="hm-lg"><i class="hm-sw hm-0"></i>무지출</span>
      <span class="hm-lg"><i class="hm-sw hm-1"></i>~1만</span>
      <span class="hm-lg"><i class="hm-sw hm-2"></i>~5만</span>
      <span class="hm-lg"><i class="hm-sw hm-3"></i>5만+</span>
      <span class="hm-unit">칸 색 = 그날 지출</span>
    </div>`;
    let html = `${summary}
    <section class="card cal-card" id="calendar-card" aria-label="${esc(monthLabel(S.month))} 달력">
      <div class="cal-stats" id="cal-stats">${noSpendBadge}${streakBadge}${longestBadge}${maxBadge}</div>
      <div class="cal-head" aria-hidden="true">${['일', '월', '화', '수', '목', '금', '토'].map((w, i) => `<span class="${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}">${w}</span>`).join('')}</div>
      <div class="cal-grid" id="cal-grid">${cells.join('')}</div>
      ${legend}
      <p class="cal-hint">날짜를 누르면 그날 거래가 아래에 펼쳐져요 · 칸 합계·색은 취소·이체 제외한 이 달 전체 거래 기준${filterActive ? ' (아래 목록만 필터 적용)' : ''}${lockedMonth ? ' · 🔒 마감 잠금된 달이라 거래는 읽기 전용으로 열려요' : ''}</p>
    </section>`;
    if (sel) {
      const dayRows = filtered.filter(t => dateKey(t.occurred_at) === sel)
        .sort((a, b) => String(a.occurred_at).localeCompare(String(b.occurred_at)));
      const o = allByDay.get(sel) || { exp: 0, inc: 0 };
      const canceledN = dayRows.filter(t => isTxCanceled(t)).length;
      const rowFn = S.bulkMode ? txBulkRowHTML : txRowHTML;
      const sumTxt = [o.exp ? '지출 ' + won(o.exp) : '', o.inc ? '수입 ' + won(o.inc) : '', canceledN ? `취소 ${canceledN}건` : ''].filter(Boolean).join(' · ');
      html += `<div class="cal-day" id="cal-day-detail" data-day="${sel}">
        <div class="tx-date-head"><span>${niceDate(sel)} · ${dayRows.length}건${lockedMonth ? ' · 🔒 마감 잠금' : ''}</span><span class="sum">${sumTxt}</span></div>
        ${dayRows.length ? `<div class="tx-group">${dayRows.map(rowFn).join('')}</div>` : `<div class="card"><div class="empty" style="padding:22px">이 날은 거래가 없어요</div></div>`}
      </div>`;
    }
    return html;
  }

  /* ═══════════════ 확인함 초고속 정리 (원클릭 칩 · 추천 일괄 정리 · 규칙 자동 학습) ═══════════════ */
  function recentExpenseCats(limit) {
    const tally = new Map();
    for (const t of (S.tx || [])) {
      if (!t || isTxCanceled(t) || t.type !== 'expense' || !t.category_id) continue;
      tally.set(t.category_id, (tally.get(t.category_id) || 0) + 1);
    }
    const out = [];
    for (const [id] of Array.from(tally.entries()).sort((a, b) => b[1] - a[1])) {
      const c = S.cats.find(x => x.id === id && x.kind !== 'income');
      if (c && !out.some(x => x.id === c.id)) out.push(c);
      if (out.length >= limit) break;
    }
    if (out.length < limit) {
      for (const c of S.cats) {
        if (c.kind === 'income' || out.some(x => x.id === c.id)) continue;
        out.push(c);
        if (out.length >= limit) break;
      }
    }
    return out;
  }
  function reviewQuickCatOf(t) {
    if (!t || t.type === 'transfer' || isTxCanceled(t)) return null;
    const c = suggestCategory(t.merchant);
    return (c && S.cats.some(x => x.id === c.id)) ? c : null;
  }
  function reviewQuickHTML(t) {
    if (isTxCanceled(t)) {
      return `<div class="review-quick" aria-label="빠른 정리"><button type="button" class="qcat-chip cancel" data-act="rev-quick-cancel" data-id="${t.id}">취소로 정리</button></div>`;
    }
    if (t.type === 'transfer') return '';
    const rec = reviewQuickCatOf(t);
    const out = [];
    if (rec) out.push(`<button type="button" class="qcat-chip rec" data-act="rev-quick-cat" data-id="${t.id}" data-cat="${esc(rec.id)}"><span class="qcat-star">추천</span>${esc((rec.icon ? rec.icon + ' ' : '') + rec.name)}</button>`);
    for (const c of recentExpenseCats(rec ? 4 : 5)) {
      if (rec && c.id === rec.id) continue;
      out.push(`<button type="button" class="qcat-chip" data-act="rev-quick-cat" data-id="${t.id}" data-cat="${esc(c.id)}">${esc((c.icon ? c.icon + ' ' : '') + c.name)}</button>`);
    }
    return out.length ? `<div class="review-quick" aria-label="빠른 카테고리">${out.join('')}</div>` : '';
  }
  function reviewSuggestionList() {
    const out = [];
    for (const t of rvVisible()) {
      const c = reviewQuickCatOf(t);
      if (c) out.push({ t, cat: c });
    }
    return out;
  }
  function reviewBulkTargets() {
    return reviewSuggestionList().filter(m => !!m.t.account_id && num(m.t.amount) > 0);
  }
  function sameRuleMerchant(r, merchant) {
    const m = String(merchant || '').trim().toLowerCase();
    if (!m) return false;
    const key = String(r.merchant_key || r.merchant || '').trim().toLowerCase();
    const label = String(r.merchant_label || '').trim().toLowerCase();
    return key === m || label === m;
  }
  // 같은 가맹점 규칙이 이미 있으면 건너뛰고, 없을 때만 ledger_rule_save 로 저장
  async function learnMerchantRule(merchant, catId) {
    const mer = String(merchant || '').trim();
    if (!mer || !catId) return false;
    if ((S.rules || []).some(r => sameRuleMerchant(r, mer))) return false;
    try {
      const r = await rpc('ledger_rule_save', { p_token: S.token, p_merchant: mer, p_category_id: catId });
      if (r && r.ok !== false) {
        S.rules = (S.rules || []).concat([{ merchant_key: mer.toLowerCase(), merchant_label: mer, category_id: catId }]);
        return true;
      }
    } catch (e) { if (e instanceof AuthError) throw e; }
    return false;
  }
  // 확인함 카드 원클릭 분류 — 즉시 저장(+규칙 학습) 후 카드가 0.2초 안에 사라진다
  async function quickClassifyReview(id, catId) {
    const t = (S.review || []).find(x => x.id === id);
    const cat = S.cats.find(c => c.id === catId);
    if (!t || !cat) return;
    if (isTxLocked(t)) { toast(lockMsg(monthOfTx(t), 'edit'), true); return; }
    if (t.type === 'transfer') { toast('이체 거래는 카테고리를 지정할 수 없어요', true); return; }
    const accSel = document.getElementById('rev-acc-' + id);
    const accId = t.account_id || (accSel ? accSel.value : '');
    if (!accId) { toast('계좌·카드를 먼저 선택해 주세요', true); return; }
    if (!(num(t.amount) > 0)) { toast('금액을 확인해 주세요', true); return; }
    const merEl = document.getElementById('rev-mer-' + id);
    const mer = ((merEl && merEl.value.trim()) || t.merchant || '').trim();
    const patch = { category_id: catId, needs_review: false };
    if (!t.account_id) patch.account_id = accId;
    if (mer && mer !== (t.merchant || '')) patch.merchant = mer;
    const card = document.querySelector(`.review-card[data-review-id="${id}"]`);
    if (card && card.classList.contains('removing')) return;
    if (card) card.classList.add('removing');
    try {
      const r = await rpc('ledger_tx_update', { p_token: S.token, p_id: id, p_tx: patch });
      if (!r || r.ok === false) throw new Error((r && r.error) || '저장에 실패했어요');
    } catch (e) {
      if (card) card.classList.remove('removing');
      if (e instanceof AuthError) throw e;
      toast(e && e.message ? e.message : '저장에 실패했어요', true);
      return;
    }
    t.category_id = catId; t.needs_review = false;
    if (patch.merchant) t.merchant = mer;
    if (patch.account_id) t.account_id = accId;
    S.review = S.review.filter(x => x.id !== id);
    if (S.reviewAutoRule) { try { await learnMerchantRule(mer, catId); } catch (e) { if (e instanceof AuthError) throw e; } }
    await new Promise(res => setTimeout(res, 180));
    try { await loadAll(); } catch (e) { handleErr(e); }
    toast(`'${cat.name}'로 정리했어요`);
    render();
  }
  async function quickCancelReview(id) {
    const t = (S.review || []).find(x => x.id === id);
    if (!t) return;
    if (isTxLocked(t)) { toast(lockMsg(monthOfTx(t), 'edit'), true); return; }
    const card = document.querySelector(`.review-card[data-review-id="${id}"]`);
    if (card && card.classList.contains('removing')) return;
    if (card) card.classList.add('removing');
    try {
      const r = await rpc('ledger_tx_update', { p_token: S.token, p_id: id, p_tx: { canceled: true, needs_review: false } });
      if (!r || r.ok === false) throw new Error((r && r.error) || '저장에 실패했어요');
    } catch (e) {
      if (card) card.classList.remove('removing');
      if (e instanceof AuthError) throw e;
      toast(e && e.message ? e.message : '저장에 실패했어요', true);
      return;
    }
    t.canceled = true; t.needs_review = false;
    S.review = S.review.filter(x => x.id !== id);
    await new Promise(res => setTimeout(res, 180));
    try { await loadAll(); } catch (e) { handleErr(e); }
    toast('취소로 정리했어요');
    render();
  }
  /* ── 확인함 추천 일괄 정리 상세 미리보기·수정 모달 (v22) ──
     예전 confirm() 창 대신 추천 대상이 많은(87건 등) 경우에도 한 줄씩 보고 체크·카테고리를 고친 뒤 적용한다. */
  function openReviewQuickModal() {
    const all = reviewSuggestionList();
    const list = reviewBulkTargets();
    const skipped = all.length - list.length;
    if (!list.length) { toast(skipped ? '계좌·금액이 비어 있는 거래뿐이에요. 카드에서 먼저 선택해 주세요' : '추천 카테고리가 있는 거래가 없어요', skipped > 0); return; }
    const items = list.map(m => ({ id: String(m.t.id), t: m.t, rec: m.cat }));
    const sel = {}, catPick = {};
    for (const it of items) { sel[it.id] = true; catPick[it.id] = it.rec.id; }
    openModal({ type: 'rvQuick', items, sel, catPick, q: '', catF: '', invalidCount: skipped, busy: false });
  }
  async function quickClassifyAllReview() { openReviewQuickModal(); }
  function rvQuickFiltered(m) {
    const q = String(m.q || '').trim().toLowerCase();
    return (m.items || []).filter(it => {
      if (m.catF && it.rec.id !== m.catF) return false;
      if (!q) return true;
      const hay = [it.t.merchant, it.t.raw_text, it.t.memo].filter(Boolean).join(' ').toLowerCase();
      return hay.includes(q);
    });
  }
  function rvQuickSelectedCount(m) {
    let n = 0;
    for (const it of (m.items || [])) {
      if (m.sel[it.id] && m.catPick[it.id] && S.cats.some(c => c.id === m.catPick[it.id])) n++;
    }
    return n;
  }
  function rvQuickCatOptionsHTML(selId) {
    const opt = c => `<option value="${esc(c.id)}" ${selId === c.id ? 'selected' : ''}>${esc((c.icon ? c.icon + ' ' : '') + c.name)}</option>`;
    const exp = S.cats.filter(c => c.kind !== 'income');
    const inc = S.cats.filter(c => c.kind === 'income');
    return `<option value="" ${selId ? '' : 'selected'}>건너뛰기(선택 안 함)</option>`
      + (exp.length ? `<optgroup label="지출 카테고리">${exp.map(opt).join('')}</optgroup>` : '')
      + (inc.length ? `<optgroup label="수입 카테고리">${inc.map(opt).join('')}</optgroup>` : '');
  }
  function rvQuickRowHTML(m, it) {
    const t = it.t;
    const id = it.id;
    const checked = !!m.sel[id];
    const picked = m.catPick[id] && S.cats.some(c => c.id === m.catPick[id]) ? m.catPick[id] : '';
    const changed = !!picked && picked !== it.rec.id;
    const skip = checked && !picked;
    const am = accMap();
    const accName = (am[t.account_id] && am[t.account_id].name) || '계좌 미지정';
    const rawLine = String(t.raw_text || t.memo || '').trim();
    return `<div class="rvq-row ${checked ? '' : 'off'} ${changed ? 'changed' : ''} ${skip ? 'skip' : ''}" data-rvq-id="${esc(id)}" data-rec="${esc(it.rec.id)}">
      <label class="rvq-check"><input type="checkbox" data-rvq-check="${esc(id)}" ${checked ? 'checked' : ''} aria-label="${esc(t.merchant || '거래')} 선택"></label>
      <div class="rvq-main">
        <div class="rvq-rtop"><b class="rvq-name">${esc(t.merchant || '(가맹점 미확인)')}</b><span class="rvq-amt num">${won(num(t.amount))}</span></div>
        <div class="rvq-meta">${niceDate(dateKey(t.occurred_at))} ${timeKST(t.occurred_at)} · ${esc(accName)}</div>
        <div class="rvq-ctrls">
          <span class="suggest-chip rvq-badge">추천: ${esc(it.rec.name)}</span>
          <select class="select rvq-cat" data-rvq-cat="${esc(id)}" aria-label="${esc(t.merchant || '거래')} 카테고리">${rvQuickCatOptionsHTML(picked)}</select>
        </div>
        ${rawLine ? `<button type="button" class="rvq-raw" data-act="rvq-raw" data-id="${esc(id)}" title="눌러서 원문 펼치기">${esc(rawLine)}</button>` : ''}
      </div>
    </div>`;
  }
  function rvQuickListHTML(m) {
    const list = rvQuickFiltered(m);
    if (!list.length) return `<div class="empty" style="padding:22px">조건에 맞는 거래가 없어요</div>`;
    return list.map(it => rvQuickRowHTML(m, it)).join('');
  }
  function rvQuickCountsUpdate(m) {
    const M = rvQuickSelectedCount(m);
    const sc = $('#rvq-sel-count'); if (sc) sc.textContent = String(M);
    const btn = $('#rvq-apply');
    if (btn && !m.busy) { btn.textContent = `선택한 ${M}건 정리 적용`; btn.disabled = M === 0; }
  }
  function rvQuickModalUpdate() {
    const m = S.modal; if (!m || m.type !== 'rvQuick') return;
    const box = $('#rvq-list'); if (box) box.innerHTML = rvQuickListHTML(m);
    rvQuickCountsUpdate(m);
  }
  function rvQuickModalHTML(m) {
    const total = (m.items || []).length;
    const M = rvQuickSelectedCount(m);
    const recCats = [];
    for (const it of (m.items || [])) if (!recCats.some(c => c.id === it.rec.id)) recCats.push(it.rec);
    const catF = m.catF || '';
    const opts = `<option value="">전체 추천 카테고리</option>` + recCats.map(c => {
      const n = m.items.filter(it => it.rec.id === c.id).length;
      return `<option value="${esc(c.id)}" ${catF === c.id ? 'selected' : ''}>${esc((c.icon ? c.icon + ' ' : '') + c.name)} (${n})</option>`;
    }).join('');
    return `<div class="modal-backdrop" data-act="modal-backdrop">
      <div class="modal rvq-modal" role="dialog" aria-modal="true" aria-label="추천 일괄 정리 미리보기">
        <div class="modal-head">
          <h3 class="modal-title">추천 일괄 정리</h3>
          <span class="mini-badge rvq-head-n">총 ${total}건</span>
          <button class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button>
        </div>
        <div class="rvq-top">
          <div class="rvq-summary">
            <span class="rvq-stats">총 <b class="num">${total}</b>건 · 선택됨 <b class="num" id="rvq-sel-count">${M}</b>건</span>
            <span class="rvq-selbtns">
              <button type="button" class="btn btn-sm btn-select-all" data-act="rvq-sel-all">전체 선택</button>
              <button type="button" class="btn btn-sm" data-act="rvq-sel-none">전체 해제</button>
            </span>
          </div>
          <div class="rvq-filters">
            <input class="input" id="rvq-q" data-input="rvq-q" value="${esc(m.q || '')}" placeholder="가맹점 검색" autocomplete="off" aria-label="가맹점 검색">
            <select class="select" id="rvq-catf" data-change="rvq-catf" aria-label="추천 카테고리 필터">${opts}</select>
          </div>
          ${m.invalidCount ? `<p class="hint rvq-invalid">계좌·금액이 비어 있는 ${m.invalidCount}건은 건너뛰어요. 카드에서 먼저 선택해 주세요.</p>` : ''}
        </div>
        <div class="rvq-list" id="rvq-list">${rvQuickListHTML(m)}</div>
        <div class="rvq-foot">
          <label class="check rvq-auto-rule"><input type="checkbox" id="rvq-auto-rule" data-change="rvq-auto-rule" ${S.reviewAutoRule ? 'checked' : ''}> 규칙 자동 학습</label>
          <div class="rvq-foot-btns">
            <button type="button" class="btn btn-sm" data-act="modal-close">취소</button>
            <button type="button" class="btn btn-sm btn-primary rvq-apply" id="rvq-apply" data-act="rvq-apply" ${M ? '' : 'disabled'}>선택한 ${M}건 정리 적용</button>
          </div>
        </div>
      </div>
    </div>`;
  }
  async function applyReviewQuickModal() {
    const m = S.modal;
    if (!m || m.type !== 'rvQuick' || m.busy) return;
    const items = m.items || [];
    const targets = items.filter(it => m.sel[it.id] && m.catPick[it.id] && S.cats.some(c => c.id === m.catPick[it.id]));
    const invalid = m.invalidCount || 0;
    const excluded = Math.max(0, items.length - targets.length) + invalid;
    if (!targets.length) { toast('정리할 거래를 선택해 주세요', true); return; }
    const lockedIt = targets.find(it => isTxLocked(it.t));
    if (lockedIt) { toast(lockMsg(monthOfTx(lockedIt.t), 'edit'), true); return; }
    m.busy = true;
    const btn = $('#rvq-apply');
    if (btn) { btn.disabled = true; btn.textContent = `처리 중 (0/${targets.length})...`; }
    const cancelBtn = document.querySelector('#modal-root .rvq-foot [data-act="modal-close"]');
    if (cancelBtn) cancelBtn.disabled = true;
    const autoRule = !!S.reviewAutoRule;
    let ok = 0, fail = 0, k = 0;
    const ruleTargets = new Map();
    const doneIds = new Set();
    // v25: 87건 같은 대량 정리는 4개씩 제한 병렬로 — 순차 대비 체감 속도 개선, 실패·인증 오류 처리는 그대로
    const CONCURRENCY = 4;
    let abortErr = null;
    const queue = targets.slice();
    const worker = async () => {
      while (queue.length && !abortErr) {
        const it = queue.shift();
        const t = it.t; const catId = m.catPick[it.id];
        try {
          const r = await rpc('ledger_tx_update', { p_token: S.token, p_id: t.id, p_tx: { category_id: catId, needs_review: false } });
          if (r && r.ok !== false) {
            t.category_id = catId; t.needs_review = false;
            doneIds.add(String(t.id)); ok++;
            const mer = String(t.merchant || '').trim();
            if (autoRule && mer) ruleTargets.set(mer, catId);
          } else fail++;
        } catch (e) { if (e instanceof AuthError) { abortErr = e; return; } fail++; }
        k++;
        if (btn) btn.textContent = `처리 중 (${k}/${targets.length})...`;
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, targets.length) }, () => worker()));
      if (abortErr) throw abortErr;
      if (autoRule) {
        for (const [mer, cid] of ruleTargets) {
          try { await learnMerchantRule(mer, cid); } catch (e) { if (e instanceof AuthError) throw e; }
        }
      }
    } finally { m.busy = false; }
    if (doneIds.size) S.review = (S.review || []).filter(x => !doneIds.has(String(x.id)));
    S.modal = null; renderModal();
    try { await loadAll(); } catch (e) { handleErr(e); }
    let msg = `정리 ${ok}건 · 제외/건너뜀 ${excluded}건`;
    if (fail) msg += ` · ${fail}건 실패`;
    toast(msg, fail > 0);
    render();
  }
  /* 확인함 보조 관리 — 규칙 자동 학습·보조 버튼을 한 줄에 자연스럽게 감싸는 칩 줄로 (v23 디자인 다이어트) */
  function reviewToolbarHTML(n) {
    const cnt = n == null ? rvVisible().length : n;
    const trashN = (S.rvIgnore.items || []).length;
    const patN = (S.rvIgnore.patterns || []).length;
    return `<div class="rv-toolbar" id="review-toolbar">
      <div class="rv-manage">
        ${cnt ? `<label class="check review-auto-rule rv-chip rv-auto-chip" title="카테고리를 지정하면 같은 가맹점 자동 분류 규칙도 함께 저장해요"><input type="checkbox" id="rv-auto-rule" data-change="rv-auto-rule" ${S.reviewAutoRule ? 'checked' : ''}><span>규칙 자동 학습</span></label>` : ''}
        <button type="button" class="btn btn-sm rv-chip rv-add-btn" data-act="open-tx-add">+ 직접 추가</button>
        ${cnt ? `<button type="button" class="btn btn-sm rv-chip rv-bulk-btn ${S.rvBulkMode ? 'btn-primary' : ''}" data-act="rv-bulk-toggle">${S.rvBulkMode ? '선택 관리 종료' : '선택 관리'}</button>` : ''}
        <button type="button" class="btn btn-sm rv-chip rv-trash-btn" data-act="rv-trash-open">복구함 (${trashN})</button>
        <button type="button" class="btn btn-sm rv-chip rv-rules-btn" data-act="rv-rules-open">수집 제외 규칙 (${patN}개)</button>
        ${S.rvBulkMode && cnt ? `<button type="button" class="btn btn-sm btn-select-all rv-span2" data-act="rv-bulk-select-all">${bulkSelectAllLabel('rv')}</button>` : ''}
      </div>
    </div>`;
  }

  function txResultsHTML() {
    if (S.txView === 'merchant') return merchantGroupsHTML();
    if (S.txView === 'calendar') return calendarHTML();
    const rowFn = S.bulkMode ? txBulkRowHTML : txRowHTML;
    const filtered = applyFilters(S.tx);
    const f = S.filters;
    const exp = sum(filtered.filter(t => !isTxCanceled(t) && t.type === 'expense').map(t => t.amount));
    const inc = sum(filtered.filter(t => !isTxCanceled(t) && t.type === 'income').map(t => t.amount));
    const canceledN = filtered.filter(t => isTxCanceled(t)).length;
    const summary = `<div class="tx-summary" id="tx-summary">
      <span>조건 <b class="num">${filtered.length}</b>건 / 전체 <b class="num">${S.tx.length}</b>건</span>
      <span>지출 <b class="num">${won(exp)}</b> · 수입 <b class="num">${won(inc)}</b>${canceledN ? ` · 취소 ${canceledN}건` : ''}</span>
      <span class="tx-summary-sort">정렬 ${esc(SORT_LABEL[f.sort || 'new'])}${f.excluded ? ' · 실적 제외만' : ''}</span>
    </div>`;
    if (!filtered.length) {
      const hasAny = S.tx.length > 0;
      return summary + `<div class="card">${hasAny
        ? nextEmptyHTML('🔎', '조건에 맞는 거래가 없어요', '필터를 바꾸거나 초기화해 보세요.', '<button class="btn btn-sm btn-primary" data-act="tx-filter-reset">↺ 필터 초기화</button>')
        : nextEmptyHTML('🧾', '이 달에는 거래가 없어요', '거래를 추가하거나 카드 명세서를 가져오면 여기에 쌓여요.', '<button class="btn btn-sm btn-primary" data-act="open-tx-add">+ 거래 추가</button><button class="btn btn-sm" data-act="open-import">📥 명세서 가져오기</button>')}</div>`;
    }
    const s = f.sort || 'new';
    if (s === 'amount_desc' || s === 'amount_asc') {
      return summary + `<div class="tx-group" data-sorted="amount">${filtered.map(rowFn).join('')}</div>`;
    }
    const groups = {};
    for (const t of filtered) { const ds = dateKey(t.occurred_at); (groups[ds] = groups[ds] || []).push(t); }
    const keys = Object.keys(groups).sort((a, b) => s === 'old' ? a.localeCompare(b) : b.localeCompare(a));
    return summary + keys.map(ds => {
      const rows = groups[ds].slice().sort((a, b) => s === 'old' ? String(a.occurred_at).localeCompare(String(b.occurred_at)) : String(b.occurred_at).localeCompare(String(a.occurred_at)));
      const dayExp = sum(rows.filter(t => !isTxCanceled(t) && t.type === 'expense').map(t => t.amount));
      return `<div class="tx-date-head"><span>${niceDate(ds)}</span><span class="sum">${dayExp ? '지출 ' + won(dayExp) : ''}</span></div>
        <div class="tx-group">${rows.map(rowFn).join('')}</div>`;
    }).join('');
  }

  function fmtPct(p) { return String(Math.round(p * 10) / 10); }

  function merchantGroupsHTML() {
    const filtered = applyFilters(S.tx);
    const expTx = filtered.filter(t => !isTxCanceled(t) && t.type === 'expense');
    const total = sum(expTx.map(t => num(t.amount)));
    const cm = catMap();
    const map = new Map();
    for (const t of expTx) {
      const g = classifyMerchantGroup(t.merchant, cm[t.category_id] || null);
      let o = map.get(g.key);
      if (!o) { o = { g, list: [], total: 0 }; map.set(g.key, o); }
      o.list.push(t); o.total += num(t.amount);
    }
    const groups = Array.from(map.values()).sort((a, b) => b.total - a.total || b.list.length - a.list.length);
    const summary = `<div class="tx-summary" id="tx-summary">
      <span>지출 <b class="num">${expTx.length}</b>건 · 합계 <b class="num">${won(total)}</b></span>
      <span>결제처 그룹 <b class="num">${groups.length}</b>개</span>
      <span class="tx-summary-sort">취소·이체 제외 · ${esc(monthLabel(S.month))}</span>
    </div>`;
    if (!expTx.length) return summary + `<div class="card">${S.tx.length
      ? nextEmptyHTML('🛍', '모아볼 지출이 없어요', '이 달에 취소·이체를 뺀 지출 거래가 없어요. 필터를 바꿔 보세요.', '<button class="btn btn-sm btn-primary" data-act="tx-filter-reset">↺ 필터 초기화</button>')
      : nextEmptyHTML('🛍', '모아볼 지출이 없어요', '거래를 추가하거나 명세서를 가져오면 결제처별로 묶어 드려요.', '<button class="btn btn-sm btn-primary" data-act="open-tx-add">+ 거래 추가</button><button class="btn btn-sm" data-act="open-import">📥 명세서 가져오기</button>')}</div>`;
    const rowFn = S.bulkMode ? txBulkRowHTML : txRowHTML;
    return summary + `<div class="mg-list">${groups.map(o => merchantGroupHTML(o, total, rowFn)).join('')}</div>`;
  }

  function merchantGroupHTML(o, total, rowFn) {
    const g = o.g;
    const pct = total > 0 ? o.total / total * 100 : 0;
    const open = !!S.mExpand[g.key];
    const rows = o.list.slice().sort((a, b) => String(b.occurred_at || '').localeCompare(String(a.occurred_at || '')));
    const byMerchant = new Map();
    for (const t of o.list) {
      const nm = String(t.merchant || '').trim() || '(가맹점 없음)';
      let c = byMerchant.get(nm); if (!c) { c = { name: nm, n: 0, amt: 0 }; byMerchant.set(nm, c); }
      c.n++; c.amt += num(t.amount);
    }
    const chips = Array.from(byMerchant.values()).sort((a, b) => b.amt - a.amt || b.n - a.n).slice(0, 5);
    return `<section class="mg-card ${open ? 'open' : ''}" data-group="${g.key}">
      <button class="mg-head" data-act="mg-toggle" data-key="${g.key}" aria-expanded="${open}">
        <span class="mg-ico">${g.icon}</span>
        <span class="mg-main">
          <span class="mg-top"><b class="mg-name">${esc(g.name)}</b><span class="mg-count">${o.list.length}건</span><span class="mg-meta">비중 ${fmtPct(pct)}%</span></span>
          <span class="mg-bar"><span style="width:${Math.max(2, Math.min(100, Math.round(pct)))}%"></span></span>
        </span>
        <span class="mg-amt num">${won(o.total)}</span>
        <span class="mg-caret" aria-hidden="true">${open ? '▴' : '▾'}</span>
      </button>
      ${open ? `<div class="mg-detail">
        <div class="mg-chips" aria-label="상위 세부 결제처">${chips.map(c => `<span class="mg-chip"><b>${esc(c.name)}</b> ${c.n}건 · ${won(c.amt)}</span>`).join('')}</div>
        <div class="mg-txs">${rows.map(rowFn || txRowHTML).join('')}</div>
      </div>` : ''}
    </section>`;
  }

  function cancelFixBannerHTML() {
    const pending = S.tx.filter(t => !t.canceled && isTxCanceled(t)); // 메모엔 취소일이 있는데 DB엔 아직 미취소
    if (!pending.length) return '';
    return `<div class="cancel-fix-banner slim" id="cancel-fix-banner" role="status">
      <span class="cfb-txt"><b>취소일 메모 ${pending.length}건 발견</b><span class="cfb-sub"> · DB엔 미취소</span></span>
      <button class="btn btn-primary btn-sm cfb-btn" data-act="cancel-fix-run" ${S.cancelFixBusy ? 'disabled' : ''}>${S.cancelFixBusy ? '반영 중…' : 'DB에 취소 반영'}</button>
    </div>`;
  }

  function txHTML() {
    const activeAll = S.tx.filter(t => !isTxCanceled(t));
    const monthExpense = sum(activeAll.filter(t => t.type === 'expense').map(t => t.amount));
    const monthIncome = sum(activeAll.filter(t => t.type === 'income').map(t => t.amount));
    const live = S.accounts.filter(a => !a.archived);
    const f = S.filters;
    const view = S.txView || 'list';
    const fActive = (f.type !== 'all' ? 1 : 0) + (f.account !== 'all' ? 1 : 0) + (f.cat !== 'all' ? 1 : 0) + (String(f.q || '').trim() ? 1 : 0) + (f.excluded ? 1 : 0) + ((f.cancel || 'all') !== 'all' ? 1 : 0) + ((f.sort || 'new') !== 'new' ? 1 : 0);
    return `
    <div class="page-head tx-head">
      <div><div class="page-title">거래내역</div><div class="page-sub">지출 ${won(monthExpense)} · 수입 ${won(monthIncome)}${isMonthLocked(S.month) ? ' · 🔒 마감 잠금된 달' : ''}</div></div>
      <div class="head-actions">${monthNav()}${S.month !== nowMonthKST() ? '<button class="btn btn-sm" data-act="month-now">이번 달</button>' : ''}<button class="btn btn-primary btn-sm" data-act="open-tx-add">+ 거래</button></div>
    </div>
    ${helpBannerHTML('tx')}
    ${monthLockBarHTML(S.month)}
    ${cancelFixBannerHTML()}
    ${similarBannerHTML(S.tx, 'tx')}
    ${dupBannerHTML(S.tx, 'tx')}
    ${dupCleanNoteHTML(S.tx, 'tx')}
    <div class="tx-tools">
      <div class="seg tx-view-switch" role="tablist" aria-label="거래 보기 방식">
        <button class="${view === 'list' ? 'on' : ''}" data-act="tx-view" data-val="list" role="tab" aria-selected="${view === 'list'}" title="목록 보기">목록</button>
        <button class="${view === 'merchant' ? 'on' : ''}" data-act="tx-view" data-val="merchant" role="tab" aria-selected="${view === 'merchant'}" title="결제처별 모아보기">모아보기</button>
        <button class="${view === 'calendar' ? 'on' : ''}" data-act="tx-view" data-val="calendar" role="tab" aria-selected="${view === 'calendar'}" title="달력 보기">달력</button>
      </div>
    </div>
    <div class="tx-actions">
      <button class="btn btn-sm ${S.bulkMode ? 'btn-primary' : ''}" data-act="tx-bulk-toggle">${S.bulkMode ? '선택 관리 종료' : '선택 관리'}</button>
      ${S.bulkMode ? `<button class="btn btn-sm btn-select-all" data-act="tx-bulk-select-all">${bulkSelectAllLabel('tx')}</button>` : ''}
      <button class="btn btn-sm tx-filter-toggle ${S.txFiltersOpen ? 'on' : ''} ${fActive ? 'has-filter' : ''}" data-act="tx-filters-toggle" aria-expanded="${S.txFiltersOpen ? 'true' : 'false'}" aria-controls="tx-filters">필터${fActive ? `<span class="filter-dot num">${fActive}</span>` : ''} <span class="caret" aria-hidden="true">${S.txFiltersOpen ? '▴' : '▾'}</span></button>
      <button class="btn btn-sm btn-ghost tx-more-toggle ${S.txMoreOpen ? 'on' : ''}" data-act="tx-more-toggle" aria-expanded="${S.txMoreOpen ? 'true' : 'false'}">더보기 <span class="caret" aria-hidden="true">${S.txMoreOpen ? '▴' : '▾'}</span></button>
      ${S.txMoreOpen ? `<div class="tx-more" id="tx-more">
        <button class="btn btn-sm" data-act="csv-open">📤 CSV 내보내기</button>
        <button class="btn btn-sm" data-act="tpl-list">🔁 고정 템플릿</button>
      </div>` : ''}
    </div>
    ${S.txFiltersOpen ? `<div class="filters" id="tx-filters">
      <div class="seg">
        ${['all', 'expense', 'income', 'transfer'].map(v => `<button class="${f.type === v ? 'on' : ''}" data-act="set-filter" data-key="type" data-val="${v}">${v === 'all' ? '전체' : TYPE_LABEL[v]}</button>`).join('')}
      </div>
      <select class="select" data-change="f-account" aria-label="계좌·카드 선택">
        <option value="all">전체 계좌·카드</option>
        ${live.map(a => `<option value="${a.id}" ${f.account === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}
      </select>
      <select class="select" data-change="f-cat" aria-label="카테고리 선택">
        <option value="all">전체 카테고리</option>
        <option value="_none" ${f.cat === '_none' ? 'selected' : ''}>미분류</option>
        ${S.cats.map(c => `<option value="${c.id}" ${f.cat === c.id ? 'selected' : ''}>${esc((c.icon ? c.icon + ' ' : '') + c.name)}</option>`).join('')}
      </select>
      <select class="select" data-change="f-cancel" aria-label="취소건 선택">
        <option value="all" ${(f.cancel || 'all') === 'all' ? 'selected' : ''}>취소건: 전체</option>
        <option value="exclude" ${f.cancel === 'exclude' ? 'selected' : ''}>취소 제외</option>
        <option value="only" ${f.cancel === 'only' ? 'selected' : ''}>취소만</option>
      </select>
      <select class="select" data-change="f-sort" aria-label="정렬">
        ${Object.keys(SORT_LABEL).map(k => `<option value="${k}" ${(f.sort || 'new') === k ? 'selected' : ''}>${SORT_LABEL[k]}</option>`).join('')}
      </select>
      <input class="input" id="tx-search" data-input="f-q" placeholder="가맹점·메모 검색" value="${esc(f.q)}">
      <label class="check filter-check"><input type="checkbox" data-change="f-excluded" ${f.excluded ? 'checked' : ''}> 실적 제외만</label>
      <button class="btn btn-sm" data-act="tx-filter-reset">↺ 필터 초기화</button>
    </div>` : ''}
    <div class="v20-chip-scroll" id="v20-cat-chip-wrap">
      <div class="v20-chip-row" id="v20-cat-chips" role="tablist" aria-label="카테고리 빠른 필터">
        <button class="v20-chip ${f.cat === 'all' ? 'on' : ''}" data-act="set-filter" data-key="cat" data-val="all" role="tab" aria-selected="${f.cat === 'all'}">전체</button>
        <button class="v20-chip ${f.cat === '_none' ? 'on' : ''}" data-act="set-filter" data-key="cat" data-val="_none" role="tab" aria-selected="${f.cat === '_none'}">미분류</button>
        ${S.cats.map(c => `<button class="v20-chip ${f.cat === c.id ? 'on' : ''}" data-act="set-filter" data-key="cat" data-val="${c.id}" role="tab" aria-selected="${f.cat === c.id}">${esc((c.icon ? c.icon + ' ' : '') + c.name)}</button>`).join('')}
      </div>
      <span class="v20-chip-fade" aria-hidden="true">›</span>
    </div>
    <div id="tx-results">${txResultsHTML()}</div>${bulkBarHTML('tx')}`;
  }

  // v20 ⑩: 카테고리 칩이 오른쪽으로 더 넘칠 때만 페이드 + › 힌트를 보여준다.
  function updateChipFade() {
    const cr = $('#v20-cat-chips'), wrap = $('#v20-cat-chip-wrap');
    if (!cr || !wrap) return;
    wrap.classList.toggle('has-more', cr.scrollWidth - cr.clientWidth - cr.scrollLeft > 4);
  }
  function bindChipScroll() {
    const cr = $('#v20-cat-chips');
    if (!cr) return;
    cr.addEventListener('scroll', updateChipFade, { passive: true });
    updateChipFade();
  }
  window.addEventListener('resize', updateChipFade);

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
    ${cardPerfSectionHTML()}
    <div class="metric-grid">
      <div class="metric"><div class="m-label">🏦 유동 잔액</div><div class="m-value num">${won(st.liquidBalance)}</div><div class="m-sub">은행·현금</div></div>
      <div class="metric warn"><div class="m-label">💳 카드 사용액</div><div class="m-value num">${won(st.instActive.length ? sum(S.accounts.filter(a => !a.archived && a.kind === 'card').map(a => a.balance)) : sum(S.accounts.filter(a => !a.archived && a.kind === 'card').map(a => a.balance)))}</div><div class="m-sub">결제 예정</div></div>
      <div class="metric warn"><div class="m-label">🏦 대출금 잔액</div><div class="m-value num">${won(st.loanBalance)}</div><div class="m-sub">월 이자 ${won(st.interestPayment)}</div></div>
      <div class="metric"><div class="m-label">🔒 비가용자금</div><div class="m-value num">${won(st.nonAvailable)}</div><div class="m-sub">묶인 돈</div></div>
    </div>
    <section class="card" id="inst-card">
      <div class="card-head"><h3 class="card-title">📅 할부 완납 예정표</h3><span class="card-more">${st.instActive.length}건 진행 중 · 월 ${won(st.instMonthly)}</span></div>
      ${installmentScheduleHTML()}
    </section>
    ${group('은행 · 현금', banks, '아직 등록한 은행·현금 계좌가 없어요. 위 <b>+ 계좌·카드·대출 추가</b>로 먼저 넣으면 예상 잔액이 계산돼요.')}
    ${group('카드', cards, '등록된 카드가 없어요')}
    ${group('대출', loans, '등록된 대출이 없어요. 대출이 있으면 <b>+ 계좌·카드·대출 추가</b>에서 금리·월 이자와 함께 넣어 주세요.')}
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
        ${S.rvBulkMode ? `<label class="bulk-check"><input type="checkbox" data-bulk-rv="${t.id}" ${S.rvBulkSel[t.id] ? 'checked' : ''} aria-label="${esc(t.merchant || '알림')} 선택"></label>` : ''}
        <div class="review-title">${esc(t.merchant || '(가맹점 미확인)')} <span class="mini-badge">${TYPE_LABEL[t.type] || t.type}</span>${isTxCanceled(t) ? '<span class="mini-badge">취소</span>' : ''}${isTxLocked(t) ? '<span class="mini-badge lock">🔒 마감 잠금</span>' : ''}${t.is_date_shared ? '<span class="mini-badge date">💙 데이트</span>' : ''}${amount <= 0 ? '<span class="mini-badge review">금액 확인</span>' : ''}${!t.account_id ? '<span class="mini-badge review">계좌 확인</span>' : ''}</div>
        <div class="review-date">${niceDate(dateKey(t.occurred_at))} ${timeKST(t.occurred_at)}</div>
      </div>
      ${t.raw_text ? `<pre class="review-raw">${esc(t.raw_text)}</pre>` : ''}
      ${t.memo ? `<p class="hint review-memo">메모: ${esc(t.memo)}</p>` : ''}
      ${reviewSuggestHTML(t)}
      <div class="review-grid">
        <div><label>카테고리</label><select class="select" id="rev-cat-${t.id}"><option value="">선택 안 함</option>${catOpts}</select></div>
        <div><label>계좌·카드</label><select class="select" id="rev-acc-${t.id}"><option value="">계좌 선택</option>${accOpts}</select></div>
        <div><label>금액(원)</label><input class="input num" id="rev-amt-${t.id}" type="number" inputmode="numeric" min="0" value="${amount > 0 ? amount : ''}" placeholder="금액"></div>
        <div class="span2" style="grid-column:span 2"><label>가맹점</label><input class="input" id="rev-mer-${t.id}" value="${esc(t.merchant || '')}" placeholder="가맹점명"></div>
        <div style="display:flex;align-items:flex-end;padding-bottom:5px">
          <label class="check"><input type="checkbox" id="rev-rem-${t.id}" checked> 이 가맹점 기억하기</label>
        </div>
      </div>
      ${reviewQuickHTML(t)}
      <div class="review-foot">
        <span style="font-size:12px;color:var(--muted)">${t.source === 'import' ? '명세서 가져오기' : '알림 자동입력'} · ${esc((am[t.account_id] && am[t.account_id].name) || '계좌 미지정')}</span>
        <div class="review-actions">
          <button class="btn btn-sm btn-ghost" data-act="rev-exclude" data-id="${t.id}">제외</button>
          <button class="btn btn-sm btn-danger" data-act="review-del" data-id="${t.id}">삭제</button>
          <button class="btn btn-sm btn-primary" data-act="review-save" data-id="${t.id}">확인 저장</button>
        </div>
      </div>
    </div>`;
  }

  function reviewHTML() {
    const list = rvVisible();
    const n = list.length;
    const targets = reviewBulkTargets().length;
    let body = '';
    if (!n) {
      body = `<div class="card">${nextEmptyHTML('🎉', '확인할 알림이 없어요', '새 결제 알림이 들어오면 여기에 쌓여요.<br>카테고리를 고르고 <b>확인 저장</b>을 누르면 같은 가맹점은 다음부터 자동 분류돼요.', '<button class="btn btn-sm btn-primary" data-act="open-tx-add">+ 거래 직접 추가</button><button class="btn btn-sm" data-act="tab" data-tab="settings">MacroDroid 연결 설정 →</button>')}</div>`;
    } else if (S.rvView === 'group') {
      const bg = buildReviewGroups(list);
      body = (bg.groups.length
        ? bg.groups.map(reviewGroupCardHTML).join('')
        : `<div class="card"><div class="empty" style="padding:20px">비슷한 알림이 2건 이상 모이면 여기에서 묶여 보여요</div></div>`)
        + (bg.singles.length ? `<div class="rv-singles-head">그 외 1건짜리 알림 ${bg.singles.length}건</div>` + bg.singles.map(reviewCardHTML).join('') : '');
    } else {
      body = list.map(reviewCardHTML).join('');
    }
    return `
    <div class="page-head">
      <div><div class="page-title">알림 확인함</div><div class="page-sub">확인할 내역 ${n}건 ${ignoreSyncSlotHTML()}</div></div>
    </div>
    ${helpBannerHTML('review')}
    <div class="rv-topbar">
      <div class="rv-seg" role="tablist" aria-label="확인함 보기 방식">
        <button type="button" class="rv-seg-btn ${S.rvView === 'each' ? 'on' : ''}" data-act="rv-view" data-val="each" role="tab" aria-selected="${S.rvView === 'each'}">개별 보기</button>
        <button type="button" class="rv-seg-btn ${S.rvView === 'group' ? 'on' : ''}" data-act="rv-view" data-val="group" role="tab" aria-selected="${S.rvView === 'group'}">묶어보기</button>
      </div>
      ${n ? `<button type="button" class="btn btn-primary rv-quick-all" data-act="rv-quick-all" ${(targets && !S.rvQuickBusy) ? '' : 'disabled'}>${S.rvQuickBusy ? '정리하는 중…' : `추천 일괄 정리 (${targets}건)`}</button>` : ''}
    </div>
    ${reviewToolbarHTML(n)}
    ${n ? dupBannerHTML(list, 'review') : ''}
    ${n ? dupCleanNoteHTML(list, 'review') : ''}
    ${n ? similarBannerHTML(list, 'review') : ''}
    ${body}${n ? bulkBarHTML('rv') : ''}`;
  }

  /* ═══════════════ settings ═══════════════ */
  let settingsSecret = {}; // 민감 정보 원문은 JS 메모리에만 두고 DOM 에는 [보기] 때만 넣는다 (v20)
  function settingsHTML() {
    const webhookUrl = CFG.url + CFG.functionsPath + 'ingest_notification';
    const secret = (S.me && S.me.webhook_secret) || '';
    const apikey = CFG.key;
    const headersText = `apikey: ${apikey}\nContent-Type: application/json`;
    const bodyTemplate = JSON.stringify({
      p_secret: secret, p_title: '{not_title}', p_body: '{notification}',
      p_app: '{not_app_name}', p_package: '{not_app_package}',
    }, null, 2);
    const curlCmd = [
      `curl -X POST '${webhookUrl}' \\`,
      `  -H 'apikey: ${apikey}' \\`,
      `  -H 'Content-Type: application/json' \\`,
      `  -d '{"p_secret":"${secret}","p_title":"신한카드","p_body":"홍길동님 12,000원 일시불 승인 스타벅스 12/21 14:30","p_app":"신한카드"}'`,
    ].join('\n');
    const MASK = LedgerV20.MASK;
    settingsSecret = { secret, apikey, headers: headersText, body: bodyTemplate, curl: curlCmd };
    const maskedMap = {
      secret: MASK, apikey: MASK,
      headers: `apikey: ${MASK}\nContent-Type: application/json`,
      body: bodyTemplate.split(secret || '\u0000').join(MASK).split(apikey).join(MASK),
      curl: curlCmd.split(secret || '\u0000').join(MASK).split(apikey).join(MASK),
    };
    const sb = (key, kind) => LedgerV20.secretBlockHTML(key, kind, settingsSecret[key], maskedMap[key], !!S.reveal[key]);
    const cm = catMap();
    return `
    <div class="page-head"><div><div class="page-title">설정</div><div class="page-sub">예산·고정 템플릿·PWA·MacroDroid 웹훅·PIN·카테고리·자동 분류</div></div></div>
    <div class="settings-grid">
      ${budgetSettingsCardHTML()}
      ${categoryBudgetSettingsHTML()}
      ${templatesCardHTML()}
      ${pwaSettingsCardHTML()}
      ${localSettingsCardHTML()}
      ${syncSettingsCardHTML()}
      <section class="card" id="webhook-card">
        <div class="card-head"><h3 class="card-title">📲 자동 등록 연동 · MacroDroid 결제 알림</h3><span class="mini-badge date">민감 정보 가림</span></div>
        <p class="hint" style="margin-bottom:10px">🔒 앱 키·알림 비밀번호는 <b>••••••••</b>로 가려져 있어요. <b>보기</b>를 누를 때만 이 화면에 보여요.</p>
        <div class="field"><label>알림을 받을 주소 (웹훅 URL)</label>
          <div class="link-box"><code id="wh-url">${esc(webhookUrl)}</code><button class="btn btn-sm" data-act="copy" data-val="${esc(webhookUrl)}">복사</button></div>
        </div>
        <div class="field"><label>앱 키 (apikey)</label>${sb('apikey', 'code')}</div>
        <div class="field"><label>알림 비밀번호 (webhook_secret)</label>${sb('secret', 'code')}</div>
        <div class="field"><label>요청 정보 (헤더)</label>${sb('headers', 'block')}</div>
        <div class="field"><label>본문 예시 (JSON)</label>${sb('body', 'block')}</div>
        <details style="margin-bottom:12px">
          <summary style="cursor:pointer;font-size:13px;color:var(--sub);font-weight:700">컴퓨터에서 시험해 보기 (curl)</summary>
          <div style="margin-top:8px">${sb('curl', 'block')}</div>
        </details>
        <div class="field"><label>MacroDroid 설정 3단계</label>
          <ol class="steps">
            <li><b>트리거 추가</b> — 새 매크로에서 트리거 <b>알림 수신(Notification Received)</b>을 추가하고 카드사 앱(신한·국민·현대·삼성·하나·롯데·우리 등)·간편결제 앱(토스·카카오페이·네이버페이)·은행 앱(국민·신한·토스뱅크·카카오뱅크 등)을 선택하세요. 앱마다 트리거를 여러 개 추가해도 돼요.</li>
            <li><b>동작 추가 → HTTP 요청(POST)</b> — 주소는 위 '알림을 받을 주소', 헤더·본문은 위 [보기]로 확인해 붙여넣으세요. <code>{not_title}</code>·<code>{notification}</code>·<code>{not_app_name}</code>·<code>{not_app_package}</code>는 MacroDroid 매직텍스트라 실행할 때 실제 알림 내용으로 바뀝니다.</li>
            <li><b>실제 결제·입금 알림으로 확인</b> — 이 앱의 <b>알림 확인함</b>에 자동으로 들어와요. 카테고리를 고르고 <b>이 가맹점 기억하기</b>를 체크하면 같은 가맹점은 다음부터 자동 분류돼요. 계좌·카드의 <b>키워드</b>(예: 신한카드, 1234)를 넣어야 해당 계좌로 자동 매칭돼요.</li>
          </ol>
        </div>
        <div class="field"><label>알림 비밀번호 바꾸기 (8자 이상)</label>
          <div class="link-box"><input class="input" id="new-secret" type="password" autocomplete="new-password" placeholder="바꿀 때만 새 비밀번호 입력" style="flex:1;min-width:200px;height:42px;border-radius:12px"><button class="btn btn-sm btn-primary" data-act="save-secret">저장</button></div>
          <p class="hint" style="margin-top:6px">지금 쓰는 비밀번호는 화면에 적혀 있지 않아요. 바꿀 때만 새로 입력하면 돼요.</p>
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

      <section class="card" id="cat-manage-card">
        <div class="card-head"><h3 class="card-title">🏷 카테고리 관리</h3><button type="button" class="btn btn-sm cat-merge-open-btn" data-act="cat-merge-open">🔀 카테고리 합치기</button></div>
        ${(() => {
          const qc = QUICK_CATS.filter(quickCatAvailable);
          return qc.length ? `<div class="quick-cat-wrap">
            <div class="quick-cat-label">자주 쓰는 카테고리 바로 추가</div>
            <div class="quick-cats">${qc.map(p => `<button type="button" class="suggest-chip add quick-cat-chip" data-act="cat-quick-add" data-for="settings" data-name="${esc(p.name)}" data-icon="${esc(p.icon)}" data-color="${esc(p.color)}" data-kind="${esc(p.kind)}">+ ${esc(p.icon)} ${esc(p.name)}</button>`).join('')}</div>
          </div>` : '';
        })()}
        <div class="cat-manage-list" id="cat-manage-list">
          ${S.cats.length ? S.cats.map(c => `<div class="cat-manage-row" data-cat-id="${esc(c.id)}">
            <span class="cat-manage-ico" style="background:${hexToSoft(c.color)}">${esc(c.icon || '🏷')}</span>
            <span class="cat-manage-main"><b>${esc(c.name)}</b><small>${c.kind === 'income' ? '수입' : '지출'}${c.kind === 'income' ? '' : ''}</small></span>
            <button type="button" class="btn btn-sm cat-edit-btn" data-act="cat-edit-open" data-id="${esc(c.id)}">수정</button>
            <button type="button" class="icon-btn cat-del-btn" data-act="del-cat" data-id="${esc(c.id)}" aria-label="${esc(c.name)} 삭제">✕</button>
          </div>`).join('') : '<p class="hint">카테고리가 없어요.</p>'}
        </div>
        <div class="field-row" style="margin-top:12px">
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

      ${LedgerV20.v20SettingsCardHTML()}
    </div>

    ${LedgerV20.dangerZoneHTML()}`;
  }

  /* ═══════════════ 카테고리 수정·합치기 (v23) ═══════════════
     DB에 카테고리 수정/병합 RPC가 없어 기존 RPC만 조합한다:
     ledger_category_add(새 카테고리) → ledger_tx_update(거래 이전) → ledger_rule_save(규칙 이전) →
     로컬 예산·템플릿 이전 → 모든 이전이 성공한 경우에만 ledger_category_delete(원본 삭제). */
  function kindOfCat(c) { return c && c.kind === 'income' ? 'income' : 'expense'; }
  function countByCategory(list) {
    const out = {};
    for (const t of (list || [])) {
      if (!t || !t.category_id) continue;
      const id = String(t.category_id);
      out[id] = (out[id] || 0) + 1;
    }
    return out;
  }
  function setCatModalProgress(m, text) {
    m.step = text;
    const el = $('#cat-modal-progress');
    if (el) { el.hidden = false; el.textContent = text; }
  }
  function applyCategoryPrefsMove(srcCats, target, mode) {
    let changed = false;
    const cb = S.prefs.categoryBudgets || (S.prefs.categoryBudgets = {});
    if (mode === 'rename') {
      const src = srcCats[0];
      const v = num(cb[src.name]);
      if (v > 0) {
        cb[target.name] = Math.max(num(cb[target.name]), v);
        if (src.name !== target.name) delete cb[src.name];
        changed = true;
      }
    } else {
      let total = 0;
      for (const s of srcCats) { const v = num(cb[s.name]); if (v > 0) total += v; }
      for (const s of srcCats) { if (s.name !== target.name && cb[s.name] != null) { delete cb[s.name]; changed = true; } }
      if (total > 0) { cb[target.name] = num(cb[target.name]) + total; changed = true; }
    }
    const srcIds = new Set(srcCats.map(c => String(c.id)));
    for (const tpl of (S.prefs.templates || [])) {
      if (tpl && tpl.categoryId && srcIds.has(String(tpl.categoryId))) { tpl.categoryId = String(target.id); changed = true; }
    }
    if (changed) savePrefs();
    return changed;
  }
  // 전체 기간 거래 목록 — 카테고리 이전 대상과 영향 미리보기에 쓴다. RPC 목록 + 앱이 들고 있는 목록을 합쳐 빠짐없이.
  async function collectAllTx() {
    const from = new Date('2000-01-01T00:00:00+09:00').toISOString();
    const to = new Date('2100-01-01T00:00:00+09:00').toISOString();
    const r = await rpc('ledger_tx_list', { p_token: S.token, p_from: from, p_to: to });
    if (!r || r.ok === false) throw new Error((r && r.error) || '거래 목록을 불러오지 못했어요');
    const map = new Map();
    const add = list => { for (const t of (list || [])) if (t && t.id != null) map.set(String(t.id), t); };
    add(r.transactions || []);
    add(S.tx);
    add(S.trend && S.trend.tx);
    add(S.review);
    return Array.from(map.values());
  }
  async function migrateCategoryRefs(srcCats, target, ctx) {
    const srcIds = new Set(srcCats.map(c => String(c.id)));
    const allTx = await collectAllTx();
    const moved = allTx.filter(t => t && t.category_id && srcIds.has(String(t.category_id)));
    const total = moved.length;
    let txOk = 0, txFail = 0;
    if (ctx && ctx.progress) ctx.progress(0, total, '이전 중');
    for (let i = 0; i < moved.length; i++) {
      const t = moved[i];
      try {
        const r = await rpc('ledger_tx_update', { p_token: S.token, p_id: t.id, p_tx: { category_id: target.id } });
        if (r && r.ok !== false) { txOk++; t.category_id = target.id; } else txFail++;
      } catch (e) { if (e instanceof AuthError) throw e; txFail++; }
      if (ctx && ctx.progress) ctx.progress(i + 1, total, '이전 중');
    }
    // 거래 이전 중 하나라도 실패하면 규칙·예산·삭제로 넘어가지 않고 안전하게 중단한다
    if (txFail > 0) return { txTotal: total, txOk, txFail, ruleTotal: 0, ruleOk: 0, ruleFail: 0 };
    const rules = (S.rules || []).filter(r => r && srcIds.has(String(r.category_id)));
    let ruleOk = 0, ruleFail = 0;
    for (const r of rules) {
      const mer = String(r.merchant_label || r.merchant_key || r.merchant || '').trim();
      if (!mer) { ruleFail++; continue; }
      try {
        const res = await rpc('ledger_rule_save', { p_token: S.token, p_merchant: mer, p_category_id: target.id });
        if (res && res.ok !== false) ruleOk++; else ruleFail++;
      } catch (e) { if (e instanceof AuthError) throw e; ruleFail++; }
    }
    return { txTotal: total, txOk, txFail, ruleTotal: rules.length, ruleOk, ruleFail };
  }
  async function deleteCategoryIds(ids) {
    let ok = 0, fail = 0;
    for (const id of ids) {
      try {
        const r = await rpc('ledger_category_delete', { p_token: S.token, p_id: id });
        if (r && r.ok !== false) ok++; else fail++;
      } catch (e) { if (e instanceof AuthError) throw e; fail++; }
    }
    return { ok, fail };
  }

  function catEditModalHTML(m) {
    const c = S.cats.find(x => String(x.id) === String(m.id));
    if (!c) return '';
    const kind = kindOfCat(c);
    return `<div class="modal-backdrop" data-act="modal-backdrop">
      <div class="modal cat-edit-modal" role="dialog" aria-modal="true" aria-label="카테고리 수정">
        <div class="modal-head"><h3 class="modal-title">🏷 카테고리 수정</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기" ${m.busy ? 'disabled' : ''}>✕</button></div>
        <div class="modal-body">
          <div class="cm-busy" id="cat-modal-progress" ${m.busy ? '' : 'hidden'}>${esc(m.step || '처리 중…')}</div>
          <div class="field"><label for="cat-edit-name">이름</label><input class="input" id="cat-edit-name" value="${esc(c.name)}" maxlength="40" autocomplete="off" ${m.busy ? 'disabled' : ''}></div>
          <div class="field-row">
            <div class="field"><label for="cat-edit-icon">아이콘(이모지)</label><input class="input" id="cat-edit-icon" value="${esc(c.icon || '')}" maxlength="4" placeholder="예: ☕" ${m.busy ? 'disabled' : ''}></div>
            <div class="field"><label for="cat-edit-color">색상</label><input class="input" id="cat-edit-color" type="color" value="${esc(/^#[0-9a-fA-F]{6}$/.test(c.color || '') ? c.color : '#3182f6')}" style="padding:4px 8px" ${m.busy ? 'disabled' : ''}></div>
          </div>
          <div class="field"><label for="cat-edit-kind">구분</label><select class="select" id="cat-edit-kind" ${m.busy ? 'disabled' : ''}><option value="expense" ${kind === 'expense' ? 'selected' : ''}>지출</option><option value="income" ${kind === 'income' ? 'selected' : ''}>수입</option></select></div>
          <p class="hint cat-edit-note">저장하면 바뀐 내용으로 카테고리를 다시 만든 뒤 이 카테고리의 <b>거래·자동 분류 규칙·카테고리 예산·고정 템플릿</b>을 옮기고 기존 카테고리를 지워요. 옮기는 중 하나라도 실패하면 기존 카테고리는 지우지 않아요.</p>
          <div class="modal-foot">
            <button type="button" class="btn" data-act="modal-close" ${m.busy ? 'disabled' : ''}>취소</button>
            <span class="spacer"></span>
            <button type="button" class="btn btn-primary" data-act="cat-edit-save" data-id="${esc(c.id)}" ${m.busy ? 'disabled' : ''}>${m.busy ? '저장하는 중…' : '수정 저장'}</button>
          </div>
        </div>
      </div>
    </div>`;
  }

  function catMergeCalc(m) {
    const cats = S.cats;
    const selSrc = cats.filter(c => m.src && m.src[c.id]);
    const kinds = new Set(selSrc.map(kindOfCat));
    const srcKind = kinds.size === 1 ? Array.from(kinds)[0] : '';
    const mixedKind = kinds.size > 1;
    const counts = m.counts || null;
    const txN = selSrc.reduce((n, c) => n + (counts ? (counts[String(c.id)] || 0) : 0), 0);
    const lockedTxN = (m.txAll || []).filter(t => t && t.category_id && selSrc.some(c => String(c.id) === String(t.category_id)) && isTxLocked(t)).length;
    const ruleN = (S.rules || []).filter(r => selSrc.some(c => String(c.id) === String(r.category_id))).length;
    const tplN = (S.prefs.templates || []).filter(t => selSrc.some(c => String(c.id) === String(t.categoryId))).length;
    const budgetSum = selSrc.reduce((n, c) => n + num((S.prefs.categoryBudgets || {})[c.name]), 0);
    const budgetCnt = selSrc.filter(c => num((S.prefs.categoryBudgets || {})[c.name]) > 0).length;
    const target = m.targetMode === 'new' ? null : cats.find(c => String(c.id) === String(m.targetId));
    const newName = String(m.newName || '').trim();
    let err = '';
    if (m.loading) err = '';
    else if (m.loadErr) err = m.loadErr + ' — 잠시 후 다시 시도해 주세요';
    else if (!selSrc.length) err = '합칠 원본 카테고리를 1개 이상 선택해 주세요';
    else if (mixedKind) err = '같은 구분(지출/수입)의 카테고리끼리만 합칠 수 있어요';
    else if (lockedTxN > 0) err = `마감 잠금된 달의 거래 ${lockedTxN}건이 원본 카테고리를 쓰고 있어요. 거래내역에서 잠금을 해제한 뒤 합치세요`;
    else if (m.targetMode === 'new') {
      if (!newName) err = '새 카테고리 이름을 입력해 주세요';
      else if (cats.some(c => catNameOf(c) === newName)) err = `'${newName}' 카테고리가 이미 있어요. 기존 카테고리를 남길 대상으로 고르거나 다른 이름을 써 주세요`;
    } else {
      if (!target) err = '남길 카테고리를 선택해 주세요';
      else if (m.src && m.src[target.id]) err = '남길 카테고리는 합칠 원본에서 빠 주세요';
      else if (srcKind && kindOfCat(target) !== srcKind) err = '남길 카테고리는 원본과 같은 구분(지출/수입)이어야 해요';
    }
    const targetName = m.targetMode === 'new' ? newName : (target ? target.name : '');
    const targetBudget = target ? num((S.prefs.categoryBudgets || {})[target.name]) : 0;
    return { selSrc, srcKind, mixedKind, txN, lockedTxN, ruleN, tplN, budgetSum, budgetCnt, target, newName, err, targetName, targetBudget, ready: !err && !m.loading && !m.busy };
  }
  function catMergePreviewHTML(m) {
    if (m.loading) return '<div class="cm-preview"><span class="cm-loading">영향을 계산하는 중…</span></div>';
    const c = catMergeCalc(m);
    if (m.loadErr) return `<div class="cm-preview"><div class="cm-err">${esc(c.err)} <button type="button" class="btn btn-sm" data-act="cat-merge-reload">다시 불러오기</button></div></div>`;
    if (!c.selSrc.length) return `<div class="cm-preview"><div class="cm-err">${esc(c.err)}</div></div>`;
    const rows = [
      `<div class="cm-stat"><span>옮길 거래</span><b class="num">거래 ${c.txN}건</b></div>`,
      `<div class="cm-stat"><span>자동 분류 규칙</span><b class="num">규칙 ${c.ruleN}건</b></div>`,
      `<div class="cm-stat"><span>카테고리별 예산</span><b class="num">${c.budgetCnt ? `예산 ${won(c.budgetSum)}` : '없음'}</b></div>`,
      `<div class="cm-stat"><span>고정 템플릿</span><b class="num">템플릿 ${c.tplN}건</b></div>`,
    ].join('');
    let extra = '';
    if (c.err) extra += `<div class="cm-err">${esc(c.err)}</div>`;
    if (c.budgetSum > 0 && m.targetMode === 'new') extra += `<p class="hint cm-hint">새 카테고리 '${esc(c.newName)}' 예산 ${won(c.budgetSum)}으로 옮겨요.</p>`;
    else if (c.budgetSum > 0 && c.target) extra += c.targetBudget > 0
      ? `<p class="hint cm-hint">'${esc(c.target.name)}' 예산 ${won(c.targetBudget)} + ${won(c.budgetSum)} = <b>${won(c.targetBudget + c.budgetSum)}</b>으로 합산돼요.</p>`
      : `<p class="hint cm-hint">'${esc(c.target.name)}' 카테고리 예산을 <b>${won(c.budgetSum)}</b>으로 정해요.</p>`;
    if (!c.err) extra += `<p class="hint cm-hint">원본 ${c.selSrc.length}개 → ${esc(josaRo(`'${c.targetName}'`))} 합치고, 이전이 모두 성공한 경우에만 원본을 지워요.</p>`;
    return `<div class="cm-preview"><div class="cm-stats">${rows}</div>${extra}</div>`;
  }
  function catMergeModalHTML(m) {
    const cats = S.cats;
    const c = catMergeCalc(m);
    const selSrc = c.selSrc;
    const pool = cats.filter(x => !(m.src && m.src[x.id]));
    return `<div class="modal-backdrop" data-act="modal-backdrop">
      <div class="modal cm-modal" role="dialog" aria-modal="true" aria-label="카테고리 합치기">
        <div class="modal-head"><h3 class="modal-title">🔀 카테고리 합치기</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기" ${m.busy ? 'disabled' : ''}>✕</button></div>
        <div class="modal-body cm-body">
          <div class="cm-busy" id="cat-modal-progress" ${m.busy ? '' : 'hidden'}>${esc(m.step || '처리 중…')}</div>
          <div class="cm-sec">
            <div class="cm-sec-title">① 합칠(없앨) 원본 카테고리 <span class="cm-sec-sub">2개 이상 고르면 한 번에 합쳐요</span></div>
            <div class="cm-src-list">
              ${cats.map(x => {
      const on = !!(m.src && m.src[x.id]);
      const cnt = m.counts ? (m.counts[String(x.id)] || 0) : null;
      return `<label class="cm-src ${on ? 'on' : ''}"><input type="checkbox" data-cm-src="${esc(x.id)}" ${on ? 'checked' : ''} ${m.busy ? 'disabled' : ''}><span class="cm-src-ico" style="background:${hexToSoft(x.color)}">${esc(x.icon || '🏷')}</span><span class="cm-src-main"><b>${esc(x.name)}</b><small>${kindOfCat(x) === 'income' ? '수입' : '지출'}${cnt != null ? ` · 거래 ${cnt}건` : ''}</small></span></label>`;
    }).join('')}
            </div>
          </div>
          <div class="cm-sec">
            <div class="cm-sec-title">② 남길(통합 대상) 카테고리</div>
            <div class="cm-target">
              <label class="cm-radio"><input type="radio" name="cm-target-mode" value="existing" data-cm-target-mode="existing" ${m.targetMode !== 'new' ? 'checked' : ''} ${m.busy ? 'disabled' : ''}><span>기존 카테고리</span></label>
              <select class="select" id="cat-merge-target" data-change="cm-target-id" aria-label="남길 카테고리 선택" ${m.targetMode === 'new' || m.busy ? 'disabled' : ''}>
                <option value="">남길 카테고리 선택</option>
                ${pool.map(x => `<option value="${esc(x.id)}" ${String(m.targetId) === String(x.id) ? 'selected' : ''}>${esc((x.icon ? x.icon + ' ' : '') + x.name)} (${kindOfCat(x) === 'income' ? '수입' : '지출'})</option>`).join('')}
              </select>
              <label class="cm-radio"><input type="radio" name="cm-target-mode" value="new" data-cm-target-mode="new" ${m.targetMode === 'new' ? 'checked' : ''} ${m.busy ? 'disabled' : ''}><span>새 이름으로 만들기</span></label>
              <div class="cm-new ${m.targetMode === 'new' ? '' : 'off'}" id="cat-merge-new-field">
                <input class="input" id="cat-merge-new-name" placeholder="새 카테고리 이름 (예: 생활용품)" value="${esc(m.newName || '')}" maxlength="40" autocomplete="off" data-input="cm-new-name" ${m.targetMode === 'new' && !m.busy ? '' : 'disabled'}>
                <div class="cm-new-row">
                  <input class="input cm-new-icon" id="cat-merge-new-icon" placeholder="아이콘" maxlength="4" value="${esc(m.newIcon || (selSrc[0] && selSrc[0].icon) || '')}" data-input="cm-new-icon" ${m.targetMode === 'new' && !m.busy ? '' : 'disabled'} aria-label="새 카테고리 아이콘">
                  <input class="input cm-new-color" id="cat-merge-new-color" type="color" value="${esc(m.newColor || (selSrc[0] && selSrc[0].color) || '#3182f6')}" data-input="cm-new-color" ${m.targetMode === 'new' && !m.busy ? '' : 'disabled'} aria-label="새 카테고리 색상">
                </div>
              </div>
            </div>
            <div id="cat-merge-preview">${catMergePreviewHTML(m)}</div>
          </div>
        </div>
        <div class="cm-foot">
          <button type="button" class="btn" data-act="modal-close" ${m.busy ? 'disabled' : ''}>취소</button>
          <button type="button" class="btn btn-danger" data-act="cat-merge-apply" id="cat-merge-apply" ${c.ready ? '' : 'disabled'}>${m.busy ? '합치는 중…' : '카테고리 합치기'}</button>
        </div>
      </div>
    </div>`;
  }
  function syncCatMergeModal() {
    const m = S.modal;
    if (!m || m.type !== 'catMerge') return;
    const pv = $('#cat-merge-preview'); if (pv) pv.innerHTML = catMergePreviewHTML(m);
    const btn = $('#cat-merge-apply'); if (btn) btn.disabled = !catMergeCalc(m).ready;
  }
  function openCatMerge() {
    if (!S.cats.length) { toast('카테고리가 없어요', true); return; }
    openModal({ type: 'catMerge', src: {}, targetMode: 'existing', targetId: '', newName: '', newIcon: '', newColor: '', busy: false, loading: true, counts: null, loadErr: '', txAll: null });
    loadCatMergePreview().catch(() => { });
  }
  async function loadCatMergePreview() {
    const m = S.modal;
    if (!m || m.type !== 'catMerge') return;
    m.loading = true; m.loadErr = '';
    try {
      const all = await collectAllTx();
      if (!S.modal || S.modal.type !== 'catMerge') return;
      S.modal.txAll = all;
      S.modal.counts = countByCategory(all.concat(S.review || []));
    } catch (e) {
      if (!S.modal || S.modal.type !== 'catMerge') return;
      S.modal.loadErr = e && e.message ? e.message : '거래를 불러오지 못했어요';
    }
    if (!S.modal || S.modal.type !== 'catMerge') return;
    S.modal.loading = false;
    renderModal();
  }

  async function saveCategoryEdit(id) {
    const m = S.modal;
    if (!m || m.type !== 'catEdit' || m.busy) return;
    const old = S.cats.find(c => String(c.id) === String(id));
    if (!old) { closeModal(); return; }
    const name = String(($('#cat-edit-name') || {}).value || '').trim();
    const kind = ($('#cat-edit-kind') || {}).value === 'income' ? 'income' : 'expense';
    const icon = String(($('#cat-edit-icon') || {}).value || '').trim();
    const ci = $('#cat-edit-color');
    const color = (ci && ci.value) ? ci.value : (old.color || '#8b95a1');
    if (!name) { toast('카테고리 이름을 입력해 주세요', true); return; }
    const changed = name !== old.name || kind !== kindOfCat(old) || icon !== String(old.icon || '') || String(color).toLowerCase() !== String(old.color || '').toLowerCase();
    if (!changed) { toast('바뀐 내용이 없어요'); closeModal(); return; }
    const clash = S.cats.find(c => String(c.id) !== String(id) && catNameOf(c) === name);
    if (clash) { toast(`'${name}' 카테고리가 이미 있어요. 합치려면 '카테고리 합치기'를 이용해 주세요`, true); return; }
    // v26: 마감 잠금된 달의 거래가 이 카테고리를 쓰고 있으면 이전(수정)을 막는다
    try {
      const allForLock = await collectAllTx();
      const lockedUse = allForLock.filter(t => t && t.category_id && String(t.category_id) === String(old.id) && isTxLocked(t));
      if (lockedUse.length) {
        const ms = Array.from(new Set(lockedUse.map(monthOfTx))).filter(Boolean).join(', ');
        toast(`마감 잠금된 달(${ms})의 거래 ${lockedUse.length}건이 '${old.name}' 카테고리를 쓰고 있어 수정할 수 없어요. 거래내역에서 잠금을 해제한 뒤 다시 시도하세요.`, true);
        return;
      }
    } catch (e) { if (e instanceof AuthError) throw e; }
    if (!confirm(`'${old.name}' 카테고리를 수정할까요?\n거래·규칙·예산·템플릿을 옮긴 뒤 기존 카테고리를 지워요.`)) return;
    m.busy = true; m.step = '처리 중…'; renderModal();
    try {
      const r = await rpc('ledger_category_add', { p_token: S.token, p_name: name, p_color: color, p_kind: kind, p_icon: icon });
      if (!r || r.ok === false) throw new Error((r && r.error) || '카테고리를 수정하지 못했어요');
      const lr = await rpc('ledger_category_list', { p_token: S.token });
      if (!lr || lr.ok === false) throw new Error((lr && lr.error) || '카테고리 목록을 불러오지 못했어요');
      const cats = lr.categories || [];
      const rid = r.category && r.category.id != null ? String(r.category.id) : '';
      let target = rid ? cats.find(c => String(c.id) === rid) : null;
      const inPlace = !!(target && String(target.id) === String(old.id));
      if (!target) target = cats.find(c => String(c.id) !== String(old.id) && catNameOf(c) === name && kindOfCat(c) === kind) || null;
      if (!target) throw new Error('바뀐 카테고리를 확인하지 못했어요. 잠시 후 다시 시도해 주세요');
      if (!inPlace && S.cats.some(c => String(c.id) === String(target.id) && String(c.id) !== String(old.id))) {
        throw new Error(`'${name}' 카테고리가 이미 있어요. 합치려면 '카테고리 합치기'를 이용해 주세요`);
      }
      if (!inPlace) {
        const res = await migrateCategoryRefs([old], target, { progress: (i, tot, label) => setCatModalProgress(m, `${label} (${i}/${tot})…`) });
        if (res.txFail > 0 || res.ruleFail > 0) {
          m.busy = false; closeModal();
          try { await loadAll(); } catch (e) { handleErr(e); }
          toast(`이전 중 ${res.txFail + res.ruleFail}건 실패 — 기존 카테고리는 지우지 않았어요`, true);
          render();
          return;
        }
        applyCategoryPrefsMove([old], target, 'rename');
        const delRes = await deleteCategoryIds([old.id]);
        m.busy = false; closeModal();
        S.cats = cats;
        try { await loadAll(); } catch (e) { handleErr(e); }
        let msg = `'${old.name}' 카테고리를 ${josaRo(`'${target.name}'`)} 바꿨어요 · 거래 ${res.txOk}건 · 규칙 ${res.ruleOk}건 이동`;
        if (delRes.fail) msg += ` · 기존 카테고리는 자동으로 지우지 못했어요`;
        toast(msg, delRes.fail > 0);
        render();
        return;
      }
      // 서버가 같은 행을 바로 수정한 경우
      m.busy = false; closeModal();
      S.cats = cats;
      try { await loadAll(); } catch (e) { handleErr(e); }
      const after = S.cats.find(c => String(c.id) === String(old.id)) || {};
      const nameKindOk = catNameOf(after) === name && kindOfCat(after) === kind;
      const lookOk = String(after.icon || '') === icon && String(after.color || '').toLowerCase() === String(color).toLowerCase();
      const allApplied = nameKindOk && lookOk;
      toast(allApplied ? '카테고리를 수정했어요'
        : (nameKindOk && !lookOk ? '아이콘·색상은 같은 이름으로 바꿀 수 없어요. 이름을 함께 바꿔 다시 시도해 주세요'
          : '카테고리를 수정했지만 일부 내용은 서버에 반영되지 않았어요'), !allApplied);
      render();
    } catch (e) {
      m.busy = false;
      try { renderModal(); } catch (e2) { }
      throw e;
    }
  }

  async function applyCategoryMerge() {
    const m = S.modal;
    if (!m || m.type !== 'catMerge' || m.busy) return;
    const c = catMergeCalc(m);
    if (c.err) { toast(c.err, true); return; }
    const srcCats = c.selSrc;
    const createNew = m.targetMode === 'new';
    const kind = c.srcKind || 'expense';
    const newName = c.newName;
    const targetShow = createNew ? newName : c.target.name;
    if (!confirm(`카테고리 ${srcCats.length}개를 '${targetShow}'${josaRo(`'${targetShow}'`).slice(targetShow.length + 2)} 합칠까요?\n거래 ${c.txN}건 · 규칙 ${c.ruleN}건 · 템플릿 ${c.tplN}건을 옮긴 뒤 원본 카테고리를 지워요.`)) return;
    m.busy = true; m.step = createNew ? '새 카테고리를 만드는 중…' : '이전 준비 중…'; renderModal();
    let target = createNew ? null : c.target;
    try {
      if (createNew) {
        const icon = String(m.newIcon != null && m.newIcon !== '' ? m.newIcon : (srcCats[0].icon || '')).trim();
        const color = m.newColor || srcCats[0].color || '#8b95a1';
        const r = await rpc('ledger_category_add', { p_token: S.token, p_name: newName, p_color: color, p_kind: kind, p_icon: icon });
        if (!r || r.ok === false) throw new Error((r && r.error) || '새 카테고리를 만들지 못했어요');
        const lr = await rpc('ledger_category_list', { p_token: S.token });
        if (!lr || lr.ok === false) throw new Error((lr && lr.error) || '카테고리 목록을 불러오지 못했어요');
        const cats = lr.categories || [];
        const rid = r.category && r.category.id != null ? String(r.category.id) : '';
        target = rid ? cats.find(x => String(x.id) === rid) : null;
        if (!target) target = cats.find(x => !srcCats.some(s => String(s.id) === String(x.id)) && catNameOf(x) === newName && kindOfCat(x) === kind) || null;
        if (!target) throw new Error('새 카테고리를 확인하지 못했어요');
        if (S.cats.some(x => String(x.id) === String(target.id))) throw new Error(`'${newName}' 카테고리가 이미 있어요`);
        S.cats = cats;
      }
      const res = await migrateCategoryRefs(srcCats, target, { progress: (i, tot, label) => setCatModalProgress(m, `${label} (${i}/${tot})…`) });
      if (res.txFail > 0 || res.ruleFail > 0) {
        m.busy = false; closeModal();
        try { await loadAll(); } catch (e) { handleErr(e); }
        toast(`이전 중 ${res.txFail + res.ruleFail}건 실패 — 원본 카테고리는 지우지 않았어요`, true);
        render();
        return;
      }
      applyCategoryPrefsMove(srcCats, target, 'merge');
      const delRes = await deleteCategoryIds(srcCats.map(s => s.id));
      m.busy = false; closeModal();
      try { await loadAll(); } catch (e) { handleErr(e); }
      let msg = `카테고리 ${srcCats.length}개를 ${josaRo(`'${target.name}'`)} 합쳤어요 · 거래 ${res.txOk}건 · 규칙 ${res.ruleOk}건`;
      if (delRes.fail) msg += ` · 원본 ${delRes.fail}개는 자동으로 지우지 못했어요`;
      toast(msg, delRes.fail > 0);
      render();
    } catch (e) {
      m.busy = false;
      try { renderModal(); } catch (e2) { }
      if (e instanceof AuthError) { handleErr(e); return; }
      toast(e && e.message ? e.message : '카테고리를 합치지 못했어요', true);
    }
  }

  /* ═══════════════ modals ═══════════════ */
  /* 모달 배경 스크롤 잠금 — 열기 전 body overflow 값을 기억했다가 닫을 때 정확히 되돌린다 (v23) */
  let bodyOverflowPrev = '';
  function lockBodyScroll() {
    if (document.body.classList.contains('modal-open')) return;
    bodyOverflowPrev = document.body.style.overflow || '';
    document.body.classList.add('modal-open');
    document.body.style.overflow = 'hidden';
  }
  function unlockBodyScroll() {
    if (!document.body.classList.contains('modal-open')) return;
    document.body.classList.remove('modal-open');
    document.body.style.overflow = bodyOverflowPrev;
    bodyOverflowPrev = '';
  }

  function openModal(m) { S.modal = m; renderModal(); }
  function closeModal() {
    const back = S.modal && S.modal.type === 'tpl' && S.tplFromList;
    S.modal = null; S.importState = null; unlockBodyScroll();
    if (back) { S.tplFromList = false; S.modal = { type: 'tplList' }; renderModal(); return; }
    renderModal();
  }

  function renderModal() {
    const root = $('#modal-root'); if (!root) return;
    if (!S.modal) { root.innerHTML = ''; unlockBodyScroll(); return; }
    const m = S.modal;
    let html = '';
    if (m.type === 'tx') html = txModalHTML(m);
    else if (m.type === 'acc') html = accModalHTML(m);
    else if (m.type === 'goal') html = LedgerV20.goalModalHTML(m);
    else if (m.type === 'import') html = importModalHTML();
    else if (m.type === 'cardPref') html = cardPrefModalHTML(m);
    else if (m.type === 'tpl') html = tplModalHTML(m);
    else if (m.type === 'tplList') html = tplListModalHTML();
    else if (m.type === 'csv') html = csvModalHTML();
    else if (m.type === 'annual') html = annualModalHTML();
    else if (m.type === 'exit') html = exitModalHTML();
    else if (m.type === 'similar') html = similarModalHTML(m);
    else if (m.type === 'rvQuick') html = rvQuickModalHTML(m);
    else if (m.type === 'exclude') html = excludeModalHTML(m);
    else if (m.type === 'rvTrash') html = rvTrashModalHTML();
    else if (m.type === 'dup') html = dupModalHTML(m);
    else if (m.type === 'catEdit') html = catEditModalHTML(m);
    else if (m.type === 'catMerge') html = catMergeModalHTML(m);
    else if (m.type === 'help') html = helpModalHTML(m);
    if (!html) { S.modal = null; root.innerHTML = ''; unlockBodyScroll(); return; }
    root.innerHTML = html;
    lockBodyScroll();
    if (m.type === 'tx') { syncTxFields(); syncTxLockState(); }
    if (m.type === 'acc') syncAccFields();
    if (m.type === 'help') {
      // 좁은 화면에서 현재 탭 칩이 가로 스크롤 밖에 있으면 보이도록 가운데로 당긴다
      const on = root.querySelector('.help-chip.on');
      if (on && on.scrollIntoView) { try { on.scrollIntoView({ block: 'nearest', inline: 'center' }); } catch (e) { } }
    }
  }

  function exitModalHTML() {
    return `<div class="modal-backdrop" data-act="modal-backdrop">
      <div class="modal" role="alertdialog" aria-modal="true" aria-labelledby="exit-modal-title" style="max-width:340px">
        <div class="modal-body" style="padding:28px 22px 20px;text-align:center">
          <div style="width:56px;height:56px;border-radius:18px;background:var(--blue-weak);display:flex;align-items:center;justify-content:center;font-size:28px;margin:0 auto 14px">💰</div>
          <h3 id="exit-modal-title" class="modal-title" style="margin-bottom:6px">가계부를 종료할까요?</h3>
          <p style="font-size:13px;color:var(--sub);margin-bottom:20px">언제든 다시 열면 그대로 이어서 쓸 수 있어요.</p>
          <div style="display:flex;gap:8px">
            <button class="btn" data-act="exit-cancel" style="flex:1">취소</button>
            <button class="btn btn-primary" data-act="exit-confirm" style="flex:1">종료</button>
          </div>
        </div>
      </div>
    </div>`;
  }

  function txModalHTML(m) {
    const t = m.tx || {};
    const isEdit = !!t.id;
    const type = t.type || m.type0 || 'expense';
    const occurredLocal = t.occurred_at ? toLocalInput(t.occurred_at) : nowLocalInputKST();
    const lockedNow = isMonthLocked(monthOfLocalInput(occurredLocal));
    const live = S.accounts.filter(a => !a.archived);
    const defaultAcc = t.account_id || (live[0] || {}).id || '';
    const allCatOpts = `<option value="">미분류</option>` + ['expense', 'income'].map(k => `<optgroup label="${k === 'expense' ? '지출 카테고리' : '수입 카테고리'}">${S.cats.filter(c => c.kind === k).map(c => `<option value="${c.id}" ${t.category_id === c.id ? 'selected' : ''}>${esc((c.icon ? c.icon + ' ' : '') + c.name)}</option>`).join('')}</optgroup>`).join('');
    const accOpts = sel => `<option value="">선택</option>` + live.map(a => `<option value="${a.id}" ${sel === a.id ? 'selected' : ''}>${esc(a.name)} (${KIND_LABEL[a.kind] || a.kind})</option>`).join('');
    const monthsList = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 18, 24, 36];
    const bizSt = window.LedgerV20 ? LedgerV20.bizState({ id: t.id, merchant: t.merchant }) : 'none';
    const bizChecked = bizSt === 'biz' || bizSt === 'suggest';
    const bizHint = bizSt === 'suggest' ? '이 가맹점은 사업 경비로 기억돼 있어서 자동으로 표시했어요' : (bizSt === 'biz' ? '사업 경비로 표시된 거래예요' : '세금 신고용 경비 — 체크하면 다음부터 같은 가맹점에도 제안해요');
    return `<div class="modal-backdrop" data-act="modal-backdrop">
      <div class="modal tx-modal" role="dialog" aria-modal="true" aria-label="${isEdit ? '거래 수정' : '거래 추가'}">
        <div class="modal-head"><h3 class="modal-title" id="tx-modal-title">${isEdit ? '거래 수정' : '거래 추가'} <span class="mini-badge lock" id="tx-lock-badge" ${lockedNow ? '' : 'hidden'}>🔒 마감 잠금</span></h3><button class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button></div>
        <div class="modal-body tx-modal-body" id="tx-modal-body">
          <div class="lock-note" id="tx-lock-note" role="alert" ${lockedNow ? '' : 'hidden'}>🔒 <span id="tx-lock-note-txt">${lockedNow ? esc(lockMsg(monthOfLocalInput(occurredLocal), isEdit ? 'edit' : 'add')) : ''}</span></div>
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
          <div class="field" id="tx-cat-row"><label>카테고리</label><select class="select" id="tx-cat">${allCatOpts}</select><div class="suggest-row" id="tx-suggest-slot">${suggestChipHTML(t.merchant, { for: 'tx-modal' })}</div></div>
          <div class="field-row">
            <div class="field"><label id="tx-acc-label">계좌·카드</label><select class="select" id="tx-acc">${accOpts(defaultAcc)}</select></div>
            <div class="field" id="tx-to-row"><label>받는 계좌</label><select class="select" id="tx-to">${accOpts(t.to_account_id || '')}</select></div>
          </div>
          <div class="field-row">
            <div class="field"><label>일시</label><input class="input" id="tx-date" type="datetime-local" value="${occurredLocal}"></div>
            <div class="field" id="tx-months-row"><label>할부 개월</label><select class="select" id="tx-months">${monthsList.map(n => `<option value="${n}" ${Number(t.installment_months || 1) === n ? 'selected' : ''}>${n === 1 ? '일시불' : n + '개월'}</option>`).join('')}</select></div>
          </div>
          <div class="field"><label>메모</label><input class="input" id="tx-memo" placeholder="메모 (선택)" value="${esc(t.memo || '')}"></div>
          ${isEdit ? `<label class="check" style="margin-top:2px"><input type="checkbox" id="tx-canceled" ${isTxCanceled(t) ? 'checked' : ''}> 취소된 거래로 표시</label>` : ''}
          ${isEdit && type === 'expense' ? `<label class="check" style="margin-top:10px;flex-wrap:wrap"><input type="checkbox" id="tx-exclude" ${isTxExcluded(t.id) ? 'checked' : ''}> 카드 실적에서 제외 <span class="hint-inline">(이 기기 저장 · 결제 예정액은 포함)</span></label>` : ''}
          ${type !== 'transfer' ? `<div class="field v20-biz-field" id="tx-biz-row"><label class="check v20-biz-check"><input type="checkbox" id="tx-biz" ${bizChecked ? 'checked' : ''}> 🧾 사업 경비로 표시</label><div class="v20-biz-hint" id="tx-biz-hint">${esc(bizHint)}</div></div>` : ''}
          <div class="modal-foot">
            ${isEdit ? `<button class="btn btn-danger" data-act="tx-delete" data-id="${t.id}" id="tx-delete-btn" ${lockedNow ? 'disabled' : ''}>삭제</button>` : ''}
            <span class="spacer"></span>
            <button class="btn" data-act="modal-close">취소</button>
            <button class="btn btn-primary" data-act="tx-save" data-id="${t.id || ''}" id="tx-save-btn" ${lockedNow ? 'disabled' : ''}>${isEdit ? '저장' : '추가'}</button>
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
    show('tx-biz-row', type !== 'transfer');
    const lbl = $('#tx-acc-label'); if (lbl) lbl.textContent = type === 'transfer' ? '보내는 계좌' : '계좌·카드';
    if (type === 'transfer') { const m = $('#tx-months'); if (m) m.value = '1'; }
  }

  /* v26: 거래 모달의 월 마감 잠금 상태 — 날짜가 잠긴 달이면 저장·삭제를 막고 이유를 보여준다. 잠긴 달의 기존 거래는 읽기 전용. */
  function syncTxLockState() {
    const m = S.modal;
    if (!m || m.type !== 'tx') return;
    const dateEl = $('#tx-date');
    const isEdit = !!(m.tx && m.tx.id);
    const editLocked = isEdit && isTxLocked(m.tx);
    const dateMonth = monthOfLocalInput(dateEl ? dateEl.value : '');
    const dateLocked = isMonthLocked(dateMonth);
    const locked = editLocked || dateLocked;
    const note = $('#tx-lock-note'), txt = $('#tx-lock-note-txt'), badge = $('#tx-lock-badge');
    if (note) { note.hidden = !locked; if (txt) txt.textContent = locked ? lockMsg(editLocked ? monthOfTx(m.tx) : dateMonth, isEdit ? 'edit' : 'add') : ''; }
    if (badge) badge.hidden = !locked;
    const save = $('#tx-save-btn'); if (save) save.disabled = locked;
    const del = $('#tx-delete-btn'); if (del) del.disabled = locked;
    const body = $('#tx-modal-body'); if (body) body.classList.toggle('tx-locked', editLocked);
    if (editLocked) {
      $$('#tx-modal-body input, #tx-modal-body select').forEach(el => { el.disabled = true; });
    } else if (dateEl) {
      // 다른 달로 옮기면 다시 편집할 수 있게 잠금 상태만 되돌린다
      $$('#tx-modal-body input, #tx-modal-body select').forEach(el => { el.disabled = false; });
    }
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

  /* ═══════════════ new feature modals ═══════════════ */
  function cardPrefModalHTML(m) {
    const a = m.acc || {};
    const cp = cardPrefs(a);
    const cs = (S.prefs.cardSettings || {})[a.id] || {};
    return `<div class="modal-backdrop" data-act="modal-backdrop">
      <div class="modal" role="dialog" aria-modal="true" aria-label="카드 실적 설정">
        <div class="modal-head"><h3 class="modal-title">카드 목표 실적·결제일</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button></div>
        <div class="modal-body">
          <p class="modal-sub"><b>${esc(a.name)}</b> 카드의 이번 달 목표 실적과 결제일을 정해요. 이 값은 DB가 아닌 이 기기(localStorage)에만 저장돼요.</p>
          <div class="field-row">
            <div class="field"><label>월 목표 실적(원)</label><input class="input num" id="cp-target" type="number" inputmode="numeric" min="0" step="10000" placeholder="예: 1000000" value="${cp.target ? Math.round(cp.target) : ''}"></div>
            <div class="field"><label>결제일 (1~31일)</label><input class="input num" id="cp-day" type="number" inputmode="numeric" min="1" max="31" placeholder="예: 25" value="${cp.payDay ? Math.round(cp.payDay) : ''}"></div>
          </div>
          ${cp.accPay ? `<p class="hint">계좌에 저장된 결제일은 ${cp.accPay}일이에요. 결제일을 비우면 계좌 결제일을 그대로 써요.</p>` : ''}
          <div class="modal-foot">
            ${cs.target || cs.payDay ? `<button class="btn btn-ghost" data-act="cp-clear" data-id="${esc(a.id)}">보완값 지우기</button>` : ''}
            <span class="spacer"></span>
            <button class="btn" data-act="modal-close">취소</button>
            <button class="btn btn-primary" data-act="cp-save" data-id="${esc(a.id)}">저장</button>
          </div>
        </div>
      </div>
    </div>`;
  }

  function tplListModalHTML() {
    const month = nowMonthKST();
    const list = S.prefs.templates;
    const pending = list.filter(t => !isTplDone(t.id, month));
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal" role="dialog" aria-modal="true" aria-label="고정 템플릿">
      <div class="modal-head"><h3 class="modal-title">🔁 고정 지출·수입 템플릿</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button></div>
      <div class="modal-body">
        <p class="modal-sub">매달 반복되는 거래를 저장하고 <b>이번 달 등록</b>으로 실제 거래에 추가해요. 템플릿과 등록 기록은 이 기기(localStorage)에만 저장돼요.</p>
        <div class="tpl-toolbar">
          <button class="btn btn-sm" data-act="tpl-add">+ 템플릿 추가</button>
          <button class="btn btn-sm btn-primary" data-act="tpl-reg-all" ${pending.length ? '' : 'disabled'}>미등록 전체 이번 달 등록 (${pending.length}건)</button>
        </div>
        ${list.length ? `<div class="tpl-list">${list.map(t => templateRowHTML(t, { inModal: true })).join('')}</div>` : `<div class="empty" style="padding:22px 10px">아직 템플릿이 없어요.</div>`}
      </div>
    </div></div>`;
  }

  function tplCatOptions(type, sel) {
    const kind = type === 'income' ? 'income' : 'expense';
    return `<option value="">미분류</option>` + S.cats.filter(c => c.kind === kind).map(c => `<option value="${esc(c.id)}" ${sel === c.id ? 'selected' : ''}>${esc((c.icon ? c.icon + ' ' : '') + c.name)}</option>`).join('');
  }
  function tplModalHTML(m) {
    const t = m.tpl || {};
    const isEdit = !!t.id;
    const type = t.type === 'income' ? 'income' : 'expense';
    const live = S.accounts.filter(a => !a.archived);
    const accOpts = `<option value="">선택</option>` + live.map(a => `<option value="${esc(a.id)}" ${t.accountId === a.id ? 'selected' : ''}>${esc(a.name)} (${KIND_LABEL[a.kind] || a.kind})</option>`).join('');
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal" role="dialog" aria-modal="true" aria-label="${isEdit ? '템플릿 수정' : '템플릿 추가'}">
      <div class="modal-head"><h3 class="modal-title">${isEdit ? '고정 템플릿 수정' : '고정 템플릿 추가'}</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button></div>
      <div class="modal-body">
        <div class="field-row">
          <div class="field"><label>유형</label><select class="select" id="tpl-type" data-change="tpl-type"><option value="expense" ${type === 'expense' ? 'selected' : ''}>지출</option><option value="income" ${type === 'income' ? 'selected' : ''}>수입</option></select></div>
          <div class="field"><label>금액(원)</label><input class="input num" id="tpl-amount" type="number" inputmode="numeric" min="0" placeholder="0" value="${t.amount ? Math.round(num(t.amount)) : ''}"></div>
        </div>
        <div class="field"><label>이름 (가맹점·내용)</label><input class="input" id="tpl-name" placeholder="예: 넷플릭스" maxlength="80" value="${esc(t.name || '')}"></div>
        <div class="field-row">
          <div class="field"><label>카테고리</label><select class="select" id="tpl-cat">${tplCatOptions(type, t.categoryId || '')}</select></div>
          <div class="field"><label>계좌·카드</label><select class="select" id="tpl-acc">${accOpts}</select></div>
        </div>
        <div class="field-row">
          <div class="field"><label>매월 날짜 (1~31일)</label><input class="input num" id="tpl-day" type="number" inputmode="numeric" min="1" max="31" value="${t.day || 1}"></div>
          <div class="field"><label>메모 (선택)</label><input class="input" id="tpl-memo" placeholder="메모" maxlength="120" value="${esc(t.memo || '')}"></div>
        </div>
        <div class="modal-foot">
          <span class="spacer"></span>
          <button class="btn" data-act="modal-close">취소</button>
          <button class="btn btn-primary" data-act="tpl-save" data-id="${esc(t.id || '')}">${isEdit ? '저장' : '추가'}</button>
        </div>
      </div>
    </div></div>`;
  }
  function syncTplCat() {
    const typeEl = $('#tpl-type'), catEl = $('#tpl-cat');
    if (!typeEl || !catEl) return;
    const kind = typeEl.value === 'income' ? 'income' : 'expense';
    const cur = catEl.value;
    catEl.innerHTML = tplCatOptions(kind, cur);
  }

  function csvModalHTML() {
    const all = S.tx.length, fl = applyFilters(S.tx).length;
    const f = S.filters, am = accMap(), cm = catMap();
    const fParts = [];
    fParts.push(f.type === 'all' ? '전체 유형' : TYPE_LABEL[f.type]);
    fParts.push(f.account === 'all' ? '전체 계좌' : ((am[f.account] || {}).name || '계좌'));
    fParts.push(f.cat === 'all' ? '전체 카테고리' : (f.cat === '_none' ? '미분류' : ((cm[f.cat] || {}).name || '카테고리')));
    if (f.excluded) fParts.push('실적 제외만');
    if (f.cancel === 'exclude') fParts.push('취소 제외');
    if (f.cancel === 'only') fParts.push('취소만');
    if ((f.sort || 'new') !== 'new') fParts.push('정렬 ' + SORT_LABEL[f.sort || 'new']);
    if (String(f.q || '').trim()) fParts.push(`검색 "${String(f.q).trim()}"`);
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal" role="dialog" aria-modal="true" aria-label="CSV 내보내기" style="max-width:460px">
      <div class="modal-head"><h3 class="modal-title">📤 CSV 내보내기</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button></div>
      <div class="modal-body">
        <p class="modal-sub">엑셀에서 한글이 깨지지 않도록 UTF-8 BOM으로 저장해요. 포함 항목: 날짜·유형·가맹점·카테고리·계좌·금액·메모·취소·데이트공유·실적제외</p>
        <button class="btn btn-primary btn-block" data-act="csv-all" ${all ? '' : 'disabled'} style="margin-bottom:8px">${esc(monthLabel(S.month))} 전체 내보내기 (${all}건)</button>
        <button class="btn btn-block" data-act="csv-filtered" ${fl ? '' : 'disabled'} style="margin-bottom:8px">현재 필터 결과 내보내기 (${fl}건)</button>
        <p class="hint">현재 필터: ${esc(fParts.join(' · '))} · 필터 결과는 지금 보이는 정렬 순서 그대로 저장돼요.</p>
      </div>
    </div></div>`;
  }

  /* ═══════════════ actions ═══════════════ */
  async function reloadMonth() {
    try { await loadMonth(); } catch (e) { handleErr(e); }
  }
  async function reloadTrend() {
    try { await loadTrend(); } catch (e) { handleErr(e); }
  }

  async function saveTx(id) {
    const type = $('#tx-type').value;
    const amount = Number($('#tx-amount').value);
    if (!amount || amount <= 0) { toast('금액을 입력해 주세요', true); return; }
    const accId = $('#tx-acc').value;
    if (!accId) { toast('계좌·카드를 선택해 주세요', true); return; }
    const dateVal = $('#tx-date').value;
    const occurred = dateVal ? new Date(dateVal + ':00+09:00').toISOString() : new Date().toISOString();
    // v26: 마감 잠금된 달의 거래는 저장·추가를 막고 이유를 알려준다
    if (id) {
      const orig = S.tx.find(x => x.id === id) || S.review.find(x => x.id === id);
      if (orig && isTxLocked(orig)) { toast(lockMsg(monthOfTx(orig), 'edit'), true); return; }
    }
    const occMonth = monthOfLocalInput(dateVal) || dateKey(occurred).slice(0, 7);
    if (isMonthLocked(occMonth)) { toast(lockMsg(occMonth, id ? 'edit' : 'add'), true); return; }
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
    if (id) { const ex = $('#tx-exclude'); if (ex) setTxExcluded(id, ex.checked); }
    // v20: 사업 경비 표시 (같은 가맹점은 기억해서 다음 거래에 자동 제안)
    const txId = id || (r.tx && r.tx.id) || null;
    const bizCb = $('#tx-biz');
    if (txId && type !== 'transfer' && bizCb && window.LedgerV20) LedgerV20.setBiz(txId, bizCb.checked, payload.merchant);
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
    if (isTxLocked(t)) { toast(lockMsg(monthOfTx(t), 'edit'), true); return; }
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

  /* ═══════════════ CSV / backup / templates ═══════════════ */
  function csvCell(v) {
    // v25: 수식 인젝션 방어 — 숫자 타입(음수 금액 포함)은 그대로, 문자열 셀이 = + - @ \t \r 로 시작하면 ' 접두
    if (typeof v === 'number') return isFinite(v) ? String(v) : '';
    let s = String(v == null ? '' : v);
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function txToCSV(list, keepOrder) {
    const am = accMap(), cm = catMap();
    const head = ['날짜', '유형', '가맹점', '카테고리', '계좌', '금액', '메모', '취소', '데이트공유', '실적제외'];
    const ordered = keepOrder ? list.slice() : list.slice().sort((a, b) => String(a.occurred_at).localeCompare(String(b.occurred_at)));
    const rows = ordered.map(t => {
      const a = am[t.account_id], b = am[t.to_account_id], c = cm[t.category_id];
      const isTransfer = t.type === 'transfer';
      const dt = `${dateKey(t.occurred_at)} ${timeKST(t.occurred_at)}`;
      let accTxt = a ? a.name : '';
      if (isTransfer) accTxt = [a ? a.name : '', b ? b.name : ''].filter(Boolean).join(' → ');
      const catTxt = isTransfer ? '' : (c ? c.name : '미분류');
      return [dt, TYPE_LABEL[t.type] || t.type, t.merchant || (isTransfer ? '이체' : ''), catTxt, accTxt, num(t.amount), t.memo || '', isTxCanceled(t) ? 'Y' : '', t.is_date_shared ? 'Y' : '', isTxExcluded(t.id) ? 'Y' : ''];
    });
    return '\uFEFF' + [head].concat(rows).map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }
  function downloadCSV(kind) {
    const list = kind === 'filtered' ? applyFilters(S.tx) : S.tx.slice();
    if (!list.length) { toast('내보낼 거래가 없어요', true); return; }
    const csv = txToCSV(list, kind === 'filtered');
    const fname = `가계부_거래내역_${S.month}${kind === 'filtered' ? '_필터' : '_전체'}.csv`;
    downloadBlob(fname, new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    closeModal();
    toast(list.length + '건을 CSV로 내려받았어요');
  }
  async function handlePrefsFile(file) {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
      const raw = parsed && parsed.prefs ? parsed.prefs : parsed;
      if (!raw || typeof raw !== 'object') throw new Error('bad');
      const keys = ['budget', 'categoryBudgets', 'cardSettings', 'excludeIds', 'templates', 'tplDone', 'lockedMonths'];
      if (!keys.some(k => Object.prototype.hasOwnProperty.call(raw, k))) throw new Error('bad');
      if (!confirm('현재 기기 설정을 백업 파일 내용으로 바꿀까요?')) return;
      const keepDismissed = S.prefs.installDismissed;
      S.prefs = sanitizePrefs(raw);
      S.prefs.installDismissed = keepDismissed;
      savePrefs();
      toast('백업 설정을 복원했어요');
      render();
    } catch (e) {
      toast('백업 파일을 읽을 수 없어요 (가계부 JSON 백업 파일인지 확인해 주세요)', true);
    }
  }
  async function registerTemplate(tplId, month) {
    const t = tplById(tplId);
    if (!t) return { ok: false, msg: '템플릿을 찾을 수 없어요' };
    if (isMonthLocked(month)) return { ok: false, msg: lockMsg(month, 'add') };
    if (isTplDone(t.id, month)) return { ok: false, done: true, msg: '이미 이번 달에 등록됐어요' };
    const acc = S.accounts.filter(a => !a.archived).find(a => a.id === t.accountId);
    if (!acc) return { ok: false, msg: '연결된 계좌·카드가 없어요. 템플릿을 수정해 주세요' };
    const cat = S.cats.find(c => c.id === t.categoryId);
    const day = Math.min(daysInMonth(month), Math.max(1, num(t.day) || 1));
    const payload = {
      occurred_at: new Date(`${month}-${pad(day)}T09:00:00+09:00`).toISOString(),
      type: t.type,
      amount: t.amount,
      merchant: t.name,
      category_id: cat ? cat.id : null,
      account_id: acc.id,
      to_account_id: null,
      memo: t.memo || null,
      installment_months: 1,
      needs_review: false,
    };
    const r = await rpc('ledger_tx_add', { p_token: S.token, p_tx: payload });
    if (!r.ok) return { ok: false, msg: r.error || '등록에 실패했어요' };
    markTplDone(t.id, month);
    return { ok: true };
  }
  async function registerAllTemplates() {
    const month = nowMonthKST();
    const pending = S.prefs.templates.filter(t => !isTplDone(t.id, month));
    if (!pending.length) { toast('이번 달에 등록할 템플릿이 없어요'); return; }
    let okN = 0, failN = 0, lastErr = '';
    for (const t of pending) {
      try {
        const r = await registerTemplate(t.id, month);
        if (r.ok) okN++;
        else if (!r.done) { failN++; lastErr = r.msg || ''; }
      } catch (e) {
        if (e instanceof AuthError) throw e;
        failN++; lastErr = e.message || '';
      }
    }
    if (failN) toast(`${okN}건 등록 · ${failN}건 실패${lastErr ? ' (' + lastErr + ')' : ''}`, okN === 0);
    else toast(okN + '건을 이번 달 거래에 등록했어요');
    await loadAll(); render();
  }

  let acting = false;
  // v20: 사업 경비만 연도별 CSV (읽기 RPC 1회, UTF-8 BOM)
  async function exportV20BizCsv(year) {
    const y = Number(year) || Number(todayKST().slice(0, 4));
    const from = new Date(`${y}-01-01T00:00:00+09:00`).toISOString();
    const to = new Date(`${y + 1}-01-01T00:00:00+09:00`).toISOString();
    const r = await rpc('ledger_tx_list', { p_token: S.token, p_from: from, p_to: to });
    const all = r.transactions || [];
    const rows = all.filter(t => !isTxCanceled(t) && LedgerV20.isBiz(t)).sort((a, b) => String(a.occurred_at).localeCompare(String(b.occurred_at)));
    if (!rows.length) { toast(`${y}년에 사업 경비로 표시한 거래가 없어요`, true); return; }
    const csv = LedgerV20.bizCsv(rows, { accMap: accMap(), catMap: catMap() });
    downloadBlob(`사업경비_${y}.csv`, new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    toast(`사업 경비 ${rows.length}건을 CSV로 내보냈어요`);
  }
  async function handleV20File(file) {
    let obj;
    try { obj = JSON.parse((await file.text()).replace(/^\uFEFF/, '')); }
    catch (e) { toast('JSON 파일을 읽지 못했어요', true); return; }
    if (!obj || obj.app !== 'household-ledger-v20' || !obj.data) { toast('가계부 v20 설정 백업 파일이 아니에요', true); return; }
    if (!confirm('이 브라우저의 v20 추가 설정(고정비·목표·사업 경비 표시)을 불러온 내용으로 바꿀까요?')) return;
    try { LedgerV20.importObj(obj); } catch (e) { toast('불러오기에 실패했어요', true); return; }
    toast('v20 설정을 불러왔어요'); render();
  }
  const GUARDED_ACTS = new Set(['tx-save', 'acc-save', 'review-save', 'tx-delete', 'del-acc', 'review-del', 'inst-pay', 'import-run', 'del-cat', 'cat-quick-add', 'unarchive-acc', 'tpl-reg-one', 'tpl-reg-all', 'dday-register']);
  async function handleAct(act, el) {
    if (acting && GUARDED_ACTS.has(act)) return;
    switch (act) {
      case 'tab': {
        const nextTab = safeTab(el.dataset.tab);
        if (S.tab === 'settings' && nextTab !== 'settings') S.reveal = {}; // 민감 정보 보기는 설정을 떠나면 다시 가림
        S.tab = nextTab; closeModal(); render(); window.scrollTo(0, 0);
        if (nextTab === 'review' && S.token) pullIgnoreRules().catch(() => { });
        break;
      }
      case 'month-prev': S.month = addMonth(S.month, -1); S.calDay = null; await Promise.all([reloadMonth(), reloadTrend()]); render(); break;
      case 'month-next': S.month = addMonth(S.month, 1); S.calDay = null; await Promise.all([reloadMonth(), reloadTrend()]); render(); break;
      case 'month-now': S.month = nowMonthKST(); S.calDay = null; await Promise.all([reloadMonth(), reloadTrend()]); render(); break;
      case 'month-lock-toggle': {
        const lm = String(el.dataset.month || S.month);
        if (!/^\d{4}-\d{2}$/.test(lm)) break;
        const on = isMonthLocked(lm);
        if (!on) {
          if (!confirm(`${monthLabel(lm)}(${lm})을 마감 잠금할까요?\n잠긴 달의 거래는 잠금을 해제할 때까지 수정·삭제·추가·일괄 변경할 수 없어요.`)) break;
          S.prefs.lockedMonths = Array.from(new Set((S.prefs.lockedMonths || []).concat([lm]))).sort();
          savePrefs();
          toast(`${monthLabel(lm)}을 마감 잠금했어요`);
        } else {
          if (!confirm(`${monthLabel(lm)}(${lm})의 마감 잠금을 해제할까요?\n이 달의 거래를 다시 수정·추가할 수 있어요.`)) break;
          S.prefs.lockedMonths = (S.prefs.lockedMonths || []).filter(x => x !== lm);
          savePrefs();
          toast(`${monthLabel(lm)} 마감 잠금을 해제했어요`);
        }
        render();
        break;
      }
      case 'dday-register': {
        acting = true;
        try {
          const dm = el.dataset.month || nowMonthKST();
          if (isMonthLocked(dm)) { toast(lockMsg(dm, 'add'), true); break; }
          const r = await registerTemplate(el.dataset.id, dm);
          if (!r.ok) { toast(r.msg || '등록에 실패했어요', !r.done); break; }
          toast(`${monthLabel(dm)} 거래에 등록했어요`);
          await loadAll(); render();
        } finally { acting = false; }
        break;
      }
      case 'dday-card-perf': {
        S.tab = 'assets'; closeModal(); render();
        { const c = $('#card-perf'); if (c && c.scrollIntoView) c.scrollIntoView({ block: 'start' }); }
        break;
      }
      case 'set-filter': S.filters[el.dataset.key] = el.dataset.val; render(); break;
      case 'tx-view': S.txView = el.dataset.val === 'merchant' ? 'merchant' : el.dataset.val === 'calendar' ? 'calendar' : 'list'; render(); break;
      case 'tx-filters-toggle': S.txFiltersOpen = !S.txFiltersOpen; render(); break;
      case 'tx-more-toggle': S.txMoreOpen = !S.txMoreOpen; render(); break;
      case 'cal-select': {
        const ds = el.dataset.day || '';
        if (!/^\d{4}-\d{2}-\d{2}$/.test(ds)) break;
        S.calDay = S.calDay === ds ? null : ds;
        const box = $('#tx-results'); if (box) box.innerHTML = txResultsHTML(); else render();
        break;
      }
      case 'rev-quick-cat': await quickClassifyReview(el.dataset.id, el.dataset.cat); break;
      case 'rev-quick-cancel': await quickCancelReview(el.dataset.id); break;
      case 'rv-quick-all': await quickClassifyAllReview(); break;
      case 'rvq-apply': await applyReviewQuickModal(); break;
      case 'rvq-sel-all': case 'rvq-sel-none': {
        const m = S.modal;
        if (m && m.type === 'rvQuick' && !m.busy) {
          const on = act === 'rvq-sel-all';
          for (const it of rvQuickFiltered(m)) { if (on) m.sel[it.id] = true; else delete m.sel[it.id]; }
          rvQuickModalUpdate();
        }
        break;
      }
      case 'rvq-raw': {
        el.classList.toggle('open');
        break;
      }
      case 'mg-toggle': {
        const k = el.dataset.key;
        if (S.mExpand[k]) delete S.mExpand[k]; else S.mExpand[k] = true;
        const box = $('#tx-results'); if (box) box.innerHTML = txResultsHTML(); else render();
        break;
      }
      case 'cancel-fix-run': {
        if (S.cancelFixBusy) break;
        const targets = S.tx.filter(t => !t.canceled && isTxCanceled(t));
        if (!targets.length) { toast('반영할 거래가 없어요'); render(); break; }
        const lockedCf = targets.find(isTxLocked);
        if (lockedCf) { toast(lockMsg(monthOfTx(lockedCf), 'edit'), true); break; }
        S.cancelFixBusy = true; render();
        let ok = 0, fail = 0;
        try {
          for (const t of targets) {
            try {
              // 기존 '취소된 거래로 표시' 토글과 같은 RPC·파라미터(p_tx.canceled)
              const r = await rpc('ledger_tx_update', { p_token: S.token, p_id: t.id, p_tx: { canceled: true, needs_review: false } });
              if (r && r.ok) { t.canceled = true; ok++; } else fail++;
            } catch (e) { if (e instanceof AuthError) throw e; fail++; }
          }
        } finally { S.cancelFixBusy = false; }
        try { await loadAll(); } catch (e) { handleErr(e); }
        toast(fail ? `${ok}건 취소 반영 · ${fail}건 실패` : `${ok}건을 취소로 반영했어요`, fail > 0);
        render();
        break;
      }
      case 'tx-filter-reset':
        S.filters = { type: 'all', account: 'all', cat: 'all', q: '', sort: 'new', excluded: false, cancel: 'all' };
        render(); break;
      case 'cat-budget-save': {
        const name = el.dataset.name;
        const row = el.closest('.cb-edit-row');
        const input = row ? row.querySelector('input') : null;
        const raw = input ? input.value.trim() : '';
        if (raw === '') {
          delete S.prefs.categoryBudgets[name]; savePrefs(); toast(name + ' 예산을 해제했어요'); render(); break;
        }
        const v = Math.round(Number(raw));
        if (!isFinite(v) || v <= 0) { toast('0보다 큰 예산 금액을 입력해 주세요', true); break; }
        S.prefs.categoryBudgets[name] = v; savePrefs(); toast(name + ' 예산을 저장했어요'); render();
        break;
      }
      case 'cat-budget-clear': {
        const name = el.dataset.name;
        delete S.prefs.categoryBudgets[name]; savePrefs(); toast(name + ' 예산을 해제했어요'); render();
        break;
      }
      case 'sync-now': await syncNow(); break;
      case 'annual-open': {
        const y = Number(el.dataset.year) || Number(nowMonthKST().slice(0, 4));
        S.annualYear = y; S.annual = null;
        openModal({ type: 'annual' });
        await loadAnnual(y);
        break;
      }
      case 'annual-prev': await loadAnnual(S.annualYear - 1); break;
      case 'annual-next': await loadAnnual(S.annualYear + 1); break;
      case 'annual-now': await loadAnnual(Number(nowMonthKST().slice(0, 4))); break;
      case 'annual-reload': await loadAnnual(S.annualYear); break;
      case 'open-tx-add': openModal({ type: 'tx', tx: null }); break;
      case 'edit-tx': {
        const t = S.tx.find(x => x.id === el.dataset.id) || S.review.find(x => x.id === el.dataset.id);
        if (t) openModal({ type: 'tx', tx: t });
        break;
      }
      case 'modal-close': closeModal(); break;
      case 'help-open': openModal({ type: 'help', tab: safeTab(S.tab) }); break;
      case 'help-tab': {
        const hm = S.modal;
        if (!hm || hm.type !== 'help') break;
        const ht = HELP_TABS.find(t => t.id === el.dataset.tab);
        if (ht && ht.id !== hm.tab) { hm.tab = ht.id; renderModal(); }
        break;
      }
      case 'help-banner-close': {
        if (!S.helpDismissed) { S.helpDismissed = true; saveHelpDismissed(true); render(); }
        toast('안내를 닫았어요. ? 도움말에서 다시 볼 수 있어요');
        break;
      }
      case 'help-banner-restore': {
        S.helpDismissed = false; saveHelpDismissed(false);
        closeModal(); render();
        toast('가이드 배너를 다시 켰어요');
        break;
      }
      case 'exit-cancel': closeModal(); break;
      case 'exit-confirm': exitApp(); break;
      case 'tx-suggest': case 'rev-suggest': {
        const cat = el.dataset.cat || '';
        const selId = el.dataset.act === 'rev-suggest' ? ('#rev-cat-' + el.dataset.id) : '#tx-cat';
        const sel = $(selId);
        if (sel && cat) { sel.value = cat; toast('추천 카테고리를 선택했어요'); }
        break;
      }
      case 'tx-bulk-toggle': S.bulkMode = !S.bulkMode; S.bulkSel = {}; render(); break;
      case 'tx-bulk-select-all': {
        const list = bulkSelectableList('tx');
        if (bulkAllSelected('tx')) list.forEach(t => delete S.bulkSel[t.id]);
        else list.forEach(t => { S.bulkSel[t.id] = true; });
        render(); break;
      }
      case 'tx-bulk-clear': S.bulkSel = {}; render(); break;
      case 'tx-bulk-apply': await bulkApply('tx', 'category'); break;
      case 'tx-bulk-cancel': await bulkApply('tx', 'cancel'); break;
      case 'rv-bulk-toggle': S.rvBulkMode = !S.rvBulkMode; S.rvBulkSel = {}; render(); break;
      case 'rv-bulk-select-all': {
        const list = rvVisible();
        if (bulkAllSelected('rv')) list.forEach(t => delete S.rvBulkSel[t.id]);
        else list.forEach(t => { S.rvBulkSel[t.id] = true; });
        render(); break;
      }
      case 'rv-view': {
        const next = el.dataset.val === 'group' ? 'group' : 'each';
        if (S.rvView !== next) { S.rvView = next; saveRvView(); }
        render(); break;
      }
      case 'rv-group-toggle': {
        const k = el.dataset.key || '';
        if (!k) break;
        if (S.rvGroupOpen[k]) delete S.rvGroupOpen[k]; else S.rvGroupOpen[k] = true;
        render(); break;
      }
      case 'rv-group-cat': await classifyReviewGroup(el.dataset.key || '', el.dataset.cat || ''); break;
      case 'rev-exclude': {
        const t = (S.review || []).find(x => String(x.id) === String(el.dataset.id));
        if (!t) break;
        openExcludeModal([t.id], defaultExcludePattern(t), `${t.merchant || '(가맹점 미확인)'} · ${won(t.amount)} · ${niceDate(dateKey(t.occurred_at))}`);
        break;
      }
      case 'rv-exclude-group': {
        const { groups } = buildReviewGroups(rvVisible());
        const g = groups.find(x => x.key === (el.dataset.key || ''));
        if (!g) break;
        openExcludeModal(g.items.map(t => t.id), defaultExcludePatternGroup(g), `${g.label} ${g.items.length}건 · ${won(g.total)}`);
        break;
      }
      case 'rv-exclude-confirm': await confirmExcludeFromModal(); break;
      case 'rv-trash-open': case 'rv-rules-open':
        openModal({ type: 'rvTrash' });
        break;
      case 'rv-restore': restoreTrashItem(el.dataset.id || ''); break;
      case 'rv-purge': await purgeTrashItem(el.dataset.id || ''); break;
      case 'rv-trash-clear': await clearTrashAll(); break;
      case 'rv-pattern-del': await deleteIgnorePatternById(el.dataset.id || ''); break;
      case 'rv-bulk-clear': S.rvBulkSel = {}; render(); break;
      case 'rv-bulk-apply': await bulkApply('rv', 'category'); break;
      case 'rv-bulk-cancel': await bulkApply('rv', 'cancel'); break;
      case 'similar-open': {
        const scope = el.dataset.scope === 'review' ? 'review' : 'tx';
        if (similarGroupFor(el.dataset.brand, scope)) openModal({ type: 'similar', brand: el.dataset.brand, scope });
        break;
      }
      case 'similar-hide': {
        const m = S.modal;
        if (m && m.type === 'similar' && m.brand && !(S.similarHidden || []).includes(m.brand)) {
          S.similarHidden = (S.similarHidden || []).concat(m.brand);
          saveSimilarHidden();
        }
        closeModal(); render(); toast('이 브랜드는 다시 알리지 않을게요');
        break;
      }
      case 'similar-cat-pick': {
        const m = S.modal;
        if (!m || m.type !== 'similar') break;
        const catId = el.dataset.cat || '';
        if (!catId || !S.cats.some(c => c.id === catId)) break;
        m.catId = catId; m.catInit = true;
        const sel = $('#similar-cat');
        if (sel) sel.value = catId;
        syncSimilarModalControls();
        break;
      }
      case 'similar-unify': {
        const m = S.modal;
        if (!m || m.type !== 'similar' || S.similarBusy) break;
        const g = similarGroupFor(m.brand, m.scope);
        if (!g) { closeModal(); break; }
        const repName = similarRepValue(m, g);
        const catId = similarCatValue(m);
        const cat = catId ? S.cats.find(c => c.id === catId) : null;
        const addRule = !!($('#similar-add-rule') && $('#similar-add-rule').checked);
        const targets = g.items.filter(t => String(t.merchant || '').trim() !== repName || (cat && (t.category_id || '') !== cat.id));
        if (!targets.length) { closeModal(); break; }
        const lockedTarget = targets.find(isTxLocked);
        if (lockedTarget) { toast(lockMsg(monthOfTx(lockedTarget), 'edit'), true); break; }
        const origNames = Array.from(new Set([repName].concat(g.variants.map(v => v.name || '').map(x => String(x).trim()).filter(Boolean))));
        S.similarBusy = true;
        let ok = 0, fail = 0;
        try {
          for (const t of targets) {
            const patch = { merchant: repName };
            if (cat) { patch.category_id = cat.id; patch.needs_review = false; }
            try {
              const r = await rpc('ledger_tx_update', { p_token: S.token, p_id: t.id, p_tx: patch });
              if (r && r.ok !== false) {
                t.merchant = repName;
                if (cat) { t.category_id = cat.id; t.needs_review = false; }
                ok++;
              } else fail++;
            } catch (e) { if (e instanceof AuthError) throw e; fail++; }
          }
          if (addRule && cat) {
            for (const mer of origNames) {
              try { await learnMerchantRule(mer, cat.id); } catch (e) { if (e instanceof AuthError) throw e; }
            }
          }
        } finally { S.similarBusy = false; }
        closeModal();
        try { await loadAll(); } catch (e) { handleErr(e); }
        let msg = cat
          ? `${ok}건 이름을 ${josaRo(`'${repName}'`)} 통일하고 ${josaRo(`'${cat.name}'`)} 분류했어요`
          : `${ok}건 이름을 ${josaRo(`'${repName}'`)} 통일했어요`;
        if (fail) msg += ` · ${fail}건 실패`;
        toast(msg, fail > 0);
        render();
        break;
      }
      case 'dup-open': {
        const scope = el.dataset.scope === 'review' ? 'review' : 'tx';
        const groups = detectDuplicates(scope === 'review' ? rvVisible() : S.tx);
        if (!groups.length) { toast('중복 의심 거래가 없어요. 새 거래가 들어오면 다시 확인할게요'); break; }
        openModal({ type: 'dup', scope, keep: {}, del: {}, busy: false });
        break;
      }
      case 'dup-hide': {
        const m = S.modal;
        if (!m || m.type !== 'dup' || m.busy) break;
        const key = el.dataset.key || '';
        if (key && !(S.dupHidden || []).includes(key)) { S.dupHidden = (S.dupHidden || []).concat(key); saveDupHidden(); }
        markDupClean();
        closeModal();
        render();
        toast('이 묶음은 다시 알리지 않을게요');
        break;
      }
      case 'dup-apply': {
        const m = S.modal;
        if (!m || m.type !== 'dup' || m.busy) break;
        const total = dupDelCount(m);
        if (!total) { toast('삭제할 중복 거래를 선택해 주세요', true); break; }
        const lockedDup = [];
        for (const g of m.groups) for (const t of g.items) {
          const tid = String(t.id);
          if (tid !== String(m.keep[g.key] || '') && m.del[g.key] && m.del[g.key][tid] && isTxLocked(t)) lockedDup.push(t);
        }
        if (lockedDup.length) { toast(lockMsg(monthOfTx(lockedDup[0]), 'edit'), true); break; }
        if (!confirm(`선택한 중복 ${total}건을 삭제할까요?\n남길 거래는 그대로 유지돼요.`)) break;
        m.busy = true; renderModal();
        let ok = 0, fail = 0;
        try {
          for (const g of m.groups) {
            const keepId = String(m.keep[g.key] || '');
            for (const t of g.items) {
              const id = String(t.id);
              if (id === keepId || !(m.del[g.key] && m.del[g.key][id])) continue;
              try {
                const r = await rpc('ledger_tx_delete', { p_token: S.token, p_id: t.id });
                if (r && r.ok !== false) ok++; else fail++;
              } catch (e) { if (e instanceof AuthError) throw e; fail++; }
            }
          }
        } finally { m.busy = false; }
        closeModal();
        if (ok > 0) markDupClean();
        try { await loadAll(); } catch (e) { handleErr(e); }
        toast(fail ? `중복 ${ok}건 삭제 · ${fail}건 실패` : `중복 ${ok}건을 정리했어요`, fail > 0);
        render();
        break;
      }
      case 'cat-edit-open': {
        const c = S.cats.find(x => String(x.id) === String(el.dataset.id));
        if (!c) break;
        openModal({ type: 'catEdit', id: c.id, busy: false, step: '' });
        break;
      }
      case 'cat-edit-save': await saveCategoryEdit(el.dataset.id || ''); break;
      case 'cat-merge-open': openCatMerge(); break;
      case 'cat-merge-reload': loadCatMergePreview().catch(() => { }); break;
      case 'cat-merge-apply': await applyCategoryMerge(); break;
      case 'tx-save': acting = true; try { await saveTx(el.dataset.id || null); } finally { acting = false; } break;
      case 'tx-delete': {
        const delTx = S.tx.find(x => x.id === el.dataset.id) || S.review.find(x => x.id === el.dataset.id);
        if (delTx && isTxLocked(delTx)) { toast(lockMsg(monthOfTx(delTx), 'edit'), true); break; }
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
        const rvTx = S.review.find(x => x.id === el.dataset.id);
        if (rvTx && isTxLocked(rvTx)) { toast(lockMsg(monthOfTx(rvTx), 'edit'), true); break; }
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
      case 'cat-quick-add': {
        const name = String(el.dataset.name || '').trim();
        if (!name) break;
        acting = true;
        try {
          const cat = await addQuickCategory({
            name, icon: el.dataset.icon || '', color: el.dataset.color || '#8b95a1', kind: el.dataset.kind || 'expense',
          });
          if (!cat) { toast('카테고리를 추가하지 못했어요', true); break; }
          toast(`'${cat.name}' 카테고리를 추가했어요`);
          const ctx = el.dataset.for || '';
          if (ctx === 'tx-modal') {
            // 모달에 입력 중인 값은 그대로 두고, 카테고리 목록에 새 옵션만 더해 바로 선택한다
            const sel = $('#tx-cat');
            if (sel) {
              const grp = Array.from(sel.querySelectorAll('optgroup')).find(g => g.label === (cat.kind === 'income' ? '수입 카테고리' : '지출 카테고리'));
              const opt = document.createElement('option');
              opt.value = cat.id; opt.textContent = (cat.icon ? cat.icon + ' ' : '') + cat.name;
              if (grp) grp.appendChild(opt); else sel.appendChild(opt);
              sel.value = cat.id;
            }
            const slot = $('#tx-suggest-slot');
            if (slot) slot.innerHTML = suggestChipHTML(($('#tx-merchant') || {}).value || '', { for: 'tx-modal' });
          } else if (ctx === 'rev') {
            const id = el.dataset.id || '';
            render();
            const sel = document.getElementById('rev-cat-' + id);
            if (sel) sel.value = cat.id;
          } else if (ctx === 'bulk') {
            render();
            const sel = $('#bulk-cat');
            if (sel) sel.value = cat.id;
          } else if (ctx === 'similar') {
            if (S.modal && S.modal.type === 'similar') { S.modal.catId = cat.id; S.modal.catInit = true; renderModal(); }
            else render();
          } else {
            render();
          }
        } finally { acting = false; }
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
      case 'trend-retry': await reloadTrend(); render(); break;
      case 'retry-connection': S.ready = false; render(); await boot(); break;
      case 'edit-card-pref': {
        const a = S.accounts.find(x => x.id === el.dataset.id);
        if (a) openModal({ type: 'cardPref', acc: a });
        break;
      }
      case 'cp-save': {
        const id = el.dataset.id;
        const a = S.accounts.find(x => x.id === id); if (!a) break;
        const tv = $('#cp-target').value.trim(), dv = $('#cp-day').value.trim();
        const t = tv === '' ? 0 : Math.round(Number(tv));
        const d = dv === '' ? 0 : Math.round(Number(dv));
        if (tv !== '' && (!isFinite(t) || t < 0)) { toast('목표 실적을 확인해 주세요', true); break; }
        if (dv !== '' && (!isFinite(d) || d < 1 || d > 31)) { toast('결제일은 1~31일 사이로 입력해 주세요', true); break; }
        const o = {};
        if (t > 0) o.target = t;
        if (d >= 1) o.payDay = d;
        if (Object.keys(o).length) S.prefs.cardSettings[id] = o;
        else delete S.prefs.cardSettings[id];
        savePrefs(); closeModal(); toast('카드 실적 설정을 저장했어요'); render();
        break;
      }
      case 'cp-clear': {
        const id = el.dataset.id;
        delete S.prefs.cardSettings[id];
        savePrefs(); closeModal(); toast('보완값을 지웠어요'); render();
        break;
      }
      case 'budget-save': {
        const v = Math.round(Number($('#budget-input').value));
        if (!v || v <= 0 || !isFinite(v)) { toast('월 목표 예산을 입력해 주세요', true); break; }
        S.prefs.budget = v; savePrefs(); toast('월 목표 예산을 저장했어요'); render();
        break;
      }
      case 'budget-clear': {
        S.prefs.budget = 0; savePrefs(); toast('월 목표 예산을 해제했어요'); render();
        break;
      }
      case 'tpl-list': S.tplFromList = false; openModal({ type: 'tplList' }); break;
      case 'tpl-add': {
        S.tplFromList = !!(S.modal && S.modal.type === 'tplList');
        openModal({ type: 'tpl', tpl: null });
        break;
      }
      case 'tpl-edit': {
        const t = tplById(el.dataset.id); if (!t) break;
        S.tplFromList = !!(S.modal && S.modal.type === 'tplList');
        openModal({ type: 'tpl', tpl: t });
        break;
      }
      case 'tpl-save': {
        const id = el.dataset.id || '';
        const name = $('#tpl-name').value.trim();
        const amount = Math.round(Number($('#tpl-amount').value));
        const day = Math.round(Number($('#tpl-day').value));
        const type = $('#tpl-type').value === 'income' ? 'income' : 'expense';
        if (!name) { toast('이름을 입력해 주세요', true); break; }
        if (!amount || amount <= 0) { toast('금액을 입력해 주세요', true); break; }
        if (!(day >= 1 && day <= 31)) { toast('매월 날짜는 1~31일 사이로 입력해 주세요', true); break; }
        const tpl = {
          id: id || ('tpl_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7)),
          type, name, amount, day,
          categoryId: $('#tpl-cat').value || '',
          accountId: $('#tpl-acc').value || '',
          memo: $('#tpl-memo').value.trim(),
        };
        const idx = S.prefs.templates.findIndex(t => t.id === tpl.id);
        if (idx >= 0) S.prefs.templates[idx] = tpl; else S.prefs.templates.push(tpl);
        savePrefs();
        toast(id ? '템플릿을 수정했어요' : '템플릿을 추가했어요');
        closeModal();
        render();
        break;
      }
      case 'tpl-del': {
        const t = tplById(el.dataset.id); if (!t) break;
        if (!confirm(`'${t.name}' 템플릿을 삭제할까요?`)) break;
        S.prefs.templates = S.prefs.templates.filter(x => x.id !== t.id);
        delete S.prefs.tplDone[t.id];
        savePrefs(); toast('템플릿을 삭제했어요'); render();
        break;
      }
      case 'tpl-reg-one': {
        acting = true;
        try {
          const r = await registerTemplate(el.dataset.id, nowMonthKST());
          if (!r.ok) { toast(r.msg || '등록에 실패했어요', !r.done); break; }
          toast('이번 달 거래에 등록했어요');
          await loadAll(); render();
        } finally { acting = false; }
        break;
      }
      case 'tpl-reg-all': {
        acting = true;
        try { await registerAllTemplates(); } finally { acting = false; }
        break;
      }
      case 'csv-open': openModal({ type: 'csv' }); break;
      case 'csv-all': downloadCSV('all'); break;
      case 'csv-filtered': downloadCSV('filtered'); break;
      case 'prefs-backup': {
        const data = { app: 'household-ledger', version: 1, exportedAt: new Date().toISOString(), prefs: exportablePrefs() };
        downloadBlob(`가계부-설정백업-${todayKST().replace(/-/g, '')}.json`, new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
        toast('설정 백업 파일을 내려받았어요');
        break;
      }
      case 'pwa-install': {
        if (!deferredInstall) { toast('브라우저 메뉴에서 홈 화면에 추가를 선택해 주세요'); break; }
        const p = deferredInstall;
        deferredInstall = null;
        try {
          await p.prompt();
          const c = await p.userChoice;
          if (c && c.outcome === 'accepted') toast('홈 화면에 추가를 시작했어요');
          else toast('홈 화면 추가를 취소했어요');
        } catch (e) { toast('설치 안내를 열 수 없어요', true); }
        if (S.ready && S.token) render();
        break;
      }
      case 'pwa-dismiss': {
        S.installForce = false;
        S.prefs.installDismissed = true; savePrefs();
        toast('안내를 닫았어요. 설정에서 다시 열 수 있어요');
        render();
        break;
      }
      case 'pwa-show': {
        S.installForce = true;
        S.prefs.installDismissed = false; savePrefs();
        render();
        break;
      }
      /* ── v20: 쓸 수 있는 돈 토글 · 고정비 · 목표 · 사업 경비 · 설정 마스킹 · 위험 영역 ── */
      case 'v20-toggle-biz': LedgerV20.setExcludeBiz(!LedgerV20.excludeBizOn()); render(); break;
      case 'v20-drill': {
        const id = el.dataset.cat;
        LedgerV20.ui.drill = (LedgerV20.ui.drill === id) ? null : id;
        render();
        if (LedgerV20.ui.drill) { const p = $('#v20-drill-panel'); if (p && p.scrollIntoView) p.scrollIntoView({ block: 'nearest' }); }
        break;
      }
      case 'v20-fx-filter': LedgerV20.ui.fixedFilter = el.dataset.val === 'subs' ? 'subs' : 'all'; render(); break;
      case 'v20-fx-add': {
        const name = (($('#v20-fx-name') || {}).value || '').trim();
        const amt = Number(($('#v20-fx-amount') || {}).value);
        const kind = (($('#v20-fx-kind') || {}).value) === 'subscription' ? 'subscription' : 'fixed';
        if (!name) { toast('고정비 이름을 입력해 주세요', true); break; }
        if (!amt || amt <= 0) { toast('월 금액을 입력해 주세요', true); break; }
        LedgerV20.addFixed({ name, amount: amt, kind });
        toast(`${name} ${won(amt)}을 ${kind === 'subscription' ? '구독' : '고정 지출'}에 추가했어요`);
        render();
        break;
      }
      case 'v20-fx-del': {
        const f = LedgerV20.fixedList().find(x => x.id === el.dataset.id); if (!f) break;
        if (!confirm(`'${f.name}'을(를) 고정비에서 뺄까요?`)) break;
        LedgerV20.delFixed(f.id); render();
        break;
      }
      case 'v20-goal-add': openModal({ type: 'goal', goal: null }); break;
      case 'v20-goal-suggest': {
        const sug = LedgerV20.emergencySuggest((S.trend && S.trend.tx) || S.tx, todayKST());
        openModal({ type: 'goal', goal: sug });
        break;
      }
      case 'v20-goal-edit': {
        const g = LedgerV20.goals().find(x => x.id === el.dataset.id); if (!g) break;
        openModal({ type: 'goal', goal: Object.assign({}, g) });
        break;
      }
      case 'v20-goal-save': {
        const id = el.dataset.id || null;
        const name = (($('#v20-goal-name') || {}).value || '').trim();
        const target = Number(($('#v20-goal-target') || {}).value);
        const deadline = (($('#v20-goal-deadline') || {}).value) || '';
        const kind = (($('#v20-goal-kind') || {}).value) || 'saving';
        if (!name) { toast('목표 이름을 입력해 주세요', true); break; }
        if (!target || target <= 0) { toast('목표 금액을 입력해 주세요', true); break; }
        if (id) { LedgerV20.updateGoal(id, { name, target, deadline, kind }); toast('목표를 수정했어요'); }
        else { LedgerV20.addGoal({ name, target, deadline, kind }); toast('목표를 만들었어요'); }
        S.modal = null; renderModal(); render();
        break;
      }
      case 'v20-goal-del': {
        const g = LedgerV20.goals().find(x => x.id === el.dataset.id); if (!g) break;
        if (!confirm(`'${g.name}' 목표를 삭제할까요?\n배분 기록도 함께 지워져요.`)) break;
        LedgerV20.delGoal(g.id);
        if (S.modal) { S.modal = null; renderModal(); }
        toast('목표를 삭제했어요'); render();
        break;
      }
      case 'v20-alloc': {
        const gid = el.dataset.id;
        const inp = $('#v20-alloc-amt-' + gid);
        const amt = Number(inp ? inp.value : 0);
        if (!amt || amt <= 0) { toast('넣을 금액을 입력해 주세요', true); break; }
        const a = LedgerV20.addAlloc(gid, amt, todayKST());
        if (!a) { toast('배분에 실패했어요', true); break; }
        toast(`${won(amt)}을 목표에 넣었어요`); render();
        break;
      }
      case 'v20-alloc-del': {
        if (!confirm('이 배분 기록을 지울까요?')) break;
        LedgerV20.delAlloc(el.dataset.id, el.dataset.aid); render();
        break;
      }
      case 'v20-biz-csv': await exportV20BizCsv(($('#v20-biz-year') || {}).value); break;
      case 'v20-reveal': S.reveal[el.dataset.key] = !S.reveal[el.dataset.key]; render(); break;
      case 'v20-copy-secret': await copyText(settingsSecret[el.dataset.key] || ''); break;
      case 'v20-json-export': {
        const data = LedgerV20.jsonBackup();
        downloadBlob(`가계부-v20설정-${todayKST().replace(/-/g, '')}.json`, new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
        toast('v20 추가 설정을 JSON으로 내보냈어요');
        break;
      }
      case 'v20-reset': LedgerV20.ui.confirmReset = true; render(); break;
      case 'v20-reset-cancel': LedgerV20.ui.confirmReset = false; render(); break;
      case 'v20-reset-confirm': LedgerV20.reset(); LedgerV20.ui.confirmReset = false; toast('v20 추가 설정을 초기화했어요 (거래·계좌·예산은 그대로)'); render(); break;
      case 'v20-goto-cats': {
        S.tab = 'settings'; render();
        { const c = $('#cat-manage-card'); if (c && c.scrollIntoView) c.scrollIntoView({ block: 'start' }); }
        break;
      }
      default: break;
    }
  }

  /* ═══════════════ 길게 눌러 선택 (롱프레스) ═══════════════
     - 거래내역(#tx-results) 행·결제처별 모아보기 펼친 행·확인함 카드에서 450ms 이상 누르면
       선택 모드를 켜고 누른 항목을 바로 선택(이미 선택 모드면 토글). 10px 넘게 움직이면 취소.
     - 롱프레스 직후 발생하는 click 1회는 lastLongPressAt로 무시해 수정 모달·체크박스 중복 토글을 막는다. */
  const LONG_PRESS_MS = 450;
  const LONG_PRESS_MOVE_PX = 10;
  let lpState = null;
  let lastLongPressAt = 0;

  function longPressRow(target) {
    if (!target || !target.closest) return null;
    if (target.closest('input, select, textarea, .bulk-check, label')) return null;
    const txRow = target.closest('#tx-results .tx-row[data-id], #tx-results .tx-row[data-row-id]');
    if (txRow) {
      const btn = target.closest('button, a');
      if (btn && btn !== txRow && !btn.classList.contains('tx-row')) return null;
      const id = txRow.dataset.rowId || txRow.dataset.id;
      if (!id) return null;
      return { el: txRow, scope: 'tx', id: String(id) };
    }
    const rv = target.closest('.review-card[data-review-id]');
    if (rv) {
      if (target.closest('button, a')) return null;
      return { el: rv, scope: 'rv', id: String(rv.dataset.reviewId) };
    }
    return null;
  }

  function clearLpState(removeVisual) {
    if (!lpState) return;
    if (lpState.timer) clearTimeout(lpState.timer);
    if (removeVisual && lpState.row && lpState.row.el) {
      try { lpState.row.el.classList.remove('pressing'); } catch (e) { }
    }
    lpState = null;
  }

  function fireLongPress(row) {
    lastLongPressAt = Date.now();
    try { if (navigator.vibrate) navigator.vibrate(15); } catch (e) { }
    if (row.scope === 'rv') {
      if (!S.rvBulkMode) { S.rvBulkMode = true; S.rvBulkSel = { [row.id]: true }; }
      else if (S.rvBulkSel[row.id]) delete S.rvBulkSel[row.id];
      else S.rvBulkSel[row.id] = true;
      render();
    } else {
      if (!S.bulkMode) { S.bulkMode = true; S.bulkSel = { [row.id]: true }; }
      else if (S.bulkSel[row.id]) delete S.bulkSel[row.id];
      else S.bulkSel[row.id] = true;
      render();
    }
  }

  function beginLongPress(target, x, y) {
    const row = longPressRow(target);
    if (!row) return;
    clearLpState(true);
    const st = { row, x, y, timer: null };
    row.el.classList.add('pressing');
    st.timer = setTimeout(() => {
      st.timer = null;
      if (lpState !== st) return;
      lpState = null;
      fireLongPress(row);
    }, LONG_PRESS_MS);
    lpState = st;
  }

  function moveLongPress(x, y) {
    if (!lpState) return;
    if (Math.hypot(x - lpState.x, y - lpState.y) > LONG_PRESS_MOVE_PX) clearLpState(true);
  }

  /* ═══════════════ 확인함 카드 스와이프 (모바일 터치)
     - 오른쪽 스와이프(수평 70px 이상): 추천 카테고리로 즉시 확정
     - 왼쪽 스와이프: 건너뛰기 — 카드를 목록 맨 뒤로 보냄(서버 변경 없음)
     - 세로 움직임이 더 크면 스와이프로 보지 않고 스크롤에 맡긴다. */
  const SWIPE_MIN_PX = 70;
  const SWIPE_START_PX = 12;
  let swipeState = null;
  let lastSwipeAt = 0;

  function reviewCardForSwipe(target) {
    if (!target || !target.closest) return null;
    if (target.closest('input, select, textarea, label, button, a')) return null;
    return target.closest('.review-card[data-review-id]');
  }
  function beginSwipe(target, x, y) {
    if (S.rvBulkMode) return;
    const card = reviewCardForSwipe(target);
    if (!card) return;
    swipeState = { card, id: String(card.dataset.reviewId || ''), x, y, dx: 0, mode: '' };
  }
  function moveSwipe(x, y) {
    if (!swipeState) return;
    const dx = x - swipeState.x, dy = y - swipeState.y;
    if (!swipeState.mode) {
      if (Math.abs(dx) < SWIPE_START_PX && Math.abs(dy) < SWIPE_START_PX) return;
      if (Math.abs(dx) > Math.abs(dy) * 1.2) {
        swipeState.mode = 'h';
        clearLpState(true); // 가로 스와이프 시작 → 롱프레스 취소
      } else {
        swipeState = null; return; // 세로 스크롤에 맡김
      }
    }
    swipeState.dx = dx;
    const clamped = Math.max(-120, Math.min(120, dx));
    swipeState.card.style.transform = `translateX(${clamped}px)`;
    swipeState.card.classList.add('swiping');
    swipeState.card.classList.toggle('swipe-right', dx > 0);
    swipeState.card.classList.toggle('swipe-left', dx < 0);
  }
  function endSwipe() {
    if (!swipeState) return;
    const st = swipeState; swipeState = null;
    if (st.mode !== 'h') return;
    if (st.card) {
      st.card.classList.remove('swiping', 'swipe-right', 'swipe-left');
      st.card.style.transform = '';
    }
    lastSwipeAt = Date.now();
    if (st.dx >= SWIPE_MIN_PX) {
      const t = (S.review || []).find(x => x.id === st.id);
      if (!t) return;
      if (isTxCanceled(t) || t.type === 'transfer') { toast('이 거래는 스와이프로 분류할 수 없어요'); return; }
      const c = suggestCategory(t.merchant);
      if (!c || !S.cats.some(x => x.id === c.id)) { toast('추천 카테고리가 없어요', true); return; }
      quickClassifyReview(st.id, c.id).catch(handleErr);
    } else if (st.dx <= -SWIPE_MIN_PX) {
      const t = (S.review || []).find(x => x.id === st.id);
      if (!t) return;
      S.review = (S.review || []).filter(x => x.id !== st.id).concat([t]);
      render();
      toast('맨 뒤로 보냈어요');
    }
  }

  if (window.PointerEvent) {
    document.addEventListener('pointerdown', ev => {
      if (ev.button != null && ev.button !== 0) return;
      if (lastLongPressAt && Date.now() - lastLongPressAt > 60) lastLongPressAt = 0;
      beginLongPress(ev.target, ev.clientX, ev.clientY);
      beginSwipe(ev.target, ev.clientX, ev.clientY);
    });
    document.addEventListener('pointermove', ev => {
      moveLongPress(ev.clientX, ev.clientY);
      moveSwipe(ev.clientX, ev.clientY);
    }, { passive: true });
    document.addEventListener('pointerup', () => { clearLpState(true); endSwipe(); });
    document.addEventListener('pointercancel', () => { clearLpState(true); endSwipe(); });
  } else {
    document.addEventListener('touchstart', ev => {
      if (lastLongPressAt && Date.now() - lastLongPressAt > 60) lastLongPressAt = 0;
      const t = ev.touches && ev.touches[0]; if (!t) return;
      beginLongPress(ev.target, t.clientX, t.clientY);
      beginSwipe(ev.target, t.clientX, t.clientY);
    }, { passive: true });
    document.addEventListener('touchmove', ev => {
      const t = ev.touches && ev.touches[0]; if (!t) return;
      moveLongPress(t.clientX, t.clientY);
      moveSwipe(t.clientX, t.clientY);
    }, { passive: true });
    document.addEventListener('touchend', () => { clearLpState(true); endSwipe(); }, { passive: true });
    document.addEventListener('touchcancel', () => { clearLpState(true); endSwipe(); }, { passive: true });
    document.addEventListener('mousedown', ev => {
      if (ev.button != null && ev.button !== 0) return;
      if (lastLongPressAt && Date.now() - lastLongPressAt > 60) lastLongPressAt = 0;
      beginLongPress(ev.target, ev.clientX, ev.clientY);
      beginSwipe(ev.target, ev.clientX, ev.clientY);
    });
    document.addEventListener('mousemove', ev => {
      moveLongPress(ev.clientX, ev.clientY);
      moveSwipe(ev.clientX, ev.clientY);
    }, { passive: true });
    document.addEventListener('mouseup', () => { clearLpState(true); endSwipe(); });
  }
  window.addEventListener('scroll', () => clearLpState(true), { passive: true, capture: true });
  document.addEventListener('contextmenu', ev => {
    if (longPressRow(ev.target)) ev.preventDefault();
  });

  // 롱프레스·스와이프 직후의 click 1회만 무시 (거래 수정 모달 열림·칩 중복 탭 방지)
  document.addEventListener('click', ev => {
    if ((lastLongPressAt && Date.now() - lastLongPressAt < 600)
      || (lastSwipeAt && Date.now() - lastSwipeAt < 300)) {
      lastLongPressAt = 0;
      ev.preventDefault();
      ev.stopPropagation();
    }
  }, true);

  document.addEventListener('click', async ev => {
    const el = ev.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act;
    if (act === 'modal-backdrop') { if (ev.target === el && !(S.modal && S.modal.busy)) closeModal(); return; }
    try { await handleAct(act, el); }
    catch (e) { handleErr(e); }
  });

  document.addEventListener('change', async ev => {
    const dupKeep = ev.target.closest && ev.target.closest('[data-dup-keep]');
    if (dupKeep) {
      const m = S.modal;
      if (m && m.type === 'dup' && !m.busy) {
        const key = dupKeep.dataset.dupKeep, id = String(dupKeep.dataset.dupId || '');
        const g = (m.groups || []).find(x => x.key === key);
        if (g && id) {
          m.keep[key] = id;
          const next = {};
          for (const t of g.items) { const tid = String(t.id); if (tid !== id) next[tid] = true; }
          m.del[key] = next;
          syncDupGroupDom(m, key);
        }
      }
      return;
    }
    const dupDel = ev.target.closest && ev.target.closest('[data-dup-del]');
    if (dupDel) {
      const m = S.modal;
      if (m && m.type === 'dup' && !m.busy) {
        const key = dupDel.dataset.dupDel, id = String(dupDel.dataset.dupId || '');
        if (id && id !== String(m.keep[key])) {
          m.del[key] = m.del[key] || {};
          if (dupDel.checked) m.del[key][id] = true; else delete m.del[key][id];
          syncDupGroupDom(m, key);
        }
      }
      return;
    }
    const cmSrc = ev.target.closest && ev.target.closest('[data-cm-src]');
    if (cmSrc) {
      const m = S.modal;
      if (m && m.type === 'catMerge' && !m.busy) {
        const id = String(cmSrc.dataset.cmSrc || '');
        const cat = S.cats.find(c => String(c.id) === id);
        if (cat) {
          m.src = m.src || {};
          if (cmSrc.checked) {
            const first = S.cats.find(c => m.src[c.id]);
            if (first && kindOfCat(first) !== kindOfCat(cat)) {
              cmSrc.checked = false;
              toast('같은 구분(지출/수입)의 카테고리끼리만 합칠 수 있어요', true);
              return;
            }
            m.src[id] = true;
            if (String(m.targetId) === id) { m.targetId = ''; }
          } else {
            delete m.src[id];
          }
        }
        renderModal();
      }
      return;
    }
    const cmMode = ev.target.closest && ev.target.closest('[data-cm-target-mode]');
    if (cmMode) {
      const m = S.modal;
      if (m && m.type === 'catMerge' && !m.busy) {
        m.targetMode = cmMode.value === 'new' ? 'new' : 'existing';
        if (m.targetMode === 'new') m.targetId = '';
        else m.newName = '';
        renderModal();
      }
      return;
    }
    const txCb = ev.target.closest && ev.target.closest('[data-bulk-tx]');
    if (txCb) {
      if (txCb.checked) S.bulkSel[txCb.dataset.bulkTx] = true; else delete S.bulkSel[txCb.dataset.bulkTx];
      render(); return;
    }
    const rvCb = ev.target.closest && ev.target.closest('[data-bulk-rv]');
    if (rvCb) {
      if (rvCb.checked) S.rvBulkSel[rvCb.dataset.bulkRv] = true; else delete S.rvBulkSel[rvCb.dataset.bulkRv];
      render(); return;
    }
    const gCb = ev.target.closest && ev.target.closest('[data-rv-group-check]');
    if (gCb) {
      const key = gCb.dataset.rvGroupCheck, gid = String(gCb.dataset.id || '');
      const { groups } = buildReviewGroups(rvVisible());
      const g = groups.find(x => x.key === key);
      if (g) {
        const prev = S.rvGroupSel[key] || null;
        const next = {};
        for (const it of g.items) {
          if (!isGroupClassifiable(it)) continue;
          next[String(it.id)] = String(it.id) === gid ? !!gCb.checked : !prev || prev[String(it.id)] !== false;
        }
        S.rvGroupSel[key] = next;
      }
      return;
    }
    const rvqCb = ev.target.closest && ev.target.closest('[data-rvq-check]');
    if (rvqCb) {
      const m = S.modal;
      if (m && m.type === 'rvQuick') {
        const id = rvqCb.dataset.rvqCheck;
        if (rvqCb.checked) m.sel[id] = true; else delete m.sel[id];
        const row = rvqCb.closest('.rvq-row'); if (row) { row.classList.toggle('off', !rvqCb.checked); row.classList.toggle('skip', rvqCb.checked && !(m.catPick[id] || '')); }
        rvQuickCountsUpdate(m);
      }
      return;
    }
    const qCatCb = ev.target.closest && ev.target.closest('[data-rvq-cat]');
    if (qCatCb) {
      const m = S.modal;
      if (m && m.type === 'rvQuick') {
        const id = qCatCb.dataset.rvqCat;
        m.catPick[id] = qCatCb.value || '';
        const row = qCatCb.closest('.rvq-row'); if (row) {
          row.classList.toggle('changed', !!qCatCb.value && qCatCb.value !== row.dataset.rec);
          const cb = row.querySelector('[data-rvq-check]');
          row.classList.toggle('skip', qCatCb.value === '' && !!(cb && cb.checked));
        }
        rvQuickCountsUpdate(m);
      }
      return;
    }
    if (ev.target && ev.target.id === 'tx-date') { syncTxLockState(); return; }
    const el = ev.target.closest('[data-change]');
    if (!el) return;
    const k = el.dataset.change;
    try {
      if (k === 'f-account') { S.filters.account = el.value; render(); }
      else if (k === 'f-cat') { S.filters.cat = el.value; render(); }
      else if (k === 'f-sort') { S.filters.sort = el.value; render(); }
      else if (k === 'f-cancel') { S.filters.cancel = el.value; render(); }
      else if (k === 'f-excluded') { S.filters.excluded = !!el.checked; render(); }
      else if (k === 'rv-auto-rule') { S.reviewAutoRule = !!el.checked; saveReviewAutoRule(); toast(S.reviewAutoRule ? '규칙 자동 학습을 켰어요' : '규칙 자동 학습을 껐어요'); }
      else if (k === 'rvq-auto-rule') {
        S.reviewAutoRule = !!el.checked; saveReviewAutoRule();
        const tb = $('#rv-auto-rule'); if (tb) tb.checked = S.reviewAutoRule;
      }
      else if (k === 'rvq-catf') { if (S.modal && S.modal.type === 'rvQuick') { S.modal.catF = el.value || ''; rvQuickModalUpdate(); } }
      else if (k === 'cm-target-id') {
        if (S.modal && S.modal.type === 'catMerge' && !S.modal.busy) {
          const id = el.value || '';
          S.modal.targetId = id;
          if (id && S.modal.src && S.modal.src[id]) { S.modal.targetId = ''; el.value = ''; toast('남길 카테고리는 원본에서 빼 주세요', true); }
          syncCatMergeModal();
        }
      }
      else if (k === 'similar-cat') {
        if (S.modal && S.modal.type === 'similar') { S.modal.catId = el.value || ''; S.modal.catInit = true; syncSimilarModalControls(); }
      }
      else if (k === 'tx-type') { syncTxFields(); }
      else if (k === 'acc-kind') { syncAccFields(); }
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
      else if (k === 'prefs-file') { const f = el.files && el.files[0]; el.value = ''; if (f) await handlePrefsFile(f); }
      else if (k === 'v20-file') { const f = el.files && el.files[0]; el.value = ''; if (f) await handleV20File(f); }
      else if (k === 'tpl-type') { syncTplCat(); }
    } catch (e) { handleErr(e); }
  });

  document.addEventListener('input', ev => {
    if (ev.target && ev.target.id === 'tx-date') { syncTxLockState(); }
    if (ev.target && ev.target.id === 'tx-merchant') {
      const slot = $('#tx-suggest-slot');
      if (slot) slot.innerHTML = suggestChipHTML(ev.target.value, { for: 'tx-modal' });
      // v20: 기억된 사업 경비 가맹점이면 자동으로 체크를 제안한다.
      const cb = $('#tx-biz'), hint = $('#tx-biz-hint');
      if (cb && window.LedgerV20) {
        const bs = LedgerV20.bizState({ merchant: ev.target.value });
        if (bs === 'suggest' && !cb.checked && !cb.dataset.touched) {
          cb.checked = true;
          if (hint) hint.textContent = '이 가맹점은 사업 경비로 기억돼 있어서 자동으로 표시했어요';
        }
      }
    }
    if (ev.target && ev.target.id === 'tx-biz') ev.target.dataset.touched = '1';
    const el = ev.target.closest('[data-input]');
    if (!el) return;
    if (el.dataset.input === 'f-q') {
      S.filters.q = el.value;
      const box = $('#tx-results'); if (box) box.innerHTML = txResultsHTML();
    } else if (el.dataset.input === 'similar-rep-name') {
      if (S.modal && S.modal.type === 'similar') { S.modal.repName = el.value; syncSimilarModalControls(); }
    } else if (el.dataset.input === 'rvq-q') {
      if (S.modal && S.modal.type === 'rvQuick') { S.modal.q = el.value; rvQuickModalUpdate(); }
    } else if (el.dataset.input === 'cm-new-name') {
      if (S.modal && S.modal.type === 'catMerge' && !S.modal.busy) { S.modal.newName = el.value; syncCatMergeModal(); }
    } else if (el.dataset.input === 'cm-new-icon') {
      if (S.modal && S.modal.type === 'catMerge' && !S.modal.busy) { S.modal.newIcon = el.value; }
    } else if (el.dataset.input === 'cm-new-color') {
      if (S.modal && S.modal.type === 'catMerge' && !S.modal.busy) { S.modal.newColor = el.value; }
    }
  });

  document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' && S.modal && !S.modal.busy) closeModal();
  });

  /* v23: 모바일 키보드가 열려 입력칸이 가려지지 않도록 
     모달 높이를 실제 보이는 화면에 맞추고(--vvh), 포커스된 입력칸을 부드럽게 가운데로 옮긴다. */
  function syncViewportHeight() {
    if (!window.visualViewport) return;
    document.documentElement.style.setProperty('--vvh', Math.round(window.visualViewport.height) + 'px');
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncViewportHeight);
    syncViewportHeight();
  }
  document.addEventListener('focusin', ev => {
    const t = ev.target;
    if (!t || !t.closest) return;
    if (!t.closest('#modal-root .modal')) return;
    if (!(t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return;
    setTimeout(() => {
      try { if (document.activeElement === t) t.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { }
    }, 260);
  });

  /* ═══════════════ import (명세서) ═══════════════ */
  const IMPORT_FIELDS = [
    { key: 'date', label: '거래일', req: true, syn: ['거래일시', '거래일자', '거래일', '이용일시', '이용일자', '이용일', '승인일시', '승인일자', '승인일', '결제일자', '결제일', '매출일자', '매출일', '사용일자', '사용일', '일시', '날짜', '일자'] },
    { key: 'time', label: '승인시각', req: false, syn: ['승인시각', '승인시간', '이용시각', '이용시간', '거래시각', '거래시간', '결제시각', '결제시간', '시각', '시간'] },
    { key: 'merchant', label: '가맹점·내용', req: true, syn: ['가맹점명', '가맹점', '이용가맹점', '사용처', '상호명', '상호', '내용', '적요', '거래내용', '거래처', '업체명'] },
    { key: 'amount_out', label: '출금액(은행)', req: false, syn: ['출금액', '출금', '지급액', '지급', '인출금액'] },
    { key: 'amount_in', label: '입금액(은행)', req: false, syn: ['입금액', '입금', '맡기신금액', '받은금액'] },
    { key: 'amount', label: '금액(카드)', req: true, syn: ['이용금액', '승인금액', '결제금액', '거래금액', '사용금액', '청구금액', '금액', '결제원금', '이용내역', '승인내역'] },
    { key: 'kind', label: '구분(취소·할부 등)', req: false, syn: ['구분', '거래구분', '매출구분', '결제구분', '승인구분', '취소여부', '유형'] },
    { key: 'useKind', label: '이용구분', req: false, syn: ['이용구분', '이용유형', '승인여부'] },
    { key: 'cancelDate', label: '취소일', req: false, syn: ['취소일', '취소일자', '취소일시', '취소날짜'] },
    { key: 'months', label: '할부개월', req: false, syn: ['할부개월', '할부기간', '할부', '개월수', '개월'] },
    { key: 'account', label: '카드명(참고)', req: false, syn: ['카드명', '카드종류', '카드', '결제수단', '카드번호'] },
    { key: 'cardKind', label: '카드구분', req: false, syn: ['카드구분', '카드유형'] },
    { key: 'approval', label: '승인번호', req: false, syn: ['승인번호', '승인넘버', '승인No'] },
    { key: 'memo', label: '메모(비고)', req: false, syn: ['메모', '비고', '적요', '설명'] },
  ];

  function normHeader(s) { return String(s ?? '').replace(/[\s()\[\]{}_\-\/·.,:]/g, '').toLowerCase(); }
  function trimCell(v) {
    if (v == null) return '';
    if (v instanceof Date) { const p = datePartsOf(v); return `${p.y}-${pad(p.mo)}-${pad(p.d)}`; }
    return String(v).trim().slice(0, 30);
  }

  function autoMap(headers) {
    const norm = headers.map(normHeader);
    const used = new Set(); const out = {};
    for (const f of IMPORT_FIELDS) out[f.key] = -1;
    // v25: 정확 일치(1차) → 부분 일치(2차) 두 바퀴 — 일반 '금액' 헤더가 앞선 필드(출금액·입금액)의
    //      부분 일치(syn.includes(h))로 먼저 먹히지 않고 amount(단일 금액)에 정확히 배정되도록.
    for (const exactOnly of [true, false]) {
      for (const f of IMPORT_FIELDS) {
        if (out[f.key] >= 0) continue;
        let bestJ = -1, bestS = 0;
        norm.forEach((h, j) => {
          if (!h || used.has(j)) return;
          for (const syn of f.syn) {
            const ns = normHeader(syn); let s = 0;
            if (h === ns) { if (exactOnly) s = 3; }
            else if (!exactOnly) {
              if (h.includes(ns)) s = 2;
              else if (ns.includes(h) && h.length >= 2) s = 1;
            }
            if (s > bestS) { bestS = s; bestJ = j; }
          }
        });
        if (bestJ >= 0 && bestS >= 1) { out[f.key] = bestJ; used.add(bestJ); }
      }
    }
    return out;
  }

  function detectHeader(rows) {
    let best = { idx: 0, score: -1, mapping: autoMap((rows[0] || []).map(x => String(x ?? ''))) };
    const limit = Math.min(rows.length, 25);
    for (let i = 0; i < limit; i++) {
      const headers = (rows[i] || []).map(x => trimCell(x));
      // 병합 제목 행(예: 1행 '실시간 이용내역', 2행 '이용내역')처럼 칸이 1개만 생긴 행은 건너뛴다
      if (headers.filter(Boolean).length < 2) continue;
      const mapping = autoMap(headers);
      let score = 0;
      for (const f of IMPORT_FIELDS) {
        if (mapping[f.key] != null && mapping[f.key] >= 0) score += f.req ? 3 : 1;
      }
      const hasCore = mapping.date >= 0 && mapping.merchant >= 0 && (mapping.amount >= 0 || mapping.amount_out >= 0 || mapping.amount_in >= 0);
      if (hasCore) score += 10;
      if (score > best.score) best = { idx: i, score, mapping };
      // 거래일·가맹점·금액 헤더가 모두 몰린 첫 행을 헤더로 확정 (현대카드 실시간 이용내역처럼 1~2행이 제목이어도 3행을 찾음)
      if (hasCore) break;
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

  /* ── 명세서 셀 값 정규화 도우미 (전각·보이지 않는 문자·래퍼 객체 방어) ── */
  function unwrapCell(v) {
    if (v instanceof Date || v == null) return v;
    if (typeof v === 'object') {
      for (const k of ['v', 'w', 'text', 'value']) {
        if (v[k] != null && v[k] !== v) return unwrapCell(v[k]);
      }
      return '';
    }
    return v;
  }

  function normLooseText(v) {
    v = unwrapCell(v);
    if (v == null || v instanceof Date) return '';
    let s = String(v);
    // 전각 영숫자·구분자(０-９, －, ／, ． 등) → 반각
    s = s.replace(/[\uFF01-\uFF5E]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));
    // NBSP·제로폭·전각 공백·제어문자 → 일반 공백
    s = s.replace(/[\u00A0\u1680\u2000-\u200D\u2028\u2029\u202F\u205F\u3000\uFEFF]/g, ' ');
    s = s.replace(/[\u0000-\u001F\u007F]/g, ' ');
    // 다양한 대시(‐–—―−ㆍ) → '-'
    s = s.replace(/[\u2010-\u2015\u2212\u2043\u318D]/g, '-');
    return s;
  }

  function cellTextOf(v) {
    v = unwrapCell(v);
    if (v == null) return '';
    if (v instanceof Date) {
      if (isNaN(v)) return '';
      const p = datePartsOf(v);
      const str = `${p.y}-${pad(p.mo)}-${pad(p.d)}`;
      return (p.h || p.mi || p.s) ? `${str} ${pad(p.h)}:${pad(p.mi)}:${pad(p.s)}` : str;
    }
    return String(v);
  }

  /* SheetJS(cellDates)는 같은 날짜 셀도 읽는 경로에 따라 UTC 자정 Date(2026-12-24T00:00Z) 또는
   * 로컬(KST) 자정 Date(2026-12-23T15:00Z)를 만든다 → 자정에 해당하는 쪽을 벽시계로 사용
   * (KST 자정 Date를 UTC로 읽어 하루 밀리는 문제 방지) */
  function datePartsOf(v) {
    const u = { y: v.getUTCFullYear(), mo: v.getUTCMonth() + 1, d: v.getUTCDate(), h: v.getUTCHours(), mi: v.getUTCMinutes(), s: v.getUTCSeconds() };
    const l = { y: v.getFullYear(), mo: v.getMonth() + 1, d: v.getDate(), h: v.getHours(), mi: v.getMinutes(), s: v.getSeconds() };
    const uMid = u.h === 0 && u.mi === 0 && u.s === 0;
    const lMid = l.h === 0 && l.mi === 0 && l.s === 0;
    if (lMid && !uMid) return l;
    if (u.y < 1900 && l.y < 1900) return l; // 시각만 있는 Date(1899-12-30/31)는 로컬 벽시계가 원래 시각
    return u;
  }

  function parseLedgerDate(v) {
    v = unwrapCell(v);
    if (v == null || v === '') return null;
    if (v instanceof Date) {
      if (isNaN(v)) return null;
      const p = datePartsOf(v);
      if (p.y < 1900) return null; // 시각만 있는 Date(1899-12-30/31)는 날짜가 아님
      const time = (p.h || p.mi || p.s) ? `${pad(p.h)}:${pad(p.mi)}:${pad(p.s)}` : null;
      return mkDate(p.y, p.mo, p.d, time);
    }
    if (typeof v === 'number' && isFinite(v)) {
      if (v > 20000 && v < 80000) { // Excel 날짜 일련번호 (정수·소수 포함)
        const o = XLSX.SSF.parse_date_code(v);
        if (o) return mkDate(o.y, o.m, o.d, (o.H || o.M || o.S) ? `${pad(o.H)}:${pad(o.M)}:${pad(Math.floor(o.S || 0))}` : null);
      }
      v = String(Math.round(v * 1e6) / 1e6); // 20261224 처럼 숫자로 붙은 날짜는 문자열로
    }
    let s = normLooseText(v).trim();
    if (!s) return null;
    if (/^\d{5}(\.\d+)?$/.test(s)) {
      const o = XLSX.SSF.parse_date_code(Number(s));
      if (o) {
        const r = mkDate(o.y, o.m, o.d, (o.H || o.M || o.S) ? `${pad(o.H)}:${pad(o.M)}:${pad(Math.floor(o.S || 0))}` : null);
        if (r) return r;
      }
    }
    let time = null;
    const setTime = (h, mi, sec) => {
      h = Number(h); mi = Number(mi); sec = Number(sec || 0);
      if (h >= 0 && h < 24 && mi >= 0 && mi < 60 && sec >= 0 && sec < 60) time = `${pad(h)}:${pad(mi)}:${pad(sec)}`;
    };
    let tm = s.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (tm) { setTime(tm[1], tm[2], tm[3]); s = s.replace(tm[0], ' '); }
    else {
      tm = s.match(/(\d{1,2})\s*시\s*(\d{1,2})\s*분(?:\s*(\d{1,2})\s*초)?/);
      if (tm) { setTime(tm[1], tm[2], tm[3]); s = s.replace(tm[0], ' '); }
    }
    // 2026년 12월 24일 → 2026. 12. 24
    s = s.replace(/[년월]/g, '.').replace(/일/g, ' ').replace(/\s+/g, ' ').trim();
    const SEP = '\\s*[.\\-\\/]\\s*';
    const ok = (y, m, d) => mkDate(y, m, d, time);
    const curYear = () => new Date(Date.now() + 9 * 3600e3).getUTCFullYear();
    const expandYear = y => { y = String(y); return y.length <= 2 ? String(2000 + Number(y)) : y; };
    let m;
    // 2026. 12. 24 · 2026-12-24 · 2026/12/24 · 2026.12.24. · 2026년 12월 24일
    m = s.match(new RegExp(`^(\\d{4})${SEP}(\\d{1,2})${SEP}(\\d{1,2})(?!\\d)`));
    if (m) { const r = ok(m[1], m[2], m[3]); if (r) return r; }
    // 2026 12 24
    m = s.match(/^(\d{4})\s+(\d{1,2})\s+(\d{1,2})(?!\d)/);
    if (m) { const r = ok(m[1], m[2], m[3]); if (r) return r; }
    // 20261224 · 202612241430 · 20261224143012
    m = s.match(/^(\d{4})(\d{2})(\d{2})(?:(\d{2})(\d{2})(\d{2})?)?(?!\d)/);
    if (m) {
      if (!time && m[4] != null) setTime(m[4], m[5], m[6] || 0);
      const r = ok(m[1], m[2], m[3]); if (r) return r;
    }
    // 영문 월: Dec 24, 2026 · December 24 2026 · Dec. 24, 26
    const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
    const monRe = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
    const monNum = k => MON[String(k).toLowerCase().slice(0, 3)];
    m = s.match(new RegExp(`^${monRe}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s*,?\\s*(\\d{2,4})(?!\\d)`, 'i'));
    if (m) { const r = ok(expandYear(m[3]), monNum(m[1]), m[2]); if (r) return r; }
    m = s.match(new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)?[\\s.\\-\\/]*${monRe}\\.?\\s*,?\\s*(\\d{2,4})(?!\\d)`, 'i'));
    if (m) { const r = ok(expandYear(m[3]), monNum(m[2]), m[1]); if (r) return r; }
    m = s.match(new RegExp(`^(\\d{4})[\\s.\\-\\/]*${monRe}\\.?[\\s.\\-\\/]+(\\d{1,2})(?!\\d)`, 'i'));
    if (m) { const r = ok(m[1], monNum(m[2]), m[3]); if (r) return r; }
    // 26. 12. 24 · 26-12-24 · 26/12/24
    m = s.match(new RegExp(`^(\\d{2})${SEP}(\\d{1,2})${SEP}(\\d{1,2})(?!\\d)`));
    if (m) { const r = ok(expandYear(m[1]), m[2], m[3]); if (r) return r; }
    // 12/24/2026 · 12-24-2026 · 12.24.2026 (MM/DD/YYYY — 앞자리가 12 초과면 DD/MM로 해석)
    m = s.match(new RegExp(`^(\\d{1,2})${SEP}(\\d{1,2})${SEP}(\\d{4})(?!\\d)`));
    if (m) {
      const a = Number(m[1]), b = Number(m[2]);
      const r = (a > 12 && b <= 12) ? ok(m[3], b, a) : ok(m[3], a, b);
      if (r) return r;
    }
    m = s.match(new RegExp(`^(\\d{1,2})${SEP}(\\d{1,2})${SEP}(\\d{2})(?!\\d)`));
    if (m) {
      const a = Number(m[1]), b = Number(m[2]);
      const r = (a > 12 && b <= 12) ? ok(expandYear(m[3]), b, a) : ok(expandYear(m[3]), a, b);
      if (r) return r;
    }
    // 연도 없는 M/D (예: 12/24) → 올해
    m = s.match(new RegExp(`^(\\d{1,2})${SEP}(\\d{1,2})(?!\\d)`));
    if (m) { const r = ok(curYear(), m[1], m[2]); if (r) return r; }
    // 라벨이 앞에 붙은 경우(예: '승인일 2026-12-24') 마지막으로 본문에서 검색
    m = s.match(new RegExp(`(?:^|[^\\d])(\\d{4})${SEP}(\\d{1,2})${SEP}(\\d{1,2})(?!\\d)`));
    if (m) { const r = ok(m[1], m[2], m[3]); if (r) return r; }
    return null;
  }

  function parseLedgerAmount(v) {
    v = unwrapCell(v);
    if (v == null || v === '') return null;
    if (typeof v === 'number') {
      if (!isFinite(v) || v === 0) return null;
      return { amount: Math.round(Math.abs(v)), negative: v < 0 };
    }
    let s = normLooseText(v).trim().replace(/[₩￦원\s,]/g, '');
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
    v = unwrapCell(v);
    if (v == null || v === '') return 1;
    if (typeof v === 'number') { const n = Math.round(v); return (n >= 2 && n <= 60) ? n : 1; }
    const s = normLooseText(v).trim();
    if (!s || /일시불|일시/.test(s)) return 1;
    const m = s.match(/(\d{1,2})\s*개월/) || s.match(/^(\d{1,2})$/);
    if (m) { const n = Number(m[1]); if (n >= 2 && n <= 60) return n; }
    return 1;
  }

  // 승인시각 — '14:30:12', '143012', '14:30', Excel 시간 일련값(0~1) 등을 HH:MM:SS 로 정리
  function parseLedgerTime(v) {
    v = unwrapCell(v);
    if (v == null || v === '') return null;
    if (v instanceof Date) {
      if (isNaN(v)) return null;
      const p = datePartsOf(v);
      return `${pad(p.h)}:${pad(p.mi)}:${pad(p.s)}`;
    }
    if (typeof v === 'number' && isFinite(v)) {
      if (v >= 0 && v < 1) {
        const sec = Math.round(v * 86400);
        return `${pad(Math.floor(sec / 3600) % 24)}:${pad(Math.floor((sec % 3600) / 60))}:${pad(sec % 60)}`;
      }
      if (v >= 1 && v < 240000) return parseLedgerTime(String(Math.round(v)).padStart(6, '0').slice(-6));
      return null;
    }
    const s = normLooseText(v).trim();
    if (!s) return null;
    let m = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (m) { const h = Number(m[1]), mi = Number(m[2]), sec = Number(m[3] || 0); return (h < 24 && mi < 60 && sec < 60) ? `${pad(h)}:${pad(mi)}:${pad(sec)}` : null; }
    m = s.match(/^(?:오전|오후|AM|PM)?\s*(\d{1,2})\s*시\s*(\d{1,2})\s*분(?:\s*(\d{1,2})\s*초)?/i);
    if (m) { let h = Number(m[1]); const mi = Number(m[2]), sec = Number(m[3] || 0); if (/오후|PM/i.test(s) && h < 12) h += 12; return (h < 24 && mi < 60 && sec < 60) ? `${pad(h)}:${pad(mi)}:${pad(sec)}` : null; }
    m = s.match(/^(\d{2})(\d{2})(\d{2})$/);
    if (m) { const h = Number(m[1]), mi = Number(m[2]), sec = Number(m[3]); return (h < 24 && mi < 60 && sec < 60) ? `${m[1]}:${m[2]}:${m[3]}` : null; }
    m = s.match(/^(\d{1,2})(\d{2})(\d{2})$/);
    if (m) { const h = Number(m[1]), mi = Number(m[2]), sec = Number(m[3]); return (h < 24 && mi < 60 && sec < 60) ? `${pad(h)}:${pad(mi)}:${pad(sec)}` : null; }
    m = s.match(/^(\d{2})(\d{2})$/);
    if (m) { const h = Number(m[1]), mi = Number(m[2]); return (h < 24 && mi < 60) ? `${m[1]}:${m[2]}:00` : null; }
    return null;
  }

  // 건너뛴 행 사유에 실제 셀 값을 함께 표시(모르는 형식이 또 나오면 바로 확인 가능)
  function skipReason(label, ...values) {
    let shown = '';
    for (const v of values) {
      const t = cellTextOf(v).replace(/\s+/g, ' ').trim();
      if (t) { shown = t; break; }
    }
    if (!shown) return label;
    return `${label} ("${shown.length > 24 ? shown.slice(0, 24) + '…' : shown}")`;
  }

  function parseImportRow(row, mapping, fmtRow) {
    const rawAt = k => (mapping[k] != null && mapping[k] >= 0) ? row[mapping[k]] : null;
    const fmtAt = k => (fmtRow && mapping[k] != null && mapping[k] >= 0) ? fmtRow[mapping[k]] : null;
    const getText = k => {
      const rv = rawAt(k), fv = fmtAt(k);
      if (rv instanceof Date) return (fv != null && fv !== '') ? String(fv) : cellTextOf(rv);
      const v = (rv != null && rv !== '') ? unwrapCell(rv) : (fv != null ? unwrapCell(fv) : '');
      return v == null ? '' : (v instanceof Date ? cellTextOf(v) : String(v));
    };
    // 엑셀에 실제로 보이는 문자열(fmt, raw:false)을 먼저 — SheetJS가 HTML .xls의 날짜/시각 문자열을
    // Date로 바꿀 때 타임존이 뒤틀리는 경우가 있어 표시 문자열이 가장 정확. 실패 시 raw(Date·직렬값) 폴백.
    const d = parseLedgerDate(fmtAt('date')) || parseLedgerDate(rawAt('date'));
    if (!d) return { skip: skipReason('날짜 인식 실패', rawAt('date'), fmtAt('date')) };
    const amountAt = k => parseLedgerAmount(rawAt(k)) || parseLedgerAmount(fmtAt(k));
    let a = amountAt('amount');
    let forcedType = null;
    if (!a) {
      const outV = amountAt('amount_out');
      const inV = amountAt('amount_in');
      if (outV) { a = { amount: outV.amount, negative: false }; forcedType = 'expense'; }
      else if (inV) { a = { amount: inV.amount, negative: false }; forcedType = 'income'; }
    }
    if (!a) return { skip: skipReason('금액 인식 실패', rawAt('amount'), fmtAt('amount')) };
    const merchant = getText('merchant').replace(/\s+/g, ' ').trim() || null;
    const colTime = parseLedgerTime(fmtAt('time')) || parseLedgerTime(rawAt('time'));
    const time = d.time || colTime || null;
    const kindRaw = getText('kind').trim();
    const useKind = getText('useKind').replace(/\s+/g, ' ').trim();
    const cardKind = getText('cardKind').trim();
    const approval = getText('approval').trim();
    const cancelDateTxt = getText('cancelDate').trim();
    const cancelDate = ['', '-', '–', '0', 'null', '없음'].includes(cancelDateTxt) ? '' : cancelDateTxt;
    const cancelFlag = !!cancelDate || /취소/.test(kindRaw) || /취소/.test(useKind);
    const kindStr = [kindRaw, useKind, getText('memo')].join(' ');
    const months = Math.max(parseMonths(rawAt('months')), parseMonths(fmtAt('months')), parseMonths(kindStr));
    let type = 'expense';
    let canceled = false;
    const memoParts = [];
    const memoRaw = getText('memo').trim();
    if (memoRaw) memoParts.push(memoRaw);
    // v25: 구분=취소·음수 환불 행을 강제 유형(출금/입금)보다 먼저 판별 — 지출로 오분류되지 않게
    if (cancelFlag) { type = 'expense'; canceled = true; memoParts.push(cancelDate ? `취소일 ${cancelDate}` : '명세서 취소'); }
    else if (a.negative || /취소|환불/.test(kindStr)) { type = 'income'; memoParts.push('명세서 취소·환불'); }
    else if (forcedType === 'income') { type = 'income'; }
    else if (forcedType === 'expense') { type = 'expense'; }
    if (cardKind) memoParts.push(cardKind);
    if (useKind && !cancelFlag) memoParts.push(useKind);
    if (approval) memoParts.push('승인 ' + approval);
    if (months > 1) memoParts.push(months + '개월 할부');
    const memo = Array.from(new Set(memoParts.filter(Boolean))).join(' · ').slice(0, 160);
    return {
      occurred_at: `${d.date}T${time || '12:00:00'}+09:00`,
      date: d.date, time: time ? time.slice(0, 5) : '',
      type, amount: a.amount, merchant,
      canceled, is_canceled: canceled,
      installment_months: type === 'expense' ? months : 1,
      memo: memo || null,
    };
  }

  function loadImportSheet() {
    const st = S.importState;
    const ws = st.workbook.Sheets[st.sheetName];
    st.rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: true, blankrows: true });
    // 엑셀에 실제로 보이는 문자열(raw:false)도 함께 보관 — Date·직렬값 파싱 실패 시 폴백
    st.fmtRows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false, blankrows: true });
    const detRaw = detectHeader(st.rows);
    const detFmt = detectHeader(st.fmtRows);
    const det = (detFmt.score > detRaw.score) ? detFmt : detRaw;
    st.headerIdx = det.idx; st.mapping = det.mapping;
    st.parsed = computeImportParsed();
  }

  function computeImportParsed() {
    const st = S.importState; const out = [];
    const rows = st.rows || []; const fmtRows = st.fmtRows || [];
    for (let i = st.headerIdx + 1; i < rows.length; i++) {
      const row = rows[i]; const fmtRow = fmtRows[i];
      const emptyRaw = !row || row.every(c => c === '' || c == null);
      const emptyFmt = !fmtRow || fmtRow.every(c => c === '' || c == null);
      if (emptyRaw && emptyFmt) continue;
      out.push(parseImportRow(row || [], st.mapping, fmtRow || null));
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
        // .xls/.xlsx — 확장자만 .xls인 HTML 표 파일(현대카드 등)도 SheetJS가 자동 판별
        try {
          wb = XLSX.read(new Uint8Array(buf), { type: 'array', cellDates: true, cellText: true, cellNF: true });
        } catch (e1) { wb = null; }
        const first = (wb && wb.SheetNames && wb.SheetNames.length) ? wb.Sheets[wb.SheetNames[0]] : null;
        const usable = !!(first && Object.keys(first).some(k => k[0] !== '!'));
        if (!usable) {
          // 텍스트(HTML/표)로 재시도 — UTF-8 우선, 실패 시 EUC-KR(CP949)
          let text;
          try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); }
          catch (e2) { text = new TextDecoder('euc-kr').decode(buf); }
          text = text.replace(/^\uFEFF/, '');
          try {
            const wbText = XLSX.read(text, { type: 'string', cellDates: true });
            if (wbText && wbText.SheetNames && wbText.SheetNames.length) wb = wbText;
          } catch (e3) { /* 아래에서 빈 시트 오류로 처리 */ }
        }
      }
      if (!wb || !wb.SheetNames || !wb.SheetNames.length) throw new Error('시트를 찾지 못했어요');
      st.fileName = file.name; st.workbook = wb; st.sheets = wb.SheetNames; st.sheetName = wb.SheetNames[0];
      loadImportSheet();
      // 카드종류·카드명 열의 실제 값(예: '현대카드 M')까지 계좌 키워드 매칭에 사용
      let accText = file.name + ' ' + (st.rows[st.headerIdx] || []).join(' ');
      const accCol = st.mapping && st.mapping.account;
      if (accCol != null && accCol >= 0) {
        accText += ' ' + (st.rows || []).slice(st.headerIdx + 1, st.headerIdx + 31)
          .map(r => (r && r[accCol] != null) ? String(r[accCol]) : '').join(' ');
      }
      st.accountId = detectAccountFromText(accText)
        || ((S.accounts.find(a => !a.archived && a.kind === 'card') || S.accounts.find(a => !a.archived) || {}).id || '');
      st.step = 'map'; st.error = '';
      renderModal();
    } catch (e) {
      st.error = '파일을 읽지 못했어요: ' + e.message;
      renderModal();
    }
  }

  // ledger_import_bulk가 canceled 값을 무시하고 저장한 경우를 위해, 방금 들어간 취소건을 찾아 기존 취소 토글 RPC(ledger_tx_update)로 canceled:true 반영
  async function syncImportedCanceled(rows) {
    const want = (rows || []).filter(p => p.canceled);
    if (!want.length) return { fixed: 0, failed: 0 };
    const times = want.map(p => Date.parse(p.occurred_at)).filter(x => isFinite(x));
    if (!times.length) return { fixed: 0, failed: 0 };
    const from = new Date(Math.min(...times) - 36 * 3600 * 1000).toISOString();
    const to = new Date(Math.max(...times) + 36 * 3600 * 1000).toISOString();
    let list = [];
    try {
      const r = await rpc('ledger_tx_list', { p_token: S.token, p_from: from, p_to: to });
      list = r.transactions || [];
    } catch (e) { if (e instanceof AuthError) throw e; return { fixed: 0, failed: want.length }; }
    const used = new Set();
    let fixed = 0, failed = 0;
    for (const p of want) {
      const pt = Date.parse(p.occurred_at);
      const cand = list.find(t => !used.has(t.id) && !t.canceled
        && t.account_id === p.account_id && num(t.amount) === num(p.amount)
        && Math.abs(Date.parse(t.occurred_at) - pt) < 60 * 1000
        && String(t.merchant || '') === String(p.merchant || ''));
      if (!cand) { failed++; continue; }
      used.add(cand.id);
      try {
        const r = await rpc('ledger_tx_update', { p_token: S.token, p_id: cand.id, p_tx: { canceled: true, needs_review: false } });
        if (r && r.ok) { cand.canceled = true; fixed++; } else failed++;
      } catch (e) { if (e instanceof AuthError) throw e; failed++; }
    }
    return { fixed, failed };
  }

  async function runImport() {
    const st = S.importState;
    const valid = (st.parsed || []).filter(p => !p.skip);
    if (!valid.length || !st.accountId) return;
    // v26: 마감 잠금된 달에 들어갈 행이 있으면 가져오기 전에 막고 이유를 보여준다
    const lockedRows = valid.filter(p => p.occurred_at && isMonthLocked(monthOfLocalInput(dateKey(p.occurred_at))));
    if (lockedRows.length) {
      const ms = Array.from(new Set(lockedRows.map(p => dateKey(p.occurred_at).slice(0, 7)))).join(', ');
      st.error = `마감 잠금된 달(${ms})에 들어갈 거래 ${lockedRows.length}건이 있어 가져오기를 막았어요. 거래내역에서 잠금을 해제한 뒤 다시 시도하세요.`;
      renderModal(); toast(st.error, true); return;
    }
    st.error = '';
    st.step = 'running'; renderModal();
    const rows = valid.map(p => ({
      occurred_at: p.occurred_at, type: p.type, amount: p.amount, merchant: p.merchant,
      account_id: st.accountId, installment_months: p.installment_months, memo: p.memo,
      canceled: !!p.canceled,
    }));
    const total = { inserted: 0, skipped: 0, invalid: 0, needs_review: 0, auto_categorized: 0, canceled_fixed: 0, canceled_failed: 0 };
    try {
      for (let i = 0; i < rows.length; i += 150) {
        const r = await rpc('ledger_import_bulk', { p_token: S.token, p_rows: rows.slice(i, i + 150) });
        if (!r.ok) throw new Error(r.error || '가져오기 실패');
        total.inserted += num(r.inserted); total.skipped += num(r.skipped); total.invalid += num(r.invalid);
        total.needs_review += num(r.needs_review); total.auto_categorized += num(r.auto_categorized);
      }
      const cs = await syncImportedCanceled(rows);
      total.canceled_fixed = cs.fixed; total.canceled_failed = cs.failed;
      st.result = total; st.step = 'done';
      await loadAll(); render();
      toast(total.inserted + '건을 가져왔어요' + (cs.fixed ? ` (취소 ${cs.fixed}건 반영)` : ''));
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
          <p class="v20-import-tip">💡 처음엔 <b>최근 3개월</b>부터 가져오시면 평균 수입·고정비가 바로 잡혀요.</p>
          <p style="margin-top:10px;font-size:12.5px;color:var(--muted);line-height:1.6">· 같은 계좌·날짜·금액·가맹점 거래는 중복으로 다시 들어가지 않아요.<br>· 이미 등록한 가맹점은 자동 분류되고, 모르는 가맹점은 <b>알림 확인함</b>에 쌓여요.<br>· 할부 문구(예: 3개월 할부)는 할부 내역으로 자동 생성돼요.</p>
        </div>
      </div></div>`;
    }
    if (st.step === 'map') {
      const rows = st.rows || []; const headers = rows[st.headerIdx] || [];
      const colOpts = sel => `<option value="-1">(없음)</option>` + headers.map((h, j) => `<option value="${j}" ${sel === j ? 'selected' : ''}>${esc(trimCell(h) || ('열 ' + (j + 1)))}${trimCell(h) ? ` (열 ${j + 1})` : ''}</option>`).join('');
      const accOpts = S.accounts.filter(a => !a.archived).map(a => `<option value="${a.id}" ${st.accountId === a.id ? 'selected' : ''}>${esc(a.name)} (${KIND_LABEL[a.kind] || a.kind})</option>`).join('');
      const parsed = st.parsed || []; const valid = parsed.filter(p => !p.skip); const skipped = parsed.length - valid.length;
      const cancelN = valid.filter(p => p.canceled).length;
      const preview = parsed.slice(0, 10);
      return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal wide">
        <div class="modal-head"><h3 class="modal-title">명세서 가져오기 <span style="font-size:13px;color:var(--muted);font-weight:600">${esc(st.fileName || '')}</span></h3><button class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button></div>
        <div class="modal-body">
          ${st.error ? `<div class="auth-err" style="text-align:left;margin:0 0 8px">${esc(st.error)}</div>` : ''}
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
            <span style="font-size:12.5px;color:var(--sub)">인식 <b style="color:var(--blue)">${valid.length}건</b> · 건너뜀 <b>${skipped}건</b>${cancelN ? ` · 취소 <b style="color:var(--red)">${cancelN}건</b>` : ''}</span>
          </div>
          <div class="table-scroll">
            <table class="preview-table">
              <thead><tr><th>날짜</th><th>가맹점</th><th>금액</th><th>할부</th><th>유형</th><th>비고</th></tr></thead>
              <tbody>${preview.length ? preview.map(p => p.skip
        ? `<tr class="skip"><td>-</td><td colspan="5">${esc(p.skip)}</td></tr>`
        : `<tr class="${p.canceled ? 'canceled' : ''}"><td>${esc(p.date)} ${esc(p.time || '')}</td><td>${esc(p.merchant || '-')}</td><td class="num">${p.type === 'income' ? '+' : '−'}${won(p.amount)}</td><td>${p.installment_months > 1 ? p.installment_months + '개월' : '일시불'}</td><td>${p.canceled ? '취소' : p.type === 'income' ? '환불·취소' : '지출'}</td><td>${esc(p.memo || '')}</td></tr>`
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
          ${r.canceled_fixed ? `<p style="font-size:12.5px;color:var(--sub);margin-bottom:12px">취소 건 <b>${r.canceled_fixed}건</b>은 DB에도 취소로 바로 반영했어요.</p>` : ''}
          ${r.canceled_failed ? `<p style="font-size:12.5px;color:var(--red);margin-bottom:12px">취소 건 ${r.canceled_failed}건은 DB에 취소로 반영하지 못했어요. 거래내역 탭의 <b>취소일 메모 정리</b> 버튼으로 다시 시도할 수 있어요.</p>` : ''}
          <div class="modal-foot"><button class="btn btn-primary" data-act="import-done">확인</button></div>
        </div>
      </div></div>`;
    }
    return '';
  }

  /* ═══════════════ 뒤로가기(popstate) 가드 · 종료 확인 ═══════════════
     가드 엔트리 { hlGuard: true } 하나만 유지한다 — 이미 가드 상태면 다시 push하지 않아 무한히 쌓이지 않는다.
     우선순위: (1) 열린 모달만 닫기 → (2) 홈(대시보드) 탭으로 → (3) 종료 확인 모달(로그인 화면 포함 루트) */
  let leavingApp = false;
  function guardPush() {
    try {
      if (!(history.state && history.state.hlGuard)) history.pushState({ hlGuard: true }, '');
    } catch (e) { }
  }
  function guardRelease() {
    try { if (history.state && history.state.hlGuard) history.replaceState(null, ''); } catch (e) { }
  }
  function handleBack() {
    if (leavingApp) return;
    if (S.modal) { closeModal(); guardPush(); return; }
    if (S.token && S.tab !== 'dashboard') { S.tab = 'dashboard'; render(); window.scrollTo(0, 0); guardPush(); return; }
    guardPush();
    openModal({ type: 'exit' });
  }
  function exitApp() {
    leavingApp = true;
    S.modal = null; renderModal();
    guardRelease();
    // 가드 엔트리에서 한 번 되돌아가면 앱 자체 엔트리(pushState 전)에 닿는다.
    // 같은 문서에 머무는 동안 popstate가 다시 오면 한 번 더 back() 해서 이전 페이지/앱 밖으로 나간다.
    try { history.back(); } catch (e) { }
    // 이전 페이지가 없어 앱에 그대로 남은 경우(직접 진입·새 탭)에는 가드를 다시 잡는다
    setTimeout(() => {
      if (leavingApp && document.visibilityState !== 'hidden') { leavingApp = false; guardPush(); }
    }, 500);
  }
  window.addEventListener('popstate', () => {
    if (leavingApp) { try { history.back(); } catch (e) { } return; }
    handleBack();
  });
  window.addEventListener('pageshow', ev => { if (ev.persisted) { leavingApp = false; guardPush(); } });
  guardPush();

  /* ═══════════════ PWA (service worker + install guide) ═══════════════ */
  function initPWA() {
    window.addEventListener('beforeinstallprompt', e => {
      e.preventDefault();
      deferredInstall = e;
      if (S.ready && S.token) render();
    });
    window.addEventListener('appinstalled', () => {
      deferredInstall = null;
      S.prefs.installDismissed = true; savePrefs();
      if (S.ready && S.token) render();
      toast('홈 화면에 추가했어요');
    });
    if ('serviceWorker' in navigator) {
      let swControlled = !!navigator.serviceWorker.controller;
      let reloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!swControlled) { swControlled = true; return; } // 첫 설치(claim) — 새로고침 없음
        if (reloaded) return;
        reloaded = true;
        window.location.reload(); // 업데이트 시 1회 자동 새로고침
      });
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').then(reg => {
          try { reg.update(); } catch (e) { }
        }).catch(err => { console.warn('Service worker registration failed', err); });
      });
    }
  }

  /* ═══════════════ start ═══════════════ */
  initPWA();
  boot();
})();
