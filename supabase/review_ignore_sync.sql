-- =============================================================
-- 가계부 (household-ledger) — 확인함 '제외' 차단 패턴 서버 동기화 + 원천 차단 SQL (3단계)
--
-- 무엇을 하나요
--   · 1단계(읽기 전용): 지금 DB 에 있는 ledger_session 과 알림 수집(웹훅) 함수의 실제 이름·인자·본문을 확인합니다.
--     아무것도 바꾸지 않습니다. 저장소에 DB 전체 스키마가 없으므로 가짜 create or replace 로 기존 웹훅 함수를
--     덮어쓰지 않습니다.
--   · 2단계(바로 실행 가능 · 여러 번 실행해도 안전): 아래 4개를 만듭니다.
--       테이블  public.ledger_ignore_rules        (소유자 owner 스코프 기준 · 패턴 · 생성 시각)
--       RPC     public.ledger_ignore_rules_get(p_token)          → 앱 로그인 직후·확인함 열 때 차단 패턴 목록 병합
--       RPC     public.ledger_ignore_rule_add(p_token, p_pattern) → 확인함 '제외'(자동 제외 ON) 시 패턴 추가
--       RPC     public.ledger_ignore_rule_delete(p_token, p_id)   → '수집 제외 규칙' 삭제 시 패턴 제거
--       도우미  public.ledger_ignore_match(p_text) → 3단계 웹훅 원천 차단에서 쓰는 ILIKE 매칭 헬퍼
--     SQL 을 실행하지 않아도 앱은 이전처럼 "로컬만 적용"으로 정상 동작합니다
--     (확인함에 '로컬만 적용 (SQL 미적용)' 배지가 뜸).
--   · 3단계(선택 · 원천 차단): 1단계에서 확인한 실제 알림 수집(웹훅) 함수 본문 안, 알림을 저장(insert)하기
--     직전에 차단 패턴과 일치하면 저장하지 않고 { ok: true, ignored: true } 로 바로 반환하는 짧은 조각을 더합니다.
--     이 단계를 하면 MacroDroid 웹훅 단계에서 아예 DB 에 들어오지 않아 앱 밖 알림도 원천 차단됩니다.
--
-- 사용법
--   Supabase Dashboard → SQL Editor 에서 단계별로 복사해 실행(Run)하세요.
--   · 권한: 앱은 publishable(anon) 키로 REST RPC 를 호출합니다. 테이블은 RLS ON + 정책 없음 + 권한 회수,
--     RPC 는 SECURITY DEFINER + anon 실행 권한만 줍니다. date 스코프(공유 PIN) 토큰은 반드시 거부됩니다.
--   · 2단계 상단의 ledger_ignore_is_owner() 안 ledger_session 호출 한 줄이 실제 함수 이름·인자와 다르면
--     그 한 줄만 맞춰 주세요 (기존 user_prefs_sync.sql 과 같은 방식).
-- =============================================================


-- =============================================================
-- 1단계 — 읽기 전용 확인 (그대로 실행 · 데이터 변경 없음)
-- =============================================================

-- 1-1) 개인 세션 확인 RPC 의 시그니처 확인 (2단계 helper 가 이 함수를 호출합니다)
select n.nspname as schema_name, p.proname, pg_get_function_identity_arguments(p.oid) as args,
       pg_get_function_result(p.oid) as returns
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in ('ledger_session', 'ledger_prefs_is_owner')
order by p.proname;

-- 1-2) 알림 수집(웹훅)·확인함 관련 함수 목록 (3단계에서 패치할 웹훅 함수 이름 찾기)
select p.proname, pg_get_function_identity_arguments(p.oid) as args, pg_get_function_result(p.oid) as returns
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and (p.proname ilike '%ingest%' or p.proname ilike '%webhook%' or p.proname ilike '%noti%'
       or p.proname ilike '%review%' or p.proname ilike '%macro%')
order by p.proname;

-- 1-3) 위에서 찾은 웹훅/수집 함수의 실제 본문 보기 (예: ingest_notification — 이름이 다르면 그 이름으로 바꿔 실행)
select pg_get_functiondef(p.oid) as ingest_notification_def
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'ingest_notification'
limit 1;

-- 1-4) 이미 만든 테이블·함수가 있는지 확인 (재실행 안전 확인용)
select table_name from information_schema.tables
where table_schema = 'public' and table_name like 'ledger_ignore%';

-- 1-5) 확인함 거래가 저장되는 ledger_transactions 컬럼 확인 (웹훅 패치 시 제목·본문에 해당하는 인자/컬럼 판단용)
select column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public' and table_name = 'ledger_transactions'
order by ordinal_position;


-- =============================================================
-- 2단계 — 테이블 · RPC 생성 (그대로 실행 · 여러 번 실행해도 안전)
-- =============================================================

-- 2-1) 차단 패턴 테이블 (소유자/계정 스코프 기준 · 단일 소유자 가계부라 owner_scope default 'owner')
create table if not exists public.ledger_ignore_rules (
  id uuid primary key default gen_random_uuid(),
  owner_scope text not null default 'owner' check (owner_scope = 'owner'),
  pattern text not null check (char_length(btrim(pattern)) between 1 and 60),
  pattern_key text not null,
  created_at timestamptz not null default now(),
  unique (owner_scope, pattern_key)
);

alter table public.ledger_ignore_rules enable row level security;

-- 정책 없음 유지 (재실행 시 누군가 추가한 정책도 제거)
do $$
declare pol record;
begin
  for pol in select polname from pg_policy where polrelid = 'public.ledger_ignore_rules'::regclass loop
    execute format('drop policy if exists %I on public.ledger_ignore_rules', pol.polname);
  end loop;
end $$;

revoke all on table public.ledger_ignore_rules from public;
revoke all on table public.ledger_ignore_rules from anon;
revoke all on table public.ledger_ignore_rules from authenticated;

-- 2-2) 세션 검증 helper (owner 스코프만 허용 · date 토큰 거부)
--      ★ 실제 ledger_session 시그니처가 다르면 아래 execute 한 줄만 맞춰 주세요.
create or replace function public.ledger_ignore_is_owner(p_token text)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v jsonb;
begin
  if p_token is null or length(btrim(p_token)) < 10 then
    return false;
  end if;
  begin
    execute 'select to_jsonb(s) from public.ledger_session($1) s' into v using p_token;
  exception when others then
    return false;
  end;
  if v is null then return false; end if;
  return coalesce((v->>'ok')::boolean, false) = true
     and coalesce(v->>'scope', '') = 'owner';
end;
$$;

-- 2-3) 규칙 목록 읽기 → { ok:true, rules:[{id, pattern, created_at}] } | { ok:false, error:'auth' }
create or replace function public.ledger_ignore_rules_get(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_rules jsonb;
begin
  if not public.ledger_ignore_is_owner(p_token) then
    return jsonb_build_object('ok', false, 'error', 'auth');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'pattern', r.pattern, 'created_at', r.created_at) order by r.created_at), '[]'::jsonb)
    into v_rules
  from public.ledger_ignore_rules r
  where r.owner_scope = 'owner';
  return jsonb_build_object('ok', true, 'rules', v_rules);
end;
$$;

-- 2-4) 규칙 추가 (이미 같은 패턴이 있으면 기존 규칙을 그대로 반환 · existed:true)
--      → { ok:true, rule:{id, pattern, created_at}, existed:boolean } | { ok:false, error:'auth'|'bad_pattern' }
create or replace function public.ledger_ignore_rule_add(p_token text, p_pattern text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_pat text := left(btrim(coalesce(p_pattern, '')), 60);
  v_key text;
  v_row public.ledger_ignore_rules;
  v_existed boolean := false;
begin
  if not public.ledger_ignore_is_owner(p_token) then
    return jsonb_build_object('ok', false, 'error', 'auth');
  end if;
  if v_pat is null or v_pat = '' then
    return jsonb_build_object('ok', false, 'error', 'bad_pattern');
  end if;
  v_key := lower(regexp_replace(v_pat, '\s+', ' ', 'g'));
  select * into v_row from public.ledger_ignore_rules r
   where r.owner_scope = 'owner' and r.pattern_key = v_key;
  if found then
    v_existed := true;
  else
    insert into public.ledger_ignore_rules (owner_scope, pattern, pattern_key)
    values ('owner', v_pat, v_key)
    on conflict (owner_scope, pattern_key) do update set pattern = excluded.pattern
    returning * into v_row;
  end if;
  return jsonb_build_object(
    'ok', true,
    'rule', jsonb_build_object('id', v_row.id, 'pattern', v_row.pattern, 'created_at', v_row.created_at),
    'existed', v_existed
  );
end;
$$;

-- 2-5) 규칙 삭제 → { ok:true, deleted:boolean } | { ok:false, error:'auth' }
create or replace function public.ledger_ignore_rule_delete(p_token text, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_deleted boolean := false;
begin
  if not public.ledger_ignore_is_owner(p_token) then
    return jsonb_build_object('ok', false, 'error', 'auth');
  end if;
  delete from public.ledger_ignore_rules r
   where r.owner_scope = 'owner' and r.id = p_id;
  v_deleted := found;
  return jsonb_build_object('ok', true, 'deleted', v_deleted);
end;
$$;

-- 2-6) 원천 차단 매칭 helper (3단계 웹훅 패치에서 호출)
--      패턴 안의 %, _, ! 는 와일드카드가 아니라 글자 그대로 매칭되도록 escape
create or replace function public.ledger_ignore_match(p_text text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.ledger_ignore_rules r
    where r.owner_scope = 'owner'
      and length(btrim(r.pattern)) > 0
      and coalesce(p_text, '') ilike (
        '%' || replace(replace(replace(r.pattern, '!', '!!'), '%', '!%'), '_', '!_') || '%'
      ) escape '!'
  );
$$;

-- 2-7) 권한 (anon 실행만 허용 · internal helper 는 아무에게도 직접 실행 권한 없음)
revoke all on function public.ledger_ignore_is_owner(text) from public;
revoke all on function public.ledger_ignore_is_owner(text) from anon;
revoke all on function public.ledger_ignore_is_owner(text) from authenticated;

revoke all on function public.ledger_ignore_match(text) from public;
revoke all on function public.ledger_ignore_match(text) from anon;
revoke all on function public.ledger_ignore_match(text) from authenticated;

revoke all on function public.ledger_ignore_rules_get(text) from public;
revoke all on function public.ledger_ignore_rules_get(text) from authenticated;
grant execute on function public.ledger_ignore_rules_get(text) to anon;

revoke all on function public.ledger_ignore_rule_add(text, text) from public;
revoke all on function public.ledger_ignore_rule_add(text, text) from authenticated;
grant execute on function public.ledger_ignore_rule_add(text, text) to anon;

revoke all on function public.ledger_ignore_rule_delete(text, uuid) from public;
revoke all on function public.ledger_ignore_rule_delete(text, uuid) from authenticated;
grant execute on function public.ledger_ignore_rule_delete(text, uuid) to anon;

-- PostgREST 스키마 캐시 갱신
notify pgrst, 'reload schema';

-- 2-8) 실행 후 확인 (선택)
--   select public.ledger_ignore_rules_get('아무토큰');
--     → {"ok": false, "error": "auth"} 가 나오면 정상 (존재하지 않는 토큰 거부)
--   앱에서 개인 PIN 로그인 → 알림 확인함 상단 배지가 '로컬만 적용 (SQL 미적용)' →
--   '☁️ 서버 자동 차단 연동됨' 으로 바뀌면 2단계 완료.


-- =============================================================
-- 3단계 — MacroDroid 웹훅 원천 차단 패치 조각 (선택 · 직접 패치)
-- =============================================================
--
--   이 저장소에는 기존 웹훅/알림 수집 함수(예: public.ingest_notification)의 전체 본문이 없으므로
--   여기서 함수를 통째로 덮어쓰지 않습니다. 1단계 1-2)·1-3) 출력에서 실제 함수 이름과 본문을 확인한 뒤
--   SQL Editor 에서 그 함수를 CREATE OR REPLACE 로 다시 정의하면서 아래 조각을 "알림 저장(insert) 직전"에 넣습니다.
--
--   (1) 알림 본문을 저장하기 전, 패턴과 일치하면 즉시 종료 — 거래·확인함 행을 만들지 않음
--
--       -- p_title · p_body 는 실제 함수의 제목/본문 인자 이름으로 맞추세요 (예: p_title, p_body / p_not_title, p_notification)
--       if public.ledger_ignore_match(coalesce(p_title, '') || ' ' || coalesce(p_body, '')) then
--         return jsonb_build_object('ok', true, 'ignored', true);
--       end if;
--
--   (2) 함수의 반환 타입이 jsonb 가 아니어도(예: void, text) 보통 jsonb 를 반환하도록 되어 있습니다.
--       1단계 1-3) 의 'returns' 가 jsonb 인지 확인하고, 아니라면 반환 형식에 맞춰 { ok:true, ignored:true } 대신
--       해당 타입(예: void)이면 `return;` 으로 바꾸면 됩니다 (앱은 웹훅 응답의 ignored 여부를 보지 않아도 동작).
--
--   (3) 같은 조각은 title/body 가 합쳐진 원문(예: p_body 하나)만 검사해도 됩니다. 차단 패턴은 확인함 '제외'에서
--       '앞으로 이 패턴이 들어간 알림은 자동 제외'를 켜면 ledger_ignore_rule_add 로 서버에 올라가므로,
--       이 패치 이후에는 MacroDroid 웹훅 단계에서 같은 패턴의 광고·알림이 DB 에 아예 저장되지 않습니다.
--
--   (4) 패치 후 테스트 (앱에서 패턴을 하나 등록한 뒤, 기존에 쓰던 웹훅 curl 예시로):
--       - 패턴이 들어간 본문으로 호출 → HTTP 200 · {"ok": true, "ignored": true} 응답, ledger_transactions / 확인함에 새 행 없음
--       - 패턴이 없는 본문으로 호출 → 기존과 똑같이 저장됨
--
--   (5) 되돌리기: 1단계 1-3) 에서 받은 원래 함수 본문으로 다시 CREATE OR REPLACE 하면 원상복구됩니다.
-- =============================================================
