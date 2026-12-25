/* 가계부 Service Worker
 * 보안 원칙: 정적 앱 셸만 캐시한다.
 *  - 모든 POST(포함: Supabase RPC) · 비-GET 요청은 가로채지도, 캐시하지도 않는다.
 *  - Supabase API · 외부 출처 요청은 그대로 네트워크로 통과시킨다.
 *  - 앱 셸은 네트워크 우선, 실패(오프라인) 시 캐시로 폴백한다.
 */
const VERSION = 'hl-v10';
const CACHE_NAME = 'household-ledger-' + VERSION;
const SHELL_ASSETS = [
  'index.html',
  'styles.css',
  'app.js',
  'ledger_v20.js',
  'config.js',
  'favicon.svg',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'icons/apple-touch-icon.png',
  'vendor/xlsx.full.min.js',
];
const SCOPE_URL = new URL('./', self.registration.scope);
const SCOPE_PATH = SCOPE_URL.pathname;
const INDEX_URL = new URL('index.html', self.registration.scope).href;
const INDEX_KEY = new URL(INDEX_URL).origin + new URL(INDEX_URL).pathname;
const SHELL_PATHS = new Set(SHELL_ASSETS.map(p => new URL(p, self.registration.scope).pathname));

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(SHELL_ASSETS.map(p =>
        new Request(new URL(p, self.registration.scope).href, { cache: 'reload' })
      )))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(k => k.indexOf('household-ledger-') === 0 && k !== CACHE_NAME).map(k => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

function normKey(url) {
  return url.origin + url.pathname;
}

function isCacheableShell(url) {
  return url.origin === self.location.origin
    && url.pathname.indexOf(SCOPE_PATH) === 0
    && SHELL_PATHS.has(url.pathname);
}

async function networkFirst(request, cacheKey, isNavigation) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const res = await fetch(request);
    if (res && res.ok && res.type === 'basic') {
      cache.put(cacheKey, res.clone()).catch(() => { });
    }
    return res;
  } catch (err) {
    let cached = await cache.match(cacheKey);
    if (!cached && isNavigation) cached = await cache.match(INDEX_KEY);
    if (cached) return cached;
    return new Response('오프라인 상태예요. 인터넷에 연결한 뒤 다시 시도해 주세요.', {
      status: 503,
      statusText: 'Offline',
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}

self.addEventListener('fetch', event => {
  const req = event.request;
  // 1) GET 요청만 다룬다. POST/PUT/PATCH/DELETE(모든 Supabase RPC 포함)는 그대로 통과 → 절대 캐시하지 않음
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch (e) { return; }
  // 2) 외부 출처(Supabase API 등)는 가로채지 않는다
  if (url.origin !== self.location.origin) return;
  if (url.hostname.endsWith('supabase.co')) return;
  if (url.pathname.includes('/rest/v1/') || url.pathname.includes('/rpc/') || url.pathname.includes('/auth/v1/')) return;

  // 3) 페이지 내비게이션: 네트워크 우선 → 실패 시 캐시된 index.html
  if (req.mode === 'navigate') {
    event.respondWith(networkFirst(req, INDEX_KEY, true));
    return;
  }
  // 4) 정적 앱 셸(GET)만 네트워크 우선 + 오프라인 폴백
  if (isCacheableShell(url)) {
    event.respondWith(networkFirst(req, normKey(url), false));
  }
  // 그 외 같은 출처 GET은 브라우저 기본 동작(캐시하지 않음)
});
