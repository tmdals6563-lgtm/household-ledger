/* 우리, 기록 — 데이트통장·기록 전용 페이지 (vanilla JS, Supabase RPC 전용)
 *  - date 스코프 PIN 로그인(ledger_date_login)만 사용
 *  - 개인 가계부(자산·대출·설정·개인 거래) 메뉴/기능 없음
 *  - 기록 타임라인 + 대한민국 시·도 / 시·군·구 색칠 지도(로컬 SVG 번들·외부 요청 0) + 데이트통장 내역(공유 계좌·카드) + 지출 연결
 */
(function () {
  'use strict';

  const CFG = window.LEDGER_CONFIG;
  const DATE_TOKEN_KEY = 'ledger.date_token.v1';
  const AUTHOR_KEY = 'ledger.date_author.v1';
  const MAX_W = 1200, THUMB_W = 480, Q_FULL = 0.82, Q_THUMB = 0.72;


  /* ═══════════════ util ═══════════════ */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = v => Number(v) || 0;
  const sum = arr => arr.reduce((a, b) => a + num(b), 0);
  const fmt = n => Math.round(num(n)).toLocaleString('ko-KR');
  const won = n => fmt(n) + '원';

  function kstDate(iso) { return new Date(new Date(iso ?? Date.now()).getTime() + 9 * 3600 * 1000); }
  function todayKST() { return kstDate().toISOString().slice(0, 10); }
  function nowMonthKST() { return kstDate().toISOString().slice(0, 7); }
  function dateKey(iso) { return kstDate(iso).toISOString().slice(0, 10); }
  function monthLabel(m) { const [y, mo] = String(m).split('-').map(Number); return `${y}년 ${mo}월`; }
  function dowKR(ds) { return ['일', '월', '화', '수', '목', '금', '토'][new Date(ds + 'T12:00:00+09:00').getUTCDay()]; }
  function niceDate(ds) { const p = ds.split('-'); return `${Number(p[1])}월 ${Number(p[2])}일 (${dowKR(ds)})`; }
  function fullDateLabel(ds) { const p = ds.split('-'); return `${Number(p[0])}년 ${Number(p[1])}월 ${Number(p[2])}일 (${dowKR(ds)})`; }
  function shortDate(ds) { const p = ds.split('-'); return `${Number(p[1])}월 ${Number(p[2])}일 (${dowKR(ds)})`; }
  function hexToSoft(hex) {
    const h = String(hex || '').replace('#', '');
    if (h.length !== 6) return '';
    return `rgba(${parseInt(h.slice(0, 2), 16)},${parseInt(h.slice(2, 4), 16)},${parseInt(h.slice(4, 6), 16)},0.13)`;
  }
  function sizeLabel(bytes) {
    const b = num(bytes);
    if (!b) return '';
    if (b < 1024) return b + 'B';
    if (b < 1024 * 1024) return Math.round(b / 1024) + 'KB';
    return (Math.round(b / 1024 / 1024 * 10) / 10) + 'MB';
  }

  const KIND_LABEL = { bank: '은행', card: '카드', cash: '현금', loan: '대출' };
  function kindLabel(k) {
    return k === 'transfer_in' ? '충전·입금' : k === 'transfer_out' ? '이체 출금' : k === 'transfer' ? '이체'
      : k === 'income' ? '입금' : k === 'expense' ? '지출' : k || '';
  }
  function isSpendKind(k) { return k === 'expense' || k === 'transfer_out'; }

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
    setTimeout(() => el.remove(), 2800);
  }

  /* ═══════════════ photo cache (RPC → Blob URL) ═══════════════ */
  const PHOTO_CACHE = new Map(); // key → { promise, url }

  function b64ToBytes(b64) {
    const bin = atob(b64);
    const len = bin.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  function photoUrl(id, thumb) {
    const key = id + (thumb ? ':t' : ':f');
    const hit = PHOTO_CACHE.get(key);
    if (hit) return hit.promise;
    const rec = { url: null, promise: null };
    rec.promise = rpc('ledger_date_photo_get', { p_token: S.token, p_id: id, p_thumb: !!thumb }).then(r => {
      if (!r || !r.ok || !r.data) throw new Error('photo');
      const blob = new Blob([b64ToBytes(r.data)], { type: r.mime || 'image/jpeg' });
      rec.url = URL.createObjectURL(blob);
      return rec.url;
    }).catch(e => { PHOTO_CACHE.delete(key); throw e; });
    PHOTO_CACHE.set(key, rec);
    return rec.promise;
  }

  function dropPhotoCache(ids) {
    for (const id of ids || []) {
      for (const k of [id + ':t', id + ':f']) {
        const rec = PHOTO_CACHE.get(k);
        if (rec) {
          if (rec.url) { try { URL.revokeObjectURL(rec.url); } catch (e) { } }
          PHOTO_CACHE.delete(k);
        }
      }
    }
  }

  function clearPhotoCache() {
    for (const rec of PHOTO_CACHE.values()) {
      if (rec.url) { try { URL.revokeObjectURL(rec.url); } catch (e) { } }
    }
    PHOTO_CACHE.clear();
  }

  function hydratePhotos(root) {
    (root || document).querySelectorAll('img[data-photo]').forEach(img => {
      if (img.dataset.hydrating) return;
      img.dataset.hydrating = '1';
      const id = img.dataset.photo;
      const thumb = img.dataset.thumb === '1';
      photoUrl(id, thumb).then(url => {
        if (!img.isConnected) return;
        img.src = url;
        img.classList.add('loaded');
      }).catch(() => {
        if (!img.isConnected) return;
        img.classList.add('failed');
        if (img.closest('.d-gallery')) {
          const ph = document.createElement('span');
          ph.className = 'ph';
          ph.textContent = '🖼️';
          img.replaceWith(ph);
        } else {
          img.remove();
        }
      });
    });
  }

  /* ═══════════════ state ═══════════════ */
  const S = {
    ready: false, status: null, token: null,
    data: { accounts: [], transactions: [], memories: [] },
    tab: 'memories',
    memMonth: 'all', memTag: 'all', memQuery: '',
    memView: 'timeline',          // 기록 탭 보기: 'timeline' | 'map'
    mapStep: 1,                   // 색칠 지도 단계: 1 = 전국 시·도 선택, 2 = 선택한 시·도의 시·군·구
    mapSido: null,                // Step 1에서 고른 시·도 이름(또는 '해외' 패널이 열린 상태)
    mapSidoPrev: null,            // 해외 패널을 닫거나 Step 2에서 돌아올 때 되돌아갈 국내 시·도
    mapSigungu: null,             // Step 2에서 선택한 시·군·구 이름
    mapFocusMem: null,            // 저장·상세에서 지도로 이동할 때 강조할 기록 id
    ledgerMonth: nowMonthKST(),
    loginErr: '', loginBusy: false,
    modal: null, draft: null,
  };

  function memoryDate(m) { return m.start_date || (m.created_at ? dateKey(m.created_at) : ''); }
  function memoryMonths() { return [...new Set(S.data.memories.map(m => (memoryDate(m) || '').slice(0, 7)).filter(Boolean))].sort().reverse(); }
  function memoryTags() { return [...new Set(S.data.memories.map(m => m.tag).filter(Boolean))]; }
  function ledgerMonths() { return [...new Set(S.data.transactions.map(t => dateKey(t.occurred_at).slice(0, 7)))].sort().reverse(); }
  function linkedTxFor(memoryId) {
    return S.data.transactions.filter(t => t.memory_id === memoryId)
      .sort((a, b) => String(b.occurred_at).localeCompare(String(a.occurred_at)));
  }

  function setData(v) {
    S.data = { accounts: v.accounts || [], transactions: v.transactions || [], memories: v.memories || [] };
    const lms = ledgerMonths();
    if (!lms.includes(S.ledgerMonth)) S.ledgerMonth = lms.includes(nowMonthKST()) ? nowMonthKST() : (lms[0] || nowMonthKST());
    const mms = memoryMonths();
    if (S.memMonth !== 'all' && !mms.includes(S.memMonth)) S.memMonth = 'all';
    const mts = memoryTags();
    if (S.memTag !== 'all' && !mts.includes(S.memTag)) S.memTag = 'all';
  }

  async function loadData() {
    const v = await rpc('ledger_date_view', { p_token: S.token });
    if (!v || !v.ok) throw new AuthError('auth');
    setData(v);
  }

  /* ═══════════════ boot ═══════════════ */
  async function boot() {
    const saved = localStorage.getItem(DATE_TOKEN_KEY);
    if (saved) {
      try {
        S.token = saved;
        await loadData();
        S.ready = true; render(); return;
      } catch (e) { /* 인증 만료 → 로그인 화면 */ }
      S.token = null; localStorage.removeItem(DATE_TOKEN_KEY);
    }
    try { S.status = await rpc('ledger_status'); }
    catch (e) { S.status = { ok: false, error: e.message }; }
    S.ready = true; render();
  }

  /* ═══════════════ render root ═══════════════ */
  function render() {
    const app = $('#app');
    if (!S.ready) { app.innerHTML = `<div class="loading"><div class="spinner"></div>불러오는 중…</div>`; return; }
    if (!S.token) { app.innerHTML = loginHTML(); renderModal(); return; }
    app.innerHTML = shellHTML();
    const view = $('#view');
    view.innerHTML = S.tab === 'memories' ? memoriesHTML() : ledgerHTML();
    hydratePhotos(app);
    if (S.tab === 'memories' && S.memView === 'map') scheduleDetailLabels();
    renderModal();
  }

  function keepScrollRender() {
    const y = window.scrollY;
    render();
    window.scrollTo(0, y);
  }

  function authLost() {
    localStorage.removeItem(DATE_TOKEN_KEY);
    S.token = null; S.modal = null; closeDraftCleanup();
    clearPhotoCache();
    render();
    toast('다시 로그인해 주세요', true);
  }

  function handleErr(e) {
    if (e instanceof AuthError) { authLost(); return; }
    console.error(e);
    toast(e && e.message ? e.message : '오류가 발생했어요', true);
  }

  /* ═══════════════ login ═══════════════ */
  function loginHTML() {
    const locked = S.status && S.status.ok && S.status.date_pin_set === false;
    return `<div class="auth-wrap"><div class="auth-card">
      <div class="auth-logo">💑</div>
      <h1>우리, 기록</h1>
      <p class="auth-sub">${locked ? '아직 공유 PIN이 설정되지 않았어요.' : '공유 PIN을 입력해 주세요'}</p>
      ${locked ? '' : `<form id="date-login-form" novalidate>
        <input id="date-pin" class="pin-input" type="password" inputmode="numeric" autocomplete="current-password" maxlength="64" placeholder="••••" aria-label="데이트통장 공유 PIN" ${S.loginBusy ? 'disabled' : ''}>
        <div class="auth-err">${esc(S.loginErr || '')}</div>
        <button class="btn btn-primary btn-block" type="submit" ${S.loginBusy ? 'disabled' : ''}>${S.loginBusy ? '확인 중…' : '열기'}</button>
      </form>`}
      <div class="auth-links">${S.status && S.status.ok ? '이 페이지에서는 공유된 데이트통장과 둘만의 기록만 볼 수 있어요' : '서버에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.'}</div>
    </div></div>`;
  }

  /* ═══════════════ shell ═══════════════ */
  function shellHTML() {
    const memCount = S.data.memories.length;
    return `<div class="d-wrap">
      <header class="d-top">
        <div class="d-top-in">
          <div class="d-brand"><span class="logo">💑</span><span>우리, 기록</span></div>
          <nav class="d-tabs" aria-label="페이지 메뉴">
            <button class="${S.tab === 'memories' ? 'on' : ''}" data-act="tab" data-tab="memories" id="tab-memories">💝 기록 <span class="cnt">${memCount}</span></button>
            <button class="${S.tab === 'ledger' ? 'on' : ''}" data-act="tab" data-tab="ledger" id="tab-ledger">💳 데이트통장 내역</button>
          </nav>
          <button class="btn btn-sm btn-ghost" data-act="logout" id="logout-btn">나가기</button>
        </div>
      </header>
      <main class="d-main" id="view"></main>
      <nav class="d-bottom" aria-label="페이지 메뉴">
        <button class="${S.tab === 'memories' ? 'on' : ''}" data-act="tab" data-tab="memories" id="btab-memories"><span class="ico">💝</span><span>기록</span></button>
        <button class="${S.tab === 'ledger' ? 'on' : ''}" data-act="tab" data-tab="ledger" id="btab-ledger"><span class="ico">💳</span><span>데이트통장</span></button>
      </nav>
    </div>`;
  }

  /* ═══════════════ memories tab ═══════════════ */
  function tagEmoji(tag) {
    const t = String(tag || '');
    if (t.includes('여행')) return '🧳';
    if (t.includes('데이트')) return '💕';
    if (t.includes('기념일') || t.includes('생일')) return '🎂';
    if (t.includes('맛집') || t.includes('맛')) return '🍽️';
    if (t.includes('카페')) return '☕';
    return '📸';
  }

  function rangeLabel(m) {
    const s = m.start_date, e = m.end_date;
    if (!s && !e) return m.created_at ? fullDateLabel(dateKey(m.created_at)) + ' 기록' : '';
    if (s && (!e || e === s)) return fullDateLabel(s);
    if (s && e) {
      const nights = Math.round((Date.parse(e + 'T00:00:00+09:00') - Date.parse(s + 'T00:00:00+09:00')) / 86400000);
      const sameYear = s.slice(0, 4) === e.slice(0, 4);
      const a = sameYear ? shortDate(s) : fullDateLabel(s);
      const b = sameYear ? shortDate(e) : fullDateLabel(e);
      return `${a} ~ ${b}${nights > 0 ? ` · ${nights}박 ${nights + 1}일` : ''}`;
    }
    return fullDateLabel(s || e);
  }

  function filteredMemories() {
    let list = S.data.memories.slice();
    if (S.memMonth !== 'all') list = list.filter(m => (memoryDate(m) || '').slice(0, 7) === S.memMonth);
    if (S.memTag !== 'all') list = list.filter(m => (m.tag || '') === S.memTag);
    const q = S.memQuery.trim().toLowerCase();
    if (q) {
      list = list.filter(m => [m.title, m.location, m.sido, m.sigungu, m.memo, m.tag, m.author_label].filter(Boolean).join(' ').toLowerCase().includes(q));
    }
    list.sort((a, b) => {
      const da = memoryDate(a) || '', db = memoryDate(b) || '';
      if (da !== db) return db.localeCompare(da);
      return String(b.created_at || '').localeCompare(String(a.created_at || ''));
    });
    return list;
  }

  function memoryCardHTML(m) {
    const photos = m.photos || [];
    const first = photos.length ? photos[0].id : null;
    const chips = [
      m.tag ? `<span class="chip tag">${esc(m.tag)}</span>` : '',
      m.author_label ? `<span class="chip author">✍️ ${esc(m.author_label)}</span>` : '',
    ].filter(Boolean).join('');
    const foot = m.tx_count > 0
      ? `<span>💳 연결된 지출 ${m.tx_count}건</span><b>${won(m.expense_total)}</b>`
      : `<span>💳 연결된 지출 없음</span><span></span>`;
    // 가로형 컴팩트 카드: 왼쪽 정사각형 썸네일 + 오른쪽 텍스트 (사진 없으면 이모지 플레이스홀더)
    return `<div class="d-card d-card-row" role="button" tabindex="0" data-act="mem-open" data-id="${m.id}" aria-label="${esc(m.title)} 상세 보기">
      <div class="d-cover${first ? '' : ' is-empty'}">
        ${first ? `<img data-photo="${first}" data-thumb="1" alt="${esc(m.title)} 사진">` : `<span class="ph">${tagEmoji(m.tag)}</span>`}
        ${photos.length > 1 ? `<span class="cnt">📷 ${photos.length}</span>` : ''}
      </div>
      <div class="d-card-body">
        <div class="d-card-top">
          ${chips ? `<div class="d-card-chips">${chips}</div>` : ''}
          <div class="d-card-title">${esc(m.title)}</div>
        </div>
        <div class="d-card-meta">${esc(rangeLabel(m))}</div>
        ${regionLine(m) ? `<div class="d-card-loc">📍 ${esc(regionLine(m))}</div>` : ''}
        <div class="d-card-foot">${foot}</div>
      </div>
    </div>`;
  }

  function timelineHTML(list) {
    if (!list.length) {
      return `<div class="card"><div class="empty" style="padding:36px 16px"><span class="big">🔎</span>조건에 맞는 기록이 없어요</div></div>`;
    }
    const groups = new Map();
    for (const m of list) {
      const ym = (memoryDate(m) || '').slice(0, 7) || 'unknown';
      if (!groups.has(ym)) groups.set(ym, []);
      groups.get(ym).push(m);
    }
    return [...groups.entries()].map(([ym, arr]) => {
      const amt = sum(arr.map(m => m.expense_total));
      return `<div class="d-month"><span>${ym === 'unknown' ? '날짜 미정' : monthLabel(ym)}</span><small>${arr.length}개${amt ? ' · 연결 지출 ' + won(amt) : ''}</small></div>` + arr.map(memoryCardHTML).join('');
    }).join('');
  }

  /* ═══════════════ 대한민국 시·도 / 시·군·구 색칠 지도 (로컬 SVG 번들) ═══════════════ */
  const KOREA = window.KOREA_MAP_DATA || { meta: { viewBox: [0, 0, 880, 950] }, sido: [], detail: {} };
  const SIDO_LIST = KOREA.sido || [];
  const SIDO_NAMES = SIDO_LIST.map(s => s.name);
  const SIDO_BY_NAME = Object.fromEntries(SIDO_LIST.map(s => [s.name, s]));
  const SIDO_SET = new Set(SIDO_NAMES);
  const OVERSEAS = '해외';
  /* 전국 지도 라벨 위치(지도 단위) — 작은 시·도는 지시선으로 연결해 겹치지 않게 배치 */
  const SIDO_LABEL_POS = { // 2026 시·도 코드(전남광주통합특별시 포함 16개)
    '11': [338, 148], '26': [640, 592], '27': [552, 452], '28': [190, 165], '12': [305, 640], '30': [330, 412], '31': [648, 512],
    '36': [310, 342], '41': [400, 232], '51': [530, 120], '43': [455, 298], '44': [232, 326], '52': [350, 468],
    '47': [605, 330], '48': [478, 585], '50': [274, 862],
  };

  function sidoDetail(name) { const s = SIDO_BY_NAME[name]; return s ? KOREA.detail[s.code] : null; }
  function sigunguNamesOf(sidoName) { const d = sidoDetail(sidoName); return d ? d.sigungu.map(g => g.name) : []; }

  function regionLine(m) {
    // 카드·상세에 보여 줄 위치 한 줄 (예: '인천광역시 강화군 · 강화 877 스테이' / '프랑스 파리 · 루브르')
    if (m.sido === OVERSEAS) return [m.sigungu, m.location].filter(Boolean).join(' · ');
    const head = [m.sido, m.sigungu].filter(Boolean).join(' ');
    return m.location ? (head ? head + ' · ' + m.location : m.location) : head;
  }
  function regionLabel(m) { // 상세 모달 '지도에서 보기' 가능 여부
    return !!m && (m.sido === OVERSEAS || (m.sido && SIDO_SET.has(m.sido)));
  }
  function byDateDesc(a, b) {
    const da = memoryDate(a) || '', db = memoryDate(b) || '';
    if (da !== db) return db.localeCompare(da);
    return String(b.created_at || '').localeCompare(String(a.created_at || ''));
  }

  function mapCounts() {
    const sido = new Map(), sigungu = new Map();
    let overseas = 0;
    for (const m of S.data.memories) {
      const sd = m.sido;
      if (sd === OVERSEAS) { overseas++; continue; }
      if (!sd || !SIDO_SET.has(sd)) continue;
      sido.set(sd, (sido.get(sd) || 0) + 1);
      if (m.sigungu) { const k = sd + '|' + m.sigungu; sigungu.set(k, (sigungu.get(k) || 0) + 1); }
    }
    return { sido, sigungu, visitedSido: sido.size, visitedSigungu: sigungu.size, overseas };
  }
  function regionLevel(n) { return n >= 5 ? 'lv4' : n >= 3 ? 'lv3' : n >= 2 ? 'lv2' : n >= 1 ? 'lv1' : 'lv0'; }
  function pct(v, total) { return (Math.max(0, Math.min(100, v / total * 100))).toFixed(2); }
  function stageStyle(vb) {
    const ar = (vb[2] / vb[3]).toFixed(4);
    return `--ar:${ar};--vbw:${vb[2]};--vbh:${vb[3]};aspect-ratio:${vb[2]} / ${vb[3]};max-width:calc(var(--map-maxh, 520px) * ${ar});`;
  }

  function ensureMapSelection() {
    if (S.mapSido === OVERSEAS) { S.mapSigungu = null; S.mapStep = 1; return; }
    if (S.mapSido && !SIDO_SET.has(S.mapSido)) { S.mapSido = null; S.mapSigungu = null; }
    if (!S.mapSido) { S.mapSigungu = null; S.mapStep = 1; return; }
    const names = sigunguNamesOf(S.mapSido);
    if (S.mapSigungu && !names.includes(S.mapSigungu)) S.mapSigungu = null;
    if (S.mapStep !== 2) S.mapStep = 1;
  }

  function sidoMapHTML(c) {
    const vb = KOREA.meta.viewBox;
    let leaders = '', paths = '', labels = '';
    for (const s of SIDO_LIST) {
      const n = c.sido.get(s.name) || 0;
      const pos = SIDO_LABEL_POS[s.code] || s.anchor;
      const on = S.mapSido === s.name;
      if (Math.hypot(pos[0] - s.anchor[0], pos[1] - s.anchor[1]) > 22) {
        leaders += `<line class="d-leader" x1="${s.anchor[0]}" y1="${s.anchor[1]}" x2="${pos[0]}" y2="${pos[1]}"></line>`;
      }
      paths += `<path class="d-region d-sido-region ${regionLevel(n)}${on ? ' on' : ''}" data-act="map-sido-pick" data-sido="${esc(s.name)}" d="${s.path}"><title>${esc(s.name)} · 기록 ${n}개</title></path>`;
      labels += `<button type="button" class="d-sido-label ${regionLevel(n)}${n ? ' has' : ''}${on ? ' on' : ''}" data-act="map-sido-pick" data-sido="${esc(s.name)}" style="left:${pct(pos[0], vb[2])}%;top:${pct(pos[1], vb[3])}%" aria-label="${esc(s.name)} 기록 ${n}개 보기" aria-pressed="${on}"><span class="nm">${esc(s.short)}</span>${n ? `<span class="badge">${n}</span>` : ''}</button>`;
    }
    return `<div class="d-mapstage d-mapstage-sido" id="sido-stage" data-vb="${vb.join(',')}" style="${stageStyle(vb)}">
        <svg class="d-svg" id="sido-map" viewBox="${vb.join(' ')}" role="img" aria-label="대한민국 시·도 지도">${leaders}${paths}</svg>
        <div class="d-maplabels" id="sido-labels">${labels}</div>
      </div>`;
  }

  function detailMapCardHTML(c) {
    const sidoName = S.mapSido;
    const d = sidoDetail(sidoName);
    const vb = d.viewBox;
    const visited = d.sigungu.filter(g => (c.sigungu.get(sidoName + '|' + g.name) || 0) > 0).length;
    const sidoMem = c.sido.get(sidoName) || 0;
    let paths = '';
    for (const g of d.sigungu) {
      if (!g.path) continue;
      const n = c.sigungu.get(sidoName + '|' + g.name) || 0;
      const on = S.mapSigungu === g.name;
      paths += `<path class="d-region d-sigungu-region ${regionLevel(n)}${on ? ' on' : ''}" data-act="map-sigungu-pick" data-sido="${esc(sidoName)}" data-sigungu="${esc(g.name)}" d="${g.path}"><title>${esc(g.name)} · 기록 ${n}개</title></path>`;
    }
    const insets = d.insets.map(ins => {
      const w = Math.max(66, Math.round(ins.width * 0.78));
      const pieces = ins.pieces.map(pc => {
        const n = c.sigungu.get(sidoName + '|' + pc.name) || 0;
        const on = S.mapSigungu === pc.name;
        return `<path class="d-region d-sigungu-region ${regionLevel(n)}${on ? ' on' : ''}" data-act="map-sigungu-pick" data-sido="${esc(sidoName)}" data-sigungu="${esc(pc.name)}" d="${pc.path}"><title>${esc(pc.name)} · 기록 ${n}개</title></path>`;
      }).join('');
      return `<div class="d-inset" style="width:${w}px"><div class="d-inset-title">${esc(ins.label)}</div><svg viewBox="0 0 ${ins.width} ${ins.height}" style="width:${Math.round(w * 0.86)}px;aspect-ratio:${ins.width} / ${ins.height}" role="img" aria-label="${esc(ins.label)}">${pieces}</svg></div>`;
    }).join('');
    return `<div class="d-mapstep" id="map-step-2" data-step="2">
      <div class="d-step2bar d-mapcard-wide" id="map-step2-bar">
        <button type="button" class="d-backbtn" data-act="map-back" id="map-back-btn">← 전국 시·도로 돌아가기</button>
        <div class="d-step2title"><h3 id="map-step2-sido"><span class="d-step-pill">2단계</span> 📍 ${esc(sidoName)}</h3><small>${d.sigungu.length}개 시·군·구 · 다녀온 곳 ${visited}곳 · 기록 ${sidoMem}개</small></div>
        <select class="select d-map-select" id="map-sigungu-sel" data-change="map-sigungu" aria-label="시·군·구 선택">
          <option value="">시·군·구 선택</option>
          ${d.sigungu.map(g => `<option value="${esc(g.name)}" ${S.mapSigungu === g.name ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}
        </select>
      </div>
      <section class="d-mapcard d-mapcard-wide" id="map-card-detail">
        <div class="d-mapstage d-mapstage-detail" id="detail-stage" data-vb="${vb.join(',')}" data-sido="${esc(sidoName)}" style="${stageStyle(vb)}">
          <svg class="d-svg" id="detail-map" viewBox="${vb.join(' ')}" role="img" aria-label="${esc(sidoName)} 시·군·구 지도">${paths}</svg>
          <div class="d-maplabels" id="detail-labels"></div>
          ${insets}
        </div>
        <div class="d-maplegend">색이 진할수록 기록이 많아요 · 이름이 가려진 작은 지역은 탭해 보세요</div>
      </section>
      ${regionPanelHTML(c)}
    </div>`;
  }

  function regionPanelHTML(c) {
    const sidoName = S.mapSido, sg = S.mapSigungu;
    const list = S.data.memories.filter(m => m.sido === sidoName && (!sg || m.sigungu === sg)).sort(byDateDesc);
    const where = sg || sidoName;
    const full = sg ? `${sidoName} ${sg}` : sidoName;
    return `<section class="d-regionpanel" id="map-region-panel">
        <div class="d-sec-head d-regionpanel-head">
          <div class="d-regionpanel-title"><h2 id="map-region-title">📍 ${esc(full)}</h2><span class="sub" id="map-region-count">${list.length ? `기록 ${list.length}개` : '아직 기록 없음'}</span></div>
          <button type="button" class="btn btn-primary btn-sm" data-act="map-region-add" id="map-region-add-btn">＋ ${esc(where)} 기록하기</button>
        </div>
        <div id="map-region-list">${list.length ? list.map(memoryCardHTML).join('') : `<div class="card"><div class="empty" style="padding:24px 14px"><span class="big">💝</span>${esc(full)}에 아직 남긴 기록이 없어요</div></div>`}</div>
      </section>`;
  }

  function overseasPanelHTML() {
    const list = S.data.memories.filter(m => m.sido === OVERSEAS).sort(byDateDesc);
    return `<div class="d-mapcard-head">
        <div class="d-mapcard-title"><h3>✈️ 해외여행 기록</h3><small>다녀온 해외 ${list.length}곳</small></div>
        <button type="button" class="btn btn-primary btn-sm" data-act="map-overseas-add" id="map-overseas-add-btn">＋ 해외 기록하기</button>
      </div>
      <div id="map-overseas-list">${list.length ? list.map(memoryCardHTML).join('') : `<div class="card"><div class="empty" style="padding:26px 14px"><span class="big">✈️</span>아직 남긴 해외 기록이 없어요</div></div>`}</div>`;
  }

  function mapStatsHTML(c) {
    const isOv = S.mapSido === OVERSEAS;
    return `<div class="d-mapstats" id="map-stats">
        <div class="d-mapstat" id="map-stat-sido">다녀온 시·도 <b>${c.visitedSido}</b> / 16</div>
        <div class="d-mapstat" id="map-stat-sigungu">다녀온 시·군·구 <b>${c.visitedSigungu}</b>곳</div>
        <div class="d-mapstat" id="map-stat-overseas">해외 <b>${c.overseas}</b>곳</div>
        <button type="button" class="d-overseas-chip${isOv ? ' on' : ''}" data-act="map-overseas" id="map-overseas-chip" aria-pressed="${isOv}">✈️ 해외</button>
      </div>`;
  }

  function mapStep1HTML(c) {
    const isOv = S.mapSido === OVERSEAS;
    const sel = !isOv && S.mapSido && SIDO_SET.has(S.mapSido) ? S.mapSido : null;
    const d = sel ? sidoDetail(sel) : null;
    const visitedSg = sel && d ? d.sigungu.filter(g => (c.sigungu.get(sel + '|' + g.name) || 0) > 0).length : 0;
    const memCount = sel ? (c.sido.get(sel) || 0) : 0;
    const info = sel
      ? `<div class="d-stepinfo" id="map-step1-info"><b id="map-step1-sido">📍 ${esc(sel)}</b><span id="map-step1-sub">다녀온 시·군·구 ${visitedSg}곳 · 기록 ${memCount}개</span></div>`
      : `<div class="d-stepinfo is-empty" id="map-step1-info"><b id="map-step1-sido">시·도를 선택하세요</b><span id="map-step1-sub">지도에서 시·도를 누르거나 드롭다운에서 고르면 시·군·구 지도로 이어져요</span></div>`;
    return `<div class="d-mapstep" id="map-step-1" data-step="1">
        <section class="d-mapcard d-mapcard-wide" id="map-card-sido">
          <div class="d-mapcard-head">
            <div class="d-mapcard-title"><h3><span class="d-step-pill">1단계</span> 전국 시·도 선택</h3><small>시·도를 누르거나 드롭다운에서 고르세요</small></div>
            <select class="select d-map-select" id="map-sido-sel" data-change="map-sido" aria-label="시·도 선택">
              <option value="" ${sel ? '' : 'selected'}>시·도 선택</option>
              ${SIDO_LIST.map(s => `<option value="${esc(s.name)}" ${sel === s.name ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
            </select>
          </div>
          ${sidoMapHTML(c)}
          <div class="d-maplegend"><span class="d-lg"><i class="d-sw lv0"></i>안 가본 곳</span><span class="d-lg"><i class="d-sw lv1"></i>1</span><span class="d-lg"><i class="d-sw lv3"></i>2~4</span><span class="d-lg"><i class="d-sw lv4"></i>5+</span></div>
        </section>
        ${isOv ? `<section class="d-mapcard d-mapcard-wide" id="map-card-overseas">${overseasPanelHTML()}</section>` : `<div class="d-stepbar d-mapcard-wide" id="map-step1-bar">
          ${info}
          <button type="button" class="d-nextbtn" data-act="map-next" id="map-next-btn"${sel ? '' : ' disabled'} aria-disabled="${sel ? 'false' : 'true'}">${sel ? `다음 · ${esc(sel)} 시·군·구 보기 →` : '다음 · 시·도 선택 →'}</button>
        </div>`}
      </div>`;
  }

  function mapViewHTML() {
    ensureMapSelection();
    const c = mapCounts();
    const step = (S.mapStep === 2 && S.mapSido && S.mapSido !== OVERSEAS && SIDO_SET.has(S.mapSido)) ? 2 : 1;
    return `<div class="d-mapview" id="d-mapview" data-step="${step}">
        ${mapStatsHTML(c)}
        ${step === 2 ? detailMapCardHTML(c) : mapStep1HTML(c)}
      </div>`;
  }

  function scrollToMap() {
    const el = $('#d-mapview');
    if (el && el.scrollIntoView) { try { el.scrollIntoView({ block: 'start' }); } catch (e) { el.scrollIntoView(); } }
  }

  /* ── 지도 2단계 흐름 부드러운 자동 스크롤 ─────────────────────────
     상단 고정 헤더(.d-top)와 모바일 하단 바(.d-bottom) 높이를 빼고 "실제로 보이는 영역"을 계산해
     이미 보이면 가만히 두고(과한 움직임 방지), 가려졌을 때만 최소한으로 부드럽게 스크롤한다. */
  function mapViewportMetrics() {
    const topBar = $('.d-top');
    const bottomBar = $('.d-bottom');
    const tb = topBar ? topBar.getBoundingClientRect() : null;
    const bb = bottomBar ? bottomBar.getBoundingClientRect() : null;
    const topH = tb && tb.height > 0 ? Math.max(0, tb.bottom) : 0;
    const bottomH = bb && bb.height > 0 ? Math.max(0, window.innerHeight - bb.top) : 0;
    return { top: topH, bottom: bottomH, vh: window.innerHeight };
  }
  function smoothScrollToY(y) {
    const target = Math.max(0, Math.round(y));
    if (Math.abs(target - window.scrollY) < 2) return;
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!reduce && 'scrollBehavior' in document.documentElement.style) {
      window.scrollTo({ top: target, behavior: 'smooth' });
    } else {
      window.scrollTo(0, target);
    }
  }
  /* 요소 상단을 고정 헤더 바로 아래(여유 gap)에 오도록 부드럽게 스크롤 */
  function scrollElTop(el, gap) {
    if (!el) return;
    const m = mapViewportMetrics();
    smoothScrollToY(window.scrollY + el.getBoundingClientRect().top - m.top - (gap == null ? 10 : gap));
  }
  /* 요소가 보이는 영역 안에 이미 다 들어와 있으면 가만히 두고, 가려진 만큼만 최소로 부드럽게 보여 줌 */
  function revealElIfClipped(el, opts) {
    if (!el) return;
    opts = opts || {};
    const gapTop = opts.gapTop == null ? 10 : opts.gapTop;
    const gapBottom = opts.gapBottom == null ? 12 : opts.gapBottom;
    const m = mapViewportMetrics();
    const viewTop = m.top + gapTop;
    const viewBottom = m.vh - m.bottom - gapBottom;
    const r = el.getBoundingClientRect();
    if (!r.height || !r.width) return;
    if (r.top >= viewTop && r.bottom <= viewBottom) return; // 이미 잘 보임 → 이동 없음
    if (r.height >= viewBottom - viewTop) { smoothScrollToY(window.scrollY + r.top - viewTop); return; } // 요소가 화면보다 큼 → 위쪽 맞춤
    if (r.top < viewTop) smoothScrollToY(window.scrollY + r.top - viewTop);     // 위로 가려짐
    else smoothScrollToY(window.scrollY + r.bottom - viewBottom);               // 아래로 가려짐
  }
  /* Step 1 시·도 선택 후: 선택 요약 + 「다음」 버튼 바(#map-step1-bar)가 화면에 보이게 */
  function revealStep1Bar() { revealElIfClipped($('#map-step1-bar'), { gapTop: 10, gapBottom: 14 }); }
  /* Step 2 시·군·구 선택 후: 지역 패널이 화면 아래로 가려져 있을 때만 머리 + 목록 일부가 살짝 보이게 최소 스크롤(지도를 과하게 밀지 않음) */
  function peekRegionPanel() {
    const panel = $('#map-region-panel');
    if (!panel) return;
    const head = panel.querySelector('.d-regionpanel-head') || panel;
    const m = mapViewportMetrics();
    const viewTop = m.top + 12;
    const viewBottom = m.vh - m.bottom - 12;
    const r = head.getBoundingClientRect();
    if (!r.height || !r.width) return;
    if (r.bottom <= viewBottom) return; // 머리가 이미 다 보임
    if (r.top < viewTop) return;        // 이미 위로 지나갔으면 건드리지 않음
    const peek = 72;                    // 머리 아래 목록 첫 줄이 살짝 보일 만큼만
    const delta = r.bottom - (viewBottom - peek);
    if (delta > 0) smoothScrollToY(window.scrollY + delta);
  }

  function scheduleDetailLabels() {
    const run = () => { try { layoutDetailLabels(); } catch (e) { } };
    if (window.requestAnimationFrame) requestAnimationFrame(run); else setTimeout(run, 16);
    setTimeout(run, 80);
  }

  /* 상세 지도 라벨 자동 배치 — 큰 지역부터 겹치지 않게 놓고, 안 들어가는 작은 지역은 선택 시에만 표시 */
  function layoutDetailLabels() {
    const stage = $('#detail-stage'); const cont = $('#detail-labels');
    if (!stage || !cont) return;
    const sidoName = stage.dataset.sido;
    const d = sidoDetail(sidoName); if (!d) return;
    const vb = d.viewBox;
    const w = stage.clientWidth, h = stage.clientHeight;
    if (!w || !h) return;
    const c = mapCounts();
    const sel = S.mapSigungu;
    cont.innerHTML = '';
    const items = d.sigungu.slice().sort((a, b) => ((b.name === sel) - (a.name === sel)) || (b.area - a.area));
    const placed = [];
    const collides = r => placed.some(p => !(r.x + r.w < p.x - 1 || p.x + p.w < r.x - 1 || r.y + r.h < p.y - 1 || p.y + p.h < r.y - 1));
    for (const g of items) {
      if (!g.path) continue; // 섬 inset 전용 지역(울릉군 등)은 inset 에서 선택
      const n = c.sigungu.get(sidoName + '|' + g.name) || 0;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'd-maplabel' + (g.name === sel ? ' on' : '');
      b.dataset.act = 'map-sigungu-pick'; b.dataset.sido = sidoName; b.dataset.sigungu = g.name;
      b.tabIndex = -1;
      b.innerHTML = `<span>${esc(g.label)}</span>${n ? `<span class="badge">${n}</span>` : ''}`;
      b.style.left = '0px'; b.style.top = '0px'; b.style.visibility = 'hidden';
      cont.appendChild(b);
      const bw = b.offsetWidth, bh = b.offsetHeight;
      const px = (g.anchor[0] - vb[0]) / vb[2] * w, py = (g.anchor[1] - vb[1]) / vb[3] * h;
      const r = { x: px - bw / 2, y: py - bh / 2, w: bw, h: bh };
      const inside = r.x >= 1 && r.y >= 1 && r.x + r.w <= w - 1 && r.y + r.h <= h - 1;
      const isSel = g.name === sel;
      if (isSel || (inside && !collides(r))) {
        b.style.left = px + 'px'; b.style.top = py + 'px'; b.style.visibility = 'visible';
        placed.push(r);
      } else {
        b.remove();
      }
    }
  }

  let mapResizeTimer = null;
  window.addEventListener('resize', () => {
    if (S.tab !== 'memories' || S.memView !== 'map') return;
    clearTimeout(mapResizeTimer);
    mapResizeTimer = setTimeout(() => { try { layoutDetailLabels(); } catch (e) { } }, 120);
  });

  function memoriesHTML() {
    const memories = S.data.memories;
    const photoCount = sum(memories.map(m => (m.photos || []).length));
    const linkedTotal = sum(memories.map(m => m.expense_total));
    const tags = memoryTags();
    const months = memoryMonths();
    const list = filteredMemories();
    const isMap = S.memView === 'map';

    const toggleHTML = `<div class="d-viewtoggle" role="group" aria-label="기록 보기 방식">
        <button type="button" class="${!isMap ? 'on' : ''}" data-act="mem-view" data-val="timeline" id="mem-view-timeline" aria-pressed="${!isMap}">타임라인</button>
        <button type="button" class="${isMap ? 'on' : ''}" data-act="mem-view" data-val="map" id="mem-view-map" aria-pressed="${isMap}">🗺️ 전국 지도</button>
      </div>`;

    let body;
    if (!memories.length && !isMap) {
      body = `<div class="card"><div class="empty" style="padding:46px 16px">
          <span class="big">💝</span>아직 남긴 기록이 없어요
          <div style="margin-top:4px;font-size:12.5px">여행·데이트를 사진과 함께 남겨 보세요</div>
          <div class="d-empty-btns">
            <button class="btn btn-primary" data-act="mem-add" id="btn-mem-add-empty">+ 첫 기록 추가</button>
            <button class="btn" data-act="mem-view" data-val="map" id="btn-mem-map-empty">🗺️ 전국 지도에서 기록하기</button>
          </div>
        </div></div>`;
    } else {
      const filterHTML = (!isMap && memories.length) ? `<section class="card d-filter" id="mem-filter">
        <div class="d-filter-row">
          <div class="d-search"><input id="mem-search" type="search" data-input="mem-search" placeholder="기록 검색" value="${esc(S.memQuery)}" autocomplete="off" aria-label="기록 검색"></div>
          <select class="select" data-change="mem-month" id="mem-month-sel" aria-label="월 필터">
            <option value="all" ${S.memMonth === 'all' ? 'selected' : ''}>전체 달</option>
            ${months.map(mm => `<option value="${mm}" ${S.memMonth === mm ? 'selected' : ''}>${monthLabel(mm)}</option>`).join('')}
          </select>
        </div>
        ${tags.length ? `<div class="chips" role="group" aria-label="태그 필터">
          <button class="chip ${S.memTag === 'all' ? 'on' : ''}" data-act="set-tag" data-val="all">전체</button>
          ${tags.map(t => `<button class="chip ${S.memTag === t ? 'on' : ''}" data-act="set-tag" data-val="${esc(t)}">${esc(t)}</button>`).join('')}
        </div>` : ''}
      </section>` : '';
      body = `
      <div class="d-sec-head">
        <h2>${isMap ? '전국 지도' : '기록 타임라인'}</h2>
        <div class="d-head-actions">
          ${toggleHTML}
          <button class="btn btn-primary btn-sm" data-act="mem-add" id="btn-mem-add">+ 기록 추가</button>
        </div>
      </div>
      ${filterHTML}
      ${isMap ? mapViewHTML() : `<div id="mem-timeline">${timelineHTML(list)}</div>`}`;
    }
    return `<section class="d-hero">
        <div class="hero-label">함께한 순간 기록</div>
        <div class="hero-value">${memories.length}개</div>
        <div class="hero-sub">사진 ${photoCount}장 · 연결된 지출 ${won(linkedTotal)}</div>
      </section>${body}`;
  }

  /* ═══════════════ ledger tab ═══════════════ */
  function ledgerTxRowHTML(t) {
    const isOut = isSpendKind(t.kind);
    const isIn = t.kind === 'income' || t.kind === 'transfer_in';
    const sign = isOut ? '−' : isIn ? '+' : '';
    const kindTxt = kindLabel(t.kind);
    const ico = t.category_icon || (t.kind === 'transfer_in' ? '💌' : t.kind === 'transfer_out' ? '↗️' : t.kind === 'income' ? '💰' : t.kind === 'transfer' ? '🔁' : '❓');
    const mem = t.memory_id ? S.data.memories.find(m => m.id === t.memory_id) : null;
    let side = '';
    if (!t.canceled) {
      if (mem) {
        side = `<span class="d-linked-wrap"><button class="d-linked-chip" data-act="mem-open" data-id="${mem.id}" title="연결된 기록 열기">💝 ${esc(mem.title)}</button><button class="d-unlink" data-act="tx-unlink" data-id="${t.id}" aria-label="연결 해제">해제</button></span>`;
      } else {
        side = `<button class="d-link-btn" data-act="tx-link-open" data-id="${t.id}">기록에 연결</button>`;
      }
    }
    return `<div class="d-tx-row ${t.canceled ? 'canceled' : ''}" data-tx-row="${t.id}">
      <span class="tx-ico" style="background:${hexToSoft(t.category_color || '#8b95a1')}">${ico}</span>
      <div class="tx-main">
        <div class="tx-name">${esc(t.merchant || '(' + kindTxt + ')')}${t.canceled ? ' <span class="mini-badge">취소</span>' : ''}</div>
        <div class="tx-sub">${esc(t.category_name || kindTxt)}</div>
      </div>
      <div class="d-tx-side">
        <span class="tx-amt ${isOut ? 'expense' : isIn ? 'income' : 'transfer'}">${sign}${won(t.amount)}</span>
        ${side}
      </div>
    </div>`;
  }

  function ledgerHTML() {
    const accounts = S.data.accounts, txs = S.data.transactions;
    const bankBal = sum(accounts.filter(a => a.kind === 'bank' || a.kind === 'cash').map(a => a.balance));
    const cardBal = sum(accounts.filter(a => a.kind === 'card').map(a => a.balance));
    const months = ledgerMonths();
    const m = S.ledgerMonth;
    const mtx = txs.filter(t => dateKey(t.occurred_at).slice(0, 7) === m);
    const active = mtx.filter(t => !t.canceled);
    const spendTx = active.filter(t => isSpendKind(t.kind));
    const mExpense = sum(spendTx.map(t => t.amount));
    const mIncome = sum(active.filter(t => t.kind === 'income' || t.kind === 'transfer_in').map(t => t.amount));
    const catD = new Map();
    for (const t of spendTx) {
      const k = t.category_name || kindLabel(t.kind);
      const cur = catD.get(k) || { name: k, color: t.category_color || '#8b95a1', icon: t.category_icon || (t.kind === 'transfer_out' ? '↗️' : '❓'), amount: 0 };
      cur.amount += num(t.amount); catD.set(k, cur);
    }
    const byCat = [...catD.values()].sort((a, b) => b.amount - a.amount);
    const groups = {};
    for (const t of mtx) { const ds = dateKey(t.occurred_at); (groups[ds] = groups[ds] || []).push(t); }
    const days = Object.keys(groups).sort().reverse();

    const accountsHTML = accounts.length ? `<div class="d-acc-list">${accounts.map(a => `<div class="acc-row" style="padding:12px 0">
        <span class="acc-dot" style="background:${esc(a.color || '#ff5c7a')}"></span>
        <div class="acc-main">
          <div class="acc-name">${esc(a.name)} <span class="mini-badge">${KIND_LABEL[a.kind] || a.kind}</span></div>
          ${a.kind === 'card' && num(a.credit_limit) > 0 ? `<div class="acc-sub">한도 ${won(a.credit_limit)}${a.payment_day ? ` · 결제일 ${a.payment_day}일` : ''}</div>` : (a.payment_day ? `<div class="acc-sub">결제일 ${a.payment_day}일</div>` : '')}
        </div>
        <div class="acc-amt num">${won(a.balance)}<small>${a.kind === 'card' ? '사용금액' : '잔액'}</small></div>
      </div>`).join('')}</div>` : `<div class="empty"><span class="big">💳</span>아직 공유된 계좌·카드가 없어요</div>`;

    const catHTML = byCat.length
      ? `<div class="cat-list">${byCat.map(c => `<div class="cat-row">
          <span class="cat-ico" style="background:${hexToSoft(c.color)}">${c.icon}</span>
          <div class="cat-mid"><div class="cat-top"><span class="name">${esc(c.name)}</span><span class="pct">${mExpense ? Math.round(c.amount / mExpense * 1000) / 10 : 0}%</span></div><div class="cat-bar"><span style="width:${mExpense ? Math.max(2, Math.round(c.amount / mExpense * 100)) : 0}%;background:${esc(c.color)}"></span></div></div>
          <span class="cat-amt num">${won(c.amount)}</span>
        </div>`).join('')}</div>`
      : `<div class="empty" style="padding:18px">이 달에는 함께 쓴 내역이 없어요</div>`;

    const listHTML = days.length ? days.map(ds => {
      const daySpend = sum(groups[ds].filter(t => !t.canceled && isSpendKind(t.kind)).map(t => t.amount));
      return `<div class="tx-date-head" style="padding:12px 4px 6px"><span>${niceDate(ds)}</span>${daySpend ? `<span class="sum">−${won(daySpend)}</span>` : '<span class="sum"></span>'}</div>
        <div class="card" style="padding:2px 16px;margin-bottom:10px">${groups[ds].map(ledgerTxRowHTML).join('')}</div>`;
    }).join('') : `<div class="card"><div class="empty" style="padding:28px">이 달에는 함께 쓴 내역이 없어요</div></div>`;

    return `<section class="d-hero">
        <div class="hero-label">함께 쓰는 잔액</div>
        <div class="hero-value num">${won(bankBal)}</div>
        <div class="hero-sub">${monthLabel(m)} 함께 쓴 금액 ${won(mExpense)} · 들어온 금액 ${won(mIncome)}</div>
        ${cardBal ? `<div class="hero-row"><div>공유 카드 사용금액<b>${won(cardBal)}</b></div></div>` : ''}
      </section>
      <section class="card" style="padding:16px 18px 6px">
        <div class="card-head"><h3 class="card-title">공유 계좌·카드</h3><span class="card-more">${accounts.length}개</span></div>
        ${accountsHTML}
      </section>
      <section class="card" style="margin-top:14px">
        <div class="card-head">
          <h3 class="card-title">${monthLabel(m)} 지출</h3>
          ${months.length ? `<select class="select" style="height:36px;width:auto;border-radius:10px;font-size:13px" data-change="ledger-month" id="ledger-month-sel" aria-label="월 선택">${months.map(mm => `<option value="${mm}" ${mm === m ? 'selected' : ''}>${monthLabel(mm)}</option>`).join('')}</select>` : ''}
        </div>
        <div class="d-month-sum">
          <div><span>함께 쓴 금액</span><b>${won(mExpense)}</b></div>
          <div><span>들어온 금액</span><b class="in">${won(mIncome)}</b></div>
        </div>
        ${catHTML}
      </section>
      <div class="d-sec-head"><h2>사용 내역</h2><span class="sub">${monthLabel(m)} · ${mtx.length}건</span></div>
      ${listHTML}`;
  }

  /* ═══════════════ modals ═══════════════ */
  function closeDraftCleanup() {
    if (S.draft) {
      for (const p of S.draft.newPhotos || []) {
        try { URL.revokeObjectURL(p.url); URL.revokeObjectURL(p.thumbUrl); } catch (e) { }
      }
    }
    S.draft = null;
  }

  function closeModal() {
    if (S.modal && S.modal.type === 'mem-edit' && S.draft && S.draft.busy) return;
    closeDraftCleanup();
    S.modal = null;
    renderModal();
  }

  function renderModal() {
    const root = $('#modal-root'); if (!root) return;
    let html = '';
    if (S.modal) {
      if (S.modal.type === 'mem-view') {
        const m = S.data.memories.find(x => x.id === S.modal.id);
        if (m) html = memViewModalHTML(m);
      } else if (S.modal.type === 'mem-edit') {
        html = memEditModalHTML();
      } else if (S.modal.type === 'tx-link') {
        html = txLinkModalHTML();
      }
    }
    root.innerHTML = html;
    document.body.style.overflow = html ? 'hidden' : '';
    if (html) hydratePhotos(root);
  }

  function txExpenseRowHTML(t) {
    const isOut = isSpendKind(t.kind);
    const kindTxt = kindLabel(t.kind);
    const ds = dateKey(t.occurred_at);
    return `<div class="d-exp-row ${t.canceled ? 'canceled' : ''}">
      <span class="d-exp-date">${Number(ds.slice(5, 7))}/${Number(ds.slice(8, 10))}</span>
      <span class="tx-ico" style="width:30px;height:30px;font-size:14px;border-radius:9px;flex:none;background:${hexToSoft(t.category_color || '#8b95a1')}">${t.category_icon || (isOut ? '💸' : '💰')}</span>
      <div class="d-exp-main"><div class="d-exp-name">${esc(t.merchant || '(' + kindTxt + ')')}${t.canceled ? ' <span class="mini-badge">취소</span>' : ''}</div><div class="d-exp-cat">${esc(t.category_name || kindTxt)}</div></div>
      <span class="d-exp-amt">${isOut ? '−' : ''}${won(t.amount)}</span>
    </div>`;
  }

  function memViewModalHTML(m) {
    const photos = m.photos || [];
    const idx = Math.max(0, Math.min(S.modal.photoIdx || 0, photos.length - 1));
    const cur = photos[idx];
    const linked = linkedTxFor(m.id);
    // 컴팩트 갤러리 — 상단 왼쪽 사진(클릭 시 라이트박스) + 오른쪽 제목·기간·장소·총 지출 요약
    const gallery = cur
      ? `<div class="d-gallery has-photo">
          <img data-photo="${cur.id}" alt="${esc(m.title)} 사진 ${idx + 1}" id="gallery-main" data-act="photo-zoom" title="크게 보기">
          ${photos.length > 1 ? `<button class="nav prev" data-act="photo-prev" aria-label="이전 사진">‹</button><button class="nav next" data-act="photo-next" aria-label="다음 사진">›</button><span class="counter">${idx + 1} / ${photos.length}</span>` : ''}
        </div>`
      : `<div class="d-gallery"><span class="ph">${tagEmoji(m.tag)}</span></div>`;
    const thumbs = photos.length > 1
      ? `<div class="d-thumbs">${photos.map((p, i) => `<button class="d-thumb ${i === idx ? 'on' : ''}" data-act="photo-pick" data-idx="${i}" aria-label="사진 ${i + 1}"><img data-photo="${p.id}" data-thumb="1" alt=""></button>`).join('')}</div>`
      : '';
    const zoom = !!(S.modal.zoom && cur)
      ? `<div class="d-lightbox" id="photo-lightbox" data-act="photo-zoom-close" role="dialog" aria-label="사진 크게 보기">
          <button class="lb-close" data-act="photo-zoom-close" aria-label="크게 보기 닫기">✕</button>
          <div class="lb-stage" data-act="noop"><img data-photo="${cur.id}" alt="${esc(m.title)} 사진 ${idx + 1} 크게 보기" id="lightbox-img"></div>
          ${photos.length > 1 ? `<button class="lb-nav prev" data-act="photo-prev" aria-label="이전 사진">‹</button><button class="lb-nav next" data-act="photo-next" aria-label="다음 사진">›</button><span class="lb-counter">${idx + 1} / ${photos.length}</span>` : ''}
        </div>`
      : '';

    const chips = [
      m.tag ? `<span class="chip tag">${esc(m.tag)}</span>` : '',
      m.author_label ? `<span class="chip author">✍️ ${esc(m.author_label)}</span>` : '',
    ].filter(Boolean).join('');

    const linkedHTML = linked.length
      ? linked.map(txExpenseRowHTML).join('') + `<div class="d-total-row"><span>총 지출</span><b>${won(m.expense_total)}</b></div>`
      : `<div class="d-hint" style="margin-top:0">연결된 데이트통장 지출이 없어요. <b>수정</b>에서 지출 내역을 연결할 수 있어요.</div>`;

    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal wide" id="mem-view-modal" role="dialog" aria-label="${esc(m.title)}">
      <div class="modal-head"><h3 class="modal-title">${esc(m.title)}</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button></div>
      <div class="modal-body">
        <div class="d-view-hero">
          <div class="d-view-photo">${gallery}${thumbs}</div>
          <div class="d-view-info">
            <div class="d-view-title">${esc(m.title)}</div>
            <div class="d-view-meta">${chips}<span>${esc(rangeLabel(m))}</span>${regionLine(m) ? `<span>📍 ${esc(regionLine(m))}</span>` : ''}${regionLabel(m) ? `<button type="button" class="d-view-mapbtn" data-act="mem-show-map" data-id="${m.id}" id="mem-show-map-btn">🗺️ 지도에서 보기</button>` : ''}</div>
            <div class="d-view-summary"><span>💳 연결된 지출 ${linked.length ? linked.length + '건' : '없음'}</span><b>${won(m.expense_total)}</b></div>
          </div>
        </div>
        ${m.memo ? `<div class="d-view-memo">${esc(m.memo)}</div>` : ''}
        <div class="d-sub-sec">
          <div class="d-sub-head"><h4>연결된 지출</h4><span class="sum">${linked.length ? linked.length + '건 · ' : ''}<b>${won(m.expense_total)}</b></span></div>
          ${linkedHTML}
        </div>
        <div class="modal-foot" style="margin-top:16px">
          <button class="btn btn-danger" data-act="mem-delete" data-id="${m.id}">삭제</button>
          <span class="spacer"></span>
          <button class="btn" data-act="modal-close">닫기</button>
          <button class="btn btn-primary" data-act="mem-edit" data-id="${m.id}">수정</button>
        </div>
      </div>
    </div></div>${zoom}`;
  }

  function editableTxList() {
    // 데이트통장(공유 계좌·카드)에 잡힌 취소되지 않은 거래 — picker 용
    return S.data.transactions.filter(t => !t.canceled)
      .slice()
      .sort((a, b) => String(b.occurred_at).localeCompare(String(a.occurred_at)));
  }

  function memEditModalHTML() {
    const d = S.draft;
    if (!d) return '';
    const isNew = !d.id;
    const allTx = editableTxList();
    const memTitleById = Object.fromEntries(S.data.memories.map(m => [m.id, m.title]));
    const visibleExisting = d.existingPhotos.filter(p => !d.removedPhotoIds.has(p.id));
    const photoCount = visibleExisting.length + d.newPhotos.length;
    const selSpend = allTx.filter(t => d.linkedTxIds.has(t.id) && isSpendKind(t.kind));
    const selSum = sum(selSpend.map(t => num(t.amount)));

    const txListHTML = allTx.length ? `<div class="d-tx-pick" id="d-tx-pick">${allTx.map(t => {
      const other = t.memory_id && t.memory_id !== d.id ? memTitleById[t.memory_id] : null;
      const isOut = isSpendKind(t.kind);
      const ds = dateKey(t.occurred_at);
      return `<label class="d-tx-check"><input type="checkbox" data-change="mem-tx" value="${t.id}" ${d.linkedTxIds.has(t.id) ? 'checked' : ''} ${d.busy ? 'disabled' : ''}>
        <span class="n"><b>${esc(t.merchant || '(' + kindLabel(t.kind) + ')')}</b><small>${Number(ds.slice(5, 7))}월 ${Number(ds.slice(8, 10))}일 · ${esc(t.category_name || kindLabel(t.kind))}${other ? ' · 다른 기록: ' + esc(other) : ''}</small></span>
        <span class="a">${isOut ? '−' : ''}${won(t.amount)}</span></label>`;
    }).join('')}</div>` : `<div class="d-hint">연결할 데이트통장 지출 내역이 없어요.</div>`;

    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal wide" id="mem-edit-modal" role="dialog" aria-label="${isNew ? '새 기록' : '기록 수정'}">
      <div class="modal-head"><h3 class="modal-title">${isNew ? '새 기록' : '기록 수정'}</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기" ${d.busy ? 'disabled' : ''}>✕</button></div>
      <div class="modal-body">
        <div class="field"><label for="mem-title">제목</label><input class="input" id="mem-title" data-input="title" maxlength="200" placeholder="예: 강화도 1박 2일" value="${esc(d.title)}" ${d.busy ? 'disabled' : ''}></div>
        <div class="field-row">
          <div class="field"><label for="mem-start">시작일</label><input class="input" id="mem-start" type="date" data-input="start_date" value="${esc(d.start_date || '')}" ${d.busy ? 'disabled' : ''}></div>
          <div class="field"><label for="mem-end">종료일 (여러 날이면)</label><input class="input" id="mem-end" type="date" data-input="end_date" value="${esc(d.end_date || '')}" ${d.busy ? 'disabled' : ''}></div>
        </div>
        <div class="field-row">
          <div class="field"><label for="mem-sido">시·도</label>
            <select class="select" id="mem-sido" data-change="draft-sido" ${d.busy ? 'disabled' : ''}>
              <option value="" ${!d.sido ? 'selected' : ''}>선택 안 함</option>
              ${SIDO_NAMES.map(sn => `<option value="${esc(sn)}" ${d.sido === sn ? 'selected' : ''}>${esc(sn)}</option>`).join('')}
              <option value="해외" ${d.sido === OVERSEAS ? 'selected' : ''}>✈️ 해외</option>
            </select>
          </div>
          <div class="field">
            ${d.sido === OVERSEAS
              ? `<label for="mem-sigungu-text">국가·도시</label><input class="input" id="mem-sigungu-text" data-input="sigungu" maxlength="100" placeholder="예: 프랑스 파리" value="${esc(d.sigungu)}" ${d.busy ? 'disabled' : ''}>`
              : `<label for="mem-sigungu">시·군·구</label>
                <select class="select" id="mem-sigungu" data-change="draft-sigungu" ${(!d.sido || d.busy) ? 'disabled' : ''}>
                  <option value="" ${!d.sigungu ? 'selected' : ''}>${d.sido ? '선택 안 함' : '시·도를 먼저 선택'}</option>
                  ${sigunguNamesOf(d.sido).map(gn => `<option value="${esc(gn)}" ${d.sigungu === gn ? 'selected' : ''}>${esc(gn)}</option>`).join('')}
                </select>`}
          </div>
        </div>
        <div class="field">
          <label for="mem-location">세부 장소명</label>
          <input class="input" id="mem-location" data-input="location" maxlength="200" placeholder="예: 강화 877 스테이 · 을지로 콘부" value="${esc(d.location)}" ${d.busy ? 'disabled' : ''}>
          <div class="d-hint">시·도·시·군·구는 지도 색칠에 쓰이고, 세부 장소명은 카드에 함께 보여요.</div>
        </div>
        <div class="field-row">
          <div class="field"><label for="mem-tag">태그</label><input class="input" id="mem-tag" data-input="tag" list="mem-tag-list" maxlength="40" placeholder="여행 · 데이트" value="${esc(d.tag)}" ${d.busy ? 'disabled' : ''}>
            <datalist id="mem-tag-list"><option value="여행"></option><option value="데이트"></option><option value="기념일"></option><option value="생일"></option><option value="맛집"></option><option value="카페"></option></datalist>
          </div>
          <div class="field"><label>작성자</label>
            <div class="chips" id="author-chips">
              ${['승민', '교영'].map(a => `<button type="button" class="chip ${d.author_label === a ? 'on' : ''}" data-act="pick-author" data-val="${a}" ${d.busy ? 'disabled' : ''}>${a}</button>`).join('')}
            </div>
          </div>
        </div>
        <div class="field"><label for="mem-memo">메모</label><textarea class="input" id="mem-memo" data-input="memo" rows="4" maxlength="5000" placeholder="둘만의 기억을 적어 보세요" ${d.busy ? 'disabled' : ''}>${esc(d.memo)}</textarea></div>

        <div class="field">
          <label>사진 <span style="font-weight:600;color:var(--muted)">(${photoCount}장 · 최대 너비 1200px JPEG 자동 압축)</span></label>
          <div class="d-photo-grid" id="photo-grid">
            ${visibleExisting.map(p => `<div class="d-photo-item" data-photo-item="${p.id}"><img data-photo="${p.id}" data-thumb="1" alt="기존 사진"><button type="button" data-act="photo-remove-existing" data-id="${p.id}" aria-label="사진 삭제" ${d.busy ? 'disabled' : ''}>✕</button></div>`).join('')}
            ${d.newPhotos.map((p, i) => `<div class="d-photo-item" data-new-photo="${i}"><img src="${p.thumbUrl}" alt="새 사진 ${i + 1}"><button type="button" data-act="photo-remove-new" data-idx="${i}" aria-label="사진 삭제" ${d.busy ? 'disabled' : ''}>✕</button></div>`).join('')}
            <label class="d-add-photo"><input type="file" id="mem-photo-input" accept="image/*" multiple data-change="mem-photos" ${d.busy ? 'disabled' : ''}><span>＋ 사진 추가</span></label>
          </div>
          ${d.compressing ? `<div class="d-progress">사진 처리 중…</div>` : ''}
          ${d.progress ? `<div class="d-progress">${esc(d.progress)}</div>` : ''}
        </div>

        <div class="field">
          <label>지출 내역 연결 <span id="tx-link-summary" style="font-weight:600;color:var(--muted)">(${d.linkedTxIds.size}건 선택 · ${won(selSum)})</span></label>
          ${txListHTML}
          <div class="d-hint">연결한 지출(지출·이체 출금)은 기록 카드와 상세에 자동 합산돼요.</div>
        </div>

        <div class="modal-foot">
          ${!isNew ? `<button class="btn btn-danger" data-act="mem-delete" data-id="${d.id}" ${d.busy ? 'disabled' : ''}>삭제</button><span class="spacer"></span>` : ''}
          <button class="btn" data-act="modal-close" ${d.busy ? 'disabled' : ''}>취소</button>
          <button class="btn btn-primary" data-act="draft-save" id="draft-save-btn" ${d.busy ? 'disabled' : ''}>${d.busy ? '저장 중…' : (isNew ? '추가' : '저장')}</button>
        </div>
      </div>
    </div></div>`;
  }

  function txLinkModalHTML() {
    const t = S.data.transactions.find(x => x.id === S.modal.txId);
    if (!t) return '';
    const mems = S.data.memories.slice().sort((a, b) => {
      const da = memoryDate(a) || '', db = memoryDate(b) || '';
      if (da !== db) return db.localeCompare(da);
      return String(b.created_at || '').localeCompare(String(a.created_at || ''));
    });
    const isOut = isSpendKind(t.kind);
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal" id="tx-link-modal" style="max-width:480px" role="dialog" aria-label="기록에 연결">
      <div class="modal-head"><h3 class="modal-title">기록에 연결</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button></div>
      <div class="modal-body">
        <div class="card" style="margin-bottom:12px;padding:14px 16px;box-shadow:none;background:var(--gray);border:0">
          <div style="font-weight:800;font-size:15px">${esc(t.merchant || '(' + kindLabel(t.kind) + ')')}</div>
          <div style="font-size:12.5px;color:var(--muted);margin-top:2px">${esc(fullDateLabel(dateKey(t.occurred_at)))} · ${esc(t.category_name || kindLabel(t.kind))}</div>
          <div style="font-weight:800;margin-top:6px" class="num">${isOut ? '−' : ''}${won(t.amount)}</div>
        </div>
        ${mems.length ? mems.map(m => `<button class="d-pick-row" data-act="tx-link-pick" data-id="${m.id}" data-tx="${t.id}">
            <div class="n"><b>${esc(m.title)}</b><small>${esc(rangeLabel(m))}</small></div>
            <span class="a">${won(m.expense_total)}</span>
          </button>`).join('') + `<button class="btn btn-block" data-act="tx-link-new" data-tx="${t.id}" style="margin-top:2px">＋ 새 기록으로 만들고 연결</button>`
          : `<div class="empty" style="padding:18px 10px"><span class="big">💝</span>아직 기록이 없어요</div><button class="btn btn-primary btn-block" data-act="tx-link-new" data-tx="${t.id}">새 기록 만들기</button>`}
        <div class="modal-foot" style="margin-top:12px"><button class="btn btn-block" data-act="modal-close">취소</button></div>
      </div>
    </div></div>`;
  }

  /* ═══════════════ memory draft ═══════════════ */
  function openMemoryEdit(memId, opts) {
    const mem = memId ? S.data.memories.find(m => m.id === memId) : null;
    const linked = mem ? linkedTxFor(mem.id).filter(t => !t.canceled) : [];
    const lastAuthor = localStorage.getItem(AUTHOR_KEY);
    const o = opts || {};
    const d = {
      id: mem ? mem.id : null,
      title: mem ? mem.title : '',
      start_date: mem ? (mem.start_date || todayKST()) : todayKST(),
      end_date: mem ? (mem.end_date || '') : '',
      sido: mem ? (mem.sido || '') : (o.sido || ''),
      sigungu: mem ? (mem.sigungu || '') : (o.sigungu || ''),
      location: mem ? (mem.location || '') : (o.location || ''),
      tag: mem ? (mem.tag || '') : '',
      author_label: (mem && mem.author_label) || (lastAuthor === '교영' || lastAuthor === '승민' ? lastAuthor : '승민'),
      memo: mem ? (mem.memo || '') : '',
      existingPhotos: mem ? (mem.photos || []).slice() : [],
      removedPhotoIds: new Set(),
      newPhotos: [],
      originalLinked: new Set(linked.map(t => t.id)),
      linkedTxIds: new Set(linked.map(t => t.id)),
      busy: false, compressing: false, progress: '',
    };
    if (opts && opts.linkTxId) d.linkedTxIds.add(opts.linkTxId);
    S.draft = d;
    S.modal = { type: 'mem-edit' };
    renderModal();
    // 모달이 열린 직후 제목으로 포커스 — 이미 다른 입력란을 누르고 입력 중이면 포커스를 빼앗지 않는다
    setTimeout(() => {
      const el = $('#mem-title'); if (!el || el.disabled) return;
      const ae = document.activeElement;
      if (ae && ae !== document.body && ae.closest && ae.closest('#mem-edit-modal')) return;
      el.focus();
    }, 30);
  }

  function loadImageFile(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => resolve({ img, url });
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('read')); };
      img.src = url;
    });
  }

  function drawToJpeg(img, maxW, quality) {
    const sw = img.naturalWidth || img.width, sh = img.naturalHeight || img.height;
    if (!sw || !sh) return Promise.resolve(null);
    const scale = Math.min(1, maxW / sw);
    const w = Math.max(1, Math.round(sw * scale)), h = Math.max(1, Math.round(sh * scale));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    return new Promise(resolve => c.toBlob(b => resolve(b ? { blob: b, width: w, height: h } : null), 'image/jpeg', quality));
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => { const s = String(fr.result || ''); const i = s.indexOf(','); resolve(i >= 0 ? s.slice(i + 1) : s); };
      fr.onerror = () => reject(new Error('read'));
      fr.readAsDataURL(blob);
    });
  }

  async function addPhotoFiles(files) {
    const d = S.draft; if (!d || d.busy) return;
    const list = Array.from(files || []);
    if (!list.length) return;
    d.compressing = true; renderModal();
    let failed = 0;
    for (const file of list) {
      if (!file) continue;
      const typeOk = /^image\//.test(file.type || '') || /\.(jpe?g|png|webp)$/i.test(file.name || '');
      if (!typeOk) { failed++; continue; }
      let loaded = null;
      try { loaded = await loadImageFile(file); } catch (e) { failed++; continue; }
      try {
        const full = await drawToJpeg(loaded.img, MAX_W, Q_FULL);
        const thumb = await drawToJpeg(loaded.img, THUMB_W, Q_THUMB) || full;
        if (!full || !full.blob || full.blob.size < 32) { failed++; continue; }
        const [base64, thumbBase64] = await Promise.all([blobToBase64(full.blob), blobToBase64(thumb.blob)]);
        d.newPhotos.push({
          name: file.name, width: full.width, height: full.height, bytes: full.blob.size,
          base64, thumbBase64,
          url: URL.createObjectURL(full.blob), thumbUrl: URL.createObjectURL(thumb.blob),
        });
      } catch (e) { failed++; }
      finally { if (loaded) URL.revokeObjectURL(loaded.url); }
    }
    d.compressing = false;
    if (S.draft === d) renderModal();
    if (failed) toast(`사진 ${failed}장을 불러오지 못했어요 (지원하지 않는 형식이거나 손상된 사진)`, true);
  }

  function updateDraftTxSummary() {
    const d = S.draft; if (!d) return;
    const el = $('#tx-link-summary'); if (!el) return;
    const sel = S.data.transactions.filter(t => d.linkedTxIds.has(t.id) && isSpendKind(t.kind));
    el.textContent = `(${d.linkedTxIds.size}건 선택 · ${won(sum(sel.map(t => num(t.amount))))})`;
  }

  async function saveMemoryDraft() {
    const d = S.draft; if (!d || d.busy) return;
    const title = String(d.title || '').trim();
    if (!title) { toast('제목을 입력해 주세요', true); const el = $('#mem-title'); if (el) el.focus(); return; }
    if (d.start_date && d.end_date && d.end_date < d.start_date) { toast('종료일이 시작일보다 빨라요', true); return; }
    d.busy = true; d.progress = ''; renderModal();
    const wasNew = !d.id;
    const totalNew = d.newPhotos.length;
    try {
      const payload = {
        title,
        start_date: d.start_date || null,
        end_date: d.end_date || null,
        sido: String(d.sido || '').trim() || null,
        sigungu: String(d.sigungu || '').trim() || null,
        location: String(d.location || '').trim() || null,
        tag: String(d.tag || '').trim() || null,
        author_label: d.author_label || null,
        memo: String(d.memo || '').trim() || null,
      };
      if (d.id) payload.id = d.id;
      const r = await rpc('ledger_date_memory_save', { p_token: S.token, p_memory: payload });
      if (!r || !r.ok) throw new Error(r && r.error === 'date_range' ? '종료일이 시작일보다 빨라요' : r && r.error === 'bad_region' ? '지역을 다시 선택해 주세요' : r && r.error === 'too_long' ? '입력한 내용이 너무 길어요' : r && r.error === 'bad_location' ? '위치 좌표가 올바르지 않아요' : '기록을 저장하지 못했어요');
      d.id = r.memory.id;
      if (d.author_label) localStorage.setItem(AUTHOR_KEY, d.author_label);

      // 새 사진 업로드 (한 장씩, 실패하면 남은 사진을 들고 다시 시도)
      let up = 0;
      while (d.newPhotos.length) {
        const p = d.newPhotos[0];
        d.progress = `사진 ${up + 1}/${totalNew} 저장 중…`; renderModal();
        const rr = await rpc('ledger_date_photo_add', {
          p_token: S.token, p_memory_id: d.id, p_data: p.base64, p_thumb: p.thumbBase64,
          p_mime: 'image/jpeg', p_width: p.width, p_height: p.height,
        });
        if (!rr || !rr.ok) throw new Error(rr && rr.error === 'too_large' ? '사진 용량이 너무 커요 (한 장 4MB 이하)' : '사진을 저장하지 못했어요');
        d.existingPhotos.push(rr.photo);
        d.newPhotos.shift();
        up++;
        try { URL.revokeObjectURL(p.url); URL.revokeObjectURL(p.thumbUrl); } catch (e) { }
      }

      // 삭제 표시한 기존 사진 정리
      for (const pid of [...d.removedPhotoIds]) {
        const rr = await rpc('ledger_date_photo_delete', { p_token: S.token, p_id: pid });
        if (rr && (rr.ok || rr.error === 'not_found')) {
          d.removedPhotoIds.delete(pid);
          d.existingPhotos = d.existingPhotos.filter(p => p.id !== pid);
          dropPhotoCache([pid]);
        } else {
          throw new Error('사진을 삭제하지 못했어요');
        }
      }

      // 지출 연결 변경 반영
      for (const txId of [...d.linkedTxIds]) {
        if (d.originalLinked.has(txId)) continue;
        const rr = await rpc('ledger_date_tx_link', { p_token: S.token, p_tx_id: txId, p_memory_id: d.id });
        if (!rr || !rr.ok) throw new Error('지출 연결에 실패했어요');
      }
      for (const txId of [...d.originalLinked]) {
        if (d.linkedTxIds.has(txId)) continue;
        const rr = await rpc('ledger_date_tx_link', { p_token: S.token, p_tx_id: txId, p_memory_id: null });
        if (!rr || !rr.ok) throw new Error('지출 연결을 해제하지 못했어요');
      }

      d.busy = false;
      closeModal();
      await loadData();
      S.mapFocusMem = d.id;
      if (d.sido === OVERSEAS) {
        S.mapSidoPrev = (S.mapSido && SIDO_SET.has(S.mapSido)) ? S.mapSido : S.mapSidoPrev;
        S.mapSido = OVERSEAS; S.mapSigungu = null; S.mapStep = 1;
      } else if (d.sido && SIDO_SET.has(d.sido)) {
        S.mapSido = d.sido; S.mapSidoPrev = d.sido; S.mapStep = 2;
        S.mapSigungu = (d.sigungu && sigunguNamesOf(d.sido).includes(d.sigungu)) ? d.sigungu : null;
      }
      keepScrollRender();
      toast(wasNew ? '기록을 추가했어요' : '기록을 수정했어요');
    } catch (e) {
      if (e instanceof AuthError) { authLost(); return; }
      d.busy = false; d.progress = '';
      try { await loadData(); } catch (e2) { }
      if (S.draft === d) { render(); }
      toast(e && e.message ? e.message : '저장하지 못했어요', true);
    }
  }

  async function deleteMemory(id) {
    if (!id) return;
    if (!confirm('이 기록을 삭제할까요?\n사진과 지출 연결이 함께 해제돼요.')) return;
    const mem = S.data.memories.find(m => m.id === id);
    const r = await rpc('ledger_date_memory_delete', { p_token: S.token, p_id: id });
    if (!r || !r.ok) throw new Error('기록을 삭제하지 못했어요');
    if (mem) dropPhotoCache((mem.photos || []).map(p => p.id));
    closeDraftCleanup();
    S.modal = null; S.draft = null;
    if (S.mapFocusMem === id) S.mapFocusMem = null;
    await loadData();
    keepScrollRender();
    toast('기록을 삭제했어요');
  }

  function stepPhoto(delta) {
    if (!S.modal || S.modal.type !== 'mem-view') return;
    const m = S.data.memories.find(x => x.id === S.modal.id);
    if (!m) return;
    const n = (m.photos || []).length;
    if (n < 2) return;
    S.modal.photoIdx = ((S.modal.photoIdx || 0) + delta + n) % n;
    renderModal();
  }

  /* ═══════════════ events ═══════════════ */
  let acting = false;
  const GUARDED = new Set(['draft-save', 'mem-delete', 'tx-link-pick', 'tx-unlink', 'logout']);

  async function handleAct(act, el) {
    if (acting && GUARDED.has(act)) return;
    switch (act) {
      case 'tab': {
        S.tab = el.dataset.tab;
        S.modal = null; closeDraftCleanup();
        render(); window.scrollTo(0, 0);
        break;
      }
      case 'logout': {
        acting = true;
        try { await rpc('ledger_logout', { p_token: S.token }); } catch (e) { }
        finally { acting = false; }
        localStorage.removeItem(DATE_TOKEN_KEY);
        clearPhotoCache(); closeDraftCleanup();
        S.token = null; S.modal = null; S.tab = 'memories'; S.memQuery = ''; S.memMonth = 'all'; S.memTag = 'all';
        S.memView = 'timeline'; S.mapStep = 1; S.mapSido = null; S.mapSidoPrev = null; S.mapSigungu = null; S.mapFocusMem = null;
        S.data = { accounts: [], transactions: [], memories: [] };
        render();
        break;
      }
      case 'mem-add': {
        if (S.tab === 'memories' && S.memView === 'map' && S.mapSido) {
          openMemoryEdit(null, S.mapSido === OVERSEAS ? { sido: OVERSEAS } : { sido: S.mapSido, sigungu: S.mapSigungu || '' });
        } else openMemoryEdit(null);
        break;
      }
      case 'mem-view': {
        const v = el.dataset.val === 'map' ? 'map' : 'timeline';
        if (S.memView === v) break;
        S.memView = v;
        if (v === 'map') ensureMapSelection();
        render();
        if (v === 'map') scrollToMap(); else window.scrollTo(0, 0);
        break;
      }
      case 'map-sido-pick': {
        const sido = el.dataset.sido;
        if (!sido || !SIDO_SET.has(sido)) break;
        if (S.mapSido !== sido) { S.mapSido = sido; S.mapSigungu = null; }
        S.mapSidoPrev = sido;
        S.mapStep = 1; S.mapFocusMem = null;
        keepScrollRender();
        revealStep1Bar();
        break;
      }
      case 'map-next': {
        const sido = S.mapSido;
        if (!sido || sido === OVERSEAS || !SIDO_SET.has(sido)) break;
        S.mapStep = 2; S.mapSigungu = null; S.mapFocusMem = null; S.mapSidoPrev = sido;
        render(); scrollElTop($('#map-step-2'), 10);
        break;
      }
      case 'map-back': {
        S.mapStep = 1; S.mapSigungu = null; S.mapFocusMem = null;
        render(); scrollElTop($('#map-step-1'), 10);
        break;
      }
      case 'map-sigungu-pick': {
        const sido = el.dataset.sido || S.mapSido;
        const sg = el.dataset.sigungu || '';
        if (!sido || !SIDO_SET.has(sido)) break;
        S.mapSido = sido;
        if (sg) S.mapSigungu = sg;
        S.mapFocusMem = null;
        keepScrollRender();
        peekRegionPanel();
        break;
      }
      case 'map-overseas': {
        if (S.mapSido === OVERSEAS) {
          S.mapSido = (S.mapSidoPrev && SIDO_SET.has(S.mapSidoPrev)) ? S.mapSidoPrev : null;
        } else {
          S.mapSidoPrev = (S.mapSido && SIDO_SET.has(S.mapSido)) ? S.mapSido : null;
          S.mapSido = OVERSEAS;
        }
        S.mapStep = 1; S.mapSigungu = null; S.mapFocusMem = null;
        keepScrollRender();
        break;
      }
      case 'map-region-add': {
        if (!S.mapSido || S.mapSido === OVERSEAS) break;
        openMemoryEdit(null, { sido: S.mapSido, sigungu: S.mapSigungu || '' });
        break;
      }
      case 'map-overseas-add': openMemoryEdit(null, { sido: OVERSEAS }); break;
      case 'mem-show-map': {
        const id = el.dataset.id;
        const m = S.data.memories.find(x => x.id === id);
        if (!m || !regionLabel(m)) break;
        S.modal = null;
        S.tab = 'memories'; S.memView = 'map';
        if (m.sido === OVERSEAS) {
          S.mapSidoPrev = (S.mapSido && SIDO_SET.has(S.mapSido)) ? S.mapSido : S.mapSidoPrev;
          S.mapSido = OVERSEAS; S.mapStep = 1; S.mapSigungu = null;
        } else {
          S.mapSido = m.sido; S.mapSidoPrev = m.sido; S.mapStep = 2;
          S.mapSigungu = (m.sigungu && sigunguNamesOf(m.sido).includes(m.sigungu)) ? m.sigungu : null;
        }
        S.mapFocusMem = id;
        render(); scrollToMap();
        break;
      }
      case 'mem-open': {
        const id = el.dataset.id;
        closeDraftCleanup();
        S.modal = { type: 'mem-view', id, photoIdx: 0, zoom: false };
        renderModal();
        break;
      }
      case 'mem-edit': openMemoryEdit(el.dataset.id); break;
      case 'mem-delete': {
        acting = true;
        try { await deleteMemory(el.dataset.id); } finally { acting = false; }
        break;
      }
      case 'photo-prev': stepPhoto(-1); break;
      case 'photo-next': stepPhoto(1); break;
      case 'photo-pick': S.modal.photoIdx = Number(el.dataset.idx) || 0; renderModal(); break;
      case 'photo-zoom': if (S.modal && S.modal.type === 'mem-view') { S.modal.zoom = true; renderModal(); } break;
      case 'photo-zoom-close': if (S.modal && S.modal.type === 'mem-view' && S.modal.zoom) { S.modal.zoom = false; renderModal(); } break;
      case 'noop': break;
      case 'pick-author': {
        if (!S.draft) break;
        S.draft.author_label = el.dataset.val;
        renderModal();
        break;
      }
      case 'photo-remove-existing': {
        if (!S.draft) break;
        S.draft.removedPhotoIds.add(el.dataset.id);
        renderModal();
        break;
      }
      case 'photo-remove-new': {
        if (!S.draft) break;
        const i = Number(el.dataset.idx);
        const p = S.draft.newPhotos[i];
        if (p) { try { URL.revokeObjectURL(p.url); URL.revokeObjectURL(p.thumbUrl); } catch (e) { } S.draft.newPhotos.splice(i, 1); }
        renderModal();
        break;
      }
      case 'draft-save': acting = true; try { await saveMemoryDraft(); } finally { acting = false; } break;
      case 'set-tag': S.memTag = el.dataset.val; render(); break;
      case 'tx-link-open': S.modal = { type: 'tx-link', txId: el.dataset.id }; renderModal(); break;
      case 'tx-link-new': openMemoryEdit(null, { linkTxId: el.dataset.tx }); break;
      case 'tx-link-pick': {
        const txId = el.dataset.tx, memId = el.dataset.id;
        const mem = S.data.memories.find(m => m.id === memId);
        acting = true;
        try {
          const r = await rpc('ledger_date_tx_link', { p_token: S.token, p_tx_id: txId, p_memory_id: memId });
          if (!r || !r.ok) throw new Error('연결에 실패했어요');
          S.modal = null;
          await loadData();
          keepScrollRender();
          toast(mem ? `‘${mem.title}’에 연결했어요` : '연결했어요');
        } finally { acting = false; }
        break;
      }
      case 'tx-unlink': {
        acting = true;
        try {
          const r = await rpc('ledger_date_tx_link', { p_token: S.token, p_tx_id: el.dataset.id, p_memory_id: null });
          if (!r || !r.ok) throw new Error('연결을 해제하지 못했어요');
          await loadData();
          keepScrollRender();
          toast('연결을 해제했어요');
        } finally { acting = false; }
        break;
      }
      case 'modal-close': closeModal(); break;
      default: break;
    }
  }

  document.addEventListener('click', async ev => {
    const el = ev.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act;
    if (act === 'modal-backdrop') { if (ev.target === el) closeModal(); return; }
    if (el.disabled) return;
    try { await handleAct(act, el); }
    catch (e) { handleErr(e); }
  });

  document.addEventListener('submit', async ev => {
    if (ev.target.id !== 'date-login-form') return;
    ev.preventDefault();
    if (S.loginBusy) return;
    const pinEl = $('#date-pin');
    const pin = pinEl ? pinEl.value : '';
    S.loginBusy = true; S.loginErr = '';
    render();
    try {
      const r = await rpc('ledger_date_login', { p_pin: pin });
      if (r && r.ok) {
        localStorage.setItem(DATE_TOKEN_KEY, r.token);
        S.token = r.token;
        await loadData();
        S.loginBusy = false; S.tab = 'memories';
        render(); return;
      }
      S.loginErr = (r && (r.error === 'wrong_pin' || r.error === 'auth')) ? 'PIN이 맞지 않아요'
        : (r && r.error === 'date_locked') ? '아직 공유 PIN이 설정되지 않았어요' : '열 수 없어요';
    } catch (e) { S.loginErr = e && e.message ? e.message : '열 수 없어요'; }
    S.loginBusy = false; render();
  });

  document.addEventListener('change', async ev => {
    const el = ev.target.closest('[data-change]');
    if (!el) return;
    const k = el.dataset.change;
    try {
      if (k === 'mem-month') { S.memMonth = el.value; render(); }
      else if (k === 'ledger-month') { S.ledgerMonth = el.value; render(); }
      else if (k === 'mem-photos') { await addPhotoFiles(el.files); }
      else if (k === 'mem-tx') {
        if (!S.draft) return;
        if (el.checked) S.draft.linkedTxIds.add(el.value); else S.draft.linkedTxIds.delete(el.value);
        updateDraftTxSummary();
      }
      else if (k === 'map-sido') {
        const v = el.value || null;
        if (v && !SIDO_SET.has(v)) return;
        if (v !== S.mapSido) { S.mapSido = v; S.mapSigungu = null; }
        if (v) S.mapSidoPrev = v;
        S.mapStep = 1; S.mapFocusMem = null; keepScrollRender();
        if (v) revealStep1Bar();
      }
      else if (k === 'map-sigungu') {
        S.mapSigungu = el.value || null; S.mapFocusMem = null; keepScrollRender();
        peekRegionPanel();
      }
      else if (k === 'draft-sido') {
        if (!S.draft) return;
        const v = el.value;
        S.draft.sido = v || '';
        if (!v || v === OVERSEAS) S.draft.sigungu = '';
        else if (S.draft.sigungu && !sigunguNamesOf(v).includes(S.draft.sigungu)) S.draft.sigungu = '';
        const bg = document.querySelector('.modal-backdrop'); const st = bg ? bg.scrollTop : 0;
        renderModal();
        const bg2 = document.querySelector('.modal-backdrop'); if (bg2) bg2.scrollTop = st;
      }
      else if (k === 'draft-sigungu') {
        if (!S.draft) return;
        S.draft.sigungu = el.value || '';
      }
    } catch (e) { handleErr(e); }
  });

  document.addEventListener('input', ev => {
    const el = ev.target.closest('[data-input]');
    if (!el) return;
    const k = el.dataset.input;
    if (k === 'mem-search') {
      S.memQuery = el.value;
      const box = $('#mem-timeline');
      if (box) { box.innerHTML = timelineHTML(filteredMemories()); hydratePhotos(box); }
      return;
    }
    if (S.draft && ['title', 'start_date', 'end_date', 'sido', 'sigungu', 'location', 'tag', 'memo'].includes(k)) {
      S.draft[k] = el.value;
    }
  });

  document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' && S.modal) {
      if (S.modal.type === 'mem-view' && S.modal.zoom) { S.modal.zoom = false; renderModal(); return; }
      closeModal(); return;
    }
    if ((ev.key === 'Enter' || ev.key === ' ') && ev.target && ev.target.matches && ev.target.matches('[data-act][role="button"]')) {
      ev.preventDefault(); ev.target.click(); return;
    }
    if (S.modal && S.modal.type === 'mem-view') {
      if (ev.key === 'ArrowLeft') stepPhoto(-1);
      if (ev.key === 'ArrowRight') stepPhoto(1);
    }
  });

  window.addEventListener('pagehide', () => { /* Blob URL 은 페이지 종료 시 브라우저가 정리 */ });

  /* ═══════════════ start ═══════════════ */
  boot();
})();
