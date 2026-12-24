# 가계부 (household-ledger)

토스 스타일 개인 가계부 — GitHub Pages 정적 웹앱 + Supabase 백엔드.
PIN 잠금, MacroDroid 결제 알림 자동입력, 카드사 명세서(엑셀/CSV) 가져오기, 데이트통장 분류를 지원합니다.

- 개인 가계부: https://tmdals6563-lgtm.github.io/household-ledger/
- 둘만의 기록·전국 지도 앱은 별도 저장소 [our-log](https://github.com/tmdals6563-lgtm/our-log) (https://tmdals6563-lgtm.github.io/our-log/)로 분리했습니다. 같은 Supabase 프로젝트·DB를 공유하며, 이 가계부에는 해당 앱의 링크·안내 문구가 없습니다.

## 구성

| 파일 | 설명 |
| --- | --- |
| `index.html` | 개인 가계부 앱 셸 (단일 페이지, PWA 메타·manifest 연결) |
| `app.js` | 대시보드·거래·자산·확인함·명세서 가져오기·설정(개인 PIN 변경), 예산·카드 실적·6개월 추이·고정 템플릿·CSV·PWA 등록 |
| `styles.css` | 토스 스타일 공통 UI (PC·모바일 반응형) |
| `config.js` | Supabase URL + 공개용 publishable 키만 |
| `manifest.webmanifest` | PWA 매니페스트 (name·short_name `가계부`, standalone, 테마 `#3182f6`) |
| `sw.js` | 서비스 워커 — 정적 앱 셸만 캐시(네트워크 우선/오프라인 폴백), Supabase·외부·비-GET 요청은 캐시하지 않음 |
| `icons/` | PWA 아이콘 4종 (192·512·maskable 512·apple-touch-icon 180) |
| `favicon.svg` | 파비콘 (아이콘 원본 디자인) |
| `vendor/xlsx.full.min.js` | SheetJS (브라우저에서 엑셀/CSV 파싱) |

## 기기에만 저장되는 설정 (localStorage)

DB 스키마를 바꾸지 않고 아래 값은 브라우저 `localStorage`(`ledger.prefs.v1`)에만 저장합니다.
설정 탭의 **JSON 설정 백업/복원** 버튼으로 기기 이전·초기화 전에 옮길 수 있습니다.

- 월 목표 예산, 카드별 목표 실적·결제일 보완값, 실적 제외 거래 목록
- 고정 지출·수입 템플릿과 템플릿별 등록 월 기록 (등록 시 기존 `ledger_tx_add` RPC로 실제 거래 등록)

## 보안

- Supabase 테이블은 모두 RLS ON + 정책 없음 + anon 권한 회수 → `SECURITY DEFINER` RPC 로만 접근합니다.
- PIN 원문은 저장하지 않고 솔트 + SHA-256 해시로 검증하며, 로그인 후 발급되는 랜덤 세션 토큰(DB에는 해시만 저장)으로 RPC 를 호출합니다.
- 공유 PIN(`ledger_date_login`)은 개인 PIN과 분리된 `date` 스코프 토큰만 발급합니다. `ledger_date_view` RPC 는 `is_date_shared = true` 인 계좌·카드의 잔액과 내역만 반환하며, 개인 지출·수입·자산·대출은 서버 수준에서 조회되지 않습니다. `date` 토큰으로 개인 전용 RPC(계좌·거래 목록·설정 등)를 호출하면 모두 `auth` 로 거부됩니다.
- 기록(`ledger_date_memories`)·사진(`ledger_date_memory_photos`)·거래 연결(`ledger_transactions.memory_id`)도 RPC(`ledger_date_memory_*`, `ledger_date_photo_*`, `ledger_date_tx_link`)로만 접근합니다. `ledger_date_tx_link` 는 데이트통장에 공유된 거래만 연결할 수 있습니다.
- 기록 위치는 행정구역(`sido`·`sigungu` text, **2026-07-01 개편 기준 16개 시·도 표준명**·시·군·구 254개 목록 또는 `해외` 자유 입력)으로 기록하며, `ledger_date_view` 가 함께 반환하고 `ledger_date_memory_save` 가 `ledger_date_sigungu_ok` 로 검증합니다(잘못된 지역은 `bad_region`).
- 행정구역 제약·검증 함수 마이그레이션: `work_ledger/supabase/date_region_map_2026.sql`(2026 개편 반영, `schema.sql`·`date_memories.sql`·`date_region_map.sql` 동기화).
- `webhook_secret`, DB 비밀번호, 초기 PIN 등은 저장소가 아닌 로컬 `work_ledger/supabase/CREDENTIALS.md` 에만 있습니다.
