# 가계부 (household-ledger)

토스 스타일 개인 가계부 — GitHub Pages 정적 웹앱 + Supabase 백엔드.
PIN 잠금, 「우리, 기록」(둘만의 순간·전국 지도 페이지), MacroDroid 결제 알림 자동입력, 카드사 명세서(엑셀/CSV) 가져오기를 지원합니다.

- 개인 가계부: https://tmdals6563-lgtm.github.io/household-ledger/
- **우리, 기록** (둘만의 순간 기록 · 전국 지도 전용 페이지): https://tmdals6563-lgtm.github.io/household-ledger/date.html
  (예전 공유 링크 `?view=date` 는 `date.html` 로 자동 이동합니다)

## 구성

| 파일 | 설명 |
| --- | --- |
| `index.html` | 개인 가계부 앱 셸 (단일 페이지, `?view=date` → `date.html` 리다이렉트) |
| `app.js` | 대시보드·거래·자산·확인함·데이트통장(계좌 분류·PIN)·명세서 가져오기·설정 |
| `date.html` | **우리, 기록** (순수 기록·지도 페이지, 개인 메뉴·데이트통장 내역 없음) — 홈 화면 추가용 메타·manifest·아이콘 |
| `date.js` | 기록 타임라인(가로형 컴팩트 카드 — 왼쪽 정사각 썸네일+오른쪽 텍스트, 작성·수정·삭제·사진 압축 업로드·검색/월/태그 필터) + **상세 모달**(왼쪽 컴팩트 사진+오른쪽 제목·기간·장소, 사진 클릭 라이트박스·이전/다음·썸네일 스트립) + **대한민국 시·도 / 시·군·구 색칠 지도 2단계 흐름**(로컬 SVG 번들·외부 요청 0 — Step 1:전국 **16개** 시·도 크게 보고 클릭/드롭다운으로 선택 + 요약·「다음 · {시·도} 시·군·구 보기 →」 버튼, ✈️ 해외 칩 · Step 2: 선택한 시·도의 시·군·구 지도 크게 펼침 + `← 전국 시·도로 돌아가기`·시·군·구 드롭다운, 라벨 자동 배치·섬 inset, 도장깨기 요약, 시·군·구 클릭으로 지역 프리필, 상세 모달 「🗺️ 지도에서 보기」는 해당 시·도 Step 2/해외는 Step 1 해외 패널로 바로 이동) |
| `date.css` | 우리, 기록 페이지 로즈 테마 스타일 (PC·모바일 반응형) + 가로형 기록 카드·컴팩트 상세 모달·라이트박스 + 색칠 지도·라벨·inset·지역 패널 스타일 |
| `data/korea-map-data.js` | **2026-07-01 행정구역 개편 기준 시·도 16 / 시·군·구 254 경계 로컬 번들**(약 440KB, `work_ledger/tools/build_korea_map.py` 로 생성). 원자료: vuski/admdongkor ver20261001 행정동 경계(통계청 SGIS 공공누리 제1유형 가공, CC BY 4.0) — 전남광주통합특별시(16 시·도), 인천광역시 2군·9구(제물포구·영종구·검단구·서해구·미추홀구 유지), 경기도 화성시 4개 일반구(만세구·효행구·병점구·동탄구), 강원·전북특별자치도, 세종특별자치시, 대구광역시 군위군 반영 |
| `styles.css` | 토스 스타일 공통 UI (PC·모바일 반응형) |
| `config.js` | Supabase URL + 공개용 publishable 키만 |
| `date-favicon.svg` · `date-icon-*.png` · `date-manifest.webmanifest` | 데이트 페이지 파비콘·홈 화면 아이콘·PWA manifest |
| `vendor/xlsx.full.min.js` | SheetJS (브라우저에서 엑셀/CSV 파싱) |

## 보안

- Supabase 테이블은 모두 RLS ON + 정책 없음 + anon 권한 회수 → `SECURITY DEFINER` RPC 로만 접근합니다.
- PIN 원문은 저장하지 않고 솔트 + SHA-256 해시로 검증하며, 로그인 후 발급되는 랜덤 세션 토큰(DB에는 해시만 저장)으로 RPC 를 호출합니다.
- 「우리, 기록」 페이지(`date.html`)는 전용 PIN(`ledger_date_login`) → `date` 스코프 토큰만 씁니다.
  `ledger_date_view` RPC 가 `is_date_shared = true` 인 계좌·카드의 잔액과 내역만 반환하며, 개인 지출·수입·자산·대출은 서버 수준에서 조회되지 않습니다. `date` 토큰으로 개인 전용 RPC(계좌·거래 목록·설정 등)를 호출하면 모두 `auth` 로 거부됩니다. 현재 `date.html` 프론트는 이 응답 중 `memories`(기록)만 사용합니다(순수 기록·지도 앱).
- 기록(`ledger_date_memories`)·사진(`ledger_date_memory_photos`, 최대 너비 1200px JPEG + 480px 썸네일 bytea)·거래 연결(`ledger_transactions.memory_id`)도 RPC(`ledger_date_memory_*`, `ledger_date_photo_*`, `ledger_date_tx_link`)로만 접근합니다. `ledger_date_tx_link` 는 데이트통장에 공유된 거래만 연결할 수 있습니다. DB 테이블·RPC는 그대로 유지하며, 「우리, 기록」 UI에서는 거래 연결 기능을 제거했습니다.
- 기록 위치는 행정구역(`sido`·`sigungu` text, **2026-07-01 개편 기준 16개 시·도 표준명**·시·군·구 254개 목록 또는 `해외` 자유 입력)으로 기록하며, `ledger_date_view` 가 함께 반환하고 `ledger_date_memory_save` 가 `ledger_date_sigungu_ok` 로 검증합니다(잘못된 지역은 `bad_region`). 지도는 외부 타일·지오코딩 서버 없이 로컬 SVG 번들만으로 그립니다(외부 요청 0).
- 행정구역 제약·검증 함수 마이그레이션: `work_ledger/supabase/date_region_map_2026.sql`(2026 개편 반영, `schema.sql`·`date_memories.sql`·`date_region_map.sql` 동기화).
- `webhook_secret`, DB 비밀번호, 초기 PIN 등은 저장소가 아닌 로컬 `work_ledger/supabase/CREDENTIALS.md` 에만 있습니다.
