-- =============================================================
-- 가계부 (household-ledger) — 명세서 가져오기(ledger_import_bulk) 취소건 자동 저장 수정 가이드
--
-- 배경
--   명세서 가져오기(RPC ledger_import_bulk)가 행의 canceled:true 를 받아도 DB 에는
--   canceled = false 로 저장하는 문제가 있어서, 취소일 메모가 있는 취소 거래가
--   DB 에 '취소 아님'으로 남습니다.
--   (앱의 통계·표시는 메모의 '취소일 …'/'명세서 취소' 문구를 보고 취소로 판별하므로
--    화면 집계는 맞게 나오지만, DB 에는 canceled=false 로 남아 있습니다.)
--
-- 사용법 (2단계 필수 → 3단계 선택)
--   이 파일은 "한 번에 통째로 실행"하는 스크립트가 아닙니다.
--   Supabase Dashboard → SQL Editor 에서 아래 단계를 하나씩 복사해 실행하세요.
--   · 1단계(읽기 전용): 지금 DB에 들어 있는 ledger_import_bulk 실제 함수 본문과
--     ledger_transactions 의 취소 컬럼명을 확인합니다. (아무것도 바꾸지 않음)
--   · 2단계(바로 실행 가능): 이미 canceled=false 로 잘못 저장된 취소일 메모 거래를
--     일괄 보정합니다. 먼저 미리보기 SELECT 로 건수를 확인한 뒤 UPDATE 주석을 풀어 실행.
--   · 3단계(선택 · 원인 제거): 1단계에서 확인한 실제 함수 본문에 canceled 저장을
--     추가합니다. 이 저장소에는 기존 함수 전체 본문이 없으므로 가짜로 전체 함수를
--     덮어쓰지 않습니다. 1단계 출력을 바탕으로 조각만 더하는 방법을 적었습니다.
--
-- 안전 안내
--   · 모두 SQL Editor(owner/postgres)에서 실행 — ledger_transactions 는 RLS ON + 정책 없음
--     이라 anon 키로는 읽기도/쓰기도 되지 않습니다. SQL Editor 에서만 동작합니다.
--   · 2단계 UPDATE 는 조건에 맞는 행만 canceled=true, needs_review=false 로 바꿉니다.
--     되돌리기용 백업 쿼리와 복구 쿼리를 함께 적었습니다.
-- =============================================================


-- =============================================================
-- 1단계 — 읽기 전용 확인 (그대로 실행 · 데이터 변경 없음)
-- =============================================================

-- 1-1) 지금 DB에 저장된 ledger_import_bulk 함수 본문 전체 보기
--      (함수 시그니처: ledger_import_bulk(text, jsonb) — 앱은 p_token, p_rows 로 호출)
select pg_get_functiondef('public.ledger_import_bulk(text, jsonb)'::regprocedure) as ledger_import_bulk_def;

-- 1-2) ledger_transactions 의 취소 관련 컬럼명 확인
select column_name, data_type, column_default, is_nullable
from information_schema.columns
where table_schema = 'public'
  and table_name = 'ledger_transactions'
  and column_name ilike '%cancel%';

-- 1-3) ledger_transactions 전체 컬럼 목록 (canceled / needs_review 컬럼명이 다를 때 대조용)
select ordinal_position, column_name, data_type, column_default
from information_schema.columns
where table_schema = 'public'
  and table_name = 'ledger_transactions'
order by ordinal_position;


-- =============================================================
-- 2단계 — 이미 canceled=false 로 저장된 '취소일 메모' 거래 일괄 보정 (바로 실행 가능)
--   대상: canceled = false 이면서 메모에 '취소일 …' 또는 '명세서 취소' 가 있고
--         '환불' 이 아닌 거래 (앱 isTxCanceled 와 같은 기준)
-- =============================================================

-- 2-1) 미리보기 — 몇 건인지, 어떤 거래인지 먼저 확인 (읽기 전용)
select id, occurred_at, merchant, amount, type, memo, canceled, needs_review
from public.ledger_transactions
where canceled = false
  and (memo ~ '(취소일[[:space:]]+|명세서 취소)' and memo !~ '환불')
order by occurred_at desc;

-- 2-2) 건수 확인
select count(*) as fix_target_count
from public.ledger_transactions
where canceled = false
  and (memo ~ '(취소일[[:space:]]+|명세서 취소)' and memo !~ '환불');

-- 2-3) 되돌리기용 백업 (권장 · 한 번만 실행, 이미 있으면 유지)
-- create table if not exists public.ledger_cancel_fix_backup_202612 as
-- select id, canceled, needs_review
-- from public.ledger_transactions
-- where canceled = false
--   and (memo ~ '(취소일[[:space:]]+|명세서 취소)' and memo !~ '환불');

-- 2-4) ★ 실제 보정 UPDATE — 2-2 건수를 확인한 뒤 아래 4줄의 주석(--)을 지우고 실행
-- begin;
-- update public.ledger_transactions
-- set canceled = true,
--     needs_review = false
-- where canceled = false
--   and (memo ~ '(취소일[[:space:]]+|명세서 취소)' and memo !~ '환불');
-- commit;

-- 2-5) 실행 후 확인 — 0 이 나오면 모두 보정됨
select count(*) as remaining_canceled_memo_false
from public.ledger_transactions
where canceled = false
  and (memo ~ '(취소일[[:space:]]+|명세서 취소)' and memo !~ '환불');

-- 2-6) 되돌리기 (보정이 잘못됐다 싶을 때만)
--  · 2-3 백업 테이블을 만들었다면:
-- update public.ledger_transactions t
-- set canceled = b.canceled, needs_review = b.needs_review
-- from public.ledger_cancel_fix_backup_202612 b
-- where t.id = b.id;
--  · 백업 없이 되돌리려면 2-1 미리보기에서 메모한 id 목록으로:
-- update public.ledger_transactions
-- set canceled = false
-- where id in ('여기에', 'id', '목록');


-- =============================================================
-- 3단계 (선택) — ledger_import_bulk 함수가 canceled 를 저장하도록 본문 패치
--
-- ⚠ 이 저장소에는 기존 함수 전체 본문이 없어서, 여기서 전체 create or replace function 을
--   새로 쓰지 않습니다(기존 인증·중복 방지·자동 분류·반환값을 덮어쓰면 위험).
--   대신 1-1)에서 확인한 실제 본문을 그대로 복사해 아래 부분만 고쳐 실행하세요.
-- =============================================================

-- [방법]
--  A. 1-1) 결과(ledger_import_bulk_def)를 복사해 SQL Editor 새 창에 붙여넣는다.
--  B. 본문에서 INSERT INTO public.ledger_transactions ( ... ) 부분을 찾는다.
--  C. 아래 [추가할 컬럼/값]처럼 canceled 컬럼과 값을 더한다.
--     · 취소 입력은 p_rows 의 각 행(jsonb)에 canceled: true/false 로 들어옵니다.
--       (앱 runImport → rows: { occurred_at, type, amount, merchant, account_id,
--         installment_months, memo, canceled } → rpc('ledger_import_bulk', { p_token, p_rows }))
--     · 행 변수 이름은 실제 본문에서 p_rows 를 풀어 쓰는 변수명(예: v_row, r, elem)에 맞춘다.
--     · needs_review 변수 이름도 실제 본문에 맞춘다(아래 v_needs_review 는 자리표시자).
--  D. 나머지 부분(세션 확인, 중복 거래 건너뜀, 규칙 자동 분류, needs_review 계산, 반환 jsonb)은
--     원문 그대로 둔 채 create or replace function ... 전체를 실행한다.
--  E. 실행 후 2-5) 쿼리와 함께, 명세서를 다시 가져오기(또는 정정 후 새 취소거래 1건)로
--     canceled = true 로 저장되는지 확인한다.

-- [추가할 컬럼/값 — INSERT 부분 코드 조각 예시]
--   insert into public.ledger_transactions (
--     occurred_at, type, amount, merchant, category_id, account_id, to_account_id,
--     memo, installment_months,
--     needs_review,
--     canceled                        -- ★ 추가: 취소 플래그 컬럼
--   )
--   values (
--     ...,
--     case when coalesce((v_row->>'canceled')::boolean, false)
--          then false                 -- ★ 취소건은 확인함에 쌓지 않음
--          else v_needs_review        -- 기존 값 그대로
--     end,
--     coalesce((v_row->>'canceled')::boolean, false)   -- ★ 추가: 입력값 canceled 저장
--   );
--
--   · 컬럼명이 canceled 가 아니면(1-2 결과 기준) 그 이름으로 바꾼다.
--   · INSERT ... SELECT 형태라면 SELECT 목록에 같은 두 표현을 넣는다.
--   · 취소건의 카테고리·금액 계산은 기존 그대로 두어도 된다.
--   · 이 패치를 적용하지 않아도 앱은 메모 문구로 취소를 판별하므로 통계는 맞게 나오고,
--     앞으로 들어오는 취소건은 앱(syncImportedCanceled)이 가져오기 직후 canceled:true 로
--     자동 보정합니다. 이 SQL 패치는 그 보정 없이도 DB에 처음부터 바르게 저장되게 하는 근본 수정입니다.

-- [적용 후 확인 쿼리]
-- select column_name from information_schema.columns
-- where table_schema = 'public' and table_name = 'ledger_transactions' and column_name ilike '%cancel%';
-- select id, merchant, amount, memo, canceled, needs_review
-- from public.ledger_transactions
-- where memo ~ '(취소일[[:space:]]+|명세서 취소)'
-- order by occurred_at desc
-- limit 10;
