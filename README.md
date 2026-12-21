# 가계부 (household-ledger)

토스 스타일 개인 가계부 — GitHub Pages 정적 웹앱 + Supabase 백엔드.
PIN 잠금, 데이트통장 공유 뷰(서버 격리), MacroDroid 결제 알림 자동입력, 카드사 명세서(엑셀/CSV) 가져오기를 지원합니다.

- 사이트: https://tmdals6563-lgtm.github.io/household-ledger/
- 데이트통장 공유 링크: https://tmdals6563-lgtm.github.io/household-ledger/?view=date

## 구성

| 파일 | 설명 |
| --- | --- |
| `index.html` | 앱 셸 (단일 페이지) |
| `styles.css` | 토스 스타일 UI (PC·모바일 반응형) |
| `app.js` | 대시보드·거래·자산·확인함·데이트통장·명세서 가져오기·설정 |
| `config.js` | Supabase URL + 공개용 publishable 키만 |
| `vendor/xlsx.full.min.js` | SheetJS (브라우저에서 엑셀/CSV 파싱) |

## 보안

- Supabase 테이블은 모두 RLS ON + 정책 없음 + anon 권한 회수 → `SECURITY DEFINER` RPC 로만 접근합니다.
- PIN 원문은 저장하지 않고 솔트 + SHA-256 해시로 검증하며, 로그인 후 발급되는 랜덤 세션 토큰(DB에는 해시만 저장)으로 RPC 를 호출합니다.
- 데이트통장 공유 뷰(`?view=date`)는 전용 PIN → `date` 스코프 토큰으로만 동작하며, `ledger_date_view` RPC 가 `is_date_shared = true` 인 계좌/카드의 잔액과 내역만 반환합니다. 개인 지출·수입·자산·대출은 서버 수준에서 조회되지 않습니다.
- `webhook_secret`, DB 비밀번호, 초기 PIN 등은 저장소가 아닌 로컬 `work_ledger/supabase/CREDENTIALS.md` 에만 있습니다.
