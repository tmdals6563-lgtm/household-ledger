/* 우리의 데이트통장 · 추억 — 전용 페이지 (vanilla JS, Supabase RPC 전용)
 *  - date 스코프 PIN 로그인(ledger_date_login)만 사용
 *  - 개인 가계부(자산·대출·설정·개인 거래) 메뉴/기능 없음
 *  - 추억 타임라인 + 데이트통장 내역(공유 계좌·카드) + 지출 연결
 */
(function () {
  'use strict';

  const CFG = window.LEDGER_CONFIG;
  const DATE_TOKEN_KEY = 'ledger.date_token.v1';
  const AUTHOR_KEY = 'ledger.date_author.v1';
  const MAX_W = 1200, THUMB_W = 480, Q_FULL = 0.82, Q_THUMB = 0.72;

  /* 무료 지도 설정 — Leaflet 로컬 번들 + 무료 타일(OSM 표준, 실패 시 OSM.de) + 무료 지오코딩(Photon → Nominatim 폴백). API 키·과금 없음 */
  const LEAF_CFG = {
    tile: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    tileFallback: 'https://tile.openstreetmap.de/{z}/{x}/{y}.png',
    attr: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
    koreaCenter: [36.5, 127.8], koreaZoom: 7,
    geocode: 'https://photon.komoot.io/api/',
    reverse: 'https://photon.komoot.io/reverse',
  };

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
    memView: 'timeline',          // 추억 탭 보기: 'timeline' | 'map'
    mapSel: null,                 // 지도에서 선택한 핀(추억) id
    mapPick: null,                // 지도 빈 곳을 눌러 고른 좌표 { lat, lng }
    mapFocus: null,               // 저장·상세에서 지도로 이동할 때 포커스할 추억 id
    locPicker: { open: false, results: [], busy: false, msg: '', query: '', center: null, zoom: null },
    ledgerMonth: nowMonthKST(),
    loginErr: '', loginBusy: false,
    modal: null, draft: null,
  };
  let mainMap = null, mainPins = null, mainPickMarker = null;
  let locMap = null, locMarker = null;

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
    if (!S.token) { destroyMainMap(); app.innerHTML = loginHTML(); renderModal(); return; }
    destroyMainMap();
    app.innerHTML = shellHTML();
    const view = $('#view');
    view.innerHTML = S.tab === 'memories' ? memoriesHTML() : ledgerHTML();
    hydratePhotos(app);
    if (S.tab === 'memories' && S.memView === 'map') initMainMap();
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
      <h1>우리의 데이트통장</h1>
      <p class="auth-sub">${locked ? '아직 공유 PIN이 설정되지 않았어요.' : '공유 PIN을 입력해 주세요'}</p>
      ${locked ? '' : `<form id="date-login-form" novalidate>
        <input id="date-pin" class="pin-input" type="password" inputmode="numeric" autocomplete="current-password" maxlength="64" placeholder="••••" aria-label="데이트통장 공유 PIN" ${S.loginBusy ? 'disabled' : ''}>
        <div class="auth-err">${esc(S.loginErr || '')}</div>
        <button class="btn btn-primary btn-block" type="submit" ${S.loginBusy ? 'disabled' : ''}>${S.loginBusy ? '확인 중…' : '열기'}</button>
      </form>`}
      <div class="auth-links">${S.status && S.status.ok ? '이 페이지에서는 공유된 데이트통장과 둘만의 추억만 볼 수 있어요' : '서버에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.'}</div>
    </div></div>`;
  }

  /* ═══════════════ shell ═══════════════ */
  function shellHTML() {
    const memCount = S.data.memories.length;
    return `<div class="d-wrap">
      <header class="d-top">
        <div class="d-top-in">
          <div class="d-brand"><span class="logo">💑</span><span>우리의 데이트통장</span></div>
          <nav class="d-tabs" aria-label="페이지 메뉴">
            <button class="${S.tab === 'memories' ? 'on' : ''}" data-act="tab" data-tab="memories" id="tab-memories">💝 추억 <span class="cnt">${memCount}</span></button>
            <button class="${S.tab === 'ledger' ? 'on' : ''}" data-act="tab" data-tab="ledger" id="tab-ledger">💳 데이트통장 내역</button>
          </nav>
          <button class="btn btn-sm btn-ghost" data-act="logout" id="logout-btn">나가기</button>
        </div>
      </header>
      <main class="d-main" id="view"></main>
      <nav class="d-bottom" aria-label="페이지 메뉴">
        <button class="${S.tab === 'memories' ? 'on' : ''}" data-act="tab" data-tab="memories" id="btab-memories"><span class="ico">💝</span><span>추억</span></button>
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
      list = list.filter(m => [m.title, m.location, m.memo, m.tag, m.author_label].filter(Boolean).join(' ').toLowerCase().includes(q));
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
    return `<div class="d-card" role="button" tabindex="0" data-act="mem-open" data-id="${m.id}" aria-label="${esc(m.title)} 상세 보기">
      <div class="d-cover">
        ${first ? `<img data-photo="${first}" data-thumb="1" alt="${esc(m.title)} 사진">` : `<span class="ph">${tagEmoji(m.tag)}</span>`}
        ${photos.length > 1 ? `<span class="cnt">📷 ${photos.length}</span>` : ''}
      </div>
      <div class="d-card-body">
        ${chips ? `<div class="d-card-chips">${chips}</div>` : ''}
        <div class="d-card-title">${esc(m.title)}</div>
        <div class="d-card-meta">${esc(rangeLabel(m))}</div>
        ${m.location ? `<div class="d-card-loc">📍 ${esc(m.location)}</div>` : ''}
        ${m.memo ? `<div class="d-card-memo">${esc(m.memo)}</div>` : ''}
        <div class="d-card-foot">${foot}</div>
      </div>
    </div>`;
  }

  function timelineHTML(list) {
    if (!list.length) {
      return `<div class="card"><div class="empty" style="padding:36px 16px"><span class="big">🔎</span>조건에 맞는 추억이 없어요</div></div>`;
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

  /* ═══════════════ 추억 지도 (무료 Leaflet) ═══════════════ */
  function hasCoords(m) {
    if (!m || m.lat === null || m.lat === undefined || m.lat === '' || m.lng === null || m.lng === undefined || m.lng === '') return false;
    const la = Number(m.lat), ln = Number(m.lng);
    return isFinite(la) && isFinite(ln) && la >= -90 && la <= 90 && ln >= -180 && ln <= 180;
  }
  function memLatLng(m) { return [Number(m.lat), Number(m.lng)]; }

  function pinIcon(m) {
    const photos = m.photos || [];
    const first = photos.length ? photos[0].id : null;
    const face = first
      ? `<img data-photo="${first}" data-thumb="1" alt="">`
      : `<span class="d-pin-emoji">${tagEmoji(m.tag)}</span>`;
    return L.divIcon({
      className: 'd-pin-wrap',
      html: `<div class="d-pin${first ? ' has-photo' : ''}${S.mapSel === m.id ? ' on' : ''}"><div class="d-pin-face">${face}</div><span class="d-pin-badge">♥</span></div>`,
      iconSize: [46, 46], iconAnchor: [23, 23],
    });
  }

  function mapHTML(pinnedCount) {
    return `<div class="d-map-wrap" id="mem-map-wrap">
        <div class="d-map" id="mem-map" role="application" aria-label="추억 지도"></div>
        <span class="d-map-pill" id="map-count">📍 위치가 있는 추억 ${pinnedCount}개</span>
        <div class="d-map-sheet" id="map-sheet" hidden></div>
      </div>
      <div class="d-map-hint">💡 핀을 누르면 추억이 열리고, 지도의 빈 곳을 누르면 그 자리에 새 추억을 기록할 수 있어요.</div>`;
  }

  function mapMemSheetHTML(m) {
    const photos = m.photos || [];
    const first = photos.length ? photos[0].id : null;
    const chips = [
      m.tag ? `<span class="chip tag">${esc(m.tag)}</span>` : '',
      m.author_label ? `<span class="chip author">✍️ ${esc(m.author_label)}</span>` : '',
    ].filter(Boolean).join('');
    const exp = m.tx_count > 0
      ? `💳 연결된 지출 ${m.tx_count}건 · <b>${won(m.expense_total)}</b>`
      : '💳 연결된 지출 없음';
    return `<div class="d-sheet-card" data-sheet-mem="${m.id}">
      <div class="d-sheet-top">
        <button type="button" class="d-sheet-thumb" data-act="map-sheet-open" data-id="${m.id}" aria-label="${esc(m.title)} 상세 보기">
          ${first ? `<img data-photo="${first}" data-thumb="1" alt="${esc(m.title)} 대표 사진">` : `<span class="ph">${tagEmoji(m.tag)}</span>`}
        </button>
        <div class="d-sheet-body" data-act="map-sheet-open" data-id="${m.id}" role="button" tabindex="0">
          ${chips ? `<div class="d-sheet-chips">${chips}</div>` : ''}
          <div class="d-sheet-title">${esc(m.title)}</div>
          <div class="d-sheet-sub">${esc(rangeLabel(m))}</div>
          ${m.location ? `<div class="d-sheet-sub">📍 ${esc(m.location)}</div>` : ''}
          <div class="d-sheet-exp">${exp}</div>
        </div>
        <button type="button" class="icon-btn d-sheet-x" data-act="map-sheet-close" aria-label="닫기">✕</button>
      </div>
      <div class="d-sheet-btns">
        <button type="button" class="btn btn-sm" data-act="map-sheet-add" data-id="${m.id}" id="map-sheet-add">＋ 이 장소에 새 추억 추가</button>
        <button type="button" class="btn btn-primary btn-sm" data-act="map-sheet-open" data-id="${m.id}" id="map-sheet-open">자세히 보기</button>
      </div>
    </div>`;
  }

  function mapPickSheetHTML() {
    const p = S.mapPick;
    return `<div class="d-sheet-card d-sheet-pickcard" id="map-pick-sheet">
      <div class="d-sheet-top">
        <div class="d-sheet-thumb pick"><span class="ph">📍</span></div>
        <div class="d-sheet-body" style="cursor:default">
          <div class="d-sheet-title">이 자리에 추억을 남겨 볼까요?</div>
          <div class="d-sheet-sub">${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}</div>
        </div>
        <button type="button" class="icon-btn d-sheet-x" data-act="map-pick-cancel" id="map-pick-cancel" aria-label="닫기">✕</button>
      </div>
      <div class="d-sheet-btns">
        <button type="button" class="btn btn-primary btn-sm btn-block" data-act="map-pick-add" id="map-pick-add">여기에 추억 기록하기</button>
      </div>
    </div>`;
  }

  function updatePinHighlight() {
    if (!mainPins || !window.L) return;
    mainPins.eachLayer(layer => {
      const m = S.data.memories.find(x => x.id === layer._memId);
      if (m) layer.setIcon(pinIcon(m));
    });
    hydratePhotos($('#mem-map'));
  }

  function showMapSheet() {
    const box = $('#map-sheet'); if (!box) return;
    let html = '';
    if (S.mapPick) html = mapPickSheetHTML();
    else if (S.mapSel) {
      const m = S.data.memories.find(x => x.id === S.mapSel);
      if (m) html = mapMemSheetHTML(m); else S.mapSel = null;
    }
    box.innerHTML = html;
    box.hidden = !html;
    box.classList.toggle('on', !!html);
    updatePinHighlight();
    if (html) hydratePhotos(box);
  }

  function updatePickMarker() {
    if (mainPickMarker) { try { mainMap && mainMap.removeLayer(mainPickMarker); } catch (e) { } mainPickMarker = null; }
    if (!mainMap || !S.mapPick || !window.L) return;
    mainPickMarker = L.marker([S.mapPick.lat, S.mapPick.lng], {
      interactive: false, zIndexOffset: 500,
      icon: L.divIcon({ className: 'd-pin-wrap', html: '<div class="d-pin pick"><div class="d-pin-face"><span class="d-pin-emoji">＋</span></div></div>', iconSize: [42, 42], iconAnchor: [21, 21] }),
    }).addTo(mainMap);
  }

  function fitMainMap(list) {
    if (!mainMap || !window.L) return;
    if (!list.length) { mainMap.setView(LEAF_CFG.koreaCenter, LEAF_CFG.koreaZoom); return; }
    if (list.length === 1) { mainMap.setView(memLatLng(list[0]), 13); return; }
    const bounds = L.latLngBounds(list.map(memLatLng));
    mainMap.fitBounds(bounds, { paddingTopLeft: [44, 64], paddingBottomRight: [44, 140], maxZoom: 13 });
  }

  function refreshMainPins(fit) {
    if (!mainMap || !mainPins || !window.L) return;
    mainPins.clearLayers();
    const list = filteredMemories().filter(hasCoords);
    const seen = {};
    for (const m of list) {
      const base = memLatLng(m);
      const key = base[0].toFixed(4) + ',' + base[1].toFixed(4);
      const n = (seen[key] = (seen[key] || 0) + 1);
      let lat = base[0], lng = base[1];
      if (n > 1) { const ang = (n - 1) * 2.1; lat += Math.sin(ang) * 0.00022 * (1 + n * 0.3); lng += Math.cos(ang) * 0.00022 * (1 + n * 0.3); }
      const marker = L.marker([lat, lng], { icon: pinIcon(m), bubblingMouseEvents: false, title: m.title, alt: m.title });
      marker._memId = m.id;
      marker.on('click', ev => {
        if (ev && ev.originalEvent) L.DomEvent.stopPropagation(ev);
        S.mapPick = null; updatePickMarker();
        S.mapSel = m.id; showMapSheet();
      });
      mainPins.addLayer(marker);
    }
    const cnt = $('#map-count');
    if (cnt) cnt.textContent = `📍 위치가 있는 추억 ${list.length}개` + (list.length < S.data.memories.length ? ` · 전체 ${S.data.memories.length}개` : '');
    if (S.mapSel && !list.some(m => m.id === S.mapSel)) { S.mapSel = null; showMapSheet(); }
    if (fit) fitMainMap(list);
    hydratePhotos($('#mem-map'));
  }

  function disposeLeafletMap(m) {
    if (!m) return;
    // Leaflet 은 zoom 애니메이션 종료를 250ms setTimeout 으로 예약하므로, 제거 전에 표시를 꺼서
    // 사라진 지도(_mapPane 삭제)에 콜백이 실행되며 나는 오류를 막는다.
    try { m._animatingZoom = false; m.stop(); } catch (e) { }
    try { m.remove(); } catch (e) { }
  }

  function destroyMainMap() {
    disposeLeafletMap(mainMap);
    mainMap = null; mainPins = null; mainPickMarker = null;
  }

  function scrollToMap() {
    const el = $('#mem-map-wrap');
    if (el && el.scrollIntoView) { try { el.scrollIntoView({ block: 'start' }); } catch (e) { el.scrollIntoView(); } }
  }

  function initMainMap() {
    const el = $('#mem-map'); if (!el || !window.L) return;
    destroyMainMap();
    const map = L.map(el, { zoomControl: true, attributionControl: true, minZoom: 4, maxZoom: 19 });
    mainMap = map;
    const carto = L.tileLayer(LEAF_CFG.tile, { maxZoom: 19, attribution: LEAF_CFG.attr });
    const osm = L.tileLayer(LEAF_CFG.tileFallback, { maxZoom: 19, attribution: LEAF_CFG.attr });
    let tileErrs = 0, fellBack = false;
    carto.on('tileerror', () => {
      tileErrs++;
      if (!fellBack && tileErrs >= 4) {
        fellBack = true;
        if (mainMap === map) { try { map.removeLayer(carto); } catch (e) { } osm.addTo(map); }
      }
    });
    carto.addTo(map);
    mainPins = L.layerGroup().addTo(map);
    map.on('click', ev => {
      S.mapSel = null;
      S.mapPick = { lat: +Number(ev.latlng.lat).toFixed(6), lng: +Number(ev.latlng.lng).toFixed(6) };
      updatePickMarker();
      showMapSheet();
    });
    refreshMainPins(true);
    if (S.mapFocus) {
      const m = S.data.memories.find(x => x.id === S.mapFocus);
      if (m && hasCoords(m)) { S.mapSel = m.id; S.mapPick = null; map.setView(memLatLng(m), 14); updatePickMarker(); showMapSheet(); }
      S.mapFocus = null;
    } else if (S.mapSel) showMapSheet();
    else if (S.mapPick) { updatePickMarker(); showMapSheet(); }
    setTimeout(() => { try { if (mainMap === map) map.invalidateSize(); } catch (e) { } }, 60);
  }

  function memoriesHTML() {
    const memories = S.data.memories;
    const photoCount = sum(memories.map(m => (m.photos || []).length));
    const linkedTotal = sum(memories.map(m => m.expense_total));
    const tags = memoryTags();
    const months = memoryMonths();
    const list = filteredMemories();
    const isMap = S.memView === 'map';
    const pinnedCount = list.filter(hasCoords).length;

    const toggleHTML = `<div class="d-viewtoggle" role="group" aria-label="추억 보기 방식">
        <button type="button" class="${!isMap ? 'on' : ''}" data-act="mem-view" data-val="timeline" id="mem-view-timeline" aria-pressed="${!isMap}">타임라인</button>
        <button type="button" class="${isMap ? 'on' : ''}" data-act="mem-view" data-val="map" id="mem-view-map" aria-pressed="${isMap}">🗺️ 지도</button>
      </div>`;

    let body;
    if (!memories.length && !isMap) {
      body = `<div class="card"><div class="empty" style="padding:46px 16px">
          <span class="big">💝</span>아직 기록한 추억이 없어요
          <div style="margin-top:4px;font-size:12.5px">여행·데이트를 사진과 함께 남겨 보세요</div>
          <div class="d-empty-btns">
            <button class="btn btn-primary" data-act="mem-add" id="btn-mem-add-empty">+ 첫 추억 추가</button>
            <button class="btn" data-act="mem-view" data-val="map" id="btn-mem-map-empty">🗺️ 지도에서 기록하기</button>
          </div>
        </div></div>`;
    } else {
      body = `
      <div class="d-sec-head">
        <h2>${isMap ? '추억 지도' : '추억 타임라인'}</h2>
        <div class="d-head-actions">
          ${toggleHTML}
          <button class="btn btn-primary btn-sm" data-act="mem-add" id="btn-mem-add">+ 추억 추가</button>
        </div>
      </div>
      ${memories.length ? `<section class="card d-filter" id="mem-filter">
        <div class="d-filter-row">
          <div class="d-search"><input id="mem-search" type="search" data-input="mem-search" placeholder="추억 검색" value="${esc(S.memQuery)}" autocomplete="off" aria-label="추억 검색"></div>
          <select class="select" data-change="mem-month" id="mem-month-sel" aria-label="월 필터">
            <option value="all" ${S.memMonth === 'all' ? 'selected' : ''}>전체 달</option>
            ${months.map(mm => `<option value="${mm}" ${S.memMonth === mm ? 'selected' : ''}>${monthLabel(mm)}</option>`).join('')}
          </select>
        </div>
        ${tags.length ? `<div class="chips" role="group" aria-label="태그 필터">
          <button class="chip ${S.memTag === 'all' ? 'on' : ''}" data-act="set-tag" data-val="all">전체</button>
          ${tags.map(t => `<button class="chip ${S.memTag === t ? 'on' : ''}" data-act="set-tag" data-val="${esc(t)}">${esc(t)}</button>`).join('')}
        </div>` : ''}
      </section>` : ''}
      ${isMap ? mapHTML(pinnedCount) : `<div id="mem-timeline">${timelineHTML(list)}</div>`}`;
    }
    return `<section class="d-hero">
        <div class="hero-label">함께 기록한 추억</div>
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
        side = `<span class="d-linked-wrap"><button class="d-linked-chip" data-act="mem-open" data-id="${mem.id}" title="연결된 추억 열기">💝 ${esc(mem.title)}</button><button class="d-unlink" data-act="tx-unlink" data-id="${t.id}" aria-label="연결 해제">해제</button></span>`;
      } else {
        side = `<button class="d-link-btn" data-act="tx-link-open" data-id="${t.id}">추억에 연결</button>`;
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

  /* ═══════════════ 무료 지오코딩 (Photon → Nominatim 폴백) ═══════════════ */
  function photonParts(p) {
    const street = [p.street, p.housenumber].filter(Boolean).join(' ');
    const area = [p.district, p.locality, p.city, p.state].filter(Boolean);
    const label = [...new Set([p.name, street && street !== p.name ? street : '', ...area, p.country].filter(Boolean))].join(', ');
    let short = '';
    if (p.name && p.name !== p.city) short = p.name + (area[0] && area[0] !== p.name ? ', ' + area[0] : '');
    else short = [p.name, street, ...area].filter(Boolean).slice(0, 2).join(' ');
    return { name: short || p.name || street || p.city || '선택한 위치', label: label || short };
  }

  async function geocodeSearch(q) {
    // 1) Photon (komoot) — 무료·키 없음·CORS 허용
    try {
      const res = await fetch(LEAF_CFG.geocode + '?q=' + encodeURIComponent(q) + '&limit=6');
      if (res.ok) {
        const data = await res.json();
        const list = (data.features || []).map(f => {
          const p = f.properties || {};
          const c = (f.geometry && f.geometry.coordinates) || [];
          if (typeof c[0] !== 'number' || typeof c[1] !== 'number') return null;
          const t = photonParts(p);
          return { lat: +c[1].toFixed(6), lng: +c[0].toFixed(6), name: String(t.name).slice(0, 80), label: String(t.label).slice(0, 160) };
        }).filter(Boolean);
        if (list.length) return list;
      }
    } catch (e) { /* 다음 폴백 시도 */ }
    // 2) Nominatim (OpenStreetMap) 폴백 — CORS 가 막히거나 결과가 없을 때를 대비한 두 번째 경로
    try {
      const res = await fetch('https://nominatim.openstreetmap.org/search?format=jsonv2&accept-language=ko&countrycodes=kr&limit=6&q=' + encodeURIComponent(q), { headers: { Accept: 'application/json' } });
      if (res.ok) {
        const data = await res.json();
        return (Array.isArray(data) ? data : []).map(x => {
          const lat = Number(x.lat), lng = Number(x.lon);
          if (!isFinite(lat) || !isFinite(lng)) return null;
          const nm = String(x.name || x.display_name || '선택한 위치');
          return { lat: +lat.toFixed(6), lng: +lng.toFixed(6), name: nm.slice(0, 80), label: String(x.display_name || nm).slice(0, 160) };
        }).filter(Boolean);
      }
    } catch (e) { }
    return [];
  }

  async function reverseGeocode(lat, lng) {
    try {
      const res = await fetch(LEAF_CFG.reverse + '?lat=' + encodeURIComponent(lat) + '&lon=' + encodeURIComponent(lng) + '&limit=1');
      if (res.ok) {
        const data = await res.json();
        const f = (data.features || [])[0];
        if (f && f.properties) { const t = photonParts(f.properties); return { name: t.name, label: t.label }; }
      }
    } catch (e) { }
    try {
      const res = await fetch('https://nominatim.openstreetmap.org/reverse?format=jsonv2&accept-language=ko&lat=' + encodeURIComponent(lat) + '&lon=' + encodeURIComponent(lng));
      if (res.ok) {
        const d = await res.json();
        const a = (d && d.address) || {};
        const nm = (d && d.name) || a.neighbourhood || a.suburb || a.town || a.city || a.county || (d && d.display_name);
        if (nm) return { name: String(nm).slice(0, 80), label: String((d && d.display_name) || nm).slice(0, 160) };
      }
    } catch (e) { }
    return null;
  }

  /* ═══════════════ 위치 피커 (작성·수정 모달 미니 지도) ═══════════════ */
  function locResultsHTML() {
    const L = S.locPicker;
    if (!L.results.length) return '';
    return L.results.map((r, i) => `<button type="button" class="d-loc-res" data-act="loc-pick" data-idx="${i}" id="loc-res-${i}">
      <b>${esc(r.name)}</b><small>${esc(r.label)}</small>
    </button>`).join('');
  }

  function locPickerPanelHTML(d) {
    const L = S.locPicker;
    return `<div class="d-locpicker" id="loc-picker">
      <div class="d-loc-search">
        <input class="input" id="loc-search" data-input="loc-search" type="search" placeholder="장소·주소 검색 (예: 강화도, 을지로)" value="${esc(L.query)}" autocomplete="off" aria-label="장소 검색" ${d.busy ? 'disabled' : ''}>
        <button type="button" class="btn btn-sm btn-primary" data-act="loc-search" id="loc-search-btn" ${d.busy || L.busy ? 'disabled' : ''}>${L.busy ? '검색 중…' : '검색'}</button>
      </div>
      <div class="d-loc-results" id="loc-results">${L.busy ? '<div class="d-loc-empty">검색 중…</div>' : locResultsHTML()}</div>
      <div class="d-loc-mini" id="loc-mini-map" aria-label="위치 선택 지도"></div>
      <div class="d-loc-status" id="loc-status">${esc(L.msg || '지도를 눌러 위치를 찍거나, 핀을 끌어 미세 조정하세요.')}</div>
    </div>`;
  }

  function syncDraftLocationUI() {
    const d = S.draft; if (!d) return;
    const inp = $('#mem-location'); if (inp && document.activeElement !== inp) inp.value = d.location || '';
    const coord = $('#loc-coord');
    if (coord) {
      const on = d.lat != null && d.lng != null;
      coord.classList.toggle('on', on);
      coord.innerHTML = on
        ? `📍 위치 지정됨 · ${Number(d.lat).toFixed(5)}, ${Number(d.lng).toFixed(5)} <button type="button" data-act="loc-clear" id="loc-clear-btn">지우기</button>`
        : '위치를 지정하면 추억 지도에 핀으로 표시돼요';
    }
    const btn = $('#btn-loc-picker'); if (btn) btn.classList.toggle('on', d.lat != null);
    const st = $('#loc-status'); if (st && S.locPicker.msg) st.textContent = S.locPicker.msg;
    if (locMap && locMarker && d.lat != null && d.lng != null) locMarker.setLatLng([Number(d.lat), Number(d.lng)]);
  }

  function destroyLocMap() {
    disposeLeafletMap(locMap);
    locMap = null; locMarker = null;
  }

  function setLocMarker(lat, lng) {
    if (!locMap || !window.L) return;
    if (locMarker) { locMarker.setLatLng([lat, lng]); return; }
    locMarker = L.marker([lat, lng], {
      draggable: true, autoPan: true,
      icon: L.divIcon({ className: 'd-pin-wrap', html: '<div class="d-pin on"><div class="d-pin-face"><span class="d-pin-emoji">📍</span></div></div>', iconSize: [42, 42], iconAnchor: [21, 21] }),
    });
    locMarker.on('dragend', () => { const ll = locMarker.getLatLng(); setDraftLatLng(ll.lat, ll.lng, true); });
    locMarker.addTo(locMap);
  }

  function initLocMap() {
    const el = $('#loc-mini-map'); if (!el || !window.L || !S.draft) return;
    destroyLocMap();
    const d = S.draft;
    const has = d.lat != null && d.lng != null;
    const map = L.map(el, { scrollWheelZoom: false, zoomControl: true, attributionControl: true, minZoom: 4, maxZoom: 19 });
    locMap = map;
    L.tileLayer(LEAF_CFG.tile, { maxZoom: 19, attribution: LEAF_CFG.attr }).addTo(map);
    const center = has ? [Number(d.lat), Number(d.lng)] : (S.locPicker.center || LEAF_CFG.koreaCenter);
    const zoom = S.locPicker.zoom || (has ? 15 : LEAF_CFG.koreaZoom);
    map.setView(center, zoom);
    if (has) setLocMarker(Number(d.lat), Number(d.lng));
    map.on('click', ev => setDraftLatLng(ev.latlng.lat, ev.latlng.lng, true));
    map.on('moveend', () => { if (locMap === map) { S.locPicker.center = [map.getCenter().lat, map.getCenter().lng]; S.locPicker.zoom = map.getZoom(); } });
    setTimeout(() => { try { if (locMap === map) map.invalidateSize(); } catch (e) { } }, 60);
  }

  function setDraftLatLng(lat, lng, doReverse) {
    const d = S.draft; if (!d) return;
    d.lat = +Number(lat).toFixed(6); d.lng = +Number(lng).toFixed(6);
    S.locPicker.msg = `📍 위치 지정됨 · ${d.lat.toFixed(5)}, ${d.lng.toFixed(5)} · 핀을 끌어 미세 조정할 수 있어요.`;
    if (locMap) { locMap.panTo([d.lat, d.lng]); if (locMarker) locMarker.setLatLng([d.lat, d.lng]); else setLocMarker(d.lat, d.lng); }
    $$('#loc-results .d-loc-res').forEach(b => b.classList.remove('on'));
    syncDraftLocationUI();
    if (doReverse && !String(d.location || '').trim()) {
      const lat0 = d.lat, lng0 = d.lng;
      reverseGeocode(lat0, lng0).then(r => {
        if (S.draft === d && d.lat === lat0 && d.lng === lng0 && r && r.name && !String(d.location || '').trim()) {
          d.location = r.name.slice(0, 200);
          syncDraftLocationUI();
        }
      }).catch(() => { });
    }
  }

  async function runLocSearch() {
    const inp = $('#loc-search');
    const q = String(inp ? inp.value : S.locPicker.query || '').trim();
    S.locPicker.query = q;
    if (!q) { toast('검색할 장소를 입력해 주세요', true); if (inp) inp.focus(); return; }
    if (S.locPicker.busy) return;
    S.locPicker.busy = true;
    const btn = $('#loc-search-btn'); const box = $('#loc-results');
    if (btn) { btn.disabled = true; btn.textContent = '검색 중…'; }
    if (box) box.innerHTML = '<div class="d-loc-empty">검색 중…</div>';
    let list = [];
    try { list = await geocodeSearch(q); } catch (e) { list = []; }
    S.locPicker.busy = false;
    if (!(S.modal && S.modal.type === 'mem-edit')) return;
    S.locPicker.results = list;
    if (!list.length) S.locPicker.msg = '검색 결과가 없어요. 지도를 눌러 직접 위치를 찍어 보세요.';
    const btn2 = $('#loc-search-btn'); const box2 = $('#loc-results');
    if (btn2) { btn2.disabled = false; btn2.textContent = '검색'; }
    if (box2) box2.innerHTML = list.length ? locResultsHTML() : '<div class="d-loc-empty">검색 결과가 없어요. 지도를 눌러 직접 위치를 찍어 보세요.</div>';
    if (list.length && locMap && !(S.draft && S.draft.lat != null)) locMap.setView([list[0].lat, list[0].lng], 12);
    const st = $('#loc-status'); if (st && S.locPicker.msg) st.textContent = S.locPicker.msg;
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
    destroyLocMap();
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
    if (html && S.modal && S.modal.type === 'mem-edit' && S.locPicker.open) initLocMap();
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
    const gallery = cur
      ? `<div class="d-gallery has-photo">
          <img data-photo="${cur.id}" alt="${esc(m.title)} 사진 ${idx + 1}" id="gallery-main">
          ${photos.length > 1 ? `<button class="nav prev" data-act="photo-prev" aria-label="이전 사진">‹</button><button class="nav next" data-act="photo-next" aria-label="다음 사진">›</button><span class="counter">${idx + 1} / ${photos.length}</span>` : ''}
        </div>
        ${photos.length > 1 ? `<div class="d-thumbs">${photos.map((p, i) => `<button class="d-thumb ${i === idx ? 'on' : ''}" data-act="photo-pick" data-idx="${i}" aria-label="사진 ${i + 1}"><img data-photo="${p.id}" data-thumb="1" alt=""></button>`).join('')}</div>` : ''}`
      : `<div class="d-gallery"><span class="ph">${tagEmoji(m.tag)}</span></div>`;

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
        ${gallery}
        <div class="d-view-info">
          <div class="d-view-title">${esc(m.title)}</div>
          <div class="d-view-meta">${chips}<span>${esc(rangeLabel(m))}</span>${m.location ? `<span>📍 ${esc(m.location)}</span>` : ''}${hasCoords(m) ? `<button type="button" class="d-view-mapbtn" data-act="mem-show-map" data-id="${m.id}" id="mem-show-map-btn">🗺️ 지도에서 보기</button>` : ''}</div>
          ${m.memo ? `<div class="d-view-memo">${esc(m.memo)}</div>` : ''}
        </div>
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
    </div></div>`;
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
        <span class="n"><b>${esc(t.merchant || '(' + kindLabel(t.kind) + ')')}</b><small>${Number(ds.slice(5, 7))}월 ${Number(ds.slice(8, 10))}일 · ${esc(t.category_name || kindLabel(t.kind))}${other ? ' · 다른 추억: ' + esc(other) : ''}</small></span>
        <span class="a">${isOut ? '−' : ''}${won(t.amount)}</span></label>`;
    }).join('')}</div>` : `<div class="d-hint">연결할 데이트통장 지출 내역이 없어요.</div>`;

    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal wide" id="mem-edit-modal" role="dialog" aria-label="${isNew ? '새 추억' : '추억 수정'}">
      <div class="modal-head"><h3 class="modal-title">${isNew ? '새 추억' : '추억 수정'}</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기" ${d.busy ? 'disabled' : ''}>✕</button></div>
      <div class="modal-body">
        <div class="field"><label for="mem-title">제목</label><input class="input" id="mem-title" data-input="title" maxlength="200" placeholder="예: 강화도 1박 2일" value="${esc(d.title)}" ${d.busy ? 'disabled' : ''}></div>
        <div class="field-row">
          <div class="field"><label for="mem-start">시작일</label><input class="input" id="mem-start" type="date" data-input="start_date" value="${esc(d.start_date || '')}" ${d.busy ? 'disabled' : ''}></div>
          <div class="field"><label for="mem-end">종료일 (여러 날이면)</label><input class="input" id="mem-end" type="date" data-input="end_date" value="${esc(d.end_date || '')}" ${d.busy ? 'disabled' : ''}></div>
        </div>
        <div class="field">
          <label for="mem-location">장소</label>
          <div class="d-loc-row">
            <input class="input" id="mem-location" data-input="location" maxlength="200" placeholder="예: 강화도 길상면" value="${esc(d.location)}" ${d.busy ? 'disabled' : ''}>
            <button type="button" class="btn btn-sm d-loc-btn ${d.lat != null ? 'on' : ''}" data-act="loc-picker-toggle" id="btn-loc-picker" aria-expanded="${S.locPicker.open ? 'true' : 'false'}" ${d.busy ? 'disabled' : ''}>🗺️ 지도에서 위치 찾기</button>
          </div>
          <div class="d-loc-coord ${d.lat != null ? 'on' : ''}" id="loc-coord">${d.lat != null
            ? `📍 위치 지정됨 · ${Number(d.lat).toFixed(5)}, ${Number(d.lng).toFixed(5)} <button type="button" data-act="loc-clear" id="loc-clear-btn" ${d.busy ? 'disabled' : ''}>지우기</button>`
            : '위치를 지정하면 추억 지도에 핀으로 표시돼요'}</div>
          ${S.locPicker.open ? locPickerPanelHTML(d) : ''}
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
          <div class="d-hint">연결한 지출(지출·이체 출금)은 추억 카드와 상세에 자동 합산돼요.</div>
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
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal" id="tx-link-modal" style="max-width:480px" role="dialog" aria-label="추억에 연결">
      <div class="modal-head"><h3 class="modal-title">추억에 연결</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button></div>
      <div class="modal-body">
        <div class="card" style="margin-bottom:12px;padding:14px 16px;box-shadow:none;background:var(--gray);border:0">
          <div style="font-weight:800;font-size:15px">${esc(t.merchant || '(' + kindLabel(t.kind) + ')')}</div>
          <div style="font-size:12.5px;color:var(--muted);margin-top:2px">${esc(fullDateLabel(dateKey(t.occurred_at)))} · ${esc(t.category_name || kindLabel(t.kind))}</div>
          <div style="font-weight:800;margin-top:6px" class="num">${isOut ? '−' : ''}${won(t.amount)}</div>
        </div>
        ${mems.length ? mems.map(m => `<button class="d-pick-row" data-act="tx-link-pick" data-id="${m.id}" data-tx="${t.id}">
            <div class="n"><b>${esc(m.title)}</b><small>${esc(rangeLabel(m))}</small></div>
            <span class="a">${won(m.expense_total)}</span>
          </button>`).join('') + `<button class="btn btn-block" data-act="tx-link-new" data-tx="${t.id}" style="margin-top:2px">＋ 새 추억으로 만들고 연결</button>`
          : `<div class="empty" style="padding:18px 10px"><span class="big">💝</span>아직 추억이 없어요</div><button class="btn btn-primary btn-block" data-act="tx-link-new" data-tx="${t.id}">새 추억 만들기</button>`}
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
    const hasOptLatLng = !mem && o.lat != null && o.lng != null && isFinite(Number(o.lat)) && isFinite(Number(o.lng));
    const d = {
      id: mem ? mem.id : null,
      title: mem ? mem.title : '',
      start_date: mem ? (mem.start_date || todayKST()) : todayKST(),
      end_date: mem ? (mem.end_date || '') : '',
      location: mem ? (mem.location || '') : (o.location || ''),
      lat: mem ? (hasCoords(mem) ? Number(mem.lat) : null) : (hasOptLatLng ? +Number(o.lat).toFixed(6) : null),
      lng: mem ? (hasCoords(mem) ? Number(mem.lng) : null) : (hasOptLatLng ? +Number(o.lng).toFixed(6) : null),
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
    S.locPicker = { open: false, results: [], busy: false, msg: '', query: '', center: null, zoom: null };
    S.draft = d;
    S.modal = { type: 'mem-edit' };
    renderModal();
    setTimeout(() => { const el = $('#mem-title'); if (el) el.focus(); }, 30);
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
        location: String(d.location || '').trim() || null,
        lat: d.lat != null && d.lng != null ? Number(d.lat) : null,
        lng: d.lat != null && d.lng != null ? Number(d.lng) : null,
        tag: String(d.tag || '').trim() || null,
        author_label: d.author_label || null,
        memo: String(d.memo || '').trim() || null,
      };
      if (d.id) payload.id = d.id;
      const r = await rpc('ledger_date_memory_save', { p_token: S.token, p_memory: payload });
      if (!r || !r.ok) throw new Error(r && r.error === 'date_range' ? '종료일이 시작일보다 빨라요' : r && r.error === 'bad_location' ? '위치 좌표가 올바르지 않아요' : '추억을 저장하지 못했어요');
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
      S.mapPick = null; S.mapSel = d.id; S.mapFocus = S.memView === 'map' ? d.id : null;
      keepScrollRender();
      toast(wasNew ? '추억을 추가했어요' : '추억을 수정했어요');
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
    if (!confirm('이 추억을 삭제할까요?\n사진과 지출 연결이 함께 해제돼요.')) return;
    const mem = S.data.memories.find(m => m.id === id);
    const r = await rpc('ledger_date_memory_delete', { p_token: S.token, p_id: id });
    if (!r || !r.ok) throw new Error('추억을 삭제하지 못했어요');
    if (mem) dropPhotoCache((mem.photos || []).map(p => p.id));
    closeDraftCleanup();
    S.modal = null; S.draft = null;
    if (S.mapSel === id) S.mapSel = null;
    S.mapPick = null;
    await loadData();
    keepScrollRender();
    toast('추억을 삭제했어요');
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
        S.memView = 'timeline'; S.mapSel = null; S.mapPick = null; S.mapFocus = null;
        S.locPicker = { open: false, results: [], busy: false, msg: '', query: '', center: null, zoom: null };
        destroyMainMap();
        S.data = { accounts: [], transactions: [], memories: [] };
        render();
        break;
      }
      case 'mem-add': openMemoryEdit(null); break;
      case 'mem-view': {
        const v = el.dataset.val === 'map' ? 'map' : 'timeline';
        if (S.memView === v) break;
        S.memView = v; S.mapSel = null; S.mapPick = null; S.mapFocus = null;
        render();
        if (v === 'map') scrollToMap(); else window.scrollTo(0, 0);
        break;
      }
      case 'map-sheet-open': {
        const id = el.dataset.id;
        if (!id) break;
        closeDraftCleanup();
        S.modal = { type: 'mem-view', id, photoIdx: 0 };
        renderModal();
        break;
      }
      case 'map-sheet-add': {
        const m = S.data.memories.find(x => x.id === el.dataset.id);
        if (!m || !hasCoords(m)) break;
        openMemoryEdit(null, { lat: Number(m.lat), lng: Number(m.lng), location: m.location || '' });
        break;
      }
      case 'map-sheet-close': S.mapSel = null; S.mapPick = null; updatePickMarker(); showMapSheet(); break;
      case 'map-pick-add': {
        if (!S.mapPick) break;
        openMemoryEdit(null, { lat: S.mapPick.lat, lng: S.mapPick.lng });
        break;
      }
      case 'map-pick-cancel': S.mapPick = null; updatePickMarker(); showMapSheet(); break;
      case 'mem-show-map': {
        const id = el.dataset.id;
        if (!id) break;
        S.modal = null;
        S.tab = 'memories'; S.memView = 'map'; S.mapSel = id; S.mapFocus = id; S.mapPick = null;
        render(); scrollToMap();
        break;
      }
      case 'loc-picker-toggle': {
        if (!S.draft) break;
        S.locPicker.open = !S.locPicker.open;
        renderModal();
        break;
      }
      case 'loc-search': await runLocSearch(); break;
      case 'loc-pick': {
        if (!S.draft) break;
        const idx = Number(el.dataset.idx);
        const r = S.locPicker.results[idx];
        if (!r) break;
        S.draft.lat = r.lat; S.draft.lng = r.lng;
        S.draft.location = String(r.name || '').slice(0, 200);
        S.locPicker.msg = `📍 ${r.label}`.slice(0, 200);
        $$('#loc-results .d-loc-res').forEach((b, i) => b.classList.toggle('on', i === idx));
        syncDraftLocationUI();
        if (locMap) { locMap.setView([r.lat, r.lng], 14); if (locMarker) locMarker.setLatLng([r.lat, r.lng]); else setLocMarker(r.lat, r.lng); }
        break;
      }
      case 'loc-clear': {
        if (!S.draft) break;
        S.draft.lat = null; S.draft.lng = null;
        S.locPicker.msg = '위치를 지웠어요. 지도를 눌러 다시 지정할 수 있어요.';
        if (locMap && locMarker) { locMap.removeLayer(locMarker); locMarker = null; }
        $$('#loc-results .d-loc-res').forEach(b => b.classList.remove('on'));
        syncDraftLocationUI();
        break;
      }
      case 'mem-open': {
        const id = el.dataset.id;
        closeDraftCleanup();
        S.modal = { type: 'mem-view', id, photoIdx: 0 };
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
    } catch (e) { handleErr(e); }
  });

  document.addEventListener('input', ev => {
    const el = ev.target.closest('[data-input]');
    if (!el) return;
    const k = el.dataset.input;
    if (k === 'mem-search') {
      S.memQuery = el.value;
      if (S.memView === 'map') { refreshMainPins(false); return; }
      const box = $('#mem-timeline');
      if (box) { box.innerHTML = timelineHTML(filteredMemories()); hydratePhotos(box); }
      return;
    }
    if (k === 'loc-search') { S.locPicker.query = el.value; return; }
    if (S.draft && ['title', 'start_date', 'end_date', 'location', 'tag', 'memo'].includes(k)) {
      S.draft[k] = el.value;
    }
  });

  document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' && S.modal) { closeModal(); return; }
    if (ev.key === 'Enter' && ev.target && ev.target.id === 'loc-search') { ev.preventDefault(); runLocSearch().catch(handleErr); return; }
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
