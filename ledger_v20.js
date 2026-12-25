/* 가계부 v20 확장 모듈 — v19 위에 '빠진 기능'만 추가
 *  · ⑦ 사업 경비(표시·자동 제안·생활비 제외 토글·연도별 CSV) · ⑤ 돈 모으기 목표
 *  · ② 쓸 수 있는 돈 카드 · ③ 고정비 통합 화면 · ⑥ 카테고리 6개월 추이 → 가맹점 드릴다운
 *  · ⑨ 설정 민감 정보 마스킹 헬퍼 / 위험 영역 · ⑩ 카테고리 칩 스크롤 힌트
 *  · 저장은 이 브라우저의 localStorage 'ledger_v20_v1' 전용 — DB 스키마·RPC 변경 없음(v19 설정과 분리)
 */
(function () {
  'use strict';
  const KEY = 'ledger_v20_v1';
  const MASK = '••••••••';
  const GOAL_KIND = { saving: '저축', emergency: '비상·경조사', repay: '대출 상환' };

  let H = null; // app.js 의 공용 도우미 (esc·won·날짜 등)
  function init(host) { H = host; }

  const num = v => Number(v) || 0;
  const sum = arr => arr.reduce((a, b) => a + num(b), 0);
  const pad = n => String(n).padStart(2, '0');
  const fmt = n => Math.round(num(n)).toLocaleString('ko-KR');
  const won = n => fmt(n) + '원';
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function kstDate(iso) { return new Date(new Date(iso ?? Date.now()).getTime() + 9 * 3600 * 1000); }
  function todayKST() { return kstDate().toISOString().slice(0, 10); }
  function nowMonthKST() { return kstDate().toISOString().slice(0, 7); }
  function dateKey(iso) { return kstDate(iso).toISOString().slice(0, 10); }
  function timeKST(iso) { return kstDate(iso).toISOString().slice(11, 16); }
  function addMonth(m, d) { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo - 1 + d, 1)).toISOString().slice(0, 7); }
  function daysInMonth(m) { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 0)).getUTCDate(); }
  function lastMonths(month, n) { const out = []; for (let i = n - 1; i >= 0; i--) out.push(addMonth(month, -i)); return out; }
  function diffDays(a, b) { return Math.round((Date.parse(b + 'T00:00:00+09:00') - Date.parse(a + 'T00:00:00+09:00')) / 86400000); }
  function addMonthsDate(ds, n) {
    const [y, m, d] = ds.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1 + n, 1));
    const dim = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
    return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(Math.min(d, dim))}`;
  }
  function uid(p) { return (p || 'x') + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

  /* ═══════════════ 저장 모델 ═══════════════ */
  function emptyData() {
    return { v: 1, goals: [], fixed: [], biz: { tx: {}, merchants: {} }, prefs: { excludeBiz: false }, loanSnaps: {}, updatedAt: null };
  }
  function normalize(raw) {
    const d = emptyData();
    if (!raw || typeof raw !== 'object') return d;
    if (Array.isArray(raw.goals)) {
      d.goals = raw.goals.filter(g => g && typeof g === 'object').map(g => ({
        id: g.id || uid('g'), name: String(g.name || '목표'), target: Math.max(0, Math.round(num(g.target))),
        deadline: typeof g.deadline === 'string' ? g.deadline : '',
        kind: ['saving', 'emergency', 'repay'].includes(g.kind) ? g.kind : 'saving',
        createdAt: g.createdAt || new Date().toISOString(),
        allocations: Array.isArray(g.allocations) ? g.allocations.filter(a => a && num(a.amount) > 0).map(a => ({ id: a.id || uid('a'), date: a.date || todayKST(), amount: Math.round(num(a.amount)), memo: a.memo || '' })) : [],
      }));
    }
    if (Array.isArray(raw.fixed)) {
      d.fixed = raw.fixed.filter(f => f && typeof f === 'object').map(f => ({
        id: f.id || uid('f'), name: String(f.name || '고정비'), amount: Math.max(0, Math.round(num(f.amount))),
        kind: f.kind === 'subscription' ? 'subscription' : 'fixed', memo: f.memo || '',
      }));
    }
    if (raw.biz && typeof raw.biz === 'object') {
      if (raw.biz.tx && typeof raw.biz.tx === 'object') d.biz.tx = raw.biz.tx;
      if (raw.biz.merchants && typeof raw.biz.merchants === 'object') d.biz.merchants = raw.biz.merchants;
    }
    if (raw.prefs && typeof raw.prefs === 'object') d.prefs.excludeBiz = !!raw.prefs.excludeBiz;
    if (raw.loanSnaps && typeof raw.loanSnaps === 'object') d.loanSnaps = raw.loanSnaps;
    d.updatedAt = raw.updatedAt || null;
    return d;
  }
  let D = emptyData();
  function load() { try { const raw = localStorage.getItem(KEY); D = raw ? normalize(JSON.parse(raw)) : emptyData(); } catch (e) { D = emptyData(); } return D; }
  function save() { D.updatedAt = new Date().toISOString(); try { localStorage.setItem(KEY, JSON.stringify(D)); } catch (e) { } }
  function data() { return D; }
  function reset() { try { localStorage.removeItem(KEY); } catch (e) { } D = emptyData(); save(); }
  function jsonBackup() { return { app: 'household-ledger-v20', v: 1, exported_at: new Date().toISOString(), data: JSON.parse(JSON.stringify(D)) }; }
  function importObj(obj) {
    if (!obj || obj.app !== 'household-ledger-v20' || !obj.data || typeof obj.data !== 'object') throw new Error('bad_backup');
    D = normalize(obj.data); save(); return D;
  }

  /* UI 임시 상태 */
  const ui = { drill: null, fixedFilter: 'all', confirmReset: false };

  /* ═══════════════ 환경 설정 ═══════════════ */
  function prefs() { return D.prefs; }
  function excludeBizOn() { return !!D.prefs.excludeBiz; }
  function setExcludeBiz(on) { D.prefs.excludeBiz = !!on; save(); }

  /* ═══════════════ 이름 정리 · 묶음 ═══════════════ */
  function mkey(name) { const s = String(name ?? '').trim().toLowerCase().replace(/\s+/g, ' '); return s || null; }
  function normName(name) {
    return String(name ?? '').toLowerCase().replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').replace(/[^0-9a-z가-힣\s]/g, ' ').replace(/\s+/g, ' ').trim();
  }
  // 짧은 기본 이름(길이 4 이상)이 앞부분이면 같은 묶음으로 본다 (예: 스타벅스 / 스타벅스 강남점 → 스타벅스)
  function clusterItems(items, getNorm, getLabel) {
    const all = items.map(it => ({ it, compact: String(getNorm(it) || '').replace(/\s+/g, '') }));
    const compacts = Array.from(new Set(all.map(x => x.compact).filter(c => c.length >= 4))).sort((a, b) => a.length - b.length);
    const keyOf = compact => { if (!compact) return '?'; for (const c of compacts) { if (compact.startsWith(c)) return c; } return compact; };
    const map = new Map();
    for (const { it, compact } of all) {
      const k = keyOf(compact);
      let c = map.get(k);
      if (!c) { c = { key: k, label: '', baseLabel: '', bestLabel: '', items: [], best: -1 }; map.set(k, c); }
      c.items.push(it);
      const w = num(it.total != null ? it.total : it.count != null ? it.count : 0);
      if (w > c.best) { c.best = w; c.bestLabel = getLabel(it); }
      if (compact === k && !c.baseLabel) c.baseLabel = getLabel(it);
    }
    return Array.from(map.values()).map(c => ({ key: c.key, label: c.baseLabel || c.bestLabel, items: c.items }));
  }

  /* ═══════════════ ⑦ 사업 경비 ═══════════════ */
  function bizState(t) {
    if (!t) return 'none';
    const v = D.biz.tx[t.id];
    if (v === 1) return 'biz';
    if (v === 0) return 'no';
    const k = mkey(t.merchant);
    if (k && D.biz.merchants[k]) return 'suggest';
    return 'none';
  }
  function isBiz(t) { return !!(t && D.biz.tx[t.id] === 1); }
  function setBiz(txId, on, merchant) {
    if (!txId) return;
    if (on) {
      D.biz.tx[txId] = 1;
      const k = mkey(merchant); if (k) D.biz.merchants[k] = 1;
    } else {
      const k = mkey(merchant);
      if (k && D.biz.merchants[k]) D.biz.tx[txId] = 0; else delete D.biz.tx[txId];
    }
    save();
  }
  function rememberMerchant(merchant) { const k = mkey(merchant); if (k) { D.biz.merchants[k] = 1; save(); return true; } return false; }
  function bizBadgeHTML(t) {
    const s = bizState(t);
    if (s === 'biz') return '<span class="mini-badge v20-biz">사업</span>';
    if (s === 'suggest') return '<span class="mini-badge v20-biz-suggest" title="같은 가맹점을 사업 경비로 표시했어요. 거래를 열어 확인해 주세요">사업?</span>';
    return '';
  }
  function bizMonthSum(txList, month) {
    const list = (txList || []).filter(t => !t.canceled && t.type === 'expense' && isBiz(t) && dateKey(t.occurred_at).slice(0, 7) === month);
    return { sum: sum(list.map(t => t.amount)), count: list.length };
  }
  function csvCell(v) {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function bizCsv(rows, ctx) {
    ctx = ctx || {};
    const am = ctx.accMap || {}, cm = ctx.catMap || {};
    const head = ['일자', '시간', '유형', '가맹점', '카테고리', '계좌·카드', '금액(원)', '메모'];
    const lines = [head];
    for (const t of rows) {
      const c = cm[t.category_id]; const a = am[t.account_id];
      lines.push([dateKey(t.occurred_at), timeKST(t.occurred_at), t.type === 'income' ? '수입' : t.type === 'expense' ? '지출' : '이체',
        t.merchant || '', c ? c.name : '미분류', a ? a.name : '', Math.round(num(t.amount)), t.memo || '']);
    }
    return '\uFEFF' + lines.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  /* ═══════════════ ③ 고정비 ═══════════════ */
  function fixedList() { return D.fixed; }
  function addFixed(item) {
    const f = { id: uid('f'), name: String((item && item.name) || '').trim(), amount: Math.max(0, Math.round(num(item && item.amount))), kind: item && item.kind === 'subscription' ? 'subscription' : 'fixed', memo: String((item && item.memo) || '') };
    if (!f.name || !(f.amount > 0)) return null;
    D.fixed.push(f); save(); return f;
  }
  function delFixed(id) { D.fixed = D.fixed.filter(x => x.id !== id); save(); }
  function fixedSummary(installments, accounts) {
    const items = D.fixed.slice();
    const fixedSum = sum(items.filter(x => x.kind !== 'subscription').map(x => x.amount));
    const subsSum = sum(items.filter(x => x.kind === 'subscription').map(x => x.amount));
    const instRows = (installments || []).filter(i => num(i.remaining_amount) > 0).map(i => {
      const total = num(i.total_amount), months = Math.max(1, num(i.months)), paid = num(i.paid_rounds);
      const monthly = Math.round(total / months), left = Math.max(0, months - paid);
      const startM = i.started_on ? String(i.started_on).slice(0, 7) : null;
      return { id: i.id, merchant: i.merchant || '할부', monthly, left, months, paid, remain: num(i.remaining_amount), endMonth: startM ? addMonth(startM, left) : null, account_name: i.account_name || '' };
    });
    const instMonthly = sum(instRows.map(x => x.monthly));
    const loans = (accounts || []).filter(a => !a.archived && a.kind === 'loan').map(a => ({ id: a.id, name: a.name, balance: num(a.balance), interest_payment: num(a.interest_payment), interest_rate: a.interest_rate }));
    const loanInterest = sum(loans.map(x => x.interest_payment));
    const total = fixedSum + subsSum + instMonthly + loanInterest;
    return {
      items, fixedSum, subsSum, instRows, instMonthly, loans, loanInterest, total,
      breakdown: [
        { key: 'fixed', label: '고정 지출', amount: fixedSum },
        { key: 'sub', label: '구독', amount: subsSum },
        { key: 'inst', label: '할부 월 상환', amount: instMonthly },
        { key: 'loan', label: '대출 이자', amount: loanInterest },
      ],
    };
  }
  function snapshotLoans(accounts, month) {
    month = month || nowMonthKST();
    const loans = (accounts || []).filter(a => !a.archived && a.kind === 'loan');
    if (!loans.length) return false;
    if (!D.loanSnaps[month] || typeof D.loanSnaps[month] !== 'object') D.loanSnaps[month] = {};
    let changed = false;
    for (const l of loans) { const bal = Math.round(num(l.balance)); if (D.loanSnaps[month][l.id] !== bal) { D.loanSnaps[month][l.id] = bal; changed = true; } }
    if (changed) save();
    return changed;
  }
  function loanSnapList(loanId, month, n) {
    const ms = lastMonths(month || nowMonthKST(), n || 6);
    return ms.map(m => { const snap = D.loanSnaps[m]; return { month: m, balance: snap && snap[loanId] != null ? Number(snap[loanId]) : null }; });
  }

  /* ═══════════════ ⑤ 돈 모으기 목표 ═══════════════ */
  function goals() { return D.goals; }
  function addGoal(g) {
    const goal = { id: uid('g'), name: String((g && g.name) || '목표').trim() || '목표', target: Math.max(0, Math.round(num(g && g.target))), deadline: (g && g.deadline) || '', kind: ['saving', 'emergency', 'repay'].includes(g && g.kind) ? g.kind : 'saving', createdAt: new Date().toISOString(), allocations: [] };
    D.goals.push(goal); save(); return goal;
  }
  function updateGoal(id, patch) {
    const g = D.goals.find(x => x.id === id); if (!g) return null;
    if (patch.name != null) g.name = String(patch.name).trim() || g.name;
    if (patch.target != null) g.target = Math.max(0, Math.round(num(patch.target)));
    if (patch.deadline != null) g.deadline = patch.deadline;
    if (patch.kind != null && GOAL_KIND[patch.kind]) g.kind = patch.kind;
    save(); return g;
  }
  function delGoal(id) { D.goals = D.goals.filter(x => x.id !== id); save(); }
  function addAlloc(goalId, amount, date, memo) {
    const g = D.goals.find(x => x.id === goalId); if (!g) return null;
    const amt = Math.round(num(amount)); if (!(amt > 0)) return null;
    const a = { id: uid('a'), date: date || todayKST(), amount: amt, memo: memo || '' };
    g.allocations.push(a); save(); return a;
  }
  function delAlloc(goalId, allocId) { const g = D.goals.find(x => x.id === goalId); if (!g) return; g.allocations = g.allocations.filter(a => a.id !== allocId); save(); }
  function goalCalc(goal, today) {
    today = today || todayKST();
    const saved = sum((goal.allocations || []).map(a => a.amount));
    const target = num(goal.target);
    const remain = Math.max(0, target - saved);
    const pct = target > 0 ? Math.min(100, Math.round(saved / target * 1000) / 10) : 0;
    let monthsLeft = null, overdue = false;
    if (goal.deadline) {
      const am = goal.deadline.slice(0, 7);
      const mb = (Number(am.slice(0, 4)) * 12 + Number(am.slice(5, 7))) - (Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7)));
      if (mb < 0) { overdue = true; monthsLeft = 0; } else monthsLeft = mb + 1;
    }
    const monthlyNeed = remain > 0 ? Math.ceil(remain / Math.max(1, monthsLeft == null ? 1 : monthsLeft)) : 0;
    const dday = goal.deadline ? diffDays(today, goal.deadline) : null;
    return { saved, target, remain, pct, monthsLeft, overdue, monthlyNeed, dday, kindLabel: GOAL_KIND[goal.kind] || '저축' };
  }
  // 비상·경조사 기본 제안: 최근 3개월 평균 지출 × 3 (만원 단위 올림), 기한 1년 뒤
  function emergencySuggest(txList, today) {
    today = today || todayKST();
    const ms = lastMonths(today.slice(0, 7), 3);
    let total = 0;
    for (const t of txList || []) {
      if (t.canceled || t.type !== 'expense') continue;
      if (ms.includes(dateKey(t.occurred_at).slice(0, 7))) total += num(t.amount);
    }
    const avg = total / 3;
    const target = avg > 0 ? Math.ceil(avg * 3 / 10000) * 10000 : 1000000;
    return { name: '비상·경조사 통장', target, deadline: addMonthsDate(today, 12), kind: 'emergency' };
  }

  /* ═══════════════ ⑥ 카테고리 6개월 추이 (→ 가맹점 드릴다운) ═══════════════ */
  function catTrend(txList, month, excludeBiz) {
    const ms = lastMonths(month, 6);
    const idx = {}; ms.forEach((m, i) => { idx[m] = i; });
    const zero = () => [0, 0, 0, 0, 0, 0];
    const catMap = new Map();
    let incTotal = 0, expTotal = 0;
    for (const t of txList || []) {
      if (!t || t.canceled || t.type === 'transfer') continue;
      const m = dateKey(t.occurred_at).slice(0, 7); const i = idx[m]; if (i == null) continue;
      const amt = num(t.amount);
      if (t.type === 'income') { incTotal += amt; continue; }
      if (t.type !== 'expense') continue;
      if (excludeBiz && isBiz(t)) continue;
      expTotal += amt;
      const cid = t.category_id || '_none';
      let c = catMap.get(cid);
      if (!c) { c = { id: cid, months: zero(), total: 0, thisMonth: 0, raw: new Map() }; catMap.set(cid, c); }
      c.months[i] += amt; c.total += amt; if (m === month) c.thisMonth += amt;
      const nm = normName(t.merchant || '(가맹점 없음)') || '(가맹점 없음)';
      let r = c.raw.get(nm);
      if (!r) { r = { norm: nm, label: t.merchant || '(가맹점 없음)', total: 0, count: 0, thisMonth: 0 }; c.raw.set(nm, r); }
      r.total += amt; r.count += 1; if (m === month) r.thisMonth += amt;
    }
    const cats = Array.from(catMap.values()).map(c => {
      const rawSorted = Array.from(c.raw.values()).sort((a, b) => b.total - a.total);
      const merchants = clusterItems(rawSorted, x => x.norm, x => x.label).map(cl => ({
        key: cl.key, label: cl.label, count: sum(cl.items.map(x => x.count)), total: sum(cl.items.map(x => x.total)), thisMonth: sum(cl.items.map(x => x.thisMonth)),
      })).sort((a, b) => b.total - a.total);
      return { id: c.id, months: c.months, total: c.total, thisMonth: c.thisMonth, merchants };
    }).sort((a, b) => b.total - a.total);
    return { months: ms, cats, incTotal, expTotal, avgIncome: Math.round(incTotal / 6), avgExpense: Math.round(expTotal / 6) };
  }

  /* ═══════════════ HTML 빌더 (v19 app.js 에서 호출) ═══════════════ */
  function budgetBarMini(pct, over) {
    return `<div class="v20-hero-bar"><span class="${over ? 'over' : ''}" style="width:${Math.min(100, Math.max(2, pct))}%"></span></div>`;
  }
  // ② 대시보드 — 쓸 수 있는 돈 (예상 잔액 − 비가용자금) + 사업 경비 제외 토글
  function usableCardHTML(st) {
    const ex = excludeBizOn();
    return `<section class="v20-usable" id="usable-card">
      <div class="v20-usable-main">
        <div class="v20-u-label">💵 쓸 수 있는 돈</div>
        <div class="v20-u-value num" id="usable-money">${won(st.usableMoney)}</div>
        <div class="v20-u-sub">예상 잔액 <b class="num">${won(st.expectedBalance)}</b> − 비가용자금 <b class="num">${won(st.nonAvailable)}</b></div>
      </div>
      <button class="v20-switch-row" data-act="v20-toggle-biz" aria-pressed="${ex ? 'true' : 'false'}">
        <span class="v20-switch ${ex ? 'on' : ''}" aria-hidden="true"></span>
        <span class="v20-switch-label"><b>사업 경비 제외</b><small>${ex ? '지금은 생활비 기준으로 보여요' : '켜면 생활비 통계에서 사업 경비를 빼요'}</small></span>
      </button>
    </section>`;
  }
  // ③ 대시보드 미니 카드
  function fixedSummaryCardHTML(installments, accounts) {
    const fx = fixedSummary(installments, accounts);
    return `<section class="card v20-fx-card" id="fixed-summary-card">
      <div class="card-head"><h3 class="card-title">📌 매달 고정으로 나가는 돈</h3><button class="card-more" data-act="tab" data-tab="fixed">고정비 전체 보기 →</button></div>
      <div class="v20-fx-total num">${won(fx.total)}</div>
      <div class="v20-fx-breakdown">
        ${fx.breakdown.map(b => `<div class="v20-fx-bk"><span>${esc(b.label)}</span><b class="num">${won(b.amount)}</b></div>`).join('')}
      </div>
    </section>`;
  }
  function goalAllocRowHTML(g) {
    const c = goalCalc(g, todayKST());
    return `<div class="v20-alloc-row">
      <div class="v20-alloc-info"><b>${esc(g.name)}</b> <span class="mini-badge v20-kind-${esc(g.kind)}">${esc(c.kindLabel)}</span>
        <div class="v20-alloc-meta">목표까지 ${won(c.remain)} 남음 · 달성 ${c.pct}%${g.deadline ? ` · 기한 ${esc(g.deadline)}` : ''}</div>
      </div>
      <div class="v20-alloc-form"><input class="input num" id="v20-alloc-amt-${esc(g.id)}" type="number" inputmode="numeric" min="0" placeholder="넣을 금액" aria-label="${esc(g.name)} 배분 금액"><button class="btn btn-sm btn-primary" data-act="v20-alloc" data-id="${esc(g.id)}">넣기</button></div>
    </div>`;
  }
  // ⑤ 대시보드 — 월말 결산 · 남은 돈 나누기
  function settleCardHTML(st) {
    const gs = goals();
    const left = num(st.income) - num(st.actualExpense != null ? st.actualExpense : st.expense);
    const cur = todayKST().slice(0, 7);
    const word = cur === nowMonthKST() ? '이번 달' : '이 달';
    return `<section class="card v20-settle" id="monthly-settle">
      <div class="card-head"><h3 class="card-title">🧮 월말 결산 · 남은 돈 나누기</h3><button class="card-more" data-act="tab" data-tab="goals">목표 전체 보기 →</button></div>
      <div class="v20-settle-eq"><span class="v20-settle-left">${word} 남은 돈 <b class="num" id="v20-settle-left">${won(left)}</b></span><span class="v20-settle-sub">수입 − 지출 · 남은 돈을 목표에 나눠 넣어 보세요</span></div>
      ${gs.length ? `<div class="v20-alloc-list">${gs.map(goalAllocRowHTML).join('')}</div>
        <div class="v20-settle-foot"><button class="btn btn-sm" data-act="v20-goal-suggest">+ 비상·경조사 목표 제안</button><button class="btn btn-sm" data-act="v20-goal-add">+ 목표 추가</button></div>`
        : `<div class="empty" style="padding:16px">아직 돈 모으기 목표가 없어요.<div style="margin-top:10px;display:flex;gap:8px;justify-content:center;flex-wrap:wrap"><button class="btn btn-sm btn-primary" data-act="v20-goal-add">+ 목표 만들기</button><button class="btn btn-sm" data-act="v20-goal-suggest">비상·경조사 목표 제안 받기</button></div></div>`}
    </section>`;
  }
  // ⑦ 대시보드 — 사업 경비 카드 (연도별 CSV)
  function bizCardHTML(st, tx) {
    const m = todayKST().slice(0, 7);
    const bs = bizMonthSum(tx, m);
    const y = Number(todayKST().slice(0, 4));
    const years = [y, y - 1, y - 2];
    return `<section class="card v20-biz-card" id="biz-card">
      <div class="card-head"><h3 class="card-title">🧾 사업 경비 · 세금 자료</h3><span class="mini-badge">3.3% 프리랜서</span></div>
      <div class="v20-biz-sum"><span>${m === nowMonthKST() ? '이번 달' : monthLabelSafe(m)} 사업 경비</span><b class="num" id="v20-biz-month">${won(bs.sum)}</b><span class="v20-biz-cnt">${bs.count}건</span></div>
      <p class="hint">거래를 눌러 <b>사업 경비</b>에 체크하면 여기 합계에 들어가요. 같은 가맹점은 다음 거래에 자동으로 표시를 제안하고, <b>사업 경비 제외</b>를 켜면 생활비 통계에서 빠져요.</p>
      <div class="v20-biz-csv-row">
        <select class="select" id="v20-biz-year" aria-label="연도 선택">${years.map(yy => `<option value="${yy}" ${yy === y ? 'selected' : ''}>${yy}년</option>`).join('')}</select>
        <button class="btn btn-sm btn-primary" data-act="v20-biz-csv">사업 경비만 연도별 CSV 내보내기</button>
      </div>
    </section>`;
  }
  function monthLabelSafe(m) { return `${Number(m.slice(0, 4))}년 ${Number(m.slice(5, 7))}월`; }

  // ⑥ 추이 카드 안에 붙는 카테고리 월별 추이 + 클릭 시 가맹점 드릴다운
  function catTrendHTML(txList, month, catMap) {
    if (!txList) return '';
    const ex = excludeBizOn();
    const tr = catTrend(txList, month, ex);
    const cm = catMap || {};
    const catOf = id => (id === '_none' ? { name: '미분류', color: '#b0b8c1', icon: '❓' } : (cm[id] || { name: '삭제된 카테고리', color: '#b0b8c1', icon: '📦' }));
    const maxCatMonth = Math.max(1, ...tr.cats.flatMap(c => c.months));
    const drill = ui.drill ? tr.cats.find(c => c.id === ui.drill) : null;
    if (!tr.cats.length) return `<div class="v20-ct-empty">최근 6개월 지출 내역이 없어요.</div>`;
    return `<div class="v20-ct" id="v20-cat-trend">
      <div class="v20-ct-head">
        <b>카테고리별 월 추이</b>
        <span class="v20-ct-avg">월평균 수입 <b class="num">${won(tr.avgIncome)}</b> · 월평균 지출 <b class="num">${won(tr.avgExpense)}</b>${ex ? ' (사업 경비 제외)' : ''}</span>
      </div>
      <div class="v20-ct-list">
        ${tr.cats.map(c => {
          const cat = catOf(c.id);
          const on = ui.drill === c.id;
          return `<button type="button" class="v20-ct-row ${on ? 'on' : ''}" data-act="v20-drill" data-cat="${esc(c.id)}" aria-expanded="${on ? 'true' : 'false'}">
            <span class="v20-ct-ico" style="background:${hexToSoftSafe(cat.color)}">${esc(cat.icon || '📦')}</span>
            <span class="v20-ct-main">
              <span class="v20-ct-top"><b>${esc(cat.name)}</b><span class="num">${won(c.total)} <small>이번 달 ${won(c.thisMonth)} ›</small></span></span>
              <span class="v20-mini-bars">${c.months.map((v, i) => `<span class="v20-mb-col" title="${esc(monthLabelSafe(tr.months[i]))} ${won(v)}"><span class="v20-mb ${i === 5 ? 'cur' : ''}" style="height:${v ? Math.max(3, Math.round(v / maxCatMonth * 22)) : 2}px"></span></span>`).join('')}</span>
            </span>
          </button>`;
        }).join('')}
      </div>
      ${drill ? drillHTML(drill, cm) : ''}
      <p class="hint" style="margin-top:10px">분야를 누르면 그 안의 <b>가맹점별 합계</b>로 내려가 볼 수 있어요.</p>
    </div>`;
  }
  function hexToSoftSafe(hex) {
    const h = String(hex || '').replace('#', '');
    if (h.length !== 6) return '';
    return `rgba(${parseInt(h.slice(0, 2), 16)},${parseInt(h.slice(2, 4), 16)},${parseInt(h.slice(4, 6), 16)},0.13)`;
  }
  function drillHTML(d, cm) {
    const cat = d.id === '_none' ? { name: '미분류', icon: '❓', color: '#b0b8c1' } : (cm[d.id] || { name: '삭제된 카테고리', icon: '📦', color: '#b0b8c1' });
    const max = Math.max(1, ...d.merchants.map(m => m.total));
    return `<div class="v20-drill" id="v20-drill-panel">
      <div class="v20-drill-head"><div><b>${esc(cat.icon || '')} ${esc(cat.name)}</b> · 가맹점별 합계 <span class="v20-drill-n">최근 6개월 ${d.merchants.length}곳</span></div><button type="button" class="btn btn-sm" data-act="v20-drill" data-cat="${esc(d.id)}">닫기 ✕</button></div>
      ${d.merchants.length ? d.merchants.map(m => `<div class="v20-drill-row"><span class="v20-drill-name">${esc(m.label)}<small>${m.count}건 · 이번 달 ${won(m.thisMonth)}</small></span><span class="v20-drill-bar"><span style="width:${Math.max(3, Math.round(m.total / max * 100))}%;background:${esc(cat.color || '#3182f6')}"></span></span><span class="v20-drill-amt num">${won(m.total)}</span></div>`).join('') : `<div class="empty" style="padding:14px">가맹점 내역이 없어요</div>`}
    </div>`;
  }

  // ③ 고정비 탭 전체 화면
  function loanTrendHTML(l) {
    const nowM = nowMonthKST();
    const snaps = loanSnapList(l.id, nowM, 6);
    const vals = snaps.filter(s => s.balance != null);
    const max = Math.max(1, ...vals.map(s => s.balance));
    const first = vals.length ? vals[0].balance : null;
    const last = vals.length ? vals[vals.length - 1].balance : null;
    const diff = (first != null && last != null && vals.length > 1) ? last - first : null;
    return `<div class="v20-loan">
      <div class="v20-loan-head"><b>${esc(l.name)}</b><span class="num">${won(l.balance)}</span></div>
      <div class="v20-loan-sub">${l.interest_rate != null && l.interest_rate !== '' ? `금리 ${l.interest_rate}% · ` : ''}월 이자 ${won(l.interest_payment)}${diff != null ? ` · ${vals.length}개월간 ${diff <= 0 ? won(-diff) + ' 감소' : won(diff) + ' 증가'}` : ''}</div>
      <div class="v20-loan-bars">${snaps.map(s => `<div class="v20-lb-col" title="${s.month} ${s.balance != null ? won(s.balance) : '기록 없음'}"><span class="v20-lb-val num">${s.balance != null ? fmt(Math.round(s.balance / 10000)) + '만' : ''}</span><div class="v20-lb ${s.month === nowM ? 'cur' : ''} ${s.balance == null ? 'none' : ''}" style="height:${s.balance != null ? Math.max(10, Math.round(s.balance / max * 54)) : 4}px"></div><span class="v20-lb-lbl">${Number(s.month.slice(5, 7))}월</span></div>`).join('')}</div>
      ${vals.length < 2 ? `<p class="hint">이번 달 잔액부터 자동으로 기록했어요. 다음 달부터 감소 추이를 보여드려요.</p>` : ''}
    </div>`;
  }
  function fixedTabHTML(args) {
    args = args || {};
    const fx = fixedSummary(args.installments, args.accounts);
    const onlySubs = ui.fixedFilter === 'subs';
    const showItems = onlySubs ? fx.items.filter(x => x.kind === 'subscription') : fx.items;
    const total = onlySubs ? fx.subsSum : fx.total;
    const subCount = fx.items.filter(x => x.kind === 'subscription').length;
    return `
    <div class="page-head">
      <div><div class="page-title">고정비</div><div class="page-sub">매달 고정으로 나가는 돈을 한 화면에서 모아 봐요</div></div>
      <div class="head-actions"><div class="seg"><button class="${!onlySubs ? 'on' : ''}" data-act="v20-fx-filter" data-val="all">전체</button><button class="${onlySubs ? 'on' : ''}" data-act="v20-fx-filter" data-val="subs">구독만</button></div></div>
    </div>
    <section class="hero-card v20-fx-hero">
      <div class="hero-label">${onlySubs ? '구독만 모아 보기' : '매달 고정으로 나가는 돈'}</div>
      <div class="hero-value num" id="v20-fixed-total">${won(total)}</div>
      <div class="hero-sub">${onlySubs ? `구독 ${subCount}개 · 매달 나가는 구독료` : `고정 지출 ${won(fx.fixedSum)} + 구독 ${won(fx.subsSum)} + 할부 월 상환 ${won(fx.instMonthly)} + 대출 이자 ${won(fx.loanInterest)}`}</div>
    </section>
    <div class="metric-grid v20-metric-4">
      ${fx.breakdown.map(b => `<button type="button" class="metric v20-metric-btn ${onlySubs && b.key !== 'sub' ? 'dim' : ''}" data-act="v20-fx-filter" data-val="${b.key === 'sub' ? 'subs' : 'all'}"><div class="m-label">${esc(b.label)}</div><div class="m-value num">${won(b.amount)}</div><div class="m-sub">${fx.total > 0 ? Math.round(b.amount / fx.total * 100) + '%' : '0%'}</div></button>`).join('')}
    </div>
    <div class="two-col">
      <div>
        <section class="card">
          <div class="card-head"><h3 class="card-title">${onlySubs ? '📺 구독 항목' : '📋 고정 지출 · 구독 항목'}</h3><span class="card-more">${showItems.length}개</span></div>
          ${showItems.length ? showItems.map(f => `<div class="v20-fx-row"><span class="v20-fx-name">${esc(f.name)} <span class="mini-badge ${f.kind === 'subscription' ? 'v20-sub' : ''}">${f.kind === 'subscription' ? '구독' : '고정'}</span></span><span class="v20-fx-amt num">${won(f.amount)}</span><button class="icon-btn" type="button" data-act="v20-fx-del" data-id="${esc(f.id)}" aria-label="${esc(f.name)} 삭제">🗑️</button></div>`).join('') : `<div class="empty" style="padding:16px">${onlySubs ? '아직 구독 항목이 없어요 — 아래에서 넷플릭스 같은 구독을 추가해 보세요' : '아직 고정비 항목이 없어요 — 아래에서 월세·통신비를 추가해 보세요'}</div>`}
          <div class="v20-fx-add">
            <input class="input" id="v20-fx-name" placeholder="예: 월세, 넷플릭스" aria-label="고정비 이름">
            <input class="input num" id="v20-fx-amount" type="number" inputmode="numeric" min="0" placeholder="월 금액" aria-label="월 금액">
            <select class="select" id="v20-fx-kind" aria-label="종류"><option value="fixed">고정 지출</option><option value="subscription">구독</option></select>
            <button class="btn btn-sm btn-primary" data-act="v20-fx-add">+ 추가</button>
          </div>
          <p class="hint">월세·통신비·보험은 '고정 지출', 넷플릭스·음악·멤버십은 '구독'으로 넣어 두면 구독만 따로 모아 볼 수 있어요. (이 기기 localStorage 저장)</p>
        </section>
      </div>
      <div>
        <section class="card">
          <div class="card-head"><h3 class="card-title">🧾 할부 완납 예정</h3><span class="card-more">${fx.instRows.length}건 · 월 ${won(fx.instMonthly)}</span></div>
          ${fx.instRows.length ? fx.instRows.map(r => `<div class="v20-fx-row"><span class="v20-fx-name">${esc(r.merchant)} <span class="mini-badge inst">${r.paid}/${r.months}회차</span><div class="v20-fx-sub">월 ${won(r.monthly)} · 남은 ${r.left}회 · 남은 금액 ${won(r.remain)}</div></span><span class="v20-fx-end">${r.endMonth ? `${Number(r.endMonth.slice(0, 4))}년 ${Number(r.endMonth.slice(5, 7))}월 완납` : '완납 예정 미상'}</span></div>`).join('') : `<div class="empty" style="padding:16px">진행 중인 할부가 없어요 — 거래에 할부 개월을 넣으면 여기에 올라와요</div>`}
          <p class="hint">회차는 자산·대출 화면의 할부 완납 예정표/dashboard 할부 요약에서 +1회차로 반영해요.</p>
        </section>
        <section class="card">
          <div class="card-head"><h3 class="card-title">🏦 대출 잔액 감소 추이</h3><span class="card-more">${fx.loans.length}건 · 월 이자 ${won(fx.loanInterest)}</span></div>
          ${fx.loans.length ? fx.loans.map(loanTrendHTML).join('') : `<div class="empty" style="padding:16px">등록된 대출이 없어요 — 자산·대출에서 대출을 추가하면 잔액 감소를 기록해요</div>`}
        </section>
      </div>
    </div>`;
  }

  // ⑤ 돈 모으기 목표 탭
  function goalCardHTML(g) {
    const c = goalCalc(g, todayKST());
    const allocs = (g.allocations || []).slice().sort((a, b) => String(b.date).localeCompare(String(a.date)));
    const recent = allocs.slice(0, 4);
    return `<div class="v20-goal-card kind-${esc(g.kind)}" data-goal-id="${esc(g.id)}">
      <div class="v20-goal-top">
        <div><b class="v20-goal-name">${esc(g.name)}</b> <span class="mini-badge v20-kind-${esc(g.kind)}">${esc(c.kindLabel)}</span>${c.overdue ? ' <span class="mini-badge review">기한 지남</span>' : ''}</div>
        <div class="v20-goal-actions"><button class="icon-btn" type="button" data-act="v20-goal-edit" data-id="${esc(g.id)}" aria-label="목표 수정">✏️</button><button class="icon-btn" type="button" data-act="v20-goal-del" data-id="${esc(g.id)}" aria-label="목표 삭제">🗑️</button></div>
      </div>
      <div class="v20-goal-nums"><span>모은 돈 <b class="num">${won(c.saved)}</b></span><span>목표 <b class="num">${won(c.target)}</b></span><span class="v20-goal-pct">${c.pct}%</span></div>
      <div class="v20-goal-bar"><span style="width:${Math.max(2, Math.min(100, c.pct))}%"></span></div>
      <div class="v20-goal-meta">
        <span>남은 금액 <b class="num">${won(c.remain)}</b></span>
        <span>${g.deadline ? `기한 ${esc(g.deadline)}${c.dday != null ? (c.dday >= 0 ? ` (D-${c.dday})` : ` (${Math.abs(c.dday)}일 지남)`) : ''}` : '기한 없음'}</span>
        <span>매달 넣어야 <b class="num">${c.remain > 0 ? won(c.monthlyNeed) : '0원'}</b>${c.remain > 0 && c.monthsLeft > 0 ? ` (${c.monthsLeft}개월)` : (c.overdue && c.remain > 0 ? ' (기한 지남)' : '')}</span>
      </div>
      <div class="v20-alloc-form v20-goal-alloc"><input class="input num" id="v20-alloc-amt-${esc(g.id)}" type="number" inputmode="numeric" min="0" placeholder="넣을 금액" aria-label="${esc(g.name)} 배분 금액"><button class="btn btn-sm btn-primary" data-act="v20-alloc" data-id="${esc(g.id)}">넣기</button></div>
      ${recent.length ? `<div class="v20-alloc-hist">${recent.map(a => `<span class="v20-alloc-chip">${esc(a.date)} +${won(a.amount)} <button type="button" data-act="v20-alloc-del" data-id="${esc(g.id)}" data-aid="${esc(a.id)}" aria-label="배분 기록 삭제">✕</button></span>`).join('')}${allocs.length > recent.length ? `<span class="v20-alloc-more">외 ${allocs.length - recent.length}건</span>` : ''}</div>` : ''}
    </div>`;
  }
  function goalsTabHTML() {
    const gs = goals();
    return `
    <div class="page-head">
      <div><div class="page-title">돈 모으기 목표</div><div class="page-sub">목적별로 목표를 정하고 남은 돈을 나눠 넣어요 · 이 기기(localStorage) 저장</div></div>
      <div class="head-actions"><button class="btn btn-sm" data-act="v20-goal-suggest">비상·경조사 목표 제안</button><button class="btn btn-primary btn-sm" data-act="v20-goal-add">+ 목표 추가</button></div>
    </div>
    ${gs.length ? gs.map(goalCardHTML).join('') : `<div class="card"><div class="empty"><span class="big">🎯</span>아직 목표가 없어요<div style="margin-top:10px;display:flex;gap:8px;justify-content:center;flex-wrap:wrap"><button class="btn btn-sm btn-primary" data-act="v20-goal-add">+ 목표 만들기</button><button class="btn btn-sm" data-act="v20-goal-suggest">비상·경조사 목표 제안 받기</button></div></div></div>`}
    <section class="card v20-goal-tip"><p class="hint">💡 기한까지 매달 넣어야 하는 금액은 <b>목표 금액 · 기한 · 모은 돈</b>으로 자동 계산돼요. 배분은 대시보드 <b>월말 결산</b>에서도 할 수 있어요. 대출 상환도 목표 종류로 넣어 둘 수 있어요.</p></section>`;
  }
  function goalModalHTML(m) {
    const g = (m && m.goal) || {};
    const isEdit = !!g.id;
    const kind = g.kind || 'saving';
    return `<div class="modal-backdrop" data-act="modal-backdrop">
      <div class="modal" role="dialog" aria-modal="true" aria-label="${isEdit ? '목표 수정' : '목표 추가'}">
        <div class="modal-head"><h3 class="modal-title">${isEdit ? '돈 모으기 목표 수정' : '돈 모으기 목표 추가'}</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button></div>
        <div class="modal-body">
          <div class="field"><label>목표 이름</label><input class="input" id="v20-goal-name" placeholder="예: 비상·경조사 통장" value="${esc(g.name || '')}"></div>
          <div class="field-row">
            <div class="field"><label>목표 금액(원)</label><input class="input num" id="v20-goal-target" type="number" inputmode="numeric" min="0" placeholder="예: 3000000" value="${g.target ? Math.round(num(g.target)) : ''}"></div>
            <div class="field"><label>기한</label><input class="input" id="v20-goal-deadline" type="date" value="${esc(g.deadline || '')}"></div>
          </div>
          <div class="field"><label>종류</label><select class="select" id="v20-goal-kind">
            <option value="saving" ${kind === 'saving' ? 'selected' : ''}>저축</option>
            <option value="emergency" ${kind === 'emergency' ? 'selected' : ''}>비상·경조사</option>
            <option value="repay" ${kind === 'repay' ? 'selected' : ''}>대출 상환</option>
          </select></div>
          <p class="hint">기한까지 매달 넣어야 하는 금액은 목표 금액·기한·모은 돈으로 자동 계산돼요.</p>
          <div class="modal-foot">
            ${isEdit ? `<button class="btn btn-danger" data-act="v20-goal-del" data-id="${esc(g.id)}">삭제</button>` : ''}
            <span class="spacer"></span>
            <button class="btn" data-act="modal-close">취소</button>
            <button class="btn btn-primary" data-act="v20-goal-save" data-id="${esc(g.id || '')}">${isEdit ? '저장' : '추가'}</button>
          </div>
        </div>
      </div>
    </div>`;
  }

  // ⑨ 위험 영역 (설정 맨 아래 · 별도 red 카드 · 2단계 확인)
  function dangerZoneHTML() {
    return `<section class="card v20-danger" id="danger-zone">
      <div class="v20-danger-title">⚠️ 위험 영역 · 삭제와 초기화</div>
      <p class="v20-danger-lead">되돌릴 수 없는 작업이에요. 버튼을 누르면 한 번 더 확인한 뒤에만 실행돼요.</p>
      ${ui.confirmReset
        ? `<div class="v20-danger-confirm"><b>v20 추가 설정을 정말 초기화할까요?</b><span>고정비 항목·돈 모으기 목표·사업 경비 표시·대출 스냅샷이 이 브라우저에서 지워져요. 거래·계좌·예산 등 기존 데이터는 그대로 남아요.</span><div class="v20-danger-btns"><button type="button" class="btn btn-sm btn-danger" data-act="v20-reset-confirm">정말 초기화</button><button type="button" class="btn btn-sm" data-act="v20-reset-cancel">취소</button></div></div>`
        : `<div class="v20-danger-row"><div><b>v20 추가 설정 초기화</b><span>고정비 항목·돈 모으기 목표·사업 경비 표시를 이 브라우저에서 지워요. 거래·계좌·예산·PIN은 그대로예요.</span></div><button type="button" class="btn btn-sm btn-danger" data-act="v20-reset">초기화</button></div>`}
      <div class="v20-danger-row"><div><b>계좌·카드·대출 삭제</b><span>자산·대출 화면에서 계좌별로 삭제해요. 거래가 있으면 보관 처리돼요.</span></div><button type="button" class="btn btn-sm" data-act="tab" data-tab="assets">자산·대출로 이동</button></div>
      <div class="v20-danger-row"><div><b>카테고리 삭제</b><span>카테고리 관리에서 카테고리별로 삭제해요(거래는 미분류로 바뀜).</span></div><button type="button" class="btn btn-sm" data-act="v20-goto-cats">카테고리로 이동</button></div>
    </section>`;
  }
  // v20 설정 요약 카드 (설정 화면에 추가)
  function v20SettingsCardHTML() {
    const p = prefs();
    return `<section class="card" id="v20-settings-card">
      <div class="card-head"><h3 class="card-title">📌 고정비·목표·사업 경비 (v20)</h3><span class="mini-badge">이 기기 저장</span></div>
      <p class="hint" style="margin-bottom:8px">v19의 예산·템플릿 설정과 따로 <b>이 브라우저(localStorage ledger_v20_v1)</b>에 저장해요. DB 스키마는 바꾸지 않아요.</p>
      <div class="kv"><span>고정 지출·구독 항목</span><b class="num">${D.fixed.length}개</b></div>
      <div class="kv"><span>돈 모으기 목표</span><b class="num">${D.goals.length}개</b></div>
      <div class="kv"><span>사업 경비 표시</span><b class="num">${Object.values(D.biz.tx).filter(v => v === 1).length}건 · 기억 가맹점 ${Object.keys(D.biz.merchants).length}곳</b></div>
      <div class="kv"><span>생활비 통계 사업 경비 제외</span><b>${p.excludeBiz ? '켜짐' : '꺼짐'}</b></div>
      <div class="settings-actions">
        <button type="button" class="btn btn-sm btn-primary" data-act="v20-json-export">⬇️ v20 설정 JSON 내보내기</button>
        <label class="btn btn-sm" for="v20-json-file">⬆️ v20 설정 JSON 불러오기<input type="file" id="v20-json-file" data-change="v20-file" accept=".json,application/json" style="display:none"></label>
      </div>
    </section>`;
  }

  // ⑨ 설정 민감 정보 마스킹 (DOM 에는 [보기]를 누를 때만 실제 값)
  function secretBlockHTML(key, kind, text, maskedText, revealed) {
    const val = revealed ? text : maskedText;
    if (kind === 'code') {
      return `<div class="link-box"><code class="v20-secret ${revealed ? '' : 'masked'}" id="mask-${key}">${esc(val)}</code><button type="button" class="btn btn-sm" data-act="v20-reveal" data-key="${key}" aria-pressed="${revealed ? 'true' : 'false'}">${revealed ? '숨기기' : '보기'}</button><button type="button" class="btn btn-sm" data-act="v20-copy-secret" data-key="${key}">복사</button></div>`;
    }
    return `<div class="code-row"><pre class="code-block" id="mask-${key}">${esc(val)}</pre><div class="v20-stack-btns"><button type="button" class="btn btn-sm" data-act="v20-reveal" data-key="${key}" aria-pressed="${revealed ? 'true' : 'false'}">${revealed ? '숨기기' : '보기'}</button><button type="button" class="btn btn-sm" data-act="v20-copy-secret" data-key="${key}">복사</button></div></div>`;
  }

  load();
  window.LedgerV20 = {
    KEY, MASK, init, load, save, data, reset, jsonBackup, importObj, ui,
    prefs, excludeBizOn, setExcludeBiz,
    mkey, normName, isBiz, bizState, setBiz, rememberMerchant, bizBadgeHTML, bizMonthSum, bizCsv, csvCell,
    fixedList, addFixed, delFixed, fixedSummary, snapshotLoans, loanSnapList,
    goals, addGoal, updateGoal, delGoal, addAlloc, delAlloc, goalCalc, emergencySuggest,
    catTrend, clusterItems,
    // HTML 빌더
    usableCardHTML, fixedSummaryCardHTML, settleCardHTML, bizCardHTML, catTrendHTML,
    fixedTabHTML, goalsTabHTML, goalModalHTML, dangerZoneHTML, v20SettingsCardHTML, secretBlockHTML,
    // 유틸
    todayKST, nowMonthKST, dateKey, addMonth, lastMonths, diffDays, won, fmt, esc,
  };
})();
