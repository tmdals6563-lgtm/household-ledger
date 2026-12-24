-- =============================================================
-- 가계부 (household-ledger) 추가 설정 Supabase 동기화 SQL
-- 대상: 월 목표 예산 · 카테고리별 예산 · 카드 실적 설정 · 실적 제외 목록 · 고정 템플릿
--
-- 사용법
--   Supabase Dashboard → SQL Editor 에 이 파일을 통째로 붙여넣고 한 번 실행(Run).
--   여러 번 실행해도 안전한(idempotent) 스크립트입니다. 기존 테이블·RPC 는 건드리지 않습니다.
--   실행하지 않아도 앱은 이전처럼 이 기기(localStorage)에만 저장하는 "로컬 전용" 모드로 정상 동작합니다.
--
-- [실행 전 확인할 부분 — 솔직한 안내]
-- 1) 개인 세션 검증
--    이 SQL 은 앱이 이미 쓰는 개인 세션 확인 RPC `public.ledger_session(p_token text)` 가
--    JSON `{ "ok": true, "scope": "owner" }` 를 돌려준다고 가정합니다.
--    (app.js boot() 가 rpc('ledger_session', { p_token }) 결과의 scope === 'owner' 를 확인하는 방식 그대로입니다.)
--    - 실제 세션 검증 함수 이름/인자/반환 형태가 다르면, 아래 `ledger_prefs_is_owner` 함수 안의
--      `select to_jsonb(s) from public.ledger_session($1) s` 한 줄만 실제 함수에 맞게 바꾸면 됩니다.
--        · 함수 이름이 다르면  → public.다른함수($1)
--        · 반환형이 record(ok boolean, scope text) 여도  to_jsonb(s)->>'ok' / ->>'scope' 로 동작합니다.
--        · 세션 테이블을 직접 조회해야 하면 그 테이블에서 "토큰 해시 = crypt(...)" + "만료 전" + "scope = 'owner'" 조건으로 바꿔 주세요.
--    - ledger_session 이 없거나 오류가 나면 helper 는 false 를 돌려주고, 두 RPC 는 { ok:false, error:'auth' } 를 반환합니다.
--      이 경우 앱은 조용히 "로컬 전용" 배지로 표시됩니다. 위 한 줄을 확인해 주세요.
-- 2) date 스코프(공유 PIN) 토큰 거부
--    helper 는 `scope = 'owner'` 인 경우에만 true 를 돌려줍니다.
--    공유 PIN 으로 발급된 date 스코프 토큰은 ledger_session 이 { ok:true, scope:'date' } 를 돌려주므로 반드시 거부됩니다.
--    scope 값이 없는 응답도 거부합니다.
-- 3) 권한
--    앱은 publishable(anon) 키로 REST RPC 를 호출하므로 두 RPC 의 execute 권한을 anon 역할에만 줍니다.
--    테이블은 RLS ON + 정책 없음 + anon/authenticated 권한 회수 상태이므로 RPC 로만 접근됩니다.
--
-- [만드는 것]
--   테이블  public.ledger_user_prefs : 단일 행 id = 1, prefs jsonb, updated_at timestamptz
--   RPC     public.ledger_prefs_get(p_token text)
--             → { ok:true, prefs: jsonb|null, updated_at: timestamptz|null } | { ok:false, error:'auth' }
--   RPC     public.ledger_prefs_set(p_token text, p_prefs jsonb, p_updated_at timestamptz default now())
--             → { ok:true, updated_at, prefs, applied:boolean } | { ok:false, error:'auth'|'bad_prefs'|'too_large' }
--             서버에 더 최신 updated_at 이 있으면 덮어쓰지 않고 applied:false 와 함께 서버 값을 돌려줍니다.
-- =============================================================

-- 1) 단일 행 설정 테이블 -------------------------------------------------
create table if not exists public.ledger_user_prefs (
  id integer primary key check (id = 1),
  prefs jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.ledger_user_prefs enable row level security;

-- 정책 없음 유지 (재실행 시 누군가 추가한 정책도 제거)
do $$
declare pol record;
begin
  for pol in select polname from pg_policy where polrelid = 'public.ledger_user_prefs'::regclass loop
    execute format('drop policy if exists %I on public.ledger_user_prefs', pol.polname);
  end loop;
end $$;

revoke all on table public.ledger_user_prefs from public;
revoke all on table public.ledger_user_prefs from anon;
revoke all on table public.ledger_user_prefs from authenticated;

-- 2) 세션 검증 helper (owner 스코프만 허용 · date 토큰 거부) -----------------
create or replace function public.ledger_prefs_is_owner(p_token text)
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
    -- ★ 기존 개인 세션 검증 RPC 호출 (이름/인자가 다르면 이 한 줄만 수정)
    execute 'select to_jsonb(s) from public.ledger_session($1) s' into v using p_token;
  exception when others then
    return false;
  end;
  if v is null then return false; end if;
  -- scope = 'owner' 일 때만 허용 → date 스코프 토큰은 반드시 거부
  return coalesce((v->>'ok')::boolean, false) = true
     and coalesce(v->>'scope', '') = 'owner';
end;
$$;

-- 3) 설정 읽기 -----------------------------------------------------------
create or replace function public.ledger_prefs_get(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.ledger_user_prefs;
begin
  if not public.ledger_prefs_is_owner(p_token) then
    return jsonb_build_object('ok', false, 'error', 'auth');
  end if;
  select * into v_row from public.ledger_user_prefs where id = 1;
  if not found then
    return jsonb_build_object('ok', true, 'prefs', null, 'updated_at', null);
  end if;
  return jsonb_build_object('ok', true, 'prefs', v_row.prefs, 'updated_at', v_row.updated_at);
end;
$$;

-- 4) 설정 저장 (더 최신일 때만 덮어쓰기) ----------------------------------
create or replace function public.ledger_prefs_set(p_token text, p_prefs jsonb, p_updated_at timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_at timestamptz := coalesce(p_updated_at, now());
  v_row public.ledger_user_prefs;
begin
  if not public.ledger_prefs_is_owner(p_token) then
    return jsonb_build_object('ok', false, 'error', 'auth');
  end if;
  if p_prefs is null or jsonb_typeof(p_prefs) <> 'object' then
    return jsonb_build_object('ok', false, 'error', 'bad_prefs');
  end if;
  if octet_length(p_prefs::text) > 262144 then
    return jsonb_build_object('ok', false, 'error', 'too_large');
  end if;
  -- 기기 시계가 서버보다 10분 넘게 앞서 있으면 현재 시각으로 보정
  if v_at > now() + interval '10 minutes' then
    v_at := now();
  end if;

  insert into public.ledger_user_prefs as t (id, prefs, updated_at)
  values (1, p_prefs, v_at)
  on conflict (id) do update
    set prefs = excluded.prefs,
        updated_at = excluded.updated_at
    where t.updated_at <= excluded.updated_at;

  select * into v_row from public.ledger_user_prefs where id = 1;
  return jsonb_build_object(
    'ok', true,
    'updated_at', v_row.updated_at,
    'prefs', v_row.prefs,
    'applied', v_row.updated_at = v_at
  );
end;
$$;

-- 5) 권한 ----------------------------------------------------------------
revoke all on function public.ledger_prefs_is_owner(text) from public;
revoke all on function public.ledger_prefs_is_owner(text) from anon;
revoke all on function public.ledger_prefs_is_owner(text) from authenticated;

revoke all on function public.ledger_prefs_get(text) from public;
revoke all on function public.ledger_prefs_get(text) from authenticated;
grant execute on function public.ledger_prefs_get(text) to anon;

revoke all on function public.ledger_prefs_set(text, jsonb, timestamptz) from public;
revoke all on function public.ledger_prefs_set(text, jsonb, timestamptz) from authenticated;
grant execute on function public.ledger_prefs_set(text, jsonb, timestamptz) to anon;

-- PostgREST 스키마 캐시 갱신
notify pgrst, 'reload schema';

-- [실행 후 확인 — 선택]
-- SQL Editor 에서 아래 두 줄을 실행해 보면 됩니다.
--   select public.ledger_prefs_get('아무토큰');
--     → {"ok": false, "error": "auth"} 가 나오면 정상입니다. (존재하지 않는 토큰 거부)
--   select public.ledger_prefs_get('실제 owner 토큰을 넣으면');
--     → {"ok": true, "prefs": null, "updated_at": null} 이 나오면 세션 검증까지 정상입니다.
--   위에서 auth 오류만 나오면 SQL 상단 [실행 전 확인할 부분] 1) 의 ledger_session 호출 줄을 확인하세요.
