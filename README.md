# 가계부 (household-ledger)

토스 스타일 개인 가계부 — GitHub Pages 정적 웹앱 + Supabase 백엔드.
PIN 잠금, MacroDroid 결제 알림 자동입력, 카드사 명세서(엑셀/CSV) 가져오기, 데이트통장 분류를 지원합니다.

- 개인 가계부: https://tmdals6563-lgtm.github.io/household-ledger/
- 둘만의 기록·전국 지도 앱은 별도 저장소 [our-log](https://github.com/tmdals6563-lgtm/our-log) (https://tmdals6563-lgtm.github.io/our-log/)로 분리했습니다. 같은 Supabase 프로젝트·DB를 공유하며, 이 가계부에는 해당 앱의 링크·안내 문구가 없습니다.

## 구성

| 파일 | 설명 |
| --- | --- |
| `index.html` | 개인 가계부 앱 셸 (단일 페이지, PWA 메타·manifest 연결) |
| `app.js` | 대시보드·거래·자산·확인함·명세서 가져오기·설정(개인 PIN 변경), 예산·카테고리별 예산·연간 결산 리포트·카드 실적·6개월 추이·고정 템플릿·할부 완납 예정표·거래 고급 필터·CSV·설정 클라우드 동기화·PWA 등록 |
| `styles.css` | 토스 스타일 공통 UI (PC·모바일 반응형) |
| `config.js` | Supabase URL + 공개용 publishable 키만 |
| `manifest.webmanifest` | PWA 매니페스트 (name·short_name `가계부`, standalone, 테마 `#3182f6`) |
| `sw.js` | 서비스 워커 — 정적 앱 셸만 캐시(네트워크 우선/오프라인 폴백), Supabase·외부·비-GET 요청은 캐시하지 않음 |
| `icons/` | PWA 아이콘 4종 (192·512·maskable 512·apple-touch-icon 180) |
| `favicon.svg` | 파비콘 (아이콘 원본 디자인) |
| `vendor/xlsx.full.min.js` | SheetJS (브라우저에서 엑셀/CSV 파싱) |
| `supabase/user_prefs_sync.sql` | (선택) 설정 클라우드 동기화용 SQL — Supabase SQL Editor에 한 번 실행 (재실행 안전, 기존 테이블/RPC 미변경). 미실행 시 앱은 "로컬 전용" 으로 정상 동작 |
| `supabase/fix_import_canceled.sql` | (선택) 명세서 가져오기 취소건이 DB에 `canceled=false`로 저장된 문제를 고치는 2단계 SQL 가이드 — ①함수·컬럼 읽기 전용 확인 ②취소일 메모 거래 일괄 보정 UPDATE ③`ledger_import_bulk` 본문 패치 조각(직접 실행하지 말고 단계별로 SQL Editor에서 실행) |
| `supabase/review_ignore_sync.sql` | (선택) 확인함 '제외' 차단 패턴 서버 동기화 + MacroDroid 웹훅 원천 차단 3단계 SQL — ①읽기 전용 확인 ②`ledger_ignore_rules` 테이블·`ledger_ignore_rules_get`/`ledger_ignore_rule_add`/`ledger_ignore_rule_delete`/`ledger_ignore_match` RPC ③웹훅 함수 패치 조각. 미적용 시 앱은 '로컬만 적용'으로 정상 동작 |

## 기기에만 저장되는 설정 (localStorage) · 선택 클라우드 동기화

DB 스키마를 바꾸지 않고 아래 값은 브라우저 `localStorage`(`ledger.prefs.v1`)에 먼저 저장합니다.
설정 탭의 **JSON 설정 백업/복원** 버튼으로 기기 이전·초기화 전에 옮길 수 있습니다.

- 월 목표 예산, 카테고리별 예산, 카드별 목표 실적·결제일 보완값, 실적 제외 거래 목록
- 고정 지출·수입 템플릿과 템플릿별 등록 월 기록 (등록 시 기존 `ledger_tx_add` RPC로 실제 거래 등록)

`supabase/user_prefs_sync.sql` 을 Supabase SQL Editor에서 한 번 실행하면 위 값이 `ledger_user_prefs` 테이블에
`ledger_prefs_get` / `ledger_prefs_set` RPC 로 동기화되어 폰·PC에서 같은 설정을 씁니다(변경 시 1.5초 디바운스 업로드,
`updated_at` 비교로 최신 값 병합). SQL을 실행하지 않으면 RPC 오류 없이 조용히 로컬 전용 모드로 동작합니다.

## 명세서 가져오기

카드사·은행 엑셀/CSV의 1~10행 사이에서 `거래일(승인일)`·`가맹점명`·`금액(승인금액)` 헤더가 모인 행을 자동 탐지합니다.
현대카드 `실시간 이용내역`(1행 제목·2행 소제목·3행 헤더)처럼 제목 행이 있어도 헤더를 찾고,
`승인시각`·`취소일`·`승인구분(취소/부분취소)`·`할부개월`·`카드종류`·`이용구분`·`카드구분`·`승인번호` 열을 자동 매핑합니다.
취소 거래는 취소 표시로, 카드종류 값은 계좌 키워드 매칭에 활용합니다.

## 보안

- Supabase 테이블은 모두 RLS ON + 정책 없음 + anon 권한 회수 → `SECURITY DEFINER` RPC 로만 접근합니다.
- PIN 원문은 저장하지 않고 솔트 + SHA-256 해시로 검증하며, 로그인 후 발급되는 랜덤 세션 토큰(DB에는 해시만 저장)으로 RPC 를 호출합니다.
- 공유 PIN(`ledger_date_login`)은 개인 PIN과 분리된 `date` 스코프 토큰만 발급합니다. `ledger_date_view` RPC 는 `is_date_shared = true` 인 계좌·카드의 잔액과 내역만 반환하며, 개인 지출·수입·자산·대출은 서버 수준에서 조회되지 않습니다. `date` 토큰으로 개인 전용 RPC(계좌·거래 목록·설정 등)를 호출하면 모두 `auth` 로 거부됩니다.
- 기록(`ledger_date_memories`)·사진(`ledger_date_memory_photos`)·거래 연결(`ledger_transactions.memory_id`)도 RPC(`ledger_date_memory_*`, `ledger_date_photo_*`, `ledger_date_tx_link`)로만 접근합니다. `ledger_date_tx_link` 는 데이트통장에 공유된 거래만 연결할 수 있습니다.
- 기록 위치는 행정구역(`sido`·`sigungu` text, **2026-07-01 개편 기준 16개 시·도 표준명**·시·군·구 254개 목록 또는 `해외` 자유 입력)으로 기록하며, `ledger_date_view` 가 함께 반환하고 `ledger_date_memory_save` 가 `ledger_date_sigungu_ok` 로 검증합니다(잘못된 지역은 `bad_region`).
- 행정구역 제약·검증 함수 마이그레이션: `work_ledger/supabase/date_region_map_2026.sql`(2026 개편 반영, `schema.sql`·`date_memories.sql`·`date_region_map.sql` 동기화).
- `webhook_secret`, DB 비밀번호, 초기 PIN 등은 저장소가 아닌 로컬 `work_ledger/supabase/CREDENTIALS.md` 에만 있습니다.

## v20 추가 기능 (v19 유지 + 빠진 기능만 · 2026-12-25)

`ledger_v20.js` 모듈이 v19 위에 아래 기능만 더합니다. 저장은 브라우저 `localStorage`의 **`ledger_v20_v1`** 전용 키(DB 스키마·RPC 변경 없음, v19 `ledger.prefs.v1`과 분리). 설정 → 고정비·목표·사업 경비(v20) 카드에서 JSON 내보내기/불러오기, 맨 아래 위험 영역에서 2단계 확인 초기화.

- **⑦ 사업 경비**: 거래 모달의 "🧾 사업 경비로 표시" 토글(같은 가맹점은 기억해 다음 거래에 자동 체크 제안 → 거래내역에 `사업`/`사업?` 배지). 대시보드 "사업 경비 제외" 스위치를 켜면 지출 통계·예산 진행률·카테고리별 지출·6개월 추이에서 사업 경비가 빠집니다(쓸 수 있는 돈·예상 잔액은 실제 잔액 기준 그대로). 대시보드 카드에서 연도별 **사업 경비만 CSV(UTF-8 BOM)** 내보내기.
- **⑤ 돈 모으기 목표**(`목표` 탭): 목표명·목표 금액·기한·종류(저축/비상·경조사/대출 상환). 비상·경조사 기본 제안(최근 3개월 평균 지출×3, 기한 1년). 남은 금액·달성률 바·기한까지 매달 넣어야 하는 금액 자동 계산. 대시보드 **월말 결산 남은 돈 나누기**에서 목표별 배분 기록.
- **② 쓸 수 있는 돈**: 예상 잔액 − 비가용자금을 대시보드 카드로 분리 강조.
- **③ 고정비**(`고정비` 탭): 고정 지출 + 구독 + 할부 월 상환 + 대출 이자 = **매달 고정으로 나가는 돈** 총액, 항목 추가/삭제, 구독만 모아 보기, 할부 완납 예정, 대출 잔액 감소 추이(월별 자동 스냅샷). 대시보드에 요약 카드.
- **⑥ 카테고리 6개월 추이 → 가맹점 드릴다운**: 최근 6개월 추이 카드 안에 분야별 미니 막대(월평균 수입·지출 포함) — 분야를 누르면 그 안의 가맹점별 합계.
- **⑧ 명세서 가져오기**: 처음엔 최근 3개월부터 가져오라는 안내 1줄.
- **⑨ 설정**: 웹훅 URL·앱 키(apikey)·webhook_secret·헤더·본문·curl을 `••••••••`로 기본 가림 — `[보기]`를 누를 때만 DOM에 표시(설정을 떠나면 다시 가림), 복사 버튼은 가림 상태에서도 동작. 비밀번호 변경칸은 빈 password 입력. 맨 아래 빨간 **위험 영역**(v20 초기화 2단계 확인, 계좌·카테고리 삭제로 이동).
- **⑩ 화면**: 1280px PC에서 본문 폭 1240px, 거래내역 카테고리 칩 가로 스크롤 + 우측 페이드/`›` 힌트. 기본 텍스트 대비 상향(--sub #566270, --muted #667380, --blue #1b64da, --red #c8323f, --green #0b7a63).

검증: `work_ledger/test/local_v20_mock.js`(로컬 목, 113/113), `work_ledger/test/verify_v20_live.js`(실서버 읽기 전용, 쓰기 RPC 0).

## v21 추가 기능 — 확인함 알림 묶기·제외·복구함 (2026-12-25)

- **묶어보기**: 확인함 상단 `개별 보기 / 묶어보기` 세그먼트. `normalizeMerchantBrand` + 잡음 토큰(`[Web발신]`·날짜·금액·승인·취소 등) 제거 키로 비슷한 알림 2건 이상을 자동 묶고, 그룹 카드에서 대표 이름·N건·총액·접기/펼치기(항목 체크)·원클릭 카테고리 칩(추천 1순위 + 최근 지출)으로 유효 거래를 한 번에 `ledger_tx_update` 분류(+ 규칙 자동 학습 시 원본 가맹점명별 `ledger_rule_save`, 계좌·금액 비면 건너뜀 건수 토스트).
- **제외 + 차단 패턴 자동 학습**: 개별 카드·펼친 항목·그룹 카드의 `제외` → 패턴 편집 시트(기본값은 광고 키워드/가맹점명) → DB는 지우지 않고 `localStorage` `ledger.reviewIgnore.v1`에 차단 패턴과 임시 보관 스냅샷 저장. 같은 패턴의 다른 알림은 같은 토스트 안내와 함께 같이 숨김.
- **복구함**: 확인함 상단 `복구함 (N)` → `수집 제외 규칙 (N개)` 보기·삭제(삭제 시 그 패턴으로 숨긴 알림 복귀), 임시 보관함(가맹점·금액·날짜·제외 사유·제외 시각), `복구`(패턴 자동 제외였으면 `allowIds` 단일 예외로 다시 숨겨지지 않음), `영구 삭제`/`전체 비우기`(`ledger_tx_delete` 호출), 30일 지난 기록 자동 정리.
- **서버 차단 규칙 연동(선택)**: `supabase/review_ignore_sync.sql`을 적용하면 `ledger_ignore_rules_get / ledger_ignore_rule_add / ledger_ignore_rule_delete`로 패턴을 동기화하고 3단계 패치로 MacroDroid 웹훅 단계에서 원천 차단한다. 확인함·복구함에 `☁️ 서버 자동 차단 연동됨` / `📱 로컬만 적용 (SQL 미적용)` 배지 표시, 미적용이면 조용히 로컬 전용 폴백.
